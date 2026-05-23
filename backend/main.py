import asyncio
import json
import logging
import os
import time
import traceback
import uuid
from pathlib import Path
from typing import Optional

logging.basicConfig(level=logging.INFO)
logger = logging.getLogger(__name__)


class SuppressSSEAccessFilter(logging.Filter):
    """Suppress uvicorn access log lines for SSE endpoints (metrics & logs streams)."""
    def filter(self, record: logging.LogRecord) -> bool:
        msg = record.getMessage()
        if '/api/session/' in msg and ('/metrics' in msg or '/logs' in msg):
            return False
        return True


uvicorn_access = logging.getLogger("uvicorn.access")
uvicorn_access.addFilter(SuppressSSEAccessFilter())

# Silence httpx logs from the background log poll task
class SuppressAppLogsFilter(logging.Filter):
    def filter(self, record: logging.LogRecord) -> bool:
        return "/logs" not in record.getMessage()

logging.getLogger("httpx").addFilter(SuppressAppLogsFilter())

from dotenv import load_dotenv
load_dotenv()

import anthropic
import docker
import httpx
from fastapi import FastAPI, HTTPException, WebSocket, WebSocketDisconnect, Header
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import StreamingResponse
from pydantic import BaseModel

from catalog_data import ALL_CONCEPTS, SCENARIOS, SHELVES, TECHNOLOGIES
from session_manager import SessionManager, VU_SCALE_FACTOR, MAX_ACTUAL_VUS, RPS_PER_VU
import metrics_collector as mc

from contextlib import asynccontextmanager


@asynccontextmanager
async def lifespan(app):
    await session_manager.startup()
    await session_manager.start_cleanup_loop()
    yield


app = FastAPI(title="SystemCraft API", lifespan=lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)

session_manager = SessionManager()
if session_manager.client is None:
    logger.error("Docker daemon not reachable – proceeding without Docker. API endpoints that require Docker will fail.")

SOCRATIC_PROMPT_PATH = Path(__file__).parent.parent / "llm" / "socratic_system_prompt.txt"
_socratic_prompt: Optional[str] = None

AI_API_KEY = os.getenv("AI_API_KEY", "")
AI_BASE_URL = os.getenv("AI_BASE_URL", "https://integrate.api.nvidia.com/v1")
AI_MODEL = os.getenv("AI_MODEL", "qwen/qwen3-coder-480b-a35b-instruct")


def get_socratic_prompt() -> str:
    global _socratic_prompt
    if _socratic_prompt is None:
        if SOCRATIC_PROMPT_PATH.exists():
            _socratic_prompt = SOCRATIC_PROMPT_PATH.read_text()
        else:
            _socratic_prompt = (
                "You are a Socratic tutor for distributed systems. "
                "Ask exactly one question per response. Never give the answer directly. "
                "Reference specific metric values from the context. Max 3 sentences."
            )
    return _socratic_prompt


# ── Catalog ────────────────────────────────────────────────────────────────────

@app.get("/api/catalog")
def get_catalog():
    return {"shelves": SHELVES, "scenarios": SCENARIOS, "technologies": TECHNOLOGIES, "all_concepts": ALL_CONCEPTS}


@app.get("/api/catalog/concepts/{slug}")
def get_concept(slug: str):
    concept = next((c for c in ALL_CONCEPTS if c["slug"] == slug), None)
    if not concept:
        raise HTTPException(status_code=404, detail=f"concept {slug!r} not found")
    return concept


@app.get("/api/catalog/scenarios/{scenario_id}")
def get_scenario(scenario_id: str):
    scenario = next((s for s in SCENARIOS if s["id"] == scenario_id), None)
    if not scenario:
        raise HTTPException(status_code=404, detail=f"scenario {scenario_id!r} not found")
    return scenario


# ── Sessions ───────────────────────────────────────────────────────────────────

class CreateSessionBody(BaseModel):
    scenario: str
    boot_state: Optional[str] = None
    concept_target: Optional[str] = None
    user_tag: Optional[str] = None


class ApplyStateBody(BaseModel):
    state: str


