# CLAUDE.md

Guidance for Claude Code when working in this repo.

## What This Is

SystemCraft is a distributed systems concept trainer. Real Docker infrastructure starts broken. Users diagnose failure through a Socratic loop (Claude Opus), apply a fix, and hit the next failure. The vehicle (URL shortener, Pastebin, etc.) is incidental — the concepts are the point.

All 8 scenarios are built and deployed.

## Project Layout

```
backend/              FastAPI app — deployed to Fly.io (systemcraft-api)
  main.py             All API routes
  session_manager.py  Session lifecycle, state transitions, TTL cleanup
  catalog_data.py     Source of truth for all concepts, scenarios, shelves, technologies
  metrics_collector.py  Polls container internals via exec; serves SSE stream
  session_backend.py  SessionBackend protocol (docker | fly)
  backends/
    docker_backend.py   Docker Engine REST API (local dev)
    fly_backend.py      Fly Machines API (production)
  auth.py             Supabase magic-link auth + JWT verification
  persistence.py      SQLite (dev) / Supabase Postgres (prod)
  cassandra_parser.py / elasticsearch_parser.py  Datastore internals parsers
  fly.toml            Fly.io app config for API server

systemcraftUI-v3/     React + Vite frontend — deployed to Vercel
  src/
    App.jsx           Router: / (Landing), /concept/:slug, /scenario/:name, /scorecard
    data.js           Frontend copy of catalog_data.py (keep in sync manually)
    components/       Landing, Session, ConceptBootPage, Scorecard, ThemeToggle
    panels/           AiPanel, TerminalPanel, CodePanel, DiagramPanel, GuidePanel,
                      LoadConsolePanel, LogsPanel, TutorPanel
    lib/api.js        All fetch calls to backend
    lib/guides.js     Per-scenario/state hands-on guide content (verified commands)
  vercel.json         SPA rewrite config

infra/
  scenarios/          One dir per scenario, one subdir per state
    url_shortener/    state0_baseline, state1_cache, state2_thundering_herd, state3_hotkey
    write_scaling/    state0_baseline, state1_async_queue, state2_lsm_compaction
    fan_out/          state0_baseline, state1_fan_out_read, state2_write_amplification
    rate_limiting/    state0_baseline, state1_token_bucket, state2_sliding_window
    blob_store/       state0_baseline, state1_presigned_url, state2_cdn_cache
    stream_proc/      state0_baseline, state1_kafka, state2_at_least_once, state3_consumer_lag
    search/           state0_baseline, state1_inverted_index, state2_index_refresh_lag
    consistency/      state0_baseline, state1_two_phase_commit, state2_saga_pattern
  images/             Per-component Dockerfiles (postgres, redis, kafka, cassandra, ...)
  component_registry.json  Defines addable components per scenario state
  shared/             Shared postgres/redis base images

llm/
  socratic_system_prompt.txt  Claude Opus system prompt (one question, never explains)
  state_graph.json            State machine definition

knowledge-base/md/    Study material (markdown). Not served in-app — reference only.

e2e/                  Playwright integration tests
scripts/
  push-fly-images.sh  Build + push per-component images to Fly registry
  build-images.sh     Local image build
```

## Tech Stack

| Layer | Technology |
|-------|-----------|
| Frontend | React 18 + Vite + Tailwind CSS |
| Backend | FastAPI (Python 3.11) |
| Session infra (local) | Docker Engine REST API (no Docker SDK, no Compose) |
| Session infra (prod) | Fly Machines API (Firecracker microVMs) |
| LLM | Claude Opus via `ANTHROPIC_API_KEY` |
| Auth | Supabase magic-link + JWT |
| Persistence | SQLite (dev) / Supabase Postgres (prod) |
| Metrics | SSE stream — backend execs into containers, streams JSON every 2s |
| Terminal | WebSocket — backend execs into containers, raw PTY |

**No Prometheus. No Docker Compose runtime. No local LLM.**

## Concept Catalog

`backend/catalog_data.py` is the single source of truth. It exports `SHELVES`, `SCENARIOS`, `TECHNOLOGIES`, and `ALL_CONCEPTS`. The frontend (`systemcraftUI-v3/src/data.js`) is a manual copy — keep in sync when either changes.

`knowledge-base/concept_catalog.json` is outdated; ignore it. Concept routing uses `catalog_data.py`.

Enabled concepts (18 live, rest "coming soon"):
- **Caching**: cache-aside, thundering-herd, hot-key
- **Writes**: async-queues, lsm-tree, fan-out-on-write
- **Rate limiting**: token-bucket, sliding-window
- **Stream**: kafka-partitions, at-least-once-delivery, offset-management (consumer lag)
- **Search**: inverted-index, relevance-scoring
- **Consistency**: two-phase-commit, saga-pattern
- **Storage**: presigned-urls, multipart-upload

## Session Model

`SESSION_BACKEND` env var selects the backend: `docker` (default, local) or `fly` (prod).

**Docker backend**: creates a bridge network per session (`sc_<id>`), one container per component. Components resolve each other by DNS alias on the shared network. No Compose — Docker Engine REST API via httpx over Unix socket.

**Fly backend**: one Fly app per session (`sc-<session_id>`), one Fly Machine per component. Machines communicate over 6PN (IPv6 private network) at `<component>.sc-<session_id>.internal`.

