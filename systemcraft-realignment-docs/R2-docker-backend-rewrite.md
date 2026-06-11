# R2 — DockerBackend multi-container rewrite

**Goal:** rewrite `backend/backends/docker_backend.py` so a session is **one user-defined
bridge network + one container per component**, structurally mirroring
`FlyBackend.create_session`. Delete the supervisord/`LIFECYCLE`/spec-merge path.

**Risk:** High — this is the core path. The `SessionBackend` contract suite is your gate;
keep it green at each step.

## Mental model: map Fly → Docker

| Fly (reference)                              | Docker (target)                                  |
|----------------------------------------------|--------------------------------------------------|
| `_app_name(id)` = `sc-<id8>`                 | network `sc_<id>`                                |
| `_machine_name(id,c)` = `sc-<id8>-<c>`       | container `sc_<id>_<c>`                          |
| `POST /apps/{app}/machines`                  | `POST /containers/create` + `/start`             |
| boot data first → collect IPv6 → patch env   | boot data first → app reaches them **by DNS name** (no patch) |
| `_spec_to_machine_config`                    | `_spec_to_container_config` (exists, `:255`)     |
| machine `private_ip`                          | container alias hostname                          |

Docker user-defined networks resolve container **aliases** automatically, so the
hostname-rewriting phase Fly needs (`fly_backend.py:379–391`) is **not required**.

## Helper changes first

### `_container_name` → per component (`docker_backend.py:200`)

```python
def _container_name(self, session_id: str, component: str) -> str:
    return f"sc_{session_id}_{component}"

def _network_name(self, session_id: str) -> str:
    return f"sc_{session_id}"
```

Every call site that currently does `self._container_name(session_id)` (lines 301, 383,
509, 660, 718, 762, 847, 888, 941) must pass a `component`. The per-component methods
(`exec_in_component`, `stream_logs`, `stats`, `get_container_port`, `inject_env`,
`get_health`) already receive `component` — thread it through.

### `_spec_to_container_config` (`:255`) — attach to the network

Add network attachment + alias so DNS works:

```python
cfg["HostConfig"]["NetworkMode"] = self._network_name(session_id)
cfg["NetworkingConfig"] = {
    "EndpointsConfig": {
        self._network_name(session_id): {"Aliases": [spec.name]}
    }
}
cfg["Hostname"] = spec.name
```

(Pass `session_id` into `_spec_to_container_config`, or set these in `_create_container`.)

## `create_session` rewrite (`:456`)

Replace the spec-merge body. Mirror Fly's data-first ordering:

```python
async def create_session(self, session_id, components, on_progress=None):
    if not components:
        raise ComponentBootError("no components provided")
    emit = (lambda s, m: on_progress and on_progress(s, m))
    async with self._client() as client:
        emit("container", "Creating session network")
        await self._ensure_network(session_id, client)        # POST /networks/create (idempotent)

        data_specs = [s for s in components if s.name != "app"]
        app_specs  = [s for s in components if s.name == "app"]

        for spec in data_specs:                                # postgres, redis, kafka…
            emit(spec.name, f"Starting {spec.name}")
            await self._pull_image(spec.image, client)
            cid = await self._create_container(session_id, spec, client)
            await self._api("POST", f"/containers/{cid}/start", client)
            await self._wait_for_service(session_id, spec, client)   # per-component health

        for spec in app_specs:
            emit("app", "Starting application")
            await self._pull_image(spec.image, client)
            cid = await self._create_container(session_id, spec, client)
            await self._api("POST", f"/containers/{cid}/start", client)
            await self._wait_for_app(session_id, on_progress=emit)
        emit("ready", "All services healthy")
```

- **Drop** the `image=` param and the merge block (`:476–489`). `SessionManager` already
  passes per-component images via `_build_component_spec`; once R4 flips
  `single_container`, the list arrives correctly. During R2 you can test against a
  hand-built spec list (see Verification).