@app.post("/api/session/create")
async def create_session(body: CreateSessionBody):
    session_id = str(uuid.uuid4())
    boot_state = body.boot_state or "state0_baseline"
    try:
        boot_time_ms = await session_manager.create_session(body.scenario, boot_state, session_id)
    except Exception as e:
        logger.error("Session create failed:\n%s", traceback.format_exc())
        raise HTTPException(status_code=500, detail=str(e))
    info = session_manager.get_session_info(session_id) or {}

    # Auto-save if user_tag provided, so session survives refresh
    saved_id = None
    if body.user_tag:
        try:
            entry = session_manager.save_session(
                session_id, body.user_tag,
                label=f"{body.concept_target or body.scenario}",
                concept_slug=body.concept_target or "",
            )
            saved_id = entry["saved_id"]
        except Exception as e:
            logger.warning("Auto-save failed for %s: %s", session_id, e)

    return {
        "session_id": session_id,
        "state": boot_state,
        "scenario": body.scenario,
        "concept_target": body.concept_target,
        "boot_time_ms": boot_time_ms,
        "saved_id": saved_id,
        "running_components": info.get("running_components", []),
        "addable_components": info.get("addable_components", []),
        "required_to_advance": info.get("required_to_advance", []),
    }


@app.get("/api/session/{session_id}")
async def get_session(session_id: str):
    info = session_manager.get_session_info(session_id)
    if info:
        return info
    # Session not in memory — try to recover from saved state
    saved = session_manager.find_saved_by_session_id(session_id)
    if saved:
        logger.info("Recovering session %s from saved state", session_id[:8])
        try:
            await session_manager.recover_session(saved)
            info = session_manager.get_session_info(session_id)
            if info:
                return info
        except Exception as e:
            logger.warning("Failed to recover session %s: %s", session_id[:8], e)
    raise HTTPException(status_code=404, detail="session not found")


@app.post("/api/session/{session_id}/state")
async def apply_state(session_id: str, body: ApplyStateBody):
    if not session_manager.get_session_info(session_id):
        raise HTTPException(status_code=404, detail="session not found")
    try:
        await session_manager.transition_state(session_id, body.state)
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))
    return {"ok": True, "state": body.state}


@app.delete("/api/session/{session_id}")
async def destroy_session(session_id: str):
    await session_manager.destroy_session(session_id)
    return {"ok": True}


# ── Session Save / Resume ──────────────────────────────────────────────────────


class SaveSessionBody(BaseModel):
    label: str = ""


@app.post("/api/session/{session_id}/save")
def save_session(session_id: str, body: SaveSessionBody, x_user_tag: str = Header("")):
    """Snapshots a running session."""
    if not x_user_tag:
        raise HTTPException(status_code=400, detail="X-User-Tag header required")
    try:
        entry = session_manager.save_session(session_id, x_user_tag, body.label)
    except ValueError as e:
        raise HTTPException(status_code=404, detail=str(e))
    return entry


@app.get("/api/session/find")
async def find_session_by_concept(user_tag: str = "", concept: str = ""):
    """Find an existing session for a user by concept slug."""
    if not user_tag:
        raise HTTPException(status_code=400, detail="user_tag query param required")
    if not concept:
        raise HTTPException(status_code=400, detail="concept query param required")
    match = session_manager.find_saved_by_concept(user_tag, concept)
    if not match:
        raise HTTPException(status_code=404, detail="no saved session for this concept")
    # Check if session is still alive, try recovery if needed
    session_id = match["session_id"]
    info = session_manager.get_session_info(session_id)
    if not info:
        try:
            await session_manager.recover_session(match)
            info = session_manager.get_session_info(session_id)
        except Exception:
            pass
    return {"saved": match, "alive": info is not None}


@app.get("/api/sessions/saved")
def list_saved_sessions(x_user_tag: str = Header("")):
    """List all saved sessions for the user identified by X-User-Tag."""
    if not x_user_tag:
        raise HTTPException(status_code=400, detail="X-User-Tag header required")
    return {"saved": session_manager.list_saved_sessions(x_user_tag), "max": session_manager.MAX_SAVED_PER_USER}


