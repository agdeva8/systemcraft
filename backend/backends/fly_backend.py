"""
fly_backend.py — SessionBackend via Fly Machines API over httpx.

One Fly app per session (sc-<session_id>). Each component is a Fly Machine
inside that app. Fly's 6PN private network connects machines within an app
at <component>.sc-<session_id>.internal.

API base: https://api.machines.dev/v1
Auth: Bearer <FLY_API_TOKEN>

References:
  https://fly.io/docs/machines/api/
"""

import asyncio
import json
import logging
import os
import socket
import time
from typing import Any, AsyncIterator, Optional

import httpx
import websockets
import websockets.asyncio.client as ws_client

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

logger = logging.getLogger(__name__)

FLY_API_BASE = os.getenv("FLY_API_BASE", "https://api.machines.dev/v1")
FLY_API_TOKEN = os.getenv("FLY_API_TOKEN", "")
FLY_ORG = os.getenv("FLY_ORG", "personal")
FLY_REGION = os.getenv("FLY_REGION", "iad")
# Per-environment session app prefix. Prod = "sc"; stage = "scs". Cleanup
# only matches apps with this prefix, so envs don't delete each other's
# session apps.
SESSION_APP_PREFIX = os.getenv("SESSION_APP_PREFIX", "sc")


class FlyExecHandle:
    """ExecHandle backed by Fly's exec WebSocket.

    Resilient to transient 6PN hiccups — does not permanently close on
    non-fatal exceptions. Only marks closed when the WS actually closes
    or after MAX_TRANSIENT consecutive errors.
    """

    MAX_TRANSIENT = 5  # consecutive transient errors before giving up

    def __init__(self, ws):
        self._ws = ws
        self._closed = False
        self._transient_count = 0

    async def send(self, data: bytes) -> None:
        if self._closed:
            raise ExecError("exec connection closed")
        try:
            await self._ws.send(data)
            self._transient_count = 0
        except Exception as e:
            self._transient_count += 1
            if self._transient_count >= self.MAX_TRANSIENT:
                self._closed = True
            raise ExecError(f"exec send failed: {e}") from e

    async def recv(self) -> bytes:
        if self._closed:
            return b""
        try:
            data = await self._ws.recv()
            self._transient_count = 0
            # websockets may return str (text frame) for pings etc — encode to bytes
            return data if isinstance(data, bytes) else data.encode()
        except websockets.exceptions.ConnectionClosed as e:
            # Real close — permanent
            logger.debug("Fly exec WS closed: %s", e)
            self._closed = True
            return b""
        except Exception as e:
            # Transient blip (TimeoutError, network hiccup, etc.)
            self._transient_count += 1
            logger.debug("Fly exec transient error (%d/%d): %s",
                         self._transient_count, self.MAX_TRANSIENT, e)
            if self._transient_count >= self.MAX_TRANSIENT:
                self._closed = True
            return b""

    async def close(self) -> None:
        if not self._closed:
            self._closed = True
            try:
                await self._ws.close()
            except Exception:
                pass


