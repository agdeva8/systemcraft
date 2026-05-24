# Design Decisions

Every non-obvious architectural or product choice, with the reasoning behind it. When you are about to change something covered here, read this first — the constraint that motivated the original choice is often still valid.

---

## Infrastructure

### Real Docker containers, not simulations

**Decision:** Use actual Docker Compose stacks (Postgres, Redis, Kafka, etc.) rather than mocked/animated metrics.

**Why:** Fake metrics teach users to read dashboards. Real infrastructure teaches users to debug systems. The entire learning model depends on the user running `pg_stat_activity` and seeing 94 real connections — not an animation. The moment they see live data they know is real, the stakes feel real.

**Trade-off accepted:** Heavier infrastructure requirements (Docker must be running), slower session boots (~10–30s vs instant), resource usage on the host.

---

### Resource-constrained containers, not real scale

**Decision:** Run Postgres with `max_connections=20`, `0.3 CPU cores`, `256MB RAM`. Fail at 3,000 synthetic req/s, not 1 million real ones.

**Why:** The failure mode (connection pool exhaustion) is identical whether there are 3,000 synthetic users or 3 million real ones — because the causal chain is the same. We are not simulating scale. We are engineering specific failure modes at accessible load levels. This keeps infrastructure affordable and lets every concept run on a laptop.

**Key principle:** Work backwards from the desired failure mode to exact resource constraints. Do not discover failure points empirically through 30 test runs — specify them and use LLM-assisted tuning to compute the right limits in one pass. See `CLAUDE.md` failure specs and `systemcraft_plan.md` for the exact derivation process.

---

### Fly Machines API for production session isolation

