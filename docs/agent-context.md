# Agent Context

This guide is written for AI agents (Claude or otherwise) picking up work on this repository cold. Read this before reading any code.

---

## What This Repo Is

SystemCraft is a distributed systems concept trainer. Real Docker infrastructure starts broken. Users diagnose failure through a Socratic loop (Claude Opus), apply a fix, and hit the next failure.

**The vehicle (URL shortener, Pastebin, etc.) does not matter. The concepts do.**

Read [vision.md](vision.md) if you need the product context. Read [design-decisions.md](design-decisions.md) before changing anything architectural.

---

## File Map

```
CLAUDE.md                   ← Read this first. Architecture, build order, failure specs.
contract.json               ← API contract. Locked. Do not change without discussion.
systemcraft_plan.md         ← Detailed build instructions. Step-by-step.
systemcraft_complete.md     ← Full product vision (long-form). Read for context only.
systemcraft_build_plan.md   ← Week-by-week timeline.

backend/
  main.py                   ← FastAPI app entry point. All routes.
  session_manager.py        ← Docker Compose lifecycle (create, state transition, destroy).
  metrics_collector.py      ← Prometheus scrape → SSE stream.
  catalog_data.py           ← Concept catalog data access.
  internals/                ← Per-datastore parsers (postgres, redis; cassandra/kafka/es missing).
  requirements.txt

systemcraftUI/
  src/
    App.jsx                 ← Route definitions + top-level layout.
    main.jsx                ← React entry point.
    components/
      Landing.jsx           ← Landing/concept catalog page.
      Session.jsx           ← Main simulator session wrapper.
      Scorecard.jsx         ← Post-tier scorecard.
      FloatingWrapper.jsx   ← Floating panel utility.
    panels/
      DiagramPanel.jsx      ← React Flow architecture diagram.
      CodePanel.jsx         ← Monaco editor, full file, Apply button.
      TerminalPanel.jsx     ← xterm.js tabbed terminal (WebSocket to docker exec).
      AiPanel.jsx           ← Socratic chat loop.
      TutorPanel.jsx        ← Hint/tutor panel.

infra/scenarios/
  url_shortener/            ← All 4 Docker Compose states (DONE).
    app/                    ← App source code that runs inside the container.
    state0_baseline/        ← docker-compose.yml, k6_script.js, failure_spec.json
    state1_cache/
    state2_thundering_herd/
    state3_hotkey/
  (write_scaling, fan_out, rate_limiting, blob_store, stream_proc, search, consistency — NOT YET BUILT)

knowledge-base/
  md/                       ← 66 clean markdown KB articles. Use these, not the HTML.
    core-concepts/
    deep-dives/
    patterns/
    problem-breakdowns/
  concept_catalog.json      ← concept slug → {kb_file, anchor, scenario, state, tier}

llm/
  socratic_system_prompt.txt ← System prompt for Claude Opus. Constraints are non-negotiable.
  state_graph.json           ← State machine definition.

docs/                       ← You are here.
```

---

## How to Run the Thing

```bash
# Prerequisites: Docker 24+ (Compose v2), Python 3.11+, Node 18+, k6, ANTHROPIC_API_KEY

# 1. Boot a scenario state (url_shortener state0 as example)
docker compose -p sc-dev \
  -f infra/scenarios/url_shortener/state0_baseline/docker-compose.yml \
  up -d --wait

# 2. Backend
cd backend && pip install -r requirements.txt
uvicorn main:app --reload

# 3. Frontend
cd systemcraftUI && npm install && npm run dev
# Opens at http://localhost:5173

# 4. Run load test (in a separate terminal)
k6 run infra/scenarios/url_shortener/state0_baseline/k6_script.js

# 5. Tear down
docker compose -p sc-dev down -v   # -v is required — clears volumes
```

---

## Rules for Contributing

### Never break these

1. **`contract.json` is immutable** — every endpoint shape, payload field, and SSE event schema is locked. If you think it needs changing, surface it before touching any code.

2. **`llm/socratic_system_prompt.txt` constraints are non-negotiable** — one question per response, max 3 sentences, references specific metric values, never explains. If you tune the prompt, verify all 4 constraints hold across 20+ diverse inputs before merging.

3. **Always tear down Docker sessions with `-v`** — leftover volumes cause state pollution. This is not optional.

4. **KB content lives in `knowledge-base/md/`** — never use the HTML originals for LLM context or in-app rendering.

5. **The failure specs are engineered, not discovered** — do not run infra changes and eyeball results. Every scenario state has a `failure_spec.json`. Run the verification checklist in `CLAUDE.md` after any infra change.