@app.delete("/api/sessions/saved/{saved_id}")
def delete_saved_session(saved_id: str):
    """Delete a saved session (does not destroy running containers)."""
    try:
        session_manager.delete_saved_session(saved_id)
    except ValueError as e:
        raise HTTPException(status_code=404, detail=str(e))
    return {"ok": True}


class RenameSessionBody(BaseModel):
    label: str


@app.patch("/api/sessions/saved/{saved_id}/rename")
def rename_saved_session(saved_id: str, body: RenameSessionBody):
    """Rename a saved session's label."""
    try:
        entry = session_manager.rename_saved_session(saved_id, body.label)
    except ValueError as e:
        raise HTTPException(status_code=404, detail=str(e))
    return entry


@app.post("/api/sessions/saved/{saved_id}/resume")
async def resume_saved_session(saved_id: str):
    """Resume a previously saved session. Re-boots containers if needed."""
    try:
        info = await session_manager.resume_session(saved_id)
    except ValueError as e:
        raise HTTPException(status_code=404, detail=str(e))
    except Exception as e:
        logger.error("Session resume failed:\n%s", traceback.format_exc())
        raise HTTPException(status_code=500, detail=str(e))
    return info


# ── Component Management ───────────────────────────────────────────────────────

_sse_queues: dict[str, list] = {}  # session_id → list of pending SSE events


def _enqueue_sse(session_id: str, event: dict) -> None:
    """Queue a component lifecycle event for the session's SSE stream."""
    if session_id not in _sse_queues:
        _sse_queues[session_id] = []
    _sse_queues[session_id].append(event)


@app.post("/api/session/{session_id}/component")
async def add_component(session_id: str, body: dict):
    """Add a component to a running session.

    Body: {"component": "redis"}
    Returns: {"component": str, "status": "running", "opens_file": str}
    """
    if not session_manager.get_session_info(session_id):
        raise HTTPException(status_code=404, detail="session not found")
    component = body.get("component")
    if not component:
        raise HTTPException(status_code=422, detail="'component' field required")
    try:
        result = await session_manager.add_component(session_id, component)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        _enqueue_sse(session_id, {"type": "component_error", "component": component, "error": str(e)})
        raise HTTPException(status_code=500, detail=str(e))
    _enqueue_sse(session_id, {
        "type": "component_added",
        "component": result["component"],
        "status": result["status"],
        "opens_file": result["opens_file"],
    })
    return result


@app.delete("/api/session/{session_id}/component/{component}")
async def remove_component(session_id: str, component: str):
    """Remove a component from a running session.

    Returns: {"component": str, "status": "removed"}
    """
    if not session_manager.get_session_info(session_id):
        raise HTTPException(status_code=404, detail="session not found")
    try:
        await session_manager.remove_component(session_id, component)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))
    _enqueue_sse(session_id, {"type": "component_removed", "component": component})
    return {"component": component, "status": "removed"}


# ── Metrics SSE ────────────────────────────────────────────────────────────────

@app.get("/api/session/{session_id}/metrics")
async def metrics_stream(session_id: str):
    async def event_generator():
        info = session_manager.get_session_info(session_id)
        if not info:
            # Try to recover from saved state before giving up
            saved = session_manager.find_saved_by_session_id(session_id)
            if saved:
                try:
                    await session_manager.resume_session(saved["saved_id"])
                    info = session_manager.get_session_info(session_id)
                except Exception as e:
                    logger.warning("Metrics recovery failed for %s: %s", session_id[:8], e)
        if not info:
            yield f"data: {json.dumps({'error': 'session not found'})}\n\n"
            return

        while True:
            try:
                # Flush any queued component lifecycle events first
                pending = _sse_queues.pop(session_id, [])
                for event in pending:
                    yield f"data: {json.dumps(event)}\n\n"

                info = session_manager.get_session_info(session_id)
                if not info:
                    yield f"data: {json.dumps({'error': 'session destroyed'})}\n\n"
                    return
                project = info.get("project_name", "")
                if project:
                    data = await mc.collect(project)
                else:
                    data = {"error": "no project", "ts": int(time.time() * 1000)}
                # Always include current component state so frontend stays in sync
                data["running_components"] = info.get("running_components", [])
                data["addable_components"] = info.get("addable_components", [])
                # Include k6 traffic status
                data["traffic"] = {
                    "running": info.get("k6_running", False),
                    "display_vus": info.get("display_vus", 0),
                    "actual_vus": info.get("actual_vus", 0),
                    "estimated_rps": info.get("actual_vus", 0) * RPS_PER_VU,
                    "output": list(info.get("k6_output", [])),
                    "log_path": info.get("k6_log_path", ""),
                }
                yield f"data: {json.dumps(data)}\n\n"
            except Exception as exc:
                import logging
                logging.getLogger(__name__).warning("metrics stream error: %s", exc)
            await asyncio.sleep(1)

    return StreamingResponse(event_generator(), media_type="text/event-stream", headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})