**Decision:** Production sessions run on [Fly Machines API](https://fly.io/docs/machines/api/) — each component (Postgres, Redis, Kafka, etc.) is an individual Fly Machine (a Firecracker microVM). One Fly app per session (`sc-<session_id>`), destroyed on session end. Local development uses the Docker Engine REST API directly (see "Docker Engine REST API over the Python SDK").

**Why:** Fly Machines give Firecracker-level VM isolation (same as AWS Lambda) without building a custom orchestrator. Docker images work directly — Fly converts them to rootfs automatically. The Machines API is a clean REST interface to boot/stop/destroy VMs with resource limits, and Fly handles private networking between machines in the same app (6PN).

**Why not raw Firecracker:** You'd spend 6–8 weeks building what Fly already built (rootfs pipeline, TAP devices, kernel management, console proxy). Fly's API is a 1–2 week integration instead.

**Why not Docker only:** Docker uses kernel namespaces + cgroups. A malicious user can potentially escape namespace isolation — the shared kernel attack surface is real. For a product where users run real shells (`psql`, `redis-cli`) inside your infrastructure, VM-level isolation is the right boundary. Resource limits are also enforced by the hypervisor, not cgroup weights, which matters for the engineered failure modes.

**Trade-off matrix — why each alternative was rejected:**

| Platform | Multi-machine private net per session | Strict per-machine limits | Exec into running machine | Delta ops (replace 1 component) | Cold start ≤30s | Docker images unmodified | Verdict |
|---|---|---|---|---|---|---|---|
| **Fly Machines** | ✅ 6PN per app | ✅ Firecracker | ✅ REST exec | ✅ stop+create one | ✅ 3-5s | ✅ | **Chosen** |
| Modal | ❌ compute-job model | ✅ | partial | ❌ single-sandbox | ✅ sub-s | partial | Wrong shape |
| E2B | ❌ one sandbox = one VM | ✅ | ✅ | ❌ | ✅ sub-s | ✅ inside sandbox | Wrong granularity |
| AWS Fargate | ⚠️ heavy | ✅ Firecracker | ✅ ECS Exec | ⚠️ slow ENI | ❌ 30-60s | ✅ | Latency wrong |
| GCP Cloud Run | ❌ single container | ✅ | ❌ no exec | ❌ | ✅ | ✅ | No |
| K8s + Kata/gVisor | ✅ build it | ✅ | ✅ | ✅ | ✅ | ✅ | Ops burden too high pre-PMF |
| Coder / Gitpod | ✅ | ✅ | ✅ | partial | ⚠️ | ✅ | Pricing/lifecycle wrong |
| Raw Firecracker on EC2 | build it | build it | build it | build it | depends | ✅ | 6-8 weeks of work you don't need |

**Modal** is a compute platform (run Python in a sandbox). It does not model "session = network of long-running named services." Excellent for LLM-sandbox use cases; wrong for this.

**E2B** is the best LLM-shell sandbox, but one sandbox = one VM. Running Postgres+Redis+app inside one sandbox returns to a shared kernel between *your* components, defeating per-component isolation. Also can't replace just Redis without recreating the whole sandbox.

**Fargate** uses the right isolation primitive (Firecracker) but is built for long-running tasks. 30-60s task-start latency × 6 components = unacceptable session boot. Per-task billing minimums and ENI provisioning burn unit economics at a 45-min lifecycle.

**Local dev:** `session_manager.py` is built around a `SessionBackend` Protocol (see below). `SESSION_BACKEND=docker` (default) uses `DockerBackend` against the Docker Engine REST API via httpx. `SESSION_BACKEND=fly` uses `FlyBackend` against the Machines API. Same interface — the backend is swappable.

---

### Session = network + components, not a stack

**Decision:** A session is a Docker network (`sc_{session_id}`) containing individual containers per component. State transitions are delta operations: boot a Redis container, inject `REDIS_URL` into the app container and hot-reload it. The app and Postgres containers stay running.

**Why:** The original model (tear down full Compose stack, boot new one) caused ~15s blackouts. Metrics reset, k6 traffic stopped. With delta operations: adding Redis takes ~2s (just Redis starting). The architecture diagram in React Flow gains a live Redis node because you actually booted one — not because a pre-configured stack happened to include it. Postgres stays up, traffic keeps flowing.

**State transitions as delta operations:**

| Transition | Operation | Downtime |
|---|---|---|
| baseline → cache | Boot Redis container, inject `REDIS_URL`, hot-reload app | ~2s |
| cache → thundering herd | Update app env (fixed TTL), restart app container | ~1s |
| thundering herd → hotkey | Update app env, restart app container | ~1s |
| Session destroy | Stop + delete all `sc_{session_id}_*` containers + network | instant |

**Resource constraints still work:** Postgres container is booted with `--cpus 0.8 --memory 512m` and `max_connections=100`. To change limits for a state transition: stop and replace just the Postgres container with new specs. App and Redis stay up.

**Naming convention:** `sc_{session_id}_{component}` for every container. Session destroy kills all containers matching the prefix.

---

### Guided component addition — not open-ended

**Decision:** Users can only add components that the current scenario state explicitly permits. The diagram shows ghost nodes for addable components only. Components outside the scenario's learning path are never shown.

**Why:** Unrestricted component addition breaks the learning arc. A user adding Kafka to a URL shortener caching scenario gets a broken session and learns nothing. The pedagogical model is: the scenario scripts the concept sequence, the UI makes each step feel like the user's choice.

**How it works:** Each state in `failure_spec.json` declares three arrays:
- `running` — components booted automatically when the state starts
- `addable` — components the user can add (shown as ghost nodes in the diagram)
- `required_to_advance` — must be added before the next state unlocks

`session_manager.py` validates the component against `addable` before booting — rejects anything not on the list with a 400. The frontend only renders ghost nodes for what's in `addable`, so the UI never offers a component the backend would reject.

**Example — `url_shortener/state0_baseline`:**
```json
{
  "running": ["postgres", "app", "prometheus"],
  "addable": ["redis"],
  "required_to_advance": ["redis"]
}
```
Kafka, Cassandra, Elasticsearch are not shown at all. Redis appears as a dashed ghost node. Clicking it boots Redis and wires the app. The Socratic loop knows `required_to_advance` contains `redis` and guides diagnosis toward connection pool exhaustion → caching as the fix.

---

### Env-activated app modules — no user implementation required

**Decision:** The app ships with pre-built integration modules for every component. Adding a component injects the component's env var into the app container. The app detects the env var on hot-reload and activates the corresponding module automatically. No TODO for the user to implement.

**Why:** The learning goal is understanding *why* adding Redis changes the metrics and *how* cache-aside works — not implementing cache-aside from scratch. Writing boilerplate from zero shifts cognitive load onto syntax and away from the concept. The user should be configuring and tuning, not implementing.

**Code structure:**
```
app/
  integrations/
    cache.py          ← switches to redis_cache if REDIS_URL is set, else no_cache
    queue.py          ← switches to kafka_queue if KAFKA_URL is set, else sync_write
  backends/
    redis_cache.py    ← full working cache-aside implementation, tunable TTL
    no_cache.py       ← passthrough, direct Postgres
    kafka_queue.py    ← async write via Kafka
    sync_write.py     ← direct synchronous write
```

```python
# integrations/cache.py
import os
if os.getenv("REDIS_URL"):
    from .backends.redis_cache import get, set, delete
else:
    from .backends.no_cache import get, set, delete
```

**The Code panel role:** When a component is added, the Code panel auto-navigates to the newly active backend file (e.g. `backends/redis_cache.py`). The user reads the working implementation, understands the pattern, then tunes it — changing `CACHE_TTL = 300` to use jitter, for example. The learning arc is: observe → read → tune → verify, not observe → implement → verify.

**Component registry entry per component:**
```json
"redis": {
  "image": "redis:7-alpine",
  "memory_mb": 128,
  "nano_cpus": 200000000,
  "app_env_key": "REDIS_URL",
  "app_env_template": "redis://sc_{session_id}_redis:6379",
  "opens_file": "app/backends/redis_cache.py"
}
```
When Redis is added: container boots → env injected → app reloads → `redis_cache.py` activates → Code panel opens to that file automatically.

---

## Backend

### FastAPI over Django/Flask

**Decision:** FastAPI (Python 3.11) for the backend API.

**Why:** Native async support for SSE and WebSocket (both critical). Pydantic models give free request/response validation. Auto-generated OpenAPI docs match our `contract.json` contract. Performance adequate for the SSE + WebSocket load patterns. Team is already Python-fluent from the Docker/infrastructure work.

---

### SSE for metrics, WebSocket for terminals

**Decision:** Server-Sent Events (`GET /session/{id}/metrics`) for metrics stream; WebSocket (`GET /session/{id}/terminal/{service}`) for terminal.

**Why:** Metrics are unidirectional — server pushes, client reads. SSE is simpler than WebSocket for this pattern: one HTTP connection, automatic reconnect, works through proxies. Terminal is bidirectional (stdin + stdout) — WebSocket is the right primitive. Using the wrong protocol for either would add unnecessary complexity.

---

### Prometheus as the metrics source

**Decision:** Each Docker container exposes metrics to Prometheus; backend scrapes Prometheus on the SSE interval.

**Why:** All target datastores (Postgres, Redis, Kafka, Elasticsearch) have mature Prometheus exporters. This gives a uniform pull interface regardless of datastore. Alternative (parsing logs directly) would require per-datastore parsers with higher maintenance burden.

---

### contract.json is immutable once written

**Decision:** `contract.json` is written first, before any code, and never changed without explicit agreement.

**Why:** Frontend, backend, and infra all depend on it. Changing the contract mid-build creates divergence bugs that are hard to trace. The cost of upfront design is low; the cost of mid-build API drift is high.

**Rule:** If you think the contract needs to change, discuss it before changing any code. Any change to `contract.json` requires updating every component that uses the affected endpoint.

---

## Frontend

### React + Vite (not Next.js)

**Decision:** The current frontend (`systemcraftUI/`) is React + Vite, not Next.js as originally specified in `systemcraft_plan.md`.

**Why:** The POC was built for speed. Next.js App Router adds SSR/RSC complexity that offers no benefit for a fully client-side real-time simulator. Static React is simpler, faster to iterate, and trivially deployable as a GitHub Pages static site (which is already live).

**Future:** If SEO or server-side rendering becomes necessary (landing page, auth), migrate the public-facing pages to Next.js while keeping the simulator as a client-only React app.

---

### React Flow for the architecture diagram

**Decision:** React Flow renders the architecture diagram (Client → App → Redis → Postgres nodes).

**Why:** The diagram is the primary navigation surface — users click nodes to open internals windows. React Flow handles the node/edge model, zoom, pan, and custom node renderers. Building this from scratch with SVG would be a significant time investment for no gain.

**Key behavior:** The diagram is not static. It reflects the current architecture state. New nodes appear when the user adds a cache layer. Edges show data flow direction. This is the core "you built this" feeling.

---

### Monaco editor for the code panel, full file

**Decision:** Show the complete source file in Monaco, inject `# TODO:` comments at fix locations as signposts.

**Why:** Cropped code snippets teach users to apply a pattern in a narrow context. Showing the whole file teaches them to read real code — they scroll, they see the imports, they understand the surrounding logic. The `# TODO:` comment names the concept without giving the answer. After the user applies the fix, the TODO is removed and a green checkmark appears.

**What not to do:** Do not crop to just the broken lines. Do not pre-fill the correct value. Do not give a hint that reveals the fix.

---

### xterm.js for terminals

**Decision:** `xterm.js` renders the terminal panel, backed by WebSocket to `docker exec` on the server.

**Why:** Users need a real interactive shell — tab completion, arrow keys, multi-line queries in `psql`. A textarea-based fake terminal would break the moment someone tries `\e` in psql or uses the up-arrow history. `xterm.js` handles ANSI escape codes, cursor movement, and all terminal emulation correctly.

---

## LLM / Socratic Loop

### Claude Opus for the Socratic loop

**Decision:** Use Claude Opus (not Sonnet or Haiku) for `POST /session/{id}/diagnose`.

**Why:** The Socratic prompt requires nuanced intent recognition — mapping "the database is getting hammered" to `cache-aside` without being fragile to phrasing. It also requires the discipline to ask a question rather than give an answer, even when the user is clearly stuck. Opus holds these constraints more reliably at the tails. The per-session cost is acceptable for a learning tool where each session is a deliberate engagement.

---

### Intent classifier (Llama 3.1 8B local) for routing

**Decision:** A local Llama 3.1 8B model classifies user messages for intent (~50ms) before routing to Opus.

**Why:** Most messages can be categorized quickly (is this a diagnosis attempt, a question, a command?). Running Opus for every keystroke would be slow and expensive. The local classifier acts as a fast gate: classify → route to the right handler. Opus only runs for diagnosis messages.

**Status:** Planned, not yet implemented.

---

### Socratic constraints baked into the system prompt

**Decision:** The system prompt (`llm/socratic_system_prompt.txt`) enforces: one question per response, max 3 sentences, must reference specific metric values, never give explanations.

**Why:** Without hard constraints, LLMs drift toward explaining. The learning model breaks the moment the loop explains the thundering herd instead of asking about it. The constraints are non-negotiable. If the prompt is being tuned, verify all 4 constraints hold across 20+ test inputs before shipping.

---

## Knowledge Base

### Markdown files, not HTML

**Decision:** `knowledge-base/md/` contains clean markdown versions of all KB articles. All LLM context and in-app rendering uses markdown, not the original HTML.

**Why:** The original HTML (`knowledge-base/core-concepts/`, etc.) is raw hellointerview page source — full of navigation chrome, ads, and boilerplate that confuses LLMs and requires complex parsing. The markdown versions are clean, dense, and render correctly in the browser sidebar.

**Rule:** When adding new KB content, always write the markdown version in `knowledge-base/md/`. The HTML originals are kept for reference only.

---

### concept_catalog.json as the routing table

**Decision:** `knowledge-base/concept_catalog.json` maps every learnable concept slug → `{kb_file, anchor, scenario, state, tier}`.

**Why:** Concept-first navigation requires a lookup: "thundering-herd" → which scenario, which state, which KB article? Hardcoding this in the frontend would create a maintenance nightmare as scenarios are added. The catalog is the single source of truth for this mapping. Any new scenario must add its concepts to the catalog before the frontend can route to them.

---

## Session and State Management

### 45-minute session TTL

**Decision:** Sessions auto-expire after 45 minutes. All machines matching `sc_{session_id}_*` are stopped and deleted.

**Why:** A user who walks away leaves running VMs consuming resources indefinitely. 45 minutes covers a full scenario with time to spare. On Fly, stopped machines still incur storage charges — deletion is non-negotiable. A background task in the backend enforces cleanup; do not rely on the frontend to trigger it.

**Local dev note:** Under Docker, this means `docker stop` + `docker rm` for all containers matching the session prefix, then `docker network rm sc_{session_id}`. No `-v` flag needed — named volumes are not used in the delta model.

---

### LangGraph for V1 production Socratic loop

**Decision:** The POC Socratic loop is a direct Opus API call. V1 production replaces it with LangGraph.

**Why:** The production Socratic loop needs: multi-turn state management across reconnects, conditional routing (understood → advance, stuck → hint), human-in-the-loop breakpoints for future features. LangGraph is purpose-built for this. The POC uses a simpler stateless implementation because building LangGraph before the pedagogy is validated would be premature. Once the loop's behavior is right, LangGraph is the natural upgrade path.

**Status:** Planned for V1. POC uses stateless Opus calls.

---

### Exact resource constraints for state0_baseline

**Decision:** Postgres machine: `cpus=1` (shared), `memory_mb=512`, `max_connections=100`. App machine: `DB_POOL_SIZE=95`, `DB_MAX_OVERFLOW=0`.

**Why these exact values produce connection exhaustion (not CPU saturation):**  
CPU at 1 shared vCPU is enough to run queries fast — so CPU is never the bottleneck. DB_POOL_SIZE of 95 means the 96th concurrent request blocks waiting for a connection slot. At 3,000 req/s with ~10ms average query time, you need ~30 concurrent connections to keep up. Saturation hits at exactly the right traffic level. Setting `DB_MAX_OVERFLOW=0` prevents burst connections from masking the failure — the pool is hard-capped.

**Where these values live:** In `failure_spec.json` per state, under a `machine_config` key. The session manager reads these when booting or replacing a machine. Do not hardcode resource values anywhere else.

**The teaching principle:** Every failure spec has a specific "NOT as: CPU saturation" constraint. The failure mode must match the concept being taught. This is the most important invariant in all infrastructure work on this project.

---

### boot_state parameter on session create

**Decision:** `POST /session/create` accepts an optional `boot_state` parameter (defaults to `state0_baseline`).

**Why:** Concept-first navigation requires booting directly into a mid-scenario broken state (`state2_thundering_herd`) without sitting through the prior tiers. Without this parameter, the only entry point is `state0_baseline`, which breaks the concept-first UX entirely.

---

## Production Architecture (refined May 2026)

### `SessionBackend` Protocol as the portability boundary

**Decision:** All session orchestration goes through a single Python `Protocol` named `SessionBackend`, defined in `backend/session_backend.py`. Each platform (Docker for local, Fly for prod, future K8s) implements the Protocol as its own class under `backend/backends/`. The rest of the codebase only knows about the Protocol and platform-neutral dataclasses (`ComponentSpec`, `ExecHandle`, `SessionHealth`) — never about Docker, Fly, or K8s types.

**Why:** The 8 scenarios, frontend, contract, KB, LLM logic, observability are all platform-agnostic and stay that way as long as platform details don't leak above the backend boundary. Without an explicit interface contract, those details creep into route handlers, error handling, and tests, and the abstraction frays. Forcing every platform call to go through one Protocol is the cheapest insurance against that.

**Rules that keep the abstraction honest** (enforced in code review):
- No imports of the `docker` SDK, `flyctl`, `kubernetes` client, or `subprocess` for orchestration outside `backend/backends/`
- All errors normalize through a `SessionBackendError` hierarchy — `main.py` never catches platform exceptions
- Backends only translate calls to their platform. Everything else (validation, registry lookup, boot ordering, logging) lives in `SessionManager` above the backend
- The contract test suite (`backend/tests/test_session_backend_contract.py`) is parametrized over backends. Adding a future `K8sBackend` is "write the class, append `'k8s'` to the fixture, all tests run."

**Why a Protocol and not an ABC:** Pythonic structural typing; no inheritance requirement; easy to mock with simple stand-ins. `@runtime_checkable` lets us assert at runtime if needed.

---

### Docker Engine REST API over the Python SDK

**Decision:** `DockerBackend` calls the Docker Engine REST API directly via httpx (Unix socket transport). It does **not** use the `docker` Python SDK. `FlyBackend` calls Fly's Machines API via httpx. Both backends are structurally identical: httpx client, base URL, REST in/JSON out, raise on HTTP errors.

**Why:** The SDK wraps the Docker API in an object hierarchy (`docker.models.containers.Container`, `Network`, `Image`). If `DockerBackend` uses the SDK, it leaks an object-shaped mental model and an object-shaped test pattern that `FlyBackend` (raw httpx) doesn't have. Two backends, two shapes — symmetry breaks. Forcing both to be httpx-shaped costs ~1-2 days extra work (Docker's exec endpoint uses HTTP hijacking with multiplex framing, ~150 LOC) and buys cleaner symmetry forever.

