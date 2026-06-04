"""
docker_backend.py — SessionBackend via Docker Engine REST API over httpx.

Single-container-per-session model: each session = ONE container running
supervisord, which manages postgres, app, redis, etc. as sub-processes.

Connects to the local Docker daemon at unix:///var/run/docker.sock.
Exec and log streaming use Docker's HTTP connection hijacking with
multiplex framing, handled by docker_exec.py.
"""

import asyncio
import json
import logging
import os
import time
from typing import Any, AsyncIterator, Callable, Optional

import httpx

from session_backend import (
    ComponentBootError,
    ComponentNotFoundError,
    ComponentSpec,
    ExecError,
    ExecHandle,
    HealthCheck,
    NetworkError,
    QuotaExceededError,
    SessionBackend,
    SessionBackendError,
    SessionHealth,
    ComponentHealth,
)
from backends.docker_exec import ExecSocket, MultiplexReader
from backends.component_lifecycle import (
    LIFECYCLE,
    render_supervisor_program,
    build_env_rewrite_argv,
)

logger = logging.getLogger(__name__)

DOCKER_SOCK = os.getenv("DOCKER_SOCK", "/var/run/docker.sock")
DOCKER_API_VERSION = "v1.43"
STRICT_LOCAL = os.getenv("STRICT_LOCAL", "").lower() == "true"

# Standard ports exposed by the supervisord container
COMPONENT_PORTS = {"app": 8080, "postgres": 5432, "redis": 6379}


class DockerExecHandle:
    """ExecHandle backed by a Docker multiplex socket (tty=False)."""

    def __init__(self, sock: ExecSocket):
        self._sock = sock

    async def send(self, data: bytes) -> None:
        await self._sock.send(data)

    async def recv(self) -> bytes:
        return await self._sock.recv()

    async def close(self) -> None:
        await self._sock.close()


class TtyExecHandle:
    """ExecHandle backed by raw socket for TTY exec (tty=True, no multiplex framing).

    Docker sends raw bytes without any multiplex header when Tty=True.
    """

    def __init__(
        self,
        reader: asyncio.StreamReader,
        writer: asyncio.StreamWriter,
    ):
        self._reader = reader
        self._writer = writer
        self._closed = False

    async def send(self, data: bytes) -> None:
        if self._closed:
            return
        self._writer.write(data)
        await self._writer.drain()

    async def recv(self) -> bytes:
        try:
            return await self._reader.read(4096)
        except Exception:
            return b""

    async def close(self) -> None:
        if not self._closed:
            self._closed = True
            try:
                self._writer.close()
                await self._writer.wait_closed()
            except Exception:
                pass


