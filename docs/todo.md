# TODOs

Concrete next actions, ordered. Each maps to a section of the production plan (`/Users/deva/.claude/plans/check-docs-and-code-wiggly-ocean.md`).

## Backend abstraction (P0 — must land first, in this order)

1. **Create `backend/session_backend.py`** — `SessionBackend` Protocol + `ComponentSpec`, `ExecHandle`, `SessionHealth`, `HealthCheck` dataclasses + normalized error hierarchy (`SessionBackendError`, `ComponentBootError`, `ComponentNotFoundError`, `ExecError`, `QuotaExceededError`, `NetworkError`). ~200 LOC. See `design-decisions.md` "SessionBackend Protocol".
2. **Create `backend/tests/test_session_backend_contract.py`** — pytest, parametrized over backends, ~20 tests covering create/destroy round-trip, idempotent add, replace-preserves-siblings, exec round-trip, normalized errors, logs stream, health.
3. **Create `backend/backends/docker_backend.py`** — httpx against the Docker Engine REST API at `/v1.43/` via Unix socket transport. **Do not import the `docker` SDK.** Must pass the contract test suite.
4. **Create `backend/backends/docker_exec.py`** — implements Docker's HTTP hijack + multiplex framing (8-byte headers) to expose `ExecHandle` and `AsyncIterator[bytes]` for logs. Encapsulated; never leaks upward.
5. **Create `backend/backends/fly_backend.py`** — httpx against `https://api.machines.dev/v1/`. One Fly app per session (`sc-<session_id>`). Must pass the same contract test suite against a Fly staging app.
6. **Update `backend/requirements.txt`** — remove `docker`, add `httpx[http2]`, `websockets`.
7. **Refactor `backend/session_manager.py`** — orchestrator only. Reads env var to pick backend; reads `failure_spec.json` and `component_registry.json`; validates `addable`; polls `get_health()` for boot ordering. No platform-specific code.

## Infra migration (P0)

8. **Create `infra/component_registry.json`** — one entry per component: `image`, `memory_mb`, `cpus`, `app_env_key`, `app_env_template`, `opens_file`.
9. **Create `infra/failure_spec.schema.json`** — JSON Schema for the portable subset (`image`, `cmd`, `env`, `memory_mb`, `cpus`, `ports`, `restart_policy`, `health_check`). Reject any field not in the subset.
10. **Migrate `infra/scenarios/url_shortener/state{0..3}/`** — replace `docker-compose.yml` with `failure_spec.json` containing `running` / `addable` / `required_to_advance` / `machine_config` / `failure_thresholds`.
11. **Rewrite `infra/scenarios/url_shortener/app/`** — env-activated integration modules (`integrations/cache.py` switches between `backends/redis_cache.py` and `backends/no_cache.py` based on `REDIS_URL`). App must run correctly with only Postgres set.

## Cost guardrails + reaper (P0)

12. **Session lifecycle reaper** — background task that walks all `sc-*` Fly apps every N minutes, destroys any past TTL. State in Postgres, idempotent, survives backend restart.
13. **Per-session Opus call cap** — hard ceiling on `/diagnose` calls per session (~30).
14. **Per-user concurrent session cap** — start at 1.

## Auth + persistence (P0)

15. **Supabase Auth (magic-link)** — replace `saved_sessions.json` with Supabase Postgres. User → sessions → progress schema.
16. **Session ownership checks** — every WebSocket/SSE endpoint verifies session belongs to authenticated user.

## Pre-launch (P1)

17. **Prompt caching on Opus calls** — system prompt + KB context. Single biggest cost lever.
18. **Llama 3.1 8B intent classifier** — gate Opus calls to diagnosis messages only.
19. **Operational observability** — Sentry (errors), Axiom or Grafana Cloud (structured JSON logs), OpenTelemetry traces.
20. **Robust deployment pipeline** — GitHub Actions per the pipeline diagram in the plan (Part 2b). Digest-pinned, staging gate, health-check-before-promotion, auto-rollback.
21. **Image registry pre-warming** — push all stock component images (postgres, redis, kafka, cassandra, elasticsearch, prometheus) to `registry.fly.io`, pin by digest.
22. **Frontend production deploy** — Cloudflare Pages, custom domain, Cloudflare proxy (orange-cloud) in front of Fly backend for free WAF.

## Pre-existing UI fixes (still valid)

- Fix root URL routing: `http://localhost:5173/` should serve the homepage, not `/systemcraft`.
- Update homepage path to be served at `http://localhost:5173/`.

## Hard rules (enforced in code review)

- **No `docker` SDK imports anywhere.** All Docker calls go through `DockerBackend` via httpx.
- **No `subprocess` / shell-out for orchestration.** All exec goes through `session_manager.exec_in_component()`.
- **No Docker-specific fields in `failure_spec.json`.** Schema validation rejects bind mounts, network_mode, cap_add, etc.
- **No hardcoded hostnames in app code.** Apps read connection info from env vars (`DATABASE_URL`, `REDIS_URL`) injected at boot.
- **Contract test suite gates every PR.** Both Docker and Fly backends must pass.