**Trade-off:** Streaming endpoints (`/containers/<id>/exec`, `/containers/<id>/logs`) use Docker's hijacked-HTTP protocol with 8-byte multiplex headers per chunk. We implement this once in `backend/backends/docker_exec.py`, encapsulated behind the `ExecHandle` Protocol so nothing above the backend sees it. The SDK would have handled this — we trade that convenience for shape symmetry.

**Dependencies:**
- `httpx[http2]` — both backends (and the rest of the app for HTTP)
- `websockets` — exec/log streaming handles
- `docker` (Python SDK) — **removed from `backend/requirements.txt`**

---

### `STRICT_LOCAL=true` mode for high-fidelity dev runs

**Decision:** `DockerBackend` accepts a `STRICT_LOCAL=true` env var. When set, it enforces Fly-like behaviors locally — hard cgroup limits (`--memory-swap=<memory>`), images pulled only from `registry.fly.io`, `failure_spec.json` schema validation rejects any field outside the portable subset, hostname aliases mimic Fly's `<component>.sc-<id>.internal` pattern, init ordering goes through `get_health()` polling rather than Docker `depends_on`.

**Why:** Devs run normally most of the time (fast, forgiving). CI runs with `STRICT_LOCAL=true` so drift between local Docker behavior and Fly Firecracker behavior is caught at PR time, not in staging.

