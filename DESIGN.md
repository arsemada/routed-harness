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
  │     │        └──► HTTP 413 ──► Fresh sub-task handoff (plugin/subtask.mjs)
  │     ├──► Decision engine (ROUTED_HARNESS_ENGINE = heuristic | llm-judge)
  │     │        ├── plugin/engines/heuristic-engine.mjs
  │     │        └── plugin/engines/llm-judge-engine.mjs
  │     └──► Policy enforcer (plugin/policy-enforcer.mjs :: enforcePolicy)
  │              ├── Pool membership, latency filter, and provider cooldowns
  │              ├── Path floors (payments/**, auth/**, security/**, migrations/**)
  │              ├── Cost ceiling ($2.50 soft cap / $3.50 hard stop)
  │              └── Cache break-even veto (plugin/pricing.mjs :: compareStayVsSwitch)
  ├── message_end & turn_end
  │     ├──► Usage normalization & reference metering (plugin/pricing.mjs)
  │     └──► Immediate intra-turn 429/503 cooldown, failover, & followUp continuation
  └── agent_end ──► Structured receipt & JSONL trace (plugin/tracer.mjs -> routing.jsonl)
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

### 3.4 Intra-Session Routing and Immediate Error Failover (`plugin/resilience.mjs`)

- **Inner-turn routing (`turn_start`):** Evaluates `routeTurn()` on `turnIndex > 0` and applies `pi.setModel()` whenever the selected model, effort, or hard-stop status changes, enabling genuine multi-provider switches inside a single Harbor task prompt.
- **Immediate `429` / `503` failover (`handleMidTurnFailover`):** Invoked from `message_end` and `turn_end` (deduplicated per failed message). Parses HTTP status from `after_provider_response` or `message.errorMessage`, applies a 24-hour cooldown for daily `20 RPD` exhaustion (`2 min` for transient `429`, `60 s` for `503`), switches immediately to `nvidia/nemotron-3.5-lightning-30b-a3b`, logs `provider_failover` + `route`, and queues a `followUp` continuation via `pi.sendUserMessage()` (capped at 3 per session).
- **Compaction and sub-tasks:** `session_compact` resets the tracked prompt prefix and records `droppedThinkingTokens`. HTTP `413` routes to `plugin/subtask.mjs` to emit a clean parent-free sub-task specification.
- **Cross-process state and operator controls:** Persists session signals and `cooldownUntil` to `ROUTED_HARNESS_STATE_FILE`. `/route` explains the last decision; `/route on` and `/route off` toggle the live kill switch. `agent_end` writes and prints the end-of-task receipt.

---

## 4. Container and Harbor Integration

- **Smoke image (`Dockerfile`):** `node:22-slim` with `bash`, `ca-certificates`, `git`, and `@earendil-works/pi-coding-agent@1.10.0` preinstalled.
- **Hardened Harbor agent (`scripts/harbor_routed_pi_agent.py`):** `RoutedPi` subclasses `harbor.agents.installed.pi.Pi`:
  - **Retry-hardened `install()`:** Checks for existing Node `>= 22` and `pi@1.10.0`, downloads official Node `v22.19.0` Linux `.tar.gz` directly over `curl --http1.1` with retries (writing a `~/.nvm/nvm.sh` PATH shim for `Pi.run()`), falls back to `nvm` over HTTP/1.1 if needed, and retries `npm install -g` up to 3 times with `fetch-retries=5`. Combined with `--agent-setup-timeout-multiplier 2` (`720 s`) in `scripts/harbor-heldout.ps1`, this raised Best container execution from `1 / 5` (Attempt 1) to `4 / 5` (Attempt 2).
  - **Extension injection:** Uploads `plugin/` and `policy/` into `/tmp/harbor-pi-agent/extensions/` and `$HOME/.pi/agent/extensions/`, normalizes CRLF endings, sets `PI_CODING_AGENT_DIR=/tmp/harbor-pi-agent`, injects both `GEMINI_API_KEY` and `NVIDIA_API_KEY`, and directs JSONL telemetry to `routing.jsonl`.

---

## 5. Recommended Architectural Evolution: Cross-Provider Handoff Boundary

Attempt 2 proved that live mid-session switching from an OpenAI-compatible provider (`nvidia`) to Gemini thinking (`google/gemini-3.8-flash`) triggers `HTTP 400 INVALID_ARGUMENT` because replayed NVIDIA `toolCall` turns lack Gemini's cryptographic `thought_signature`. Two clean architectural remedies follow directly from the existing design:

1. **Cross-provider fresh sub-task handoff:** Treat any switch across incompatible tool-signature families (`openai-completions` -> `google-generative-ai` with thinking enabled) as a context-boundary handoff using `plugin/subtask.mjs` (the same clean-context mechanism already implemented for HTTP `413`), summarizing prior tool findings into a fresh prompt with zero unsigned `functionCall` parts.
2. **HTTP `400` signature-mismatch recovery:** Extend `extractErrorStatus()` and `handleMidTurnFailover()` in `plugin/resilience.mjs` and `plugin/index.mjs` to catch `HTTP 400` `thought_signature` rejections, mark incompatible cross-provider replay for the current session, and automatically fall back to same-provider reasoning without terminating the agent loop.