- Add `_ensure_network`: `POST /networks/create {"Name": sc_<id>, "Driver":"bridge",
  "CheckDuplicate": true}`; treat 409 (exists) as success — keeps `create_session`
  idempotent (Protocol requirement).
- Generalize the postgres-specific `_wait_for_postgres` (`:316`) into `_wait_for_service`
  keyed on `spec.health_check`/component (a `pg_isready` for postgres, redis `PING`, kafka
  port probe — reuse the probes already in `component_lifecycle.LIFECYCLE` before deleting it).

## `add_component` / `remove_component`

```python
async def add_component(self, session_id, spec):
    async with self._client() as client:
        await self._pull_image(spec.image, client)
        cid = await self._create_container(session_id, spec, client)
        await self._api("POST", f"/containers/{cid}/start", client)
        await self._wait_for_service(session_id, spec, client)

async def remove_component(self, session_id, component):
    cname = self._container_name(session_id, component)
    async with self._client() as client:
        try:
            await client.request("DELETE", f"{self._api_base}/containers/{cname}?force=true")
        except Exception:
            pass
```

Delete `_run_lifecycle` (`:560`) and the `from backends.component_lifecycle import …`
(`:36`). `replace_component` (`:641`) becomes remove + add (matches Fly `:474`).

## Other methods

- **`destroy_session` (`:507`)** — list containers by name prefix `sc_<id>_` and force-rm
  each, then `DELETE /networks/sc_<id>`.
- **`destroy_all_sessions` (`:519`)** — already filters `sc_` name prefix; also prune
  `sc_` networks (`GET /networks?filters={"name":["sc_"]}` → delete).
- **`ensure_running` (`:380`)** — check the **app** container specifically.
- **`get_health` (`:658`)** — list `sc_<id>_*` containers, one `ComponentHealth` each;
  `network_ready` = network exists and app container running.
- **`exec_in_component`/`stream_logs`/`get_container_port`/`stats`** — point at
  `_container_name(session_id, component)`. `stats` becomes a plain
  `GET /containers/{name}/stats?stream=false` per container — **delete** the `/proc`-parsing
  aggregate fallbacks that existed because everything shared one container.
- **`get_component_ip` (`:876`)** — return `None` (hostname routing; already the Docker
  behavior).
- **`inject_env` (`:790`)** — recreate the **target component's** container with the same
  image + merged env, re-attached to the network. Today this only ever targeted the app;
  now it must target `component`.

## Code sketches for the deferred bits

### `_wait_for_service` (generalizes `_wait_for_postgres`, `:316`)

Per-component readiness via the spec's `health_check`, with sensible per-component defaults.
Run the check **inside** the component container via the existing exec path:

```python
async def _wait_for_service(self, session_id, spec, client, timeout=90.0):
    cname = self._container_name(session_id, spec.name)
    # 1) container must be running
    await self._wait_running_named(cname, client, timeout=30.0)
    # 2) readiness probe: prefer spec.health_check.test, else a per-component default
    probe = spec.health_check.test if spec.health_check else _DEFAULT_PROBE.get(spec.name)
    if not probe:
        return                       # no probe → "running" is enough (e.g. plain app)
    deadline = time.time() + timeout
    while time.time() < deadline:
        try:
            out = await self._exec_in_named(cname, _as_shell(probe), client, timeout=10.0)
            if _probe_ok(spec.name, out):
                return
        except Exception:
            pass
        await asyncio.sleep(2.0)
    raise ComponentBootError(f"{spec.name} not healthy within {timeout}s")

# Reuse the probes currently in component_lifecycle.LIFECYCLE BEFORE deleting that file:
_DEFAULT_PROBE = {
    "postgres": ["CMD-SHELL", "pg_isready -U postgres -h 127.0.0.1"],
    "redis":    ["CMD-SHELL", "redis-cli ping"],
    "kafka":    ["CMD", "python3", "-c", _KAFKA_PORT_CHECK],  # copy from LIFECYCLE
}
```

