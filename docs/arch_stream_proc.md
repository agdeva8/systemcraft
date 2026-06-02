# Arch Doc — `stream_proc` (Kafka) Scenario — Minimal 2-State Proof

**Status:** build spec for delegates. Scope = 2 states (proof run). Mirror the existing
`url_shortener` scenario exactly in structure. When in doubt, copy the url_shortener pattern.

## Goal

Add the `stream_proc` scenario (Analytics Pipeline vehicle) introducing **Kafka** as a new
datastore. Two states:

| State | Concept | Behaviour |
|-------|---------|-----------|
| `state0_baseline` | kafka-partitions | 1 partition, 1 consumer. k6 produces ~400 msg/s. Consumer ceiling ~150/s → **consumer lag grows unbounded**. The broken baseline. |
| `state1_partitioned` | (fix) | 6 partitions, consumer group of 6. Same 400 msg/s → lag drains and stays low. Healthy. |

Vehicle: analytics pipeline. Producer ingests click/view events; consumer reads partitions,
aggregates per-event-type counts, writes to Postgres.

## Architecture recap (READ THE TEMPLATE)

Single-container-per-session, supervisord runs all services. Layered image:
- `infra/images/url_shortener/Dockerfile.base` — base fat image (python+pg+redis+supervisor).
- `infra/images/url_shortener/state0_baseline/Dockerfile` — `FROM base`, sets ENV, copies init.sql.
- `infra/images/url_shortener/init.sh` — entrypoint: generates pg config, initdb first-boot,
  writes `/etc/app_env`, generates supervisor program confs from env, `exec supervisord`.
- `infra/images/url_shortener/supervisord.conf`, `programs/*.conf`, `term_service.py`, `.zshrc`, `.psqlrc`.
- `infra/scenarios/url_shortener/app/` — the vehicle app (`main.py`, `db.py`, `metrics.py`, `backends/`).
- `infra/scenarios/url_shortener/state0_baseline/{failure_spec.json,k6_script.js}` — per-state infra.

Backend boot path:
- `backend/session_manager.py` reads `infra/scenarios/{scenario}/{state}/failure_spec.json`
  → `machine_config` → ComponentSpec → `backend/backends/docker_backend.py` pulls/creates ONE
  container from the first component's image. supervisord runs everything inside.
- `k6_script.js` per state drives load (TARGET_URL env → app at :8080).
- `backend/metrics_collector.py` `postgres_internals`/`redis_internals` docker-exec CLI tools,
  parse stdout → dict. `backend/main.py` exposes `GET /api/session/{id}/internals/{datastore}`.
- Terminal: `backend/main.py` `shell_map` maps service→shell cmd (kafka already → zsh).
  `CHEATSHEETS` dict has kafka commands already.
- Catalog: `backend/catalog_data.py` lists scenarios+concepts, `enabled` flag gates UI.

## Naming conventions (match url_shortener)

- Image tags: `sc/stream_proc-base:latest`, `sc/stream-proc-state0:latest`, `sc/stream-proc-state1:latest`.
- DB name: `analytics`. PG user `postgres`, trust auth, localhost.
- App port 8080, /metrics + /health + /logs endpoints. Term service port 8765.
- Kafka: KRaft mode (NO Zookeeper), single broker, `localhost:9092`. Topic `events`.
  Consumer group `analytics`. `KAFKA_HEAP_OPTS=-Xmx512m -Xms256m`.

## Container resource envelope

Kafka JVM is heavy. Per-state `failure_spec.json` `machine_config`:
- `memory_mb: 2048`, `nano_cpus: 1500000000` (1.5 CPU) for the single app component.
- Kafka heap capped 512m. Postgres `shared_buffers=32MB`.

---

## Task Pro-1 — Base image + analytics app

### App: `infra/scenarios/stream_proc/app/`
Mirror `infra/scenarios/url_shortener/app/` structure. Files: `main.py`, `db.py`, `metrics.py`,
`requirements.txt`, `backends/__init__.py`, plus a consumer module.

`requirements.txt`: fastapi, uvicorn, pydantic, psycopg2-binary, confluent-kafka (or kafka-python — pick confluent-kafka for speed), websockets.

