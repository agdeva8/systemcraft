# Docker → Fly Model Realignment Plan

**Status:** Design / proposal. Not yet implemented.
**Author:** generated from a code walk of `backend/`, `infra/`, `scripts/`.
**Prereq:** Phase A (test stabilization) and C1 (backend-ci drift gate) are already
committed on branch `stabilize-and-overhaul`.

---

## 1. Why this document exists

While reducing the dual-backend tax we found that the two `SessionBackend`
implementations don't differ by accident — they implement **two different
deployment models**, and the local-dev one (Docker) is the more complex of the
two. The goal here is to make `DockerBackend` mirror `FlyBackend`'s model so that:

- a tech/component is added once (one `ComponentSpec`), behaving identically on both;
- the supervisord/`LIFECYCLE`/`/etc/app_env` machinery and the per-state baked
  "monolith" images can be retired;
- local dev stays fast and offline (Docker), but is faithful to prod (Fly).

> We confirmed there is **no faster "local Fly" path**: Fly has no local Machines
> API emulator; `flyctl` deploys remote Firecracker microVMs. Running the same
> per-component OCI images locally *is* Docker. So the convergence target is
> "Docker runs the same per-component images Fly runs," not "replace Docker."

---

## 2. Current state (verified against the code)

### 2.1 Two models behind one Protocol

`backend/session_backend.py` defines the `SessionBackend` Protocol — the portability
boundary. Two impls:

```
FlyBackend  (prod)        DockerBackend (local dev)
─────────────────         ────────────────────────
1 Fly app  / session      1 container / session
1 machine  / component     ALL components as supervisord
spec → machine config       sub-processes INSIDE that container
(Machines API POST)        spec(s) MERGED into one container
components talk via 6PN     components talk via localhost
   IPv6 (IP rewriting)      LIFECYCLE describes supervisor
                            programs + /etc/app_env rewrites
```

- `FlyBackend.create_session` (`backends/fly_backend.py:345`) boots data machines
  first, collects private IPv6, rewrites `.internal` hostnames → `[ipv6]` in the
  app's env, then boots the app. `add_component` (`:437`) is **fully generic**:
  `_spec_to_machine_config(spec)` → `POST /apps/{app}/machines`. No per-tech branching.
- `DockerBackend.create_session` (`backends/docker_backend.py:456`) **merges** all
  component specs into one `session_spec`, pulls one image, and boots one supervisord
  container. `add_component` (`:547`) runs `_run_lifecycle` → writes a supervisor
  program, `supervisorctl start`, health-wait, `/etc/app_env` rewrite, `restart app`.
  This is the entire reason `backends/component_lifecycle.py` (`LIFECYCLE`,
  `render_supervisor_program`, `build_env_rewrite_argv`) exists.

### 2.2 The orchestration layer already speaks "per-component"

`SessionManager` is **already model-neutral**:

- `_build_component_spec` (`session_manager.py:177`) builds one `ComponentSpec` per
  component from `failure_spec.json#machine_config[component]` + `component_registry.json`,
  and already supports **per-component images** (`machine_config[c].image` >
  `registry[c].image` > spec image), Fly registry rewriting, per-component env, health
  checks, and `hostname=component`.
- `_boot_session` (`:403`) builds a **list** of specs and calls
  `backend.create_session(bid, components, …)`. Fly boots N machines; **Docker collapses
  the list into one container.**
- `add_component`/`remove_component` (`:541`/`:618`) call `backend.add_component(spec)` /
  `backend.inject_env(...)` — both backend-agnostic.

So the abstraction boundary is already in the right place. The divergence is contained
to **`DockerBackend` internals** plus the **image build strategy**.

### 2.3 The catch: every live scenario is `single_container: true`

```
infra/scenarios/url_shortener/state0..3/failure_spec.json   single_container: true
infra/scenarios/stream_proc/state0,1/failure_spec.json       single_container: true
```

