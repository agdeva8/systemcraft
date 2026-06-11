# D1 — Backend as the single source of truth for the UI

**Status:** Design / spec. Documents the contract that already exists + the gaps to close.
No code in this doc (per decision). Independent of R1–R6 — can land anytime.

**Principle (from the product owner):** the frontend (`systemcraftUI-v3`, separate repo)
must hold **zero scenario knowledge**. The architecture diagram shape, which terminals/shells
to show, which internals windows exist, which code files load, and what "healthy vs broken"
means — *all of it* comes from the backend. Adding a scenario = backend data only; the UI
renders whatever the backend describes.

> This is the frontend half of the original "Phase D" goal. The backend/image half (a new
> scenario needs no `DockerBackend`/`FlyBackend` edits) is delivered by the realignment
> (R1–R6, see `R6-deploy-migration-scope.md §3`).

---

## 1. What the backend already drives (do NOT hardcode these in the UI)

The contract already exists. `catalog_data.py` is the source of truth; these endpoints serve it:

| UI concern | Endpoint / field | Notes |
|---|---|---|
| Scenarios that exist, enabled/coming-soon | `GET /api/catalog/scenarios` | all 8 defined; `enabled` flag gates them |
| Node visuals: name, emoji, color, tagline, facts | `GET /api/catalog/technologies` | per-tech display metadata |
| Concepts + concept→scenario/state routing | `GET /api/catalog/concepts`, `/concepts/{slug}` | replaces reading `concept_catalog.json` client-side |
| Arch **nodes** for the current state | `GET …/manifest` → `topology.base`, `topology.addable` | addable carry `id,name,port,role,addsState,fixLabel` |
| Component **roles** (app/store/cache/queue) | `…/manifest` → `topology.roles` | drives icon/grouping |
| Which **terminal tabs** to show | `…/manifest` → `terminals` | already filtered to *running* components |
| Which **shell** each terminal launches | terminal WebSocket handler (`main.py:1100`) | server-side; UI just opens `…/terminal/{service}` |
| Which **internals windows** exist | `…/manifest` → `internals` | list of datastores with an `/internals/{ds}` endpoint |
| **Code panel** files + which have a TODO | `…/manifest` → `code_files` (`path`,`hasTodo`); content via `…/codefile/{path}` | globbed from `infra/scenarios/{scenario}/app` |
| Per-service command hints | `GET …/cheatsheet/{service}` | |
| "Apply fix → next state" affordance | `topology.addable[].addsState` + `fixLabel` | |
| Live metrics / internals data | `GET …/metrics` (SSE), `…/internals/{datastore}` | |

**Implication for the UI:** the diagram, terminals, internals list, and code panel should be
built by reading `/manifest` + `/catalog/*` — never by branching on `scenario === "url_shortener"`.

---

## 2. Gaps to close (so the UI needs *zero* scenario knowledge)

Each gap is a **backend-side** addition. Shapes below are backend-native and the UI adapts.

### Gap 1 — Edges (highest priority)

`topology` has nodes but no edges, so the UI must infer/hardcode the arrows. A star
(`app→postgres`, `app→redis`) *could* be inferred, but `stream_proc` is a **flow**
(`app→kafka→consumer→postgres`) that cannot. Add per-state edges to `SCENARIO_TOPOLOGY`,
surfaced as `topology.edges`:

```jsonc
"topology": {
  "edges": [
    {"source": "app",   "target": "postgres", "label": "SQL",         "kind": "sync"},
    {"source": "app",   "target": "redis",    "label": "cache-aside", "kind": "sync"},
    {"source": "app",   "target": "kafka",    "label": "produce",     "kind": "async"},
    {"source": "kafka", "target": "postgres", "label": "consume→write","kind": "async"}
  ]
}
```

- `kind: sync|async` → solid vs dashed arrow.
- `label` → edge caption.
- Edges are **per state** (state0 has no redis edge; state1 does), so they live alongside
  `base`/`addable` in `SCENARIO_TOPOLOGY[scenario][state]`.

