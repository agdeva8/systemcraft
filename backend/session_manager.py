"""
session_manager.py — session lifecycle orchestrator.

Reads failure_spec.json + component_registry.json. Validates addable,
builds ComponentSpec objects, polls get_health() for boot ordering.
Delegates ALL platform operations to a SessionBackend implementation.

Picks the backend from SESSION_BACKEND env var (docker | fly).
No platform-specific code in this file — no docker, no flyctl, no subprocess
for orchestration.
"""

import asyncio
import base64
import json
import logging
import os
import re
import time
import uuid
from collections import deque
from datetime import datetime, timedelta
from pathlib import Path
from typing import Optional

from session_backend import (
    ComponentBootError,
    ComponentNotFoundError,
    ComponentSpec,
    HealthCheck,
    NetworkError,
    QuotaExceededError,
    SessionBackend,
    SessionBackendError,
)
import log_adapter
import persistence

logger = logging.getLogger(__name__)

SESSION_TTL = timedelta(minutes=int(os.getenv("SESSION_TTL_MINUTES", "20")))
HEARTBEAT_TIMEOUT = int(os.getenv("HEARTBEAT_TIMEOUT_SECONDS", "30"))
CLEANUP_INTERVAL = int(os.getenv("CLEANUP_INTERVAL_SECONDS", "15"))
# After this many seconds of WS disconnect, suspend the session's machines
# (keeps state, stops compute billing on Fly). Default 180s = 3 min.
SUSPEND_IDLE_SECONDS = int(os.getenv("SUSPEND_IDLE_SECONDS", "180"))
# After this many seconds of WS disconnect, give up and destroy the session.
# Default 600s = 10 min — gives the user a window to refresh the tab.
DESTROY_AFTER_DISCONNECT_SECONDS = int(
    os.getenv("DESTROY_AFTER_DISCONNECT_SECONDS", "600")
)
# Upper bound for a single resume_session call to the backend. Prevents
# heartbeat WS handlers from hanging forever on a stalled Fly Machines API.
RESUME_TIMEOUT_SECONDS = int(os.getenv("RESUME_TIMEOUT_SECONDS", "30"))

VU_SCALE_FACTOR = 10
MAX_ACTUAL_VUS = 200
RPS_PER_VU = 15

_INFRA_ROOT = Path(__file__).parent.parent / "infra"
_SCENARIOS_ROOT = _INFRA_ROOT / "scenarios"
_REGISTRY_PATH = _INFRA_ROOT / "component_registry.json"

FLY_IMAGE_BASE = os.getenv("FLY_IMAGE_BASE", "")


def _load_json(path: Path) -> dict:
    with open(path) as f:
        return json.load(f)


def _save_json(path: Path, data):
    with open(path, "w") as f:
        json.dump(data, f, indent=2, default=str)


def _load_backend() -> SessionBackend:
    """Instantiate the SessionBackend based on SESSION_BACKEND env var."""
    backend_name = os.getenv("SESSION_BACKEND", "docker")
    if backend_name == "fly":
        from backends.fly_backend import FlyBackend
        return FlyBackend()
    else:
        from backends.docker_backend import DockerBackend
        return DockerBackend()


