# Progress

Last updated: May 2026. Update this file when something meaningful lands or changes.

---

## Current State

The POC for `url_shortener` is partially playable end-to-end. The core UI components are built. Some wiring is incomplete (metrics accuracy, terminal WebSocket integration is partial, concept-first navigation not yet implemented).

**Architecture decision (May 2026):** Production will run on Fly Machines API (Firecracker microVMs) instead of Docker Compose stack teardown. Each session component (Postgres, Redis, etc.) is an individual machine on a private session network. State transitions are delta operations — boot or replace one machine at a time, no full-stack teardown. `session_manager.py` needs a full rewrite to implement this. Local dev uses Docker SDK with the same interface. See `design-decisions.md` for full rationale.

---

## What Is Built

### Infrastructure

| Component | Status | Notes |
|---|---|---|
| `infra/component_registry.json` | ❌ Not started | Defines every addable component: image, limits, app env key, `opens_file` |
| `url_shortener` — failure_spec.json (4 states) | ⚠️ Needs migration | Docker Compose files exist but must be converted to `failure_spec.json` with `running`/`addable`/`required_to_advance`/`machine_config` |
| `url_shortener` — app code (env-activated modules) | ❌ Not started | App must be rewritten with `integrations/cache.py` pattern — env-activated, no hardcoded Redis assumption |
| `write_scaling` | ❌ Not started | |
| `fan_out` | ❌ Not started | |
| `rate_limiting` | ❌ Not started | |
| `blob_store` | ❌ Not started | |
| `stream_proc` | ❌ Not started | |
| `search` | ❌ Not started | |
| `consistency` | ❌ Not started | |

### Backend (`backend/`)

| File | Status | Notes |
|---|---|---|
| `main.py` | ✅ Built | FastAPI app, routes wired to contract.json |
| `session_manager.py` | ⚠️ Needs rewrite | Currently uses Docker Compose stack teardown. Must be rewritten as component-level delta operations with dual-backend (Docker SDK for local, Fly Machines API for prod). See `agent-context.md` for target interface. |
| `metrics_collector.py` | ✅ Built | Prometheus scrape + SSE stream |
| `catalog_data.py` | ✅ Built | Concept catalog data layer |
| `internals/` (Postgres, Redis) | ✅ Built | `pg_stat_activity`, `redis-cli INFO` parsers |
| `internals/` (Cassandra, Kafka, Elasticsearch) | ❌ Not started | Needed for scenarios 2–8 |

### Frontend (`systemcraftUI/`)

| Component | Status | Notes |
|---|---|---|
| `Landing.jsx` | ✅ Built | Landing page |
| `Session.jsx` | ✅ Built | Main simulator session container |
| `DiagramPanel.jsx` | ✅ Built | React Flow architecture diagram |
| `CodePanel.jsx` | ✅ Built | Monaco editor, TODO navigation, Apply button |
| `TerminalPanel.jsx` | ⚠️ Partial | xterm.js renders, WebSocket terminal proxy needs work |
| `AiPanel.jsx` | ✅ Built | Socratic chat loop UI |
| `TutorPanel.jsx` | ✅ Built | Tutor/hint panel |
| `Scorecard.jsx` | ✅ Built | Post-tier scorecard |
| `FloatingWrapper.jsx` | ✅ Built | Floating panel wrapper |
| Concept catalog landing (`/`) | ⚠️ Partial | Landing exists, full concept grid not wired to catalog |
| Concept-first route (`/concept/[slug]`) | ❌ Not started | Reads catalog, boots mapped state, opens KB sidebar |
| KB sidebar | ❌ Not started | Renders markdown article alongside simulator |

### Contract & LLM

| Component | Status | Notes |
|---|---|---|
| `contract.json` | ✅ Done | Locked — do not change without discussion |
| `llm/socratic_system_prompt.txt` | ✅ Built | Tuned, but not yet run through the full 20-input verification suite |
| `llm/state_graph.json` | ✅ Built | State machine definition |
| Llama 3.1 intent classifier | ❌ Not started | Planned for routing before Opus; Opus handles everything currently |

### Knowledge Base

| Component | Status | Notes |
|---|---|---|
| `knowledge-base/md/` (66 markdown files) | ✅ Done | Clean markdown, LLM-ready |
| `knowledge-base/concept_catalog.json` | ✅ Done | 30+ concepts mapped to scenario + state + KB article |

---

## Known Issues

- **Metrics numbers feel wrong** — commit `a22f4f5` notes "numbers seems wrong." Prometheus scraping and the SSE payload need a verification pass against actual running containers to confirm values match what the Postgres/Redis internals windows show.
- **Terminal WebSocket** — `TerminalPanel.jsx` renders but the `docker exec` WebSocket proxy in `terminal_manager.py` may not be fully wired end-to-end. Needs a live test with a running session.
- **Concept-first navigation** — The `/concept/[slug]` route does not exist. Without it, the concept catalog on the landing page has nowhere to go.
- **KB sidebar** — Not yet built. Concept-first flow depends on it.
- **session_manager.py needs a full rewrite** — currently does full Docker Compose stack teardown per state transition. Must become delta operations (add/remove/replace individual component machines). Dual-backend: Docker SDK locally, Fly Machines API in prod. This is the prerequisite for everything else.

---

## What Is Next (Ordered by Priority)

1. **Rewrite `session_manager.py`** — implement `create_session`, `add_component` (with `addable` validation), `remove_component`, `replace_component`, `destroy_session`, `exec_in_component`. Dual-backend: `SESSION_BACKEND=docker` (Docker SDK) and `SESSION_BACKEND=fly` (Fly Machines API). See `agent-context.md` for full interface spec. This unblocks everything else.
2. **Write `infra/component_registry.json`** — entry per component (Redis, Kafka, Cassandra, etc.) with image, resource limits, `app_env_key`, `app_env_template`, `opens_file`.
3. **Migrate `url_shortener` infra** — convert 4 docker-compose.yml states to `failure_spec.json` with `running`/`addable`/`required_to_advance`/`machine_config`/`failure_thresholds`. Rewrite app code to use env-activated modules (`integrations/cache.py` pattern).
4. **Fix metrics accuracy** — run `url_shortener/state0_baseline` via new session manager, compare SSE values to raw Postgres/Redis. Fix Prometheus scrape or parsing bugs.
5. **Wire terminal WebSocket end-to-end** — verify `exec_in_component` works for `psql` and `redis-cli` in a live session.
6. **Build concept-first route** — `/concept/[slug]` reads `concept_catalog.json`, calls `POST /session/create` with `boot_state`, renders simulator + KB sidebar.
7. **Build KB sidebar** — renders markdown from `knowledge-base/md/` alongside the simulator.
8. **Full scenario run-through** — 10 end-to-end sessions on `url_shortener`, verify all failure specs hold.
9. **Tune Socratic prompt** — 20+ inputs, verify all 4 constraints hold.
10. **Build remaining 7 scenarios** — one at a time. See build order in `CLAUDE.md`.
11. **Backend internals parsers** — Cassandra, Kafka, Elasticsearch (needed for scenarios 2, 6, 7).

---

## Build Timeline (Original Plan)

From `systemcraft_build_plan.md`:

| Week | Goal |
|---|---|
| 1–2 | Environment, contract.json, url_shortener infra, backend core |
| 3–4 | Frontend scaffold, url_shortener fully playable end-to-end |
| 5–6 | Remaining 7 scenario infra |
| 7 | Backend parsers for Cassandra, Kafka, Elasticsearch |
| 8 | Integration testing, Socratic tuning, polish |

**Current position:** Between weeks 3–4. The POC core is built but not fully wired or verified.
