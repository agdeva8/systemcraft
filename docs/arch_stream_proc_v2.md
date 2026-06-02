# arch_stream_proc_v2 — Redesign: "Add Kafka to fix" + backend-driven topology

Source-of-truth spec for the stream_proc redesign. Delegates have NO conversation history — build from THIS file + the cited current files.

Repo root: `/Users/deva/Documents/Projects/systemcraft`. Python 3.11, FastAPI. Frontend: React + Vite in `systemcraftUI-v3/`.

## Why

Old stream_proc started WITH kafka (1 partition, lag failure). Product decision: make it a system-design exercise like url_shortener — the base state is broken WITHOUT the datastore, user ADDS it to fix. For stream_proc the added component is **Kafka**, and it fixes a **synchronous DB-write overload** by decoupling writes (async).

Also: topology (what is base vs addable per scenario+state) must be owned by the BACKEND and delivered to the frontend, not hardcoded in `systemcraftUI-v3/src/lib/scenarioConfig.js`.

## New state machine (stream_proc)

Exactly TWO states:

### `state0_baseline` — no kafka, sync-write overload (BROKEN)
- Components: `app` + `postgres` only. NO kafka.
- App `INGEST_MODE=sync`: every `POST /ingest` performs a SYNCHRONOUS upsert into Postgres (`event_counts`), holding a pooled DB connection for the duration of the write.
- Failure engineering: `DB_POOL_SIZE=5`, Postgres `max_connections=20`. Under high concurrent ingest the pool is exhausted → requests queue/timeout.
- Expected at load (~250 k6 VUs hammering `POST /ingest`):
  - `db_connections_waiting > 0`
  - `latency_p99 > 500ms`
  - `error_rate > 2%` (pool checkout timeout)
  - postgres CPU not saturated (pool is the bottleneck, not CPU)

### `state1_kafka` — kafka added, async decouple (FIXED)
- Components: `app` + `postgres` + `kafka`.
- App `INGEST_MODE=async` (i.e. `ENABLE_KAFKA=true`): `POST /ingest` produces to kafka topic `events` and returns immediately (no DB hold). `consumer.py` drains kafka → Postgres asynchronously (batched upsert).
- `KAFKA_PARTITIONS=6`, `KAFKA_CONSUMERS=6`.
- Expected at same load:
  - ingest `latency_p99 < 50ms`
  - `error_rate = 0`
  - kafka consumer lag drains to near-zero in steady state
  - postgres write load smoothed (batched by consumer)

The transition `state0_baseline → state1_kafka` is what "Add Kafka" performs.

## App contract (infra/scenarios/stream_proc/app/)

Current `main.py` always produces to kafka. Redesign so it supports BOTH paths via env:

- Read `INGEST_MODE` (default `async`) OR derive from `ENABLE_KAFKA`. Pick ONE env and document it; `INGEST_MODE=sync|async` preferred.
- `POST /ingest` (body optional — dataset replay already implemented in T3, keep it):
  - `sync` mode: synchronous upsert into `event_counts` using the PG pool (increment count for `event_type`). Return after commit. NO kafka calls.
  - `async` mode: produce to kafka topic `events` (current behavior). Consumer drains.
- Lifespan: in `sync` mode DO NOT call `_ensure_topic`, DO NOT start consumers, DO NOT init the kafka producer. Only init the PG pool + load dataset. In `async` mode, current behavior.
- `consumer.py`, `db.py`, `metrics.py`: only touch if needed for the sync upsert (db.py may need an `upsert_event(event_type)` helper). Keep `event_counts` schema.
- `/health` and `/metrics` must not crash in sync mode (kafka lag = 0/absent when no kafka).

Keep `data/events.ndjson` replay working in both modes.

## Infra layout

Images use the layered model: `Dockerfile.base` (tag `sc/stream_proc-base:latest`) + per-state `Dockerfile FROM base`. Base MUST be built with the LEGACY builder so the backend's on-demand `DOCKER_BUILDKIT=0` state builds can `FROM` it:
```
DOCKER_BUILDKIT=0 docker build -t sc/stream_proc-base:latest -f infra/images/stream_proc/Dockerfile.base .
```

- `infra/images/stream_proc/state0_baseline/Dockerfile` — sets sync env, postgres+app only.
- RENAME `infra/images/stream_proc/state1_partitioned/` → `infra/images/stream_proc/state1_kafka/`. Sets async env, kafka enabled, 6 partitions/6 consumers.
- `infra/images/stream_proc/init.sh` — must conditionally start kafka only when `ENABLE_KAFKA=true`/async; in sync mode kafka/zookeeper supervisor programs autostart=false. Postgres always on. Apply `DB_POOL_SIZE`, `PG_MAX_CONNECTIONS`.
- `infra/scenarios/stream_proc/state0_baseline/failure_spec.json` — sync-overload machine_config + expected (above). NO kafka in components.
- `infra/scenarios/stream_proc/state1_kafka/failure_spec.json` — kafka async machine_config + expected. (rename/replace the old state1_partitioned spec.)
- k6 scripts per state: `POST /ingest` with empty body (dataset replay), ~250 VUs.

