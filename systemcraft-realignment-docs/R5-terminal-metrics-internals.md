# R5 — Terminal / metrics / internals per-container

**Goal:** finish wiring the per-component surfaces (terminal, live stats, internals
windows) to the per-component containers, and retire the in-container terminal multiplexer
that only existed because everything shared one container.

**Risk:** Low. These paths are **already component-keyed** — they just need the
per-component container that R2 now provides.

## Terminal

- The terminal WebSocket route `main.py:1025`
  (`@app.websocket("/api/session/{session_id}/terminal/{service}")`) already takes
  `service` and calls `backend.exec_in_component(bid, service, shell_cmd, tty=True)`
  (`main.py:1100`). After R2, `exec_in_component` execs into `sc_<id>_<service>` directly.
  **No route change needed** — just confirm `service` values match component names
  (`postgres`, `redis`, `kafka`, `app`).
- `main.py:378` computes the terminal tab list from `running` components — already correct
  for multi-component.
- **Retire `term_service.py`** (`infra/images/shared/term_service.py`, copied into each
  component image) **only if** `docker exec`-per-container fully covers what the in-image
  multiplexer did. It exists because the single container needed an in-process way to fan
  out shells per "service"; with one container per component, `exec_in_component` is enough.
  Audit usages first: `grep -rn term_service infra/ backend/`.

## Metrics / stats

- `backend.stats(session_id, component)` is per-component (Protocol `session_backend.py:255`).
  After R2 it should be a plain `GET /containers/sc_<id>_<component>/stats?stream=false`.
  The old supervisord `/proc`-parsing aggregate fallbacks (`docker_backend.py:879–933`) are
  removed in R2 — confirm nothing here still expects per-process splitting.
- `metrics_collector.py` exec-based collectors (`_exec_in_backend`, kafka/redis/postgres
  internals) already pass a `component` and run via `backend.exec_in_component` — they now
  hit the right container automatically.

## Internals windows

- `/internals/{redis,postgres,kafka,cassandra,elasticsearch}` (in `main.py`) each exec a
  CLI inside the named component (e.g. `kafka-consumer-groups.sh`, `redis-cli`,
  `pg_stat_activity`). With per-component containers these resolve to the component's own
  container — confirm the binaries exist **in the component image** (e.g. `redis-cli` is in
  `sc/redis`, `psql` in `sc/postgres`, `kafka-*.sh` in `sc/kafka`). The R1 component images
  already bundle dev tooling; verify the kafka image includes `/opt/kafka/bin`.

## Verification

- Open each terminal tab in the UI for a booted multi-component scenario; confirm a live
  shell in the right container (`hostname` inside == component name).
- `GET /api/session/{id}/internals/postgres` and `/internals/kafka` return real JSON.
- Live metrics stream shows per-component CPU/mem that matches `docker stats`.
- `pytest tests/ -q` green.

## Done when

Terminal, stats, and internals all operate against per-component containers, the
in-image `term_service.py` multiplexer is removed (if redundant), and the UI shows live
per-component shells + internals for a multi-component scenario on both backends.