Session lifecycle (env-tunable, defaults below):
- Hard TTL `SESSION_TTL_MINUTES` (default **20 min**) → destroy.
- WS disconnect > `SUSPEND_IDLE_SECONDS` (default **180s = 3 min**) → suspend machines via Fly Machines API (`POST /machines/<id>/suspend`). State preserved, no compute billing.
- WS reconnect → `ensure_resumed` → `POST /machines/<id>/start`, blocks ~30s until healthy.
- WS disconnect > `DESTROY_AFTER_DISCONNECT_SECONDS` (default **600s = 10 min**) → destroy.
- Cleanup loop runs every `CLEANUP_INTERVAL_SECONDS` (default 15s).
- Docker dev backend treats suspend/resume as no-op (local containers cost nothing).

## Data Flow

```
Browser
  ├─ SSE  GET /api/session/{id}/metrics        → 2s tick, metrics_collector polls containers
  ├─ SSE  GET /api/session/{id}/boot           → progress events during session boot
  ├─ SSE  GET /api/session/{id}/logs           → live log tail with grep
  ├─ WS   /api/session/{id}/terminal/{svc}     → PTY exec in container
  ├─ WS   /api/session/{id}/heartbeat          → keep-alive; reconnect auto-resumes suspended machines
  ├─ POST /api/session/{id}/diagnose           → Claude Opus Socratic response
  ├─ POST /api/session/{id}/assist             → streaming Claude assist (non-Socratic)
  ├─ POST /api/session/{id}/traffic            → set virtual_users (k6 inside app container)
  ├─ POST /api/session/{id}/state              → state transition (tears down + reboots)
  ├─ POST /api/session/{id}/component          → add an addable component (e.g. redis)
  ├─ DEL  /api/session/{id}/component/{name}  → remove a component
  ├─ POST /api/session/{id}/config             → write file into container + hot-reload
  ├─ GET  /api/session/{id}/codefile/{path}    → read source file from app container
  ├─ GET  /api/session/{id}/cheatsheet/{svc}   → relevant commands for current tab+state
  └─ GET  /api/session/{id}/internals/{store}  → postgres/redis/kafka/cassandra/elasticsearch
```

## Key Commands

```bash
# Local dev — backend
cd backend && uvicorn main:app --reload --port 8001

# Local dev — frontend
cd systemcraftUI-v3 && npm run dev

# Backend tests
cd backend && pytest tests/

# Build + push scenario images to Fly registry (run from project root)
scripts/push-fly-images.sh

# Deploy backend to Fly
flyctl deploy --config backend/fly.toml --dockerfile backend/Dockerfile --app systemcraft-api

# Check backend health
curl https://systemcraft-api.fly.dev/health

# Fly logs
flyctl logs --app systemcraft-api

# Kill all local session containers
make clean
```

## Deployment

| Component | Platform | Config |
|-----------|----------|--------|
| Backend API | Fly.io (`systemcraft-api`) | `backend/fly.toml` |
| Frontend | Vercel (auto-deploy on push to main) | `systemcraftUI-v3/vercel.json` |
| Scenario images | Fly registry (`registry.fly.io/systemcraft-api:<name>-latest`) | `scripts/push-fly-images.sh` |

**Required Fly secrets on `systemcraft-api`:**

| Secret | Notes |
|--------|-------|
| `SESSION_BACKEND` | `fly` |
| `FLY_API_TOKEN` | Org-level token: `fly tokens create org -x 8760h` |
| `FLY_IMAGE_BASE` | `registry.fly.io/systemcraft-api` |
| `FLY_ORG` | `personal` |
| `FLY_REGION` | `iad` |
| `ANTHROPIC_API_KEY` | For `/diagnose` and `/assist` |
| `SUPABASE_URL` | Supabase project URL |
| `SUPABASE_ANON_KEY` | For auth |
| `SUPABASE_JWT_SECRET` | For JWT verification |
| `SUPABASE_SERVICE_ROLE_KEY` | For persistence (Postgres) |

**Fly gotchas:**
- Must stay at 1 machine (sessions are in-memory): `flyctl scale count 1 --app systemcraft-api`
- Images must be built `--platform linux/amd64` (Fly is amd64, Mac is arm64)
- Build context must be project root, not `backend/` (Dockerfile copies `infra/`)
- Docker login to Fly registry: `TOKEN=$(flyctl auth token 2>/dev/null | grep -v deprecated | head -1) && echo "$TOKEN" | docker login registry.fly.io -u x --password-stdin`
- 6PN uses IPv6 — terminal service binds to `::` not `0.0.0.0`

## Failure Engineering Principle

Engineer failure modes, don't discover them empirically. Work backwards from the desired failure to exact resource constraints. Each state has a `failure_spec.json` in its infra dir — check this before and after any infra change.

Example: `url_shortener/state0_baseline` sets `max_connections=100` with `DB_POOL_SIZE=95` so connection exhaustion (not CPU) triggers at ~3,000 req/s.

## Socratic Loop

`POST /api/session/{id}/diagnose` calls Claude Opus with `llm/socratic_system_prompt.txt`. The prompt enforces:
- One question per response, never an explanation
- Max 3 sentences
- Cite specific metric values from context
- Hints toward internals windows, not answers

## When to Escalate

1. Docker not running or Fly API unreachable
2. `ANTHROPIC_API_KEY` missing or returning errors
3. Failure spec mismatch after 3 verification runs (infra bug, not code bug)
4. Product/UX decision not answerable from the codebase
