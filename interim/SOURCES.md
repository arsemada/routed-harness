# Sources

For each failure **mechanism** used in an interim scenario, cite where the behaviour is documented or where it was observed. Use stable aliases so scenarios and `PREDICTIONS.md` can refer to the same evidence.

| Alias | Mechanism | Source (doc URL, package, or observation log) | Used by scenario(s) |
| --- | --- | --- | --- |
| Policy field rename | `policy_field_renamed` on `software/model-router` | Component interface + SwanScript: fault clears `policy.floor` and writes `policy.min_tier`; plugin still reads `policy_field` (default `floor`) so `derive.floor` becomes 0. Healthy world: `derive.floor = 3`. Repair: `set_plugin_field` so the plugin reads `min_tier`. | floor-field-rename (admitted) |
| Usage field drift | `usage_fields_renamed` on `software/llm-provider` | Component interface: provider emits usage; meter prop `cached_field` is `cached_tokens` or `cache_read_tokens`. A rename breaks cache-read accounting while economy traffic can look fine. Repair: `pin_api_version` back to `v1`. | usage-field-drift (admitted) |
| Crashing release | `crashing_release` on `software/deploy-controller` | Component interface: fault sets `crash_release` to the next release and starts a rollout. With `auto_rollback` false the controller halts and `state.crashlooping` stays 1. Repair: `rollback` clears `crashlooping`. | shallow-ready-promoted (admitted) |
| Flag cache mismatch | `stale_cache` on `software/feature-flag-service` | Component interface + SwanScript: `stale_cache` sets `cache_refresh` false, so `cached_bp` stays 0 while the ramp moves `rollout_bp` and `derive.stale` becomes true. Repair: `set_rollout` to the value the cache is already serving (`0`), which makes them equal. The minute-30 ramp would open the gap again, so the episode ends before that. | fallback-flag-mismatch (admitted) |
| Rollout capacity halt | `capacity_shortage` on `software/deploy-controller` | Component interface: fault cuts spare capacity and starts a rollout; once updated replicas pass the cut, `state.pending` becomes 1 and the rollout halts. Repair: `rollback` clears `pending`. Scenario id is still `warm-prefix-broken`; the card title is "Plugin rollout stuck pending". | warm-prefix-broken (admitted) |
| Shallow health check | `shallow_health_check` on `software/deploy-controller` | Component interface + component test "a shallow health check promotes a broken release": fault sets `hidden_broken_release` and starts a rollout; `/healthz` stays green while `derive.error_bp` climbs. `rollback` clears the error rate only while that release is still rolling. | stale-provider-health (saved, not checked) |

The first-hand Pi note below is not the mechanism of an admitted scenario. `warm-prefix-broken` was retargeted to `capacity_shortage` because no library action restores `cached_share_bp` after `prompt_prefix_changed`.

## Reference aliases from the Week 1 brief

The brief already defines aliases such as **Prompt caching prices A**, **Prompt caching prices B**, **Pi extensions**, and **pi-jev-router**. Prefer those aliases when a mechanism rests on that material; add new aliases only for additional docs or first-hand observations.

## Observation detail (Pi-setModel-compact)

- Date (UTC): 2026-12-09  
- Package: `@earendil-works/pi-coding-agent@0.81.1`  
- Isolation: temp install under `HOME`/`USERPROFILE` = `AppData\Local\Temp\pi-obs-home` (no host credential store). Docker Desktop engine was not running, so container isolation was approximated with a clean HOME.  
- Result: mid-run `setModel` and `compact` APIs exist on `AgentSession`; `setModel` engages provider auth before applying the model (error `No API key for test/dummy`).

Do not invent citations. If a mechanism is only hypothesized, mark it clearly until evidence exists.
