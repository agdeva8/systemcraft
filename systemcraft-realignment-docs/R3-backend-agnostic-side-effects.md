# R3 — Backend-agnostic component side effects

**Goal:** the one piece of real *business logic* `LIFECYCLE` carried (beyond supervisord
mechanics) must survive its deletion: enabling **kafka** also (a) creates the `events`
topic and (b) flips the app to `INGEST_MODE=async` (+ `KAFKA_PARTITIONS`, `DB_POOL_SIZE`).
Move these so they run on **both** backends. This also **closes the current kafka-on-Fly
gap** (today Fly boots a kafka machine but never creates the topic or flips the app).

**Risk:** Medium. Behavior-affecting for the stream_proc scenario.

## Where the logic lives today

`backend/backends/component_lifecycle.py` → `LIFECYCLE["kafka"]`:
- `pre_commands`: KRaft format (`_KAFKA_KRAFT_FORMAT`)
- `post_commands`: `kafka-topics.sh --create --topic events --partitions 6 --if-not-exists`
- `env_set`: `INGEST_MODE=async, ENABLE_KAFKA=true, KAFKA_PARTITIONS=6, KAFKA_CONSUMERS=6,
  DB_POOL_SIZE=20` (+ `restart_app`)
- `remove.env_set`: revert to sync.

Only `DockerBackend._run_lifecycle` consumes it, and only for non-single_container
scenarios — so for the live (single_container) flow it isn't even hit today.

## Target: split mechanics from business logic

### (a) Topic creation + KRaft format → into the kafka **image**

Bake both into the kafka image's entrypoint (built in R1,
`infra/images/kafka/Dockerfile`):
1. KRaft format on first boot (the `_KAFKA_KRAFT_FORMAT` script, idempotent — it already
   checks `meta.properties`).
2. After the broker is up, create the `events` topic with `--if-not-exists` (idempotent).

This makes "kafka has its topic" a property of **booting the kafka component**, identical
on Docker and Fly. Implement as a small `entrypoint.sh` that starts the broker, waits for
port 9092, runs the topic create, and `wait`s on the broker process.

### (b) App env flips → via the existing registry mechanism

`SessionManager.add_component` (`session_manager.py:583`) already applies
`component_registry.json[component].app_env_key` / `app_env_template` to the app
**backend-agnostically** (via `backend.inject_env`). Extend the registry's `kafka` entry to
carry the full app-env delta instead of a single key, OR add an `app_env_set` /
`app_env_unset` block that `add_component`/`remove_component` apply on both backends:

```jsonc
"kafka": {
  "image": "sc/kafka:latest",
  "app_env_set":   {"INGEST_MODE":"async","ENABLE_KAFKA":"true","KAFKA_PARTITIONS":"6",
                    "KAFKA_CONSUMERS":"6","DB_POOL_SIZE":"20"},
  "app_env_unset_on_remove": ["KAFKA_PARTITIONS","KAFKA_CONSUMERS"],
  "app_env_revert": {"INGEST_MODE":"sync","ENABLE_KAFKA":"false","DB_POOL_SIZE":"5"}
}
```

Then in `SessionManager.add_component` after booting the component:
```python
env_set = reg.get("app_env_set")
if env_set:
    await self._backend.inject_env(self._bid(session_id), "app",
                                   self._interpolate_env(env_set, session_id))
```
and the mirror in `remove_component`. `inject_env` already recreates the app with new env
on both backends (Docker after R2; Fly today).

> This removes the *only* reason `LIFECYCLE` needs to exist after R2 — confirming R2 can
> delete `component_lifecycle.py`.

## Verification

- Boot stream_proc and enable kafka under **`SESSION_BACKEND=docker`** and **`=fly`**:
  - `kafka-topics.sh --describe --topic events` shows 6 partitions on both;
  - the app container/machine env has `INGEST_MODE=async`;
  - `GET /api/session/{id}/internals/kafka` returns partition/lag JSON (not 500).
- `pytest tests/ -q` green (the kafka *parser* tests in `test_metrics_parse.py` are
  unaffected; they test parsing, not orchestration).

## Done when

Topic creation is a property of the kafka image, app-env flips are driven by
`component_registry.json` on both backends, and the kafka scenario behaves identically on
Docker and Fly.