When `single_container` is set, `_boot_session` builds **only the "app" spec** and boots
**one** unit using the per-state baked image (e.g. `sc/url-shortener-state1:latest`,
which bakes postgres+redis+app+supervisord). Adding a component then = **`transition_state`
to the next state's baked image** (`session_manager.py:406`), *not* `backend.add_component`.

Implications:
- **The multi-component path is half-built and unexercised by live scenarios.** The
  per-component images in `component_registry.json` (`sc/postgres-urlshortener`, `sc/redis`,
  …) exist but aren't used by the single_container boot; `DockerBackend._run_lifecycle`
  /`LIFECYCLE` isn't hit by the live flow either (adds go through `transition_state`).
- So "realignment" is really: **finish the migration to the multi-component model for
  both backends and retire the baked-monolith + supervisord + LIFECYCLE path.**

### 2.4 Infra image strategy today

- `scripts/build-images.sh` enumerates one `build_image` per scenario-state, building
  `infra/images/{scenario}/Dockerfile.base` then per-state `Dockerfile`s. The base bakes
  *all* runtimes (postgres-15, Kafka+JRE, supervisord, app) into one image —
  see `infra/images/stream_proc/Dockerfile.base`.
- Standalone per-component images already exist as directories:
  `infra/images/postgres/`, `infra/images/redis/` (Dockerfile + entrypoint).
- `infra/images/{scenario}/supervisord.conf`, `init.sh`, `term_service.py` are the
  single-container glue that the realignment retires.

---

## 3. Target architecture

```
                 SessionManager  (unchanged abstraction: list[ComponentSpec])
                          │  create_session(bid, [app, postgres, redis, …])
        ┌─────────────────┴───────────────────┐
        ▼                                       ▼
  FlyBackend (today)                     DockerBackend (AFTER)
  app + 1 machine/component       →     1 user-defined network/session
  6PN IPv6, IP rewriting                1 container/component on it
                                        DNS by container name (postgres, redis…)
                                        add = docker run + attach
                                        remove = docker rm
                                        inject_env = recreate container w/ new env
                                        get_component_ip → None (use hostname)
  ── both run the SAME per-component images (app / postgres / redis / kafka) ──
```