class SessionManager:
    MAX_SAVED_PER_USER = 100
    SAVED_TTL_SECONDS = 7 * 24 * 3600

    def __init__(self):
        self._backend: Optional[SessionBackend] = None
        try:
            self._backend = _load_backend()
            logger.info("SessionManager backend: %s", type(self._backend).__name__)
        except Exception as e:
            logger.error("Failed to load backend: %s", e)

        self._sessions: dict[str, dict] = {}
        self._k6_processes: dict[str, object] = {}
        self._registry: dict = {}
        self._saved: dict[str, dict] = {}
        self._log_buffers: dict[str, deque] = {}
        self._log_queues: dict[str, asyncio.Queue] = {}
        self._log_tasks: dict[str, asyncio.Task] = {}
        self._boot_queues: dict[str, list[asyncio.Queue]] = {}
        self._boot_histories: dict[str, deque] = {}
        self._boot_tasks: dict[str, asyncio.Task] = {}
        self._backend_ids: dict[str, str] = {}
        self._load_registries()

    def _load_registries(self):
        if _REGISTRY_PATH.exists():
            self._registry = _load_json(_REGISTRY_PATH)
            logger.info("Loaded component registry: %s", list(self._registry.keys()))
        else:
            logger.warning("component_registry.json not found at %s", _REGISTRY_PATH)

    def _bid(self, session_id: str) -> str:
        """Resolve the actual backend session identifier.

        During state transitions a new backend container is booted under a
        temporary id.  Once verified healthy the mapping moves so all future
        backend calls target the new container without changing the public
        session_id.
        """
        return self._backend_ids.get(session_id, session_id)

    async def _run_in_container(self, session_id: str, cmd: list[str], overall_timeout: float = 15.0) -> str:
        handle = await self._backend.exec_in_component(self._bid(session_id), 'session', cmd, tty=False)
        deadline = asyncio.get_event_loop().time() + overall_timeout
        chunks = []
        try:
            while True:
                remaining = deadline - asyncio.get_event_loop().time()
                if remaining <= 0:
                    break
                try:
                    chunk = await asyncio.wait_for(handle.recv(), timeout=remaining)
                    if not chunk:
                        break
                    chunks.append(chunk)
                except asyncio.TimeoutError:
                    break
        finally:
            try:
                await handle.close()
            except Exception:
                pass
        return b''.join(chunks).decode(errors='replace')

    @property
    def backend(self) -> Optional[SessionBackend]:
        return self._backend

    def resolve_backend_sid(self, session_id: str) -> str:
        """Resolve the backend session id for callers that talk to the backend directly.

        Callers in main.py and metrics_collector that invoke backend.exec_in_component()
        or backend.get_container_port() with a raw session_id must route through this
        so transitioned sessions (where _backend_ids maps session_id -> temp_sid) hit
        the correct container.
        """
        return self._bid(session_id)

    # ------------------------------------------------------------------
    # Spec loading helpers
    # ------------------------------------------------------------------

    def _spec_path(self, scenario: str, state: str) -> Path:
        return _SCENARIOS_ROOT / scenario / state / "failure_spec.json"

    def _uses_fly_network(self) -> bool:
        """Fly 6PN hostnames only apply when the active backend is Fly."""
        return type(self._backend).__name__ == "FlyBackend"

    # Short aliases used in failure_spec env templates → component names
    _HOSTNAME_ALIASES = {"pg": "postgres", "es": "elasticsearch"}

    def _interpolate(self, value: str, session_id: str) -> str:
        value = value.replace("{session_id}", session_id)
        value = value.replace("{session_id8}", session_id[:8])

        def _hostname(match: "re.Match[str]") -> str:
            component = self._HOSTNAME_ALIASES.get(match.group(1), match.group(1))
            if self._uses_fly_network():
                prefix = os.getenv("SESSION_APP_PREFIX", "sc")
                app_name = f"{prefix}-{session_id[:8]}"
                return f"{app_name}-{component}.{app_name}.internal"
            # Docker bridge network DNS: container alias = component name
            return component

        return re.sub(r"\{(\w+)_hostname\}", _hostname, value)

    def _interpolate_env(self, env: dict, session_id: str) -> dict:
        return {k: self._interpolate(str(v), session_id) for k, v in env.items()}

    def _build_component_spec(
        self,
        session_id: str,
        component: str,
        spec: dict,
        extra_env: Optional[dict] = None,
    ) -> ComponentSpec:
        """Build a ComponentSpec from failure_spec.json + component_registry.json.

        Per-component images supported via machine_config[component][image] >
        registry[component][image] > spec[image]. Per-component env vars are
        merged at the session level by the backend.
        """
        machine_cfg = spec.get("machine_config", {}).get(component, {})
        reg_cfg = self._registry.get(component, {})

        # Per-component image: machine_cfg > reg_cfg > spec-level fallback
        image = machine_cfg.get("image") or reg_cfg.get("image") or spec.get("image", "python:3.11-slim")
        if self._uses_fly_network() and FLY_IMAGE_BASE and image.startswith("sc/"):
            # sc/url-shortener:latest → registry.fly.io/sc-images:url-shortener-latest
            image_name = image[3:].replace(":", "-")
            image = FLY_IMAGE_BASE + ":" + image_name

        # Resource limits (only the first component's limits are used by backend)
        memory_mb = machine_cfg.get("memory_mb") or reg_cfg.get("memory_mb", 256)
        cpus = (machine_cfg.get("nano_cpus") or reg_cfg.get("nano_cpus", 250_000_000)) / 1e9

        # Environment (merged by backend across all components)
        raw_env = {**reg_cfg.get("environment", {}), **machine_cfg.get("environment", {})}
        if extra_env:
            raw_env.update(extra_env)
        if component == "app" and not self._uses_fly_network():
            # App entrypoints default to `--host ::` (IPv6-only under asyncio,
            # required for Fly 6PN/k6). Docker's host-port proxy and bridge
            # neighbours dial IPv4, so bind 0.0.0.0 there instead.
            raw_env.setdefault("APP_BIND_HOST", "0.0.0.0")
        env = self._interpolate_env(raw_env, session_id)

        # No cmd — supervisord manages process lifecycle via init.sh config

        # Only expose app port 8080 to host; postgres/redis use localhost internally
        ports = {"8080/tcp": None} if component == "app" else {}

        # Health check
        health_cmd = machine_cfg.get("health_check") or reg_cfg.get("health_check")
        health_check = None
        if health_cmd:
            if isinstance(health_cmd, str):
                test = ["CMD-SHELL", health_cmd]
            elif isinstance(health_cmd, list):
                test = health_cmd
            else:
                test = ["CMD-SHELL", str(health_cmd)]
            hc_budget = machine_cfg.get("health_check_timeout") or reg_cfg.get("health_check_timeout", 30)
            hc_interval = machine_cfg.get("health_check_interval") or reg_cfg.get("health_check_interval", 2.0)
            health_check = HealthCheck(
                test=test,
                interval_seconds=float(hc_interval),
                retries=max(1, int(float(hc_budget) / float(hc_interval))),
            )

        # No volume mounts — data directories are inside the container,
        # app source is baked into the Docker image

        return ComponentSpec(
            name=component,
            image=image,
            cmd=None,
            env=env,
            memory_mb=memory_mb,
            cpus=cpus,
            ports=ports,
            health_check=health_check,
            hostname=component,
            volumes={},
        )

    def _build_state_image(self, scenario: str, state: str, spec: dict) -> str:
        """Build the state Docker image if not already present.

        The base image (sc/url-shortener-base) is built first if missing,
        then the per-state Dockerfile is built on top.

        Skipped when Fly backend is active — images are pre-pushed to registry.
        """
        if self._uses_fly_network():
            return spec.get("image", f"sc/{scenario}-{state}:latest")

        import subprocess

        # Determine image tags
        base_tag = f"sc/{scenario}-base:latest"
        state_tag = spec.get("image", f"sc/{scenario}-{state}:latest")

        # Paths
        images_dir = _INFRA_ROOT / "images" / scenario
        base_dockerfile = images_dir / "Dockerfile.base"
        state_dockerfile = images_dir / state / "Dockerfile"

        if not base_dockerfile.exists():
            logger.warning("Base Dockerfile not found: %s — using image from spec", base_dockerfile)
            return state_tag

        if not state_dockerfile.exists():
            logger.warning("State Dockerfile not found: %s — using image from spec", state_dockerfile)
            return state_tag

        # Build base image if missing
        try:
            result = subprocess.run(
                ["docker", "images", "-q", base_tag],
                check=True, capture_output=True, text=True,
            )
            base_missing = not result.stdout.strip()
        except subprocess.CalledProcessError:
            base_missing = True

        if base_missing:
            logger.info("Building base image: %s", base_tag)
            try:
                subprocess.run(
                    ["docker", "build", "-t", base_tag, "-f", str(base_dockerfile), str(_INFRA_ROOT.parent)],
                    check=True, capture_output=True, text=True, timeout=120,
                )
                logger.info("Built base image: %s", base_tag)
            except subprocess.CalledProcessError as e:
                raise RuntimeError(
                    f"Failed to build base image {base_tag}:\n{e.stderr[:2000]}"
                ) from e
            except subprocess.TimeoutExpired as e:
                raise RuntimeError(f"Base image build timed out: {base_tag}") from e

        # Build state image if missing
        try:
            result = subprocess.run(
                ["docker", "images", "-q", state_tag],
                check=True, capture_output=True, text=True,
            )
            state_missing = not result.stdout.strip()
        except subprocess.CalledProcessError:
            state_missing = True

        if state_missing:
            logger.info("Building state image: %s", state_tag)
            try:
                subprocess.run(
                    ["docker", "build", "-t", state_tag, "-f", str(state_dockerfile), str(_INFRA_ROOT.parent)],
                    check=True, capture_output=True, text=True, timeout=120,
                )
                logger.info("Built state image: %s", state_tag)
            except subprocess.CalledProcessError as e:
                raise RuntimeError(
                    f"Failed to build state image {state_tag}:\n{e.stderr[:2000]}"
                ) from e

        return state_tag

    # ------------------------------------------------------------------
    # Boot progress streaming
    # ------------------------------------------------------------------

    def _emit_boot(self, session_id: str, step: str, message: str) -> None:
        event = {
            "type": "boot",
            "step": step,
            "message": message,
            "ts": int(time.time() * 1000),
        }
        info = self._sessions.get(session_id)
        if info is not None:
            info["boot_step"] = step
            info["boot_message"] = message
        hist = self._boot_histories.get(session_id)
        if hist is not None:
            hist.append(event)
        for queue in self._boot_queues.get(session_id, []):
            try:
                queue.put_nowait(event)
            except asyncio.QueueFull:
                pass

    def _start_boot_stream(self, session_id: str) -> None:
        self._boot_histories[session_id] = deque(maxlen=50)
        self._boot_queues[session_id] = []

    def _finish_boot_stream(self, session_id: str, error: Optional[str] = None) -> None:
        event = {
            "type": "boot",
            "step": "error" if error else "ready",
            "message": error or "Session ready",
            "ts": int(time.time() * 1000),
            "done": True,
            "error": error,
        }
        info = self._sessions.get(session_id)
        if info is not None:
            info["boot_status"] = "error" if error else "ready"
            info["boot_step"] = event["step"]
            info["boot_message"] = event["message"]
        hist = self._boot_histories.get(session_id)
        if hist is not None:
            hist.append(event)
        for queue in self._boot_queues.get(session_id, []):
            try:
                queue.put_nowait(event)
            except asyncio.QueueFull:
                pass

    def get_boot_history(self, session_id: str) -> list:
        hist = self._boot_histories.get(session_id)
        return list(hist) if hist else []

    def subscribe_boot_queue(self, session_id: str) -> Optional[asyncio.Queue]:
        queues = self._boot_queues.get(session_id)
        if queues is None:
            return None
        q: asyncio.Queue = asyncio.Queue(maxsize=100)
        queues.append(q)
        return q

    def unsubscribe_boot_queue(self, session_id: str, queue: asyncio.Queue) -> None:
        queues = self._boot_queues.get(session_id)
        if queues is not None:
            try:
                queues.remove(queue)
            except ValueError:
                pass

    def get_boot_queue(self, session_id: str) -> Optional[asyncio.Queue]:
        queues = self._boot_queues.get(session_id)
        return queues[0] if queues else None

    def _cleanup_boot_stream(self, session_id: str) -> None:
        self._boot_queues.pop(session_id, None)
        self._boot_histories.pop(session_id, None)
        self._boot_tasks.pop(session_id, None)

    async def _boot_session(self, session_id: str, scenario: str, state: str, spec: dict, t0: float) -> None:
        """Build image, create container, mark session ready."""
        components: list[ComponentSpec] = []
        if spec.get("single_container"):
            # Co-located scenario (e.g. stream_proc): kafka/postgres live INSIDE
            # the app/state image (supervisord, localhost env), not as separate
            # machines. Boot ONE machine — the "app" — using the state image.
            # running_components still lists all services for the UI diagram.
            components.append(self._build_component_spec(session_id, "app", spec))
        else:
            for component in spec["components"]["running"]:
                comp_spec = self._build_component_spec(session_id, component, spec)
                components.append(comp_spec)

        try:
            loop = asyncio.get_running_loop()
            if spec.get("single_container"):
                self._emit_boot(session_id, "image", "Building Docker image (if needed)")
                state_image = await loop.run_in_executor(
                    None, self._build_state_image, scenario, state, spec
                )
            else:
                state_image = None

            def on_progress(step: str, message: str) -> None:
                self._emit_boot(session_id, step, message)

            await self._backend.create_session(
                self._bid(session_id), components, on_progress=on_progress, image=state_image
            )

            if session_id in self._sessions:
                info = self._sessions[session_id]
                info["running"] = True
                info["boot_time_ms"] = int((time.time() - t0) * 1000)
                self.start_log_stream(session_id)
                self._finish_boot_stream(session_id)
                logger.info("Session %s boot complete (%dms)", session_id[:8], int((time.time() - t0) * 1000))
            else:
                # Session was destroyed mid-boot — don't touch the dead dict,
                # don't start a log stream, don't emit 'ready', don't log.
                logger.debug("Session %s destroyed mid-boot — skipping boot-complete finalisation", session_id[:8])
        except Exception as e:
            logger.error("Session boot failed for %s: %s", session_id[:8], e)
            self._finish_boot_stream(session_id, str(e))
            self._sessions.pop(session_id, None)
            try:
                await self._backend.destroy_session(self._bid(session_id))
            except Exception:
                pass
            raise

    # ------------------------------------------------------------------
    # Session lifecycle
    # ------------------------------------------------------------------

    async def create_session(
        self,
        scenario: str,
        state: str,
        session_id: str,
    ) -> int:
        """Start booting all components for the given scenario/state. Returns boot_time_ms (0 while booting)."""
        if not self._backend:
            raise RuntimeError("No backend loaded — session creation impossible")

        spec_path = self._spec_path(scenario, state)
        if not spec_path.exists():
            raise FileNotFoundError(f"failure_spec.json not found: {spec_path}")

        spec = _load_json(spec_path)
        t0 = time.time()

        # Track session state immediately so boot SSE can attach
        self._sessions[session_id] = {
            "session_id": session_id,
            "scenario": scenario,
            "state": state,
            "created_at": time.time(),
            "created_dt": datetime.now(),
            "running": False,
            "boot_status": "booting",
            "boot_step": "starting",
            "boot_message": "Starting session",
            "boot_time_ms": 0,
            "k6_process": None,
            "last_heartbeat": time.time(),
            "ws_connections": 0,
            "ws_ever_connected": False,
            "actual_vus": 0,
            "display_vus": 0,
            "running_components": list(spec["components"]["running"]),
            "addable_components": spec["components"].get("addable", []),
            "required_to_advance": spec["components"].get("required_to_advance", []),
        }
        self._start_boot_stream(session_id)
        self._emit_boot(session_id, "starting", "Preparing session environment")

        task = asyncio.create_task(self._boot_session(session_id, scenario, state, spec, t0))
        self._boot_tasks[session_id] = task
        return 0

    async def wait_for_boot(self, session_id: str, timeout: float = 180.0) -> dict:
        """Block until background boot completes. Used by resume/recover paths."""
        info = self._sessions.get(session_id)
        if not info:
            raise ValueError(f"Session {session_id} not found")
        if info.get("boot_status") == "ready":
            return info
        task = self._boot_tasks.get(session_id)
        if task:
            await asyncio.wait_for(task, timeout=timeout)
        info = self._sessions.get(session_id)
        if not info or info.get("boot_status") != "ready":
            raise RuntimeError(info.get("boot_message", "Session boot failed") if info else "Session boot failed")
        return info

    async def ensure_containers(self, session_id: str) -> bool:
        """Ensure the session container is running. Start if stopped, recreate if missing."""
        info = self._sessions.get(session_id)
        if not info or not self._backend:
            return False

        # Try to start if stopped — this is the common case
        try:
            running = await self._backend.ensure_running(self._bid(session_id))
            if running:
                return True
        except Exception as e:
            logger.debug("ensure_running failed for %s: %s", session_id[:8], e)

        # Container doesn't exist — recreate it
        spec = _load_json(self._spec_path(info["scenario"], info["state"]))
        logger.warning("Session container missing for %s — recreating", session_id[:8])
        try:
            await self._boot_session(session_id, info["scenario"], info["state"], spec, time.time())
            return True
        except Exception as e:
            logger.error("Failed to recreate session %s: %s", session_id[:8], e)
            return False

    async def add_component(self, session_id: str, component: str) -> dict:
        """Boot a new service inside the session container via supervisorctl."""
        info = self._sessions.get(session_id)
        if not info:
            raise ValueError(f'Session {session_id} not found')
        if not self._backend:
            raise RuntimeError('No backend loaded')

        spec = _load_json(self._spec_path(info['scenario'], info['state']))
        addable = spec['components'].get('addable', [])

        if component not in addable:
            raise ValueError(
                f'Component "{component}" is not addable in state "{info["state"]}". '
                f'Addable: {addable}'
            )

        reg = self._registry.get(component)
        if not reg:
            raise ValueError(f'Component "{component}" not found in component_registry.json')

        # Single-container scenarios: the "added" service is baked into the next
        # state's image (supervisord, localhost) — it is NOT a separate machine.
        # Adding it = transition the single machine to the component's advances_to
        # state (reboots with the new state image, which has the service enabled).
        if spec.get("single_container"):
            advances_to = reg.get("advances_to", "")
            if not advances_to:
                raise ValueError(
                    f'Single-container component "{component}" has no advances_to state'
                )
            await self.transition_state(session_id, advances_to)
            return {'component': component, 'status': 'running',
                    'opens_file': reg.get('opens_file', '')}

        # Build ComponentSpec and boot via backend (Fly: new machine; Docker: supervisorctl)
        comp_spec = self._build_component_spec(session_id, component, spec)
        await self._backend.add_component(self._bid(session_id), comp_spec)

        if component not in info['running_components']:
            info['running_components'].append(component)
        info['addable_components'] = [c for c in info['addable_components'] if c != component]

        # Inject env var into app component (single-key legacy path)
        env_key = reg.get('app_env_key')
        env_template = reg.get('app_env_template', '')
        if env_key and env_template:
            # Get direct IP (Fly: raw IPv6 in brackets, Docker: None -> use hostname)
            comp_ip = await self._backend.get_component_ip(self._bid(session_id), component)
            if comp_ip:
                hostname_placeholder = f'{{{component}_hostname}}'
                env_value = env_template.replace(hostname_placeholder, comp_ip)
            else:
                env_value = self._interpolate(env_template, session_id)
            await self._backend.inject_env(self._bid(session_id), 'app', {env_key: env_value})
            logger.info('Injected %s=%s into app for session %s', env_key, env_value, session_id[:8])

        # Per-scenario machine_config overrides registry for add-component side
        # effects (registry values are url_shortener/stream_proc defaults)
        machine_cfg = spec.get('machine_config', {}).get(component, {})

        # Apply multi-key app_env_set (R3 - backend-agnostic side effects)
        env_set = machine_cfg.get('app_env_set', reg.get('app_env_set'))
        if env_set:
            interpolated = self._interpolate_env(env_set, session_id)
            await self._backend.inject_env(self._bid(session_id), 'app', interpolated)
            logger.info('Applied app_env_set for %s in session %s: %s',
                        component, session_id[:8], list(interpolated.keys()))

        # Advance session state if the component specifies a target state
        # (machine_config key wins even when explicitly null — per-scenario opt-out)
        if 'advances_to' in machine_cfg:
            advances_to = machine_cfg['advances_to'] or ''
        else:
            advances_to = reg.get('advances_to', '') or ''
        if advances_to and advances_to != info['state']:
            old_state = info['state']
            info['state'] = advances_to
            # Reload running/addable/required lists from the new state's spec
            # so the manifest reflects the advanced topology without any teardown
            try:
                new_spec = _load_json(self._spec_path(info['scenario'], advances_to))
                info['running_components'] = list(new_spec['components']['running'])
                info['addable_components'] = new_spec['components'].get('addable', [])
                info['required_to_advance'] = new_spec['components'].get('required_to_advance', [])
            except Exception:
                pass
            logger.info('Session %s state advanced %s → %s after adding %s',
                        session_id[:8], old_state, advances_to, component)

        opens_file = reg.get('opens_file', '')
        return {'component': component, 'status': 'running', 'opens_file': opens_file}

    async def remove_component(self, session_id: str, component: str) -> None:
        """Stop and remove a single component.

        Symmetric to add_component — if the component's addition advanced the
        session state, revert the state back and reload running/addable from
        the pre-add state spec so the manifest + diagram reflect the reversion.
        """
        info = self._sessions.get(session_id)
        if not info:
            raise ValueError(f"Session {session_id} not found")
        if not self._backend:
            raise RuntimeError("No backend loaded")

        await self._backend.remove_component(self._bid(session_id), component)
        info["running_components"] = [c for c in info["running_components"] if c != component]

        reg = self._registry.get(component)
        advances_to = reg.get("advances_to", "") if reg else ""

        # Check whether this component had advanced the session state
        if advances_to and advances_to == info["state"]:
            # Find the pre-add state by scanning SCENARIO_TOPOLOGY for the
            # state whose addable list contains this component and points
            # to the current state
            from catalog_data import SCENARIO_TOPOLOGY
            scenario_topology = SCENARIO_TOPOLOGY.get(info["scenario"], {})
            revert_to = None
            for st, topo in scenario_topology.items():
                for a in topo.get("addable", []):
                    if a.get("id") == component and a.get("addsState") == info["state"]:
                        revert_to = st
                        break
                if revert_to:
                    break

            if revert_to:
                old_state = info["state"]
                info["state"] = revert_to
                try:
                    revert_spec = _load_json(self._spec_path(info["scenario"], revert_to))
                    info["running_components"] = list(revert_spec["components"]["running"])
                    info["addable_components"] = revert_spec["components"].get("addable", [])
                    info["required_to_advance"] = revert_spec["components"].get("required_to_advance", [])
                except Exception:
                    pass
                logger.info("Session %s state reverted %s → %s after removing %s",
                            session_id[:8], old_state, revert_to, component)
            else:
                # Fallback: make component re-addable from current spec
                spec = _load_json(self._spec_path(info["scenario"], info["state"]))
                originally_addable = spec["components"].get("addable", [])
                if component in originally_addable and component not in info["addable_components"]:
                    info["addable_components"].append(component)
        else:
            # No state advance — just make component re-addable if it was in the spec
            spec = _load_json(self._spec_path(info["scenario"], info["state"]))
            originally_addable = spec["components"].get("addable", [])
            if component in originally_addable and component not in info["addable_components"]:
                info["addable_components"].append(component)

        if reg:
            # Single-key env removal (legacy path)
            env_key = reg.get("app_env_key")
            if env_key:
                await self._backend.inject_env(self._bid(session_id), "app", {}, env_removals=[env_key])

            # Revert multi-key app_env from registry (R3 - backend-agnostic side effects)
            env_revert = reg.get("app_env_revert")
            if env_revert:
                interpolated = self._interpolate_env(env_revert, session_id)
                await self._backend.inject_env(self._bid(session_id), "app", interpolated)
                logger.info("Reverted app_env for %s in session %s: %s",
                            component, session_id[:8], list(interpolated.keys()))

            env_unset = reg.get("app_env_unset_on_remove")
            if env_unset:
                await self._backend.inject_env(self._bid(session_id), "app", {}, env_removals=env_unset)

    async def transition_state(self, session_id: str, new_state: str) -> dict:
        """Transition to a new state -- boot-before-destroy, never lose the old state.

        The new state is booted under a temporary backend session id.  Only once
        the new container is confirmed healthy is the old one destroyed and the
        mapping updated.  If the new boot fails the old state is preserved
        (log stream + k6 restarted) and an error is returned.
        """
        info = self._sessions.get(session_id)
        if not info:
            raise ValueError(f"Session {session_id} not found")
        if not self._backend:
            raise RuntimeError("No backend loaded")

        scenario = info["scenario"]
        old_state = info["state"]
        spec_path = self._spec_path(scenario, new_state)
        if not spec_path.exists():
            raise FileNotFoundError(f"failure_spec.json not found: {spec_path}")

        new_spec = _load_json(spec_path)
        t0 = time.time()
        # Must differ from session_id within the first 8 chars: FlyBackend derives
        # app/machine names from sid[:8], so "{session_id}_next" would collide with
        # the still-running old state (409 unique machine name violation). A fresh
        # uuid also keeps chained transitions from reusing the previous temp id.
        temp_sid = f"{uuid.uuid4().hex}_next"
        info["transition_temp_sid"] = temp_sid

        # ---- save old k6 state -------------------------------------------------
        prev_display_vus = info.get("display_vus", 0)
        old_k6 = info.get("k6_process")
        if old_k6 and old_k6.returncode is None:
            try:
                old_k6.terminate()
                try:
                    await asyncio.wait_for(old_k6.wait(), timeout=5.0)
                except asyncio.TimeoutError:
                    old_k6.kill()
            except Exception:
                pass
        info["k6_process"] = None
        info["actual_vus"] = 0
        info["display_vus"] = 0

        # ---- stop log stream on old container ---------------------------------
        self.stop_log_stream(session_id)

        # ---- boot new state under temporary session id --------------------------
        # Create a minimal tracking entry so _boot_session can emit boot progress
        self._sessions[temp_sid] = {
            "session_id": temp_sid,
            "scenario": scenario,
            "state": new_state,
            "created_at": time.time(),
            "created_dt": datetime.now(),
            "running": False,
            "boot_status": "booting",
            "boot_step": "starting",
            "boot_message": "Booting new state",
            "boot_time_ms": 0,
            "k6_process": None,
            "k6_running": False,
            "last_heartbeat": time.time(),
            "ws_connections": 0,
            "ws_ever_connected": False,
            "actual_vus": 0,
            "display_vus": 0,
            "running_components": list(new_spec["components"]["running"]),
            "addable_components": new_spec["components"].get("addable", []),
            "required_to_advance": new_spec["components"].get("required_to_advance", []),
        }
        self._start_boot_stream(temp_sid)
        self._emit_boot(temp_sid, "starting", "Booting new state container")

        t_boot = time.time()
        try:
            await self._boot_session(temp_sid, scenario, new_state, new_spec, t_boot)
        except Exception as boot_err:
            # _boot_session already cleaned up temp_sid's container and boot stream
            # (see its exception handler).  The temp tracking entry is also removed.
            logger.error(
                "Transition %s -> %s FAILED (new boot): %s -- old state %s PRESERVED",
                old_state, new_state, boot_err, old_state,
            )

            # ---- restore old state -----------------------------------------------
            info.pop("transition_temp_sid", None)
            self.start_log_stream(session_id)
            if prev_display_vus > 0:
                await self.start_traffic(session_id, prev_display_vus)
            raise RuntimeError(f"State transition failed: {boot_err}")

        # ---- new container healthy -- swap ----------------------------------------
        # Stop the log stream that _boot_session started for temp_sid
        self.stop_log_stream(temp_sid)

        # Resolve the old backend id before we change the mapping
        old_bid = self._bid(session_id)

        # Set the mapping so all future backend calls target the new container
        self._backend_ids[session_id] = temp_sid

        # Destroy old container
        try:
            await self._backend.destroy_session(old_bid)
        except Exception as e:
            logger.warning(
                "Error destroying old session %s during transition %s -> %s: %s",
                session_id[:8], old_state, new_state, e,
            )

        # Transfer relevant data from temp tracking to the real session entry
        self._sessions.pop(temp_sid, None)
        info.pop("transition_temp_sid", None)
        info.update({
            "state": new_state,
            "running": True,
            "running_components": list(new_spec["components"]["running"]),
            "addable_components": new_spec["components"].get("addable", []),
            "required_to_advance": new_spec["components"].get("required_to_advance", []),
            "boot_time_ms": int((time.time() - t0) * 1000),
        })

        # Clean up temp boot-stream data
        self._cleanup_boot_stream(temp_sid)

        # Start log stream for the real session id -- resolves to new container via _bid
        self.start_log_stream(session_id)

        elapsed_ms = int((time.time() - t0) * 1000)
        logger.info(
            "Transition complete (%dms): %s -> %s (old_bid=%s, new_bid=%s)",
            elapsed_ms, old_state, new_state, old_bid[:8], temp_sid[:8],
        )

        # ---- restart traffic on new container -----------------------------------
        if prev_display_vus > 0:
            await self.start_traffic(session_id, prev_display_vus)

        return self.get_session_info(session_id)

    async def destroy_session(self, session_id: str) -> None:
        """Stop all containers, remove network, clean up.

        Cancels and awaits any in-flight boot task BEFORE popping the session
        from _sessions.  This prevents a race where the boot callback writes
        info['running'] = True into a dead dict that has already been popped.

        Also cleans up any _backend_ids mapping so transitioned sessions are
        fully torn down (including the temp container).
        """
        self.stop_log_stream(session_id)

        # 1. Cancel and await the boot task so it cannot mutate _sessions
        #    concurrently after we pop the entry below.
        boot_task = self._boot_tasks.pop(session_id, None)
        if boot_task and not boot_task.done():
            boot_task.cancel()
            try:
                await boot_task
            except asyncio.CancelledError:
                pass
            except Exception:
                logger.debug("Boot task for %s raised during cancellation", session_id[:8])

        # 2. Clean up remaining boot-stream artefacts.
        self._cleanup_boot_stream(session_id)

        # 3. NOW it is safe to remove the session dict.
        info = self._sessions.pop(session_id, None)
        if not info:
            # Even if no session tracking, clean up any stale backend mapping
            self._backend_ids.pop(session_id, None)
            return

        # Cancel k6 reader
        reader = info.get("k6_reader_task")
        if reader:
            reader.cancel()

        # Stop k6
        k6 = info.get("k6_process")
        if k6 and k6.returncode is None:
            try:
                k6.terminate()
                try:
                    await asyncio.wait_for(k6.wait(), timeout=5.0)
                except asyncio.TimeoutError:
                    k6.kill()
            except Exception:
                pass

        # Resolve actual backend id and clean up any temp tracking from transition
        backend_sid = self._backend_ids.pop(session_id, session_id)
        # Also clean up any leftover temp-session tracking (an in-flight transition's
        # temp id, plus the legacy fixed-suffix form for older entries)
        in_flight_temp = info.pop("transition_temp_sid", None)
        for temp_sid in (in_flight_temp, f"{session_id}_next"):
            if not temp_sid:
                continue
            self._sessions.pop(temp_sid, None)
            self._cleanup_boot_stream(temp_sid)
            self.stop_log_stream(temp_sid)
        # An in-flight transition's temp backend session has its own Fly app /
        # Docker project — tear it down too. (Never do this for the legacy
        # "{sid}_next" form: on Fly it maps to the same app as the live session.)
        if self._backend and in_flight_temp and in_flight_temp != backend_sid:
            try:
                await self._backend.destroy_session(in_flight_temp)
            except Exception:
                pass

        if self._backend:
            try:
                await self._backend.destroy_session(backend_sid)
            except SessionBackendError as e:
                logger.warning("Error destroying session %s: %s", session_id, e)

        logger.info("Destroyed session %s (backend_sid=%s)", session_id, backend_sid[:8])

    # ------------------------------------------------------------------
    # Accessors
    # ------------------------------------------------------------------

    # SessionBackend.exec_in_component() is called directly by main.py, terminal_manager,
    # and metrics_collector — no wrapper needed on SessionManager.

    def get_session_info(self, session_id: str) -> Optional[dict]:
        info = self._sessions.get(session_id)
        if not info:
            return None
        result = {}
        for k, v in info.items():
            if k in ("k6_process", "k6_reader_task", "created_dt", "ws_connections", "ws_ever_connected", "transition_temp_sid"):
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

    async def ensure_resumed(self, session_id: str) -> None:
        """If session machines are suspended, resume them in-place.

        Called when the user's heartbeat WebSocket reconnects after a
        suspend. Blocks until the backend reports machines healthy.
        """
        info = self._sessions.get(session_id)
        if not info or not info.get("suspended"):
            return
        logger.info("Resuming suspended session %s", session_id[:8])
        try:
            await asyncio.wait_for(
                self._backend.resume_session(self._bid(session_id)),
                timeout=RESUME_TIMEOUT_SECONDS,
            )
            info["suspended"] = False
        except asyncio.TimeoutError:
            logger.warning(
                "Resume timed out (%ss) for %s",
                RESUME_TIMEOUT_SECONDS, session_id[:8],
            )
            raise
        except Exception as e:
            logger.warning("Resume failed for %s: %s", session_id[:8], e)
            raise

    # ------------------------------------------------------------------
    # Session save / resume
    # ------------------------------------------------------------------

    async def save_session(self, session_id: str, user_tag: str, label: str = "", concept_slug: str = "") -> dict:
        info = self._sessions.get(session_id)
        if not info:
            raise ValueError(f"Session {session_id} not found")
        entry = await persistence.save_session(
            session_id=session_id,
            user_tag=user_tag,
            label=label,
            concept_slug=concept_slug,
            scenario=info["scenario"],
            state=info["state"],
            running_components=list(info.get("running_components", [])),
            display_vus=info.get("display_vus", 0),
        )
        logger.info("Saved session %s → %s", session_id, entry["saved_id"])
        return entry

    async def list_saved_sessions(self, user_tag: str) -> list[dict]:
        return await persistence.list_saved_sessions(user_tag)

    async def find_saved_by_concept(self, user_tag: str, concept_slug: str) -> Optional[dict]:
        return await persistence.find_saved_by_concept(user_tag, concept_slug)

    async def find_saved_by_session_id(self, session_id: str) -> Optional[dict]:
        return await persistence.find_saved_by_session_id(session_id)

    async def rename_saved_session(self, saved_id: str, new_label: str) -> dict:
        entry = await persistence.rename_saved_session(saved_id, new_label)
        if not entry:
            raise ValueError(f"Saved session {saved_id} not found")
        return entry

    async def delete_saved_session(self, saved_id: str) -> dict:
        # Check existence first by saved_id
        entry = await persistence.find_saved_by_saved_id(saved_id)
        if not entry:
            raise ValueError(f"Saved session {saved_id} not found")
        await persistence.delete_saved_session(saved_id)
        return entry

    async def recover_session(self, saved: dict) -> None:
        """Re-register a session from saved state and recreate containers if needed."""
        session_id = saved["session_id"]
        if not self._backend:
            raise RuntimeError("No backend loaded")
        spec = _load_json(self._spec_path(saved["scenario"], saved["state"]))
        info = {
            "session_id": session_id,
            "scenario": saved["scenario"],
            "state": saved["state"],
            "created_at": time.time(),
            "created_dt": datetime.now(),
            "running": False,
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

        # Build state image and recreate — they may have been destroyed (e.g. backend restart)
        self._start_boot_stream(session_id)
        spec = _load_json(self._spec_path(saved["scenario"], saved["state"]))
        try:
            await self._boot_session(session_id, saved["scenario"], saved["state"], spec, time.time())
        except Exception as e:
            logger.warning("Failed to recreate containers for recovered session %s: %s", session_id[:8], e)
        finally:
            self._cleanup_boot_stream(session_id)

        info["running"] = True
        self.start_log_stream(session_id)

        prev_vus = saved.get("display_vus", 0)
        if prev_vus > 0:
            await self.start_traffic(session_id, prev_vus)
        logger.info("Recovered session %s", session_id[:8])

    async def resume_session(self, saved_id: str) -> dict:
        """Resume a saved session, re-booting if needed."""
        entry = await persistence.find_saved_by_saved_id(saved_id)
        if not entry:
            # saved_id might be a direct key in the old file format
            raise ValueError(f"Saved session {saved_id} not found")
        if not self._backend:
            raise RuntimeError("No backend loaded")

        session_id = entry["session_id"]
        info = self._sessions.get(session_id)

        if not info:
            # Re-create and re-boot
            await self.create_session(entry["scenario"], entry["state"], session_id)
            try:
                await self.wait_for_boot(session_id)
            except Exception:
                logger.error(
                    "Resume session %s boot failed — destroying partial session",
                    session_id[:8],
                )
                await self.destroy_session(session_id)
                raise
            info = self._sessions[session_id]

            # Boot any additional components from saved list
            spec = _load_json(self._spec_path(entry["scenario"], entry["state"]))
            for component in entry["running_components"]:
                if component not in info["running_components"]:
                    try:
                        await self.add_component(session_id, component)
                    except Exception as e:
                        await self.destroy_session(session_id)
                        raise RuntimeError(f"Failed to boot '{component}': {e}")
        else:
            info["last_heartbeat"] = time.time()
            if not info.get("running"):
                await self.ensure_containers(session_id)
            if info.get("boot_status") == "booting":
                await self.wait_for_boot(session_id)

        # Touch saved_at
        await persistence.save_session(
            session_id=session_id,
            user_tag=entry.get("user_tag", ""),
            label=entry.get("label", ""),
            concept_slug=entry.get("concept_slug", ""),
            scenario=entry["scenario"],
            state=entry["state"],
            running_components=entry.get("running_components", []),
            display_vus=entry.get("display_vus", 0),
        )
        return self.get_session_info(session_id) or {}

    # ------------------------------------------------------------------
    # Log streaming
    # ------------------------------------------------------------------

    def start_log_stream(self, session_id: str):
        if session_id in self._log_tasks:
            return
        self._log_buffers[session_id] = deque(maxlen=200)
        self._log_queues[session_id] = asyncio.Queue()
        task = asyncio.create_task(self._stream_app_logs(session_id))
        self._log_tasks[session_id] = task

    def stop_log_stream(self, session_id: str):
        task = self._log_tasks.pop(session_id, None)
        if task:
            task.cancel()
        self._log_queues.pop(session_id, None)
        self._log_buffers.pop(session_id, None)

    def get_log_queue(self, session_id: str) -> Optional[asyncio.Queue]:
        return self._log_queues.get(session_id)

    def get_recent_logs(self, session_id: str) -> list:
        buf = self._log_buffers.get(session_id)
        if buf is None:
            return []
        return list(buf)

    async def _stream_app_logs(self, session_id: str):
        """Stream container logs — auto-detect supervisord vs direct mode.

        Tries exec to check if /var/log/supervisor/app.log exists inside the
        container.  If yes → tail -F that file (supervisord all-in-one mode).
        If no  → backend.stream_logs() (direct mode, postgres-only container).

        Reconnects automatically on container restart (state transition).
        Falls back to native backend.stream_logs() if tail -F fails repeatedly.
        """
        if not self._backend:
            logger.warning("No backend for log stream %s", session_id[:8])
            return

        retry_delay = 1.0
        tail_failures = 0
        MAX_TAIL_FAILURES = 3  # consecutive failures before switching to native stream

        while True:
            info = self._sessions.get(session_id)
            if not info:
                break

            try:
                # --- detect log file location -----------------
                log_path = None
                use_tail = False
                if tail_failures < MAX_TAIL_FAILURES:
                    try:
                        check = await self._backend.exec_in_component(
                            self._bid(session_id), 'app',
                            ['sh', '-c',
                             'if [ -f /var/log/supervisor/app.log ]; then echo /var/log/supervisor/app.log; '
                             'elif [ -f /var/log/app/app.log ]; then echo /var/log/app/app.log; '
                             'else echo none; fi'],
                            tty=False,
                        )
                        chunks = []
                        while True:
                            chunk = await asyncio.wait_for(check.recv(), timeout=3.0)
                            if not chunk:
                                break
                            chunks.append(chunk)
                        await check.close()
                        result = b''.join(chunks).decode(errors='replace').strip()
                        if result not in ('none', ''):
                            log_path = result
                            use_tail = True
                    except Exception:
                        pass

                # --- pick stream source ------------------------------------
                if use_tail and log_path:
                    stream_handle = await self._backend.exec_in_component(
                        self._bid(session_id), 'app',
                        ['tail', '-F', log_path],
                        tty=False,
                    )

                    async def _byte_stream(handle):
                        try:
                            while True:
                                chunk = await handle.recv()
                                if not chunk:
                                    break
                                yield chunk
                        finally:
                            await handle.close()

                    stream = _byte_stream(stream_handle)
                else:
                    if tail_failures >= MAX_TAIL_FAILURES:
                        logger.info(
                            "Log stream for %s: tail -F failed %d times, switching to native stream_logs",
                            session_id[:8], tail_failures,
                        )
                    stream = self._backend.stream_logs(self._bid(session_id), 'app')

                retry_delay = 1.0

                try:
                    async for entry in log_adapter.parse_log_stream(
                        stream, default_service="app"
                    ):
                        # Reset tail failures on successful reading
                        if use_tail:
                            tail_failures = 0
                        buf = self._log_buffers.get(session_id)
                        queue = self._log_queues.get(session_id)
                        if buf is not None:
                            buf.append(entry)
                        if queue is not None:
                            await queue.put(entry)
                except Exception as exc:
                    if use_tail:
                        tail_failures += 1
                    logger.debug("Log stream ended for %s: %s (will reconnect, tail_failures=%d)",
                                 session_id[:8], exc, tail_failures)

            except Exception as exc:
                logger.debug("Log stream outer failed for %s: %s",
                             session_id[:8], exc)
                await asyncio.sleep(retry_delay)
                retry_delay = min(retry_delay * 1.5, 10.0)

    # ------------------------------------------------------------------
    # Traffic (k6)
    # ------------------------------------------------------------------

    async def start_traffic(self, session_id: str, virtual_users: int) -> dict:
        info = self._sessions.get(session_id)
        if not info:
            return {"ok": False, "error": "session not found"}

        if info.get("k6_reader_task"):
            info["k6_reader_task"].cancel()
            info["k6_reader_task"] = None

        actual_vus = min(max(1, virtual_users // VU_SCALE_FACTOR), MAX_ACTUAL_VUS) if virtual_users > 0 else 0
        display_vus = virtual_users
        estimated_rps = actual_vus * RPS_PER_VU

        # --- Backend-managed k6 path (Fly: shared k6 orchestrator as a Machine) ---
        try:
            if virtual_users == 0:
                info["actual_vus"] = 0
                info["display_vus"] = 0
                info["k6_running"] = False
                try:
                    await self._backend.set_k6_vus(self._bid(session_id), 0, "", {})
                except NotImplementedError:
                    raise  # Docker path — subprocess k6 below also handles VU=0
                except Exception as e:
                    logger.warning("set_k6_vus(0) failed: %s", e)
                return {"ok": True, "actual_vus": 0, "display_vus": 0, "estimated_rps": 0}

            state = info["state"]
            scenario = info["scenario"]
            script_path = _SCENARIOS_ROOT / scenario / state / "k6_script.js"
            if not script_path.exists():
                return {"ok": False, "error": f"k6 script not found: {script_path}"}

            script_b64 = base64.b64encode(script_path.read_bytes()).decode()

            try:
                spec_data = _load_json(self._spec_path(scenario, state))
                hot_key = (
                    spec_data.get("machine_config", {})
                    .get("app", {})
                    .get("environment", {})
                    .get("HOT_KEY", "")
                )
            except Exception:
                hot_key = ""
            env_overrides: dict = {"HOT_KEY": hot_key} if hot_key else {}

            try:
                await self._backend.set_k6_vus(self._bid(session_id), estimated_rps, script_b64, env_overrides)
                info["actual_vus"] = actual_vus
                info["display_vus"] = display_vus
                info["k6_running"] = True
                info["k6_process"] = None
                return {
                    "ok": True,
                    "actual_vus": actual_vus,
                    "display_vus": display_vus,
                    "estimated_rps": estimated_rps,
                }
            except NotImplementedError:
                raise  # re-raise to outer handler — use subprocess k6 path
            except Exception as e:
                logger.error("set_k6_vus failed: %s", e)
                return {"ok": False, "error": str(e)}
        except NotImplementedError:
            pass  # Backend doesn't manage k6 — fall through to subprocess path

        # --- Docker/subprocess path ---
        old_proc = info.get("k6_process")
        if old_proc and old_proc.returncode is None:
            try:
                old_proc.terminate()
                try:
                    await asyncio.wait_for(old_proc.wait(), timeout=5.0)
                except asyncio.TimeoutError:
                    old_proc.kill()
            except Exception:
                pass
        info["k6_process"] = None

        if virtual_users == 0:
            info["actual_vus"] = 0
            info["display_vus"] = 0
            info["k6_running"] = False
            return {"ok": True, "actual_vus": 0, "display_vus": 0, "estimated_rps": 0}

        state = info["state"]
        scenario = info["scenario"]
        script = _SCENARIOS_ROOT / scenario / state / "k6_script.js"
        if not script.exists():
            return {"ok": False, "error": f"k6 script not found: {script}"}

        # Read HOT_KEY from failure_spec.json (needed by url_shortener/state3_hotkey)
        try:
            spec_data = _load_json(self._spec_path(scenario, state))
            hot_key = (
                spec_data.get("machine_config", {})
                .get("app", {})
                .get("environment", {})
                .get("HOT_KEY", "")
            )
        except Exception:
            hot_key = ""

        app_port = await self.get_container_port(session_id, "app", 8080)
        env = os.environ.copy()
        env["K6_RPS"] = str(actual_vus * RPS_PER_VU)
        if app_port:
            env["TARGET_URL"] = f"http://localhost:{app_port}"
        if hot_key:
            env["HOT_KEY"] = hot_key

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
        if not self._backend:
            return None
        try:
            return await self._backend.get_container_port(self._bid(session_id), component, internal_port)
        except SessionBackendError:
            return None

    # ------------------------------------------------------------------
    # Startup / cleanup
    # ------------------------------------------------------------------

    async def startup(self):
        """Clean up orphan containers from previous runs."""
        if not self._backend:
            return
        if os.getenv("SKIP_STARTUP_CLEANUP", "").lower() in ("1", "true", "yes"):
            logger.info("SessionManager startup — skipping cleanup (SKIP_STARTUP_CLEANUP set)")
            return
        logger.info("SessionManager startup — cleaning up orphan containers")
        try:
            await self._backend.destroy_all_sessions()
        except Exception as e:
            logger.warning("Startup cleanup failed: %s", e)

    async def start_cleanup_loop(self):
        asyncio.create_task(self._cleanup_loop())

    async def _cleanup_loop(self):
        while True:
            await asyncio.sleep(CLEANUP_INTERVAL)
            now = datetime.now()
            now_ts = time.time()

            expired_ttl = [
                sid
                for sid, info in list(self._sessions.items())
                if now - info.get("created_dt", now) > SESSION_TTL
            ]
            disconnected_long = [
                sid
                for sid, info in list(self._sessions.items())
                if sid not in expired_ttl
                and info.get("ws_ever_connected", False)
                and info.get("ws_connections", 0) == 0
                and now_ts - info.get("last_heartbeat", now_ts)
                    > DESTROY_AFTER_DISCONNECT_SECONDS
            ]
            to_suspend = [
                sid
                for sid, info in list(self._sessions.items())
                if sid not in expired_ttl
                and sid not in disconnected_long
                and info.get("ws_ever_connected", False)
                and info.get("ws_connections", 0) == 0
                and not info.get("suspended", False)
                and now_ts - info.get("last_heartbeat", now_ts) > SUSPEND_IDLE_SECONDS
            ]

            for sid in expired_ttl:
                logger.info("TTL expiry: destroying %s", sid)
                await self.destroy_session(sid)

            for sid in disconnected_long:
                logger.info(
                    "Disconnected > %ds: destroying %s",
                    DESTROY_AFTER_DISCONNECT_SECONDS, sid,
                )
                await self.destroy_session(sid)

            for sid in to_suspend:
                info = self._sessions.get(sid)
                if not info:
                    continue
                logger.info(
                    "Idle > %ds: suspending %s", SUSPEND_IDLE_SECONDS, sid[:8],
                )
                try:
                    await self._backend.suspend_session(sid)
                    info["suspended"] = True
                except Exception as e:
                    logger.warning("Suspend failed for %s: %s", sid[:8], e)
