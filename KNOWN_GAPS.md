# Known Gaps and Next Engineering Iterations

Every gap below is traced directly to observed artifacts from Configurations A, B, Best Attempt 1 (`runs/Best-attempt1`), and Best Attempt 2 (`runs/Best/Best`).

---

## 1. Cross-Provider Tool History Incompatibility (`HTTP 400 thought_signature`)

- **Observed gap:** In Configuration Best Attempt 2, all 4 executed tasks (`hermes-webui-330`, `pyinfra-1679`, `fusesoc-776`, `ytmusicapi-909`) escalated cleanly from `nvidia/nemotron-3.5-lightning-30b-a3b` to `google/gemini-3.8-flash` (`medium` thinking) on `"consecutive failures"`. On the immediate post-switch request, Google's `google-generative-ai` API returned `HTTP 400 INVALID_ARGUMENT: Function call is missing a thought_signature in functionCall parts` because prior assistant `toolCall` turns produced by NVIDIA's `openai-completions` API carry `thinkingSignature: "reasoning_content"` and omit Gemini's cryptographic `thought_signature`. Because `handleMidTurnFailover()` handles `429` and `503` only, the `400` error terminated all 4 tasks with `0` post-switch tokens.
- **Concrete architectural fixes:**
  1. **Fresh sub-task handoff across incompatible tool-signature families:** Detect cross-provider transitions from OpenAI-compatible endpoints into Gemini thinking models inside `routeTurn()` and route them through the existing parent-free sub-task handoff (`plugin/subtask.mjs`, currently used for HTTP `413`), summarizing file state and failing test output into a clean user prompt containing zero unsigned `functionCall` turns.
  2. **HTTP `400` signature-mismatch recovery in `handleMidTurnFailover()`:** Extend `extractErrorStatus()` and `handleMidTurnFailover()` in `plugin/resilience.mjs` and `plugin/index.mjs` to catch `HTTP 400` `thought_signature` rejections, mark cross-provider transcript replay incompatible for the active session, and automatically fall back to same-provider high-effort reasoning via `followUp` continuation so the task never aborts mid-run.

## 2. Escalation Sensitivity to Benign Non-Zero Tool Exit Codes

- **Observed gap:** `noteTool()` counts any non-zero bash `exitCode` (such as `grep` returning exit code `1` when a pattern has no match) as a consecutive failure. Two consecutive unmatched `grep` probes triggered an escalation from NVIDIA to Google Flash before the agent had actually written a patch or hit a failing test suite.
- **Planned fix:** Distinguish genuine test/build failures (`pytest`, `unittest`, `npm test`, edit/write errors) from benign search exits (`grep`/`rg` exit code `1` with empty stderr) so escalations fire strictly on true debugging struggle.

## 3. Persistent Cross-Trial Daily Quota (`RPD`) Budgeting

- **Observed gap:** `policy/routing-policy.json` tracks per-task reference USD ceilings (`$2.50` soft cap, `$3.50` hard stop) and `state.cooldownUntil` tracks reactive `429` cooldowns after an error occurs, while omitting a proactive cross-trial daily request counter (`RPD`) for Google's `20 RPD` free tier.
- **Planned fix:** Persist a per-model daily request counter across Harbor trials so the router proactively budgets remaining daily Google calls across a multi-task batch before hitting `429`.

## 4. Harbor Setup Cancellation Variance (`copier-2646` `CancelledError`)

- **Observed gap:** Hardening `RoutedPi.install()` with direct HTTP/1.1 Node `v22.19.0` tarball downloads and `--agent-setup-timeout-multiplier 2` raised Configuration Best container execution from `1 / 5` (Attempt 1) to `4 / 5` (Attempt 2), while `copier-org__copier-2646` still encountered a Harbor-level `CancelledError` after `3m 31s`.
- **Planned fix:** Mount a host-cached Node `22` + `@earendil-works/pi-coding-agent@1.10.0` artifact directory into Harbor containers so setup runs offline in seconds with zero external network variability.

## 5. Empty Lifecycle Envelope Noise in `routing.jsonl`

- **Observed gap:** Real Pi `1.10.0` assistant usage rows are accurately metered (`observed_cache_field: "cacheRead"`, `field_drift: false`), while Pi's empty zero-token lifecycle envelopes still write `usage_field_drift` lines into `routing.jsonl`.
- **Planned fix:** Filter non-assistant and empty lifecycle envelopes prior to calling `normalizeUsage()` so `usage_field_drift` fires strictly on genuine assistant responses missing recognized token fields.