The backend boots from `failure_spec.json` `machine_config`, NOT docker-compose. Match the existing url_shortener failure_spec.json shape (read `infra/scenarios/url_shortener/state0_baseline/failure_spec.json` for the exact schema: machine_config env vars, image tag, components list, expected metrics).

Image tags the backend expects: `sc/stream_proc-state0_baseline:latest`, `sc/stream_proc-state1_kafka:latest` (pattern `sc/{scenario}-{state}:latest`).

## Backend topology API (backend/)

Backend becomes the source of truth for diagram topology.

In `backend/catalog_data.py` add:
```python
SCENARIO_TOPOLOGY = {
  "url_shortener": {
    "state0_baseline": {"base": ["app","postgres"],
                        "addable": [{"id":"redis","name":"Redis","port":":6379","addsState":"state1_cache","fixLabel":"Add Redis cache"}]},
    "state1_cache":   {"base": ["app","postgres","redis"], "addable": []},
    "state2_thundering_herd": {"base": ["app","postgres","redis"], "addable": []},
    "state3_hotkey":  {"base": ["app","postgres","redis"], "addable": []},
  },
  "stream_proc": {
    "state0_baseline": {"base": ["app","postgres"],
                        "addable": [{"id":"kafka","name":"Kafka","port":":9092","addsState":"state1_kafka","fixLabel":"Add Kafka — decouple writes"}]},
    "state1_kafka":   {"base": ["app","postgres","kafka"], "addable": []},
  },
}

def get_topology(scenario, state):
    sc = SCENARIO_TOPOLOGY.get(scenario, {})
    return sc.get(state, {"base": ["app","postgres"], "addable": []})
```
(`client` node is implicit in the frontend; base lists backend/datastore components.)

Extend `GET /api/session/{id}/manifest` (backend/main.py ~line 337) to ADD a `topology` field:
```python
from catalog_data import get_topology
topo = get_topology(scenario, state)
# ...
return {... existing fields ..., "topology": topo}
```
Keep all existing manifest fields (scenario,state,datastores,terminals,internals,code_files). `datastores`/`terminals`/`internals` should stay consistent with `topology.base` (datastores present in the current state).

"Add component" reuses the existing state-transition endpoint: frontend POSTs `POST /api/session/{id}/state {state: addsState}`. No new add endpoint needed. Confirm that endpoint boots the new component image.

Add/extend tests in `backend/tests/test_scenario_manifest.py`: assert manifest includes `topology` with `base` and `addable`, and that stream_proc state0_baseline addable contains kafka with addsState `state1_kafka`. Run `pytest tests/test_scenario_manifest.py -q`.

## Frontend (systemcraftUI-v3/) — Wave 2, build AFTER topology API exists

Driven by `manifest.topology`. Remove `scenarioConfig.js` hardcoding (or reduce it to pure visual defaults like icons/colors keyed by component id).

1. `src/panels/DiagramPanel.jsx`:
   - REMOVE the undo/redo buttons (top-left arrows).
   - Running nodes = `client` + `manifest.topology.base` (each datastore node clickable → its inspector; gate by `manifest.internals`).
   - Addable components = `manifest.topology.addable` → render each as a system-design-style "ghost"/pending node with a clear **Add** affordance and its `fixLabel`. Connect with a proper PIPE/edge (not the current redis-ghost look) — like a real system-design diagram (dashed-until-added, solid after; labeled pipe). Clicking Add → `POST /api/session/{id}/state {state: addable.addsState}` then re-fetch manifest.
   - Generic: NO `if scenario===...` / `if kafka`. Everything from manifest.topology.
2. Load/traffic console — NEW panel or terminal tab "Load" (distinct from app/postgres shells): show traffic in/out — req/s sent, events produced, events consumed, error rate — sourced from the metrics stream (`messages_produced_total`, `messages_consumed_total`, `produce_rate_per_sec`, `consume_rate_per_sec`, error rate) and the traffic dial value. This is the "load service console" the user asked for.
3. Stop-load lifecycle: the traffic/load control must show a transitional **stopping** state then **stopped** (not instant). Wire to the traffic endpoint.
4. Terminal "reconnecting in 1 sec" loop: investigate `src/panels/TerminalPanel.jsx` WebSocket reconnect — app/postgres shells reconnect every 1s. Fix the loop (likely WS URL or service-name mismatch for the new component set).

## Build/verify

- Build images: add/fix lines in `scripts/build-images.sh` for `sc/stream_proc-base`, `sc/stream_proc-state0_baseline`, `sc/stream_proc-state1_kafka` (correct tags matching `sc/{scenario}-{state}:latest`). Base via `DOCKER_BUILDKIT=0`.
- Headless gate (the real proof): boot state0_baseline via backend, drive ~250 VUs at `/ingest`, confirm pool-exhaustion failure (waiting>0, p99>500ms, errors>2%). Transition to state1_kafka ("add kafka"), confirm recovery (p99<50ms, errors=0, lag drains).
- Backend on `http://localhost:8000` (run `.venv/bin/uvicorn main:app --port 8000`). Frontend vite on `:5175`.
