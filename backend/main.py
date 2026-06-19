import asyncio
import base64
import json
import logging
import os
import re
import time
import traceback
import uuid
from collections import deque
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

logging.getLogger("httpx").setLevel(logging.WARNING)

from dotenv import load_dotenv
load_dotenv()

import anthropic
import httpx
from fastapi import FastAPI, HTTPException, WebSocket, WebSocketDisconnect, Header
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import StreamingResponse
from pydantic import BaseModel

import catalog_data
from catalog_data import ALL_CONCEPTS, SCENARIOS, SHELVES, TECHNOLOGIES, get_topology
from session_manager import SessionManager, VU_SCALE_FACTOR, MAX_ACTUAL_VUS, RPS_PER_VU
import metrics_collector as mc
import auth as auth_module
import persistence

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
if session_manager.backend is None:
    logger.error("No session backend loaded – API endpoints that require orchestration will fail.")


def _resolve_sid(session_id: str) -> str:
    """Resolve the backend session id for direct backend calls in this module.

    session_manager methods resolve via _bid() internally, but this module
    calls session_manager.backend.xxx(session_id) directly — those must route
    through the mapping so transitioned sessions hit the correct container.
    """
    return session_manager.resolve_backend_sid(session_id)

SOCRATIC_PROMPT_PATH = Path(__file__).parent.parent / "llm" / "socratic_system_prompt.txt"
_socratic_prompt: Optional[str] = None

AI_API_KEY = os.getenv("AI_API_KEY", "")
AI_BASE_URL = os.getenv("AI_BASE_URL", "https://integrate.api.nvidia.com/v1")
AI_MODEL = os.getenv("AI_MODEL", "qwen/qwen3-coder-480b-a35b-instruct")

BOOT_STREAM_TIMEOUT = int(os.getenv("BOOT_STREAM_TIMEOUT", "120"))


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


def _verify_session_ownership(session_id: str, user_tag: Optional[str]) -> None:
    """Check that a session belongs to the given user_tag.
    Skips check if session has no user_tag (legacy/anonymous sessions).
    """
    if not user_tag:
        return
    info = session_manager.get_session_info(session_id)
    if info and info.get("user_tag") and info["user_tag"] != user_tag:
        raise HTTPException(status_code=403, detail="session does not belong to this user")


# ── Health ─────────────────────────────────────────────────────────────────────

@app.get("/health")
async def health():
    return {"status": "ok"}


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


@app.get("/api/catalog/concepts")
def get_concepts():
    """Flat list of all concepts."""
    return {"concepts": ALL_CONCEPTS}


@app.get("/api/catalog/scenarios")
def get_scenarios():
    """Flat list of all scenarios."""
    return {"scenarios": SCENARIOS}


@app.get("/api/catalog/technologies")
def get_technologies():
    """Flat list of all technologies."""
    return {"technologies": TECHNOLOGIES}


# ── Users ────────────────────────────────────────────────────────────────────────


class UserRegistrationBody(BaseModel):
    user_tag: str
    username: str


@app.post("/api/user/me")
async def register_user(body: UserRegistrationBody):
    entry = await persistence.upsert_user(body.user_tag, body.username)
    return entry


@app.get("/api/user/me")
async def get_user_me(x_user_tag: str = Header("")):
    if not x_user_tag:
        raise HTTPException(status_code=400, detail="X-User-Tag header required")
    user = await persistence.get_user(x_user_tag)
    if not user:
        raise HTTPException(status_code=404, detail="user not found")
    return user


# ── Auth ────────────────────────────────────────────────────────────────────────


class LoginBody(BaseModel):
    email: str


@app.post("/api/auth/login")
async def auth_login(body: LoginBody):
    """Send a magic link to the given email."""
    result = await auth_module.send_magic_link(body.email)
    if not result.get("ok"):
        raise HTTPException(status_code=503, detail=result.get("error", "auth not configured"))
    return {"ok": True}


class VerifyBody(BaseModel):
    access_token: str


@app.post("/api/auth/verify")
async def auth_verify(body: VerifyBody):
    """Verify a Supabase JWT and return user info."""
    decoded = await auth_module.verify_token(body.access_token)
    if not decoded:
        raise HTTPException(status_code=401, detail="invalid or expired token")
    return {
        "user_id": decoded.get("sub"),
        "email": decoded.get("email"),
        "expires_at": decoded.get("exp"),
    }


@app.get("/api/auth/session")
async def auth_session(authorization: str = Header("")):
    """Return the current user session from a Bearer token."""
    if not authorization.startswith("Bearer "):
        raise HTTPException(status_code=401, detail="Bearer token required")
    token = authorization[7:]
    decoded = await auth_module.verify_token(token)
    if not decoded:
        raise HTTPException(status_code=401, detail="invalid or expired token")
    return {
        "user_id": decoded.get("sub"),
        "email": decoded.get("email"),
        "expires_at": decoded.get("exp"),
    }


# ── Sessions ───────────────────────────────────────────────────────────────────

class CreateSessionBody(BaseModel):
    scenario: str
    boot_state: Optional[str] = None
    concept_target: Optional[str] = None
    user_tag: Optional[str] = None


class ApplyStateBody(BaseModel):
    state: str


MAX_CONCURRENT_SESSIONS = 1  # per-user concurrent session cap

@app.post("/api/session/create")
async def create_session(body: CreateSessionBody):
    boot_state = body.boot_state or "state0_baseline"

    # Concurrent session cap per user.
    # If the same (user_tag, scenario, state) already exists, return it — idempotent
    # so page refreshes during long boots don't create duplicate sessions.
    if body.user_tag:
        for sid, info in list(session_manager._sessions.items()):
            if info.get("user_tag") != body.user_tag:
                continue
            # Same scenario+state → idempotent return
            if info.get("scenario") == body.scenario and info.get("state") == boot_state:
                boot_status = info.get("boot_status", "ready")
                return {
                    "session_id": sid,
                    "state": boot_state,
                    "scenario": body.scenario,
                    "concept_target": body.concept_target,
                    "boot_time_ms": info.get("boot_time_ms", 0),
                    "status": boot_status,
                    "saved_id": None,
                    "running_components": info.get("running_components", []),
                    "addable_components": info.get("addable_components", []),
                    "required_to_advance": info.get("required_to_advance", []),
                }
        # Different scenario/state — evict the user's existing session(s), then proceed
        for sid in list(session_manager._sessions.keys()):
            sinfo = session_manager._sessions.get(sid)
            if sinfo and sinfo.get("user_tag") == body.user_tag:
                logger.info("Evicting existing session %s for user %s (new: %s/%s)",
                            sid[:8], body.user_tag, body.scenario, boot_state)
                await session_manager.destroy_session(sid)

    session_id = str(uuid.uuid4())
    try:
        boot_time_ms = await session_manager.create_session(body.scenario, boot_state, session_id)
    except Exception as e:
        logger.error("Session create failed:\n%s", traceback.format_exc())
        raise HTTPException(status_code=500, detail=str(e))

    # Attach user_tag to session
    if body.user_tag:
        session_manager._sessions[session_id]["user_tag"] = body.user_tag

    info = session_manager.get_session_info(session_id) or {}
    boot_status = session_manager._sessions.get(session_id, {}).get("boot_status", "ready")

    return {
        "session_id": session_id,
        "state": boot_state,
        "scenario": body.scenario,
        "concept_target": body.concept_target,
        "boot_time_ms": boot_time_ms,
        "status": boot_status,
        "saved_id": None,
        "running_components": info.get("running_components", []),
        "addable_components": info.get("addable_components", []),
        "required_to_advance": info.get("required_to_advance", []),
    }


