"""
test_session_backend_contract.py — Contract test suite for SessionBackend.

Parametrized over backend implementations. Adding a future K8sBackend is:
  append "k8s" to the BACKEND_IDS list, make the fixture return it, done.

Each test validates a single invariant from the SessionBackend Protocol.
Both DockerBackend and FlyBackend must pass all tests.

Run:
  pytest backend/tests/test_session_backend_contract.py -v
  SESSION_BACKEND=docker pytest backend/tests/test_session_backend_contract.py -v

The Fly backend requires FLY_API_TOKEN and a staging org set.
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