**Trade-off:** Slower local iteration with the flag on. Worth it in CI; opt-out for hot dev loops.

---

### Backend hosting on Fly (not AWS) despite available AWS credits

**Decision:** The backend (FastAPI) is deployed as a Fly app (`systemcraft-backend`, 2× shared-cpu-1x for HA). The team has $200/6mo of AWS credits; those are spent on SES, Route 53, and ancillary services — not on backend compute.

**Why:** The backend constantly calls the Fly Machines API to create/modify session machines. Co-located on Fly, those calls are sub-10ms in-region. Moved to AWS, every call adds 50–100ms RTT over the public internet — session create (6 machine boots) gains 300–600ms of pure latency. Saving $5/month to add 100ms to every session interaction is a bad trade.

**Where AWS credits go instead:**
- SES for magic-link auth emails (`$0.10` per 1000 emails — credits last effectively forever)
- Route 53 for DNS (~$0.50/mo per zone)
- S3 / Lambda / CloudWatch as buffer/backup services if needed

**Re-evaluate at:** month 6 (credit expiry) and at scale (>100K sessions/month) — at which point bare-metal compute becomes interesting.

---

### Cloudflare Pages for frontend hosting

**Decision:** The Vite/React SPA is served from Cloudflare Pages on a custom domain. Cloudflare's proxy (orange-cloud DNS) is also placed in front of the Fly backend at `api.systemcraft.io` for free WAF/DDoS.

