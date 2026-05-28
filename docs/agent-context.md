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

backend/
  main.py                   ← FastAPI app entry point. All routes.
  session_manager.py        ← Orchestrator: validates `addable`, reads `failure_spec.json`/`component_registry.json`, polls health for boot ordering. Uses a `SessionBackend` impl. **No platform-specific code here.**
  session_backend.py        ← Protocol + ComponentSpec/ExecHandle/SessionHealth dataclasses + normalized error hierarchy. THE portability boundary.
  backends/
    docker_backend.py       ← Local dev. httpx vs Docker Engine REST API (`/v1.43/`) via Unix socket. NO `docker` SDK.
    docker_exec.py          ← Docker hijack + multiplex framing for exec/log streams. Encapsulated; exposes only ExecHandle.
    fly_backend.py          ← Prod. httpx vs Fly Machines API (`https://api.machines.dev/v1/`). One Fly app per session.
  tests/
    test_session_backend_contract.py  ← Pytest, parametrized over backends. Adding a new backend = append one fixture row.
  metrics_collector.py      ← Prometheus scrape → SSE stream.
  catalog_data.py           ← Concept catalog data access.
  internals/                ← Per-datastore parsers (postgres, redis; cassandra/kafka/es missing).
  requirements.txt          ← httpx[http2] + websockets. `docker` SDK removed.

systemcraftUI-v2/           ← Active frontend (Vite + React). Deployed to Vercel.
  src/
    App.jsx                 ← Route definitions + top-level layout.
    main.jsx                ← React entry point.
    data.js                 ← Static concept catalog, scenario, shelf data.
    theme.js                ← Design token constants (C.*).
    lib/
      api.js                ← Backend API client (fetch wrappers).
      user.js               ← User tag + username helpers.
    components/
      Landing.jsx           ← Landing/concept catalog page.
      Session.jsx           ← Main simulator session wrapper.
      Scorecard.jsx         ← Post-tier scorecard.
      ConceptBootPage.jsx   ← Boot loading screen for concept-first entry.
      FloatingWrapper.jsx   ← Floating panel utility.
    panels/
      DiagramPanel.jsx      ← React Flow architecture diagram.
      CodePanel.jsx         ← Monaco editor, full file, Apply button.
      TerminalPanel.jsx     ← xterm.js tabbed terminal (WebSocket to docker exec).
      AiPanel.jsx           ← Socratic chat loop.
      TutorPanel.jsx        ← Hint/tutor panel.
      LogsPanel.jsx         ← Live log stream panel.

deprecated-systemcraftUI/  ← Archived old frontend. Do not use.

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

### Local dev (Docker)

```bash
# Prerequisites: Docker 24+, Python 3.11+, Node 18+, k6, ANTHROPIC_API_KEY

# 1. Backend (SESSION_BACKEND=docker routes session_manager → DockerBackend → Docker Engine REST API via Unix socket)
cd backend && pip install -r requirements.txt
SESSION_BACKEND=docker uvicorn main:app --reload

# Optional: high-fidelity mode (mimics Fly behaviors — strict cgroup limits, registry.fly.io only, etc.)
SESSION_BACKEND=docker STRICT_LOCAL=true uvicorn main:app --reload

# 2. Frontend
cd systemcraftUI-v2 && npm install && npm run dev
# Opens at http://localhost:5173

# 3. Create a session via the API (session_manager boots containers directly)
curl -X POST http://localhost:8000/session/create \
  -H "Content-Type: application/json" \
  -d '{"scenario": "url_shortener", "boot_state": "state0_baseline"}'

# 4. Run load test against the session
k6 run infra/scenarios/url_shortener/state0_baseline/k6_script.js

# 5. Destroy session (or let the 45-min TTL fire)
curl -X DELETE http://localhost:8000/session/{session_id}

# 6. Manual cleanup if a session leaked
docker ps --filter "name=sc_" --format "{{.Names}}" | xargs docker stop | xargs docker rm
docker network ls --filter "name=sc_" --format "{{.Name}}" | xargs docker network rm
```

