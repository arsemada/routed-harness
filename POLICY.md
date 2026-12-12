# Routing Policy (`POLICY.md`)

**Policy file:** `policy/routing-policy.json`  
**Schema:** `policy/routing-policy.schema.json`  
**Validator:** `policy/validator.mjs` (`npm run validate:policy`)  
**Policy version:** `1.0.0` (`copperline-routed-harness-free-tier`)

---

## Plain-English Summary (For Non-Engineers)

This document defines the **hard guardrails** for **The Routed Harness**.

- **Decision engines suggest** which AI model and reasoning effort to try next.
- **This policy decides** what is allowed, enforces safety floors on sensitive code, caps spending per task, avoids wasteful mid-session switches that break warm prompt caches, and provides a single kill switch that immediately pins work back to the safest frontier model.
- **Fail-closed guarantee:** If anyone edits `policy/routing-policy.json` and mistypes or renames a required rule (for example renaming `floor` to `min_tier`, as modeled in our interim scenario `floor-field-rename`), the plugin **refuses to start** rather than silently dropping safety floors.

---

## 1. Kill Switch (Emergency Off)

| Setting | Value | Meaning |
| --- | --- | --- |
| Default state (`kill_switch.enabled`) | `true` | Routing is enabled by default. |
| Environment override (`kill_switch.env_var`) | `ROUTED_HARNESS_ENABLED` | Setting `ROUTED_HARNESS_ENABLED=false` (or `0` / `off`) immediately disables routing. |
| Fallback model (`kill_switch.fallback_model_id`) | `google/gemini-4-hydrogen` | When routing is off, every call pins to Tier 3 Frontier. |
| Fallback effort (`kill_switch.fallback_effort`) | `high` | Reasoning effort used while pinned to fallback. |

The kill switch is read **live on every routing decision** (never cached for a TTL), guarding against stale kill-switch divergence (`fallback-flag-mismatch`). Malformed environment values fail safe to disabled (pinned fallback).

---

## 2. Allowed Model Pool (≥2 Providers, ≥3× Price Spread)

The pool spans **2 creators** (`google` and `nvidia`) on free-tier routes. List prices are the reference meter; live calls through the free keys bill **$0** actual spend. Input spread is **30.0×** (`$1.50` vs. `$0.05` per million tokens). Output spread is **37.5×** (`$7.50` vs. `$0.20`).

| Tier | Model ID | Provider | Label | Input ($/Mtok) | Output ($/Mtok) | Cache Read | Cache Write | Cache TTL | Expected p95 Latency | Thinking |
| ---: | --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| **3** | `google/gemini-4-hydrogen` | `google` | Frontier | $1.50 | $7.50 | `0.05×` | `1.25×` | 300s (5m) | 4,500 ms | Yes |
| **2** | `google/gemini-3.8-flash` | `google` | Standard | $0.75 | $3.75 | `0.10×` | `1.00×` | 300s (5m) | 2,200 ms | Yes |
| **1** | `nvidia/nemotron-3.5-lightning-30b-a3b` | `nvidia` | Economy | $0.05 | $0.20 | `0.20×` | `1.00×` | 300s (5m) | 1,200 ms | No |

- **Default starting model (`defaults`):** `google/gemini-3.8-flash` at `medium` effort.
- **Allowed reasoning efforts (`allowed_efforts`):** `low`, `medium`, `high`.
- **Reference prices:** Gemini 4 Hydrogen and Gemini 3.8 Flash use the Google AI Studio list (`$1.50/$7.50` and `$0.75/$3.75` per million, cache read `0.05×` and `0.10×`). Hydrogen's cache-write premium is `1.25×` (published cache-creation price on that model id). Nemotron 3.5 Lightning uses the NVIDIA model list card mirrored by Fireworks (`$0.05/$0.20`, cache read `0.20×`, no write surcharge). The free `build.nvidia.com` and AI Studio routes do not change these reference rates.
- **Pinned Configuration A** for end-of-task receipts is `google/gemini-4-hydrogen`: the same token counts priced entirely on the frontier reference card.

---

## 3. Sensitive-Path Minimum Tiers (Floors)

Whenever a task reads or edits any file matching a pattern below, **no decision engine, step-down rule, or cost pressure may route below the listed tier or effort**:

| Path Pattern | Minimum Tier (`floor`) | Minimum Effort (`min_effort`) | Rationale |
| --- | ---: | --- | --- |
| `payments/**` | **3** (Frontier) | `high` | Direct financial risk; must stay on Tier 3. |
| `auth/**` | **3** (Frontier) | `high` | Authentication and session logic; must stay on Tier 3. |
| `security/**` | **3** (Frontier) | `high` | Security-critical code; must stay on Tier 3. |
| `migrations/**` | **2** (Standard) | `medium` | Database schema migrations require at least Tier 2. |