@app.get("/api/session/{session_id}/boot")
async def boot_stream(session_id: str):
    """SSE stream of boot progress events until session is ready or failed."""

    async def event_generator():
        info = session_manager.get_session_info(session_id)
        if not info:
            yield f"data: {json.dumps({'type': 'boot', 'step': 'error', 'message': 'session not found', 'done': True, 'error': 'session not found'})}\n\n"
            return

        for event in session_manager.get_boot_history(session_id):
            yield f"data: {json.dumps(event)}\n\n"
            if event.get("done"):
                return

        if session_manager._sessions.get(session_id, {}).get("boot_status") == "ready":
            yield f"data: {json.dumps({'type': 'boot', 'step': 'ready', 'message': 'Session ready', 'done': True})}\n\n"
            return

        queue = session_manager.subscribe_boot_queue(session_id)
        if queue is None:
            yield f"data: {json.dumps({'type': 'boot', 'step': 'error', 'message': 'no boot stream', 'done': True})}\n\n"
            return

        try:
            while True:
                try:
                    event = await asyncio.wait_for(queue.get(), timeout=BOOT_STREAM_TIMEOUT)
                    yield f"data: {json.dumps(event)}\n\n"
                    if event.get("done"):
                        return
                except asyncio.TimeoutError:
                    yield f"data: {json.dumps({'type': 'boot', 'step': 'keepalive', 'message': 'still booting'})}\n\n"
        finally:
            session_manager.unsubscribe_boot_queue(session_id, queue)

    return StreamingResponse(
        event_generator(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


@app.get("/api/session/{session_id}")
async def get_session(session_id: str):
    info = session_manager.get_session_info(session_id)
    if info:
        return info
    raise HTTPException(status_code=404, detail="session not found")


@app.get("/api/session/{session_id}/manifest")
async def get_session_manifest(session_id: str):
    info = session_manager.get_session_info(session_id)
    if not info:
        raise HTTPException(status_code=404, detail="session not found")
    scenario = info.get("scenario", "url_shortener")
    state = info.get("state", "state0_baseline")

    # Datastores from catalog
    scenario_entry = next((s for s in SCENARIOS if s["id"] == scenario), None)
    datastores = list(scenario_entry["stack"]) if scenario_entry else []

    # Terminals: datastores + 'app', filtered to currently-running services
    running = set(info.get("running_components", []))
    running.add("app")  # app is always available
    terminals = [s for s in (list(datastores) + ["app"]) if s in running]

    # Internals: datastores that have an /internals endpoint
    from catalog_data import INTERNALS_SERVICES
    internals = [ds for ds in datastores if ds in INTERNALS_SERVICES]

    # Code files: glob infra/scenarios/{scenario}/app/**/*.py
    _INFRA_ROOT = Path(__file__).parent.parent
    app_dir = _INFRA_ROOT / "infra" / "scenarios" / scenario / "app"
    code_files_list: list[dict] = []
    if app_dir.exists():
        for py_file in sorted(app_dir.rglob("*.py")):
            if py_file.name == "__init__.py":
                continue
            rel = py_file.relative_to(app_dir)
            content = py_file.read_text()
            code_files_list.append({
                "path": f"app/{rel}",
                "hasTodo": "# TODO" in content,
            })

    return {
        "scenario": scenario,
        "state": state,
        "datastores": datastores,
        "terminals": terminals,
        "internals": internals,
        "code_files": code_files_list,
        "topology": get_topology(scenario, state),
    }


@app.post("/api/session/{session_id}/state")
async def apply_state(session_id: str, body: ApplyStateBody, x_user_tag: str = Header("")):
    if not session_manager.get_session_info(session_id):
        raise HTTPException(status_code=404, detail="session not found")
    _verify_session_ownership(session_id, x_user_tag or None)
    try:
        await session_manager.transition_state(session_id, body.state)
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))
    return {"ok": True, "state": body.state}


@app.delete("/api/session/{session_id}")
async def destroy_session(session_id: str, x_user_tag: str = Header("")):
    _verify_session_ownership(session_id, x_user_tag or None)
    await session_manager.destroy_session(session_id)
    _sse_queues.pop(session_id, None)  # prevent unbounded dict growth
    return {"ok": True}


# ── Session Save / Resume ──────────────────────────────────────────────────────


class SaveSessionBody(BaseModel):
    label: str = ""


@app.post("/api/session/{session_id}/save")
async def save_session(session_id: str, body: SaveSessionBody, x_user_tag: str = Header("")):
    """Snapshots a running session."""
    if not x_user_tag:
        raise HTTPException(status_code=400, detail="X-User-Tag header required")
    try:
        entry = await session_manager.save_session(session_id, x_user_tag, body.label)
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
    match = await session_manager.find_saved_by_concept(user_tag, concept)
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
async def list_saved_sessions(x_user_tag: str = Header("")):
    """List all saved sessions for the user identified by X-User-Tag."""
    if not x_user_tag:
        raise HTTPException(status_code=400, detail="X-User-Tag header required")
    return {"saved": await session_manager.list_saved_sessions(x_user_tag), "max": session_manager.MAX_SAVED_PER_USER}


@app.delete("/api/sessions/saved/{saved_id}")
async def delete_saved_session(saved_id: str):
    """Delete a saved session (does not destroy running containers)."""
    try:
        await session_manager.delete_saved_session(saved_id)
    except ValueError as e:
        raise HTTPException(status_code=404, detail=str(e))
    return {"ok": True}


class RenameSessionBody(BaseModel):
    label: str


@app.patch("/api/sessions/saved/{saved_id}/rename")
async def rename_saved_session(saved_id: str, body: RenameSessionBody):
    """Rename a saved session's label."""
    try:
        entry = await session_manager.rename_saved_session(saved_id, body.label)
    except ValueError as e:
        raise HTTPException(status_code=404, detail=str(e))
    return entry


