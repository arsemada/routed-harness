# Architecture and Routing Design

- **Plugin entry:** `plugin/index.mjs` (manifest: `plugin/package.json`)
- **Policy:** `policy/routing-policy.json` (`copperline-routed-harness-free-tier@1.0.0`)
- **Target harness:** `@earendil-works/pi-coding-agent` (`1.10.0`)
- **Harbor adapter:** `scripts/harbor_routed_pi_agent.py` (`RoutedPi`)

---

## 1. System Architecture

The routed harness executes as an in-process Pi `1.10.0` extension loaded via `plugin/package.json` (`pi.extensions: ["./index.mjs"]`). Running in-process grants direct access to Pi session lifecycle hooks, tool outcomes, token usage envelopes, `pi.setModel()`, `pi.setThinkingLevel()`, and `pi.sendUserMessage()`.

```text
Pi 1.10.0 lifecycle hooks (plugin/index.mjs)
  ├── before_agent_start (turn 0) & turn_start (inner turns > 0)
  │     ├──► Kill switch check (policy/validator.mjs :: resolveKillSwitch)
  │     ├──► HTTP resilience guardrail (plugin/resilience.mjs :: planProviderGuardrail)
  │     │        └──► HTTP 413 ──► In-memory sub-task spec & session entry (plugin/subtask.mjs)
  │     ├──► Decision engine (ROUTED_HARNESS_ENGINE = heuristic | llm-judge)
  │     │        ├── plugin/engines/heuristic-engine.mjs
  │     │        └── plugin/engines/llm-judge-engine.mjs
  │     └──► Policy enforcer (plugin/policy-enforcer.mjs :: enforcePolicy)
  │              ├── Pool membership, latency filter, and provider cooldowns
  │              ├── Path floors (payments/**, auth/**, security/**, migrations/**)
  │              ├── Cost ceiling ($2.50 soft cap / $3.50 hard stop)
  │              └── Cache break-even veto (plugin/pricing.mjs :: compareStayVsSwitch)
  ├── session_compact ──► Resets prefixTokens & cacheAnchorMs; adds droppedThinkingTokens
  ├── message_end & turn_end
  │     ├──► Usage normalization & reference metering (plugin/pricing.mjs)
  │     └──► Immediate intra-turn 429/503 cooldown, failover, & followUp continuation
  └── agent_end ──► Structured receipt (with Config A estimate) & JSONL trace (plugin/tracer.mjs)
```

---

## 2. Model Pool and Reference Pricing

Actual spend on free-tier Google AI Studio and NVIDIA NIM keys is `$0.00`. Reference pricing uses the published list cards in `policy/routing-policy.json`, producing a **30.0×** input spread and **37.5×** output spread:

| Tier | Model ID | Provider | Ref Input / 1M | Ref Cache Read / 1M | Ref Output / 1M | Cache Write | Expected p95 | Thinking |
| ---: | --- | --- | ---: | ---: | ---: | ---: | ---: | :---: |
| **1** | `nvidia/nemotron-3.5-lightning-30b-a3b` | `nvidia` | `$0.05` | `$0.010` (`0.20×`) | `$0.20` | `1.00×` | `1,200 ms` | No |
| **2** | `google/gemini-3.8-flash` | `google` | `$0.75` | `$0.075` (`0.10×`) | `$3.75` | `1.00×` | `2,200 ms` | Yes |
| **3** | `google/gemini-4-hydrogen` | `google` | `$1.50` | `$0.075` (`0.05×`) | `$7.50` | `1.25×` | `4,500 ms` | Yes |

- **Default entry route (`defaults`):** `nvidia/nemotron-3.5-lightning-30b-a3b` (`low` effort). Starting on high-throughput NVIDIA NIM preserves Google AI Studio's `20 RPD` free-tier quota for mid-session escalations and sensitive-path floors.
- **Kill-switch fallback:** `google/gemini-4-hydrogen` (`high` effort).
- **Cache TTL:** `300 s` across all three models.

---

## 3. Pi Lifecycle Hooks and Module Responsibilities

`plugin/index.mjs` registers ten Pi `1.10.0` hooks: `session_start`, `before_agent_start`, `turn_start`, `message_end`, `turn_end`, `tool_execution_end`, `session_compact`, `after_provider_response`, `agent_end`, and `model_select`.

### 3.1 Decision Engines (`plugin/engines/`)

- **`heuristic-engine.mjs` (default):** Zero-latency deterministic classifier driven by session signals (`consecutiveFailures`, `repeatedRegionEdits`, `stalledTurns`, `consecutiveCleanTurns`, `readOnly`). Steps up or down by one tier and picks the cheapest model at that tier. Contains zero path-floor logic.
- **`llm-judge-engine.mjs` (optional via `ROUTED_HARNESS_ENGINE=llm-judge`):** Requests constrained `{ model, effort, confidence }` JSON from NVIDIA NIM. Malformed JSON, out-of-range confidence, or foreign model IDs fall back to the heuristic engine.