# ── Heartbeat WebSocket ───────────────────────────────────────────────────────

@app.websocket("/api/session/{session_id}/heartbeat")
async def heartbeat_ws(websocket: WebSocket, session_id: str):
    await websocket.accept()

    info = session_manager.get_session_info(session_id)
    if not info:
        # Try to recover from saved state before giving up
        saved = session_manager.find_saved_by_session_id(session_id)
        if saved:
            try:
                await session_manager.resume_session(saved["saved_id"])
                info = session_manager.get_session_info(session_id)
            except Exception as e:
                logger.warning("Heartbeat recovery failed for %s: %s", session_id[:8], e)

    if not info:
        await websocket.send_text(json.dumps({"error": "session not found"}))
        await websocket.close(code=4004)
        return

    session_manager.register_ws(session_id)

    try:
        while True:
            await websocket.receive_text()
            session_manager.touch_heartbeat(session_id)
    except WebSocketDisconnect:
        pass
    finally:
        session_manager.unregister_ws(session_id)


# ── Socratic Diagnose ──────────────────────────────────────────────────────────

class DiagnoseContext(BaseModel):
    current_state: str
    current_metrics: dict
    tier: int = 1
    concept_target: str = ""
    history: list = []


class DiagnoseBody(BaseModel):
    message: str
    context: DiagnoseContext


@app.post("/api/session/{session_id}/diagnose")
async def diagnose(session_id: str, body: DiagnoseBody):
    api_key = os.getenv("ANTHROPIC_API_KEY")
    # if not api_key:
    #     raise HTTPException(status_code=503, detail="ANTHROPIC_API_KEY not configured. Set the environment variable to enable the Socratic tutor.")

    client = anthropic.Anthropic(api_key=api_key)
    system = get_socratic_prompt()
    context_block = json.dumps({
        "current_state": body.context.current_state,
        "current_metrics": body.context.current_metrics,
        "tier": body.context.tier,
        "concept_target": body.context.concept_target,
    }, indent=2)

    messages = body.context.history + [{"role": "user", "content": f"Context:\n{context_block}\n\nUser: {body.message}"}]

    # Return a mock response when no API key is set
    if not api_key:
        return {"reply": "The Socratic tutor is not available - no API key configured.", "intent_detected": None, "next_state": None, "show_hint": False}
    reply = response.content[0].text
    return {"reply": reply, "intent_detected": None, "next_state": None, "show_hint": False}


# ── AI Assist (NVIDIA Qwen) ───────────────────────────────────────────────────

class AssistBody(BaseModel):
    message: str
    history: list = []
    code_context: Optional[dict] = None
    terminal_context: Optional[str] = None


