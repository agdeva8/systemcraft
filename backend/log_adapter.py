"""
log_adapter.py — Parses raw bytes from backend.stream_logs() into structured
{ts, t, level, service} dicts for the SSE log stream.

Both Docker and Fly backends yield raw stdout/stderr bytes. This adapter
splits lines, guesses log level, and wraps with timestamp.
"""

import re
import time
from typing import AsyncIterator

_LEVEL_PATTERN = re.compile(r"\b(ERROR|WARN(?:ING)?|INFO|DEBUG|TRACE|FATAL|CRITICAL)\b", re.IGNORECASE)

_LOG_TS_PATTERN = re.compile(
    r"^(\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?)"
)

# Lines matching any of these patterns are treated as noise and skipped.
# Prevents uvicorn access logs from metrics/health polling flooding the log view.
_NOISE_PATTERNS = [
    re.compile(r'GET /metrics'),
    re.compile(r'GET /health'),
]

_SERVICE_KEYWORDS = {
    "postgres": ["postgres", "pg_", "psql", "db_"],
    "redis": ["redis"],
    "app": ["gunicorn", "uvicorn", "fastapi", "app_"],
}


def _detect_level(line: str) -> str:
    m = _LEVEL_PATTERN.search(line)
    if m:
        raw = m.group(1).upper()
        return {"WARN": "WARN", "WARNING": "WARN"}.get(raw, raw)
    return "INFO"


def _detect_service(line: str) -> str:
    lower = line.lower()
    for service, keywords in _SERVICE_KEYWORDS.items():
        for kw in keywords:
            if kw in lower:
                return service
    return "app"


def _extract_ts(line: str) -> float:
    m = _LOG_TS_PATTERN.match(line)
    if m:
        try:
            from datetime import datetime

            dt_str = m.group(1)
            if dt_str.endswith("Z"):
                dt_str = dt_str[:-1]
            if "+" in dt_str or "-" in dt_str[10:]:
                dt_str = dt_str[:19]
            dt = datetime.strptime(dt_str[:19], "%Y-%m-%dT%H:%M:%S")
            return dt.timestamp()
        except (ValueError, IndexError):
            pass
    return time.time()


async def parse_log_stream(
    stream: AsyncIterator[bytes],
    default_service: str = "app",
) -> AsyncIterator[dict]:
    """Read raw bytes from a backend log stream, yield structured log entries.

    Yields dicts with keys: ts (float), t (str), level (str), service (str).
    """
    buf = b""
    async for chunk in stream:
        if not chunk:
            continue
        buf += chunk
        while b"\n" in buf:
            line, buf = buf.split(b"\n", 1)
            raw = line.decode("utf-8", errors="replace").strip()
            if not raw:
                continue
            # Skip noise (metrics/health poll lines, etc.)
            if any(p.search(raw) for p in _NOISE_PATTERNS):
                continue
            yield {
                "ts": _extract_ts(raw),
                "t": raw,
                "level": _detect_level(raw),
                "service": _detect_service(raw) or default_service,
            }
    # Flush remaining
    if buf:
        raw = buf.decode("utf-8", errors="replace").strip()
        if raw:
            # Skip noise (metrics/health poll lines, etc.)
            if any(p.search(raw) for p in _NOISE_PATTERNS):
                return
            yield {
                "ts": _extract_ts(raw),
                "t": raw,
                "level": _detect_level(raw),
                "service": _detect_service(raw) or default_service,
            }
