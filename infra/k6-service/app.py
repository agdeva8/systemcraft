import asyncio
import base64
import logging
import os
import signal
from typing import Any, Optional

from fastapi import FastAPI, HTTPException
from pydantic import BaseModel

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s %(levelname)s %(message)s",
)
logger = logging.getLogger("k6-service")

app = FastAPI()

_procs: dict[str, asyncio.subprocess.Process] = {}
_logs: dict[str, Any] = {}

K6_BIN = "/usr/bin/k6"


class RunRequest(BaseModel):
    session_id: str
    rps: int
    script_b64: str
    target_url: str
    env_overrides: dict = {}


class StopRequest(BaseModel):
    session_id: str


def _kill_proc(session_id: str) -> None:
    proc = _procs.get(session_id)
    if proc is None:
        return
    try:
        if proc.returncode is None:
            proc.kill()
    except ProcessLookupError:
        pass
    del _procs[session_id]
    log_fh = _logs.pop(session_id, None)
    if log_fh is not None:
        log_fh.close()
    _cleanup_script(session_id)


def _cleanup_script(session_id: str) -> None:
    for suffix in (".js", ".log"):
        path = f"/tmp/k6_{session_id}{suffix}"
        try:
            os.remove(path)
        except FileNotFoundError:
            pass


@app.get("/health")
async def health():
    return {"status": "ok"}


@app.post("/run")
async def run(req: RunRequest):
    logger.info("RUN session=%s rps=%d target_url=%s env_overrides=%s",
                req.session_id, req.rps, req.target_url, req.env_overrides)

    _kill_proc(req.session_id)

    try:
        script_bytes = base64.b64decode(req.script_b64)
    except Exception as exc:
        logger.error("Bad base64 script for session=%s: %s", req.session_id, exc)
        raise HTTPException(status_code=400, detail=f"Invalid base64 script: {exc}")

    script_path = f"/tmp/k6_{req.session_id}.js"
    with open(script_path, "wb") as f:
        f.write(script_bytes)
    logger.info("Script written to %s (%d bytes)", script_path, len(script_bytes))

    env = os.environ.copy()
    env["K6_RPS"] = str(req.rps)
    env["TARGET_URL"] = req.target_url
    env.update(req.env_overrides)

    log_path = f"/tmp/k6_{req.session_id}.log"
    log_fh = open(log_path, "a")
    proc = await asyncio.create_subprocess_exec(
        K6_BIN, "run", script_path,
        env=env,
        stdout=log_fh,
        stderr=log_fh,
    )
    _procs[req.session_id] = proc
    _logs[req.session_id] = log_fh
    logger.info("k6 spawned pid=%d session=%s", proc.pid, req.session_id)

    # Watch for early exit in background
    asyncio.create_task(_watch_proc(req.session_id, proc))

    return {"ok": True}


async def _watch_proc(session_id: str, proc: asyncio.subprocess.Process) -> None:
    returncode = await proc.wait()
    logger.warning("k6 exited session=%s returncode=%d", session_id, returncode)
    log_fh = _logs.pop(session_id, None)
    if log_fh is not None:
        log_fh.flush()
        log_fh.close()
    _procs.pop(session_id, None)


@app.post("/stop")
async def stop(req: StopRequest):
    _kill_proc(req.session_id)
    return {"ok": True}


@app.get("/logs/{session_id}")
async def logs(session_id: str, tail: int = 100):
    log_path = f"/tmp/k6_{session_id}.log"
    try:
        with open(log_path) as f:
            lines = f.readlines()
        return {"lines": lines[-tail:]}
    except FileNotFoundError:
        return {"lines": []}


@app.get("/status/{session_id}")
async def status(session_id: str):
    proc = _procs.get(session_id)
    if proc is None:
        return {"running": False, "pid": None, "returncode": None}

    if proc.returncode is not None:
        rc = proc.returncode
        del _procs[session_id]
        log_fh = _logs.pop(session_id, None)
        if log_fh is not None:
            log_fh.close()
        _cleanup_script(session_id)
        logger.info("status check found dead proc session=%s returncode=%d", session_id, rc)
        return {"running": False, "pid": None, "returncode": rc}

    return {"running": True, "pid": proc.pid, "returncode": None}