@app.post("/api/session/{session_id}/assist")
async def assist(session_id: str, body: AssistBody):
    if not AI_API_KEY:
        raise HTTPException(status_code=503, detail="AI_API_KEY not configured")

    context_parts = []
    if body.code_context and body.code_context.get("path"):
        context_parts.append(f"Active file: {body.code_context['path']} ({body.code_context.get('language', 'text')})")
        context_parts.append(f"```\n{body.code_context.get('content', '')}\n```")
    if body.terminal_context:
        context_parts.append(f"\nTerminal output:\n```\n{body.terminal_context}\n```")
    context_block = "\n".join(context_parts)

    system_prompt = (
        "You are an expert assistant embedded in SystemCraft, a distributed systems trainer. "
        "You help users understand code, debug terminal issues, and diagnose infrastructure problems.\n\n"
        "Be concise. Show exact shell commands when relevant. Reference specific line numbers, "
        "variable names, or metric values from the context."
    )
    if context_block:
        system_prompt += f"\n\nCurrent context:\n{context_block}"

    messages = [{"role": "system", "content": system_prompt}]
    messages.extend(body.history)
    messages.append({"role": "user", "content": body.message})

    async def stream_generator():
        async with httpx.AsyncClient(timeout=60.0) as client:
            async with client.stream(
                "POST",
                f"{AI_BASE_URL}/chat/completions",
                headers={
                    "Authorization": f"Bearer {AI_API_KEY}",
                    "Content-Type": "application/json",
                },
                json={
                    "model": AI_MODEL,
                    "max_tokens": 2048,
                    "temperature": 0.3,
                    "stream": True,
                    "messages": messages,
                },
            ) as resp:
                if resp.status_code != 200:
                    yield f"data: {json.dumps({'error': f'AI API error: {resp.status_code}'})}\n\n"
                    return
                async for line in resp.aiter_lines():
                    if not line.startswith("data: "):
                        continue
                    payload = line[6:]
                    if payload.strip() == "[DONE]":
                        yield f"data: {json.dumps({'done': True})}\n\n"
                        return
                    try:
                        chunk = json.loads(payload)
                        delta = chunk.get("choices", [{}])[0].get("delta", {})
                        token = delta.get("content", "")
                        if token:
                            yield f"data: {json.dumps({'token': token})}\n\n"
                    except (json.JSONDecodeError, IndexError, KeyError):
                        pass

    return StreamingResponse(stream_generator(), media_type="text/event-stream", headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})


# ── Traffic ────────────────────────────────────────────────────────────────────

class TrafficBody(BaseModel):
    virtual_users: int


@app.post("/api/session/{session_id}/traffic")
async def set_traffic(session_id: str, body: TrafficBody):
    result = await session_manager.start_traffic(session_id, body.virtual_users)
    return result


# ── Terminal WebSocket (Docker SDK) ───────────────────────────────────────────

docker_client = docker.APIClient(base_url="unix:///var/run/docker.sock")


@app.websocket("/api/session/{session_id}/terminal/{service}")
async def terminal_ws(websocket: WebSocket, session_id: str, service: str):
    await websocket.accept()
    info = session_manager.get_session_info(session_id)
    if not info:
        await websocket.send_bytes(b"Error: session not found\r\n")
        await websocket.close(code=4004)
        return

    project = info.get("project_name", f"sc_{session_id}")
    container_map = {"postgres": "postgres", "redis": "redis", "kafka": "kafka", "app": "app"}
    component = container_map.get(service, service)
    container_name = f"{project}_{component}"

    shell_map = {
        "postgres": ["psql", "-U", "postgres", "-d", "urlshortener"],
        "redis": ["redis-cli"],
        "kafka": ["/bin/bash"],
        "app": ["/bin/sh"],
    }
    shell_cmd = shell_map.get(service, ["/bin/sh"])

    loop = asyncio.get_event_loop()

    raw_sock = None
    deadline = time.time() + 30
    notified = False
    while time.time() < deadline:
        try:
            exec_id = await loop.run_in_executor(
                None,
                lambda: docker_client.exec_create(
                    container_name, shell_cmd, tty=True, stdin=True,
                )["Id"],
            )
            sock = await loop.run_in_executor(
                None,
                lambda: docker_client.exec_start(exec_id, socket=True, tty=True),
            )
            raw_sock = sock._sock
            break
        except Exception as e:
            msg = str(e)
            if "is not running" in msg or "409" in msg or "No such container" in msg:
                if not notified:
                    await websocket.send_bytes(b"\x1b[90mwaiting for container\x1b[0m\r\n")
                    notified = True
                await asyncio.sleep(1.5)
            else:
                await websocket.send_bytes(f"Error: {e}\r\n".encode())
                await websocket.close(code=4005)
                return

    if raw_sock is None:
        await websocket.send_bytes(b"Container did not start in time\r\n")
        await websocket.close(code=4005)
        return

    async def read_from_docker():
        try:
            while True:
                data = await loop.run_in_executor(None, lambda: raw_sock.recv(4096))
                if not data:
                    break
                await websocket.send_bytes(data)
        except Exception:
            pass
        finally:
            try:
                await websocket.close()
            except Exception:
                pass

    reader_task = asyncio.create_task(read_from_docker())

    try:
        while True:
            data = await websocket.receive_bytes()
            await loop.run_in_executor(None, lambda d=data: raw_sock.send(d))
    except WebSocketDisconnect:
        pass
    finally:
        reader_task.cancel()
        try:
            raw_sock.close()
        except Exception:
            pass


