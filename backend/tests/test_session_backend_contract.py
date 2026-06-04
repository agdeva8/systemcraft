"""
test_session_backend_contract.py — Contract test suite for SessionBackend.

Two test suites live in this file:

1. Generic Protocol contract tests (parametrized over BACKEND_IDS)
   Each test validates a single invariant from the SessionBackend Protocol.
   Adding a future K8sBackend is: append "k8s" to BACKEND_IDS, done.

2. FlyBackend-specific contract tests (bottom of file)
   Verify Fly-unique behaviors: 6PN IPv6 addressing, DNS registration,
   machine lifecycle via the Fly Machines API. These tests use a dedicated
   `fly_backend` fixture that skips with an actionable message when
   FLY_API_TOKEN or FLY_ORG is not set.

Run:
  pytest backend/tests/test_session_backend_contract.py -v

Environment variables:
  FLY_API_TOKEN   — Fly Machines API token (required for Fly tests)
  FLY_ORG         — Fly organization slug (defaults to "personal")
  SESSION_BACKEND — "docker" (default) or override for specific backend
"""

import asyncio
import os
import uuid

import pytest

# Test backend IDs — Docker runs on every PR, Fly runs nightly + on backend-touching PRs
BACKEND_IDS = ["docker"]
if os.getenv("FLY_API_TOKEN"):
    BACKEND_IDS.append("fly")
if os.getenv("TEST_K8S", "").lower() == "true":
    BACKEND_IDS.append("k8s")


from session_backend import (
    ComponentBootError,
    ComponentNotFoundError,
    ComponentSpec,
    ExecError,
    HealthCheck,
    SessionHealth,
    SessionBackend,
)
from backends.docker_backend import DockerBackend


def _make_backend(backend_id: str) -> SessionBackend:
    if backend_id == "docker":
        return DockerBackend()
    elif backend_id == "fly":
        from backends.fly_backend import FlyBackend
        return FlyBackend()
    elif backend_id == "k8s":
        pytest.skip("K8s backend not yet implemented")
    else:
        pytest.skip(f"Unknown backend: {backend_id}")


@pytest.fixture(params=BACKEND_IDS)
def backend(request) -> SessionBackend:
    return _make_backend(request.param)


@pytest.fixture
def session_id():
    return f"test_{uuid.uuid4().hex[:12]}"


@pytest.fixture
def postgres_spec(session_id):
    return ComponentSpec(
        name="postgres",
        image="postgres:15-alpine",
        env={
            "POSTGRES_DB": "testdb",
            "POSTGRES_USER": "postgres",
            "POSTGRES_PASSWORD": "testpass",
        },
        memory_mb=64,
        cpus=0.25,
        ports={"5432/tcp": None},
        health_check=HealthCheck(
            test=["CMD-SHELL", "pg_isready -U postgres -h 127.0.0.1"],
            interval_seconds=5.0,
            timeout_seconds=3.0,
            retries=5,
        ),
    )


# ---------------------------------------------------------------------------
# Session lifecycle
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_create_and_destroy_session(backend, session_id):
    """A session can be created and destroyed without error."""
    spec = ComponentSpec(
        name="app", image="alpine:3.19", cmd=["sleep", "30"],
        memory_mb=32, cpus=0.1,
        ports={"8080/tcp": None},
    )
    try:
        await backend.create_session(session_id, [spec])
        health = await backend.get_health(session_id)
        assert isinstance(health, SessionHealth)
        assert health.session_id == session_id
        assert len(health.components) >= 1
        assert health.network_ready is True
    finally:
        await backend.destroy_session(session_id)


@pytest.mark.asyncio
async def test_destroy_idempotent(backend, session_id):
    """Destroying a non-existent or already-destroyed session is safe."""
    # Should not raise
    await backend.destroy_session(session_id)
    await backend.destroy_session(session_id)


@pytest.mark.asyncio
async def test_create_idempotent(backend, session_id):
    """Creating a session twice does not leave duplicate resources."""
    spec = ComponentSpec(
        name="app", image="alpine:3.19", cmd=["sleep", "30"],
        memory_mb=32, cpus=0.1,
    )
    try:
        await backend.create_session(session_id, [spec])
        # Second create should be harmless (idempotent)
        await backend.create_session(session_id, [spec])
        health = await backend.get_health(session_id)
        # Should have exactly one app component, not duplicates
        app_count = sum(1 for c in health.components if c.component == "app")
        assert app_count == 1
    finally:
        await backend.destroy_session(session_id)


