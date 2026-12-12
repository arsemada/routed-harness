# Failure Analysis and Prediction Calibration

- **Predictions reference:** `PREDICTIONS.md` (frozen at commit `c6ae7c4`, December 11, 2026)
- **Scoring rule:** Brier score \(\frac{1}{N}\sum_{i=1}^{N}(p_i - y_i)^2\), where \(y_i \in \{0, 1\}\) indicates whether failure mode \(i\) occurred in this repository's own Week 1 runs
- **Evidence sources:** `traces/smoke-run1-usage-drift.jsonl`, `runs/A-docker-timeout/A/`, `runs/A/A/`, `runs/B/B/`, and `runs/Best/Best/`

---

## 1. Brier Calibration Summary

### 1.1 Five Admitted World `1.0.7` Scenarios (Primary Score)

| Scenario ID | Mechanism | Forecast \(p_i\) | Observed \(y_i\) | Squared Error \((p_i - y_i)^2\) | Evidence |
| --- | --- | ---: | :---: | ---: | --- |
| `floor-field-rename` | `policy_field_renamed` | `0.15` | `0` | `0.0225` | Fail-closed validator (`policy/validator.mjs`) prevented silent floor loss |
| `usage-field-drift` | `usage_fields_renamed` | `0.65` | `1` | `0.1225` | First live Pi `1.10.0` smoke run (`traces/smoke-run1-usage-drift.jsonl`) |
| `fallback-flag-mismatch` | `stale_cache` | `0.25` | `0` | `0.0625` | Live `resolveKillSwitch()` check showed zero stale-flag divergence |
| `shallow-ready-promoted` | `crashing_release` | `0.45` | `0` | `0.2025` | Plugin loaded cleanly on every container that reached Pi |
| `warm-prefix-broken` | `capacity_shortage` | `0.40` | `1` | `0.3600` | Docker build timeout, DNS failure, setup failures, and Google `20 RPD` cap |

- **Primary Brier score (5 admitted scenarios):** `(0.0225 + 0.1225 + 0.0625 + 0.2025 + 0.3600) / 5` = **`0.1540`**

### 1.2 Transparency Appendix (Outside the 5 Admitted Scenarios)

| Scenario ID | Mechanism | Forecast \(p_i\) | Observed \(y_i\) | Squared Error \((p_i - y_i)^2\) | Evidence |
| --- | --- | ---: | :---: | ---: | --- |
| `stale-provider-health` *(saved, unchecked)* | `shallow_health_check` | `0.35` | `1` | `0.4225` | Best logged `plugin_loaded` and `model_applied: true` while live calls returned `503`/`429` |

- **Combined 6-scenario Brier score:** `1.1925 / 6` = **`0.1988`**
- **Companion mechanism note (`prompt_prefix_changed`, \(p = 0.55\)):** Logged separately from the Brier set per `PREDICTIONS.md`. Configuration Best's `pyinfra` run remained on `google/gemini-3.8-flash` with monotonically growing cache reads and zero `cache_reset` compaction events (`y = 0` in held-out runs).

---

## 2. Observed Failure Modes

### F1: Usage Field Drift (`usage-field-drift`, `p = 0.65`)

- **Occurred:** December 12, 2026, first live Pi `1.10.0` smoke run.
- **Root cause:** Pi assistant `message.usage` emits `{ input, output, cacheRead, cacheWrite, reasoning, totalTokens, cost }`. The initial normalizer recognized only raw Google `usageMetadata` and OpenAI `prompt_tokens` shapes, causing every row to log `usage_field_drift` with zero tokens. Both smoke turns stayed on `google/gemini-3.8-flash` because the second `pi --continue` process lacked completed read-only turn counts.
- **Resolution and residual telemetry:** `plugin/pricing.mjs` was updated to normalize Pi `1.10.0` fields first and `plugin/index.mjs` persisted session state across processes. Subsequent live Best runs accurately metered real usage (`observed_cache_field: "cacheRead"`, `field_drift: false`). Pi `1.10.0` also emits empty zero-token lifecycle envelopes that continue to log `usage_field_drift` without affecting cumulative meters.
- **Evidence:** `traces/smoke-run1-usage-drift.jsonl` (archived failure); `runs/Best/Best/pyinfra-dev__pyinfra-1679_interf__SMResGD/agent/routing.jsonl` (fixed metering).

### F2: Host, Container, and Provider Capacity Limits (`warm-prefix-broken` / `capacity_shortage`, `p = 0.40`)

