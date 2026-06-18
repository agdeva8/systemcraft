"""
docker_backend.py — SessionBackend via Docker Engine REST API over httpx.

Multi-container-per-session model: each session = one user-defined bridge
network + one container per component (postgres, redis, app, kafka, ...).
Containers resolve each other by DNS alias on the shared network.

Replaces the old single-container (supervisord) model. Structurally mirrors
FlyBackend: network = Fly app, containers = Fly machines.

Connects to the local Docker daemon at unix:///var/run/docker.sock.
"""

import asyncio
import json
import logging
import os
import socket
import time
from typing import Any, AsyncIterator, Callable, Optional

import httpx

from session_backend import (
    ComponentBootError,
    ComponentNotFoundError,
    ComponentSpec,
    ExecError,
    ExecHandle,
    NetworkError,
    QuotaExceededError,
    SessionBackend,
    SessionBackendError,
    SessionHealth,
    ComponentHealth,
)
from backends.docker_exec import ExecSocket

logger = logging.getLogger(__name__)

DOCKER_SOCK = os.getenv("DOCKER_SOCK", "/var/run/docker.sock")
DOCKER_API_VERSION = "v1.43"
STRICT_LOCAL = os.getenv("STRICT_LOCAL", "").lower() == "true"

# ---------------------------------------------------------------------------
# Per-component default health probes
# ---------------------------------------------------------------------------

_DEFAULT_PROBE: dict[str, list[str]] = {
    "postgres": ["CMD-SHELL", "pg_isready -U postgres -h 127.0.0.1"],
    "redis":    ["CMD-SHELL", "redis-cli ping"],
    "kafka":    [
        "CMD", "python3", "-c",
        (
            "import socket; s=socket.socket(); s.settimeout(2); "
            "s.connect(('localhost',9092)); s.close(); print('OK')"
        ),
    ],
}


def _free_host_port() -> int:
    """Grab an ephemeral host port from the OS for an explicit port binding."""
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    port = s.getsockname()[1]
    s.close()
    return port


def _as_shell(test: list[str]) -> list[str]:
    """Convert a Docker healthcheck-style test to an exec argv.

    ["CMD-SHELL", "pg_isready ..."] -> ["sh", "-c", "pg_isready ..."]
    ["CMD", "python3", "-c", "..."] -> ["python3", "-c", "..."]
    """
    if not test:
        return test
    if test[0].upper() == "CMD-SHELL":
        return ["sh", "-c", " ".join(test[1:])]
    if test[0].upper() == "CMD":
        return test[1:]
    return test


def _probe_ok(component: str, output: str) -> bool:
    """Check whether a health probe output indicates the component is ready."""
    out = output.strip()
    if not out:
        return False
    if component == "postgres":
        return "accepting connections" in out or out.endswith("(1 row)")
    if component == "redis":
        return "PONG" in out
    # generic: non-empty output = success
    return True


def _ports_from(info: dict) -> dict[str, Optional[int]]:
    """Extract {container_port: host_port} from a Docker inspect response."""
    bindings = info.get("HostConfig", {}).get("PortBindings", {})
    ports: dict[str, Optional[int]] = {}
    for container_port, host_bindings in bindings.items():
        if host_bindings and len(host_bindings) > 0:
            hp = host_bindings[0].get("HostPort")
            ports[container_port] = int(hp) if hp else None
        else:
            ports[container_port] = None
    return ports