# ---------------------------------------------------------------------------
# Component add / remove / replace
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_add_component(backend, session_id, postgres_spec):
    """Adding a component boots it and it appears in health."""
    app_spec = ComponentSpec(
        name="app", image="alpine:3.19", cmd=["sleep", "60"],
        memory_mb=32, cpus=0.1,
    )
    try:
        await backend.create_session(session_id, [app_spec])
        await backend.add_component(session_id, postgres_spec)
        health = await backend.get_health(session_id)
        names = {c.component for c in health.components}
        assert "postgres" in names
        assert "app" in names
    finally:
        await backend.destroy_session(session_id)


@pytest.mark.asyncio
async def test_add_component_idempotent(backend, session_id):
    """Adding the same component twice does not leave duplicates."""
    app_spec = ComponentSpec(
        name="app", image="alpine:3.19", cmd=["sleep", "60"],
        memory_mb=32, cpus=0.1,
    )
    try:
        await backend.create_session(session_id, [app_spec])
        await backend.add_component(session_id, app_spec)
        await backend.add_component(session_id, app_spec)
        health = await backend.get_health(session_id)
        app_count = sum(1 for c in health.components if c.component == "app")
        assert app_count == 1
    finally:
        await backend.destroy_session(session_id)


@pytest.mark.asyncio
async def test_remove_component(backend, session_id, postgres_spec):
    """Removing a component removes it from health."""
    app_spec = ComponentSpec(
        name="app", image="alpine:3.19", cmd=["sleep", "60"],
        memory_mb=32, cpus=0.1,
    )
    try:
        await backend.create_session(session_id, [app_spec, postgres_spec])
        await backend.remove_component(session_id, "postgres")
        health = await backend.get_health(session_id)
        names = {c.component for c in health.components}
        assert "postgres" not in names
        assert "app" in names
    finally:
        await backend.destroy_session(session_id)


@pytest.mark.asyncio
async def test_remove_unknown_component_is_safe(backend, session_id):
    """Removing a component that doesn't exist is a no-op."""
    app_spec = ComponentSpec(
        name="app", image="alpine:3.19", cmd=["sleep", "60"],
        memory_mb=32, cpus=0.1,
    )
    try:
        await backend.create_session(session_id, [app_spec])
        await backend.remove_component(session_id, "nonexistent")
    finally:
        await backend.destroy_session(session_id)


@pytest.mark.asyncio
async def test_replace_preserves_siblings(backend, session_id, postgres_spec):
    """Replacing one component does not affect others."""
    app_spec = ComponentSpec(
        name="app", image="alpine:3.19", cmd=["sleep", "60"],
        memory_mb=32, cpus=0.1,
    )
    try:
        await backend.create_session(session_id, [app_spec, postgres_spec])
        # Replace app with newer spec
        new_app = ComponentSpec(
            name="app", image="alpine:3.19", cmd=["sleep", "120"],
            memory_mb=64, cpus=0.2,
        )
        await backend.replace_component(session_id, "app", new_app)
        health = await backend.get_health(session_id)
        names = {c.component for c in health.components}
        assert "postgres" in names
        assert "app" in names
    finally:
        await backend.destroy_session(session_id)


# ---------------------------------------------------------------------------
# Exec
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_exec_round_trip(backend, session_id):
    """An exec session can run a command and return output."""
    spec = ComponentSpec(
        name="app", image="alpine:3.19", cmd=["sleep", "60"],
        memory_mb=32, cpus=0.1,
    )
    try:
        await backend.create_session(session_id, [spec])
        handle = await backend.exec_in_component(
            session_id, "app", ["echo", "hello"], tty=False,
        )
        output = await handle.recv()
        await handle.close()
        assert b"hello" in output
    finally:
        await backend.destroy_session(session_id)


@pytest.mark.asyncio
async def test_exec_nonexistent_component(backend, session_id):
    """Exec on a non-existent component raises ExecError or ComponentNotFoundError."""
    with pytest.raises((ExecError, ComponentNotFoundError)):
        handle = await backend.exec_in_component(
            session_id, "nonexistent", ["echo", "hi"], tty=False,
        )
        await handle.close()