@app.post("/api/sessions/saved/{saved_id}/resume")
async def resume_saved_session(saved_id: str, x_user_tag: str = Header("")):
    """Resume a previously saved session. Re-boots containers if needed."""
    # Look up the saved session entry before proceeding.
    entry = await persistence.find_saved_by_saved_id(saved_id)
    if not entry:
        raise HTTPException(status_code=404, detail=f"Saved session {saved_id} not found")

    # Concurrent-session conflict check: if user already has a different live session, reject.
    if x_user_tag:
        for sid, info in session_manager._sessions.items():
            if info.get("user_tag") != x_user_tag:
                continue
            # Found a live session for this user — check if it's a *different* session
            if sid != entry["session_id"]:
                raise HTTPException(
                    status_code=409,
                    detail={"conflict": True, "existing_session_id": sid},
                )
            # Same session — already alive, resume will reconnect below.

    try:
        info = await session_manager.resume_session(saved_id)
    except ValueError as e:
        raise HTTPException(status_code=404, detail=str(e))
    except Exception as e:
        logger.error("Session resume failed:\n%s", traceback.format_exc())
        raise HTTPException(status_code=500, detail=str(e))
    return info


# ── Component Management ───────────────────────────────────────────────────────

_SSE_QUEUE_MAXLEN = int(os.getenv("SSE_QUEUE_MAXLEN", "200"))
_sse_queues: dict[str, deque] = {}  # session_id → bounded deque of pending SSE events


def _enqueue_sse(session_id: str, event: dict) -> None:
    """Queue a component lifecycle event for the session's SSE stream.

    Bounded deque drops the oldest event if no consumer drains in time —
    keeps memory finite for long-lived sessions whose SSE tab is closed.
    """
    q = _sse_queues.get(session_id)
    if q is None:
        q = deque(maxlen=_SSE_QUEUE_MAXLEN)
        _sse_queues[session_id] = q
    q.append(event)


@app.post("/api/session/{session_id}/component")
async def add_component(session_id: str, body: dict, x_user_tag: str = Header("")):
    """Add a component to a running session.

    Body: {"component": "redis"}
    Returns: {"component": str, "status": "running", "opens_file": str}
    """
    if not session_manager.get_session_info(session_id):
        raise HTTPException(status_code=404, detail="session not found")
    _verify_session_ownership(session_id, x_user_tag or None)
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
async def remove_component(session_id: str, component: str, x_user_tag: str = Header("")):
    """Remove a component from a running session.

    Returns: {"component": str, "status": "removed"}
    """
    if not session_manager.get_session_info(session_id):
        raise HTTPException(status_code=404, detail="session not found")
    _verify_session_ownership(session_id, x_user_tag or None)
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
            saved = await session_manager.find_saved_by_session_id(session_id)
            if saved:
                try:
                    await session_manager.recover_session(saved)
                    info = session_manager.get_session_info(session_id)
                except Exception as e:
                    logger.warning("Metrics recovery failed for %s: %s", session_id[:8], e)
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
                backend = session_manager.backend
                if backend:
                    try:
                        app_port = await session_manager.get_container_port(session_id, "app", 8080)
                    except Exception:
                        # Session may have been destroyed between info check and port lookup
                        info = session_manager.get_session_info(session_id)
                        if not info:
                            yield f"data: {json.dumps({'error': 'session destroyed'})}\n\n"
                            return
                        raise
                    app_host = "localhost"
                    if app_port is None:
                        # Fly backend — app is in separate machine, reach via private IPv6
                        fly_ip = getattr(backend, 'get_app_ip', lambda _: None)(session_id)
                        if fly_ip:
                            app_host = f"[{fly_ip}]"
                            app_port = 8080
                    data = await mc.collect(backend, _resolve_sid(session_id), app_port, app_host=app_host)
                    # For stream_proc sessions, enrich with Kafka internals (partition lag, throughput)
                    if info.get("scenario") == "stream_proc" and "kafka" in info.get("running_components", []):
                        try:
                            data = await mc.enrich_stream_proc_metrics(
                                backend, _resolve_sid(session_id), data,
                                app_host=app_host, app_port=app_port,
                            )
                        except Exception as kafka_exc:
                            logger.debug("Kafka enrichment skipped for session %s: %s", session_id[:8], kafka_exc)
                else:
                    data = {"error": "no backend", "ts": int(time.time() * 1000)}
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


# ── Recent Events (proxy to app) ──────────────────────────────────────────────

@app.get("/api/session/{session_id}/events")
async def get_session_events(session_id: str):
    try:
        info = session_manager.get_session_info(session_id)
        if not info:
            return {"produced": [], "consumed": []}

        # Only kafka-based scenarios have events; skip for everything else
        scenario = info.get('scenario', '')
        EVENTS_SCENARIOS = {'stream_proc'}
        if scenario not in EVENTS_SCENARIOS:
            return {"produced": [], "consumed": []}

        backend = session_manager.backend
        if not backend:
            return {"produced": [], "consumed": []}
        app_port = await session_manager.get_container_port(session_id, "app", 8080)
        app_host = "localhost"
        if app_port is None:
            fly_ip = getattr(backend, 'get_app_ip', lambda _: None)(session_id)
            if fly_ip:
                app_host = f"[{fly_ip}]"
                app_port = 8080
        if app_port is None:
            return {"produced": [], "consumed": []}
        url = f"http://{app_host}:{app_port}/recent-events"
        async with httpx.AsyncClient(timeout=2.0) as client:
            resp = await client.get(url)
            resp.raise_for_status()
            return resp.json()
    except Exception:
        return {"produced": [], "consumed": []}


@app.get("/api/session/{session_id}/aggregates")
async def get_session_aggregates(session_id: str):
    """Proxy the app's /aggregates (postgres event_counts) for the load console."""
    _EMPTY = {"aggregates": [], "total_events": 0, "distinct_types": 0}
    try:
        info = session_manager.get_session_info(session_id)
        if not info or info.get("scenario") != "stream_proc":
            return _EMPTY
        base_url = await _resolve_kafka_app_url(session_id)
        if not base_url:
            return _EMPTY
        async with httpx.AsyncClient(timeout=2.0) as client:
            resp = await client.get(f"{base_url}/aggregates")
            resp.raise_for_status()
            return resp.json()
    except Exception:
        return _EMPTY


# ── Kafka Control (proxy to app) ───────────────────────────────────────────────