**Why:** Cloudflare Pages is free with unlimited bandwidth. Vercel and Netlify cap free-tier bandwidth at 100 GB/mo. GitHub Pages caps at 1 GB/mo. AWS S3+CloudFront would burn credits for ~$2-5/mo and add setup (bucket policy, distribution, cache invalidation) for $0 actual savings (Cloudflare is free). Cloudflare's edge network is faster in most regions per public benchmarks, and the integrated WAF/DDoS layer would otherwise cost $$$ on AWS.

**Trade-off:** Locks us into Cloudflare's edge runtime if we ever need edge functions. Acceptable — they're optional and we can leave anytime (static SPA is portable).

---

### One Fly app per session (initially)

**Decision:** Production creates one Fly app per session, named `sc-<session_id>`. The app contains all the session's machines (app, postgres, redis, …) on its own 6PN network. Session teardown deletes the app, which deletes all its machines in one call.

**Why:** Cleanest isolation boundary — each session has its own private network with no possibility of cross-session traffic. Easiest tear-down: `DELETE /v1/apps/sc-<session_id>` ends everything.

**When to revisit:** If Fly's app-count quota becomes a problem at 10K+ sessions/month, fall back to "one shared Fly app with machines tagged per session." Network isolation is then enforced by Fly's private network ACLs. The `SessionBackend` Protocol hides this from the rest of the code — only `FlyBackend` changes.