### 3.2 Policy Enforcement (`plugin/policy-enforcer.mjs`)

- Treats every engine proposal as untrusted input.
- Enforces pool membership, `matchPathFloor()` for touched files recorded via `tool_execution_end` (`state.turnFiles`), latency bounds (`5,000 ms`), and active provider cooldowns (`provider_cooldown`).
- Enforces the `$2.50` per-task reference ceiling and `$3.50` hard stop (`budget_hard_stop`).
- Runs `compareStayVsSwitch()` on voluntary cost-saving step-downs (`model.tier < current.tier`), applying the 2-turn cooldown, `$0.02` immediate penalty cap, and 3-call payback horizon. Struggle step-ups (`model.tier > current.tier`), mandatory path floors, latency replacements, and emergency failovers bypass the cost-payback veto.

### 3.3 Usage Normalization and Metering (`plugin/pricing.mjs`)

- Normalizes Pi `1.10.0` usage envelopes (`{ input, output, cacheRead, cacheWrite, reasoning }`) first, followed by raw Google `usageMetadata` and OpenAI/NVIDIA `prompt_tokens` / `completion_tokens`.
- Flags `field_drift: true` exclusively when none of the known token fields are present. Empty lifecycle envelopes emit `usage_field_drift` with zero tokens without modifying cumulative totals.
- Bills uncached input at the input rate, `cacheRead` at `input * cache_read_multiplier`, `cacheWrite` separately, and `output + reasoning` at the output rate.

### 3.4 Switch-Loss Accounting and Next-Call Verification

Model switches carry two measurable losses accounted for directly in `plugin/pricing.mjs` and `plugin/index.mjs`:

1. **Prompt-cache write loss (`compareStayVsSwitch`):** When the active prefix is warm (`!compacted && prefixTokens > 0 && elapsedSec < fromModel.cache_ttl_sec`), staying pays `prefixTokens * from.input_rate * from.cache_read_multiplier`, whereas switching pays a cold write of `prefixTokens * to.input_rate * to.cache_write_multiplier` on the destination model. Every `route` event logs `stay_cost_usd`, `switch_cost_usd`, and `penalty_usd` (`switch_cost_usd - stay_cost_usd`). If the warm prefix is reset by `session_compact` or expires beyond `300 s`, the warm-cache penalty drops to `$0`.
2. **Dropped thinking-token loss (`droppedThinkingTokens`):** Whenever a model changes (`fromModel.id !== toModel.id`) or `session_compact` fires, `applyDecision()` / `session_compact` accumulates `state.thinkingTokens` into `state.droppedThinkingTokens` because reasoning traces from the prior model are not preserved across model boundaries or compaction. Attempt 2 receipts logged `1,234` dropped thinking tokens across 4 switches (`1,187` on `hermes`, `12` on `pyinfra`, `27` on `fusesoc`, `8` on `ytmusicapi`).
3. **Next-call application testing (verifying the switch takes effect on the very next provider call):**
   - **Unit tests (`plugin/plugin.test.mjs`):** Mock `pi.setModel()` and `pi.setThinkingLevel()` and assert that `before_agent_start`, `turn_start`, and `handleMidTurnFailover` resolve the target `(provider, api_model)` pair, invoke `pi.setModel()` synchronously *before* returning control to Pi's agent loop, emit `model_applied: true` in the `route` trace, and (on `429`/`503`) queue a `followUp` message via `pi.sendUserMessage()` so the next call runs on the failover provider. Separate cross-process persistence tests confirm `session-state.json` carries clean-turn signals into the next Pi process.
   - **Live container smoke test (`scripts/smoke-inside.mjs`, `npm run smoke`):** Runs two chained Pi `--print --mode json` turns against the live providers (`--continue`), parses `traces/smoke.jsonl`, locates the second `route` event (`model_applied: true`), and asserts that the **next `usage` event after that `route` row** belongs to the new target provider with `input_tokens > 0`, `actual_usd === 0`, and `reference_usd > 0`.

### 3.5 Context Integrity: Implemented Behavior vs. Intended Isolation

To avoid overstating isolation guarantees, the table below separates what is **currently implemented in code** from the **intended full process/session isolation**:

