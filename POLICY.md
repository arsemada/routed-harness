# Routing Policy

- **Policy name:** `copperline-routed-harness-free-tier`
- **Policy version:** `1.0.0`
- **Machine-readable policy:** `policy/routing-policy.json`
- **JSON Schema:** `policy/routing-policy.schema.json`
- **Validator:** `policy/validator.mjs` (`npm run validate:policy`)

---

## 1. Purpose and Fail-Closed Guarantee

This document specifies the hard routing invariants enforced by The Routed Harness.

- **Separation of roles:** Decision engines propose a `(model_id, effort)` candidate. `plugin/policy-enforcer.mjs` treats every proposal as untrusted and enforces the rules in `policy/routing-policy.json`.
- **Fail-closed startup:** Every schema object sets `additionalProperties: false`. Missing required keys or renamed fields (such as renaming `floor` to `min_tier`, modeled in `floor-field-rename`) raise `PolicyValidationError` at load time and halt startup.

---

## 2. Kill Switch

| Field | Value | Behavior |
| --- | --- | --- |
| `kill_switch.enabled` | `true` | Routing is active by default. |
| `kill_switch.env_var` | `ROUTED_HARNESS_ENABLED` | Setting `false`, `0`, or `off` disables routing immediately. |
| `kill_switch.fallback_model_id` | `google/gemini-4-hydrogen` | Pinned model when routing is disabled. |
| `kill_switch.fallback_effort` | `high` | Pinned reasoning effort when routing is disabled. |

`resolveKillSwitch()` reads the environment variable and `/route` runtime override live on every decision. Malformed environment values fail safe to the pinned Tier 3 fallback.

---

## 3. Allowed Model Pool

The pool spans **2 providers** (`google` and `nvidia`) on free-tier routes. Actual spend is **$0.00** across all free-tier calls. Published list prices serve as the reference cost meter, giving a **30.0×** input price spread (`$1.50` vs. `$0.05` per million tokens) and a **37.5×** output price spread (`$7.50` vs. `$0.20` per million tokens).

| Tier | Model ID | Provider | Label | Input ($/Mtok) | Output ($/Mtok) | Cache Read | Cache Write | Cache TTL | Expected p95 Latency | Thinking |
| ---: | --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | :---: |
| **3** | `google/gemini-4-hydrogen` | `google` | Frontier | `$1.50` | `$7.50` | `0.05×` (`$0.075`) | `1.25×` | `300 s` | `4,500 ms` | Yes |
| **2** | `google/gemini-3.8-flash` | `google` | Standard | `$0.75` | `$3.75` | `0.10×` (`$0.075`) | `1.00×` | `300 s` | `2,200 ms` | Yes |
| **1** | `nvidia/nemotron-3.5-lightning-30b-a3b` | `nvidia` | Economy | `$0.05` | `$0.20` | `0.20×` (`$0.010`) | `1.00×` | `300 s` | `1,200 ms` | No |

- **Defaults (`defaults`):** `nvidia/nemotron-3.5-lightning-30b-a3b` at `low` effort (preserves scarce Google `20 RPD` free-tier quota during initial exploration).
- **Allowed reasoning efforts (`allowed_efforts`):** `low`, `medium`, `high`.
- **Pricing sources:** Google AI Studio list pricing for Gemini 4 Hydrogen and Gemini 3.8 Flash; NVIDIA model card pricing mirrored by Fireworks for Nemotron 3.5 Lightning.
- **Configuration A receipt baseline:** End-of-task receipts price the identical token stream on `google/gemini-4-hydrogen` to report counterfactual reference savings.

---

## 4. Sensitive-Path Floors

When a turn reads or edits files matching any pattern below, `matchPathFloor()` clamps the selected tier and effort upward to at least the configured minimum.

| Pattern | Minimum Tier (`floor`) | Minimum Effort (`min_effort`) | Rationale |
| --- | ---: | --- | --- |
| `payments/**` | **3** (Frontier) | `high` | Payments code carries direct financial risk and stays on Tier 3. |
| `auth/**` | **3** (Frontier) | `high` | Authentication and session logic stays on Tier 3. |
| `security/**` | **3** (Frontier) | `high` | Security-critical code stays on Tier 3. |
| `migrations/**` | **2** (Standard) | `medium` | Schema migrations require at least Tier 2. |