---

### Image registry: `registry.fly.io` mirror, digest-pinned references

**Decision:** All scenario component images (custom app images plus stock Postgres/Redis/Kafka/etc.) are pushed to `registry.fly.io`. `failure_spec.json` references them by digest (`@sha256:...`), not tag.

**Why:** Docker Hub has rate limits and is occasionally slow on cold pulls. `registry.fly.io` is co-located with Fly Machines — pulls are fast and reliable. Digest pinning makes every deploy byte-identical and reproducible; tag-pinning would let upstream images drift.

**CI flow:** Two image-build tracks. (1) Backend image rebuilds when `backend/**` changes, tagged by git SHA, deployed via `flyctl deploy`. (2) Each scenario's app image rebuilds only when its folder changes, tagged by SHA, pushed to `registry.fly.io`, and `failure_spec.json` digest references are auto-updated in the same PR.

---

### Robust deployment pipeline (digest-pinned, staging gate, auto-rollback)

**Decision:** All deploys go through GitHub Actions. On PR: lint + tests + contract test suite (Docker; Fly nightly or on backend-touching PRs) + scenario validator on Fly staging + frontend preview deploy. On merge to main: image builds + secrets validation + DB migrations (separate, forward-compatible) + `flyctl deploy --strategy rolling` + 60s health check before drain + 5-minute smoke test + auto-rollback on failure.

**Why:** What separates a hobby deploy from a robust one isn't speed — it's invariants. Every deploy must be reproducible (digest-pinned), gated (staging passes), monitored (health check), recoverable (auto-rollback), and idempotent. Without these, prod incidents become weekend work; with them, the worst case is a 5-minute window of degraded service.

**Invariants** (every deploy):
1. Digest-pinned images, never `:latest`
2. Staging gate — prod blocked unless staging green within the last hour
3. Health check before promotion — new release answers 200 /health for 60s before old drains
4. Auto-rollback on smoke failure within 5min
5. DB migrations forward-compatible, run separately from app deploy
6. Secrets validated pre-deploy (`flyctl secrets list` matches required set)
7. Contract tests gate every PR
8. Observability hooked up before launch
9. Idempotent everything (re-running any step is safe)
10. No manual prod steps