# ── Config Apply ───────────────────────────────────────────────────────────────

class ConfigBody(BaseModel):
    filename: str
    content: str


@app.post("/api/session/{session_id}/config")
async def apply_config(session_id: str, body: ConfigBody):
    info = session_manager.get_session_info(session_id)
    if not info:
        raise HTTPException(status_code=404, detail="session not found")
    project = info["project_name"]
    t0 = time.time()

    safe_name = body.filename.replace("/", "_").replace("..", "")
    tmp_path = f"/tmp/sc_{session_id[:8]}_{safe_name}"

    prefix = body.filename.split("/")[0]
    if prefix == "postgres":
        container = f"{project}_postgres"
        dest = "/var/lib/postgresql/data/" + body.filename.split("/", 1)[-1]
        reload_cmd = ["docker", "exec", container, "psql", "-U", "postgres", "-c", "SELECT pg_reload_conf();"]
        reloaded_service = "postgres"
    elif prefix == "redis":
        container = f"{project}_redis"
        dest = "/etc/redis/" + body.filename.split("/", 1)[-1]
        reload_cmd = ["docker", "exec", container, "redis-cli", "CONFIG", "REWRITE"]
        reloaded_service = "redis"
    else:
        container = f"{project}_app"
        dest = f"/app/{body.filename}"
        reload_cmd = ["docker", "exec", container, "kill", "-HUP", "1"]
        reloaded_service = "app"

    try:
        with open(tmp_path, "w") as f:
            f.write(body.content)

        cp_proc = await asyncio.create_subprocess_exec(
            "docker", "cp", tmp_path, f"{container}:{dest}",
            stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE,
        )
        _, cp_err = await cp_proc.communicate()
        if cp_proc.returncode != 0:
            return {"ok": False, "error": "container not running or copy failed"}

        reload_proc = await asyncio.create_subprocess_exec(
            *reload_cmd,
            stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE,
        )
        await reload_proc.communicate()
    finally:
        try:
            os.unlink(tmp_path)
        except Exception:
            pass

    return {"ok": True, "reloaded_service": reloaded_service, "reload_ms": int((time.time() - t0) * 1000)}


# ── Codefile ───────────────────────────────────────────────────────────────────

_INFRA_BASE = Path(__file__).parent.parent / "infra" / "scenarios"
_EXT_LANG = {".py": "python", ".js": "javascript", ".yml": "yaml", ".yaml": "yaml",
             ".conf": "ini", ".json": "json", ".sh": "bash", ".sql": "sql", ".md": "markdown"}


@app.get("/api/session/{session_id}/codefile/{filename:path}")
def get_codefile(session_id: str, filename: str):
    info = session_manager.get_session_info(session_id)
    if not info:
        raise HTTPException(status_code=404, detail="session not found")

    state = info.get("state", "state0_baseline")
    scenario = info.get("scenario", "url_shortener")
    base = _INFRA_BASE / scenario / state

    ext = Path(filename).suffix
    language = _EXT_LANG.get(ext, "text")

    shared_app = _INFRA_BASE / scenario / "app" / filename
    for candidate in [base / filename, base / "app" / filename, shared_app]:
        if candidate.exists():
            return {"filename": filename, "content": candidate.read_text(), "language": language}

    return {"filename": filename, "content": f"# {filename}\n# Not found for {scenario}/{state}\n", "language": language}


