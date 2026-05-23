"""
session_manager.py — Docker SDK-based session lifecycle manager.

Model: each session is a Docker network (sc_{session_id}) with individual
named containers (sc_{session_id}_{component}). Adding a component boots one
new container and restarts app with updated env vars (~2s). No full teardown.

Naming:
  network:    sc_{session_id}
  containers: sc_{session_id}_{component}   e.g. sc_abc123_app, sc_abc123_postgres
"""

import asyncio
import json
import logging
import os
import time
from collections import deque
from datetime import datetime, timedelta
from pathlib import Path
from typing import Optional

import httpx

try:
    import docker
    import docker.errors
except Exception as e:
    docker = None
    docker_errors = e
    # We'll handle missing Docker later in SessionManager

logger = logging.getLogger(__name__)

SESSION_TTL = timedelta(minutes=45)
HEARTBEAT_TIMEOUT = 30
CLEANUP_INTERVAL = 15

VU_SCALE_FACTOR = 10
MAX_ACTUAL_VUS = 200
RPS_PER_VU = 15

_INFRA_ROOT = Path(__file__).parent.parent / "infra"
_SCENARIOS_ROOT = _INFRA_ROOT / "scenarios"
_REGISTRY_PATH = _INFRA_ROOT / "component_registry.json"
_SAVED_SESSIONS_PATH = Path(__file__).parent / "saved_sessions.json"


def _load_json(path: Path) -> dict:
    with open(path) as f:
        return json.load(f)


def _save_json(path: Path, data):
    with open(path, "w") as f:
        json.dump(data, f, indent=2, default=str)


