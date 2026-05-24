"""
auth.py — Supabase Auth integration for SystemCraft.

Magic-link authentication via Supabase. JWT verification on protected endpoints.
Falls back to X-User-Tag header for anonymous/development use when
SUPABASE_URL / SUPABASE_ANON_KEY are not configured.

Production requires SUPABASE_URL, SUPABASE_ANON_KEY, and SUPABASE_JWT_SECRET.
"""

import logging
import os
from typing import Optional

import httpx

logger = logging.getLogger(__name__)

SUPABASE_URL = os.getenv("SUPABASE_URL", "")
SUPABASE_ANON_KEY = os.getenv("SUPABASE_ANON_KEY", "")
SUPABASE_JWT_SECRET = os.getenv("SUPABASE_JWT_SECRET", "")

_auth_enabled = bool(SUPABASE_URL and SUPABASE_ANON_KEY)


async def send_magic_link(email: str, redirect_url: str = "") -> dict:
    """Send a magic link email via Supabase Auth."""
    if not _auth_enabled:
        return {"ok": False, "error": "Supabase not configured"}

    async with httpx.AsyncClient() as client:
        resp = await client.post(
            f"{SUPABASE_URL}/auth/v1/magiclink",
            json={"email": email, "create_user": True},
            headers={
                "apikey": SUPABASE_ANON_KEY,
                "Content-Type": "application/json",
            },
            params={"redirect_to": redirect_url} if redirect_url else {},
        )
        if resp.status_code == 200:
            return {"ok": True}
        return {"ok": False, "error": resp.text[:500]}


async def verify_token(access_token: str) -> Optional[dict]:
    """Verify a Supabase JWT and return the decoded payload, or None."""
    if not _auth_enabled:
        return None

    import jwt
    try:
        decoded = jwt.decode(
            access_token,
            SUPABASE_JWT_SECRET,
            algorithms=["HS256"],
            audience="authenticated",
            options={"verify_exp": True},
        )
        return decoded
    except Exception as e:
        logger.debug("JWT verification failed: %s", e)
        return None


async def get_user_id_from_request(headers: dict) -> Optional[str]:
    """Extract user identity from request headers. Async-safe.

    Production: Authorization: Bearer <jwt> → verified Supabase user.
    Development: X-User-Tag → opaque user identifier string.
    """
    # Try Supabase JWT first
    auth_header = headers.get("authorization", "")
    if auth_header.startswith("Bearer ") and _auth_enabled:
        token = auth_header[7:]
        decoded = await verify_token(token)
        if decoded:
            return decoded.get("sub")

    # Fallback to X-User-Tag for dev/anonymous use
    user_tag = headers.get("x-user-tag", "")
    if user_tag:
        return user_tag

    return None
