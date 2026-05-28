# Progress

Last updated: May 2026. Update this file when something meaningful lands or changes.

---

## Current State

Productionising the **URL shortener** scenario. One scenario at a time. P0 Foundation and P0 Cost guardrails + auth are **complete**. The backend is fully ported to the SessionBackend Protocol with DockerBackend and FlyBackend implementations. Supabase Auth (magic-link) is integrated with JWT verification and file-based fallback. P1 pre-launch items remain.

**Architecture decision (May 2026):** Production runs on Fly Machines API (Firecracker microVMs). Local dev on Docker Engine REST API via httpx (no `docker` Python SDK). Both through a single `SessionBackend` Protocol. A contract test suite parametrized over backends is the portability guarantee.

---

## URL Shortener Productionisation Roadmap

### P0 — Foundation (must land in this order)

- [x] **1. `backend/session_backend.py`** — SessionBackend Protocol + ComponentSpec / ExecHandle / SessionHealth / HealthCheck dataclasses + normalized error hierarchy. ~200 LOC.
- [x] **2. `backend/backends/docker_backend.py` + `docker_exec.py`** — httpx against Docker Engine REST API at `/v1.43/` via Unix socket. No `docker` SDK. Docker exec multiplex framing encapsulated in docker_exec.py. ~750 LOC.
- [x] **3. Refactor `backend/session_manager.py`** — orchestrator only. Reads `failure_spec.json` + `component_registry.json`. Validates `addable`. Polls `get_health()` for boot ordering. Picks backend from `SESSION_BACKEND` env var. No platform-specific code.
- [x] **4. Update `backend/main.py` + `requirements.txt`** — remove `docker` SDK import, add `httpx[http2]` + `websockets`. Terminal WebSocket, config apply, metrics all go through `SessionBackend`.
- [x] **5. `infra/failure_spec.schema.json`** — JSON Schema for portable subset. Only: image, cmd, env, memory_mb, cpus, ports, restart_policy, health_check. Reject bind mounts, network_mode, cap_add.
- [x] **6. Clean up url_shortener** — remove docker-compose.yml from all 4 states. Remove stale per-state app/main.py copies (shared app code is authoritative).
- [x] **7. `backend/tests/test_session_backend_contract.py`** — pytest parametrized over backends. ~20 tests. Portability guarantee.
- [x] **8. `backend/backends/fly_backend.py`** — httpx against Fly Machines API. One Fly app per session. Must pass contract test suite. ~600 LOC.

### P0 — Cost guardrails + auth

- [x] **9. Session lifecycle reaper** — background task destroys sessions past 45-min TTL. Idempotent. Survives backend restart.
- [x] **10. Per-session Opus call cap** — hard ceiling of ~30 diagnose calls per session.
- [x] **11. Per-user concurrent session cap** — start at 1.
- [x] **12. Supabase Auth (magic-link)** — `backend/auth.py` (JWT verify, magic link), `backend/persistence.py` (Supabase Postgres + file fallback), auth endpoints (`/api/auth/login`, `/api/auth/verify`, `/api/auth/session`), session ownership verification on all mutation endpoints. `infra/supabase_schema.sql` for DB setup.

### P1 — Pre-launch

- [ ] **13. Prompt caching on Opus calls** — system prompt + KB context. Biggest cost lever.
- [ ] **14. Image registry pre-warming** — push postgres:15-alpine, redis:7-alpine to registry.fly.io, pin by digest.
- [ ] **15. Frontend production deploy** — Cloudflare Pages, custom domain, Cloudflare proxy in front of Fly backend.
- [ ] **16. Operational observability** — Sentry + structured logs + OTel traces.
- [ ] **17. Robust deployment pipeline** — GitHub Actions. Digest-pinned, staging gate, health-check-before-promotion, auto-rollback.

---

## What Is Built

### Infrastructure

| Component | Status | Notes |
|---|---|---|
| `infra/component_registry.json` | ✅ Done | postgres + redis entries |
| `url_shortener` — failure_spec.json (4 states) | ✅ Done | All 4 states have failure_spec.json |
| `url_shortener` — docker-compose.yml (4 states) | ⚠️ To be removed | Replaced by failure_spec.json as single source of truth |
| `url_shortener` — app code (env-activated) | ✅ Done | integrations/cache.py pattern working |
| `infra/failure_spec.schema.json` | ✅ Done | Portable subset schema |
| `infra/supabase_schema.sql` | ✅ Done | Supabase saved_sessions table + RLS |
| Other 7 scenarios | ❌ Not started | Deferred — url_shortener first |

### Backend (`backend/`)

| File | Status | Notes |
|---|---|---|
| `session_backend.py` | ✅ Done | Protocol + ComponentSpec/ExecHandle/SessionHealth/HealthCheck |
| `backends/docker_backend.py` | ✅ Done | httpx against Docker Engine REST API /v1.43/ |
| `backends/docker_exec.py` | ✅ Done | Docker multiplex framing (8-byte header) |
| `backends/fly_backend.py` | ✅ Done | httpx against Fly Machines API |
| `main.py` | ✅ Done | SessionBackend Protocol throughout, auth endpoints, ownership checks |
| `session_manager.py` | ✅ Done | Orchestrator only, delegates to SessionBackend + persistence |
| `metrics_collector.py` | ✅ Done | Uses backend.exec_in_component(), no subprocess |
| `auth.py` | ✅ Done | Supabase magic-link, JWT verify, X-User-Tag fallback |
| `persistence.py` | ✅ Done | Supabase Postgres + JSON file fallback |
| `tests/test_session_backend_contract.py` | ✅ Done | ~14 contract tests parametrized over backends |

### Frontend (`systemcraftUI-v2/`)

| Component | Status | Notes |
|---|---|---|
| Core panels (Diagram, Code, Terminal, AI, Logs, Tutor) | ✅ Built | Working end-to-end for url_shortener |
| Terminal WebSocket | ✅ Done | Uses SessionBackend exec_in_component() |
| Concept-first route (`/concept/:slug`) | ✅ Done | ConceptRoute + ConceptBootPage.jsx wired in App.jsx |
| Scenario-first route (`/scenario/:id`) | ✅ Done | ScenarioRoute in App.jsx |
| KB sidebar | ❌ Not started | Deferred |

---

## Known Issues

- **Metrics numbers need verification** — commit `a22f4f5` notes "numbers seems wrong." Verify once SessionBackend rewrite lands.
- **Concept-first navigation UI** — backend supports it (POST /session/create with boot_state), frontend routes not yet built.
- **P1 pre-launch items** — prompt caching, image registry, frontend deploy, observability, CI/CD pipeline remain.
