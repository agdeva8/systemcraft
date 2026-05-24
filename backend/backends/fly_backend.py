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


class FlyExecHandle:
    """ExecHandle backed by Fly's exec WebSocket."""

    def __init__(self, ws):
        self._ws = ws
        self._closed = False

    async def send(self, data: bytes) -> None:
        if self._closed:
            return
        try:
            await self._ws.send(data)
        except Exception:
            pass

    async def recv(self) -> bytes:
        if self._closed:
            return b""
        try:
            return await self._ws.recv()
        except Exception:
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

    # ------------------------------------------------------------------
    # httpx client
    # ------------------------------------------------------------------

    def _client(self) -> httpx.AsyncClient:
        return httpx.AsyncClient(
            base_url=FLY_API_BASE,
            headers={
                "Authorization": f"Bearer {self._token}",
                "Content-Type": "application/json",
            },
            timeout=httpx.Timeout(30.0),
        )

    def _app_name(self, session_id: str) -> str:
        # Fly app names: sc-<session_id>  (use first 8 chars for brevity)
        return f"sc-{session_id[:8]}"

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
        """Convert a ComponentSpec to a Fly Machines API config payload."""
        env_dict = {k: str(v) for k, v in spec.env.items()}

        services = []
        for container_port, host_port in spec.ports.items():
            port_num = int(container_port.split("/")[0])
            svc = {
                "protocol": "tcp",
                "internal_port": port_num,
            }
            if host_port is not None:
                svc["ports"] = [{"port": host_port}]
            services.append(svc)

        # Resource limits: Fly uses VM size or direct memory_mb
        guest = {
            "memory_mb": spec.memory_mb,
            "cpus": int(spec.cpus) or 1,
        }

        config: dict[str, Any] = {
            "image": spec.image,
            "env": env_dict,
            "guest": guest,
        }
        if spec.cmd:
            config["cmd"] = spec.cmd
        if services:
            config["services"] = services
        if spec.restart_policy and spec.restart_policy != "unless-stopped":
            config["restart"] = {"policy": spec.restart_policy}

        # Health check
        if spec.health_check:
            config["checks"] = {
                "httpget" if spec.health_check.test[0] == "curl" else "script": {
                    "type": "http" if spec.health_check.test[0] == "curl" else "script",
                    "interval": f"{int(spec.health_check.interval_seconds * 1e9)}ns",
                    "timeout": f"{int(spec.health_check.timeout_seconds * 1e9)}ns",
                }
            }

        return config

    async def _wait_machine_healthy(
        self,
        app_name: str,
        machine_id: str,
        component: str,
        spec: ComponentSpec,
        client: httpx.AsyncClient,
        timeout: float = 60.0,
    ) -> None:
        """Poll a Fly Machine until 'started' or timeout."""
        deadline = time.time() + timeout
        interval = 2.0

        while time.time() < deadline:
            try:
                resp = await client.get(f"/apps/{app_name}/machines/{machine_id}")
                if resp.status_code != 200:
                    await asyncio.sleep(interval)
                    continue
                data = resp.json()
                state = data.get("state", "")
                if state == "started":
                    logger.info("%s healthy after %.1fs", component, time.time() - (deadline - timeout))
                    return
                if state in ("stopped", "suspended", "destroyed"):
                    raise ComponentBootError(
                        f"{component} machine is {state}: {data.get('message', '')}"
                    )
            except SessionBackendError:
                raise
            except Exception as e:
                logger.debug("Fly health poll for %s: %s", component, e)
            await asyncio.sleep(interval)

        raise ComponentBootError(f"{component} health check timed out after {timeout}s")

    # ------------------------------------------------------------------
    # SessionBackend implementation
    # ------------------------------------------------------------------

    async def create_session(
        self,
        session_id: str,
        components: list[ComponentSpec],
    ) -> None:
        """Create Fly app + boot all component machines."""
        async with self._client() as client:
            app_name = await self._ensure_app(session_id, client)

            for spec in components:
                config = self._spec_to_machine_config(session_id, spec)
                machine_name = self._machine_name(session_id, spec.name)

                resp = await client.post(
                    f"/apps/{app_name}/machines",
                    json={
                        "name": machine_name,
                        "config": config,
                        "region": FLY_REGION,
                    },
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

    async def destroy_session(self, session_id: str) -> None:
        """Delete the Fly app (which deletes all its machines)."""
        await self._delete_app(session_id)

    async def add_component(self, session_id: str, spec: ComponentSpec) -> None:
        """Add a machine to an existing Fly app."""
        async with self._client() as client:
            app_name = self._app_name(session_id)
            config = self._spec_to_machine_config(session_id, spec)
            machine_name = self._machine_name(session_id, spec.name)

            resp = await client.post(
                f"/apps/{app_name}/machines",
                json={
                    "name": machine_name,
                    "config": config,
                    "region": FLY_REGION,
                },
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
            ws = await ws_client.connect(ws_url, open_timeout=10)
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

        async with self._client() as client:
            update_resp = await client.patch(
                f"/apps/{app_name}/machines/{machine_id}",
                json={"config": {"env": current_env}},
            )
            if update_resp.status_code != 200:
                logger.warning("Env inject failed for %s: %d", component, update_resp.status_code)

            # Signal the machine to restart with new env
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
