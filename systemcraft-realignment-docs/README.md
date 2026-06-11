# Docker → Fly Realignment — Implementation Docs

These are **pick-up-and-build** docs. The high-level rationale lives in
[`../docker-fly-realignment-plan.md`](../docker-fly-realignment-plan.md); this folder
is the step-by-step execution detail, one file per phase.

## Goal in one line

Make `DockerBackend` run **one container per component on a per-session Docker network**
(mirroring `FlyBackend`'s machine-per-component model), so both backends run the **same
per-component images**, and retire the single-container + supervisord + `LIFECYCLE` +
baked-per-state-image path.

## The single most important fact before you start

`SessionManager` is **already model-neutral**: `_build_component_spec`
(`backend/session_manager.py:177`) builds one `ComponentSpec` per component, and
`_boot_session` (`:403`) passes a **list** to `backend.create_session`. `FlyBackend` boots
N machines from that list; **`DockerBackend` is the only thing that collapses it into one
container** (`backend/backends/docker_backend.py:476–489`). So most of this work lives
inside `DockerBackend` + the image pipeline — **not** in `session_manager`, terminal,
metrics, or internals, which are already per-component.

But: **every live scenario is `single_container: true` today**
(`infra/scenarios/*/*/failure_spec.json`), so the multi-component path is currently
unexercised. You are *finishing a half-built migration*, not editing a working one.

## Phase order & dependencies

```
R1 per-component images ──► R2 DockerBackend rewrite ──► R4 flip single_container ──► R5 terminal/metrics
                              ▲                            ▲
                              └────── R3 side-effects ─────┘   (R3 needed before R4 for kafka)
```

| Doc | Phase | Risk | Ships independently? |
|-----|-------|------|----------------------|
| [R1-per-component-images.md](R1-per-component-images.md) | Per-component image set + build script | Med | Yes (images can exist unused) |
| [R2-docker-backend-rewrite.md](R2-docker-backend-rewrite.md) | Multi-container `DockerBackend` | High | Yes (gated by contract suite) |
| [R3-backend-agnostic-side-effects.md](R3-backend-agnostic-side-effects.md) | Move kafka topic/env out of `LIFECYCLE` | Med | Yes |
| [R4-flip-single-container.md](R4-flip-single-container.md) | `single_container:false` per scenario | Med | Per-scenario |
| [R5-terminal-metrics-internals.md](R5-terminal-metrics-internals.md) | Per-container exec/stats/internals | Low | Yes |
| [R6-deploy-migration-scope.md](R6-deploy-migration-scope.md) | Deploy scripts, migration/rollback, scenario scope | Med | Cross-cutting |

R6 is cross-cutting (read it alongside R1 and R4): it covers keeping `deploy.sh` /
`push-fly-images.sh` in sync with the new image set, the per-scenario `single_container`
rollback switch, and how new scenarios slot in. Resolved design decisions (per-state data
images, state-transition model, k6/traffic) live in the parent plan §6.

## Conventions used in these docs

- **Naming.** Mirror Fly: `FlyBackend._app_name` = `sc-<id8>`, `_machine_name` =
  `sc-<id8>-<component>`. For Docker use network `sc_<id>` and container
  `sc_<id>_<component>` (see R2 for the exact helper change).
- **Routing.** Docker user-defined bridge networks give **automatic DNS by container
  alias**, so the app reaches `postgres:5432` by hostname — `get_component_ip` returns
  `None` and `SessionManager` already falls back to hostname interpolation
  (`session_manager.py:251`). No Fly-style IP rewriting needed.
- **Gate.** After every phase: `cd backend && python -m pytest tests/ -q` must stay green.
  The `SessionBackend` contract suite (`tests/test_session_backend_contract.py`) is the
  drift gate; on a Docker host with registry access the `[docker]` params run for real.
- **Don't touch `FlyBackend`.** It is the reference model. If a change would edit it,
  stop and reconsider.

## Out of scope (tracked elsewhere)

These are independent of the realignment and **not** covered by these docs:
- **C3 — router split** of `main.py` (1709L, 47 routes → `backend/routers/`). Model-agnostic;
  can land anytime against the current green base.

**D1 — "backend drives the UI"** is now specced in
[D1-backend-drives-ui.md](D1-backend-drives-ui.md): the backend already serves the UI
contract (`/manifest` + `/catalog/*`); the doc lists the gap-closers (topology edges, state
graph, metric thresholds). It's independent of R1–R6 and can land anytime. The frontend lives
in the separate `systemcraftUI-v3` repo and binds to this contract.

## Definition of done (whole effort)

A scenario boots and behaves equivalently under `SESSION_BACKEND=docker` and
`SESSION_BACKEND=fly`; `backends/component_lifecycle.py` and the
`infra/images/{scenario}/supervisord.conf|init.sh` glue are deleted; `build-images.sh`
builds a per-component image set; the CLAUDE.md failure checklist still trips for each
flipped scenario.