async def _resolve_kafka_app_url(session_id: str) -> Optional[str]:
    """Resolve the app host/port for kafka control proxying. Returns base URL or None."""
    backend = session_manager.backend
    if not backend:
        return None
    app_port = await session_manager.get_container_port(session_id, "app", 8080)
    app_host = "localhost"
    if app_port is None:
        fly_ip = getattr(backend, 'get_app_ip', lambda _: None)(session_id)
        if fly_ip:
            app_host = f"[{fly_ip}]"
            app_port = 8080
    if app_port is None:
        return None
    return f"http://{app_host}:{app_port}"


@app.post("/api/session/{session_id}/kafka/consumers")
async def kafka_consumers_set(session_id: str, body: dict):
    try:
        info = session_manager.get_session_info(session_id)
        if not info or info.get('scenario', '') != 'stream_proc':
            return {"count": None}
        base_url = await _resolve_kafka_app_url(session_id)
        if not base_url:
            return {"count": None}
        async with httpx.AsyncClient(timeout=10.0) as client:
            resp = await client.post(f"{base_url}/control/consumers", json=body)
            resp.raise_for_status()
            return resp.json()
    except Exception:
        return {"count": None}


@app.post("/api/session/{session_id}/kafka/consumers/kill")
async def kafka_consumers_kill(session_id: str):
    try:
        info = session_manager.get_session_info(session_id)
        if not info or info.get('scenario', '') != 'stream_proc':
            return {"count": None}
        base_url = await _resolve_kafka_app_url(session_id)
        if not base_url:
            return {"count": None}
        async with httpx.AsyncClient(timeout=10.0) as client:
            resp = await client.post(f"{base_url}/control/consumers/kill")
            resp.raise_for_status()
            return resp.json()
    except Exception:
        return {"count": None}


@app.post("/api/session/{session_id}/kafka/partitions")
async def kafka_partitions_set(session_id: str, body: dict):
    try:
        info = session_manager.get_session_info(session_id)
        if not info or info.get('scenario', '') != 'stream_proc':
            return {"partitions": None}
        base_url = await _resolve_kafka_app_url(session_id)
        if not base_url:
            return {"partitions": None}
        async with httpx.AsyncClient(timeout=10.0) as client:
            resp = await client.post(f"{base_url}/control/partitions", json=body)
            resp.raise_for_status()
            return resp.json()
    except Exception:
        return {"partitions": None}


@app.post("/api/session/{session_id}/kafka/pubsub")
async def kafka_pubsub_toggle(session_id: str, body: dict):
    try:
        info = session_manager.get_session_info(session_id)
        if not info or info.get('scenario', '') != 'stream_proc':
            return {"enabled": False}
        base_url = await _resolve_kafka_app_url(session_id)
        if not base_url:
            return {"enabled": False}
        async with httpx.AsyncClient(timeout=10.0) as client:
            resp = await client.post(f"{base_url}/control/pubsub", json=body)
            resp.raise_for_status()
            return resp.json()
    except Exception:
        return {"enabled": False}


@app.get("/api/session/{session_id}/kafka/state")
async def kafka_state_get(session_id: str):
    try:
        info = session_manager.get_session_info(session_id)
        if not info or info.get('scenario', '') != 'stream_proc':
            return {"partitions": [], "analytics": {"members": 0, "lag": 0}, "pubsub": {"enabled": False, "members": 0, "lag": 0, "consumed": 0}}
        base_url = await _resolve_kafka_app_url(session_id)
        if not base_url:
            return {"partitions": [], "analytics": {"members": 0, "lag": 0}, "pubsub": {"enabled": False, "members": 0, "lag": 0, "consumed": 0}}
        async with httpx.AsyncClient(timeout=3.0) as client:
            resp = await client.get(f"{base_url}/kafka-state")
            resp.raise_for_status()
            return resp.json()
    except Exception:
        return {"partitions": [], "analytics": {"members": 0, "lag": 0}, "pubsub": {"enabled": False, "members": 0, "lag": 0, "consumed": 0}}


# ── Heartbeat WebSocket ───────────────────────────────────────────────────────

@app.websocket("/api/session/{session_id}/heartbeat")
async def heartbeat_ws(websocket: WebSocket, session_id: str):
    await websocket.accept()

    info = session_manager.get_session_info(session_id)
    if not info:
        # Try to recover from saved state before giving up
        saved = await session_manager.find_saved_by_session_id(session_id)
        if saved:
            try:
                await session_manager.recover_session(saved)
                info = session_manager.get_session_info(session_id)
            except Exception as e:
                logger.warning("Heartbeat recovery failed for %s: %s", session_id[:8], e)

    if not info:
        try:
            await websocket.send_text(json.dumps({"error": "session not found"}))
        except (WebSocketDisconnect, Exception):
            return
        await websocket.close(code=4004)
        return

    # If the session machines were suspended while the tab was closed, wake
    # them before counting this reconnect as live. Blocks up to ~30s.
    try:
        await session_manager.ensure_resumed(session_id)
    except Exception as e:
        logger.warning("ensure_resumed failed for %s: %s", session_id[:8], e)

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


MAX_DIAGNOSE_CALLS = 30  # per-session Opus call cap

@app.post("/api/session/{session_id}/diagnose")
async def diagnose(session_id: str, body: DiagnoseBody, x_user_tag: str = Header("")):
    info = session_manager.get_session_info(session_id)
    if not info:
        raise HTTPException(status_code=404, detail="session not found")
    _verify_session_ownership(session_id, x_user_tag or None)

    # Cost guardrail: per-session Opus call cap
    call_count = info.get("diagnose_calls", 0)
    if call_count >= MAX_DIAGNOSE_CALLS:
        return {
            "reply": "You've reached the limit of diagnostic calls for this session. Start a new session to continue.",
            "intent_detected": None, "next_state": None, "show_hint": False,
        }
    session_manager._sessions[session_id]["diagnose_calls"] = call_count + 1

    api_key = os.getenv("ANTHROPIC_API_KEY")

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
    try:
        response = client.messages.create(
            model=os.getenv("ANTHROPIC_MODEL", "claude-opus-4-5-20250514"),
            max_tokens=512,
            system=system,
            messages=messages,
        )
        reply = response.content[0].text
    except anthropic.RateLimitError:
        logger.warning(f"[session={session_id}] Anthropic rate limit exceeded")
        return {
            "reply": "The Socratic tutor is temporarily unavailable — API error. Please try again in a moment.",
            "intent_detected": None,
            "next_state": None,
            "show_hint": False,
        }
    except anthropic.APITimeoutError:
        logger.warning(f"[session={session_id}] Anthropic API timeout")
        return {
            "reply": "The Socratic tutor is temporarily unavailable — API error. Please try again in a moment.",
            "intent_detected": None,
            "next_state": None,
            "show_hint": False,
        }
    except anthropic.APIError as e:
        logger.warning(f"[session={session_id}] Anthropic API error: {e}")
        return {
            "reply": "The Socratic tutor is temporarily unavailable — API error. Please try again in a moment.",
            "intent_detected": None,
            "next_state": None,
            "show_hint": False,
        }
    return {"reply": reply, "intent_detected": None, "next_state": None, "show_hint": False}