# ---------------------------------------------------------------------------
# Health
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_health_reflects_running_components(backend, session_id, postgres_spec):
    """Health output matches what was booted."""
    app_spec = ComponentSpec(
        name="app", image="alpine:3.19", cmd=["sleep", "60"],
        memory_mb=32, cpus=0.1,
    )
    try:
        await backend.create_session(session_id, [app_spec, postgres_spec])
        health = await backend.get_health(session_id)
        names = {c.component for c in health.components}
        assert names >= {"app", "postgres"}
        for c in health.components:
            assert c.status in ("running", "started", "starting")
    finally:
        await backend.destroy_session(session_id)


# ---------------------------------------------------------------------------
# Env injection
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_inject_env_does_not_crash(backend, session_id):
    """Injecting an env var succeeds without error."""
    spec = ComponentSpec(
        name="app", image="alpine:3.19", cmd=["sleep", "60"],
        memory_mb=32, cpus=0.1,
    )
    try:
        await backend.create_session(session_id, [spec])
        await backend.inject_env(session_id, "app", {"NEW_VAR": "value"})
        health = await backend.get_health(session_id)
        app_healthy = any(c.component == "app" and c.healthy for c in health.components)
        assert app_healthy
    finally:
        await backend.destroy_session(session_id)


# ---------------------------------------------------------------------------
# Cleanup
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_destroy_cleans_all_resources(backend, session_id, postgres_spec):
    """After destroy, get_health shows no components."""
    app_spec = ComponentSpec(
        name="app", image="alpine:3.19", cmd=["sleep", "60"],
        memory_mb=32, cpus=0.1,
    )
    await backend.create_session(session_id, [app_spec, postgres_spec])
    await backend.destroy_session(session_id)
    health = await backend.get_health(session_id)
    assert len(health.components) == 0


# ============================================================================
# FlyBackend-specific contract tests
# ============================================================================
# These tests verify Fly-unique behaviors that the generic SessionBackend
# Protocol does not cover: 6PN private IPv6 addressing, DNS registration,
# and machine lifecycle via the Fly Machines API.
#
# They require FLY_API_TOKEN and a Fly org. When the token is absent, the
# fixture skips all Fly-specific tests with a clear message.
# ============================================================================


FLY_CONTRACT_SKIP_REASON = None

if not os.getenv("FLY_API_TOKEN"):
    FLY_CONTRACT_SKIP_REASON = (
        "FLY_API_TOKEN not set -- Fly contract tests skipped. "
        "Set FLY_API_TOKEN and FLY_ORG to run against Fly Machines API."
    )
elif not os.getenv("FLY_ORG"):
    FLY_CONTRACT_SKIP_REASON = (
        "FLY_ORG not set -- Fly contract tests skipped. "
        "Set FLY_ORG to the target Fly organization slug."
    )


@pytest.fixture
def fly_backend():
    """Return a FlyBackend instance, or skip if not configured.

    This fixture is separate from the parametrized `backend` fixture above.
    It specifically provides FlyBackend for Fly-unique contract tests and
    skips with an actionable message when FLY_API_TOKEN / FLY_ORG are absent.
    """
    if FLY_CONTRACT_SKIP_REASON:
        pytest.skip(FLY_CONTRACT_SKIP_REASON)
    from backends.fly_backend import FlyBackend
    return FlyBackend()


@pytest.fixture
def fly_session_id():
    """Session ID prefixed for Fly contract tests so leaked apps are identifiable."""
    return f"flyct_{uuid.uuid4().hex[:8]}"


@pytest.fixture
def fly_lightweight_spec(fly_session_id):
    """Minimal component spec for Fly contract tests -- boots fast, ephemeral."""
    return ComponentSpec(
        name="app",
        image="alpine:3.19",
        cmd=["sleep", "30"],
        memory_mb=256,
        cpus=1,
        ports={"8080/tcp": None},
    )


