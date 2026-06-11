# R4 — Flip scenarios off `single_container`

**Goal:** switch each scenario from the baked-monolith boot to the per-component path on
**both** backends, one scenario at a time, verifying failure specs after each.

**Risk:** Medium. This is where behavior actually changes for users. Do url_shortener first
(simplest: postgres + redis + app), stream_proc last (needs R3).

## The flag and where it branches

`single_container: true` in `infra/scenarios/{scenario}/{state}/failure_spec.json` makes:
- `SessionManager._boot_session` (`session_manager.py:406`) build **only the app spec** and
  boot one unit from the baked state image;
- `SessionManager.add_component` (`:406` region) route adds through
  `transition_state(advances_to)` — i.e. reboot the single unit with the next state's baked
  image — instead of `backend.add_component`.

Setting it `false` (or removing it) takes the **else** branch (`:412`): build one spec per
component in `spec["components"]["running"]` and boot them all.

## Per-scenario procedure (repeat for each)

1. **Pre-req:** R1 images for this scenario exist; R2 merged; for stream_proc, R3 merged.
2. **Confirm `components.running` is complete.** In each state's `failure_spec.json`, the
   `components.running` list must name every component (e.g. `["postgres","redis","app"]`),
   and `machine_config[component]` must carry each one's image/env/limits. Today these
   exist for the multi-component path but were bypassed — audit them.
3. **Move per-state differences into env/config**, not separate baked images. Most states
   differ only by app config (`CACHE_TTL`, `DB_POOL_SIZE`, cache on/off). Encode those as
   `machine_config["app"].environment` deltas per state so one `sc/{scenario}-app` image
   serves all states. (url_shortener state0→1 adds redis — that's a real topology change,
   handled by `running` differing, not an image swap.)
4. **Set `single_container: false`** (or delete the key) in every state's failure_spec.
5. **Decide add-component semantics.** Where a state transition is purely "add a component"
   (e.g. url_shortener baseline→cache adds redis), prefer real `backend.add_component`
   (`session_manager.add_component`) over the `transition_state` baked hop. Where a state
   change is config/data only, keep `transition_state` but have it recreate **only the
   changed container(s)** with new env rather than a new monolith image.
6. **Verify** (below) before moving to the next scenario.

## Verification (per scenario)

- Boot the scenario under `SESSION_BACKEND=docker`: confirm N containers on one `sc_<id>`
  network (not one); UI diagram shows all components; terminal tabs open per component.
- Re-run the **CLAUDE.md failure checklist** for each state. url_shortener reference:
  - state0 @ 3000 req/s: `db_connections_active > 90`, `db_connections_waiting > 20`,
    `latency_p99 > 500ms`, `error_rate > 2%`, `db_cpu < 90%` (connections are the
    bottleneck, not CPU).
  - state1_cache @ 3000 req/s: `redis_hit_ratio > 88%`, `db_cpu < 20%`, `latency_p99 < 15ms`.
  - state2 thundering herd @ 4m00s: `db_cpu` spikes `> 70%`, recovers as cache rebuilds.
- Parity: same scenario boots and trips the same specs under `SESSION_BACKEND=fly`.
- `pytest tests/ -q` green throughout.

## Done when

Every state of the scenario boots multi-component on both backends and its failure specs
still trip per the checklist. When all scenarios are flipped, the baked per-state images
and `Dockerfile.base` can be deleted.