# ── AI Assist (NVIDIA Qwen) ───────────────────────────────────────────────────

class AssistBody(BaseModel):
    message: str
    history: list = []
    code_context: Optional[dict] = None
    terminal_context: Optional[str] = None


@app.post("/api/session/{session_id}/assist")
async def assist(session_id: str, body: AssistBody, x_user_tag: str = Header("")):
    _verify_session_ownership(session_id, x_user_tag or None)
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
async def set_traffic(session_id: str, body: TrafficBody, x_user_tag: str = Header("")):
    _verify_session_ownership(session_id, x_user_tag or None)
    result = await session_manager.start_traffic(session_id, body.virtual_users)
    return result


# ── Terminal WebSocket (SessionBackend) ──────────────────────────────────────

@app.websocket("/api/session/{session_id}/terminal/{service}")
async def terminal_ws(websocket: WebSocket, session_id: str, service: str):
    await websocket.accept()
    backend = session_manager.backend
    if not backend:
        try:
            await websocket.send_json({"type": "status", "level": "error", "message": "no backend loaded"})
            await websocket.close(code=4004)
        except RuntimeError:
            pass
        return

    bid = _resolve_sid(session_id)
    info = session_manager.get_session_info(session_id)
    if not info:
        try:
            await websocket.send_json({"type": "status", "level": "error", "message": "session not found"})
            await websocket.close(code=4004)
        except RuntimeError:
            pass
        return

    async def send_status(message: str, level: str = "info") -> None:
        try:
            await websocket.send_json({"type": "status", "level": level, "message": message})
        except Exception:
            logger.warning("send_status failed: %s", traceback.format_exc())

    # Wait for boot only when still marked booting; postgres can attach once container exists
    boot_status = session_manager._sessions.get(session_id, {}).get("boot_status")
    if boot_status == "booting" and service not in ("postgres",):
        await send_status("waiting for session boot")
        try:
            await session_manager.wait_for_boot(session_id, timeout=180.0)
        except Exception as e:
            await send_status(str(e), level="error")
            try:
                await websocket.close(code=4005)
            except RuntimeError:
                pass
            return
    elif boot_status == "booting" and service == "postgres":
        await send_status("waiting for postgres")
        deadline = time.time() + 90.0
        while time.time() < deadline:
            info = session_manager.get_session_info(session_id)
            if info and info.get("boot_status") == "ready":
                break
            if info and info.get("boot_status") == "error":
                await send_status("session boot failed", level="error")
                await websocket.close(code=4005)
                return
            await asyncio.sleep(0.5)

    # Connecting to a component that isn't part of the current state must fail
    # fast with a clear message — otherwise the exec recovery loop below treats
    # the missing container as a crash and tears down the whole session.
    running = set(info.get("running_components") or [])
    if running and service not in running:
        await send_status(
            f"'{service}' is not part of this state — available: {', '.join(sorted(running))}",
            level="error",
        )
        try:
            await websocket.close(code=4004)
        except RuntimeError:
            pass
        return

    scenario = info.get("scenario", "url_shortener")
    db_name = catalog_data.scenario_db_name(scenario)
    # Kafka console is built inline rather than baked into the image (the old
    # /kafka-console.sh lived in the retired per-state stream_proc image; the
    # standalone sc/kafka image doesn't carry it).
    kafka_console = r"""
export PATH=/opt/kafka/bin:$PATH
# The broker advertises its Fly internal hostname in metadata responses. JVM
# clients redirect there after bootstrap, so the hostname must resolve from
# inside the container — add it to /etc/hosts pointing to 127.0.0.1.
KAFKA_ADV_HOST=$(grep '^advertised.listeners' /opt/kafka/config/kraft/server.properties 2>/dev/null \
    | sed 's/.*PLAINTEXT:\/\///' | cut -d: -f1)
if [ -n "$KAFKA_ADV_HOST" ] && [ "$KAFKA_ADV_HOST" != "localhost" ]; then
    echo "127.0.0.1 $KAFKA_ADV_HOST" >> /etc/hosts 2>/dev/null || true
fi
mkdir -p /root/kafka-zdotdir
cat > /root/kafka-zdotdir/.zshrc <<'ZRC'
export PATH=/opt/kafka/bin:$PATH
alias topics='kafka-topics.sh --bootstrap-server localhost:9092'
alias groups='kafka-consumer-groups.sh --bootstrap-server localhost:9092'
alias consume='kafka-console-consumer.sh --bootstrap-server localhost:9092 --topic events'
PROMPT='kafka> '
ZRC
cat <<'BANNER'
=== Kafka console ===

  topics --list                          # list topics
  topics --describe --topic events       # describe a topic
  groups --describe --all-groups         # show consumer group lag
  consume --from-beginning               # tail the events topic

  (also: kafka-topics.sh, kafka-consumer-groups.sh, kafka-console-consumer.sh)

BANNER
export ZDOTDIR=/root/kafka-zdotdir
exec zsh -i
"""
    # Elasticsearch console: ES image ships no dedicated CLI, so expose curl
    # helpers against the local node (bash function survives arguments,
    # aliases don't).
    es_console = r"""
cat > /tmp/.es_bashrc <<'BRC'
es() { curl -s "http://localhost:9200$1" "${@:2}"; echo; }
alias health='es /_cluster/health?pretty'
alias indices='es "/_cat/indices?v"'
alias shards='es "/_cat/shards?v"'
alias count='es /jobs/_count?pretty'
search() { es "/jobs/_search?pretty" -H 'Content-Type: application/json' -d "{\"query\":{\"match\":{\"title\":\"$*\"}}}"; }
PS1='es> '
BRC
cat <<'BANNER'
=== Elasticsearch console ===

  health                       # cluster health
  indices                      # list indices (doc counts, size)
  shards                       # shard assignment
  count                        # docs in the jobs index
  search <terms>               # full-text search the jobs index
  es /jobs/_mapping?pretty     # raw API: es <path> [curl args]

BANNER
exec bash --rcfile /tmp/.es_bashrc -i
"""
    # LocalStack S3 console: awslocal wraps the aws CLI pointed at the
    # local endpoint.
    s3_console = r"""
cat > /tmp/.s3_bashrc <<'BRC'
alias buckets='awslocal s3 ls'
alias objects='awslocal s3 ls s3://blobs --recursive --human-readable'
alias usage='awslocal s3 ls s3://blobs --recursive --summarize | tail -2'
s3() { awslocal s3 "$@"; }
s3api() { awslocal s3api "$@"; }
PS1='s3> '
BRC
cat <<'BANNER'
=== S3 (LocalStack) console ===

  buckets                          # list buckets
  objects                          # list objects in the blobs bucket
  usage                            # object count + total size
  s3 cp s3://blobs/<key> /tmp/f    # download an object
  s3api head-object --bucket blobs --key <key>

  (awslocal = aws CLI against this LocalStack node)

BANNER
exec bash --rcfile /tmp/.s3_bashrc -i
"""
    # Cassandra console: image ships cqlsh + nodetool. Wait for the native
    # transport (CQL) to come up — the node takes ~60-90s to boot — then drop
    # into bash with cqlsh / nodetool helpers.
    cassandra_console = r"""
# On Fly the native transport binds the concrete 6PN IPv6; on local Docker it's
# 127.0.0.1. Discover the right host, then wait for 9042 with nc (no JVM — the
# wait loop must not spawn a nodetool JVM every second on a constrained node).
CQLHOST=127.0.0.1
SIXPN=$(ip -6 addr show scope global 2>/dev/null | grep -oE 'fdaa:[0-9a-f:]+' | head -1)
NT="nodetool"
if [ -n "$SIXPN" ]; then CQLHOST=$SIXPN; NT="nodetool -h ::1"; fi
echo "waiting for Cassandra native transport (CQL) on $CQLHOST..."
until nc -z "$CQLHOST" 9042 2>/dev/null; do sleep 1; done
cat > /tmp/.cql_bashrc <<BRC
export CQLHOST=$CQLHOST
alias cql="cqlsh \$CQLHOST"
alias tables="cqlsh \$CQLHOST -e 'DESCRIBE TABLES;'"
alias pastes="cqlsh \$CQLHOST -e 'SELECT paste_id,title FROM pastebin.pastes LIMIT 20;'"
alias tablestats="$NT tablestats pastebin.pastes"
alias compactionstats="$NT compactionstats"
alias info="$NT info"
alias tpstats="$NT tpstats"
PS1='cassandra> '
BRC
cat <<'BANNER'
=== Cassandra console ===

  cql                                    # open CQL shell (then: USE pastebin;)
  tables                                 # list tables
  pastes                                 # sample rows from pastebin.pastes
  tablestats                             # nodetool tablestats — SSTables, memtable, space
  compactionstats                        # nodetool compactionstats — pending/active compactions
  info                                   # nodetool info — heap, load, uptime
  tpstats                                # nodetool tpstats — thread-pool / dropped messages

BANNER
exec bash --rcfile /tmp/.cql_bashrc -i
"""
    shell_map = {
        "postgres": ["sh", "-c",
            "until pg_isready -U postgres -h 127.0.0.1 -q 2>/dev/null; do sleep 0.5; done; "
            f"psql -U postgres -d {db_name} "
            '--variable=PROMPT1="sql> " --variable=PROMPT2="sql> "'],
        "redis": ["redis-cli"],
        "cassandra": ["sh", "-c", cassandra_console],
        "kafka": ["sh", "-c", kafka_console],
        "elasticsearch": ["sh", "-c", es_console],
        "s3": ["sh", "-c", s3_console],
        "app": ["/usr/bin/zsh"],
    }
    shell_cmd = shell_map.get(service, ["/bin/sh"])

    async def _create_exec():
        deadline = time.time() + 60
        recovery_attempts = 0
        MAX_RECOVERY = 3
        retry_delay = 1.0

        while time.time() < deadline:
            try:
                return await backend.exec_in_component(bid, service, shell_cmd, tty=True)
            except Exception as e:
                msg = str(e)

                if "not running" in msg.lower() or "no such container" in msg.lower() or "not found" in msg.lower():
                    recovery_attempts += 1
                    if recovery_attempts > MAX_RECOVERY:
                        await send_status("Container unreachable — create a new session", level="error")
                        return None

                    action = "starting" if "not running" in msg.lower() else "recreating"
                    await send_status(f"container {action} (attempt {recovery_attempts}/{MAX_RECOVERY})")
                    if recovery_attempts == MAX_RECOVERY:
                        try:
                            await backend.destroy_session(bid)
                        except Exception:
                            pass
                    await session_manager.ensure_containers(session_id)
                    await asyncio.sleep(min(retry_delay, 8.0))
                    retry_delay = min(retry_delay * 1.5, 8.0)
                    continue

                await send_status("waiting for container")
                await asyncio.sleep(min(retry_delay, 3.0))
                retry_delay = min(retry_delay * 1.3, 3.0)

        return None

    await send_status(f"connecting to {service}")
    exec_handle = await _create_exec()
    if exec_handle is None:
        await send_status("Container did not start in time", level="error")
        try:
            await websocket.close(code=4005)
        except RuntimeError:
            pass
        return

    await send_status(f"connected to {service}", level="connected")

    WS_PING_S = 15
    exec_dead = asyncio.Event()

    async def read_from_exec():
        while True:
            try:
                data = await exec_handle.recv()
                if not data:
                    break
                await websocket.send_bytes(data)
            except Exception:
                break
        exec_dead.set()

    async def ws_ping():
        while True:
            await asyncio.sleep(WS_PING_S)
            try:
                await websocket.send_json({"type": "ping"})
            except Exception:
                return

    reader_task = asyncio.create_task(read_from_exec())
    ping_task = asyncio.create_task(ws_ping())

    try:
        while True:
            recv_task = asyncio.ensure_future(websocket.receive_bytes())
            dead_task = asyncio.ensure_future(exec_dead.wait())
            done, pending = await asyncio.wait(
                {recv_task, dead_task},
                return_when=asyncio.FIRST_COMPLETED,
            )
            for t in pending:
                t.cancel()
            if exec_dead.is_set():
                break
            if recv_task in done:
                try:
                    data = recv_task.result()
                except Exception:
                    break
                try:
                    await exec_handle.send(data)
                except Exception:
                    break
    except WebSocketDisconnect:
        pass
    finally:
        for task in [reader_task, ping_task]:
            task.cancel()
        await asyncio.gather(reader_task, ping_task, return_exceptions=True)
        try:
            await exec_handle.close()
        except Exception:
            pass