class DockerBackend:
    """Docker Engine REST API — one supervisord container per session."""

    def __init__(self):
        self._api_base = f"http://docker/{DOCKER_API_VERSION}"

    # ------------------------------------------------------------------
    # httpx client
    # ------------------------------------------------------------------

    def _client(self) -> httpx.AsyncClient:
        transport = httpx.AsyncHTTPTransport(uds=DOCKER_SOCK)
        return httpx.AsyncClient(transport=transport, timeout=httpx.Timeout(30.0))

    async def _api(
        self,
        method: str,
        path: str,
        client: Optional[httpx.AsyncClient] = None,
        **kwargs,
    ) -> dict:
        """Call a Docker API endpoint, return parsed JSON."""
        url = f"{self._api_base}{path}"
        async def _do(c: httpx.AsyncClient):
            resp = await c.request(method, url, **kwargs)
            if resp.status_code >= 400 and resp.status_code != 404:
                body = resp.text[:500]
                if resp.status_code == 409:
                    logger.debug("Docker API 409: %s %s → %s", method, path, body)
                    raise QuotaExceededError(body)
                logger.warning("Docker API %s %s → %d: %s", method, path, resp.status_code, body)
                raise SessionBackendError(body)
            if resp.status_code == 404:
                logger.debug("Docker API 404: %s %s → %s", method, path, resp.text[:500])
            if resp.status_code == 204 or not resp.content:
                return {}
            try:
                return resp.json()
            except Exception:
                return {"body": resp.text}

        if client:
            return await _do(client)
        async with self._client() as c:
            return await _do(c)

    # ------------------------------------------------------------------
    # Raw socket for hijacked endpoints (exec, logs)
    # ------------------------------------------------------------------

    async def _hijacked_request(
        self,
        method: str,
        path: str,
        body: Optional[dict] = None,
    ) -> tuple[asyncio.StreamReader, asyncio.StreamWriter]:
        """Open a raw Unix socket, send an HTTP request with upgrade headers,
        read past the HTTP response, and return the raw reader/writer.

        After this returns, the socket carries Docker multiplex-framed data.
        """
        payload = ""
        if body is not None:
            payload = json.dumps(body)
        request_line = (
            f"{method} /{DOCKER_API_VERSION}{path} HTTP/1.1\r\n"
            f"Host: docker\r\n"
            f"Connection: Upgrade\r\n"
            f"Upgrade: tcp\r\n"
        )
        if payload:
            request_line += (
                f"Content-Type: application/json\r\n"
                f"Content-Length: {len(payload)}\r\n"
            )
        request_line += "\r\n"
        if payload:
            request_line += payload

        reader, writer = await asyncio.open_unix_connection(DOCKER_SOCK)
        writer.write(request_line.encode())
        await writer.drain()

        # Read past the HTTP response headers
        while True:
            line = await reader.readline()
            if not line or line == b"\r\n":
                break

        return reader, writer

    # ------------------------------------------------------------------
    # Container helpers
    # ------------------------------------------------------------------

    def _container_name(self, session_id: str) -> str:
        """Single session container — no component suffix."""
        return f"sc_{session_id}"

    async def _exec_cmd(
        self,
        session_id: str,
        cmd: list[str],
        tty: bool = False,
        timeout: float = 30.0,
    ) -> str:
        """Run a command in the session container and return stdout as string.

        Waits up to `timeout` seconds for each recv() chunk. Callers
        dealing with slow commands (e.g. Kafka health checks) can pass
        a higher timeout to avoid mid-stream truncation.
        """
        try:
            handle = await self.exec_in_component(session_id, "session", cmd, tty=tty)
            chunks: list[bytes] = []
            while True:
                try:
                    chunk = await asyncio.wait_for(handle.recv(), timeout=timeout)
                    if not chunk:
                        break
                    chunks.append(chunk)
                except asyncio.TimeoutError:
                    logger.debug(
                        "exec cmd timeout after %.1fs in %s: %s",
                        timeout, session_id[:8], cmd[0] if cmd else "?",
                    )
                    break
            await handle.close()
            return b"".join(chunks).decode(errors="replace")
        except ComponentNotFoundError:
            raise
        except Exception as e:
            logger.debug("exec cmd error in %s: %s", session_id[:8], e)
            return ""

    async def _pull_image(self, image: str, client: httpx.AsyncClient) -> None:
        """Pull a Docker image. No-op if already present."""
        if ":" not in image:
            image = f"{image}:latest"
        try:
            await self._api("GET", f"/images/{image}/json", client)
            return
        except Exception:
            pass
        logger.info("Pulling image %s", image)
        url = f"{self._api_base}/images/create?fromImage={image.replace(':latest', '')}&tag={image.split(':')[-1]}"
        resp = await client.post(url)
        async for _ in resp.aiter_lines():
            pass

    def _spec_to_container_config(self, spec: ComponentSpec) -> dict:
        """Convert a ComponentSpec to a Docker container create request body."""
        env_list = [f"{k}={v}" for k, v in spec.env.items()]
        exposed_ports = {p: {} for p in spec.ports}

        cfg: dict[str, Any] = {
            "Image": spec.image,
            "Env": env_list,
            "ExposedPorts": exposed_ports,
        }
        if spec.cmd:
            cfg["Cmd"] = spec.cmd
        if spec.hostname:
            cfg["Hostname"] = spec.hostname

        # Host config (resource limits, ports, volumes, restart)
        host_cfg: dict[str, Any] = {
            "Memory": spec.memory_mb * 1024 * 1024,
            "NanoCpus": int(spec.cpus * 1e9),
            "RestartPolicy": {"Name": "no"},
        }

        # Port bindings: auto-assign host port
        if spec.ports:
            host_cfg["PortBindings"] = {
                p: [{"HostPort": ""}] for p in spec.ports
            }

        if spec.volumes:
            host_cfg["Binds"] = [
                f"{host}:{container}" for host, container in spec.volumes.items()
            ]

        if STRICT_LOCAL:
            host_cfg["MemorySwap"] = spec.memory_mb * 1024 * 1024

        cfg["HostConfig"] = host_cfg
        return cfg

    async def _wait_running(
        self,
        session_id: str,
        client: httpx.AsyncClient,
        timeout: float = 30.0,
    ) -> None:
        """Poll container until running or timeout."""
        cname = self._container_name(session_id)
        deadline = time.time() + timeout
        while time.time() < deadline:
            try:
                data = await self._api("GET", f"/containers/{cname}/json", client)
            except Exception:
                await asyncio.sleep(0.3)
                continue
            if "message" in data and "No such container" in str(data.get("message", "")):
                raise ComponentBootError(f"session container does not exist")
            if data.get("State", {}).get("Running"):
                return
            await asyncio.sleep(0.3)
        raise ComponentBootError(f"session container did not start within {timeout}s")

    async def _wait_for_postgres(
        self,
        session_id: str,
        timeout: float = 90.0,
        on_progress: Optional[Callable[[str, str], None]] = None,
    ) -> None:
        """Wait until postgres accepts connections."""
        deadline = time.time() + timeout
        while time.time() < deadline:
            try:
                check = await self._exec_cmd(
                    session_id,
                    ["su", "-", "postgres", "-c", "psql -d postgres -c 'SELECT 1' -t"],
                )
                if "1" in check:
                    return
            except ComponentNotFoundError:
                raise
            except Exception:
                pass
            if on_progress:
                on_progress("postgres", "Waiting for postgres")
            await asyncio.sleep(0.4)
        raise ComponentBootError("postgres did not become ready in time")

    async def _wait_for_app(
        self,
        session_id: str,
        timeout: float = 120.0,
        on_progress: Optional[Callable[[str, str], None]] = None,
    ) -> None:
        """Wait until the app health endpoint responds with status ok."""
        deadline = time.time() + timeout
        while time.time() < deadline:
            try:
                status = await self._exec_cmd(
                    session_id,
                    ["supervisorctl", "status", "app"],
                )
                if status and "FATAL" in status:
                    await self._exec_cmd(session_id, ["supervisorctl", "restart", "app"])
                    await asyncio.sleep(2.0)
                    continue
                out = await self._exec_cmd(
                    session_id,
                    ["curl", "-sf", "--max-time", "3", "http://127.0.0.1:8080/health"],
                )
                if out.strip() and '"status"' in out:
                    if '"ok"' in out or '"starting"' in out:
                        return
            except ComponentNotFoundError:
                raise
            except Exception:
                pass
            if on_progress:
                on_progress("app", "Starting app server")
            await asyncio.sleep(0.5)
        log_tail = await self._exec_cmd(
            session_id,
            ["tail", "-15", "/var/log/supervisor/app.log"],
        )
        detail = log_tail.strip().splitlines()[-1] if log_tail and log_tail.strip() else "no app logs"
        raise ComponentBootError(f"app did not become ready in time — {detail[:120]}")

    async def ensure_running(self, session_id: str) -> bool:
        """Ensure the session container is running. Start it if stopped.
        Returns True if the container is now running, False if it doesn't exist."""
        cname = self._container_name(session_id)
        async with self._client() as client:
            try:
                data = await self._api("GET", f"/containers/{cname}/json", client)
            except Exception:
                return False
            if "message" in data and "No such container" in str(data.get("message", "")):
                return False
            if data.get("State", {}).get("Running"):
                return True
            # Container exists but stopped — start it
            logger.info("Starting stopped container %s", session_id[:8])
            try:
                container_id = data.get("Id", cname)
                await self._api("POST", f"/containers/{container_id}/start", client)
                await self._wait_running(session_id, client)
                try:
                    await self._wait_for_postgres(session_id, timeout=30.0)
                except ComponentBootError:
                    pass
                try:
                    await self._wait_for_app(session_id, timeout=20.0)
                except ComponentBootError:
                    pass
                return True
            except Exception as e:
                logger.warning("Failed to start container %s: %s", session_id[:8], e)
                return False

    async def _wait_for_service(
        self,
        session_id: str,
        service: str,
        client: httpx.AsyncClient,
        timeout: float = 30.0,
    ) -> None:
        """Wait for a supervisor service to be RUNNING via supervisorctl status."""
        deadline = time.time() + timeout
        while time.time() < deadline:
            try:
                handle = await self.exec_in_component(
                    session_id, "session", ["supervisorctl", "status", service], tty=False
                )
                chunks = []
                while True:
                    try:
                        chunk = await asyncio.wait_for(handle.recv(), timeout=3.0)
                        if not chunk:
                            break
                        chunks.append(chunk)
                    except asyncio.TimeoutError:
                        break
                await handle.close()
                output = b"".join(chunks).decode(errors="replace")
                if "RUNNING" in output:
                    return
            except Exception:
                pass
            await asyncio.sleep(1.0)
        raise ComponentBootError(f"service '{service}' did not become RUNNING within {timeout}s")

    def _force_remove_container(self, cname: str) -> None:
        """Force-remove a container synchronously at startup."""
        import subprocess
        subprocess.run(
            ["docker", "rm", "-f", cname],
            capture_output=True, text=True,
        )

    # ------------------------------------------------------------------
    # SessionBackend implementation
    # ------------------------------------------------------------------

    async def create_session(
        self,
        session_id: str,
        components: list[ComponentSpec],
        on_progress: Optional[Callable[[str, str], None]] = None,
        image: Optional[str] = None,
    ) -> None:
        """Create ONE supervisord container for the session.

        The first component's spec defines the image and merged env.
        All services (postgres, app, optional redis) run inside via supervisord.
        """
        if not components:
            raise ComponentBootError("no components provided")

        def emit(step: str, message: str) -> None:
            if on_progress:
                on_progress(step, message)

        # Merge all component env and ports into a session-level spec
        merged_env: dict[str, str] = {}
        merged_ports: dict[str, Optional[int]] = {}
        session_spec = next((s for s in components if s.name == "app"), components[0])

        for spec in components:
            merged_env.update(spec.env)
            merged_ports.update(spec.ports)

        session_spec.env = merged_env
        session_spec.ports = merged_ports
        if image:
            session_spec.image = image
        session_spec.name = "session"
        session_spec.hostname = session_id[:12]

        async with self._client() as client:
            emit("image", "Pulling container image")
            await self._pull_image(session_spec.image, client)
            emit("container", "Creating session container")
            container_id = await self._create_container(session_id, session_spec, client)
            emit("starting", "Starting container")
            await self._api("POST", f"/containers/{container_id}/start", client)
            await self._wait_running(session_id, client)
            emit("postgres", "Bringing up postgres")
            await self._wait_for_postgres(session_id, on_progress=emit)
            emit("app", "Starting app server")
            await self._wait_for_app(session_id, on_progress=emit)
            emit("ready", "All services healthy")

            logger.info("Session container %s running (id=%s)", session_id[:8], container_id[:12])

    async def destroy_session(self, session_id: str) -> None:
        """Stop + remove the single session container."""
        cname = self._container_name(session_id)
        async with self._client() as client:
            try:
                await client.request(
                    "DELETE", f"{self._api_base}/containers/{cname}?force=true"
                )
            except Exception:
                pass
        logger.info("Destroyed session %s", session_id)

    async def destroy_all_sessions(self) -> None:
        """Destroy all sc_ containers from previous runs. Idempotent."""
        async with self._client() as client:
            try:
                containers = await self._api(
                    "GET",
                    "/containers/json?all=true&filters="
                    + json.dumps({"name": ["sc_"]}),
                    client,
                )
                for c in (containers if isinstance(containers, list) else []):
                    cid = c.get("Id", "")
                    if cid:
                        try:
                            await client.request(
                                "DELETE",
                                f"{self._api_base}/containers/{cid}?force=true",
                            )
                        except Exception:
                            pass
                if isinstance(containers, list) and containers:
                    logger.info(
                        "Destroyed %d orphan container(s) from previous run",
                        len(containers),
                    )
            except Exception as e:
                logger.debug("Cleanup error (non-fatal): %s", e)

    async def add_component(self, session_id: str, spec: ComponentSpec) -> None:
        """Add a service to the session container, driven by its lifecycle spec.

        The per-tech steps (supervisor program, init/format, health-wait, topic
        creation, env rewrite, app restart) all live as data in
        component_lifecycle.LIFECYCLE — adding a new tech needs no edits here.
        Dynamic env vars (redis URL, etc.) are handled by inject_env, called
        from session_manager.add_component.
        """
        service = spec.name
        await self._run_lifecycle(session_id, service, "add")
        logger.info("Added service %s to session %s", service, session_id[:8])

    async def _run_lifecycle(self, session_id: str, service: str, phase: str) -> None:
        """Execute the add/remove lifecycle spec for a component generically."""
        steps = LIFECYCLE.get(service, {}).get(phase, {})
        if not steps:
            return

        # 1) Write a supervisor [program] block and load it
        prog = steps.get("supervisor_program")
        if prog:
            conf = render_supervisor_program(prog)
            await self._exec_cmd(session_id, [
                "sh", "-c",
                f"cat > /etc/supervisor/conf.d/{prog['name']}.conf << 'EOF'\n{conf}\nEOF",
            ])
            await self._exec_cmd(session_id, ["supervisorctl", "update"])

        # 2) Pre-start commands (init / storage format)
        for cmd in steps.get("pre_commands", []):
            await self._exec_cmd(session_id, cmd)

        # 3) Start services
        for svc in steps.get("start", []):
            await self._exec_cmd(session_id, ["supervisorctl", "start", svc])

        # 4) Health-wait loop until `expect` appears in output (or timeout)
        hw = steps.get("health_wait")
        if hw:
            deadline = time.time() + hw.get("timeout", 60.0)
            interval = hw.get("interval", 2.0)
            cmd_timeout = hw.get("cmd_timeout", 30.0)
            while time.time() < deadline:
                out = await self._exec_cmd(session_id, hw["cmd"], timeout=cmd_timeout)
                if hw.get("expect", "") in out:
                    break
                await asyncio.sleep(interval)
            else:
                raise ComponentBootError(hw.get("error", f"{service} health wait timed out"))

        # 5) Post-start commands (create topic, etc.)
        for cmd in steps.get("post_commands", []):
            await self._exec_cmd(session_id, cmd)

        # 6) Rewrite /etc/app_env (enable/disable features for the app)
        env_set = steps.get("env_set")
        env_unset = steps.get("env_unset")
        if env_set or env_unset:
            await self._exec_cmd(
                session_id, build_env_rewrite_argv(env_set or {}, env_unset or [])
            )

        # 7) Restart app so it re-reads env (starts/stops consumers, etc.)
        if steps.get("restart_app"):
            await self._exec_cmd(session_id, ["supervisorctl", "restart", "app"])

    async def remove_component(self, session_id: str, component: str) -> None:
        """Stop a service inside the session container.

        Generic teardown (stop + remove conf) always runs; any extra remove
        steps (env revert, app restart — e.g. to stop kafka consumers running
        inside the app process) come from component_lifecycle.LIFECYCLE.
        """
        service = component
        try:
            await self._exec_cmd(session_id, ["supervisorctl", "stop", service])
            await self._exec_cmd(session_id, [
                "sh", "-c", f"rm -f /etc/supervisor/conf.d/{service}.conf"
            ])
            await self._exec_cmd(session_id, ["supervisorctl", "update"])
        except ComponentNotFoundError:
            pass  # container gone, nothing to do
        except Exception as e:
            logger.debug("Remove service %s: %s (may already be gone)", service, e)

        # Data-driven remove extras (env revert + app restart).
        try:
            await self._run_lifecycle(session_id, service, "remove")
        except Exception as e:
            logger.debug("Remove lifecycle for %s: %s", service, e)

        logger.info("Removed service %s from session %s", service, session_id[:8])

    async def replace_component(
        self,
        session_id: str,
        component: str,
        spec: ComponentSpec,
    ) -> None:
        """Replace a service — update env and restart it."""
        if spec.env:
            env_block = ",\n    ".join(f'{k}="{v}"' for k, v in spec.env.items())
            await self._exec_cmd(session_id, [
                "sh", "-c",
                "sed -i '/^environment=/c\\environment={}\\n' /etc/supervisor/conf.d/app.conf".format(env_block)
            ])
        if component in ("app", "postgres", "redis"):
            await self._exec_cmd(session_id, ["supervisorctl", "restart", component])
        logger.info("Replaced service %s in session %s", component, session_id[:8])

    async def get_health(self, session_id: str) -> SessionHealth:
        """Check session container state and supervisor services."""
        cname = self._container_name(session_id)
        components: list[ComponentHealth] = []
        container_running = False

        async with self._client() as client:
            # Check container state
            try:
                data = await self._api("GET", f"/containers/{cname}/json", client)
                container_running = data.get("State", {}).get("Running", False)
            except Exception:
                container_running = False

        if not container_running:
            return SessionHealth(
                session_id=session_id,
                components=[ComponentHealth(component="session", status="stopped", healthy=False)],
                network_ready=False,
            )

        # Run supervisorctl status to check all services
        status_out = await self._exec_cmd(
            session_id, ["supervisorctl", "status"], tty=False
        )

        parsed: list[ComponentHealth] = []
        for line in status_out.splitlines():
            line = line.strip()
            if not line:
                continue
            parts = line.split()
            if len(parts) >= 2:
                name = parts[0].rstrip(":")
                state = parts[1]
                healthy = state == "RUNNING"
                status = "running" if healthy else ("unhealthy" if state in ("FATAL", "BACKOFF", "STOPPED") else "starting")
                parsed.append(ComponentHealth(component=name, status=status, healthy=healthy))

        if not parsed:
            parsed.append(ComponentHealth(component="container", status="running", healthy=True))

        return SessionHealth(
            session_id=session_id,
            components=parsed,
            network_ready=True,
        )

    async def exec_in_component(
        self,
        session_id: str,
        component: str,
        cmd: list[str],
        tty: bool = True,
    ) -> ExecHandle:
        """Create an interactive exec session inside the container.

        `component` is accepted for API backward compat but all exec goes
        into the single session container.
        """
        cname = self._container_name(session_id)

        async with self._client() as client:
            data = await self._api(
                "POST",
                f"/containers/{cname}/exec",
                client,
                json={
                    "Cmd": cmd,
                    "AttachStdin": True,
                    "AttachStdout": True,
                    "AttachStderr": True,
                    "Tty": tty,
                    "Env": ["HOME=/root", "TERM=xterm-256color", "COLORTERM=truecolor"],
                },
            )
            exec_id = data.get("Id")
            if not exec_id:
                raise ExecError(f"Failed to create exec in {session_id[:8]}: {json.dumps(data)[:200]}")

        reader, writer = await self._hijacked_request(
            "POST",
            f"/exec/{exec_id}/start",
            body={"Detach": False, "Tty": tty},
        )

        if tty:
            return TtyExecHandle(reader, writer)
        else:
            sock = ExecSocket(reader, writer)
            return DockerExecHandle(sock)

    async def stream_logs(
        self,
        session_id: str,
        component: str,
        since: Optional[str] = None,
    ) -> AsyncIterator[bytes]:
        """Stream container logs via httpx (handles chunked transfer encoding).

        Docker's /containers/{id}/logs endpoint returns multiplex-framed data
        inside HTTP chunked transfer encoding. Using httpx with streaming
        automatically dechunks, and we parse the multiplex frames ourselves.
        """
        cname = self._container_name(session_id)
        params = "follow=true&stdout=true&stderr=true"
        if since:
            params += f"&since={since}"

        url = f"{self._api_base}/containers/{cname}/logs?{params}"
        async with self._client() as client:
            async with client.stream("GET", url) as response:
                buf = b""
                async for chunk in response.aiter_bytes():
                    if not chunk:
                        continue
                    buf += chunk
                    # Parse multiplex frames from buffer
                    while len(buf) >= 8:
                        stream_type = buf[0]
                        payload_size = int.from_bytes(buf[4:8], "big")
                        frame_total = 8 + payload_size
                        if len(buf) < frame_total:
                            break  # incomplete frame, wait for more data
                        payload = buf[8:frame_total]
                        if stream_type in (1, 2):
                            yield payload
                        buf = buf[frame_total:]
                # Flush any remaining bytes
                if buf:
                    yield buf

    async def inject_env(
        self,
        session_id: str,
        component: str,
        env_additions: dict[str, str],
        env_removals: Optional[list[str]] = None,
    ) -> None:
        """Inject env vars into /etc/app_env (sourced by app on start) then restart."""
        await self._exec_cmd(session_id, [
            "python3", "-c", f"""
import json, re

env_file = '/etc/app_env'
additions = {json.dumps(env_additions)}
removals = {json.dumps(env_removals or [])}

# Read current env file
lines = []
try:
    with open(env_file) as f:
        lines = f.readlines()
except FileNotFoundError:
    pass

# Parse existing exports
current = {{}}
for line in lines:
    m = re.match(r'^export ([A-Z_][A-Z0-9_]*)=(.*)', line.rstrip())
    if m:
        current[m.group(1)] = m.group(2).strip('"')

# Apply removals and additions
for k in removals:
    current.pop(k, None)
current.update(additions)

# Write back
with open(env_file, 'w') as f:
    for k, v in current.items():
        f.write(f'export {{k}}="{{v}}"\\n')

print('Updated /etc/app_env:', list(additions.keys()))
"""
        ])

        try:
            await self._exec_cmd(session_id, ["supervisorctl", "restart", component])
        except ComponentNotFoundError:
            await self._exec_cmd(session_id, ["supervisorctl", "restart", "app"])

    async def get_container_port(
        self,
        session_id: str,
        component: str,
        internal_port: int,
    ) -> Optional[int]:
        """Return host-mapped port for the session container's internal port."""
        cname = self._container_name(session_id)
        async with self._client() as client:
            try:
                data = await self._api("GET", f"/containers/{cname}/json", client)
                ports = data.get("NetworkSettings", {}).get("Ports", {})
                key = f"{internal_port}/tcp"
                bindings = ports.get(key)
                if bindings and isinstance(bindings, list) and len(bindings) > 0:
                    hp = bindings[0].get("HostPort")
                    if hp:
                        return int(hp)
            except Exception:
                pass
        return None

    async def set_k6_vus(
        self,
        session_id: str,
        rps: int,
        script_b64: str,
        env_overrides: Optional[dict[str, str]] = None,
    ) -> None:
        """DockerBackend does not manage k6 — the caller runs it via subprocess.

        Raising NotImplementedError lets the caller (session_manager) fall
        back to its local asyncio.create_subprocess_exec path.
        """
        raise NotImplementedError("DockerBackend does not manage k6 processes")

    async def get_component_ip(self, session_id: str, component: str) -> Optional[str]:
        return None  # Docker uses hostname routing

    async def stats(self, session_id: str, component: str) -> Optional[dict]:
        """Return live CPU / memory stats for the session container via Docker stats API.

        DockerBackend uses one supervisord container per session, so 'component'
        is only used to decide whether to fetch (all components share the container).

        Uses GET /containers/{name}/stats?stream=false  (one-shot, not streaming).
        Computes CPU percent from cpu_stats / precpu_stats delta.
        """
        cname = self._container_name(session_id)
        async with self._client() as client:
            try:
                resp = await client.get(
                    f"{self._api_base}/containers/{cname}/stats",
                    params={"stream": "false"},
                    timeout=10.0,
                )
                if resp.status_code != 200:
                    logger.debug("Docker stats failed for %s: %d", session_id[:8], resp.status_code)
                    return None
                data = resp.json()
            except Exception as e:
                logger.debug("Docker stats exception for %s: %s", session_id[:8], e)
                return None

        cpu_stats = data.get("cpu_stats", {})
        precpu_stats = data.get("precpu_stats", {})
        memory_stats = data.get("memory_stats", {})

        # Compute CPU percent (standard Docker formula)
        cpu_percent = None
        try:
            cpu_delta = cpu_stats["cpu_usage"]["total_usage"] - precpu_stats["cpu_usage"]["total_usage"]
            system_delta = cpu_stats.get("system_cpu_usage", 0) - precpu_stats.get("system_cpu_usage", 0)
            num_cpus = cpu_stats.get("online_cpus", 1)
            if system_delta > 0 and cpu_delta > 0:
                cpu_percent = round((cpu_delta / system_delta) * num_cpus * 100.0, 1)
        except (KeyError, TypeError, ZeroDivisionError):
            pass

        # Memory in MB
        mem_mb = None
        try:
            usage = memory_stats.get("usage", 0)
            mem_mb = round(usage / (1024 * 1024), 1)
        except (TypeError, ZeroDivisionError):
            pass

        return {"cpu_percent": cpu_percent, "memory_mb": mem_mb}

    # ------------------------------------------------------------------
    # Container creation (internal)
    # ------------------------------------------------------------------

    async def _create_container(
        self,
        session_id: str,
        spec: ComponentSpec,
        client: httpx.AsyncClient,
    ) -> str:
        """Create the session container. Handles name conflicts."""
        cfg = self._spec_to_container_config(spec)
        cname = self._container_name(session_id)

        for attempt in range(2):
            try:
                data = await self._api(
                    "POST",
                    "/containers/create",
                    client,
                    json={**cfg, "Hostname": session_id[:12]},
                    params={"name": cname},
                )
                container_id = data.get("Id")
                if not container_id:
                    raise ComponentBootError("Failed to create session container")
                return container_id
            except QuotaExceededError:
                if attempt == 0:
                    logger.warning("Container %s name conflict, force-removing and retrying", cname)
                    self._force_remove_container(cname)
                    await asyncio.sleep(0.5)
                else:
                    raise

        raise ComponentBootError(f"Failed to create session container {cname} after retry")
