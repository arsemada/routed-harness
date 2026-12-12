# Known Gaps and Next Engineering Iterations

Each gap below comes directly from observed behavior in the Week 1 Docker smoke test and Harbor held-out runs (`runs/A`, `runs/B`, `runs/Best`).

---

## 1. Mid-Loop Provider Failover on HTTP `429` and `503`

- **Observed gap:** `plugin/resilience.mjs` already computes a cross-provider failover target (`nvidia/nemotron-3.5-lightning-30b-a3b` when Google returns `429` or `503`), and `after_provider_response` logs `provider_status`. However, `routeTurn()` executes inside `before_agent_start`, which fires once per Pi process. When Google returned HTTP `429` during turn 22 of `pyinfra-1679`, Pi exited with `stopReason: "error"` before another `before_agent_start` could apply `setModel()`.
- **Planned fix:** Apply provider cooldown and immediate `pi.setModel()` failover inside `after_provider_response` or `turn_end` when `status` is `429` or `503`, paired with an automated continuation prompt so multi-turn SWE-rebench sessions transition cleanly to NVIDIA NIM mid-task.

## 2. Daily Request Quota (`RPD`) Budgeting Across Trials

- **Observed gap:** `policy/routing-policy.json` tracks per-task reference USD ceilings (`$2.50` soft cap, `$3.50` hard stop) without tracking cumulative daily request counts (`RPD`). On Google AI Studio's free tier, `gemini-4-hydrogen` and `gemini-3.8-flash` each enforce `20` requests per day. A single 22-turn trial (`pyinfra-1679`) exhausted the entire daily Flash allowance, leaving `0` requests for `ytmusicapi` and `hermes`.
- **Planned fix:** Persist a per-model daily request ledger alongside session state, route high-turn exploration and search loops to high-throughput NVIDIA NIM endpoints by default, and reserve scarce Google daily requests for final synthesis or floored paths.

## 3. Per-Container Pi Installation Reliability in Harbor

- **Observed gap:** `RoutedPi` inherits Harbor's default `Pi.install()` path, which downloads `nvm`, installs Node `22`, and runs `npm install -g @earendil-works/pi-coding-agent@1.10.0` inside every SWE-rebench task container. In Configuration Best, `copier-org__copier-2646` failed with `NonZeroAgentExitCodeError` (exit `1`) and `olofk__fusesoc-776_interface` hit `AgentSetupTimeoutError` after `360.0 s`. The repo's `Dockerfile` preinstalls Pi `1.10.0` for the local smoke image while Harbor tasks start from upstream `swerebench/...` base images.
- **Planned fix:** Cache a pre-built Node `22` + Pi `1.10.0` tarball or local registry mirror mounted into Harbor containers so agent setup completes in seconds without depending on repeated GitHub/npm downloads.

## 4. Single-Key Free-Tier Capacity Ceiling

- **Observed gap:** Evaluating five multi-turn SWE-rebench tasks requires 60–150+ LLM calls per configuration, exceeding a single free-tier Google AI Studio project's `20 RPD` cap per model.
- **Planned fix:** Support multi-provider throughput-weighted defaults (starting on NVIDIA NIM or additional free/open-weight endpoints) or optional multi-project key rotation for batch benchmark evaluations.

## 5. Noisy `usage_field_drift` Rows on Empty Lifecycle Envelopes

- **Observed gap:** While real Pi `1.10.0` assistant usage rows are metered cleanly (`observed_cache_field: "cacheRead"`, `field_drift: false`), Pi emits empty intermediate envelopes containing zero token fields that still emit `usage_field_drift` rows in `routing.jsonl`. These rows leave cumulative totals unchanged while adding noise to JSONL traces.
- **Planned fix:** Filter non-assistant and empty lifecycle envelopes prior to calling `normalizeUsage()` so `usage_field_drift` triggers exclusively on genuine assistant responses missing known token fields.