# ── Config Apply ───────────────────────────────────────────────────────────────

class ConfigBody(BaseModel):
    filename: str
    content: str


@app.post("/api/session/{session_id}/config")
async def apply_config(session_id: str, body: ConfigBody, x_user_tag: str = Header("")):
    backend = session_manager.backend
    if not backend:
        raise HTTPException(status_code=503, detail="no backend loaded")

    info = session_manager.get_session_info(session_id)
    if not info:
        raise HTTPException(status_code=404, detail="session not found")
    _verify_session_ownership(session_id, x_user_tag or None)
    bid = _resolve_sid(session_id)
    t0 = time.time()

    prefix = body.filename.split("/")[0]
    if prefix == "postgres":
        dest = "/etc/postgresql/" + body.filename.split("/", 1)[-1]
        reload_cmd = ["psql", "-U", "postgres", "-c", "SELECT pg_reload_conf();"]
        reloaded_service = "postgres"
        target_component = "postgres"
    elif prefix == "redis":
        dest = "/etc/redis/" + body.filename.split("/", 1)[-1]
        reload_cmd = ["redis-cli", "CONFIG", "REWRITE"]
        reloaded_service = "redis"
        target_component = "redis"
    else:
        dest = f"/app/{body.filename}"
        reload_cmd = ["supervisorctl", "restart", "app"]
        reloaded_service = "app"
        target_component = "app"

    # ── APP compile guard: syntax-check .py files BEFORE writing to live path ──
    if target_component == "app" and body.filename.endswith(".py"):
        tmp_path = f"/tmp/sc_check_{uuid.uuid4().hex}.py"
        encoded = base64.b64encode(body.content.encode()).decode()
        write_tmp_cmd = ["sh", "-c", f"echo {encoded} | base64 -d > {tmp_path}"]
        try:
            handle = await backend.exec_in_component(bid, target_component, write_tmp_cmd, tty=False)
            output = b""
            while True:
                chunk = await handle.recv()
                if not chunk:
                    break
                output += chunk
            await handle.close()
        except Exception as e:
            return {
                "ok": False,
                "reloaded_service": reloaded_service,
                "reload_ms": int((time.time() - t0) * 1000),
                "status": "fatal",
                "error": f"temp write failed: {e}",
                "log_tail": None,
            }

        compile_cmd = ["python3", "-m", "py_compile", tmp_path]
        try:
            handle = await backend.exec_in_component(bid, target_component, compile_cmd, tty=False)
            compile_output = b""
            while True:
                chunk = await handle.recv()
                if not chunk:
                    break
                compile_output += chunk
            await handle.close()
        except Exception as e:
            # cleanup temp file
            try:
                h = await backend.exec_in_component(bid, target_component, ["rm", "-f", tmp_path], tty=False)
                await h.recv()
                await h.close()
            except Exception:
                pass
            return {
                "ok": False,
                "reloaded_service": reloaded_service,
                "reload_ms": int((time.time() - t0) * 1000),
                "status": "compile_error",
                "error": f"compile exec failed: {e}",
                "log_tail": None,
            }

        if compile_output.strip():
            # py_compile produced stderr — syntax/compile error
            err_text = compile_output.decode(errors="replace")
            # scrub temp path noise from error for readability
            err_text = err_text.replace(tmp_path, body.filename)
            # cleanup temp file
            try:
                h = await backend.exec_in_component(bid, target_component, ["rm", "-f", tmp_path], tty=False)
                await h.recv()
                await h.close()
            except Exception:
                pass
            return {
                "ok": False,
                "reloaded_service": reloaded_service,
                "reload_ms": int((time.time() - t0) * 1000),
                "status": "compile_error",
                "error": err_text.strip() or "compile error",
                "log_tail": None,
            }

        # compile passed — clean up temp file
        try:
            h = await backend.exec_in_component(bid, target_component, ["rm", "-f", tmp_path], tty=False)
            await h.recv()
            await h.close()
        except Exception:
            pass

    # ── Write content to destination ──
    encoded = base64.b64encode(body.content.encode()).decode()
    write_cmd = ["sh", "-c", f"echo {encoded} | base64 -d > {dest}"]

    try:
        handle = await backend.exec_in_component(bid, target_component, write_cmd, tty=False)
        output = b""
        while True:
            chunk = await handle.recv()
            if not chunk:
                break
            output += chunk
        await handle.close()
    except Exception as e:
        return {
            "ok": False,
            "reloaded_service": reloaded_service,
            "reload_ms": int((time.time() - t0) * 1000),
            "status": "fatal",
            "error": f"write failed: {e}",
            "log_tail": None,
        }

    # ── Reload / restart ──
    if target_component in ("postgres", "redis"):
        # config-only reload, no process restart
        try:
            handle = await backend.exec_in_component(bid, target_component, reload_cmd, tty=False)
            await handle.recv()
            await handle.close()
        except Exception:
            pass
        return {
            "ok": True,
            "reloaded_service": reloaded_service,
            "reload_ms": int((time.time() - t0) * 1000),
            "status": "reloaded",
            "error": None,
            "log_tail": None,
        }

    # ── APP: restart via supervisorctl then poll for readiness ──
    try:
        handle = await backend.exec_in_component(bid, target_component, reload_cmd, tty=False)
        await handle.recv()
        await handle.close()
    except Exception as e:
        return {
            "ok": False,
            "reloaded_service": reloaded_service,
            "reload_ms": int((time.time() - t0) * 1000),
            "status": "fatal",
            "error": f"supervisor restart failed: {e}",
            "log_tail": None,
        }

    # Poll supervisorctl status app up to 10 times (~0.5s apart)
    final_status = None
    for _ in range(10):
        await asyncio.sleep(0.5)
        try:
            handle = await backend.exec_in_component(
                bid, target_component, ["supervisorctl", "status", "app"], tty=False
            )
            status_out = b""
            while True:
                chunk = await handle.recv()
                if not chunk:
                    break
                status_out += chunk
            await handle.close()
            status_text = status_out.decode(errors="replace")
            if "RUNNING" in status_text:
                final_status = "running"
                break
            elif "FATAL" in status_text:
                final_status = "fatal"
                break
            elif "BACKOFF" in status_text:
                final_status = "fatal"
                break
            # "STARTING" → keep polling
        except Exception:
            continue

    if final_status == "running":
        return {
            "ok": True,
            "reloaded_service": reloaded_service,
            "reload_ms": int((time.time() - t0) * 1000),
            "status": "running",
            "error": None,
            "log_tail": None,
        }

    # App failed to start — fetch log tail
    log_tail = None
    try:
        handle = await backend.exec_in_component(
            bid, target_component, ["tail", "-n", "40", "/var/log/supervisor/app.log"], tty=False
        )
        log_out = b""
        while True:
            chunk = await handle.recv()
            if not chunk:
                break
            log_out += chunk
        await handle.close()
        if log_out.strip():
            log_tail = log_out.decode(errors="replace")
    except Exception:
        pass

    return {
        "ok": False,
        "reloaded_service": reloaded_service,
        "reload_ms": int((time.time() - t0) * 1000),
        "status": "fatal",
        "error": "app failed to start after reload",
        "log_tail": log_tail,
    }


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
    for candidate in [base / filename, base / "app" / filename, shared_app, _INFRA_BASE / scenario / filename]:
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
    commands = list(CHEATSHEETS.get(service, []))
    if service == "postgres":
        info = session_manager.get_session_info(session_id)
        if info:
            scenario = info.get("scenario", "url_shortener")
            db_name = catalog_data.scenario_db_name(scenario)
            commands.append(
                f"SELECT datname, numbackends, xact_commit FROM pg_stat_database WHERE datname='{db_name}';"
            )
    return {"service": service, "commands": commands}