| Mechanism | Currently Implemented Behavior (`plugin/index.mjs`, `plugin/subtask.mjs`) | Intended Full Isolation (Open Gap — `KNOWN_GAPS.md`) |
| --- | --- | --- |
| **In-session model switch (`before_agent_start` / `turn_start`)** | Calls `pi.setModel()` and `pi.setThinkingLevel()` inside the active Pi session; full parent conversation history (`messages`) stays in-session and is replayed to the next provider. | Keep in-session replay for same-provider switches; trigger a sanitized handoff boundary whenever switching across incompatible tool-signature families (e.g., `openai-completions` -> Gemini thinking). |
| **Compaction (`session_compact`)** | Resets `state.prefixTokens = 0`, adds `state.thinkingTokens` into `state.droppedThinkingTokens`, resets `state.thinkingTokens = 0` and `state.cacheAnchorMs = now()`, and writes a `cache_reset` event to `routing.jsonl`. **Does not trigger `spawnFreshSubtask()` or start a new Pi session.** | Optionally pair post-compaction handoffs with clean context boundaries when switching providers immediately after compaction. |
| **HTTP `413` fresh sub-task (`plugin/subtask.mjs`)** | On `httpStatus === 413`, `spawnFreshSubtask()` builds an in-memory task object (`{ spec, messages: [], kill_switch, model_id, effort }`), records a `"routed-harness-subtask"` session entry via `pi.appendEntry()`, writes a `fresh_subtask` trace event, and displays a UI warning. **Does not launch a separate child Pi process or replace the active session's message array.** | Spawn an isolated child Pi process (or rewrite `event.messages` via Pi `1.10.0`'s `context` hook) initialized strictly from `spec` with `messages: []` so the parent transcript is never resent on `413` or cross-provider replay. |

### 3.6 Intra-Session Routing and Immediate Error Failover (`plugin/resilience.mjs`)

- **Inner-turn routing (`turn_start`):** Evaluates `routeTurn()` on `turnIndex > 0` and applies `pi.setModel()` whenever the selected model, effort, or hard-stop status changes, enabling live multi-provider switches inside a single Harbor task prompt.
- **Immediate `429` / `503` failover (`handleMidTurnFailover`):** Invoked from `message_end` and `turn_end` (deduplicated per failed message). Parses HTTP status from `after_provider_response` or `message.errorMessage`, applies a 24-hour cooldown for daily `20 RPD` exhaustion (`2 min` for transient `429`, `60 s` for `503`), switches immediately to `nvidia/nemotron-3.5-lightning-30b-a3b`, logs `provider_failover` + `route`, and queues a `followUp` continuation via `pi.sendUserMessage()` (capped at 3 per session).
- **Cross-process state and operator controls:** Persists session signals and `cooldownUntil` to `ROUTED_HARNESS_STATE_FILE`. `/route` explains the last decision; `/route on` and `/route off` toggle the live kill switch. `agent_end` writes and prints the end-of-task receipt (explicitly labeling the Configuration A counterfactual figure as an estimate).

---

## 4. Container and Harbor Integration

- **Smoke image (`Dockerfile`):** `node:22-slim` with `bash`, `ca-certificates`, `git`, and `@earendil-works/pi-coding-agent@1.10.0` preinstalled.
- **Hardened Harbor agent (`scripts/harbor_routed_pi_agent.py`):** `RoutedPi` subclasses `harbor.agents.installed.pi.Pi`:
  - **Retry-hardened `install()`:** Checks for existing Node `>= 22` and `pi@1.10.0`, downloads official Node `v22.19.0` Linux `.tar.gz` directly over `curl --http1.1` with retries (writing a `~/.nvm/nvm.sh` PATH shim for `Pi.run()`), falls back to `nvm` over HTTP/1.1 if needed, and retries `npm install -g` up to 3 times with `fetch-retries=5`. Combined with `--agent-setup-timeout-multiplier 2` (`720 s`) in `scripts/harbor-heldout.ps1`, this raised Best container execution from `1 / 5` (Attempt 1) to `4 / 5` (Attempt 2).
  - **Extension injection:** Uploads `plugin/` and `policy/` into `/tmp/harbor-pi-agent/extensions/` and `$HOME/.pi/agent/extensions/`, normalizes CRLF endings, sets `PI_CODING_AGENT_DIR=/tmp/harbor-pi-agent`, injects both `GEMINI_API_KEY` and `NVIDIA_API_KEY`, and directs JSONL telemetry to `routing.jsonl`.

---

## 5. Planned Architectural Evolution: Cross-Provider Handoff Boundary

Attempt 2 proved that live mid-session switching from an OpenAI-compatible provider (`nvidia`) to Gemini thinking (`google/gemini-3.8-flash`) triggers `HTTP 400 INVALID_ARGUMENT` because replayed NVIDIA `toolCall` turns lack Gemini's cryptographic `thought_signature`. Two concrete architectural remedies follow directly from the existing design:

1. **Real session-isolated cross-provider handoff:** Upgrade `plugin/subtask.mjs` (or wire Pi `1.10.0`'s `context` hook) so cross-provider transitions across incompatible tool-signature families (`openai-completions` -> `google-generative-ai` thinking) actually launch a clean child session or rewrite `event.messages` into a compact text summary containing zero unsigned `functionCall` parts.
2. **HTTP `400` signature-mismatch recovery:** Extend `extractErrorStatus()` and `handleMidTurnFailover()` in `plugin/resilience.mjs` and `plugin/index.mjs` to catch `HTTP 400` `thought_signature` rejections, mark incompatible cross-provider replay for the active session, and automatically fall back to same-provider reasoning without terminating the agent loop.