### Production (Fly Machines)

```bash
# Prerequisites: flyctl installed, FLY_API_TOKEN set, ANTHROPIC_API_KEY set

# Deploy backend
fly deploy --config fly.toml

# Backend connects to Fly Machines API automatically when SESSION_BACKEND=fly (default in prod)
# Frontend is a static Vite build — deploy to Vercel or Fly static hosting
```

---

## Rules for Contributing

### Never break these

1. **`contract.json` is immutable** — every endpoint shape, payload field, and SSE event schema is locked. If you think it needs changing, surface it before touching any code.

2. **`llm/socratic_system_prompt.txt` constraints are non-negotiable** — one question per response, max 3 sentences, references specific metric values, never explains. If you tune the prompt, verify all 4 constraints hold across 20+ diverse inputs before merging.

3. **Session naming convention** — production uses one Fly app per session named `sc-{session_id}`; local Docker uses a network and container prefix `sc_{session_id}_*`. Both backends translate from the same input. Don't name resources any other way or teardown will miss them.

4. **KB content lives in `knowledge-base/md/`** — never use the HTML originals for LLM context or in-app rendering.

5. **The failure specs are engineered, not discovered** — do not run infra changes and eyeball results. Every scenario state has a `failure_spec.json` with a `machine_config` block. The session manager reads this to know what resource limits to apply. Run the verification checklist in `CLAUDE.md` after any infra change.

6. **No `docker` SDK imports anywhere.** All Docker calls go through `DockerBackend` via httpx against the Docker Engine REST API. The `docker` package is not in `backend/requirements.txt`.

7. **No `subprocess` / shell-out for orchestration.** No raw `docker exec`, `flyctl`, `kubectl`. All exec goes through `session_manager.exec_in_component()` which returns an `ExecHandle`.

8. **No platform-specific fields in `failure_spec.json`.** Schema validated against `infra/failure_spec.schema.json`. Allowed fields only: `image`, `cmd`, `env`, `memory_mb`, `cpus`, `ports`, `restart_policy`, `health_check`. No bind mounts, no `network_mode`, no `cap_add`.

9. **No hardcoded hostnames in scenario app code.** Apps read connection info from env vars (`DATABASE_URL`, `REDIS_URL`) that the backend injects at boot. `socket.gethostbyname('postgres')` is banned.

10. **The contract test suite (`test_session_backend_contract.py`) gates every PR.** Both `DockerBackend` and `FlyBackend` must pass it. Changes to either backend require running the full suite against both.

### Conventions

- New scenarios live at `infra/scenarios/{name}/` with a `failure_spec.json` per state. No docker-compose.yml — resource constraints and component lists (`running`, `addable`, `required_to_advance`) live in `failure_spec.json` and are applied by the session manager at runtime.
- Any new learnable concept must be added to `knowledge-base/concept_catalog.json` before the frontend can route to it.
- Session isolation: each session is an isolated network (`sc_{session_id}`) with containers inside it. Never share state or networks across sessions.
- The internals parsers in `backend/internals/` are per-datastore. When adding a new datastore scenario, write the parser before wiring the frontend internals window.
- `SESSION_BACKEND=docker` for local dev, `SESSION_BACKEND=fly` for production. The session manager interface (`create_session`, `add_component`, `remove_component`, `destroy_session`) must not diverge between backends.
- `add_component()` must validate the component is in the state's `addable` list before booting — return 400 otherwise. Never boot an arbitrary component.
- Each scenario's app code lives in `infra/scenarios/{name}/app/`. It must use env-activated modules (`integrations/cache.py` etc.) — no hardcoded component assumptions. If `REDIS_URL` is not set, the app must run correctly without Redis.

---

## How to Pick Up a Specific Task

### "I want to fix the metrics accuracy issue"