### Conventions

- New scenarios follow the exact directory structure of `url_shortener`: `infra/scenarios/{name}/{state}/` with `docker-compose.yml`, `k6_script.js`, and `failure_spec.json`.
- Any new learnable concept must be added to `knowledge-base/concept_catalog.json` before the frontend can route to it.
- Session isolation: each session is one Docker Compose project (`sc_{session_id}`). Do not share state across sessions.
- The internals parsers in `backend/internals/` are per-datastore. When adding a new datastore scenario, write the parser before wiring the frontend internals window.

---

## How to Pick Up a Specific Task

### "I want to fix the metrics accuracy issue"

1. Boot `url_shortener/state0_baseline` + backend
2. Drive traffic: `k6 run infra/scenarios/url_shortener/state0_baseline/k6_script.js`
3. Open the SSE stream directly: `curl -N http://localhost:8000/session/{id}/metrics`
4. Compare values to raw: `psql -h localhost -U postgres -c "SELECT count(*), state FROM pg_stat_activity GROUP BY state;"` and `redis-cli INFO stats`
5. Trace discrepancy to `metrics_collector.py` or the Prometheus exporter config in the Docker Compose file

### "I want to build the concept-first route"

1. Read `knowledge-base/concept_catalog.json` to understand the data shape
2. The route is `/concept/[slug]` in the frontend (React Router in `App.jsx`)
3. It reads the catalog, calls `POST /session/create` with `{scenario, boot_state}` from the catalog entry
4. Then renders the simulator + a KB sidebar that opens `knowledge-base/md/{kb_file}` as markdown
5. `boot_state` support already exists in `session_manager.py` — verify it works before building the frontend

### "I want to add a new scenario"

Follow the build order in `CLAUDE.md` exactly:
1. Write the Docker Compose states (start with `state0_baseline`)
2. Write the k6 load script
3. Write the `failure_spec.json`
4. Boot and verify the failure spec — do not proceed until it matches
5. Write the internals parser if the scenario uses a new datastore
6. Add concepts to `concept_catalog.json`
7. Extend the frontend scenario selector

### "I want to tune the Socratic loop"

1. Read `llm/socratic_system_prompt.txt`
2. Run 20+ diverse inputs (correct guesses, wrong guesses, confused users, expert users)
3. Verify all 4 constraints hold for every response
4. The prompt must work for all 8 scenarios — do not narrow it to url_shortener

### "I want to wire the terminal WebSocket end-to-end"

1. The backend terminal proxy is in `backend/` — look for `terminal_manager.py` or the terminal route in `main.py`
2. The frontend side is `panels/TerminalPanel.jsx`
3. The WebSocket URL pattern from `contract.json`: `GET /session/{id}/terminal/{service}`
4. Test with `psql -U postgres` in the postgres tab — run `SELECT count(*) FROM urls;` to confirm round-trip

---

## If You Get Stuck

If a build step is blocked and the plan doesn't cover it, make the pragmatic engineering decision and document what you chose and why in `docs/design-decisions.md`. Then continue. Do not surface to the human unless it matches one of the 4 escalation conditions in `CLAUDE.md` ("When to Surface to the Human").

---

## What "Done" Looks Like for the POC

**Scenario-first path (steps 1–11):**
1. Open the app in a browser
2. See a healthy system at low traffic
3. Drag the traffic slider to max, watch Postgres turn red
4. Open the Postgres terminal tab, run `SELECT count(*), state FROM pg_stat_activity GROUP BY state;`, see 94 active connections
5. Type "94 connections all blocked on the same hot key" and get a Socratic question back
6. Click the Postgres node, see the real connection pool at 98/100 in the internals modal
7. Open the Code panel, add Redis config, click Apply, watch metrics go green in real time
8. See the thundering herd hit 4 minutes later
9. Open the Redis terminal tab, run `TTL abc123`, watch the countdown hit zero and metrics spike
10. Edit TTL to use jitter in the Code panel, Apply, verify staggered TTLs via terminal
11. End with a scorecard showing which concepts were understood

**Concept-first path (steps 12–17):**
12. Browse concept catalog, click "Thundering Herd"
13. App boots directly into `url_shortener/state2_thundering_herd` — already mid-failure
14. KB article opens in sidebar explaining the concept
15. Socratic loop starts with `concept_target=ttl-jitter`
16. User follows: TERMINAL DIAGNOSE → CHAT HYPOTHESIS → CODE FIX → TERMINAL VERIFY
17. Scorecard records the concept as mastered

All 17 must work for the POC to be complete. Everything else (scenarios 2–8, additional polish) is post-POC.
