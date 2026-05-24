"""
persistence.py — Session persistence abstraction.

Production: Supabase Postgres via REST API + service_role key.
Development: JSON file at backend/saved_sessions.json.

Switches automatically based on SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY env vars.
"""

import json
import logging
import os
import time
from pathlib import Path
from typing import Optional

import httpx

logger = logging.getLogger(__name__)

SUPABASE_URL = os.getenv("SUPABASE_URL", "")
SUPABASE_SERVICE_ROLE_KEY = os.getenv("SUPABASE_SERVICE_ROLE_KEY", "")
SAVED_SESSIONS_PATH = Path(__file__).parent / "saved_sessions.json"

MAX_SAVED_PER_USER = 100
SAVED_TTL_SECONDS = 7 * 24 * 3600

_pg_enabled = bool(SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY)


def _pg_client() -> httpx.AsyncClient:
    return httpx.AsyncClient(
        base_url=f"{SUPABASE_URL}/rest/v1",
        headers={
            "apikey": SUPABASE_SERVICE_ROLE_KEY,
            "Authorization": f"Bearer {SUPABASE_SERVICE_ROLE_KEY}",
            "Content-Type": "application/json",
        },
        timeout=httpx.Timeout(10.0),
    )


# ---------------------------------------------------------------------------
# File-based persistence (dev fallback)
# ---------------------------------------------------------------------------


def _load_file() -> dict:
    if SAVED_SESSIONS_PATH.exists():
        try:
            with open(SAVED_SESSIONS_PATH) as f:
                return json.load(f)
        except (json.JSONDecodeError, OSError):
            return {}
    return {}


def _save_file(data: dict) -> None:
    with open(SAVED_SESSIONS_PATH, "w") as f:
        json.dump(data, f, indent=2, default=str)


# ---------------------------------------------------------------------------
# Persistence operations
# ---------------------------------------------------------------------------


async def save_session(
    session_id: str,
    user_tag: str,
    label: str = "",
    concept_slug: str = "",
    scenario: str = "",
    state: str = "",
    running_components: Optional[list] = None,
    display_vus: int = 0,
) -> dict:
    """Persist a session snapshot."""
    saved_id = f"save_{session_id[:8]}"
    entry = {
        "saved_id": saved_id,
        "label": label or f"Session {session_id[:8]}",
        "session_id": session_id,
        "scenario": scenario,
        "state": state,
        "concept_slug": concept_slug,
        "running_components": running_components or [],
        "display_vus": display_vus,
        "user_tag": user_tag,
        "saved_at": int(time.time()),
    }

    if _pg_enabled:
        async with _pg_client() as client:
            resp = await client.post(
                "/saved_sessions",
                json=entry,
                headers={"Prefer": "resolution=merge-duplicates"},
            )
            if resp.status_code not in (200, 201):
                logger.warning("Supabase save failed (%d): %s", resp.status_code, resp.text[:200])
                # Fall through to file save
            else:
                return entry

    # File fallback
    data = _load_file()
    data[saved_id] = entry
    _save_file(data)
    return entry


async def list_saved_sessions(user_tag: str) -> list[dict]:
    """List saved sessions for a user, sorted by most recent first."""
    if _pg_enabled:
        async with _pg_client() as client:
            resp = await client.get(
                "/saved_sessions",
                params={
                    "user_tag": f"eq.{user_tag}",
                    "order": "saved_at.desc",
                    "limit": str(MAX_SAVED_PER_USER),
                },
            )
            if resp.status_code == 200:
                return resp.json()
            logger.warning("Supabase list failed (%d)", resp.status_code)

    # File fallback
    now = time.time()
    data = _load_file()
    user_saves = [
        s for s in data.values()
        if s.get("user_tag") == user_tag and now - s.get("saved_at", 0) < SAVED_TTL_SECONDS
    ]
    user_saves.sort(key=lambda s: s.get("saved_at", 0), reverse=True)
    return user_saves


