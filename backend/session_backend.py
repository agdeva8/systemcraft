"""
session_backend.py — SessionBackend Protocol and supporting types.

This is THE portability boundary. Every session orchestration call goes
through this Protocol. Two implementations exist:
  - DockerBackend  (local dev, Docker Engine REST API via httpx)
  - FlyBackend     (prod, Fly Machines API via httpx)

Adding a future K8sBackend = write a third class against this Protocol.
The contract test suite (test_session_backend_contract.py) is parametrized
over backends — append one fixture row, all tests run.

Rules:
  - No platform-specific imports in this file. Pure Python types only.
  - All errors normalize through SessionBackendError hierarchy.
  - Nothing above the backend boundary imports docker, flyctl, or kubectl.
"""

from dataclasses import dataclass, field
from typing import Any, AsyncIterator, Optional, Protocol, runtime_checkable

# ---------------------------------------------------------------------------
# Dataclasses — platform-neutral
# ---------------------------------------------------------------------------


@dataclass
class ComponentSpec:
    """What to run, how to configure it, and what limits to apply.

    Built by SessionManager from failure_spec.json + component_registry.json.
    The backend translates this into platform-specific API calls.
    """

    name: str
    image: str
    cmd: Optional[list[str]] = None
    entrypoint: Optional[list[str]] = None
    env: dict[str, str] = field(default_factory=dict)
    memory_mb: int = 256
    cpus: float = 0.25
    ports: dict[str, Optional[int]] = field(default_factory=dict)  # container_port -> host_port (None = auto)
    restart_policy: str = "unless-stopped"  # "no" | "always" | "on-failure" | "unless-stopped"
    health_check: Optional["HealthCheck"] = None
    hostname: Optional[str] = None  # network hostname (Docker hostname / Fly 6PN alias)
    volumes: dict[str, str] = field(default_factory=dict)  # host_path -> container_path
    network: Optional[str] = None  # network name to attach to


@dataclass
class HealthCheck:
    """Normalized health check — platform-agnostic."""

    test: list[str]  # e.g. ["CMD-SHELL", "pg_isready -U postgres"]
    interval_seconds: float = 5.0
    timeout_seconds: float = 3.0
    retries: int = 10


@dataclass
class ComponentHealth:
    """Per-component health status returned by get_health()."""

    component: str
    status: str  # "running" | "starting" | "unhealthy" | "stopped" | "not_found"
    healthy: bool


@dataclass
class SessionHealth:
    """Full session health snapshot."""

    session_id: str
    components: list[ComponentHealth]
    network_ready: bool


@runtime_checkable
class ExecHandle(Protocol):
    """Bi-directional stream handle for exec sessions (shell, logs).

    Returned by SessionBackend.exec_in_component(). WebSocket-shaped so
    the terminal_manager can drive it without knowing Docker vs Fly details.
    """

    async def send(self, data: bytes) -> None: ...
    async def recv(self) -> bytes: ...
    async def close(self) -> None: ...


# ---------------------------------------------------------------------------
# Error hierarchy — normalized across platforms
# ---------------------------------------------------------------------------


class SessionBackendError(Exception):
    """Base for all backend errors. Catch this to handle any platform error."""


class ComponentBootError(SessionBackendError):
    """A component failed to boot or become healthy within timeout."""


class ComponentNotFoundError(SessionBackendError):
    """The requested component does not exist in this session."""


class ExecError(SessionBackendError):
    """Exec into a component failed (container not running, etc.)."""


class QuotaExceededError(SessionBackendError):
    """Platform quota exceeded (too many apps/machines on Fly, etc.)."""


class NetworkError(SessionBackendError):
    """Session network could not be created or configured."""


# ---------------------------------------------------------------------------
# SessionBackend Protocol
# ---------------------------------------------------------------------------