1. Run locally with `SESSION_BACKEND=docker`: create a session, boot `url_shortener/state0_baseline`
2. Drive traffic: `k6 run infra/scenarios/url_shortener/state0_baseline/k6_script.js`
3. Open the SSE stream directly: `curl -N http://localhost:8000/session/{id}/metrics`
4. Compare values to raw: `docker exec sc_{session_id}_postgres psql -U postgres -c "SELECT count(*), state FROM pg_stat_activity GROUP BY state;"` and `docker exec sc_{session_id}_redis redis-cli INFO stats`
5. Trace discrepancy to `metrics_collector.py` or the Prometheus exporter config — the Prometheus container scrapes component containers by name on the session network

### "I want to add the KB sidebar to the concept-first route"

The concept-first route is **already built** (`ConceptRoute` in `App.jsx`, `ConceptBootPage.jsx` for the boot screen). What remains:
1. The KB sidebar — a panel that opens `knowledge-base/md/{kb_file}` as rendered markdown beside the simulator
2. It should auto-open on `/concept/:slug` entry; collapsed by default on `/scenario/:id`
3. Read `knowledge-base/concept_catalog.json` to find the `kb_file` field for the active concept
4. Use the `concept` object already passed through `ConceptRoute` to know which file to open

### "I want to add a new scenario"

Follow the build order in `CLAUDE.md` exactly:
1. Create `infra/scenarios/{name}/` directory
2. Write a `failure_spec.json` per state. Each spec must include:
   - `running` — components auto-booted at state start (always includes `app`, `postgres`, `prometheus`)
   - `addable` — components the user can add (shown as ghost nodes); only what makes sense for this scenario
   - `required_to_advance` — subset of `addable` that must be running before the next state unlocks
   - `machine_config` per component — Docker image, memory, CPU, env vars
   - `failure_thresholds` — the metric values that confirm the failure spec is working
3. Write the app code in `infra/scenarios/{name}/app/` using env-activated modules. App must run correctly with only Postgres (no other components set).
4. Write the k6 load script (`k6_script.js`) per state
5. Boot the state locally (`SESSION_BACKEND=docker`) and verify failure thresholds match
6. Do not proceed until verified
7. Write the internals parser in `backend/internals/` if the scenario uses a new datastore
8. Add concepts to `knowledge-base/concept_catalog.json`
9. Add component registry entries to `infra/component_registry.json` for any new components
10. Extend the frontend scenario selector

**No docker-compose.yml files.** `failure_spec.json` is the single source of truth for what runs, what's addable, and what resource limits apply.

### "I want to define the `SessionBackend` Protocol"

This is P0 #1 — foundation everything else builds on. File: `backend/session_backend.py`. ~200 LOC.

Defines:
- `ComponentSpec` dataclass — image, cmd, env, memory_mb, cpus, ports, restart_policy, health_check
- `SessionHealth` dataclass — per-component status + network_ready
- `ExecHandle` Protocol — async send/recv/close (WebSocket-shaped)
- `HealthCheck` dataclass — normalized across platforms
- `SessionBackend` Protocol — `create_session`, `add_component`, `remove_component`, `replace_component`, `destroy_session`, `exec_in_component`, `stream_logs`, `get_health`
- Error hierarchy — `SessionBackendError`, `ComponentBootError`, `ComponentNotFoundError`, `ExecError`, `QuotaExceededError`, `NetworkError`

No imports of platform-specific libraries here. Pure Python types.

### "I want to write the contract test suite"

File: `backend/tests/test_session_backend_contract.py`. ~20 tests. Establishes the portability guarantee. Parametrized over backends:

```python
@pytest.fixture(params=["docker", "fly"])  # append "k8s" later, no other changes
def backend(request): ...
```

Tests must cover: create/destroy round-trip, idempotent add, replace preserves siblings, replace applies new limits, remove-unknown raises normalized error, exec returns working shell, destroy cleans up all resources, quota exceeded normalized, health reflects actual state, logs stream to completion.