def _mem_from(info: dict) -> int:
    """Extract memory_mb from a Docker inspect response."""
    memory_bytes = info.get("HostConfig", {}).get("Memory", 0)
    return max(1, memory_bytes // (1024 * 1024))


def _cpus_from(info: dict) -> float:
    """Extract cpus (float) from a Docker inspect response."""
    nanocpus = info.get("HostConfig", {}).get("NanoCpus", 0)
    return nanocpus / 1e9 if nanocpus else 0.25


# ---------------------------------------------------------------------------
# Exec handles
# ---------------------------------------------------------------------------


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


# ---------------------------------------------------------------------------
# Main backend class
# ---------------------------------------------------------------------------


class DockerBackend:
    """Docker Engine REST API — one network + N containers per session."""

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
            if resp.status_code >= 400 and resp.status_code not in (404, 409):
                body = resp.text[:500]
                if resp.status_code == 429:
                    logger.debug("Docker API 429: %s %s → %s", method, path, body)
                    raise QuotaExceededError(body)
                logger.warning("Docker API %s %s → %d: %s", method, path, resp.status_code, body)
                raise SessionBackendError(body)
            if resp.status_code in (404, 409):
                logger.debug("Docker API %d: %s %s → %s", resp.status_code, method, path, resp.text[:500])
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

    async def _api_list(
        self,
        method: str,
        path: str,
        client: Optional[httpx.AsyncClient] = None,
        **kwargs,
    ) -> list:
        """Call a Docker API endpoint that returns a JSON list instead of a dict."""
        url = f"{self._api_base}{path}"
        async def _do(c: httpx.AsyncClient):
            resp = await c.request(method, url, **kwargs)
            if resp.status_code >= 400:
                body = resp.text[:500]
                logger.warning("Docker API %s %s → %d: %s", method, path, resp.status_code, body)
                raise SessionBackendError(body)
            if not resp.content:
                return []
            try:
                return resp.json()
            except Exception:
                return []

        if client:
            return await _do(client)
        async with self._client() as c:
            return await _do(c)

    # ------------------------------------------------------------------
    # Raw socket for hijacked endpoints (exec)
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
    # Naming helpers
    # ------------------------------------------------------------------

    def _container_name(self, session_id: str, component: str) -> str:
        """sc_SESSION_COMPONENT — one container per component per session."""
        return f"sc_{session_id}_{component}"

    def _network_name(self, session_id: str) -> str:
        """sc_SESSION — the shared bridge network for all components."""
        return f"sc_{session_id}"

    # ------------------------------------------------------------------
    # Internal exec helpers
    # ------------------------------------------------------------------

    async def _exec_cmd(
        self,
        session_id: str,
        component: str,
        cmd: list[str],
        tty: bool = True,
        timeout: float = 30.0,
    ) -> str:
        """Run a command in a component container and return stdout as string."""
        try:
            handle = await self.exec_in_component(session_id, component, cmd, tty=tty)
            chunks: list[bytes] = []
            while True:
                try:
                    chunk = await asyncio.wait_for(handle.recv(), timeout=timeout)
                    if not chunk:
                        break
                    chunks.append(chunk)
                except asyncio.TimeoutError:
                    logger.debug(
                        "exec cmd timeout after %.1fs in %s/%s: %s",
                        timeout, session_id[:8], component, cmd[0] if cmd else "?",
                    )
                    break
            await handle.close()
            return b"".join(chunks).decode(errors="replace")
        except (ComponentNotFoundError, ExecError):
            raise
        except Exception as e:
            logger.debug("exec cmd error in %s/%s: %s", session_id[:8], component, e)
            return ""

    # ------------------------------------------------------------------
    # Network management
    # ------------------------------------------------------------------

    async def _ensure_network(self, session_id: str, client: httpx.AsyncClient) -> None:
        """Create the session's bridge network. Idempotent — 409 (exists) is OK."""
        net_name = self._network_name(session_id)
        try:
            data = await self._api(
                "POST", "/networks/create", client,
                json={
                    "Name": net_name,
                    "Driver": "bridge",
                    "CheckDuplicate": True,
                },
            )
            logger.debug("Created network %s for session %s", net_name, session_id[:8])
            return
        except SessionBackendError as e:
            # 409 (already exists) is expected on idempotent re-entry
            if "already exists" in str(e).lower() or "409" in str(e)[:10]:
                logger.debug("Network %s already exists (idempotent)", net_name)
                return
            raise NetworkError(f"Failed to create network {net_name}: {e}")

    # ------------------------------------------------------------------
    # Container creation
    # ------------------------------------------------------------------

    def _spec_to_container_config(self, spec: ComponentSpec, session_id: str) -> dict:
        """Convert a ComponentSpec to a Docker container create request body.

        Attaches the container to the session's bridge network with a DNS alias
        so other containers can reach it by component name (e.g. "postgres").
        """
        env_list = [f"{k}={v}" for k, v in spec.env.items()]
        exposed_ports = {p: {} for p in spec.ports}

        cfg: dict[str, Any] = {
            "Image": spec.image,
            "Env": env_list,
            "ExposedPorts": exposed_ports,
            "Hostname": spec.name,
        }
        if spec.cmd:
            cfg["Cmd"] = spec.cmd

        # Host config (resource limits, ports, volumes, restart, network)
        restart_name = spec.restart_policy or "no"
        host_cfg: dict[str, Any] = {
            "Memory": spec.memory_mb * 1024 * 1024,
            "NanoCpus": int(spec.cpus * 1e9),
            "RestartPolicy": {"Name": restart_name},
        }

        # Port bindings: pin an explicit free host port. HostPort "" would let
        # Docker re-roll the mapping every time RestartPolicy restarts the
        # container, stranding k6 targets and any resolved-port consumers.
        if spec.ports:
            host_cfg["PortBindings"] = {
                p: [{"HostPort": str(hp) if hp else str(_free_host_port())}]
                for p, hp in spec.ports.items()
            }

        if spec.volumes:
            host_cfg["Binds"] = [
                f"{host}:{container}" for host, container in spec.volumes.items()
            ]

        if STRICT_LOCAL:
            host_cfg["MemorySwap"] = spec.memory_mb * 1024 * 1024

        cfg["HostConfig"] = host_cfg

        # Attach to the session bridge network with DNS alias
        net_name = self._network_name(session_id)
        cfg["HostConfig"]["NetworkMode"] = net_name
        cfg["NetworkingConfig"] = {
            "EndpointsConfig": {
                net_name: {"Aliases": [spec.name]}
            }
        }

        return cfg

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

    async def _force_remove_container(
        self, cname: str, client: httpx.AsyncClient
    ) -> None:
        """Force-remove a container via the Docker API. Idempotent."""
        try:
            await client.request(
                "DELETE", f"{self._api_base}/containers/{cname}?force=true"
            )
        except Exception:
            pass

    async def _create_container(
        self,
        session_id: str,
        spec: ComponentSpec,
        client: httpx.AsyncClient,
    ) -> str:
        """Create a single container. Handles name conflicts via force-remove retry."""
        cfg = self._spec_to_container_config(spec, session_id)
        cname = self._container_name(session_id, spec.name)
        params = {"name": cname}

        for attempt in range(2):
            try:
                data = await self._api(
                    "POST", "/containers/create", client,
                    json=cfg,
                    params=params,
                )
                container_id = data.get("Id")
                if not container_id:
                    raise ComponentBootError(f"Failed to create container {cname}")
                return container_id
            except SessionBackendError as e:
                if attempt == 0:
                    logger.warning("Container %s conflict, force-removing and retrying", cname)
                    await self._force_remove_container(cname, client)
                    await asyncio.sleep(0.5)
                else:
                    raise

        raise ComponentBootError(f"Failed to create container {cname} after retry")

    # ------------------------------------------------------------------
    # Waiting helpers
    # ------------------------------------------------------------------

    async def _wait_running_named(
        self,
        cname: str,
        client: httpx.AsyncClient,
        timeout: float = 30.0,
    ) -> None:
        """Poll a named container until running or timeout."""
        deadline = time.time() + timeout
        while time.time() < deadline:
            try:
                data = await self._api("GET", f"/containers/{cname}/json", client)
            except Exception:
                await asyncio.sleep(0.3)
                continue
            if "message" in data and "No such container" in str(data.get("message", "")):
                raise ComponentBootError(f"container {cname} does not exist")
            if data.get("State", {}).get("Running"):
                return
            await asyncio.sleep(0.3)
        raise ComponentBootError(f"container {cname} did not start within {timeout}s")

    async def _wait_for_service(
        self,
        session_id: str,
        spec: ComponentSpec,
        client: httpx.AsyncClient,
        timeout: float = 90.0,
    ) -> None:
        """Wait for a component container to be running and pass its health probe.

        Uses spec.health_check.test if provided, otherwise falls back to per-component
        defaults (pg_isready, redis-cli ping, kafka port probe). Components with no probe
        are considered healthy once the container is running.
        """
        cname = self._container_name(session_id, spec.name)

        # Phase 1: container must be running
        await self._wait_running_named(cname, client, timeout=min(30.0, timeout))

        # Phase 2: readiness probe — budget comes from the spec's HealthCheck
        # (failure_spec health_check_timeout/interval), floored at `timeout`
        # so slow-warmup components (kafka, elasticsearch) get their window.
        hc = spec.health_check
        probe = hc.test if hc else _DEFAULT_PROBE.get(spec.name)
        if not probe:
            return  # running is sufficient (e.g. alpine sleep)

        interval = hc.interval_seconds if hc else 2.0
        budget = max(timeout, (hc.interval_seconds * hc.retries) if hc else 0.0)

        deadline = time.time() + budget
        shell_cmd = _as_shell(probe)
        while time.time() < deadline:
            try:
                out = await self._exec_cmd(
                    session_id, spec.name, shell_cmd, timeout=10.0,
                )
                if _probe_ok(spec.name, out):
                    return
            except (ComponentNotFoundError, ExecError):
                pass
            except Exception:
                pass
            await asyncio.sleep(interval)
        raise ComponentBootError(f"{spec.name} not healthy within {budget:.0f}s")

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
                out = await self._exec_cmd(
                    session_id, "app",
                    ["python3", "-c", "import urllib.request; print(urllib.request.urlopen('http://localhost:8080/health', timeout=3).read().decode())"],
                    tty=True, timeout=5.0,
                )
                if out.strip() and ('"status"' in out or '"ok"' in out or '"starting"' in out):
                    return
            except Exception:
                pass
            if on_progress:
                on_progress("app", "Starting app server")
            await asyncio.sleep(0.5)
        raise ComponentBootError("app did not become ready in time")

    async def ensure_running(self, session_id: str) -> bool:
        """Ensure the app container is running. Start it if stopped.
        Returns True if running, False if it doesn't exist."""
        cname = self._container_name(session_id, "app")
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
            logger.info("Starting stopped container %s/%s", session_id[:8], "app")
            try:
                container_id = data.get("Id", cname)
                await self._api("POST", f"/containers/{container_id}/start", client)
                await self._wait_running_named(cname, client, timeout=30.0)
                return True
            except Exception as e:
                logger.warning("Failed to start container %s/%s: %s", session_id[:8], "app", e)
                return False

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
        """Create a bridge network + boot all component containers.

        Boots data components (postgres, redis, etc.) first, then apps.
        Containers resolve each other by DNS alias on the shared network.

        image is accepted for backward compat with callers that pass a
        single-container state image; it is ignored in multi-container mode.
        """
        if not components:
            raise ComponentBootError("no components provided")

        def emit(step: str, message: str) -> None:
            if on_progress:
                on_progress(step, message)

        async with self._client() as client:
            emit("container", "Creating session network")
            await self._ensure_network(session_id, client)

            data_specs = [s for s in components if s.name != "app"]
            app_specs  = [s for s in components if s.name == "app"]

            for spec in data_specs:
                emit(spec.name, f"Starting {spec.name}")
                await self._pull_image(spec.image, client)
                cid = await self._create_container(session_id, spec, client)
                await self._api("POST", f"/containers/{cid}/start", client)
                await self._wait_for_service(session_id, spec, client)

            for spec in app_specs:
                emit("app", "Starting application")
                await self._pull_image(spec.image, client)
                cid = await self._create_container(session_id, spec, client)
                await self._api("POST", f"/containers/{cid}/start", client)
                if spec.image.startswith("sc/"):
                    await self._wait_for_app(session_id, on_progress=emit)
                else:
                    await self._wait_for_service(session_id, spec, client)

            emit("ready", "All services healthy")
            logger.info(
                "Session %s running: %d components on network %s",
                session_id[:8], len(components), self._network_name(session_id),
            )

    async def destroy_session(self, session_id: str) -> None:
        """Stop + remove all session containers, then delete the network."""
        async with self._client() as client:
            # List and remove all containers belonging to this session
            prefix = f"sc_{session_id}_"
            filters = json.dumps({"name": [prefix]})
            try:
                containers = await self._api_list(
                    "GET",
                    f"/containers/json?all=true&filters={filters}",
                    client,
                )
                for c in containers:
                    cid = c.get("Id", "")
                    if cid:
                        try:
                            await client.request(
                                "DELETE",
                                f"{self._api_base}/containers/{cid}?force=true",
                            )
                        except Exception:
                            pass
            except Exception:
                pass

            # Delete the session network (idempotent — ignore errors)
            net_name = self._network_name(session_id)
            try:
                await self._api("DELETE", f"/networks/{net_name}", client)
            except Exception:
                pass

        logger.info("Destroyed session %s", session_id)

    async def suspend_session(self, session_id: str) -> None:
        """No-op on Docker dev backend.

        Suspension is a Fly cost-saving mechanism for prod. Local Docker
        containers cost nothing, so we leave them running. Keeping this a
        no-op preserves dev UX (no pause/resume delay between actions).
        """
        return

    async def resume_session(self, session_id: str) -> None:
        """No-op — see suspend_session."""
        return

    async def destroy_all_sessions(self) -> None:
        """Destroy all sc_ containers and sc_ networks from previous runs. Idempotent."""
        async with self._client() as client:
            # Destroy sc_ containers
            try:
                filters = json.dumps({"name": ["sc_"]})
                containers = await self._api_list(
                    "GET",
                    f"/containers/json?all=true&filters={filters}",
                    client,
                )
                for c in containers:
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
                logger.debug("Container cleanup error (non-fatal): %s", e)

            # Destroy sc_ networks
            try:
                net_filters = json.dumps({"name": ["sc_"]})
                networks = await self._api_list(
                    "GET",
                    f"/networks?filters={net_filters}",
                    client,
                )
                for net in (networks if isinstance(networks, list) else []):
                    net_name = net.get("Name", "")
                    if net_name.startswith("sc_"):
                        try:
                            await self._api("DELETE", f"/networks/{net_name}", client)
                        except Exception:
                            pass
            except Exception as e:
                logger.debug("Network cleanup error (non-fatal): %s", e)

    async def add_component(self, session_id: str, spec: ComponentSpec) -> None:
        """Add a single component container to an existing session."""
        async with self._client() as client:
            await self._pull_image(spec.image, client)
            cid = await self._create_container(session_id, spec, client)
            await self._api("POST", f"/containers/{cid}/start", client)
            await self._wait_for_service(session_id, spec, client)
        logger.info("Added component %s to session %s", spec.name, session_id[:8])

    async def remove_component(self, session_id: str, component: str) -> None:
        """Stop and remove a single component container."""
        cname = self._container_name(session_id, component)
        async with self._client() as client:
            try:
                await client.request(
                    "DELETE", f"{self._api_base}/containers/{cname}?force=true"
                )
            except Exception:
                pass
        logger.info("Removed component %s from session %s", component, session_id[:8])

    async def replace_component(
        self,
        session_id: str,
        component: str,
        spec: ComponentSpec,
    ) -> None:
        """Replace a component: remove old, create new with updated spec."""
        cname = self._container_name(session_id, component)
        async with self._client() as client:
            # Remove the old container
            try:
                await client.request(
                    "DELETE", f"{self._api_base}/containers/{cname}?force=true"
                )
            except Exception:
                pass
            # Create new
            spec.name = component  # ensure name matches
            await self._pull_image(spec.image, client)
            cid = await self._create_container(session_id, spec, client)
            await self._api("POST", f"/containers/{cid}/start", client)
            await self._wait_for_service(session_id, spec, client)
        logger.info("Replaced component %s in session %s", component, session_id[:8])

    async def get_health(self, session_id: str) -> SessionHealth:
        """Check all containers matching the session prefix."""
        prefix = f"sc_{session_id}_"
        async with self._client() as client:
            try:
                filters = json.dumps({"name": [prefix]})
                containers = await self._api_list(
                    "GET",
                    f"/containers/json?all=true&filters={filters}",
                    client,
                )
            except Exception:
                return SessionHealth(
                    session_id=session_id,
                    components=[],
                    network_ready=False,
                )

        components: list[ComponentHealth] = []
        for c in containers:
            # Docker API returns "Names" (list), not "Name"
            names = c.get("Names") or []
            name = names[0].lstrip("/") if names else ""
            # Extract component name from "sc_{session_id}_{component}"
            comp = name.removeprefix(prefix)
            state = c.get("State", "")
            running = state == "running"
            # Map Docker state to our status string
            if state == "running":
                status = "running"
            elif state == "created":
                status = "starting"
            elif state in ("exited", "dead"):
                status = "stopped"
            elif state == "paused":
                status = "unhealthy"
            else:
                status = state
            components.append(ComponentHealth(
                component=comp,
                status=status,
                healthy=running,
            ))

        # network_ready = at least one container exists
        network_ready = bool(containers)

        return SessionHealth(
            session_id=session_id,
            components=components,
            network_ready=network_ready,
        )

    async def exec_in_component(
        self,
        session_id: str,
        component: str,
        cmd: list[str],
        tty: bool = True,
    ) -> ExecHandle:
        """Create an interactive exec session inside a component container."""
        cname = self._container_name(session_id, component)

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
                raise ExecError(f"Failed to create exec in {session_id[:8]}/{component}: {json.dumps(data)[:200]}")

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
        """Stream container logs via httpx chunked transfer."""
        cname = self._container_name(session_id, component)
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
                            break
                        payload = buf[8:frame_total]
                        if stream_type in (1, 2):
                            yield payload
                        buf = buf[frame_total:]
                if buf:
                    yield buf

    async def inject_env(
        self,
        session_id: str,
        component: str,
        env_additions: dict[str, str],
        env_removals: Optional[list[str]] = None,
    ) -> None:
        """Inject env vars by recreating the target component container.

        Reads current container config, merges the new env, force-removes the
        old container, creates a new one with the same image/ports/limits but
        updated env, and waits for it to become healthy.

        Only call on stateless components (app) — never on stateful datastores.
        """
        cname = self._container_name(session_id, component)
        async with self._client() as client:
            # 1) Read current container config
            try:
                info = await self._api("GET", f"/containers/{cname}/json", client)
            except Exception:
                logger.warning("Cannot read container %s for env inject", cname)
                return
            if "message" in info and "No such container" in str(info.get("message", "")):
                logger.warning("Container %s not found for env inject", cname)
                return

            image = info["Config"]["Image"]

            # Parse current env, ports, memory, cpus
            env = {}
            for e in info["Config"].get("Env", []):
                if "=" in e:
                    k, v = e.split("=", 1)
                    env[k] = v

            # 2) Apply additions/removals
            env.update(env_additions)
            for k in (env_removals or []):
                env.pop(k, None)

            ports = _ports_from(info)
            memory_mb = _mem_from(info)
            cpus = _cpus_from(info)

            # 3) Rebuild spec and recreate (preserve cmd so sleep/entrypoint survives)
            cmd = info["Config"].get("Cmd")

            spec = ComponentSpec(
                name=component,
                image=image,
                env=env,
                ports=ports,
                memory_mb=memory_mb,
                cpus=cpus,
                cmd=cmd,
            )

            # Force-remove old container
            await self._force_remove_container(cname, client)

            # Create and start new container
            cid = await self._create_container(session_id, spec, client)
            await self._api("POST", f"/containers/{cid}/start", client)
            await self._wait_for_service(session_id, spec, client)
            logger.info("Env injected (recreated) %s in session %s", component, session_id[:8])

    async def get_container_port(
        self,
        session_id: str,
        component: str,
        internal_port: int,
    ) -> Optional[int]:
        """Return host-mapped port for a component container's internal port."""
        cname = self._container_name(session_id, component)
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
        """DockerBackend does not manage k6 — the caller runs it via subprocess."""
        raise NotImplementedError("DockerBackend does not manage k6 processes")

    async def get_component_ip(self, session_id: str, component: str) -> Optional[str]:
        """Docker uses hostname routing on the bridge network — return None."""
        return None

    async def stats(self, session_id: str, component: str) -> Optional[dict]:
        """Return live CPU / memory stats for a component container via Docker stats API.

        Uses GET /containers/{name}/stats?stream=false&one-shot=true. one-shot
        returns immediately but leaves precpu_stats empty, so CPU percent is
        computed against the previous one-shot sample cached per container
        (first call yields cpu_percent=None). stream=false without one-shot
        blocks ~1s per call while the daemon double-samples — too slow for the
        per-second metrics tick.

        No /proc/stat or /proc fallbacks — those were needed only under the old
        single-container supervisord model.
        """
        cname = self._container_name(session_id, component)
        async with self._client() as client:
            try:
                resp = await client.get(
                    f"{self._api_base}/containers/{cname}/stats",
                    params={"stream": "false", "one-shot": "true"},
                    timeout=10.0,
                )
                if resp.status_code != 200:
                    logger.debug(
                        "Docker stats failed for %s/%s: %d",
                        session_id[:8], component, resp.status_code,
                    )
                    return None
                data = resp.json()
            except Exception as e:
                logger.debug(
                    "Docker stats exception for %s/%s: %s",
                    session_id[:8], component, e,
                )
                return None

        cpu_stats = data.get("cpu_stats", {})
        precpu_stats = data.get("precpu_stats", {})
        memory_stats = data.get("memory_stats", {})

        # Compute CPU percent (standard Docker formula). one-shot leaves
        # precpu_stats zeroed, so fall back to the cached previous sample.
        cpu_percent = None
        try:
            cpu_total = cpu_stats["cpu_usage"]["total_usage"]
            system_total = cpu_stats.get("system_cpu_usage", 0)
            num_cpus = cpu_stats.get("online_cpus", 1)
            pre_cpu = precpu_stats.get("cpu_usage", {}).get("total_usage", 0)
            pre_system = precpu_stats.get("system_cpu_usage", 0)
            if not pre_system:
                cached = self._stats_prev.get(cname)
                if cached:
                    pre_cpu, pre_system = cached
            self._stats_prev[cname] = (cpu_total, system_total)
            cpu_delta = cpu_total - pre_cpu
            system_delta = system_total - pre_system
            if pre_system and system_delta > 0 and cpu_delta > 0:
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