`main.py` (FastAPI, mirror url_shortener logging/middleware/lifespan):
- `POST /ingest` body `{event_type: str, user_id: str}` → produce JSON msg to topic `events`
  (key = user_id for partitioning). Increment `messages_produced`.
- `GET /health` → `{status, partitions, consumers, lag, produced, consumed}`.
- `GET /metrics` (PlainTextResponse, Prometheus text) — MUST emit:
  ```
  messages_produced_total <n>
  messages_consumed_total <n>
  kafka_consumer_lag <n>            # sum LAG across partitions for group analytics
  kafka_partition_count <n>
  kafka_consumer_count <n>          # active members in group
  produce_rate_per_sec <f>
  consume_rate_per_sec <f>
  pg_aggregate_rows <n>
  ```
  Compute lag by querying Kafka admin (confluent-kafka AdminClient list_consumer_group_offsets
  + get_watermark_offsets) OR shell out to `kafka-consumer-groups.sh --describe`. Prefer admin client.
- `GET /logs?since=&limit=&grep=` — copy url_shortener LOG_BUFFER/BufferHandler verbatim.
- lifespan: init PG pool, create topic `events` with `KAFKA_PARTITIONS` (env, default 1) partitions,
  start `KAFKA_CONSUMERS` (env, default 1) consumer threads in group `analytics`.

Consumer (thread or asyncio task), `KAFKA_CONSUMERS` of them:
- subscribe topic `events`, group `analytics`.
- per message: parse, UPSERT into PG `event_counts(event_type, cnt)` (`INSERT ... ON CONFLICT (event_type) DO UPDATE SET cnt=cnt+1`), commit offset.
- Throughput ceiling for state0 comes naturally from 1 partition + PG write latency. Do NOT add
  artificial sleep in baseline — single partition serialization is the ceiling. If 1 consumer on 1
  partition still keeps up with 400/s in testing, add a small `time.sleep(0.004)` per message so
  ceiling ≈150/s. (Architect will tune this number during integration.)

`db.py`: copy url_shortener `db.py` pattern (psycopg2 ThreadedConnectionPool, `init_pool`,
`get_pool_stats`, `close_pool`). DB name `analytics`. `init.sql` creates `event_counts` table.

### Base image: `infra/images/stream_proc/`
Mirror `infra/images/url_shortener/` but add Kafka. Files:
- `Dockerfile.base`:
  - `FROM python:3.11-slim-bookworm`
  - apt install: zsh, vim nano less tree jq wget git lsof net-tools dnsutils iputils-ping htop,
    zsh-syntax-highlighting zsh-autosuggestions, postgresql-15 postgresql-client-15,
    **default-jre-headless** (or openjdk-17-jre-headless), supervisor, libpq-dev, curl procps ca-certificates.
  - Download Kafka: `wget` apache kafka 3.7.x binary tgz (Scala 2.13), extract to `/opt/kafka`,
    symlink `/opt/kafka/bin/*` onto PATH. (Use a stable mirror, e.g. `https://archive.apache.org/dist/kafka/3.7.1/kafka_2.13-3.7.1.tgz`.)
  - pip install app requirements + websockets.
  - COPY `infra/scenarios/stream_proc/app /app`, WORKDIR /app.
  - COPY supervisord.conf, term_service.py (copy from url_shortener verbatim), init.sh, .zshrc, .psqlrc.
  - EXPOSE 8080 5432 9092 8765.
  - ENTRYPOINT `/init.sh`.