`DockerBackend` tests run on every PR. `FlyBackend` tests run nightly + on any PR that touches `backends/` (needs `FLY_API_TOKEN` in CI secrets).

### "I want to implement `DockerBackend`"

File: `backend/backends/docker_backend.py` + `backend/backends/docker_exec.py`. ~600 LOC + ~150 LOC.

Pattern: httpx async client over Unix socket transport (`uds="/var/run/docker.sock"`, base URL `http://docker/v1.43`). Endpoints used: `/containers/create`, `/containers/<id>/start`, `/containers/<id>/stop`, `/containers/<id>/json`, `/containers/<id>/exec`, `/containers/<id>/logs`, `/networks/create`, `/networks/<id>/connect`, `/images/create` (pull).

The exec/log streaming uses Docker's hijacked HTTP with 8-byte multiplex headers per chunk. Implement in `docker_exec.py`. Expose only `ExecHandle` / `AsyncIterator[bytes]` upward.

**Do not import the `docker` Python SDK.** httpx only.

Pass the contract test suite locally.

### "I want to implement `FlyBackend`"

File: `backend/backends/fly_backend.py`. ~600 LOC.

Pattern: httpx async client against `https://api.machines.dev/v1/` with `Authorization: Bearer <FLY_API_TOKEN>`. One Fly app per session — `POST /v1/apps` to create, `DELETE /v1/apps/<app>` to destroy. `POST /v1/apps/<app>/machines` to boot a component. `PATCH /v1/apps/<app>/machines/<m>/config` to inject env. Exec via Fly's WebSocket endpoint.

Pass the same contract test suite against a Fly staging app. Add CI step.

### "I want to add a `K8sBackend` (or any other backend) later"

1. Create `backend/backends/k8s_backend.py` implementing the `SessionBackend` Protocol
2. Append `"k8s"` to the `params` list in the contract test fixture
3. Run the suite — if it passes, the rest of the app works against K8s
4. **Nothing else changes.** Not `main.py`, not `session_manager.py`, not the frontend, not `failure_spec.json`

If you find yourself needing to change anything above the backend boundary, that's a signal the abstraction has been violated somewhere — fix the leak first, then add the backend.

### "I want to refactor `session_manager.py`"

`session_manager.py` becomes the orchestrator and nothing more. Responsibilities:
- Pick the backend from `SESSION_BACKEND` env var (`docker` | `fly`)
- Read `failure_spec.json` and `component_registry.json`
- Validate component requests against the state's `addable` list
- Compose `ComponentSpec` objects from `machine_config` + registry data
- Poll `backend.get_health()` for boot ordering (don't rely on `depends_on`)
- Inject env vars (e.g. `REDIS_URL`) into the app machine via the registry's `app_env_template`
- Emit session events to observability (Sentry breadcrumbs, structured logs)

No `docker.`, no httpx calls to platform APIs, no platform-specific exception types in this file.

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

## How CI verifies the abstraction

The portability guarantee is enforced by automation, not discipline. CI runs on every PR:

1. **Lint + type-check** — ruff, mypy on backend; eslint, tsc on frontend
2. **Unit tests** — backend pytest, frontend vitest
3. **Contract test suite — Docker backend** — `test_session_backend_contract.py` runs against `DockerBackend`. All ~20 tests must pass.
4. **Contract test suite — Fly backend** — runs against `FlyBackend` against a Fly staging app. Triggered on every PR that touches `backends/` or `session_*.py`; otherwise nightly.
5. **Scenario validator** — boots each `failure_spec.json` state on staging Fly, runs k6, asserts `failure_thresholds` within ±10%. Catches cgroup-vs-Firecracker parity drift.
6. **Frontend preview deploy** — Cloudflare Pages preview URL per branch.

`STRICT_LOCAL=true` is set in CI steps 3 and 5 to maximize dev/prod fidelity.

If you change `SessionBackend` (add a method, change a signature), all backends must be updated in the same PR — partial implementations are blocked by mypy on the Protocol check.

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
