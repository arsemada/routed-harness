# Known Gaps and Missing Features

Every gap, partial implementation, and evaluation limit below is traced directly to source code (`plugin/`, `policy/`, `scripts/`) and observed artifacts from Configurations A, B, Best Attempt 1 (`runs/Best-attempt1`), and Best Attempt 2 (`runs/Best/Best`).

---

## 1. Cross-Provider Tool History Incompatibility (`HTTP 400 thought_signature`)

- **Observed gap:** In Configuration Best Attempt 2, all 4 executed tasks (`hermes-webui-330`, `pyinfra-1679`, `fusesoc-776`, `ytmusicapi-909`) escalated cleanly from `nvidia/nemotron-3.5-lightning-30b-a3b` to `google/gemini-3.8-flash` (`medium` thinking) on `"consecutive failures"`. On the immediate post-switch request, Google's `google-generative-ai` API returned `HTTP 400 INVALID_ARGUMENT: Function call is missing a thought_signature in functionCall parts` because prior assistant `toolCall` turns produced by NVIDIA's `openai-completions` API carry `thinkingSignature: "reasoning_content"` and omit Gemini's cryptographic `thought_signature`. Because `handleMidTurnFailover()` handles `429` and `503` only, the `400` error terminated all 4 tasks with `0` post-switch tokens.
- **Concrete architectural fixes:**
  1. **Real session-isolated or `context`-hook cross-provider handoff:** Detect transitions from OpenAI-compatible endpoints into Gemini thinking models and strip/fold unsigned `toolCall`/`toolResult` history into a clean text summary containing zero unsigned `functionCall` parts before calling Google.
  2. **HTTP `400` signature-mismatch recovery in `handleMidTurnFailover()`:** Extend `extractErrorStatus()` and `handleMidTurnFailover()` in `plugin/resilience.mjs` and `plugin/index.mjs` to catch `HTTP 400` `thought_signature` rejections, mark cross-provider transcript replay incompatible for the active session, and automatically fall back to same-provider reasoning via `followUp` continuation so the task never aborts mid-run.

## 2. Sub-Task Session Isolation and Compaction Handoff Are Only Partially Implemented

- **Observed gap (code-level limit):**
  - `plugin/subtask.mjs :: spawnFreshSubtask()` constructs an in-memory parent-free task object (`{ spec, messages: [], kill_switch, model_id, effort }`), and `plugin/index.mjs` records a `"routed-harness-subtask"` session entry via `pi.appendEntry()`, writes a `fresh_subtask` trace event, and sends a UI notification. It **does not launch a separate child Pi process or separate Pi session**, nor does it replace the active Pi session's message history.
  - `session_compact` resets `state.prefixTokens`, adds `state.thinkingTokens` to `state.droppedThinkingTokens`, updates `state.cacheAnchorMs`, and logs `cache_reset`. **Compaction does not itself trigger `spawnFreshSubtask()` or a clean-context handoff.**
- **Planned fix:** Wire Pi `1.10.0`'s `context` hook (to rewrite `event.messages` cleanly on HTTP `413` and cross-provider handoffs) or spawn a child `pi --print` subprocess initialized strictly from `spec` with `messages: []`.

## 3. Unit-Tested-Only Code Paths Unexercised Live in Attempt 2

- **Observed gap:** Three implemented features pass deterministic unit tests in `plugin/plugin.test.mjs` (`31 / 31`) yet did not execute live inside Attempt 2 Harbor containers:
  1. **`llm-judge-engine.mjs`:** Held-out Harbor runs used the default `heuristic` engine; live NVIDIA NIM JSON judge calls were not benchmarked on Harbor.
  2. **Mid-turn `429`/`503` cooldown failover + `followUp` continuation:** Defaulting entry to NVIDIA NIM prevented Google `429`/`503` responses in Attempt 2 (`0` events logged), leaving live container failover untested until cross-provider replay works.
  3. **Voluntary step-down `no_switch` warm-cache veto:** All 4 live Attempt 2 switches were upward struggle escalations (which intentionally bypass the voluntary cost-payback veto), so live downward `no_switch` vetoes were verified in unit tests rather than Attempt 2 traces.
- **Planned fix:** Run a dedicated live Harbor validation pass for `llm-judge`, live `429` failover, and downward `no_switch` vetoes once Gap #1 is fixed.

## 4. Escalation Sensitivity to Benign Non-Zero Tool Exit Codes

- **Observed gap:** `noteTool()` counts any non-zero bash `exitCode` (such as `grep` returning exit code `1` when a pattern has no match) as a consecutive failure. Two consecutive unmatched `grep` probes triggered an escalation from NVIDIA to Google Flash before the agent had written a patch or run a failing test suite.
- **Planned fix:** Distinguish genuine test/build failures (`pytest`, `unittest`, `npm test`, edit/write errors) from benign search exits (`grep`/`rg` exit code `1` with empty stderr) so escalations fire strictly on true debugging struggle.

## 5. Persistent Cross-Trial Daily Quota (`RPD`) Budgeting

- **Observed gap:** `policy/routing-policy.json` tracks per-task reference USD ceilings (`$2.50` soft cap, `$3.50` hard stop) and `state.cooldownUntil` tracks reactive `429` cooldowns after an error occurs, while omitting a proactive cross-trial daily request counter (`RPD`) for Google's `20 RPD` free tier.
- **Planned fix:** Persist a per-model daily request counter across Harbor trials so the router proactively budgets remaining daily Google calls across a multi-task batch before hitting `429`.

## 6. Harbor Setup Variance (`copier-2646` `CancelledError`) and Small Sample Size (`n = 5`)

- **Observed gap:** Hardening `RoutedPi.install()` raised Configuration Best container execution from `1 / 5` (Attempt 1) to `4 / 5` (Attempt 2), while `copier-org__copier-2646` still encountered a Harbor-level `CancelledError` after `211.2 s`. Separately, evaluating a single trial across `n = 5` held-out tasks gives wide binomial confidence intervals (`1 / 5` spans `0.5%–71.6%`) and leaves single-trial network/load variance (e.g., Best median call latency `4,451 ms` vs. B `2,938 ms`) unaveraged.
- **Planned fix:** Mount a host-cached Node `22` + `@earendil-works/pi-coding-agent@1.10.0` artifact directory for offline container setup, and expand evaluation to `>= 20` held-out tasks with repeated trials once paid quota and Gap #1 are in place.

## 7. Empty Lifecycle Envelope Noise in `routing.jsonl`

- **Observed gap:** Real Pi `1.10.0` assistant usage rows are accurately metered (`observed_cache_field: "cacheRead"`, `field_drift: false`), while Pi's empty zero-token lifecycle envelopes still write `usage_field_drift` lines into `routing.jsonl`.
- **Planned fix:** Filter non-assistant and empty lifecycle envelopes prior to calling `normalizeUsage()` so `usage_field_drift` fires strictly on genuine assistant responses missing recognized token fields.
