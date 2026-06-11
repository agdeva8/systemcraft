# R1 — Per-component images + build pipeline

**Goal:** every component (app, postgres, redis, kafka, …) is its own image, so both
backends boot the same images. Retire the per-scenario baked monolith
(`Dockerfile.base` + per-state `Dockerfile`s that bundle postgres+kafka+supervisord).

**Risk:** Medium. Images can exist before anything consumes them, so this ships
independently of R2.

## What already exists (reuse, don't recreate)

- `infra/images/postgres/Dockerfile` — `FROM postgres:15-bookworm`, bakes
  `infra/shared/postgres/init.sql` (seed data), `term_service.py`, a `/sc-entrypoint.sh`,
  and dev shell tooling. **This is the template.**
- `infra/images/redis/Dockerfile` — `FROM redis:7-alpine` + `term_service.py` + entrypoint.
- `infra/images/shared/term_service.py` — the per-container terminal helper (already
  copied into the component images).
- `component_registry.json` already names per-component images (`sc/postgres-urlshortener`,
  `sc/redis`, `sc/url-shortener-app`, `sc/stream_proc-base` for kafka, …). **Make these
  authoritative** (today the single_container boot ignores them and uses the state image).

## What to build

### 1. App images (per scenario)

Create `infra/images/{scenario}/app/Dockerfile` that bakes **only** the app + its Python
deps — no postgres, no kafka, no supervisord. Source the app from
`infra/scenarios/{scenario}/app/`. The app start command and port are **pinned** (taken from
`infra/images/url_shortener/programs/app.conf`):

```dockerfile
FROM python:3.11-slim-bookworm
WORKDIR /app
COPY infra/scenarios/{scenario}/app/requirements.txt /tmp/requirements.txt
RUN pip install --no-cache-dir -r /tmp/requirements.txt && pip install --no-cache-dir websockets
COPY infra/images/shared/term_service.py /term_service.py
COPY infra/scenarios/{scenario}/app /app
EXPOSE 8080 8765
CMD ["uvicorn", "main:app", "--host", "0.0.0.0", "--port", "8080"]
```

> The current per-program env in `app.conf` uses `localhost:5432` (single container). In the
> multi-container model the same value comes from `machine_config["app"].environment` and
> points at the component **by DNS name** (`postgres:5432`, `redis:6379`) — see R2/R4.
> Carry per-state config (`CACHE_TTL`, `DB_POOL_SIZE`, `INGEST_MODE`, …) as **container env**,
> not baked files — this is what lets one app image serve multiple states (R4).

> **Fly already does this for url_shortener.** `scripts/push-fly-images.sh` builds and pushes
> `url-shortener-app`, `postgres-urlshortener`, and `redis` as separate images. So R1 for
> url_shortener is largely "build those same per-component images locally too" rather than
> from scratch; stream_proc still needs its app + kafka images split out of the base.

### 2. Kafka image

Extract the Kafka 3.7.1 + JRE layers currently in
`infra/images/stream_proc/Dockerfile.base` into `infra/images/kafka/Dockerfile`
(`FROM eclipse-temurin:17-jre` or similar). Bake the KRaft format/start as the entrypoint
(the script currently in `component_lifecycle._KAFKA_KRAFT_FORMAT`). Topic creation is
**R3**, not here — but you may add an idempotent `--if-not-exists` topic step to this
image's entrypoint as the R3 landing spot.

### 3. Per-scenario data images where data differs

**Decided** (parent plan §6.1): keep a **per-scenario postgres image with the seed baked in**
where the seed is large/fixed. url_shortener uses `sc/postgres-urlshortener` (already exists,
bakes `infra/shared/postgres/init.sql`, already pushed to Fly). Do **not** seed at boot —
10M rows would make every session boot slow. Use a generic `sc/postgres` only for scenarios
with no large fixed seed (e.g. a fresh-schema scenario).

### 4. Rewrite `scripts/build-images.sh`

Replace the enumerated per-scenario-state `build_image` lines with a **loop over the
per-component image dirs**. Keep the existing `build_image name tag dockerfile` helper.
Sketch:

```bash
# shared/datastore images
build_image "sc/postgres-urlshortener" "sc/postgres-urlshortener:latest" "infra/images/postgres/Dockerfile"
build_image "sc/redis"                 "sc/redis:latest"                 "infra/images/redis/Dockerfile"
build_image "sc/kafka"                 "sc/kafka:latest"                 "infra/images/kafka/Dockerfile"
# per-scenario app images
for d in infra/images/*/app; do
  scen=$(basename "$(dirname "$d")")
  build_image "sc/${scen}-app" "sc/${scen}-app:latest" "$d/Dockerfile"
done
```

> This subsumes the original plan's **Phase D2** (generalize build script).

## Don't delete yet

Leave `Dockerfile.base`, per-state `Dockerfile`s, `supervisord.conf`, `init.sh` in place
until **R2** consumes the new images and the contract/e2e checks pass. R1 only *adds*.

## Verification

- `bash scripts/build-images.sh` builds the per-component set without error.
- `docker run --rm sc/redis:latest` and `sc/postgres-urlshortener:latest` come up healthy
  standalone; `docker run sc/url_shortener-app:latest` starts and listens on 8080 (it will
  fail to reach postgres — that's expected until R2 wires the network).
- `pytest tests/ -q` unaffected (no backend code changed).

## Done when

A per-component image exists for every component named in `component_registry.json`, and
`build-images.sh` builds them via the directory loop.