### Gap 2 — State graph

`/manifest` exposes only the *current* state + the immediate next via `addsState`. The full
progression/tier structure is implied by `catalog_data` (`states: N`) + `concept_catalog`,
forcing the UI to hardcode ordering. Add a `states` array to the manifest:

```jsonc
"states": [
  {"id": "state0_baseline",         "label": "Baseline",        "order": 0, "tier": "T1", "concept": "connection-pool-exhaustion"},
  {"id": "state1_cache",            "label": "Cache",           "order": 1, "tier": "T1", "concept": "cache-aside"},
  {"id": "state2_thundering_herd",  "label": "Thundering Herd", "order": 2, "tier": "T2", "concept": "thundering-herd"},
  {"id": "state3_hotkey",           "label": "Hot Key",         "order": 3, "tier": "T2", "concept": "hot-key"}
],
"current_state": "state0_baseline"
```

Build it from `SCENARIO_TOPOLOGY` keys + `concept_catalog.json` (concept↔state mapping).
Lets the UI render the full tier/progression rail with no hardcoded list.

### Gap 3 — Metric thresholds ("turns red" logic)

The SSE `/metrics` stream sends values; what counts as healthy/warn/critical lives in
`failure_spec.json`. If the UI hardcodes thresholds they drift from the infra. Surface them
per node so the UI colors nodes/gauges from data:

```jsonc
"thresholds": {
  "postgres": {
    "connections_active": {"warn": 80, "crit": 90, "max": 100},
    "cpu_percent":        {"warn": 70, "crit": 90, "max": 100}
  },
  "redis":  {"hit_ratio": {"warn": 85, "crit": 80, "direction": "lower_is_worse"}}
}
```

Source from each state's `failure_spec.json` (the same numbers the failure checklist asserts).
`direction` flags metrics where lower is worse (hit ratio) vs higher is worse (connections).

### Gap 4 (optional) — Inline node display metadata

Today the UI must join `topology` node ids against `/catalog/technologies` for
emoji/color/name. Optionally embed that in each manifest node so no client-side join is
needed:

```jsonc
{"id": "postgres", "name": "PostgreSQL", "emoji": "🐘", "color": "#0369a1", "role": "store"}
```

Low effort, removes a join. Skip if the UI already caches `/catalog/technologies`.

---

## 3. Explicitly NOT in scope

- **Internals window layouts.** The Postgres pool gauge, Kafka partition-lag chart, Redis
  keyspace view, etc. are bespoke, datastore-specific visualizations — legitimate
  component-specific UI, not a hardcoding smell. Schema-driving them (a generic
  widget-description language) is a large effort with little payoff; keep them as purpose-built
  React components keyed by the `internals` list from the manifest.
- **Frontend code.** Lives in `systemcraftUI-v3`; not editable from this repo. This doc
  defines the contract the UI binds to.

---

## 4. Suggested implementation order (when D1 is built)

1. Gap 1 (edges) — unblocks the diagram for non-star scenarios like `stream_proc`.
2. Gap 2 (state graph) — unblocks the progression rail.
3. Gap 3 (thresholds) — unblocks data-driven node coloring.
4. Gap 4 (inline metadata) — optional polish.

Each is an additive field on `/manifest` (or `catalog_data.py`) + a unit test asserting the
shape. None changes existing fields, so the current UI keeps working as fields are added.

## 5. Verification (when built)

- `GET /api/session/{id}/manifest` returns `topology.edges`, `states`, `current_state`, and
  `thresholds` for both `url_shortener` and `stream_proc`, with edges reflecting the real
  data flow (star vs kafka pipeline).
- A diff of the UI shows no remaining `scenario === "..."` / datastore-name literals driving
  layout, tabs, or thresholds.
- Adding a hypothetical 3rd scenario's `catalog_data` + `failure_spec` makes it render in the
  UI with no frontend change.
