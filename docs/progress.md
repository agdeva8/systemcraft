# Progress

Last updated: May 2026. Update this file when something meaningful lands or changes.

---

## Current State

The POC for `url_shortener` is partially playable end-to-end. All 4 Docker Compose states exist and the core UI components are built. Some wiring is incomplete (metrics accuracy, terminal WebSocket integration is partial, concept-first navigation not yet implemented).

---

## What Is Built

### Infrastructure

| Component | Status | Notes |
|---|---|---|
| `url_shortener` — all 4 states | ✅ Done | `state0_baseline`, `state1_cache`, `state2_thundering_herd`, `state3_hotkey` |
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
| `session_manager.py` | ✅ Built | Docker Compose lifecycle management |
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
- **State transition during session** — Hot-swap (POST `/session/{id}/state`) boots the new Compose project, but the frontend transition (loading state, diagram update) needs a UX pass.

---

## What Is Next (Ordered by Priority)

1. **Fix metrics accuracy** — run `url_shortener/state0_baseline`, drive traffic with k6, compare SSE values to `pg_stat_activity` and `redis-cli INFO` directly. Fix any Prometheus scrape or parsing bugs.
2. **Wire terminal WebSocket end-to-end** — verify `docker exec` proxy works for `psql` and `redis-cli` tabs in a live session.
3. **Build concept-first route** — `/concept/[slug]` reads `concept_catalog.json`, calls `POST /session/create` with `boot_state`, renders simulator + KB sidebar.
4. **Build KB sidebar** — renders markdown from `knowledge-base/md/` alongside the simulator. Opens automatically on concept-first entry.
5. **Full scenario run-through** — 10 end-to-end sessions on `url_shortener`, verify all failure specs match the checklist in `CLAUDE.md`.
6. **Tune Socratic prompt** — run 20+ inputs through it, verify all 4 constraints hold (one question, max 3 sentences, references specific metrics, no explanations).
7. **Build remaining 7 scenarios** — one at a time, each with Docker Compose states + k6 scripts + failure specs. See build order in `CLAUDE.md`.
8. **Backend internals parsers** — Cassandra, Kafka, Elasticsearch (needed for scenarios 2, 6, 7).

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