`_as_shell` maps a `["CMD-SHELL", "..."]` / `["CMD", ...]` test to an exec argv;
`_probe_ok` checks expected output (`"accepting connections"` for pg, `"PONG"` for redis,
`"OK"` for the kafka port check). `_exec_in_named`/`_wait_running_named` are the existing
`_exec_cmd`/`_wait_running` retargeted to take a container name instead of deriving it from
`session_id` alone.

### `inject_env` recreate (`:790`) — now per component

The Protocol says inject_env "typically means replacing the container with the same image
but updated env" (`session_backend.py:239`). After R2 it targets a specific component:

```python
async def inject_env(self, session_id, component, env_additions, env_removals=None):
    cname = self._container_name(session_id, component)
    async with self._client() as client:
        # 1) read current container's image + env
        info = await self._api("GET", f"/containers/{cname}/json", client)
        image = info["Config"]["Image"]
        env = dict(e.split("=", 1) for e in info["Config"].get("Env", []) if "=" in e)
        # 2) apply additions/removals
        env.update(env_additions)
        for k in (env_removals or []):
            env.pop(k, None)
        # 3) rebuild a spec and recreate on the same network (preserve ports/limits)
        spec = ComponentSpec(name=component, image=image, env=env,
                             ports=_ports_from(info), memory_mb=_mem_from(info),
                             cpus=_cpus_from(info))
        await client.request("DELETE", f"{self._api_base}/containers/{cname}?force=true")
        cid = await self._create_container(session_id, spec, client)
        await self._api("POST", f"/containers/{cid}/start", client)
        await self._wait_for_service(session_id, spec, client)
```

This replaces the old `/etc/app_env`-rewrite-plus-`supervisorctl restart app` approach.
`_ports_from`/`_mem_from`/`_cpus_from` read back `HostConfig.PortBindings`/`Memory`/`NanoCpus`
from the inspect payload so the recreated container keeps its published `8080` (app) and
limits. Note recreate drops in-container state — fine for app/stateless components; **never
call inject_env on a stateful datastore** (the existing callers only target `app`).

## Delete after R2 is green

- `backend/backends/component_lifecycle.py`
- `infra/images/{scenario}/supervisord.conf`, `init.sh`, `programs/`,
  `preinit-postgres.sh` (single-container glue)
- the per-state `Dockerfile`s + `Dockerfile.base` (once R1 images fully replace them)

> Removing `component_lifecycle.py` will break its import in `docker_backend.py` — remove
> the import in the same change. Confirm nothing else imports it:
> `grep -rn component_lifecycle backend/`.

## Verification

- Unit gate: `cd backend && python -m pytest tests/ -q` green. The contract suite now
  exercises the real multi-container path on a Docker host (it already uses
  `alpine:3.19` + `postgres:15-alpine` specs and asserts add/remove/health/exec/destroy).
- Manual e2e (until R4 flips scenarios, drive a hand-built spec list):
  ```python
  from backends.docker_backend import DockerBackend
  from session_backend import ComponentSpec
  b = DockerBackend()
  await b.create_session("t1", [
      ComponentSpec(name="postgres", image="postgres:15-alpine",
                    env={"POSTGRES_PASSWORD":"x"}, ports={"5432/tcp":None}),
      ComponentSpec(name="app", image="sc/url_shortener-app:latest",
                    env={"DATABASE_URL":"postgresql://postgres:x@postgres:5432/postgres"},
                    ports={"8080/tcp":None}),
  ])
  ```
  Confirm: two containers on network `sc_t1`; app resolves `postgres` by name;
  `await b.get_health("t1")` lists both; `await b.destroy_session("t1")` removes containers
  **and** the network.

## Done when

`docker_backend.py` has no supervisord/`LIFECYCLE`/spec-merge references, the contract
suite is green on a Docker host, and the manual e2e two-container session works.