class SessionBackend(Protocol):
    """Platform-agnostic session lifecycle.

    A "session" is a private network + N components (Postgres, Redis, app, …).
    Each backend translates these calls into its platform's API.
    """

    async def create_session(
        self,
        session_id: str,
        components: list[ComponentSpec],
    ) -> None:
        """Create a private network and boot all initial components.

        Must be idempotent — calling twice with the same session_id should
        not create duplicate resources. Raises ComponentBootError if any
        component fails to become healthy.
        """
        ...

    async def destroy_session(self, session_id: str) -> None:
        """Stop and delete ALL resources for this session.

        Must be idempotent — safe to call on already-destroyed sessions.
        Must clean up even if some components are already gone.
        """
        ...

    async def destroy_all_sessions(self) -> None:
        """Destroy all sessions managed by this backend.

        Used on startup to clean up orphan containers from previous runs.
        Must be idempotent — safe to call when there are no sessions.
        """
        ...

    async def suspend_session(self, session_id: str) -> None:
        """Suspend all machines/containers for this session.

        Suspended resources retain state (disk + memory) but stop billing
        for compute. Used after a user disconnects to cut idle cost without
        losing session state. Must be idempotent — calling on an already-
        suspended or non-existent session must not raise.
        """
        ...

    async def resume_session(self, session_id: str) -> None:
        """Resume all suspended machines/containers for this session.

        Inverse of suspend_session. Must be idempotent — calling on an
        already-running session must not raise. Must block until all
        components are back in a usable state.
        """
        ...

    async def ensure_running(self, session_id: str) -> bool:
        """Ensure the session container is running.

        Returns True if the container is running (or was started successfully).
        Returns False if the container does not exist and needs to be recreated.
        """
        ...

    async def add_component(
        self,
        session_id: str,
        spec: ComponentSpec,
    ) -> None:
        """Boot a single new component and attach it to the session network.

        Must not affect other running components. Raises ComponentBootError
        if the component fails to become healthy.
        """
        ...

    async def remove_component(
        self,
        session_id: str,
        component: str,
    ) -> None:
        """Stop and remove a single component from the session.

        Must not affect other running components. Safe to call on
        already-removed components (no-op).
        """
        ...

    async def replace_component(
        self,
        session_id: str,
        component: str,
        spec: ComponentSpec,
    ) -> None:
        """Replace a running component with a new one (e.g. new config/limits).

        Stop old → boot new → wait healthy. Other components stay running.
        """
        ...

    async def get_health(self, session_id: str) -> SessionHealth:
        """Return health status for every component in the session."""
        ...

    async def exec_in_component(
        self,
        session_id: str,
        component: str,
        cmd: list[str],
        tty: bool = True,
    ) -> ExecHandle:
        """Open an interactive exec session (shell) inside a component.

        Returns an ExecHandle for bidirectional streaming.
        Raises ComponentNotFoundError or ExecError on failure.
        """
        ...

    async def stream_logs(
        self,
        session_id: str,
        component: str,
        since: Optional[str] = None,
    ) -> AsyncIterator[bytes]:
        """Stream container logs as raw bytes. Typically Docker/Fly multiplex frames."""
        ...

    async def inject_env(
        self,
        session_id: str,
        component: str,
        env_additions: dict[str, str],
        env_removals: Optional[list[str]] = None,
    ) -> None:
        """Inject environment variables into a running component and reload it.

        For the app component, this typically means replacing the container
        with the same image but updated env. For datastores, it may be a no-op.
        """
        ...

    async def get_container_port(
        self,
        session_id: str,
        component: str,
        internal_port: int,
    ) -> Optional[int]:
        """Return the host-mapped port for a container's internal port."""
        ...

    async def stats(
        self,
        session_id: str,
        component: str,
    ) -> Optional[dict]:
        """Return live CPU / memory stats for a component.

        Returns dict with keys 'cpu_percent' (float 0-100) and 'memory_mb' (float),
        or None if stats are unavailable for this component/platform.
        """
        ...

    async def set_k6_vus(
        self,
        session_id: str,
        rps: int,
        script_b64: str,
        env_overrides: Optional[dict[str, str]] = None,
    ) -> None:
        """Configure or stop k6 load generation for a session.

        rps=0 stops traffic. Backends that manage k6 externally (e.g. Fly via
        a shared k6 orchestrator) implement this. Backends that rely on the
        caller to run k6 (e.g. Docker via subprocess) should raise
        NotImplementedError so the caller can fall back.
        """
        ...

    async def get_component_ip(
        self,
        session_id: str,
        component: str,
    ) -> Optional[str]:
        """Return the network address to reach this component from other components.
        Returns None if hostname-based routing should be used.
        For Fly: returns raw IPv6 wrapped in brackets, e.g. \"[fdaa::1]\".
        """
        ...