# ── Cheatsheet ─────────────────────────────────────────────────────────────────

CHEATSHEETS = {
    "postgres": [
        "SELECT count(*), state FROM pg_stat_activity GROUP BY state;",
        "SELECT query, count(*), avg(total_exec_time) FROM pg_stat_statements GROUP BY query ORDER BY count DESC LIMIT 5;",
        "SELECT count(*), wait_event FROM pg_stat_activity WHERE state='active' GROUP BY wait_event;",
        "EXPLAIN ANALYZE SELECT long_url FROM urls WHERE short_code = 'abc123';",
        "SELECT datname, numbackends, xact_commit FROM pg_stat_database WHERE datname='urlshortener';",
    ],
    "redis": [
        "INFO stats",
        "INFO memory",
        "TTL <key>",
        "MONITOR",
        "KEYS *",
        "DEBUG SLEEP 0",
        "CLIENT LIST",
    ],
    "kafka": [
        "kafka-consumer-groups.sh --bootstrap-server localhost:9092 --describe --all-groups",
        "kafka-topics.sh --bootstrap-server localhost:9092 --list",
        "kafka-console-consumer.sh --bootstrap-server localhost:9092 --topic events --from-beginning",
    ],
    "app": [
        "curl http://localhost:8080/health",
        "curl http://localhost:8080/metrics",
    ],
}


@app.get("/api/session/{session_id}/cheatsheet/{service}")
def get_cheatsheet(session_id: str, service: str):
    return {"service": service, "commands": CHEATSHEETS.get(service, [])}


# ── Internals ──────────────────────────────────────────────────────────────────

@app.get("/api/session/{session_id}/internals/postgres")
async def internals_postgres(session_id: str):
    info = session_manager.get_session_info(session_id)
    if not info:
        raise HTTPException(status_code=404, detail="session not found")
    project = info.get("project_name", "")
    if not project:
        raise HTTPException(status_code=500, detail="session has no project")
    return await mc.postgres_internals(project)


@app.get("/api/session/{session_id}/internals/redis")
async def internals_redis(session_id: str):
    info = session_manager.get_session_info(session_id)
    if not info:
        raise HTTPException(status_code=404, detail="session not found")
    project = info.get("project_name", "")
    if not project:
        raise HTTPException(status_code=500, detail="session has no project")
    return await mc.redis_internals(project)


# ── Logs SSE stream (push-based, reads from session manager's log queue) ─────

@app.get("/api/session/{session_id}/logs")
async def logs_stream(session_id: str, grep: str = ""):
    async def event_generator():
        info = session_manager.get_session_info(session_id)
        if not info:
            yield f"data: {json.dumps({'error': 'session not found'})}\n\n"
            return

        # Drain replay buffer first
        recent = session_manager.get_recent_logs(session_id)
        if recent:
            yield f"data: {json.dumps({'logs': recent})}\n\n"

        queue = session_manager.get_log_queue(session_id)
        if queue is None:
            yield f"data: {json.dumps({'error': 'no log queue for session'})}\n\n"
            return

        while True:
            try:
                entry = await asyncio.wait_for(queue.get(), timeout=30)
                # Apply grep filter client-side if specified
                if grep:
                    term = grep.lower()
                    if term not in entry.get("t", "").lower() and term not in entry.get("level", "").lower():
                        continue
                yield f"data: {json.dumps({'logs': [entry]})}\n\n"
            except asyncio.TimeoutError:
                # Send keepalive
                yield f"data: {json.dumps({'keepalive': True})}\n\n"
                continue

    return StreamingResponse(event_generator(), media_type="text/event-stream", headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})


# ── Scale Config ───────────────────────────────────────────────────────────────

@app.get("/api/config/scale")
def get_scale_config():
    return {
        "vu_scale_factor": VU_SCALE_FACTOR,
        "max_actual_vus": MAX_ACTUAL_VUS,
        "rps_per_vu": RPS_PER_VU,
        "display_scale": VU_SCALE_FACTOR,
    }


if __name__ == "__main__":
    import uvicorn
    uvicorn.run(app, host="0.0.0.0", port=8000, access_log=False)