- `supervisord.conf`: copy url_shortener verbatim.
- `term_service.py`, `.zshrc`, `.psqlrc`: copy url_shortener verbatim.
- `init.sh`: copy url_shortener init.sh, then ADAPT:
  - DB name `analytics` not `urlshortener`.
  - Remove redis blocks.
  - Add **Kafka KRaft single-node** bootstrap before supervisord:
    - On first boot: `KAFKA_CLUSTER_ID=$(/opt/kafka/bin/kafka-storage.sh random-uuid)`,
      write `/opt/kafka/config/kraft/server.properties` (KRaft combined broker+controller,
      `node.id=1`, `process.roles=broker,controller`, `controller.quorum.voters=1@localhost:9093`,
      `listeners=PLAINTEXT://:9092,CONTROLLER://:9093`, `advertised.listeners=PLAINTEXT://localhost:9092`,
      `log.dirs=/var/lib/kafka/data`, `num.partitions=${KAFKA_PARTITIONS:-1}`,
      heap via `KAFKA_HEAP_OPTS`), then `kafka-storage.sh format -t $CLUSTER_ID -c <props>`.
    - Generate `/etc/supervisor/conf.d/kafka.conf` program: command runs
      `/opt/kafka/bin/kafka-server-start.sh <props>`, priority=10 (before app), autostart=true,
      env `KAFKA_HEAP_OPTS="-Xmx512m -Xms256m"`. Postgres priority=10 too, app priority=30.
    - App must wait for kafka: app lifespan should retry topic creation until broker up.
  - `/etc/app_env` exports: `DATABASE_URL`, `DB_POOL_SIZE`, `KAFKA_BOOTSTRAP=localhost:9092`,
    `KAFKA_PARTITIONS`, `KAFKA_CONSUMERS`, `EVENT_PROCESS_DELAY_MS` (default 0), `LOG_SAMPLE_RATE`.
  - app supervisor program command: `/bin/bash -c ". /etc/app_env && exec uvicorn main:app --host 0.0.0.0 --port 8080"`.
- `programs/` confs optional (init.sh generates them inline like url_shortener does — prefer inline generation in init.sh).

### Self-test (Pro-1)
Build base locally: `docker build --platform linux/amd64 -t sc/stream_proc-base:latest -f infra/images/stream_proc/Dockerfile.base .`
Then a throwaway state0 layer, `docker run`, wait ~40s, `curl localhost:8080/health` and `/metrics`
showing kafka up + partitions. Produce a few events via `/ingest`, confirm `messages_consumed_total`
climbs and `pg_aggregate_rows` > 0. Return summary + curl output.

---

## Task Pro-2 — `kafka_internals` parser + endpoint

In `backend/metrics_collector.py` add `async def kafka_internals(backend, session_id) -> dict`,
mirroring `postgres_internals` (line ~216). Use `_exec_in_backend(backend, session_id, "kafka", cmd)`
where the container service name for exec is the single container (use same component name the
terminal uses — `kafka`; the docker_backend execs into the one container regardless). Run:
- `/opt/kafka/bin/kafka-consumer-groups.sh --bootstrap-server localhost:9092 --describe --group analytics`
  → parse columns `TOPIC PARTITION CURRENT-OFFSET LOG-END-OFFSET LAG CONSUMER-ID HOST CLIENT-ID`.
- `/opt/kafka/bin/kafka-topics.sh --bootstrap-server localhost:9092 --describe --topic events`
  → parse partition count + replicas.

Return dict:
```python
{
  "available": True,
  "topic": "events",
  "partitions": [{"partition": 0, "current_offset": int, "log_end_offset": int, "lag": int, "consumer": str}, ...],
  "total_lag": int,
  "partition_count": int,
  "consumer_count": int,   # distinct CONSUMER-IDs
  "group": "analytics",
}
```
Handle "no group / not ready" gracefully → `{"available": False, "error": "..."}`.

In `backend/main.py`, add endpoint mirroring `internals_redis` (line ~1070):
```python
@app.get("/api/session/{session_id}/internals/kafka")
async def internals_kafka(session_id: str):
    if not session_manager.get_session_info(session_id):
        raise HTTPException(status_code=404, detail="session not found")
    backend = session_manager.backend
    if not backend:
        raise HTTPException(status_code=503, detail="no backend loaded")
    return await mc.kafka_internals(backend, session_id)
```

### Self-test (Pro-2)
`cd backend && python -c "import metrics_collector, main"` (imports clean). Add/adjust a unit test
in `backend/tests/` that feeds sample `kafka-consumer-groups.sh --describe` stdout to a parse helper
and asserts lag/partition parsing. `pytest tests/ -v`.

---

## Task Flash-2 — State layers + failure specs + k6

### `infra/images/stream_proc/state0_baseline/Dockerfile`
```dockerfile
FROM sc/stream_proc-base:latest
ENV KAFKA_PARTITIONS=1 KAFKA_CONSUMERS=1 EVENT_PROCESS_DELAY_MS=4 \
    DB_POOL_SIZE=20 PG_MAX_CONNECTIONS=100
COPY infra/scenarios/stream_proc/app/init.sql /docker-entrypoint-initdb.d/init.sql
RUN /preinit-postgres.sh
```
(If url_shortener has no `preinit-postgres.sh` equivalent need, copy that file into stream_proc image dir too — check; Pro-1 should have copied it.)