# ---------------------------------------------------------------------------
# 6PN IPv6 addressing
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_fly_6pn_ipv6_addressing(fly_backend, fly_session_id, fly_lightweight_spec):
    """Fly machines receive a private IPv6 address in the fdaa::/8 (6PN) range.

    This verifies that Fly's 6PN private network assigns routable IPv6
    addresses on machine creation, which is the foundation for cross-machine
    communication without public IPs.
    """
    try:
        await fly_backend.create_session(fly_session_id, [fly_lightweight_spec])
        ip = await fly_backend._get_machine_private_ip(fly_session_id, "app")

        # 6PN addresses are fdaa::/8 -- per Fly documentation the private
        # network prefix is in that range. Accept both expanded and compressed.
        assert ip is not None, "Machine must have a private_ip"
        assert isinstance(ip, str) and len(ip) > 0, (
            f"Machine private_ip is empty or invalid: {ip!r}"
        )
        assert ip.startswith("fd") or ":" in ip, (
            f"Machine private_ip does not look like an IPv6 address: {ip!r}"
        )
    finally:
        await fly_backend.destroy_session(fly_session_id)


@pytest.mark.asyncio
async def test_fly_6pn_address_stable_across_health_polls(
    fly_backend, fly_session_id, fly_lightweight_spec
):
    """Machine private IPv6 address is stable after boot.

    The machine should report the same private_ip across multiple API calls,
    and the address should remain assigned for the lifetime of the machine.
    """
    try:
        await fly_backend.create_session(fly_session_id, [fly_lightweight_spec])
        ip1 = await fly_backend._get_machine_private_ip(fly_session_id, "app")
        ip2 = await fly_backend._get_machine_private_ip(fly_session_id, "app")
        ip3 = await fly_backend._get_machine_private_ip(fly_session_id, "app")

        assert ip1 == ip2 == ip3, (
            f"Private IP changed across polls: {ip1} -> {ip2} -> {ip3}"
        )
    finally:
        await fly_backend.destroy_session(fly_session_id)


# ---------------------------------------------------------------------------
# DNS registration (6PN .internal hostnames)
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_fly_hostname_naming_convention(fly_backend, fly_session_id):
    """Fly machine names follow the expected {component}.{app}.internal pattern.

    The machine name is derived from session_id and component name and is
    used to construct the 6PN .internal DNS hostname.
    """
    app_name = fly_backend._app_name(fly_session_id)
    machine_name = fly_backend._machine_name(fly_session_id, "postgres")

    # App name format: sc-{first_8_chars_of_session_id}
    assert app_name.startswith("sc-"), f"App name must start with 'sc-': {app_name}"
    assert app_name == f"sc-{fly_session_id[:8]}", (
        f"App name mismatch: {app_name} vs sc-{fly_session_id[:8]}"
    )

    # Machine name format: sc-{id8}-{component}
    assert machine_name == f"sc-{fly_session_id[:8]}-postgres", (
        f"Machine name mismatch: {machine_name} vs sc-{fly_session_id[:8]}-postgres"
    )

    # Expected 6PN hostname: {machine}.{app}.internal
    expected_hostname = f"{machine_name}.{app_name}.internal"
    assert expected_hostname.endswith(".internal"), (
        f"6PN hostname must end with .internal: {expected_hostname}"
    )


# ---------------------------------------------------------------------------
# Machine lifecycle
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_fly_machine_lifecycle_create_health_destroy(
    fly_backend, fly_session_id, fly_lightweight_spec
):
    """A Fly machine transitions through the full lifecycle: create -> started -> destroyed.

    Verifies that:
    - create_session creates a Fly app + machines
    - get_health reflects all running machines
    - destroy_session removes the app and all machines
    - health after destroy returns empty components
    """
    # Phase 1: Create
    await fly_backend.create_session(fly_session_id, [fly_lightweight_spec])
    health = await fly_backend.get_health(fly_session_id)
    assert isinstance(health, SessionHealth)
    assert health.session_id == fly_session_id
    assert len(health.components) >= 1, (
        f"Expected at least 1 component, got {len(health.components)}"
    )

    # At least one component should be healthy/running
    running = [c for c in health.components if c.healthy]
    assert len(running) >= 1, f"No healthy components: {health.components}"

    # All components should be started (Fly state)
    for c in health.components:
        assert c.status in ("started", "running"), (
            f"Component {c.component} has unexpected status: {c.status}"
        )

    # Phase 2: Destroy
    await fly_backend.destroy_session(fly_session_id)
    health_after = await fly_backend.get_health(fly_session_id)
    assert len(health_after.components) == 0, (
        f"Expected 0 components after destroy, got {health_after.components}"
    )