async def find_saved_by_concept(user_tag: str, concept_slug: str) -> Optional[dict]:
    """Find the most recent saved session for a user+concept."""
    if _pg_enabled:
        async with _pg_client() as client:
            resp = await client.get(
                "/saved_sessions",
                params={
                    "user_tag": f"eq.{user_tag}",
                    "concept_slug": f"eq.{concept_slug}",
                    "order": "saved_at.desc",
                    "limit": "1",
                },
            )
            if resp.status_code == 200:
                rows = resp.json()
                if rows:
                    return rows[0]

    # File fallback
    data = _load_file()
    matches = [
        s for s in data.values()
        if s.get("user_tag") == user_tag and s.get("concept_slug") == concept_slug
    ]
    if not matches:
        return None
    matches.sort(key=lambda s: s.get("saved_at", 0), reverse=True)
    return matches[0]


async def find_saved_by_session_id(session_id: str) -> Optional[dict]:
    """Find a saved session by its session_id."""
    if _pg_enabled:
        async with _pg_client() as client:
            resp = await client.get(
                "/saved_sessions",
                params={
                    "session_id": f"eq.{session_id}",
                    "limit": "1",
                },
            )
            if resp.status_code == 200:
                rows = resp.json()
                if rows:
                    return rows[0]

    # File fallback
    data = _load_file()
    for s in data.values():
        if s.get("session_id") == session_id:
            return s
    return None


async def delete_saved_session(saved_id: str) -> None:
    """Delete a saved session entry."""
    if _pg_enabled:
        async with _pg_client() as client:
            resp = await client.delete(
                "/saved_sessions",
                params={"saved_id": f"eq.{saved_id}"},
            )
            if resp.status_code not in (200, 204):
                logger.warning("Supabase delete failed (%d)", resp.status_code)

    # File fallback
    data = _load_file()
    data.pop(saved_id, None)
    _save_file(data)


async def rename_saved_session(saved_id: str, new_label: str) -> Optional[dict]:
    """Rename a saved session."""
    if _pg_enabled:
        async with _pg_client() as client:
            resp = await client.patch(
                "/saved_sessions",
                json={"label": new_label},
                params={"saved_id": f"eq.{saved_id}"},
                headers={"Prefer": "return=representation"},
            )
            if resp.status_code == 200:
                rows = resp.json()
                if rows:
                    return rows[0]

    # File fallback
    data = _load_file()
    entry = data.get(saved_id)
    if entry:
        entry["label"] = new_label
        _save_file(data)
    return entry


async def init_db() -> None:
    """Create the saved_sessions table if it doesn't exist (Supabase Postgres only)."""
    if not _pg_enabled:
        return

    sql = """
    CREATE TABLE IF NOT EXISTS saved_sessions (
        saved_id TEXT PRIMARY KEY,
        label TEXT NOT NULL DEFAULT '',
        session_id TEXT NOT NULL,
        scenario TEXT NOT NULL DEFAULT '',
        state TEXT NOT NULL DEFAULT '',
        concept_slug TEXT NOT NULL DEFAULT '',
        running_components JSONB DEFAULT '[]'::jsonb,
        display_vus INTEGER DEFAULT 0,
        user_tag TEXT NOT NULL,
        saved_at BIGINT NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS idx_saved_sessions_user_tag ON saved_sessions(user_tag);
    CREATE INDEX IF NOT EXISTS idx_saved_sessions_user_concept ON saved_sessions(user_tag, concept_slug);
    CREATE INDEX IF NOT EXISTS idx_saved_sessions_session_id ON saved_sessions(session_id);
    """

    async with httpx.AsyncClient(
        base_url=f"{SUPABASE_URL}/rest/v1",
        headers={
            "apikey": SUPABASE_SERVICE_ROLE_KEY,
            "Authorization": f"Bearer {SUPABASE_SERVICE_ROLE_KEY}",
            "Content-Type": "application/json",
        },
    ) as client:
        # Use the SQL endpoint via the management API
        mgmt_client = httpx.AsyncClient(
            base_url=SUPABASE_URL.replace(".supabase.co", ".supabase.co"),
            headers={
                "apikey": SUPABASE_SERVICE_ROLE_KEY,
                "Authorization": f"Bearer {SUPABASE_SERVICE_ROLE_KEY}",
            },
        )
        try:
            resp = await mgmt_client.post(
                f"{SUPABASE_URL}/rest/v1/rpc/exec_sql",
                json={"sql": sql},
            )
            if resp.status_code not in (200, 201, 204):
                logger.info("DB init skipped (status %d) — table may already exist", resp.status_code)
        except Exception as e:
            logger.info("DB init skipped (%s) — run schema.sql manually if needed", e)
        finally:
            await mgmt_client.aclose()