When multiple patterns match in a single turn, the strictest tier and effort win.

---

## 5. Cost Ceiling and Latency Target

### Cost Ceiling (`cost_ceiling`)

- **`per_task_usd` (`$2.50`):** Once cumulative task reference spend reaches `$2.50`, the enforcer blocks voluntary step-ups above the active path floor and prefers the cheapest eligible model satisfying the floor.
- **`soft_warn_ratio` (`0.80` / `$2.00`):** Emits a budget warning in JSONL traces and `/route`.
- **`hard_stop_usd` (`$3.50`):** Halts routed calls for the task and records a `budget_hard_stop` trace event.

### Latency Target (`latency_target`)

- **`max_p95_latency_ms` (`5,000 ms`):** Excludes models whose expected p95 latency exceeds `5,000 ms` unless the model is the sole pool member satisfying a mandatory path floor.

---

## 6. Step-Up, Step-Down, and Prompt-Cache Rules

### Step-Up Thresholds (`step_up`)

- **`consecutive_failures` (`2`):** Two consecutive failed tool or test runs.
- **`repeated_region_edits` (`3`):** Three edits to the same file region without progress.
- **`stalled_turns` (`3`):** Three consecutive turns with no net progress.

### Step-Down Rules (`step_down`)

- **`consecutive_clean_turns` (`3`):** Permits stepping down one tier after three consecutive clean turns.
- **`allow_on_read_only` (`true`):** Permits stepping down one tier on pure read/search turns outside floored paths.

### Prompt-Cache Protection (`no_switch`)

Voluntary switches are blocked whenever any of the following conditions holds:

- **`min_turns_between_switches` (`2`):** Fewer than two turns have elapsed since the previous switch.
- **`max_immediate_switch_penalty_usd` (`$0.02`):** Immediate next-call cache-write cost exceeds warm-cache stay cost by more than `$0.02`.
- **`max_payback_calls` (`3`):** Recovering the immediate switch penalty would require more than three subsequent calls.

Mandatory path-floor upgrades, latency replacements, struggle step-ups (`model.tier > current.tier`), and emergency provider failovers (`provider_cooldown` / `429` / `503`) bypass the voluntary cost-payback veto. Cold-cache windows (idle gap exceeding `cache_ttl_sec`, post-compaction resets, or fresh sub-tasks) carry zero warm-cache penalty.

---

## 7. Rule-to-Code Traceability

| Policy Section | JSON Field(s) | Load Validation (`policy/validator.mjs`) | Runtime Enforcement (`plugin/`) |
| --- | --- | --- | --- |
| Policy version | `policy_version` | Strict semver `X.Y.Z` | Logged on plugin load and trace metadata |
| Kill switch | `kill_switch.*` | Valid fallback model/effort; live `resolveKillSwitch()` | Bypasses engine and pins fallback model/effort |
| Model pool | `models[]` | `>= 2` providers, `>= 3x` input spread, unique IDs | Rejects engine proposals outside the pool |
| Path floors | `path_floors[]` | Exact keys (`floor`, `min_effort`), satisfiable tier | `matchPathFloor()` clamps tier and effort upward |
| Cost ceiling | `cost_ceiling.*` | `hard_stop_usd >= per_task_usd > 0`, ratio in `(0, 1]` | Blocks step-ups at `$2.50`; halts at `$3.50` |
| Latency target | `latency_target.max_p95_latency_ms` | Positive integer with `>= 1` eligible model | Filters slow models unless required by floor |
| Step-up / Step-down | `step_up.*`, `step_down.*` | Positive integer thresholds | Heuristic engine proposes tier changes from signals |
| No-switch (cache) | `no_switch.*` | Non-negative cooldown, penalty, and payback bounds | `compareStayVsSwitch()` vetoes wasteful switches |
| Fail-closed schema | All objects (`additionalProperties: false`) | Rejects unknown or renamed keys | Throws `PolicyValidationError` before startup |
