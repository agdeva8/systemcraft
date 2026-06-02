"""Test that the 5 kafka control routes are registered on the FastAPI app."""

import pytest
from main import app


# ── Route registration checks ──────────────────────────────────────────────────

def test_kafka_consumers_route_registered():
    """POST /api/session/{session_id}/kafka/consumers exists."""
    routes = {r.path for r in app.routes if hasattr(r, 'path')}
    assert "/api/session/{session_id}/kafka/consumers" in routes

def test_kafka_consumers_kill_route_registered():
    """POST /api/session/{session_id}/kafka/consumers/kill exists."""
    routes = {r.path for r in app.routes if hasattr(r, 'path')}
    assert "/api/session/{session_id}/kafka/consumers/kill" in routes

def test_kafka_partitions_route_registered():
    """POST /api/session/{session_id}/kafka/partitions exists."""
    routes = {r.path for r in app.routes if hasattr(r, 'path')}
    assert "/api/session/{session_id}/kafka/partitions" in routes

def test_kafka_pubsub_route_registered():
    """POST /api/session/{session_id}/kafka/pubsub exists."""
    routes = {r.path for r in app.routes if hasattr(r, 'path')}
    assert "/api/session/{session_id}/kafka/pubsub" in routes

def test_kafka_state_route_registered():
    """GET /api/session/{session_id}/kafka/state exists."""
    routes = {r.path for r in app.routes if hasattr(r, 'path')}
    assert "/api/session/{session_id}/kafka/state" in routes


# ── Method checks ──────────────────────────────────────────────────────────────

def test_kafka_consumers_is_post():
    """POST /api/session/{session_id}/kafka/consumers uses POST method."""
    for r in app.routes:
        if hasattr(r, 'path') and r.path == "/api/session/{session_id}/kafka/consumers":
            assert "POST" in r.methods
            break
    else:
        pytest.fail("route not found")

def test_kafka_consumers_kill_is_post():
    """POST /api/session/{session_id}/kafka/consumers/kill uses POST method."""
    for r in app.routes:
        if hasattr(r, 'path') and r.path == "/api/session/{session_id}/kafka/consumers/kill":
            assert "POST" in r.methods
            break
    else:
        pytest.fail("route not found")

def test_kafka_state_is_get():
    """GET /api/session/{session_id}/kafka/state uses GET method."""
    for r in app.routes:
        if hasattr(r, 'path') and r.path == "/api/session/{session_id}/kafka/state":
            assert "GET" in r.methods
            break
    else:
        pytest.fail("route not found")


# ── Scenario gating: error-path defaults without a live app ────────────────────

@pytest.mark.anyio
async def test_kafka_state_default_on_no_session():
    """GET /api/session/{session_id}/kafka/state returns safe default when no session exists."""
    from httpx import ASGITransport, AsyncClient
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        resp = await client.get("/api/session/nonexistent/kafka/state")
        assert resp.status_code == 200
        data = resp.json()
        assert data["partitions"] == []
        assert data["analytics"]["members"] == 0
        assert data["analytics"]["lag"] == 0
        assert data["pubsub"]["enabled"] is False
        assert data["pubsub"]["members"] == 0
        assert data["pubsub"]["lag"] == 0
        assert data["pubsub"]["consumed"] == 0

@pytest.mark.anyio
async def test_kafka_consumers_default_on_no_session():
    """POST /api/session/{session_id}/kafka/consumers returns count=null when no session exists."""
    from httpx import ASGITransport, AsyncClient
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        resp = await client.post("/api/session/nonexistent/kafka/consumers", json={"count": 3})
        assert resp.status_code == 200
        data = resp.json()
        assert data == {"count": None}

@pytest.mark.anyio
async def test_kafka_consumers_kill_default_on_no_session():
    """POST /api/session/{session_id}/kafka/consumers/kill returns count=null when no session exists."""
    from httpx import ASGITransport, AsyncClient
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        resp = await client.post("/api/session/nonexistent/kafka/consumers/kill")
        assert resp.status_code == 200
        data = resp.json()
        assert data == {"count": None}

@pytest.mark.anyio
async def test_kafka_partitions_default_on_no_session():
    """POST /api/session/{session_id}/kafka/partitions returns partitions=null when no session exists."""
    from httpx import ASGITransport, AsyncClient
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        resp = await client.post("/api/session/nonexistent/kafka/partitions", json={"count": 5})
        assert resp.status_code == 200
        data = resp.json()
        assert data == {"partitions": None}

@pytest.mark.anyio
async def test_kafka_pubsub_default_on_no_session():
    """POST /api/session/{session_id}/kafka/pubsub returns enabled=false when no session exists."""
    from httpx import ASGITransport, AsyncClient
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        resp = await client.post("/api/session/nonexistent/kafka/pubsub", json={"enabled": True})
        assert resp.status_code == 200
        data = resp.json()
        assert data == {"enabled": False}