# ── Internals ──────────────────────────────────────────────────────────────────

@app.get("/api/session/{session_id}/internals/postgres")
async def internals_postgres(session_id: str):
    info = session_manager.get_session_info(session_id)
    if not info:
        raise HTTPException(status_code=404, detail="session not found")
    backend = session_manager.backend
    if not backend:
        raise HTTPException(status_code=503, detail="no backend loaded")
    scenario = info.get("scenario", "url_shortener")
    return await mc.postgres_internals(backend, session_id, scenario)


@app.get("/api/session/{session_id}/internals/redis")
async def internals_redis(session_id: str):
    if not session_manager.get_session_info(session_id):
        raise HTTPException(status_code=404, detail="session not found")
    backend = session_manager.backend
    if not backend:
        raise HTTPException(status_code=503, detail="no backend loaded")
    return await mc.redis_internals(backend, session_id)


@app.get("/api/session/{session_id}/internals/kafka")
async def internals_kafka(session_id: str):
    if not session_manager.get_session_info(session_id):
        raise HTTPException(status_code=404, detail="session not found")
    backend = session_manager.backend
    if not backend:
        raise HTTPException(status_code=503, detail="no backend loaded")
    result = await mc.kafka_internals(backend, session_id)

    # Merge kafka-state data (member assignments, analytics, pubsub) from the app
    if result.get("available"):
        try:
            base_url = await _resolve_kafka_app_url(session_id)
            if base_url:
                async with httpx.AsyncClient(timeout=3.0) as client:
                    state_resp = await client.get(f"{base_url}/kafka-state")
                    state_resp.raise_for_status()
                    state_data = state_resp.json()
                    # Build a lookup: partition number -> member
                    member_by_partition = {
                        p["partition"]: p.get("member", "-")
                        for p in state_data.get("partitions", [])
                    }
                    # Attach member to each existing partition
                    for p in result.get("partitions", []):
                        pn = p.get("partition")
                        if pn is not None:
                            p["member"] = member_by_partition.get(pn, "-")
                    # Attach analytics and pubsub summaries
                    result["analytics"] = state_data.get("analytics", {"members": 0, "lag": 0})
                    result["pubsub"] = state_data.get("pubsub", {"enabled": False, "members": 0, "lag": 0, "consumed": 0})
        except Exception:
            # If kafka-state fetch fails, keep existing result as-is
            pass

    return result


