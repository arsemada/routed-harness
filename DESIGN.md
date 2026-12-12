# Architecture and Routing Design

- **Plugin entry:** `plugin/index.mjs` (manifest: `plugin/package.json`)
- **Policy:** `policy/routing-policy.json` (`copperline-routed-harness-free-tier@1.0.0`)
- **Target harness:** `@earendil-works/pi-coding-agent` (`1.10.0`)
- **Harbor adapter:** `scripts/harbor_routed_pi_agent.py` (`RoutedPi`)

---

## 1. System Architecture

The routed harness runs as an in-process Pi `1.10.0` extension loaded via `plugin/package.json` (`pi.extensions: ["./index.mjs"]`). Operating in-process provides direct access to Pi session lifecycle hooks, tool outcomes, token usage envelopes, and `pi.setModel()` / `pi.setThinkingLevel()` without an external HTTP proxy.

```text
Pi 1.10.0 lifecycle hooks (plugin/index.mjs)
  │
  ├──► Kill switch check (policy/validator.mjs :: resolveKillSwitch)
  ├──► HTTP resilience plan (plugin/resilience.mjs :: planProviderGuardrail)
  │        └──► HTTP 413 ──► Fresh sub-task spec (plugin/subtask.mjs)
  ├──► Decision engine (ROUTED_HARNESS_ENGINE = heuristic | llm-judge)
  │        ├── plugin/engines/heuristic-engine.mjs
  │        └── plugin/engines/llm-judge-engine.mjs
  ├──► Policy enforcer (plugin/policy-enforcer.mjs :: enforcePolicy)
  │        ├── Pool membership & latency filter
  │        ├── Path floors (payments/**, auth/**, security/**, migrations/**)
  │        ├── Cost ceiling ($2.50 soft cap / $3.50 hard stop)
  │        └── Cache break-even veto (plugin/pricing.mjs :: compareStayVsSwitch)
  └──► Telemetry & receipt (plugin/tracer.mjs) ──► routing.jsonl
```

---

## 2. Model Pool and Reference Pricing

Actual spend on free-tier Google AI Studio and NVIDIA NIM keys is `$0.00`. Reference pricing uses the published list cards in `policy/routing-policy.json`, yielding a **30.0×** input spread and **37.5×** output spread:

| Tier | Model ID | Provider | Ref Input / 1M | Ref Cache Read / 1M | Ref Output / 1M | Cache Write | Expected p95 | Thinking |
| ---: | --- | --- | ---: | ---: | ---: | ---: | ---: | :---: |
| **1** | `nvidia/nemotron-3.5-lightning-30b-a3b` | `nvidia` | `$0.05` | `$0.010` (`0.20×`) | `$0.20` | `1.00×` | `1,200 ms` | No |
| **2** | `google/gemini-3.8-flash` | `google` | `$0.75` | `$0.075` (`0.10×`) | `$3.75` | `1.00×` | `2,200 ms` | Yes |
| **3** | `google/gemini-4-hydrogen` | `google` | `$1.50` | `$0.075` (`0.05×`) | `$7.50` | `1.25×` | `4,500 ms` | Yes |

- **Default route:** `google/gemini-3.8-flash` (`medium` effort).
- **Kill-switch fallback:** `google/gemini-4-hydrogen` (`high` effort).
- **Cache TTL:** `300 s` across all three models.

---

## 3. Pi Lifecycle Hooks and Module Responsibilities

`plugin/index.mjs` registers nine Pi `1.10.0` hooks: `session_start`, `before_agent_start`, `message_end`, `turn_end`, `tool_execution_end`, `session_compact`, `after_provider_response`, `agent_end`, and `model_select`.

### 3.1 Decision Engines (`plugin/engines/`)

- **`heuristic-engine.mjs` (default):** Deterministic zero-latency classifier using session signals (consecutive failures, repeated edits to the same region, stalled turns, clean streak, and read-only turns). Steps up or down by one tier and picks the cheapest model at that tier. Contains zero path-floor logic.
- **`llm-judge-engine.mjs` (optional via `ROUTED_HARNESS_ENGINE=llm-judge`):** Issues a constrained JSON-only NVIDIA NIM chat completion requesting `{ model, effort, confidence }`. Malformed responses or unknown model IDs fall back to the heuristic engine.

### 3.2 Policy Enforcement (`plugin/policy-enforcer.mjs`)

- Treats every engine output as untrusted advice.
- Validates pool membership and applies `matchPathFloor()` for `payments/**`, `auth/**`, `security/**`, and `migrations/**`.
- Applies the `$2.50` per-task ceiling and `$3.50` hard stop.
- Runs `compareStayVsSwitch()` before voluntary switches, enforcing the 2-turn cooldown, `$0.02` immediate penalty cap, and 3-call payback horizon.

### 3.3 Usage Normalization and Metering (`plugin/pricing.mjs`)

- Recognizes Pi `1.10.0` usage envelopes (`{ input, output, cacheRead, cacheWrite, reasoning }`) first, followed by raw Google `usageMetadata` and OpenAI/NVIDIA `prompt_tokens` / `completion_tokens`.
- Flags `field_drift: true` only when none of the known token fields are present. Empty lifecycle envelopes emit `usage_field_drift` with zero tokens and leave cumulative meters untouched.
- Bills uncached input at the input rate, `cacheRead` at `input * cache_read_multiplier`, `cacheWrite` separately, and `output + reasoning` at the output rate.

### 3.4 Resilience, Sub-Tasks, and State Persistence

- **`plugin/resilience.mjs`:** Maps HTTP `413` to a fresh sub-task (`plugin/subtask.mjs`), HTTP `429` to exponential backoff plus cross-provider failover, and HTTP `503` to immediate cross-provider failover.
- **Hook timing:** `after_provider_response` records `provider_status` and increments the retry counter. `routeTurn()` executes the planned guardrail on the next `before_agent_start` call.
- **Compaction (`session_compact`):** Resets the tracked prompt prefix, records `cache_reset`, and accumulates `droppedThinkingTokens`.
- **Cross-process continuity:** Session signals persist to `ROUTED_HARNESS_STATE_FILE` (default `traces/session-state.json` in smoke tests) so `pi --continue` processes inherit read-only and clean-turn streaks.
- **Operator controls:** `/route` prints the latest routing explanation; `/route on` and `/route off` toggle the live kill switch. `agent_end` writes and prints the final cost receipt.

---

## 4. Container and Harbor Integration

- **Smoke image (`Dockerfile`):** `node:22-slim` with `bash`, `ca-certificates`, `git`, and `@earendil-works/pi-coding-agent@1.10.0` installed globally. `scripts/smoke-test.mjs` mounts `plugin/`, `policy/`, `scripts/`, and `traces/` at runtime and verifies a live `gemini-3.8-flash` to `nemotron-3.5-lightning-30b-a3b` transition.
- **Harbor Configuration Best (`scripts/harbor_routed_pi_agent.py`):** Subclasses `harbor.agents.installed.pi.Pi` as `RoutedPi`. Before launching `pi --print --mode json`, `RoutedPi` uploads `plugin/` and `policy/` into both `/tmp/harbor-pi-agent/extensions/` and `$HOME/.pi/agent/extensions/`, normalizes CRLF endings, sets `PI_CODING_AGENT_DIR=/tmp/harbor-pi-agent`, injects `GEMINI_API_KEY` and `NVIDIA_API_KEY` from the host environment or `.env`, and directs traces to `routing.jsonl` inside the Harbor agent log directory.
