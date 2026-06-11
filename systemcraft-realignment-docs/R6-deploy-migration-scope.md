# R6 — Deploy scripts, migration/rollback, and scenario scope

The cross-cutting concerns that don't belong to a single phase: keeping the deploy pipeline
consistent with the new image set, migrating safely one scenario at a time, and how new
scenarios slot in.

## 1. Deploy / push scripts

R1 changes which images exist; these scripts reference image tags and must stay in sync.

- **`scripts/push-fly-images.sh`** — *already* builds + pushes the per-component set for
  url_shortener (`url-shortener-app`, `postgres-urlshortener`, `redis` →
  `registry.fly.io/systemcraft-api:<name>-latest`). Extend it the same way for **stream_proc**
  once R1 splits its app + kafka images (`stream_proc-app`, `kafka`). This is the source of
  truth for the Fly registry tag scheme: `sc/<name>:latest` → `systemcraft-api:<name>-latest`.
- **`scripts/build-images.sh`** — rewritten in R1 to the per-component directory loop. Keep
  the local `sc/<name>:latest` tags matching the registry names so
  `SessionManager._build_component_spec`'s Fly rewrite (`session_manager.py:195`,
  `sc/X:latest` → `FLY_IMAGE_BASE:X-latest`) resolves.
- **`scripts/deploy.sh`** — contains both per-component tags **and** stale per-state monolith
  tags (`stream_proc-state0_baseline`, …) plus tags for the **six unbuilt scenarios**
  (`write_scaling-*`, `rate_limiting-*`, `fan_out-*`, `search-*`, `consistency-*`). As each
  scenario is flipped (R4) and its monolith images deleted, **remove the corresponding
  per-state tags from deploy.sh**. Delete the unbuilt-scenario tags now — they reference
  images that don't exist.
- **`scripts/fix-fly-images.sh`** — audit for monolith-tag references; update or retire.

> Verify after edits: `grep -rn "state[0-9]" scripts/*.sh` should only match tags for
> scenarios not yet flipped. No script should reference an image that `build-images.sh`
> doesn't build.

## 2. Migration / rollback strategy

The migration is **gated per scenario by the `single_container` flag** — that flag *is* the
feature switch, so no extra plumbing is needed:

```
single_container: true   → old baked-monolith path (current prod behavior)
single_container: false  → new multi-component path (R2 DockerBackend / Fly)
```

- **R1–R3 are additive and dormant.** New images, the rewritten `DockerBackend`, and the
  R3 side-effect moves can all land while every scenario still has `single_container: true`
  — except R2 changes the Docker code path itself. So sequence carefully:
  - Land R1 (images) and R3 (registry-driven app env) first — fully dormant.
  - Land R2 (DockerBackend rewrite). **Risk window:** R2 changes how *all* sessions boot on
    Docker. Mitigations: the contract suite gate; keep `FlyBackend` untouched as the
    fallback (`SESSION_BACKEND=fly`); deploy R2 to a staging/dev environment first.
  - Flip scenarios with R4 one at a time.
- **Rollback for a flipped scenario** = set `single_container: true` again for its states.
  Because the baked images and monolith code aren't deleted until *all* scenarios are flipped
  (R2/R4 "delete" steps are the **last** action), rollback is a one-line failure-spec revert
  until then. Do the deletions only after both scenarios run green on both backends for a
  soak period.
- **Per-backend rollback:** `SESSION_BACKEND` selects the backend at process start
  (`session_manager.py:66`). If the Docker rewrite regresses local dev, devs can point at
  `SESSION_BACKEND=fly` (needs `FLY_API_TOKEN`) — or revert the R2 commit; nothing above the
  backend boundary changed.

## 3. Scenario scope (what actually exists)

Only **`url_shortener`** and **`stream_proc`** exist under `infra/scenarios/` and
`infra/images/`. CLAUDE.md's other six (`write_scaling`, `fan_out`, `rate_limiting`,
`blob_store`, `search`, `consistency`) are **aspirational** — present only as image tags in
`deploy.sh`, not built. So R1/R4 have exactly two scenarios of real work.

### Adding a new scenario (after R1–R4 land)

The model makes this config + assets, no backend code:
1. `infra/scenarios/{name}/app/` (source) + `infra/scenarios/{name}/{state}/failure_spec.json`
   with `components.running` and `machine_config[component]` (image/env/limits/health).
2. Per-component images: reuse `sc/postgres`/`sc/redis`/`sc/kafka` where possible; add
   `infra/images/{name}/app/Dockerfile` (R1 template). Add them to `build-images.sh`'s loop
   (automatic if you follow the directory convention) and `push-fly-images.sh`.
3. Entries in `component_registry.json` for any new component (image + `app_env_set` per R3).
4. No `DockerBackend`/`FlyBackend` edits — both consume the specs generically.

> This is the original plan's **Phase D** goal ("adding a scenario = data + assets, zero
> code edits"), achieved as a side effect of the realignment. The frontend half of D
> (**D1** — panels reading `GET /session/{id}/manifest` instead of url_shortener literals)
> is still **separate and out of scope here** (see README "Out of scope").

## Verification

- `bash scripts/build-images.sh && bash scripts/push-fly-images.sh` succeed with the new
  image set; no script references an unbuilt image.
- Flip url_shortener (R4), confirm prod-equivalent behavior, then revert its `single_container`
  to `true` and confirm the old path still boots — proving rollback works pre-deletion.
- After both scenarios are flipped and soaked, the monolith images + `deploy.sh` per-state
  tags are removed and a clean deploy still works.