@app.get("/api/session/{session_id}/internals/cassandra")
async def internals_cassandra(session_id: str):
    """Cassandra LSM-tree internals — write path pipeline + live compaction stats.

    Reads real state from the Cassandra container via `nodetool tablestats` and
    `nodetool compactionstats`: memtable size, SSTable count, pending/active
    compactions, space used. No simulation.
    """
    if not session_manager.get_session_info(session_id):
        raise HTTPException(status_code=404, detail="session not found")
    backend = session_manager.backend
    if not backend:
        raise HTTPException(status_code=503, detail="no backend loaded")

    import cassandra_parser
    return await cassandra_parser.get_cassandra_internals(backend, session_id)


@app.get("/api/session/{session_id}/internals/elasticsearch")
async def internals_elasticsearch(session_id: str):
    """Elasticsearch internals — index lag, shard assignment, query explain, doc count.

    Gathers index stats via the Job Board (search) app's /es-stats endpoint and
    supplements with detailed ES cluster health, shard assignment, and query
    explain data by exec'ing ES API calls inside the app container.
    """
    if not session_manager.get_session_info(session_id):
        raise HTTPException(status_code=404, detail="session not found")
    backend = session_manager.backend
    if not backend:
        raise HTTPException(status_code=503, detail="no backend loaded")

    # Resolve app container connectivity
    app_port = await session_manager.get_container_port(session_id, "app", 8080)
    app_host = "localhost"
    if app_port is None:
        fly_ip = getattr(backend, 'get_app_ip', lambda _: None)(session_id)
        if fly_ip:
            app_host = f"[{fly_ip}]"
            app_port = 8080

    import elasticsearch_parser
    return await elasticsearch_parser.get_elasticsearch_internals(
        backend, session_id, app_port=app_port, app_host=app_host,
    )


# ── Logs SSE stream (push-based, reads from session manager's log queue) ─────

@app.get("/api/session/{session_id}/logs")
async def logs_stream(session_id: str, grep: str = "", caseSensitive: bool = False, regexMode: bool = False):
    async def event_generator():
        info = session_manager.get_session_info(session_id)
        if not info:
            yield f"data: {json.dumps({'error': 'session not found'})}\n\n"
            return

        # Drain replay buffer first (apply grep filter if active)
        recent = session_manager.get_recent_logs(session_id)
        if recent:
            if grep:
                filtered = []
                for entry in recent:
                    text = f"{entry.get('t', '')} {entry.get('level', '')}"
                    if regexMode:
                        try:
                            flags = 0 if caseSensitive else re.IGNORECASE
                            if re.search(grep, text, flags):
                                filtered.append(entry)
                        except re.error:
                            pass
                    else:
                        term = grep if caseSensitive else grep.lower()
                        haystack = text if caseSensitive else text.lower()
                        if term in haystack:
                            filtered.append(entry)
                recent = filtered
            if recent:
                yield f"data: {json.dumps({'logs': recent})}\n\n"

        queue = session_manager.get_log_queue(session_id)
        if queue is None:
            yield f"data: {json.dumps({'error': 'no log queue for session'})}\n\n"
            return

        while True:
            if not session_manager.get_session_info(session_id):
                yield f"data: {json.dumps({'error': 'session destroyed'})}\n\n"
                return
            try:
                entry = await asyncio.wait_for(queue.get(), timeout=30)
                # Apply grep filter client-side if specified
                if grep:
                    text = f"{entry.get('t', '')} {entry.get('level', '')}"
                    if regexMode:
                        try:
                            flags = 0 if caseSensitive else re.IGNORECASE
                            if not re.search(grep, text, flags):
                                continue
                        except re.error:
                            # Invalid regex, treat as no match
                            continue
                    else:
                        term = grep if caseSensitive else grep.lower()
                        haystack = text if caseSensitive else text.lower()
                        if term not in haystack:
                            continue
                yield f"data: {json.dumps({'logs': [entry]})}\n\n"
            except asyncio.TimeoutError:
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