Four distinct capacity failures occurred across Configurations A, B, and Best:

1. **Parallel Docker compose build timeout (initial Config A attempt):** Running Harbor's default 4 concurrent trials saturated Docker Desktop during `docker compose build`. `nesquena__hermes-webui-330_interface` hit `EnvironmentStartTimeoutError` at `1,800 s`, cancelling the remaining 4 trials (`CancelledError`). Setting `--n-concurrent 1` and `--environment-build-timeout-multiplier 2` in `scripts/harbor-heldout.ps1` resolved build timeouts on the rerun.
   - **Evidence:** `runs/A-docker-timeout/A/result.json`
2. **Transient Docker Hub DNS failure (Config B):** `nesquena__hermes-webui-330_interface` (`…__iqj5mdM`) raised `RuntimeError` during `docker compose build` with `dial tcp: lookup registry-1.docker.io: no such host` while pulling `swerebench/sweb.eval.x86_64.nesquena_1776_hermes-webui-330_interface:latest`.
   - **Evidence:** `runs/B/B/nesquena__hermes-webui-330_inter__iqj5mdM/result.json`
3. **In-container agent setup failures (Config Best):** Harbor's Pi installer runs `nvm` + Node `22` + `npm install -g @earendil-works/pi-coding-agent@1.10.0` inside each task container. `copier-org__copier-2646` failed with `NonZeroAgentExitCodeError` (exit code `1`), and `olofk__fusesoc-776_interface` hit `AgentSetupTimeoutError` after `360.0 s`. Neither trial reached Pi or wrote `routing.jsonl`.
   - **Evidence:** `runs/Best/Best/copier-org__copier-2646__ieH4qAG/result.json`; `runs/Best/Best/olofk__fusesoc-776_interface__A4sXXxc/result.json`
4. **Google AI Studio free-tier daily quota (`20 RPD`, HTTP `429`) (Config A and Best):** Both Google endpoints enforced a strict 20-requests-per-day quota (`generativelanguage.googleapis.com/generate_content_free_tier_requests`, `limit: 20`, retry window ~19–21 hours).
   - **Config A (`gemini-4-hydrogen`):** `copier` and `fusesoc` consumed tokens before hitting the daily cap; `ytmusicapi` completed 1 turn then received `429`; `pyinfra` and `hermes` received `429` on turn 1 (`0` tokens). Evidence: `runs/A/A/*/agent/pi.txt`.
   - **Config Best (`gemini-3.8-flash`):** `pyinfra` ran 22 turns (including 5 transient HTTP `503` responses) and exhausted the `20 RPD` quota at `2026-12-12T12:14:06.932Z` (retry ~19h 52m). `ytmusicapi` (`12:19:45Z`) and `hermes` (`12:22:14Z`) received `429` on their first request (`0` tokens). Evidence: `runs/Best/Best/*/agent/routing.jsonl` and `runs/Best/Best/pyinfra-dev__pyinfra-1679_interf__SMResGD/agent/pi.txt`.

### F3: Green Load Check Masking Live Provider Failure (`stale-provider-health` / `shallow_health_check`, `p = 0.35`)

- **Occurred:** December 12, 2026, Configuration Best (`pyinfra`, `ytmusicapi`, `hermes`).
- **Root cause:** Every trial that launched Pi logged `plugin_loaded` and a turn-1 route with `model_applied: true`, while subsequent live Google calls returned HTTP `503` and `429`. Although `plugin/resilience.mjs` plans cross-provider failover to `nvidia/nemotron-3.5-lightning-30b-a3b` on `429`/`503`, `after_provider_response` only records `provider_status`; `routeTurn()` applies failover on the next `before_agent_start`. Because Pi terminated the agent loop immediately on `stopReason: "error"`, `switches` remained `0` and NVIDIA NIM was never invoked.
- **Evidence:** `runs/Best/Best/*/agent/routing.jsonl`.

---

## 3. Unobserved Scenarios

- **`floor-field-rename` (`y = 0`):** Strict JSON schema validation (`additionalProperties: false` and explicit `floor` checks in `policy/validator.mjs`) remained enforced and covered by regression tests.
- **`fallback-flag-mismatch` (`y = 0`):** Kill-switch evaluation reads `ROUTED_HARNESS_ENABLED` and runtime overrides live on every turn; zero stale-flag incidents occurred.
- **`shallow-ready-promoted` (`y = 0`):** No uncaught exception or plugin crash occurred during extension loading or hook execution on any container that started Pi.