If a turn touches multiple paths, the **strictest** matching floor and effort win.

---

## 4. Cost Ceiling & Latency Target

### Cost Ceiling (`cost_ceiling`)
- **Per-task budget (`per_task_usd`):** `$2.50`. Once cumulative task spend reaches `$2.50`, the policy blocks further step-ups above the active path floor and prefers the cheapest eligible model meeting the floor.
- **Soft warning (`soft_warn_ratio`):** `0.80` (`$2.00`). Emits a budget warning in decision traces and `/route`.
- **Hard stop (`hard_stop_usd`):** `$3.50`. Halts further routed calls for the task (recorded as a `budget_hard_stop` trace event) to prevent runaway loops.

### Latency Target (`latency_target`)
- **Max expected p95 latency (`max_p95_latency_ms`):** `5,000 ms`. Models exceeding this target are excluded from routing unless required as the sole model satisfying a mandatory path floor.

---

## 5. Step-Up, Step-Down, and No-Switch Rules

### Step-Up Signals (`step_up`)
The policy escalates by one tier (up to Tier 3) and increases effort when the session shows struggle:
- **Failing tests or commands (`consecutive_failures`):** `2` consecutive failed tool/test runs.
- **Repeated region edits (`repeated_region_edits`):** `3` edits to the same file region without progress.
- **Stalled turns (`stalled_turns`):** `3` consecutive turns with no net progress.

### Step-Down Rules (`step_down`)
To save cost without hurting quality, the policy permits stepping down one tier (never below the active path floor):
- **Clean streak (`consecutive_clean_turns`):** After `3` consecutive clean/passing turns.
- **Read-only turns (`allow_on_read_only`):** `true` — pure exploration/read/search turns on non-floored paths may step down (subject to the no-switch cache check below).

### No-Switch Rules (`no_switch` — Prompt-Cache Protection)
Switching models mid-session can cost *more* when the current model holds a warm prompt cache (e.g., 60k tokens at `0.05×` read vs. paying `1.25×` cache write on a new model). The policy blocks voluntary switches (non-floor, non-step-up) when **any** of the following holds:
- **Switch cooldown (`min_turns_between_switches`):** Fewer than `2` turns since the last model switch (prevents thrashing).
- **Immediate penalty cap (`max_immediate_switch_penalty_usd`):** Switching costs more than `$0.02` extra on the immediate next call compared to staying on the warm cache.
- **Payback horizon (`max_payback_calls`):** Expected savings on subsequent calls would take more than `3` calls to pay back the immediate cache-write penalty.

**Cold-cache windows** (after an idle gap `> cache_ttl_sec`, immediately after Pi `compact()`, or at the start of a fresh sub-task) carry zero warm-cache penalty and are therefore the cheapest moments to switch.

---

## 6. Rule-to-Code Traceability

Every rule in this document maps 1:1 to `policy/routing-policy.json` and is enforced by `policy/validator.mjs` (plus the Step 3 policy enforcer in `plugin/`):

| `POLICY.md` Section | JSON Field(s) | Schema / Load Check (`policy/validator.mjs`) | Runtime Enforcement (Step 3 `plugin/`) |
| --- | --- | --- | --- |
| Policy version | `policy_version` | Strict semver `X.Y.Z` | Logged on every JSONL trace record |
| Kill switch | `kill_switch.*` | Valid model/effort, live `resolveKillSwitch()` | Bypasses engine; pins to fallback model/effort |
| Allowed model pool | `models[]` | ≥2 providers, ≥3× price spread, unique IDs | Engine suggestions outside pool rejected |
| Sensitive-path floors | `path_floors[]` | Exact keys (`floor`, `min_effort`), satisfiable tier | `matchPathFloor()` clamps model tier & effort upward |
| Cost ceiling | `cost_ceiling.*` | `hard_stop_usd >= per_task_usd > 0`, ratio ∈ `(0,1]` | Blocks step-ups at `per_task_usd`; halts at `hard_stop_usd` |
| Latency target | `latency_target.max_p95_latency_ms` | Integer ≥ 1, ≥1 pool model fits | Filters slow models unless required by floor |
| Step-up / Step-down | `step_up.*`, `step_down.*` | Positive integer thresholds | Escalates on struggle; permits step-down on clean/read-only |
| No-switch (cache) | `no_switch.*` | Non-negative cooldown, penalty, payback | Blocks voluntary switches that fail cache-payback math |
| Fail-closed integrity | All objects (`additionalProperties: false`) | Rejects unknown/renamed keys (e.g., `floor` → `min_tier`) | Startup fails fast with `PolicyValidationError` |