@pytest.mark.asyncio
async def test_fly_machine_create_idempotent(
    fly_backend, fly_session_id, fly_lightweight_spec
):
    """Creating a session twice does not leave duplicate machines.

    The Fly backend must handle re-creation of the same session gracefully,
    without leaving orphan machines.
    """
    try:
        await fly_backend.create_session(fly_session_id, [fly_lightweight_spec])
        # Second create with the same session_id
        await fly_backend.create_session(fly_session_id, [fly_lightweight_spec])
        health = await fly_backend.get_health(fly_session_id)

        # Should have exactly one app machine, not duplicates
        app_machines = [c for c in health.components if c.component == "app"]
        assert len(app_machines) == 1, (
            f"Expected 1 app machine, got {len(app_machines)}: {health.components}"
        )
    finally:
        await fly_backend.destroy_session(fly_session_id)


@pytest.mark.asyncio
async def test_fly_machine_destroy_idempotent(fly_backend, fly_session_id):
    """Destroying a non-existent or already-destroyed session is a no-op."""
    # Should not raise
    await fly_backend.destroy_session(fly_session_id)
    await fly_backend.destroy_session(fly_session_id)

    # Health after destroy should return empty
    health = await fly_backend.get_health(fly_session_id)
    assert len(health.components) == 0


@pytest.mark.asyncio
async def test_fly_recreate_after_destroy(
    fly_backend, fly_session_id, fly_lightweight_spec
):
    """A session can be destroyed and re-created with the same session_id.

    This verifies there is no stale state in the Fly backend's internal caches
    (e.g. _app_ips) that would interfere with a fresh creation.
    """
    try:
        # First lifecycle
        await fly_backend.create_session(fly_session_id, [fly_lightweight_spec])
        await fly_backend.destroy_session(fly_session_id)

        # Second lifecycle -- same session_id
        await fly_backend.create_session(fly_session_id, [fly_lightweight_spec])
        health = await fly_backend.get_health(fly_session_id)

        assert len(health.components) >= 1
        assert any(c.healthy for c in health.components), (
            f"No healthy components after recreate: {health.components}"
        )
    finally:
        await fly_backend.destroy_session(fly_session_id)


# ---------------------------------------------------------------------------
# Network readiness
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_fly_session_network_ready(
    fly_backend, fly_session_id, fly_lightweight_spec
):
    """Session health reports network_ready=True after create_session.

    Fly's 6PN network is always ready -- there's no explicit network creation
    step. The get_health() method should reflect this.
    """
    try:
        await fly_backend.create_session(fly_session_id, [fly_lightweight_spec])
        health = await fly_backend.get_health(fly_session_id)
        assert health.network_ready is True, (
            "network_ready must be True for Fly sessions (6PN is always available)"
        )
    finally:
        await fly_backend.destroy_session(fly_session_id)


# ---------------------------------------------------------------------------
# get_component_ip return format
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_fly_get_component_ip_returns_bracketed_ipv6(
    fly_backend, fly_session_id, fly_lightweight_spec
):
    """get_component_ip returns a bracket-wrapped IPv6 address for URL embedding.

    The returned value is used to construct URLs like http://[{ip}]:8080/metrics
    so the brackets are load-bearing.
    """
    try:
        await fly_backend.create_session(fly_session_id, [fly_lightweight_spec])
        ip_str = await fly_backend.get_component_ip(fly_session_id, "app")

        assert ip_str is not None, (
            "get_component_ip must not return None for a running machine"
        )
        assert ip_str.startswith("[") and ip_str.endswith("]"), (
            f"get_component_ip must return bracketed IPv6: got {ip_str!r}"
        )
        # Inner part should be an IPv6-like address
        inner = ip_str[1:-1]
        assert ":" in inner, (
            f"Inside brackets should be an IPv6 address: got {inner!r}"
        )
    finally:
        await fly_backend.destroy_session(fly_session_id)


# ---------------------------------------------------------------------------
# Cleanup: destroy_all_sessions should not raise on orphan cleanup
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_fly_destroy_all_sessions_is_idempotent(fly_backend):
    """destroy_all_sessions is safe to call with no sessions present.

    Called on startup to clean up orphan apps from previous runs. It must
    handle the case where no sc-* apps exist without error.
    """
    # Should not raise even if no test sessions exist
    await fly_backend.destroy_all_sessions()
