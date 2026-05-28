"""
persistence.py — Session persistence abstraction.

Production: Supabase Postgres via REST API + service_role key.
Development: SQLite at backend/systemcraft.db.

Switches automatically based on SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY env vars.
"""

import json
import logging
import os
import time
from datetime import datetime
from pathlib import Path
from typing import Optional

import aiosqlite
import httpx

logger = logging.getLogger(__name__)

SUPABASE_URL = os.getenv("SUPABASE_URL", "")
SUPABASE_SERVICE_ROLE_KEY = os.getenv("SUPABASE_SERVICE_ROLE_KEY", "")
DB_PATH = Path(__file__).parent / "systemcraft.db"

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
# SQLite persistence (dev fallback)
# ---------------------------------------------------------------------------


def _row_to_session(row, description) -> dict:
    """Convert an aiosqlite.Row to a session dict with running_components parsed from JSON."""
    d = dict(row)
    if isinstance(d.get("running_components"), str):
        try:
            d["running_components"] = json.loads(d["running_components"])
        except (json.JSONDecodeError, TypeError):
            d["running_components"] = []
    return d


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
    if not label:
        stamp = datetime.now().strftime("%b %d %H:%M")
        base = concept_slug or scenario or "session"
        label = f"{base} · {stamp}"
    entry = {
        "saved_id": saved_id,
        "label": label,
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

    # SQLite fallback
    async with aiosqlite.connect(DB_PATH) as db:
        running_json = json.dumps(running_components or [])
        await db.execute(
            """INSERT OR REPLACE INTO saved_sessions
               (saved_id, label, session_id, scenario, state, concept_slug, running_components, display_vus, user_tag, saved_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
            (entry["saved_id"], entry["label"], session_id, scenario, state, concept_slug,
             running_json, display_vus, user_tag, entry["saved_at"]),
        )
        await db.commit()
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

    # SQLite fallback
    async with aiosqlite.connect(DB_PATH) as db:
        db.row_factory = aiosqlite.Row
        cutoff = int(time.time()) - SAVED_TTL_SECONDS
        cursor = await db.execute(
            "SELECT * FROM saved_sessions WHERE user_tag=? AND saved_at > ? ORDER BY saved_at DESC LIMIT ?",
            (user_tag, cutoff, MAX_SAVED_PER_USER),
        )
        rows = await cursor.fetchall()
        return [_row_to_session(r, cursor.description) for r in rows]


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

    # SQLite fallback
    async with aiosqlite.connect(DB_PATH) as db:
        db.row_factory = aiosqlite.Row
        cursor = await db.execute(
            "SELECT * FROM saved_sessions WHERE user_tag=? AND concept_slug=? ORDER BY saved_at DESC LIMIT 1",
            (user_tag, concept_slug),
        )
        row = await cursor.fetchone()
        return _row_to_session(row, cursor.description) if row else None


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

    # SQLite fallback
    async with aiosqlite.connect(DB_PATH) as db:
        db.row_factory = aiosqlite.Row
        cursor = await db.execute(
            "SELECT * FROM saved_sessions WHERE session_id=? LIMIT 1",
            (session_id,),
        )
        row = await cursor.fetchone()
        return _row_to_session(row, cursor.description) if row else None


async def find_saved_by_saved_id(saved_id: str) -> Optional[dict]:
    """Find a saved session by its saved_id (primary key)."""
    if _pg_enabled:
        async with _pg_client() as client:
            resp = await client.get(
                "/saved_sessions",
                params={
                    "saved_id": f"eq.{saved_id}",
                    "limit": "1",
                },
            )
            if resp.status_code == 200:
                rows = resp.json()
                if rows:
                    return rows[0]

    # SQLite fallback
    async with aiosqlite.connect(DB_PATH) as db:
        db.row_factory = aiosqlite.Row
        cursor = await db.execute(
            "SELECT * FROM saved_sessions WHERE saved_id=? LIMIT 1",
            (saved_id,),
        )
        row = await cursor.fetchone()
        return _row_to_session(row, cursor.description) if row else None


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

    # SQLite fallback
    async with aiosqlite.connect(DB_PATH) as db:
        await db.execute("DELETE FROM saved_sessions WHERE saved_id=?", (saved_id,))
        await db.commit()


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

    # SQLite fallback
    async with aiosqlite.connect(DB_PATH) as db:
        db.row_factory = aiosqlite.Row
        await db.execute("UPDATE saved_sessions SET label=? WHERE saved_id=?", (new_label, saved_id))
        await db.commit()
        cursor = await db.execute("SELECT * FROM saved_sessions WHERE saved_id=?", (saved_id,))
        row = await cursor.fetchone()
        return _row_to_session(row, cursor.description) if row else None


async def upsert_user(user_tag: str, username: str) -> dict:
    """Create or update a user record. Returns {user_tag, username, created_at}."""
    now = int(time.time())

    if _pg_enabled:
        async with _pg_client() as client:
            resp = await client.post(
                "/users",
                json={"user_tag": user_tag, "username": username, "created_at": now},
                headers={"Prefer": "resolution=merge-duplicates,return=representation"},
            )
            if resp.status_code in (200, 201):
                rows = resp.json()
                if rows:
                    return rows[0]

    # SQLite fallback
    async with aiosqlite.connect(DB_PATH) as db:
        db.row_factory = aiosqlite.Row
        await db.execute(
            """INSERT INTO users (user_tag, username, created_at) VALUES (?, ?, ?)
               ON CONFLICT(user_tag) DO UPDATE SET username = excluded.username""",
            (user_tag, username, now),
        )
        await db.commit()
        cursor = await db.execute(
            "SELECT user_tag, username, created_at FROM users WHERE user_tag=?", (user_tag,)
        )
        row = await cursor.fetchone()
        return dict(row) if row else {"user_tag": user_tag, "username": username, "created_at": now}


async def get_user(user_tag: str) -> Optional[dict]:
    """Look up a user by tag. Returns dict or None."""
    if _pg_enabled:
        async with _pg_client() as client:
            resp = await client.get(
                "/users",
                params={"user_tag": f"eq.{user_tag}", "limit": "1"},
            )
            if resp.status_code == 200:
                rows = resp.json()
                if rows:
                    return rows[0]

    # SQLite fallback
    async with aiosqlite.connect(DB_PATH) as db:
        db.row_factory = aiosqlite.Row
        cursor = await db.execute(
            "SELECT user_tag, username, created_at FROM users WHERE user_tag=?", (user_tag,)
        )
        row = await cursor.fetchone()
        return dict(row) if row else None


async def init_db() -> None:
    """Initialise SQLite schema and migrate JSON data. Also init Supabase if configured."""

    # ── SQLite: always initialise ──────────────────────────────────────────────
    async with aiosqlite.connect(DB_PATH) as db:
        await db.execute("""CREATE TABLE IF NOT EXISTS users (
            user_tag TEXT PRIMARY KEY,
            username TEXT NOT NULL,
            created_at INTEGER NOT NULL
        )""")
        await db.execute("""CREATE TABLE IF NOT EXISTS saved_sessions (
            saved_id TEXT PRIMARY KEY,
            label TEXT NOT NULL DEFAULT '',
            session_id TEXT NOT NULL,
            scenario TEXT NOT NULL DEFAULT '',
            state TEXT NOT NULL DEFAULT '',
            concept_slug TEXT NOT NULL DEFAULT '',
            running_components TEXT NOT NULL DEFAULT '[]',
            display_vus INTEGER NOT NULL DEFAULT 0,
            user_tag TEXT NOT NULL,
            saved_at INTEGER NOT NULL DEFAULT 0
        )""")
        await db.execute("CREATE INDEX IF NOT EXISTS idx_ss_user_tag ON saved_sessions(user_tag)")
        await db.execute("CREATE INDEX IF NOT EXISTS idx_ss_user_concept ON saved_sessions(user_tag, concept_slug)")
        await db.execute("CREATE INDEX IF NOT EXISTS idx_ss_session_id ON saved_sessions(session_id)")
        await db.commit()

        # Migrate existing saved_sessions.json → SQLite
        json_path = Path(__file__).parent / "saved_sessions.json"
        if json_path.exists():
            try:
                with open(json_path) as f:
                    old_data = json.load(f)
                migrated = 0
                for saved_id, entry in old_data.items():
                    running_json = json.dumps(entry.get("running_components", []))
                    await db.execute(
                        """INSERT OR IGNORE INTO saved_sessions
                           (saved_id, label, session_id, scenario, state, concept_slug,
                            running_components, display_vus, user_tag, saved_at)
                           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                        (
                            saved_id,
                            entry.get("label", ""),
                            entry.get("session_id", ""),
                            entry.get("scenario", ""),
                            entry.get("state", ""),
                            entry.get("concept_slug", ""),
                            running_json,
                            entry.get("display_vus", 0),
                            entry.get("user_tag", ""),
                            entry.get("saved_at", 0),
                        ),
                    )
                    migrated += 1
                await db.commit()
                if migrated:
                    logger.info("Migrated %d sessions from saved_sessions.json to SQLite", migrated)
            except Exception as e:
                logger.warning("JSON migration skipped: %s", e)

    # ── Supabase: init if configured (unchanged) ───────────────────────────────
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