class FlyBackend:
    """Fly Machines API implementation of SessionBackend."""

    def __init__(self):
        if not FLY_API_TOKEN:
            logger.warning("FLY_API_TOKEN not set — FlyBackend will fail on all API calls")
        self._token = FLY_API_TOKEN
        self._app_ips: dict[str, str] = {}

    # ------------------------------------------------------------------
    # httpx client
    # ------------------------------------------------------------------

    def _client(self) -> httpx.AsyncClient:
        return httpx.AsyncClient(
            base_url=FLY_API_BASE,
            headers={
                "Authorization": f"FlyV1 {self._token}",
                "Content-Type": "application/json",
            },
            timeout=httpx.Timeout(30.0),
        )

    def _app_name(self, session_id: str) -> str:
        # Fly app names: <PREFIX>-<session_id>  (use first 8 chars for brevity)
        return f"{SESSION_APP_PREFIX}-{session_id[:8]}"

    def _machine_name(self, session_id: str, component: str) -> str:
        return f"{self._app_name(session_id)}-{component}"

    # ------------------------------------------------------------------
    # App (session) management
    # ------------------------------------------------------------------

    async def _ensure_app(self, session_id: str, client: httpx.AsyncClient) -> str:
        """Create a Fly app for the session. Idempotent."""
        app_name = self._app_name(session_id)
        try:
            resp = await client.post(
                "/apps",
                json={
                    "app_name": app_name,
                    "org_slug": FLY_ORG,
                },
            )
            if resp.status_code == 201:
                logger.info("Created Fly app %s", app_name)
            elif resp.status_code == 409:
                pass  # already exists
            else:
                body = resp.text[:500]
                logger.warning("Fly app create %s → %d: %s", app_name, resp.status_code, body)
                if resp.status_code == 429:
                    raise QuotaExceededError(body)
        except QuotaExceededError:
            raise
        except Exception as e:
            logger.warning("Fly app create error for %s: %s", app_name, e)
        return app_name

    async def _delete_app(self, session_id: str) -> None:
        """Delete the Fly app and all its machines."""
        app_name = self._app_name(session_id)
        async with self._client() as client:
            try:
                await client.delete(f"/apps/{app_name}")
                logger.info("Deleted Fly app %s", app_name)
            except Exception as e:
                logger.debug("Fly app delete %s: %s", app_name, e)

    # ------------------------------------------------------------------
    # Machine config
    # ------------------------------------------------------------------

    def _spec_to_machine_config(self, session_id: str, spec: ComponentSpec) -> dict:
        """Convert a ComponentSpec to a Fly Machines API config payload.

        No `services` configured — Fly service registration triggers auto-stop on
        API-created apps (no fly.toml to set auto_stop_machines=off). Instead the
        backend communicates via 6PN private IPv6 directly, and k6 targets the
        app's private IP. Phase 2 of _wait_machine_healthy performs its own HTTP
        health check against the private IP.
        """
        env_dict = {k: str(v) for k, v in spec.env.items()}

        # Resource limits: Fly requires memory_mb in 256 MiB increments
        memory_mb = max(256, ((spec.memory_mb + 255) // 256) * 256)
        guest = {
            "cpu_kind": "shared",
            "memory_mb": memory_mb,
            "cpus": int(spec.cpus) or 1,
        }

        # cmd and entrypoint belong inside config.init, NOT at the top level.
        # Top-level cmd/entrypoint are silently ignored by Fly Machines API.
        init: dict[str, Any] = {}
        if spec.entrypoint:
            init["entrypoint"] = spec.entrypoint
        if spec.cmd:
            init["cmd"] = spec.cmd

        config: dict[str, Any] = {
            "image": spec.image,
            "env": env_dict,
            "guest": guest,
            "restart": {"policy": "always"},
        }
        if init:
            config["init"] = init

        return config

    async def _wait_machine_healthy(
        self,
        app_name: str,
        machine_id: str,
        component: str,
        spec: ComponentSpec,
        client: httpx.AsyncClient,
        timeout: float = 120.0,
    ) -> None:
        """Poll Fly Machine until 'started', then verify container health for components with ports."""
        deadline = time.time() + timeout
        interval = 2.0
        private_ip = None

        # Phase 1: wait for Fly machine state "started"
        while time.time() < deadline:
            try:
                resp = await client.get(f"/apps/{app_name}/machines/{machine_id}")
                if resp.status_code != 200:
                    await asyncio.sleep(interval)
                    continue
                data = resp.json()
                state = data.get("state", "")
                if state == "started":
                    private_ip = data.get("private_ip")
                    elapsed = time.time() - (deadline - timeout)
                    logger.info("%s machine started after %.1fs", component, elapsed)
                    break
                if state in ("stopped", "suspended", "destroyed"):
                    events = data.get("events", [])
                    event_summary = "; ".join(
                        f"{e.get('type','?')}:{e.get('message','')}"
                        for e in events[-5:]
                    ) if events else "no events"
                    logger.warning(
                        "%s machine %s state=%s events=[%s]",
                        component, machine_id[:12], state, event_summary,
                    )
                    raise ComponentBootError(
                        f"{component} machine is {state}: events=[{event_summary}]"
                    )
            except SessionBackendError:
                raise
            except Exception as e:
                logger.debug("Fly health poll for %s: %s", component, e)
            await asyncio.sleep(interval)
        else:
            raise ComponentBootError(f"{component} health check timed out after {timeout}s")

        # Phase 2: if component exposes ports, verify container HTTP health
        # Use a BARE client (no FlyV1 auth) — the Fly API token must not leak
        # to application containers over the 6PN health-check path.
        if spec.ports and private_ip:
            first_port = list(spec.ports.keys())[0]
            port_num = int(first_port.split("/")[0])
            health_url = f"http://[{private_ip}]:{port_num}/health"
            remaining = deadline - time.time()
            http_deadline = time.time() + max(remaining, 30.0)
            async with httpx.AsyncClient(timeout=5.0) as bare_client:
                while time.time() < http_deadline:
                    try:
                        hresp = await bare_client.get(health_url)
                        if hresp.status_code == 200:
                            total_elapsed = time.time() - (deadline - timeout)
                            logger.info("%s HTTP healthy after %.1fs", component, total_elapsed)
                            return
                    except Exception as e:
                        logger.debug(
                            "%s HTTP health check retry: %s → %s",
                            component, health_url, e,
                        )
                    await asyncio.sleep(1.0)
            raise ComponentBootError(
                f"{component} HTTP health check failed at {health_url} after machine started"
            )
        # No ports to check — machine started is sufficient
        total_elapsed = time.time() - (deadline - timeout)
        logger.info("%s healthy after %.1fs", component, total_elapsed)

    # ------------------------------------------------------------------
    # SessionBackend implementation
    # ------------------------------------------------------------------

    async def _boot_machine(
        self,
        app_name: str,
        session_id: str,
        spec: ComponentSpec,
        client: httpx.AsyncClient,
    ) -> str:
        """Create a single Fly Machine and wait for it to be healthy. Returns machine_id."""
        config = self._spec_to_machine_config(session_id, spec)
        machine_name = self._machine_name(session_id, spec.name)

        resp = await client.post(
            f"/apps/{app_name}/machines",
            json={"name": machine_name, "config": config, "region": FLY_REGION},
        )
        if resp.status_code not in (200, 201):
            body = resp.text[:500]
            raise ComponentBootError(
                f"Failed to create {spec.name} machine: {resp.status_code} {body}"
            )
        data = resp.json()
        machine_id = data.get("id")
        if not machine_id:
            raise ComponentBootError(f"Failed to create {spec.name}: no machine id")

        await self._wait_machine_healthy(app_name, machine_id, spec.name, spec, client)
        logger.info("Booted %s (machine=%s)", spec.name, machine_id[:12])
        return machine_id

    async def _wait_dns_resolvable(self, hostname: str, timeout: float = 90.0) -> None:
        """Poll until Fly 6PN DNS hostname resolves. No-op outside Fly network."""
        loop = asyncio.get_event_loop()
        deadline = time.time() + timeout
        while time.time() < deadline:
            try:
                await loop.run_in_executor(None, socket.getaddrinfo, hostname, None)
                logger.info("6PN DNS resolved: %s", hostname)
                return
            except (socket.gaierror, OSError):
                await asyncio.sleep(2)
        logger.warning("6PN DNS wait timed out for %s after %ds — proceeding anyway", hostname, timeout)

    async def create_session(
        self,
        session_id: str,
        components: list[ComponentSpec],
        on_progress=None,
        image: Optional[str] = None,
    ) -> None:
        """Create Fly app + boot all component machines.

        Boots data components (postgres, redis, etc.) first, fetches their
        private IPv6 addresses, then rewrites .internal hostnames in the app
        spec's env vars to use raw IPv6 before booting the app. This avoids
        Fly 6PN DNS propagation delays entirely — IPs are available immediately.
        """
        async with self._client() as client:
            app_name = await self._ensure_app(session_id, client)
            if on_progress:
                on_progress("container", "Provisioning session app...")

            data_specs = [s for s in components if s.name != "app"]
            app_specs = [s for s in components if s.name == "app"]

            # Phase 1: boot data components, collect private IPs
            ip_map: dict[str, str] = {}
            for spec in data_specs:
                if on_progress:
                    on_progress("container", f"Starting {spec.name}...")
                await self._boot_machine(app_name, session_id, spec, client)
                ip = await self._get_machine_private_ip(session_id, spec.name)
                ip_map[spec.name] = ip
                logger.info("%s private IPv6: %s", spec.name, ip)
                if on_progress:
                    on_progress(spec.name, f"{spec.name} ready")

            # Phase 2: rewrite .internal hostnames → [ipv6] in app env vars
            # DATABASE_URL / REDIS_URL use sc-{id8}-postgres.sc-{id8}.internal format
            # which doesn't resolve reliably; direct IPs always work on Fly 6PN.
            for spec in app_specs:
                for comp_name, ip in ip_map.items():
                    machine_name = self._machine_name(session_id, comp_name)
                    hostname = f"{machine_name}.{app_name}.internal"
                    for k, v in list(spec.env.items()):
                        if hostname in v:
                            spec.env[k] = v.replace(hostname, f"[{ip}]")
                            logger.info(
                                "Patched app env %s: %s → [%s]", k, hostname, ip
                            )

            # Phase 3: boot app with patched env
            for spec in app_specs:
                if on_progress:
                    on_progress("app", "Starting application...")
                await self._boot_machine(app_name, session_id, spec, client)
                if on_progress:
                    on_progress("app", "Application ready")

            # Cache app private IP for k6 TARGET_URL injection on first start_traffic call
            try:
                app_ip = await self._get_machine_private_ip(session_id, "app")
                self._app_ips[session_id] = app_ip
                logger.info("Cached app IPv6 for session %s: %s", session_id[:8], app_ip)
            except Exception as e:
                logger.warning("Could not cache app IP for %s: %s", session_id[:8], e)

    async def destroy_session(self, session_id: str) -> None:
        """Stop k6 traffic, then delete the Fly app (which deletes all its machines)."""
        try:
            await self.set_k6_vus(session_id, 0, '')
        except Exception:
            logger.warning("k6 stop failed for %s, continuing cleanup", session_id[:8])
        self._app_ips.pop(session_id, None)
        await self._delete_app(session_id)

    async def suspend_session(self, session_id: str) -> None:
        """Suspend all machines in the session app.

        Each machine retains its disk + memory state but stops billing for
        compute until resumed. Best-effort and idempotent: missing app /
        already-suspended machines are silently ignored.
        """
        app_name = self._app_name(session_id)
        # Best effort: stop k6 traffic first so it doesn't keep hammering a
        # suspended app. Ignore failures.
        try:
            await self.set_k6_vus(session_id, 0, '')
        except Exception:
            pass
        async with self._client() as client:
            try:
                resp = await client.get(f"/apps/{app_name}/machines")
            except Exception as e:
                logger.debug("suspend: list machines failed for %s: %s", app_name, e)
                return
            if resp.status_code == 404:
                return
            if resp.status_code != 200:
                logger.warning("suspend: list machines %s → %s", app_name, resp.status_code)
                return
            machines = resp.json() if isinstance(resp.json(), list) else []
            for m in machines:
                mid = m.get("id")
                state = m.get("state", "")
                if not mid or state in ("suspended", "stopped", "destroyed", "destroying"):
                    continue
                try:
                    sresp = await client.post(f"/apps/{app_name}/machines/{mid}/suspend")
                    if sresp.status_code not in (200, 204):
                        logger.warning(
                            "suspend %s/%s → %s %s",
                            app_name, mid[:12], sresp.status_code, sresp.text[:200],
                        )
                except Exception as e:
                    logger.debug("suspend %s/%s failed: %s", app_name, mid[:12], e)
            logger.info("Suspended session %s (%d machines)", session_id[:8], len(machines))

    async def resume_session(self, session_id: str) -> None:
        """Start all suspended machines in the session app and wait for healthy state."""
        app_name = self._app_name(session_id)
        async with self._client() as client:
            try:
                resp = await client.get(f"/apps/{app_name}/machines")
            except Exception as e:
                logger.debug("resume: list machines failed for %s: %s", app_name, e)
                return
            if resp.status_code != 200:
                logger.warning("resume: list machines %s → %s", app_name, resp.status_code)
                return
            machines = resp.json() if isinstance(resp.json(), list) else []
            started_ids = []
            for m in machines:
                mid = m.get("id")
                state = m.get("state", "")
                if not mid or state == "started":
                    continue
                try:
                    sresp = await client.post(f"/apps/{app_name}/machines/{mid}/start")
                    if sresp.status_code in (200, 204):
                        started_ids.append(mid)
                    else:
                        logger.warning(
                            "resume start %s/%s → %s %s",
                            app_name, mid[:12], sresp.status_code, sresp.text[:200],
                        )
                except Exception as e:
                    logger.debug("resume start %s/%s failed: %s", app_name, mid[:12], e)

            # Wait until every started machine reports state=started. Block up
            # to 30s so callers see a usable session after resume returns.
            deadline = time.time() + 30.0
            pending = set(started_ids)
            while pending and time.time() < deadline:
                await asyncio.sleep(1.0)
                for mid in list(pending):
                    try:
                        rresp = await client.get(f"/apps/{app_name}/machines/{mid}")
                        if rresp.status_code == 200 and rresp.json().get("state") == "started":
                            pending.discard(mid)
                    except Exception:
                        pass
            if pending:
                logger.warning(
                    "Resume %s: %d/%d machines not yet started after 30s",
                    session_id[:8], len(pending), len(started_ids),
                )
            else:
                logger.info(
                    "Resumed session %s (%d machines)", session_id[:8], len(started_ids),
                )

    async def destroy_all_sessions(self) -> None:
        """Delete orphan session apps for this environment only.

        Matches apps starting with `<SESSION_APP_PREFIX>-` so prod cleanup
        never touches stage apps and vice-versa. Excludes `sc-images`
        registry app explicitly.
        """
        prefix = f"{SESSION_APP_PREFIX}-"
        async with self._client() as client:
            try:
                resp = await client.get(f"/apps?org_slug={FLY_ORG}")
                if resp.status_code != 200:
                    return
                apps = resp.json().get("apps", [])
                for app in apps:
                    name = app.get("name", "")
                    if name.startswith(prefix) and len(name) > len(prefix) and name != "sc-images":
                        try:
                            await client.delete(f"/apps/{name}")
                            logger.info("Startup cleanup: deleted orphan app %s", name)
                        except Exception as e:
                            logger.debug("Startup cleanup delete %s: %s", name, e)
            except Exception as e:
                logger.debug("Startup cleanup list apps failed: %s", e)

    async def add_component(self, session_id: str, spec: ComponentSpec) -> None:
        """Add a machine to an existing Fly app."""
        async with self._client() as client:
            app_name = self._app_name(session_id)
            config = self._spec_to_machine_config(session_id, spec)
            machine_name = self._machine_name(session_id, spec.name)

            resp = await client.post(
                f"/apps/{app_name}/machines",
                json={"name": machine_name, "config": config, "region": FLY_REGION},
            )
            if resp.status_code not in (200, 201):
                body = resp.text[:500]
                raise ComponentBootError(
                    f"Failed to add {spec.name}: {resp.status_code} {body}"
                )

            data = resp.json()
            machine_id = data.get("id")
            await self._wait_machine_healthy(app_name, machine_id, spec.name, spec, client)

    async def remove_component(self, session_id: str, component: str) -> None:
        """Stop and remove a machine."""
        async with self._client() as client:
            app_name = self._app_name(session_id)
            machine_name = self._machine_name(session_id, component)

            # Find machine by name
            resp = await client.get(f"/apps/{app_name}/machines")
            if resp.status_code == 200:
                for m in resp.json():
                    if m.get("name") == machine_name:
                        mid = m["id"]
                        await client.delete(f"/apps/{app_name}/machines/{mid}")
                        logger.info("Removed %s from %s", component, app_name)
                        return

    async def replace_component(
        self,
        session_id: str,
        component: str,
        spec: ComponentSpec,
    ) -> None:
        """Replace a machine: remove old, add new."""
        await self.remove_component(session_id, component)
        await self.add_component(session_id, spec)

    async def get_health(self, session_id: str) -> SessionHealth:
        """Poll all machines in the session app for health."""
        app_name = self._app_name(session_id)
        components: list[ComponentHealth] = []

        async with self._client() as client:
            try:
                resp = await client.get(f"/apps/{app_name}/machines")
                if resp.status_code == 200:
                    for m in resp.json():
                        name = m.get("name", "")
                        comp = name.removeprefix(f"{app_name}-")
                        state = m.get("state", "unknown")
                        is_healthy = state == "started"
                        components.append(ComponentHealth(
                            component=comp,
                            status=state,
                            healthy=is_healthy,
                        ))
            except Exception:
                pass

        return SessionHealth(
            session_id=session_id,
            components=components,
            network_ready=True,  # 6PN is managed by Fly
        )

    async def _get_machine_private_ip(self, session_id: str, component: str) -> str:
        """Return the 6PN private IPv6 address of a machine."""
        app_name = self._app_name(session_id)
        machine_name = self._machine_name(session_id, component)
        async with self._client() as client:
            resp = await client.get(f"/apps/{app_name}/machines")
            if resp.status_code != 200:
                raise ComponentNotFoundError(f"App {app_name} not found or no machines")
            for m in resp.json():
                if m.get("name") == machine_name:
                    ip = m.get("private_ip")
                    if not ip:
                        raise ExecError(f"Machine {machine_name} has no private_ip")
                    return ip
        raise ComponentNotFoundError(f"Machine {machine_name} not found in {app_name}")

    async def get_component_ip(self, session_id: str, component: str) -> Optional[str]:
        try:
            ip = await self._get_machine_private_ip(session_id, component)
            return f'[{ip}]'
        except Exception:
            return None

    async def exec_in_component(
        self,
        session_id: str,
        component: str,
        cmd: list[str],
        tty: bool = True,
    ) -> ExecHandle:
        """Open an interactive exec session via the in-container term_service (port 8765).

        term_service.py runs inside every session container under supervisord.
        The backend reaches it via Fly's 6PN private network (fdaa::/8).
        Protocol:
          1. Connect to ws://[{private_ip}]:8765
          2. Send JSON: {"cmd": [...], "cols": 80, "rows": 24}
          3. All subsequent messages are raw stdin/stdout bytes.
        """
        private_ip = await self._get_machine_private_ip(session_id, component)
        ws_url = f"ws://[{private_ip}]:8765"
        try:
            ws = await ws_client.connect(
                ws_url,
                open_timeout=10,
                ping_interval=20,
                ping_timeout=60,
            )
            await ws.send(json.dumps({"cmd": cmd, "cols": 220, "rows": 50}))
            return FlyExecHandle(ws)
        except SessionBackendError:
            raise
        except Exception as e:
            raise ExecError(f"Fly term_service connect failed for {component} at {private_ip}: {e}") from e

    async def stream_logs(
        self,
        session_id: str,
        component: str,
        since: Optional[str] = None,
    ) -> AsyncIterator[bytes]:
        """Stream logs from a Fly Machine."""
        app_name = self._app_name(session_id)
        machine_name = self._machine_name(session_id, component)

        async with self._client() as client:
            resp = await client.get(f"/apps/{app_name}/machines")
            machine_id = None
            if resp.status_code == 200:
                for m in resp.json():
                    if m.get("name") == machine_name:
                        machine_id = m["id"]
                        break

        if not machine_id:
            return

        # Fly logs use a separate endpoint
        log_url = f"{FLY_API_BASE}/apps/{app_name}/machines/{machine_id}/logs"
        async with httpx.AsyncClient(timeout=None) as client:
            async with client.stream(
                "GET",
                log_url,
                headers={"Authorization": f"Bearer {self._token}"},
            ) as resp:
                async for chunk in resp.aiter_bytes():
                    yield chunk

    async def inject_env(
        self,
        session_id: str,
        component: str,
        env_additions: dict[str, str],
        env_removals: Optional[list[str]] = None,
    ) -> None:
        """Inject env vars by updating the machine config.

        This replaces the machine with the same image but updated env.
        State on persistent volumes survives.
        """
        app_name = self._app_name(session_id)
        machine_name = self._machine_name(session_id, component)

        async with self._client() as client:
            resp = await client.get(f"/apps/{app_name}/machines")
            machine_id = None
            current_config = {}
            if resp.status_code == 200:
                for m in resp.json():
                    if m.get("name") == machine_name:
                        machine_id = m["id"]
                        current_config = m.get("config", {})
                        break

        if not machine_id:
            raise ComponentNotFoundError(f"Machine {machine_name} not found")

        current_env = current_config.get("env", {})
        current_env.update(env_additions)
        if env_removals:
            for k in env_removals:
                current_env.pop(k, None)

        current_config["env"] = current_env  # merge updated env into full config

        async with self._client() as client:
            update_resp = await client.post(
                f"/apps/{app_name}/machines/{machine_id}",
                json={"config": current_config},
            )
            if update_resp.status_code not in (200, 201):
                logger.warning(
                    "Env inject failed for %s: %d %s",
                    component, update_resp.status_code, update_resp.text[:200],
                )
                return
            logger.info("Env updated for %s machine %s", component, machine_id[:12])
            # POST update replaces machine config; explicit restart ensures env is picked up
            await client.post(f"/apps/{app_name}/machines/{machine_id}/restart")

    async def get_container_port(
        self,
        session_id: str,
        component: str,
        internal_port: int,
    ) -> Optional[int]:
        """Fly does not expose host ports by default — return None.
        Internal communication uses 6PN hostnames."""
        return None  # Fly services are internal via 6PN

    def get_app_ip(self, session_id: str) -> Optional[str]:
        """Return cached app private IPv6 for metrics/logs access."""
        return self._app_ips.get(session_id)

    # Per-component CPU rate state (for process_cpu_seconds_total deltas)
    _cpu_rates: dict[str, dict] = {}  # key = f"{session_id}:{component}" → {cpu_s, ts}

    async def stats(self, session_id: str, component: str) -> Optional[dict]:
        """Return live CPU / memory stats for a Fly Machine.

        For 'app': fetches the app's /metrics endpoint and computes CPU percent
        from process_cpu_seconds_total rate (cross-platform, no /proc/stat).

        For other components: falls back to /proc/stat exec via term_service
        (with improved FlyExecHandle resilience).
        """
        if component == "app":
            return await self._app_stats(session_id)
        # Fallback: /proc/stat exec for postgres / redis / kafka
        try:
            cpu = await self._read_proc_stat_cpu(session_id, component)
            return {"cpu_percent": cpu, "memory_mb": None}
        except Exception:
            return None

    async def _app_stats(self, session_id: str) -> Optional[dict]:
        """Fetch app /metrics, compute CPU from process_cpu_seconds_total rate."""
        import time as _time
        app_ip = self._app_ips.get(session_id)
        if not app_ip:
            try:
                app_ip = await self._get_machine_private_ip(session_id, "app")
                self._app_ips[session_id] = app_ip
            except Exception:
                return None

        url = f"http://[{app_ip}]:8080/metrics"
        try:
            async with httpx.AsyncClient(timeout=5.0) as client:
                resp = await client.get(url)
                if resp.status_code != 200:
                    return None
                text = resp.text
        except Exception:
            return None

        # Parse process_cpu_seconds_total from Prometheus text
        cpu_seconds = None
        for line in text.splitlines():
            if line.startswith("process_cpu_seconds_total"):
                parts = line.split()
                if len(parts) >= 2:
                    try:
                        cpu_seconds = float(parts[1])
                    except ValueError:
                        pass
                break

        if cpu_seconds is None:
            return None

        key = f"{session_id}:app"
        prev = FlyBackend._cpu_rates.get(key)
        FlyBackend._cpu_rates[key] = {"cpu_s": cpu_seconds, "ts": _time.time()}

        if prev is None:
            return {"cpu_percent": None, "memory_mb": None}  # need two samples

        elapsed = _time.time() - prev["ts"]
        if elapsed < 0.5:
            return {"cpu_percent": 0.0, "memory_mb": None}

        cpu_delta = cpu_seconds - prev["cpu_s"]
        # process_cpu_seconds_total is cumulative seconds; rate = delta / elapsed
        # as a percentage of 1 CPU core (100% = 1 full core saturated)
        if cpu_delta > 0 and elapsed > 0:
            cpu_percent = round((cpu_delta / elapsed) * 100.0, 1)
        else:
            cpu_percent = 0.0

        return {"cpu_percent": min(cpu_percent, 100.0 * 4), "memory_mb": None}

    async def _read_proc_stat_cpu(self, session_id: str, component: str) -> Optional[float]:
        """Read /proc/stat via term_service exec, compute CPU percent from delta."""
        import time as _time
        key = f"{session_id}:{component}_procstat"
        try:
            handle = await self.exec_in_component(
                session_id, component, ["cat", "/proc/stat"], tty=False
            )
            chunks = []
            while True:
                chunk = await asyncio.wait_for(handle.recv(), timeout=5.0)
                if not chunk:
                    break
                chunks.append(chunk)
            await handle.close()
            out = b"".join(chunks).decode(errors="replace")
        except Exception:
            return None

        first_line = out.splitlines()[0] if out.splitlines() else ""
        parts = first_line.split()
        if len(parts) < 5:
            return None
        try:
            user = int(parts[1])
            nice = int(parts[2])
            system = int(parts[3])
            idle = int(parts[4])
        except (ValueError, IndexError):
            return None

        total = user + nice + system + idle
        now = _time.time()
        prev = FlyBackend._cpu_rates.get(key)
        FlyBackend._cpu_rates[key] = {"cpu_s": total, "idle": idle, "ts": now}

        if prev is None:
            return None

        elapsed = now - prev["ts"]
        if elapsed < 0.5:
            return None

        total_delta = total - prev["cpu_s"]
        idle_delta = idle - prev["idle"]
        if total_delta <= 0:
            return None

        cpu_pct = 100.0 - (idle_delta / total_delta * 100.0)
        return round(max(0.0, min(cpu_pct, 100.0)), 1)

    async def set_k6_vus(
        self,
        session_id: str,
        rps: int,
        script_b64: str,
        env_overrides: Optional[dict[str, str]] = None,
    ) -> None:
        """Delegate k6 traffic to the shared k6 orchestrator service. rps=0 stops traffic."""
        k6_service_url = os.environ.get("K6_SERVICE_URL")
        if not k6_service_url:
            logger.error("K6_SERVICE_URL not set — cannot start/stop k6 traffic")
            return

        if rps <= 0:
            async with httpx.AsyncClient() as client:
                resp = await client.post(
                    f"{k6_service_url}/stop",
                    json={"session_id": session_id},
                )
                resp.raise_for_status()
                logger.info("k6 stop request sent for session %s", session_id)
            return

        # k6 runs in a separate Fly app and reaches the session app over 6PN.
        # Cross-app {machine}.{app}.internal DNS does not resolve reliably, so we
        # target the app machine's raw private IPv6. Cached at create; resolve
        # live on miss (the in-memory cache is per-worker).
        app_ip = self._app_ips.get(session_id)
        if not app_ip:
            app_ip = await self._get_machine_private_ip(session_id, "app")
            self._app_ips[session_id] = app_ip
        target_url = f"http://[{app_ip}]:8080"

        async with httpx.AsyncClient() as client:
            try:
                resp = await client.post(
                    f"{k6_service_url}/run",
                    json={
                        "session_id": session_id,
                        "rps": rps,
                        "script_b64": script_b64,
                        "target_url": target_url,
                        "env_overrides": env_overrides or {},
                    },
                )
                resp.raise_for_status()
                logger.info("k6 run request sent: rps=%d target=%s", rps, target_url)
            except Exception as e:
                logger.error("Failed to send k6 run request: %s", e)
                raise