Key model facts that make Docker *simpler* than Fly here: Docker user-defined bridge
networks provide **automatic DNS by container name**, so the app reaches `postgres:5432`
by hostname — **no IP-rewriting phase needed** (unlike Fly's `.internal` workaround).
`get_component_ip` returns `None` and `SessionManager` already falls back to hostname
interpolation (`session_manager.py:251` path).

---

## 4. Migration phases

Each phase is independently shippable and ends with `pytest tests/ -q` green
(the contract suite is the gate; on a Docker-capable host the `[docker]` params run).

### R1 — Per-component images (infra)

- Split each scenario's baked `Dockerfile.base` into per-component images:
  - reuse existing `infra/images/postgres/`, `infra/images/redis/`;
  - add a thin **app** image per scenario (`infra/images/{scenario}/app/Dockerfile`)
    that bakes only the app + its Python deps (no postgres/kafka/supervisord);
  - a **kafka** image (`infra/images/kafka/`) from the Kafka+JRE layers currently in
    `stream_proc/Dockerfile.base`.
- Per-state differences (failure config) move from "a whole new baked image" to **env
  vars / mounted config** on the app container (most failure specs already differ only
  by env + app config, e.g. `CACHE_TTL`, `DB_POOL_SIZE`).
- Rewrite `scripts/build-images.sh` to build the per-component image set (loop over
  `infra/images/*/` rather than per-scenario-state). (This also subsumes the original
  plan's Phase D2.)
- `component_registry.json` already names per-component images — make them authoritative.

**Risk:** states that differ by *data* (e.g. url_shortener's 10M-row postgres) still need
a per-state postgres image or an init step. Keep a per-scenario postgres image where the
seed data differs; parameterize by env where it doesn't.

### R2 — `DockerBackend` multi-container rewrite

Rewrite `backends/docker_backend.py` to mirror `FlyBackend`'s shape:

- `create_session(session_id, components, …)`:
  1. create a user-defined bridge network `sc_{id}` (`POST /networks/create`);
  2. for each non-app spec: `_create_container` + start, attach to the network with
     `hostname=spec.name` (network-scoped alias), wait healthy;
  3. boot the app container last, attached to the same network. **Drop** the spec-merge
     logic (`docker_backend.py:476–489`) and the `image=` monolith param.
- `add_component` = create+start one container on the existing network (delete
  `_run_lifecycle` and the `LIFECYCLE` import).
- `remove_component` = `DELETE /containers/{name}?force=true` (delete the supervisorctl path).
- `inject_env` = recreate the target container (same image, new env) on the network —
  matches the Protocol's "replace container with updated env" note (`session_backend.py:239`).
- `exec_in_component` / `stream_logs` / `stats` — already per-component; point them at
  `{session}_{component}` instead of the single `session` container. `stats` becomes a
  straightforward per-container `/containers/{name}/stats` (drop the supervisord
  `/proc`-parsing fallbacks).
- `get_component_ip` → return `None` (hostname routing).
- `destroy_session` = remove all `sc_{id}_*` containers **and** the `sc_{id}` network.
  `destroy_all_sessions` filters on the `sc_` name prefix (already does) + networks.

**Delete after R2:** `backends/component_lifecycle.py`, the supervisord glue under
`infra/images/{scenario}/` (`supervisord.conf`, `init.sh`, `programs/`).

### R3 — Backend-agnostic component side effects

The one piece of real logic `LIFECYCLE` carried beyond supervisord is **business logic**
that must survive: enabling kafka also (a) creates the `events` topic and (b) flips the
app to `INGEST_MODE=async`. In a multi-container world this belongs **with the component,
not the backend**:

- topic creation → an init/entrypoint step baked into the **kafka image**
  (idempotent `--if-not-exists`), or a one-shot init container;
- app env flips (`INGEST_MODE`, `DB_POOL_SIZE`) → driven by `component_registry.json`'s
  existing `app_env_key`/`app_env_template` mechanism that `SessionManager.add_component`
  (`:583`) already applies backend-agnostically.

This **closes the current kafka-on-Fly gap** (today Fly boots a kafka machine but never
creates the topic / flips the app) as a side benefit.

### R4 — Flip scenarios off `single_container`

- Set `single_container: false` (or remove it) in the `failure_spec.json` files once R1–R3
  land for that scenario, so `_boot_session` (`:406`) takes the per-component path on both
  backends. Do this **one scenario at a time** (url_shortener first — simplest:
  postgres+redis+app), verifying failure specs (see CLAUDE.md checklist) after each.
- Re-point `add_component` for these scenarios away from the `transition_state` baked-image
  hop toward real `backend.add_component`, where it makes sense (e.g. adding redis =
  boot a redis container, inject `REDIS_URL`). Keep `transition_state` for genuine
  *config/data* state changes.

### R5 — Terminal / metrics / internals per-container

- Terminal WS (`main.py:1025`) and `exec_in_component` already key on `service`/component;
  with one container per component, `docker exec` targets `{session}_{service}` directly.
  Retire the in-container `term_service.py` multiplexer if exec-per-container covers it.
- Internals parsers (`/internals/{redis,postgres,kafka,…}`) already exec per-component —
  they just need the component's own container, which now exists.
- Metrics: per-container `docker stats` replaces the supervisord-aggregate path.

---

## 5. Blast radius summary

| Area | Change | Risk |
|------|--------|------|
| `backends/docker_backend.py` | Rewrite to multi-container | High — core path |
| `backends/component_lifecycle.py` | **Delete** | Low (unused by live flow) |
| `infra/images/*`, `build-images.sh` | Per-component images | Med — build pipeline |
| `infra/scenarios/*/failure_spec.json` | `single_container:false` + env-based state diffs | Med — failure specs must still trip |
| `session_manager.py` | Minor: add-component path off `transition_state` for multi-comp | Med |
| `main.py` terminal/internals | Point exec at per-component containers | Low (already per-component) |
| `infra/images/{scenario}/supervisord.conf,init.sh` | **Delete** | Low |
| Contract suite | Should pass unchanged (Protocol-level) | Safety net |

`FlyBackend` is **not** modified — it is the reference model.

---

## 6. Resolved decisions

These were open; here are the decisions to build against (rationale included so they can be
revisited deliberately, not by accident).

1. **Per-state data images → bake the seed into a per-scenario postgres image.** url_shortener's
   10M-row seed stays baked in `sc/postgres-urlshortener` (which already exists and is already
   pushed to Fly via `scripts/push-fly-images.sh`). Do **not** seed via init SQL at boot —
   10M rows would make every session boot slow and break fast local iteration. Use a generic
   `sc/postgres` only for scenarios whose postgres has no large fixed seed.
2. **State transitions → same containers + env where topology is unchanged.** A "state" is the
   *same component set with different env/config* unless the component set itself changes.
   `transition_state` should diff desired-vs-running components: recreate only the container(s)
   whose image/env changed; add/remove a container only when `components.running` differs
   (e.g. baseline→cache adds redis). No more whole-monolith image swap.
3. **k6 / traffic → unchanged.** Only the **app** container publishes `8080` to the host
   (data components don't), so the existing Docker path (k6 as a host subprocess targeting
   `localhost:8080`) keeps working — multi-container doesn't change the published port.
   `DockerBackend.set_k6_vus` stays `NotImplementedError` (the Protocol's documented fallback,
   `session_backend.py:267`); Fly keeps its orchestrator path. No code change needed beyond
   confirming the app container's `PortBindings` still maps `8080`.
4. **Scope vs original plan.** This realignment *replaces* original Phase C2 and *absorbs* D2
   (build script, now in R1). Original **C3** (router split) and **D1** (frontend manifest
   decoupling) are independent and tracked separately (see README "Out of scope" note).

## 7. Scope reality: only 2 scenarios exist

CLAUDE.md lists 8 scenarios, but only **`url_shortener`** and **`stream_proc`** exist under
`infra/scenarios/` and `infra/images/` today. The other six (`write_scaling`, `fan_out`,
`rate_limiting`, `blob_store`, `search`, `consistency`) appear only as **aspirational image
tags in `scripts/deploy.sh`** — they aren't built. So R1/R4 only have two real scenarios to do.
New scenarios slot into the multi-component model for free once R1–R4 land (add per-component
images + a `failure_spec.json` with `components.running` + `machine_config`); see
`realignment/R6-deploy-migration-scope.md`.

---

## 8. Verification

- **Per phase:** `cd backend && python -m pytest tests/ -q` → green; on a Docker host with
  registry access the `[docker]` contract params run (`backend-ci.yml` pre-pulls base images).
- **R2 end-to-end:** boot `url_shortener/state0` locally; confirm N containers on one
  `sc_{id}` network; app reaches `postgres` by hostname; terminal tabs open per component;
  `/internals/postgres` returns real data; `destroy_session` removes containers + network.
- **R3:** enable kafka on stream_proc; confirm `events` topic exists and app is in async mode
  on **both** backends.
- **R4:** for each flipped scenario, re-run the CLAUDE.md failure checklist (e.g. url_shortener
  state0 at 3000 req/s: `db_connections_active>90`, `db_cpu<90%`).
- **Parity smoke:** same scenario boots and behaves equivalently under `SESSION_BACKEND=docker`
  and `SESSION_BACKEND=fly`.

---

## 9. Effort estimate

Larger than the original A+C+D combined. Rough order: R2 (Docker rewrite) and R1 (image
restructure) are the bulk; R3–R5 are smaller but touch many files. Recommend landing the
**already-committed** Phase A + C1 first (done), then R1→R2 behind the contract gate, then
R3–R5 scenario-by-scenario.