### `infra/images/stream_proc/state1_partitioned/Dockerfile`
Same but `ENV KAFKA_PARTITIONS=6 KAFKA_CONSUMERS=6 EVENT_PROCESS_DELAY_MS=4`.

### `infra/scenarios/stream_proc/state0_baseline/failure_spec.json`
Mirror url_shortener failure_spec shape:
```json
{
  "state": "state0_baseline",
  "description": "1 partition, 1 consumer. Producer at ~400 msg/s exceeds single-consumer ceiling (~150/s) → consumer lag grows unbounded.",
  "components": { "running": ["kafka", "postgres", "app"], "addable": [], "required_to_advance": [] },
  "machine_config": {
    "app": {
      "image": "sc/stream-proc-state0:latest",
      "memory_mb": 2048,
      "nano_cpus": 1500000000,
      "environment": {
        "DATABASE_URL": "postgresql://postgres@localhost:5432/analytics",
        "KAFKA_BOOTSTRAP": "localhost:9092",
        "KAFKA_PARTITIONS": "1",
        "KAFKA_CONSUMERS": "1",
        "EVENT_PROCESS_DELAY_MS": "4",
        "DB_POOL_SIZE": "20"
      }
    }
  },
  "failure_thresholds": {
    "kafka_consumer_lag_gt": 1000,
    "kafka_partition_count_eq": 1,
    "consume_rate_per_sec_lt": 200
  },
  "note": "Lag is the bottleneck — single partition serializes consumption. Adding consumers does nothing until partitions increase."
}
```

### `infra/scenarios/stream_proc/state1_partitioned/failure_spec.json`
partitions=6, consumers=6, thresholds `kafka_consumer_lag_lt: 200`, `kafka_partition_count_eq: 6`,
`consume_rate_per_sec_gt: 380`. components `required_to_advance: []`.

### `k6_script.js` (both states)
Mirror url_shortener k6: `constant-arrival-rate`, `rate = __ENV.K6_RPS || 400`, POST `/ingest`
with random `{event_type, user_id}` (event_type from a small set: view/click/scroll/share,
user_id random 1..10000). Same options/thresholds skeleton. TARGET_URL env.

### Self-test (Flash-2)
`python -c "import json; [json.load(open(p)) for p in ['infra/scenarios/stream_proc/state0_baseline/failure_spec.json','infra/scenarios/stream_proc/state1_partitioned/failure_spec.json']]"`
prints no error.

---

## Task Flash-1 — Enable catalog

In `backend/catalog_data.py`:
- Set `enabled: True` on the `stream_proc` scenario entry (currently `enabled: False`).
- Set `enabled: True` on the `kafka-partitions` concept (state0_baseline). Leave
  `at-least-once-delivery` and `offset-management` as `enabled: False` (not built in this 2-state proof).
- Set `enabled: True` on the `kafka` datastore card.
- Ensure `stream_proc` `states` count and `target` (`kafka-partitions`) are consistent.
Do NOT touch other scenarios.

### Self-test (Flash-1)
`cd backend && python -c "import catalog_data; print('ok')"`.

---

## Integration (architect + test agents, after delegates)

1. Extend `scripts/build-images.sh` to build `sc/stream_proc-base`, `sc/stream-proc-state0`, `sc/stream-proc-state1`. Run it.
2. Stage 1 (Flash agent): boot backend, `POST /api/session/create {scenario:"stream_proc", boot_state:"state0_baseline"}`, wait boot, curl `/health`, `/internals/kafka`, `/metrics`. PASS/FAIL.
3. Run k6 at 400 rps for 90s against state0 → verify `kafka_consumer_lag > 1000`. Switch to state1 → verify lag drains < 200. Tune `EVENT_PROCESS_DELAY_MS` / `K6_RPS` until specs fire.
4. Stage 2 (Pro+chrome): concept-first golden path — open `/concept/kafka-partitions`, see lag climb, open kafka terminal, run `kafka-consumer-groups.sh --describe`, advance to fix, lag drains.