class SessionManager:
    MAX_SAVED_PER_USER = 100
    SAVED_TTL_SECONDS = 7 * 24 * 3600  # 7 days

    def __init__(self):
        try:
            self.client = docker.from_env()
        except Exception as e:
            logger.error("Docker client init failed: %s", e)
            self.client = None
        self._sessions: dict[str, dict] = {}
        self._k6_processes: dict[str, object] = {}
        self._registry: dict = {}
        self._saved: dict[str, dict] = {}
        self._log_buffers: dict[str, deque] = {}      # session_id -> deque of recent log entries (for replay)
        self._log_queues: dict[str, asyncio.Queue] = {}  # session_id -> live push queue
        self._log_tasks: dict[str, asyncio.Task] = {}    # session_id -> background poll task
        self._load_registries()

    def _load_registries(self):
        if _REGISTRY_PATH.exists():
            self._registry = _load_json(_REGISTRY_PATH)
            logger.info("Loaded component registry: %s", list(self._registry.keys()))
        else:
            logger.warning("component_registry.json not found at %s", _REGISTRY_PATH)
        self._load_saved_sessions()

    def _load_saved_sessions(self):
        if _SAVED_SESSIONS_PATH.exists():
            self._saved = _load_json(_SAVED_SESSIONS_PATH)
            logger.info("Loaded %d saved sessions", len(self._saved))
        else:
            self._saved = {}

    def _spec_path(self, scenario: str, state: str) -> Path:
        return _SCENARIOS_ROOT / scenario / state / "failure_spec.json"

    def _network_name(self, session_id: str) -> str:
        return f"sc_{session_id}"

    def _container_name(self, session_id: str, component: str) -> str:
        return f"sc_{session_id}_{component}"

    def _interpolate(self, value: str, session_id: str) -> str:
        """Replace {session_id} placeholders in env value strings."""
        return value.replace("{session_id}", session_id)

    def _interpolate_env(self, env: dict, session_id: str) -> dict:
        return {k: self._interpolate(str(v), session_id) for k, v in env.items()}

    # ── Startup / Cleanup ──────────────────────────────────────────────────────

    async def startup(self):
        logger.info("SessionManager startup: cleaning orphan containers")
        await self._cleanup_orphans()

    async def _cleanup_orphans(self):
        """Remove sc_* containers and networks that have no matching active session."""
        loop = asyncio.get_event_loop()
        try:
            containers = await loop.run_in_executor(
                None,
                lambda: self.client.containers.list(filters={"name": "sc_"}, all=True),
            )
            for c in containers:
                name = c.name  # e.g. sc_abc123_app
                parts = name.split("_")
                if len(parts) < 3:
                    continue
                # Extract session_id: everything between first _ and last _component
                # name format: sc_{session_id}_{component} — session_id has no underscores
                # since we use full uuid without dashes: sc_{session_id}_{component}
                # session_id could have dashes e.g. sc_a1b2-...-xyz_app
                # so split on first 'sc_' then rsplit on last '_'
                without_prefix = name[3:]  # strip 'sc_'
                sid, _, comp = without_prefix.rpartition("_")
                if sid and sid not in self._sessions:
                    logger.info("Removing orphan container: %s", name)
                    try:
                        c.remove(force=True)
                    except Exception as e:
                        logger.warning("Failed to remove orphan container %s: %s", name, e)

            networks = await loop.run_in_executor(
                None,
                lambda: self.client.networks.list(names=["sc_"]),
            )
            for net in networks:
                without_prefix = net.name[3:]  # strip 'sc_'
                if without_prefix not in self._sessions:
                    try:
                        net.remove()
                        logger.info("Removed orphan network: %s", net.name)
                    except Exception as e:
                        logger.warning("Failed to remove orphan network %s: %s", net.name, e)
        except Exception as e:
            logger.warning("Orphan cleanup error: %s", e)

    # ── Session Lifecycle ──────────────────────────────────────────────────────

    async def create_session(
        self,
        scenario: str,
        state: str,
        session_id: str,
    ) -> int:
        """Boot all components for the given scenario/state. Returns boot_time_ms."""
        spec_path = self._spec_path(scenario, state)
        if not spec_path.exists():
            raise FileNotFoundError(f"failure_spec.json not found: {spec_path}")

        spec = _load_json(spec_path)
        loop = asyncio.get_event_loop()
        t0 = time.time()

        # Create Docker network
        network_name = self._network_name(session_id)
        try:
            await loop.run_in_executor(
                None,
                lambda: self.client.networks.create(network_name, driver="bridge"),
            )
        except docker.errors.APIError as e:
            if "already exists" not in str(e):
                raise RuntimeError(f"Failed to create network {network_name}: {e}")

        self._sessions[session_id] = {
            "session_id": session_id,
            "scenario": scenario,
            "state": state,
            "project_name": f"sc_{session_id}",
            "created_at": time.time(),
            "created_dt": datetime.now(),
            "running": False,
            "k6_process": None,
            "last_heartbeat": time.time(),
            "ws_connections": 0,
            "ws_ever_connected": False,
            "actual_vus": 0,
            "display_vus": 0,
            "running_components": [],
            "addable_components": spec["components"].get("addable", []),
            "required_to_advance": spec["components"].get("required_to_advance", []),
        }

        # Boot each component in spec["components"]["running"]
        for component in spec["components"]["running"]:
            try:
                await self._boot_component(session_id, component, spec)
            except Exception as e:
                # Partial cleanup — destroy what we started
                await self.destroy_session(session_id)
                raise RuntimeError(f"Failed to boot component '{component}': {e}") from e
            self._sessions[session_id]["running_components"].append(component)

        # Brief wait for app server to finish startup
        await asyncio.sleep(1)

        self._sessions[session_id]["running"] = True
        self.start_log_stream(session_id)
        return int((time.time() - t0) * 1000)

    async def add_component(self, session_id: str, component: str) -> dict:
        """Boot a single new component and inject its env var into the app container."""
        info = self._sessions.get(session_id)
        if not info:
            raise ValueError(f"Session {session_id} not found")

        spec = _load_json(self._spec_path(info["scenario"], info["state"]))
        addable = spec["components"].get("addable", [])

        if component not in addable:
            raise ValueError(
                f"Component '{component}' is not addable in state '{info['state']}'. "
                f"Addable: {addable}"
            )

        reg = self._registry.get(component)
        if not reg:
            raise ValueError(f"Component '{component}' not found in component_registry.json")

        # Boot the component container
        await self._boot_component(session_id, component, spec)
        if component not in info["running_components"]:
            info["running_components"].append(component)

        # Update addable list (remove what was just added)
        info["addable_components"] = [c for c in info["addable_components"] if c != component]

        # Inject env var into app container
        env_key = reg.get("app_env_key")
        env_template = reg.get("app_env_template", "")
        if env_key and env_template:
            env_value = self._interpolate(env_template, session_id)
            await self._restart_app_with_env(
                session_id,
                spec,
                env_additions={env_key: env_value},
            )

        opens_file = reg.get("opens_file", "")
        return {"component": component, "status": "running", "opens_file": opens_file}

    async def remove_component(self, session_id: str, component: str) -> None:
        """Stop and remove a single component container, then restart app without its env var."""
        info = self._sessions.get(session_id)
        if not info:
            raise ValueError(f"Session {session_id} not found")

        reg = self._registry.get(component)
        loop = asyncio.get_event_loop()

        container_name = self._container_name(session_id, component)
        try:
            container = await loop.run_in_executor(
                None,
                lambda: self.client.containers.get(container_name),
            )
            await loop.run_in_executor(None, lambda: container.stop(timeout=5))
            await loop.run_in_executor(None, lambda: container.remove())
        except docker.errors.NotFound:
            logger.warning("Container %s not found during remove", container_name)
        except Exception as e:
            logger.warning("Error removing container %s: %s", container_name, e)

        info["running_components"] = [c for c in info["running_components"] if c != component]

        if reg:
            env_key = reg.get("app_env_key")
            if env_key:
                spec = _load_json(self._spec_path(info["scenario"], info["state"]))
                await self._restart_app_with_env(
                    session_id,
                    spec,
                    env_removals=[env_key],
                )

    async def transition_state(self, session_id: str, new_state: str) -> dict:
        """Delta-transition: add/remove/reconfigure containers to match the new state spec."""
        info = self._sessions.get(session_id)
        if not info:
            raise ValueError(f"Session {session_id} not found")

        scenario = info["scenario"]
        old_state = info["state"]
        spec_path = self._spec_path(scenario, new_state)
        if not spec_path.exists():
            raise FileNotFoundError(f"failure_spec.json not found: {spec_path}")

        new_spec = _load_json(spec_path)
        new_running = new_spec["components"]["running"]

        # Deduplicate: handle stale duplicates that may have accumulated in running_components
        seen = set()
        current_running = []
        for c in info["running_components"]:
            if c not in seen:
                seen.add(c)
                current_running.append(c)
        if len(current_running) != len(info["running_components"]):
            info["running_components"] = list(current_running)

        loop = asyncio.get_event_loop()
        t0 = time.time()

        logger.info(
            "Transition %s: %s → %s  current=%s  target=%s",
            session_id[:8], old_state, new_state, current_running, new_running,
        )

        # Re-read old spec once
        old_spec = _load_json(self._spec_path(scenario, old_state))

        # --- Components whose machine_config changed → stop old, boot new ---
        for component in current_running:
            if component not in new_running or component == "app":
                continue
            old_cfg = old_spec.get("machine_config", {}).get(component, {})
            new_cfg = new_spec.get("machine_config", {}).get(component, {})
            if old_cfg != new_cfg:
                container_name = self._container_name(session_id, component)
                logger.info("Reconfiguring %s (config changed)", component)
                try:
                    container = await loop.run_in_executor(
                        None,
                        lambda cn=container_name: self.client.containers.get(cn),
                    )
                    await loop.run_in_executor(None, lambda: container.stop(timeout=5))
                    await loop.run_in_executor(None, lambda: container.remove())
                except docker.errors.NotFound:
                    pass
                await self._boot_component(session_id, component, new_spec)

        # --- Components to remove (not in target) ---
        for component in current_running:
            if component not in new_running and component != "app":
                container_name = self._container_name(session_id, component)
                logger.info("Removing component: %s", component)
                try:
                    container = await loop.run_in_executor(
                        None,
                        lambda cn=container_name: self.client.containers.get(cn),
                    )
                    await loop.run_in_executor(None, lambda: container.stop(timeout=5))
                    await loop.run_in_executor(None, lambda: container.remove())
                except docker.errors.NotFound:
                    pass

        # --- Components to add (in target but not current) ---
        for component in new_running:
            if component not in current_running and component != "app":
                logger.info("Adding component: %s", component)
                await self._boot_component(session_id, component, new_spec)

        # --- Update session state ---
        info["state"] = new_state
        info["running_components"] = list(new_running)
        info["addable_components"] = new_spec["components"].get("addable", [])
        info["required_to_advance"] = new_spec["components"].get("required_to_advance", [])

        # --- Restart app with new env (dependencies are already up) ---
        logger.info("Restarting app with updated env (dependencies healthy)")
        await self._restart_app_with_env(session_id, new_spec)

        # Kill and optionally restart k6
        old_k6 = info.get("k6_process")
        prev_display_vus = info.get("display_vus", 0)
        if old_k6 and old_k6.returncode is None:
            try:
                old_k6.terminate()
                await old_k6.wait()
            except Exception:
                pass
        info["k6_process"] = None
        info["actual_vus"] = 0
        info["display_vus"] = 0

        elapsed_ms = int((time.time() - t0) * 1000)
        logger.info("Transition complete (%dms): %s → %s", elapsed_ms, old_state, new_state)

        if prev_display_vus > 0:
            await self.start_traffic(session_id, prev_display_vus)

        return self.get_session_info(session_id)

    async def destroy_session(self, session_id: str) -> None:
        """Stop all containers, remove network, clean up session."""
        self.stop_log_stream(session_id)
        info = self._sessions.pop(session_id, None)
        if not info:
            return

        # Stop k6 reader task
        reader = info.get("k6_reader_task")
        if reader:
            reader.cancel()

        # Stop k6
        k6 = info.get("k6_process")
        if k6 and k6.returncode is None:
            try:
                k6.terminate()
                await k6.wait()
            except Exception:
                pass

        loop = asyncio.get_event_loop()

        # Stop and remove all session containers
        try:
            prefix = f"sc_{session_id}_"
            containers = await loop.run_in_executor(
                None,
                lambda: self.client.containers.list(
                    filters={"name": prefix}, all=True
                ),
            )
            for c in containers:
                if c.name.startswith(prefix):
                    try:
                        await loop.run_in_executor(None, lambda ct=c: ct.remove(force=True))
                    except Exception as e:
                        logger.warning("Error removing container %s: %s", c.name, e)
        except Exception as e:
            logger.warning("Error listing containers for session %s: %s", session_id, e)

        # Remove network
        network_name = self._network_name(session_id)
        try:
            net = await loop.run_in_executor(
                None,
                lambda: self.client.networks.get(network_name),
            )
            await loop.run_in_executor(None, lambda: net.remove())
        except docker.errors.NotFound:
            pass
        except Exception as e:
            logger.warning("Error removing network %s: %s", network_name, e)

        # Remove persistent data volumes
        for suffix in ("_postgres_data", "_redis_data"):
            vol_name = f"sc_{session_id}{suffix}"
            try:
                vol = await loop.run_in_executor(
                    None,
                    lambda vn=vol_name: self.client.volumes.get(vn),
                )
                await loop.run_in_executor(None, lambda v=vol: v.remove(force=True))
                logger.debug("Removed volume %s", vol_name)
            except docker.errors.NotFound:
                pass
            except Exception as e:
                logger.warning("Error removing volume %s: %s", vol_name, e)

        logger.info("Destroyed session %s", session_id)

    # ── Session Save / Resume ──────────────────────────────────────────────────

    def save_session(self, session_id: str, user_tag: str, label: str = "", concept_slug: str = "") -> dict:
        """Snapshots a running session to disk. No limit on saves per user."""
        info = self._sessions.get(session_id)
        if not info:
            raise ValueError(f"Session {session_id} not found")

        saved_id = f"save_{session_id[:8]}"
        entry = {
            "saved_id": saved_id,
            "label": label or f"Session {session_id[:8]}",
            "session_id": session_id,
            "scenario": info["scenario"],
            "state": info["state"],
            "concept_slug": concept_slug,
            "running_components": list(info.get("running_components", [])),
            "display_vus": info.get("display_vus", 0),
            "user_tag": user_tag,
            "saved_at": int(time.time()),
        }
        self._saved[saved_id] = entry
        _save_json(_SAVED_SESSIONS_PATH, self._saved)
        logger.info("Saved session %s → %s (user=%s label=%s concept=%s)", session_id, saved_id, user_tag, label, concept_slug)
        return entry

    def list_saved_sessions(self, user_tag: str) -> list[dict]:
        """Return all saved sessions for a user, sorted newest first."""
        now = time.time()
        # Purge expired
        expired = [
            sid for sid, s in self._saved.items()
            if now - s.get("saved_at", 0) > self.SAVED_TTL_SECONDS
        ]
        for eid in expired:
            self._saved.pop(eid, None)
        if expired:
            _save_json(_SAVED_SESSIONS_PATH, self._saved)

        user_saves = [s for s in self._saved.values() if s.get("user_tag") == user_tag]
        user_saves.sort(key=lambda s: s.get("saved_at", 0), reverse=True)
        return user_saves

    def find_saved_by_concept(self, user_tag: str, concept_slug: str) -> Optional[dict]:
        """Find a saved session for a user by concept slug. Returns newest match."""
        matches = [
            s for s in self._saved.values()
            if s.get("user_tag") == user_tag and s.get("concept_slug") == concept_slug
        ]
        if not matches:
            return None
        matches.sort(key=lambda s: s.get("saved_at", 0), reverse=True)
        return matches[0]

    def find_saved_by_session_id(self, session_id: str) -> Optional[dict]:
        """Find a saved session entry by its session_id."""
        for s in self._saved.values():
            if s.get("session_id") == session_id:
                return s
        return None

    async def recover_session(self, saved: dict) -> None:
        """Re-register a session from a saved entry. Verifies containers exist."""
        session_id = saved["session_id"]
        loop = asyncio.get_event_loop()

        # Verify at least the app container is still running
        container_name = self._container_name(session_id, "app")
        try:
            container = await loop.run_in_executor(
                None,
                lambda: self.client.containers.get(container_name),
            )
            if container.status != "running":
                raise RuntimeError(f"Container {container_name} is not running (status={container.status})")
        except docker.errors.NotFound:
            # Container doesn't exist — clean up saved entry, can't recover
            self._saved.pop(saved.get("saved_id", ""), None)
            _save_json(_SAVED_SESSIONS_PATH, self._saved)
            raise RuntimeError(f"Container {container_name} not found — saved session cleaned up")
        except Exception as e:
            raise RuntimeError(f"Failed to verify container {container_name}: {e}")

        spec = _load_json(self._spec_path(saved["scenario"], saved["state"]))

        info = {
            "session_id": session_id,
            "scenario": saved["scenario"],
            "state": saved["state"],
            "project_name": f"sc_{session_id}",
            "created_at": time.time(),
            "created_dt": datetime.now(),
            "running": True,
            "k6_process": None,
            "last_heartbeat": time.time(),
            "ws_connections": 0,
            "ws_ever_connected": True,
            "actual_vus": 0,
            "display_vus": saved.get("display_vus", 0),
            "running_components": list(saved.get("running_components", [])),
            "addable_components": spec["components"].get("addable", []),
            "required_to_advance": spec["components"].get("required_to_advance", []),
        }
        self._sessions[session_id] = info
        self.start_log_stream(session_id)

        # Restore traffic if it was running
        prev_vus = saved.get("display_vus", 0)
        if prev_vus > 0:
            await self.start_traffic(session_id, prev_vus)

        logger.info("Recovered session %s (scenario=%s state=%s)", session_id[:8], saved["scenario"], saved["state"])

    def rename_saved_session(self, saved_id: str, new_label: str) -> dict:
        """Rename a saved session's label."""
        entry = self._saved.get(saved_id)
        if not entry:
            raise ValueError(f"Saved session {saved_id} not found")
        entry["label"] = new_label
        _save_json(_SAVED_SESSIONS_PATH, self._saved)
        return entry

    def delete_saved_session(self, saved_id: str) -> dict:
        """Delete a saved session entry. Does not touch running containers."""
        entry = self._saved.pop(saved_id, None)
        if not entry:
            raise ValueError(f"Saved session {saved_id} not found")
        _save_json(_SAVED_SESSIONS_PATH, self._saved)
        logger.info("Deleted saved session %s", saved_id)
        return entry

    async def resume_session(self, saved_id: str) -> dict:
        """Resumes a saved session. Re-boots containers if the original session was cleaned up."""
        entry = self._saved.get(saved_id)
        if not entry:
            raise ValueError(f"Saved session {saved_id} not found")

        session_id = entry["session_id"]
        info = self._sessions.get(session_id)

        if not info:
            # Original session was cleaned up — re-create it
            info = {
                "session_id": session_id,
                "scenario": entry["scenario"],
                "state": entry["state"],
                "project_name": f"sc_{session_id}",
                "created_at": time.time(),
                "created_dt": datetime.now(),
                "running": False,
                "k6_process": None,
                "last_heartbeat": time.time(),
                "ws_connections": 0,
                "ws_ever_connected": False,
                "actual_vus": 0,
                "display_vus": 0,
                "running_components": [],
                "addable_components": [],
                "required_to_advance": [],
            }
            self._sessions[session_id] = info

            # Re-boot the session from its saved state
            spec_path = self._spec_path(entry["scenario"], entry["state"])
            spec = _load_json(spec_path)
            loop = asyncio.get_event_loop()

            # Recreate network
            network_name = self._network_name(session_id)
            try:
                await loop.run_in_executor(
                    None,
                    lambda: self.client.networks.create(network_name, driver="bridge"),
                )
            except docker.errors.APIError as e:
                if "already exists" not in str(e):
                    raise RuntimeError(f"Failed to create network {network_name}: {e}")

            # Boot components from saved list (this reuses persistent volumes)
            for component in entry["running_components"]:
                try:
                    await self._boot_component(session_id, component, spec)
                except Exception as e:
                    await self.destroy_session(session_id)
                    raise RuntimeError(f"Failed to boot component '{component}': {e}") from e
                info["running_components"].append(component)
            info["addable_components"] = spec["components"].get("addable", [])
            info["required_to_advance"] = spec["components"].get("required_to_advance", [])

            await asyncio.sleep(3)
            info["running"] = True
            self.start_log_stream(session_id)

            # Restore traffic
            prev_vus = entry.get("display_vus", 0)
            if prev_vus > 0:
                await self.start_traffic(session_id, prev_vus)
        else:
            # Session is still live — just make sure it's not expired
            info["last_heartbeat"] = time.time()

        # Update saved_at so TTL resets
        entry["saved_at"] = int(time.time())
        _save_json(_SAVED_SESSIONS_PATH, self._saved)

        return self.get_session_info(session_id) or {}

    # ── Log Streaming (background poll → asyncio.Queue → SSE push) ────────────

    def start_log_stream(self, session_id: str):
        """Start a background task that polls app container logs and pushes to a queue.

        Maintains a replay buffer (deque, 200 entries) and a live push queue.
        Stale entries are dropped from the buffer; the queue is unbounded.
        """
        if session_id in self._log_tasks:
            return  # already running
        self._log_buffers[session_id] = deque(maxlen=200)
        self._log_queues[session_id] = asyncio.Queue()
        task = asyncio.create_task(self._poll_app_logs(session_id))
        self._log_tasks[session_id] = task
        logger.debug("Log stream started for %s", session_id[:8])

    def stop_log_stream(self, session_id: str):
        """Cancel the background log poll task and clean up queues."""
        task = self._log_tasks.pop(session_id, None)
        if task:
            task.cancel()
            logger.debug("Log stream cancelled for %s", session_id[:8])
        self._log_queues.pop(session_id, None)
        self._log_buffers.pop(session_id, None)

    def get_log_queue(self, session_id: str) -> Optional[asyncio.Queue]:
        return self._log_queues.get(session_id)

    def get_recent_logs(self, session_id: str) -> list:
        """Return the replay buffer for a session (entries sorted oldest first)."""
        buf = self._log_buffers.get(session_id)
        if buf is None:
            return []
        return list(buf)

    async def _poll_app_logs(self, session_id: str):
        """Background coroutine: poll the app container's /logs endpoint.

        Runs at 500ms intervals. Pushes structured entries (ts, level, t)
        to both the replay buffer and the live push queue. Exits when
        the session no longer exists.
        """
        since = 0.0
        poll_interval = 0.5  # 500ms
        while True:
            info = self._sessions.get(session_id)
            if not info:
                logger.debug("Log poll exiting: session %s gone", session_id[:8])
                break

            port = await self.get_container_port(session_id, "app", 8080)
            if port:
                try:
                    async with httpx.AsyncClient(timeout=3.0) as client:
                        resp = await client.get(
                            f"http://localhost:{port}/logs",
                            params={"since": since, "limit": 200},
                        )
                        data = resp.json()
                        logs = data.get("logs", [])
                        if logs:
                            since = logs[-1]["ts"]
                            buf = self._log_buffers.get(session_id)
                            queue = self._log_queues.get(session_id)
                            for entry in logs:
                                if buf is not None:
                                    buf.append(entry)
                                if queue is not None:
                                    await queue.put(entry)
                except (httpx.ConnectError, httpx.TimeoutException):
                    pass  # container not ready yet — will retry
                except Exception as exc:
                    logger.debug("Log poll error for %s: %s", session_id[:8], exc)
            await asyncio.sleep(poll_interval)

    # ── Component Booting ──────────────────────────────────────────────────────

    async def _boot_component(
        self,
        session_id: str,
        component: str,
        spec: dict,
        extra_env: Optional[dict] = None,
    ):
        """Start one container from machine_config (falling back to component_registry)."""
        loop = asyncio.get_event_loop()
        machine_cfg = spec.get("machine_config", {}).get(component, {})
        reg_cfg = self._registry.get(component, {})

        # Resolve image
        image = machine_cfg.get("image") or reg_cfg.get("image")
        if image is None:
            # app container uses a pre-built or volume-mounted image
            image = "python:3.11-slim"

        # Resource limits
        memory_mb = machine_cfg.get("memory_mb") or reg_cfg.get("memory_mb")
        nano_cpus = machine_cfg.get("nano_cpus") or reg_cfg.get("nano_cpus")
        mem_limit = f"{memory_mb}m" if memory_mb else None

        # Environment
        raw_env = {**reg_cfg.get("environment", {}), **machine_cfg.get("environment", {})}
        if extra_env:
            raw_env.update(extra_env)
        env = self._interpolate_env(raw_env, session_id)

        # Command
        cmd = machine_cfg.get("command") or reg_cfg.get("command")

        # Volumes and extra host_config params
        volumes = {}
        host_config_extra = {}

        if component == "postgres":
            # PostgreSQL needs max_connections set via command-line args
            pg_cfg = machine_cfg.get("postgres_config", {})
            pg_args = ["postgres"]
            for k, v in pg_cfg.items():
                pg_args += ["-c", f"{k}={v}"]
            cmd = pg_args

            # Persistent volume — survives state transitions within a session
            pg_data_vol = f"sc_{session_id}_postgres_data"
            volumes[pg_data_vol] = {"bind": "/var/lib/postgresql/data", "mode": "rw"}
            # Mount init.sql (only runs if data dir is empty — i.e., first boot)
            shared_init = _INFRA_ROOT / "shared" / "postgres" / "init.sql"
            if shared_init.exists():
                volumes[str(shared_init)] = {
                    "bind": "/docker-entrypoint-initdb.d/init.sql",
                    "mode": "ro",
                }

        elif component == "redis":
            # Persistent volume — survives state transitions within a session
            redis_data_vol = f"sc_{session_id}_redis_data"
            volumes[redis_data_vol] = {"bind": "/data", "mode": "rw"}
            # Mount redis.conf if config_src specified
            config_src = machine_cfg.get("config_src") or reg_cfg.get("config_src")
            if config_src:
                conf_path = _INFRA_ROOT.parent / config_src
                if conf_path.exists():
                    volumes[str(conf_path)] = {
                        "bind": "/usr/local/etc/redis/redis.conf",
                        "mode": "ro",
                    }
                    cmd = ["redis-server", "/usr/local/etc/redis/redis.conf"]
            if not cmd:
                cmd_str = machine_cfg.get("command") or reg_cfg.get("command", "redis-server --maxmemory 100mb --maxmemory-policy allkeys-lru")
                cmd = cmd_str.split() if isinstance(cmd_str, str) else cmd_str

        elif component == "app":
            # App container: mount source code from shared app dir
            scenario = self._sessions.get(session_id, {}).get("scenario", "url_shortener")
            app_src = _SCENARIOS_ROOT / scenario / "app"
            if app_src.exists():
                volumes[str(app_src)] = {"bind": "/app", "mode": "rw"}
            # Resolve image: registry pull (production) or local build (dev)
            dockerfile = app_src / "Dockerfile"
            registry = os.getenv("IMAGE_REGISTRY", "")
            image_tag = f"systemcraft/{scenario}_app:latest"
            if registry:
                image = f"{registry}/{image_tag}"
                cmd = None  # use Dockerfile CMD
            elif dockerfile.exists():
                logger.info("Building app image for %s from Dockerfile", scenario)
                self._build_app_image(app_src, dockerfile, image_tag, loop)
                image = image_tag
                cmd = None  # use Dockerfile CMD
            else:
                cmd = [
                    "sh", "-c",
                    "pip install fastapi uvicorn psycopg2-binary redis -q && "
                    "uvicorn main:app --host 0.0.0.0 --port 8080"
                ]

        container_name = self._container_name(session_id, component)
        network_name = self._network_name(session_id)

        # Remove existing container with same name (idempotent)
        try:
            existing = await loop.run_in_executor(
                None,
                lambda: self.client.containers.get(container_name),
            )
            await loop.run_in_executor(None, lambda: existing.remove(force=True))
            logger.debug("Removed existing container: %s", container_name)
        except docker.errors.NotFound:
            pass

        # Build run kwargs
        run_kwargs = {
            "image": image,
            "name": container_name,
            "network": network_name,
            "environment": env,
            "detach": True,
            "hostname": component,  # allows sc_{sid}_app to reach 'postgres' hostname
        }
        if cmd:
            run_kwargs["command"] = cmd
        if mem_limit:
            run_kwargs["mem_limit"] = mem_limit
        if nano_cpus:
            run_kwargs["nano_cpus"] = nano_cpus
        if volumes:
            run_kwargs["volumes"] = volumes

        # Ports: expose but don't bind to host (containers talk on Docker network)
        # For app we expose 8080, for postgres 5432, etc. so host tools can reach them
        port_map = {
            "app": {"8080/tcp": None},
            "postgres": {"5432/tcp": None},
            "redis": {"6379/tcp": None},
        }
        if component in port_map:
            run_kwargs["ports"] = port_map[component]

        logger.info("Booting container: %s (image=%s)", container_name, image)
        container = await loop.run_in_executor(
            None,
            lambda: self.client.containers.run(**run_kwargs),
        )

        # Wait for health check if defined
        await self._wait_for_healthy(session_id, component, spec)

        return container

    async def _wait_for_healthy(
        self,
        session_id: str,
        component: str,
        spec: dict,
    ) -> None:
        """Poll a container's health check until it passes or timeout expires."""
        machine_cfg = spec.get("machine_config", {}).get(component, {})
        reg_cfg = self._registry.get(component, {})

        health_cmd = machine_cfg.get("health_check") or reg_cfg.get("health_check")
        if not health_cmd:
            return  # no health check defined, skip

        timeout = machine_cfg.get("health_check_timeout") or reg_cfg.get("health_check_timeout", 30)
        interval = machine_cfg.get("health_check_interval") or reg_cfg.get("health_check_interval", 1.5)

        container_name = self._container_name(session_id, component)
        loop = asyncio.get_event_loop()
        deadline = time.time() + timeout

        # Split health check into list for exec_run
        if isinstance(health_cmd, str):
            cmd_parts = health_cmd.split()
        else:
            cmd_parts = list(health_cmd)

        logger.info("Waiting for %s health check (timeout=%ds): %s", component, timeout, health_cmd)

        while time.time() < deadline:
            try:
                container = await loop.run_in_executor(
                    None,
                    lambda: self.client.containers.get(container_name),
                )
                if container.status != "running":
                    await asyncio.sleep(interval)
                    continue

                exit_code, output = await loop.run_in_executor(
                    None,
                    lambda: container.exec_run(cmd_parts),
                )
                if exit_code == 0:
                    elapsed = timeout - (deadline - time.time())
                    logger.info("%s healthy after %.1fs", component, elapsed)
                    return
            except docker.errors.NotFound:
                pass
            except Exception as e:
                logger.debug("Health check poll error for %s: %s", component, e)

            await asyncio.sleep(interval)

        raise RuntimeError(f"{component} health check timed out after {timeout}s: {health_cmd}")

    def _build_app_image(self, app_src: Path, dockerfile: Path, tag: str, loop) -> None:
        """Build the app Docker image once. Cached — subsequent calls are no-ops."""
        if hasattr(self, "_built_app_images") and tag in self._built_app_images:
            return
        if not hasattr(self, "_built_app_images"):
            self._built_app_images = set()
        try:
            built_img, _ = self.client.images.build(
                path=str(app_src),
                dockerfile=str(dockerfile.name),
                tag=tag,
                rm=True,
            )
            self._built_app_images.add(tag)
            logger.info("Built app image %s (id=%s)", tag, built_img.id[:12])
        except Exception as e:
            logger.warning("Failed to build app image %s: %s — falling back to python:3.11-slim", tag, e)

    async def _restart_app_with_env(
        self,
        session_id: str,
        spec: dict,
        env_additions: Optional[dict] = None,
        env_removals: Optional[list] = None,
    ):
        """Stop the app container and restart it with updated environment variables."""
        loop = asyncio.get_event_loop()
        container_name = self._container_name(session_id, "app")

        # Get current env from the running container
        try:
            old_container = await loop.run_in_executor(
                None,
                lambda: self.client.containers.get(container_name),
            )
            current_env_list = old_container.attrs.get("Config", {}).get("Env", [])
            # Parse list of "KEY=VALUE" strings into dict
            current_env = {}
            for entry in current_env_list:
                if "=" in entry:
                    k, _, v = entry.partition("=")
                    current_env[k] = v

            await loop.run_in_executor(None, lambda: old_container.stop(timeout=5))
            await loop.run_in_executor(None, lambda: old_container.remove())
        except docker.errors.NotFound:
            current_env = {}

        # Apply additions and removals
        if env_additions:
            current_env.update(env_additions)
        if env_removals:
            for key in env_removals:
                current_env.pop(key, None)

        # Merge with base env from spec's machine_config for app
        # (spec env takes lower priority than what was already running)
        base_env = self._interpolate_env(
            spec.get("machine_config", {}).get("app", {}).get("environment", {}),
            session_id,
        )
        merged_env = {**base_env, **current_env}

        logger.info(
            "App restart: %d env vars, additions=%s, removals=%s",
            len(merged_env), list(env_additions or {}), env_removals or [],
        )

        # Re-boot app with merged env
        machine_cfg = spec.get("machine_config", {}).get("app", {})
        temp_spec = {
            **spec,
            "machine_config": {
                **spec.get("machine_config", {}),
                "app": {**machine_cfg, "environment": merged_env},
            },
        }
        await self._boot_component(session_id, "app", temp_spec)

    # ── Accessors ─────────────────────────────────────────────────────────────

    def exec_in_component(self, session_id: str, component: str):
        """Return the container object so terminal_manager can exec into it."""
        container_name = self._container_name(session_id, component)
        return self.client.containers.get(container_name)

    def get_session_info(self, session_id: str) -> Optional[dict]:
        info = self._sessions.get(session_id)
        if not info:
            return None
        result = {}
        for k, v in info.items():
            if k in ("k6_process", "k6_reader_task", "created_dt", "ws_connections", "ws_ever_connected"):
                continue
            if k == "k6_output":
                result[k] = list(v) if v else []
                continue
            result[k] = v
        return result

    def touch_heartbeat(self, session_id: str) -> None:
        info = self._sessions.get(session_id)
        if info:
            info["last_heartbeat"] = time.time()

    def register_ws(self, session_id: str) -> None:
        info = self._sessions.get(session_id)
        if info:
            info["ws_connections"] = info.get("ws_connections", 0) + 1
            info["ws_ever_connected"] = True
            info["last_heartbeat"] = time.time()

    def unregister_ws(self, session_id: str) -> None:
        info = self._sessions.get(session_id)
        if info:
            info["ws_connections"] = max(0, info.get("ws_connections", 1) - 1)

    # ── Traffic (k6) ──────────────────────────────────────────────────────────

    async def start_traffic(self, session_id: str, virtual_users: int) -> dict:
        info = self._sessions.get(session_id)
        if not info:
            return {"ok": False, "error": "session not found"}

        # Cancel any existing k6 reader task
        if info.get("k6_reader_task"):
            info["k6_reader_task"].cancel()
            info["k6_reader_task"] = None

        old_proc = info.get("k6_process")
        if old_proc and old_proc.returncode is None:
            try:
                old_proc.terminate()
                await old_proc.wait()
            except Exception:
                pass
        info["k6_process"] = None

        if virtual_users == 0:
            info["actual_vus"] = 0
            info["display_vus"] = 0
            info["k6_running"] = False
            return {"ok": True, "actual_vus": 0, "display_vus": 0, "estimated_rps": 0}

        actual_vus = min(max(1, virtual_users // VU_SCALE_FACTOR), MAX_ACTUAL_VUS)
        display_vus = virtual_users
        estimated_rps = actual_vus * RPS_PER_VU

        state = info["state"]
        scenario = info["scenario"]
        script = _SCENARIOS_ROOT / scenario / state / "k6_script.js"
        if not script.exists():
            return {"ok": False, "error": f"k6 script not found: {script}"}

        app_port = await self.get_container_port(session_id, "app", 8080)
        env = os.environ.copy()
        env["K6_RPS"] = str(actual_vus * RPS_PER_VU)
        if app_port:
            env["TARGET_URL"] = f"http://localhost:{app_port}"

        # k6 outputs real-time stats to stderr — capture it via a pipe
        # and write to a log file (tail -f /tmp/sc_{session}_k6.log)
        k6_log_path = f"/tmp/sc_{session_id[:8]}_k6.log"
        try:
            proc = await asyncio.create_subprocess_exec(
                "k6", "run", str(script),
                env=env,
                stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.PIPE,
            )
            info["k6_process"] = proc
            info["k6_running"] = True
            info["actual_vus"] = actual_vus
            info["display_vus"] = display_vus
            info["k6_output"] = deque(maxlen=20)
            info["k6_log_path"] = k6_log_path
        except FileNotFoundError:
            return {"ok": False, "error": "k6 not installed"}

        # Start background task to read k6 stderr lines, write to file, and buffer for UI
        async def _read_k6_output():
            try:
                k6_log_path = info.get("k6_log_path", "/tmp/k6_output.log")
                with open(k6_log_path, "w") as k6_log:
                    while True:
                        line = await proc.stderr.readline()
                        if not line:
                            break
                        decoded = line.decode("utf-8", errors="replace").rstrip()
                        if decoded:
                            k6_log.write(decoded + "\n")
                            k6_log.flush()
                            buf = info.get("k6_output")
                            if buf is not None:
                                buf.append(decoded)
            except Exception:
                pass
            finally:
                info["k6_running"] = False

        info["k6_reader_task"] = asyncio.create_task(_read_k6_output())

        return {
            "ok": True,
            "actual_vus": actual_vus,
            "display_vus": display_vus,
            "estimated_rps": estimated_rps,
            "k6_log_path": info.get("k6_log_path", ""),
        }

    async def get_container_port(
        self, session_id: str, component: str, internal_port: int
    ) -> Optional[int]:
        """Return the host-mapped port for a container's internal port."""
        loop = asyncio.get_event_loop()
        container_name = self._container_name(session_id, component)
        try:
            container = await loop.run_in_executor(
                None,
                lambda: self.client.containers.get(container_name),
            )
            ports = container.ports
            key = f"{internal_port}/tcp"
            bindings = ports.get(key)
            if bindings and len(bindings) > 0:
                return int(bindings[0]["HostPort"])
            return None
        except (docker.errors.NotFound, Exception):
            return None

    # ── Cleanup Loop ──────────────────────────────────────────────────────────

    async def start_cleanup_loop(self):
        asyncio.create_task(self._cleanup_loop())

    async def _cleanup_loop(self):
        while True:
            await asyncio.sleep(CLEANUP_INTERVAL)
            now = datetime.now()
            now_ts = time.time()

            saved_ids = {s["session_id"] for s in self._saved.values()}

            expired_ttl = [
                sid
                for sid, info in list(self._sessions.items())
                if sid not in saved_ids
                and now - info.get("created_dt", now) > SESSION_TTL
            ]
            stale_heartbeat = [
                sid
                for sid, info in list(self._sessions.items())
                if sid not in saved_ids
                and sid not in expired_ttl
                and info.get("ws_ever_connected", False)
                and info.get("ws_connections", 0) == 0
                and now_ts - info.get("last_heartbeat", now_ts) > HEARTBEAT_TIMEOUT
            ]

            for sid in expired_ttl:
                logger.info("TTL expiry: destroying %s", sid)
                await self.destroy_session(sid)

            for sid in stale_heartbeat:
                logger.info(
                    "Heartbeat stale (no WS, %ds): destroying %s",
                    int(now_ts - self._sessions.get(sid, {}).get("last_heartbeat", 0)),
                    sid,
                )
                await self.destroy_session(sid)
