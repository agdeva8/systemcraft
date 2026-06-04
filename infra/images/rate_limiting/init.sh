#!/bin/bash
set -e

# ── Redis config ──────────────────────────────────────────────────────────────
cat > /etc/redis/redis.conf <<EOFREDIS
port 6379
bind 0.0.0.0
maxmemory ${REDIS_MAXMEMORY:-64mb}
maxmemory-policy ${REDIS_MAXMEMORY_POLICY:-noeviction}
loglevel notice
EOFREDIS

# ── App environment ───────────────────────────────────────────────────────────
# Remove stale env conf from older image builds
rm -f /etc/supervisor/conf.d/app_env.conf

cat > /etc/app_env <<EOFENV
export RATE_LIMITER="${RATE_LIMITER:-noop}"
export REDIS_URL="${REDIS_URL:-redis://localhost:6379}"
export TOKEN_BUCKET_SIZE="${TOKEN_BUCKET_SIZE:-50}"
export TOKEN_BUCKET_WINDOW_S="${TOKEN_BUCKET_WINDOW_S:-1}"
export SLIDING_WINDOW_SIZE="${SLIDING_WINDOW_SIZE:-100}"
export SLIDING_WINDOW_MS="${SLIDING_WINDOW_MS:-1000}"
export BACKEND_LATENCY_MS="${BACKEND_LATENCY_MS:-100}"
export LOG_SAMPLE_RATE="${LOG_SAMPLE_RATE:-1}"
export REDIS_MAXMEMORY="${REDIS_MAXMEMORY:-64mb}"
EOFENV
chmod 644 /etc/app_env

# ── Generate supervisor program configs ───────────────────────────────────────

# Redis — always enabled (required for rate limiting)
cat > /etc/supervisor/conf.d/redis.conf <<EOFREDSUP
[program:redis]
command=redis-server /etc/redis/redis.conf
user=root
autostart=true
autorestart=true
priority=10
startretries=5
stopasgroup=true
killasgroup=true
stdout_logfile=/var/log/supervisor/redis.log
stderr_logfile=/var/log/supervisor/redis.log
EOFREDSUP

# App — priority=30 (sources /etc/app_env for reliable env injection)
cat > /etc/supervisor/conf.d/app.conf <<EOFAPPSUP
[program:app]
command=/bin/bash -c ". /etc/app_env && exec uvicorn main:app --host 0.0.0.0 --port 8080"
user=root
autostart=true
autorestart=true
priority=30
startretries=3
stopasgroup=true
killasgroup=true
stdout_logfile=/var/log/supervisor/app.log
stderr_logfile=/var/log/supervisor/app.log
EOFAPPSUP

# ── PTY bridge for interactive terminals ──────────────────────────────────────
cat > /etc/supervisor/conf.d/term_service.conf <<'EOFTERM'
[program:term_service]
command=python3 /term_service.py
user=root
autostart=true
autorestart=true
priority=5
startretries=5
stopasgroup=true
killasgroup=true
stdout_logfile=/var/log/supervisor/term_service.log
stderr_logfile=/var/log/supervisor/term_service.log
EOFTERM

# ── Start supervisord ─────────────────────────────────────────────────────────
exec supervisord -c /etc/supervisor/supervisord.conf -n
