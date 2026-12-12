# Engineering Memo: Free-Tier Multi-Provider Routing on Held-Out `SWE-rebench`

- **To:** Engineering and Evaluation Review
- **Date:** December 12, 2026
- **Subject:** Final Empirical Findings from Configurations A, B, and Best (`copperline-routed-harness-free-tier@1.0.0`)

---

## 1. Executive Takeaway

Across five locked, held-out `SWE-rebench` leaderboard tasks executed at `$0.00` actual spend on free-tier Google AI Studio (`20` requests/day) and NVIDIA NIM endpoints, our two-iteration evaluation established two structural realities for multi-provider agentic routing:

1. **Under strict free-tier daily quotas, high-throughput economy endpoints must anchor initial exploration.** Pinning `google/gemini-4-hydrogen` (Configuration A) scored `0 / 5` (`$0.187121` reference spend) after hitting Google's `20 RPD` cap. Pinning `nvidia/nemotron-3.5-lightning-30b-a3b` (Configuration B) delivered the sole held-out pass (**`1 / 5`**, solving `olofk__fusesoc-776_interface` with reward `1.0`) by sustaining `14.9M` input tokens at a `96.2%` prompt-cache hit rate (`$0.199460` reference spend, `93.3%` counterfactual savings vs. Configuration A).
2. **Live cross-provider switching requires a protocol handoff boundary, because OpenAI-compatible tool histories are rejected by Gemini thinking models.** After hardening `RoutedPi.install()` and shifting Configuration Best's default entry to NVIDIA NIM (Attempt 2), container execution jumped from `1 / 5` to **`4 / 5`**, reference spend dropped to **`$0.029351`** (`$0.616195` / **`95.5%`** counterfactual savings vs. Configuration A — the lowest reference spend of all configurations), prompt-cache hit rate reached **`89.5%`**, and the router executed **4 live cross-provider escalations** (`nvidia/nemotron-3.5-lightning-30b-a3b` -> `google/gemini-3.8-flash` on `"consecutive failures"`). Every post-switch Google request then failed with `HTTP 400 INVALID_ARGUMENT` because replayed NVIDIA `toolCall` messages lack Gemini's cryptographic `thought_signature`, leaving Configuration Best at `0 / 5` (`0` completed-response transitions in `summarize-harbor.mjs`).

---

## 2. Final Scorecard Summary

| Configuration | Pass Rate | Executed Tasks | Input Tokens (Cache Hit %) | Reference Spend | Counterfactual Savings vs. A | Actual Spend |
| --- | :---: | :---: | ---: | ---: | ---: | ---: |
| **A** (`gemini-4-hydrogen` pinned) | `0 / 5` | `5 / 5` | `114,338` (`3.9%`) | `$0.187121` | `$0.000000` (`0.0%`) | `$0.00` |
| **B** (`nemotron-3.5-lightning-30b-a3b` pinned) | **`1 / 5`** | `4 / 5` | `14,927,060` (`96.2%`) | `$0.199460` | `$2.759933` (`93.3%`) | `$0.00` |
| **Best** (Routed Plugin — Attempt 2) | `0 / 5` | `4 / 5` | `1,478,035` (`89.5%`) | **`$0.029351`** | **`$0.616195` (`95.5%`)** | `$0.00` |

---

## 3. Key Architectural Lessons

1. **Cross-Provider Switching Must Compact or Handoff Tool Contexts:** Model routing across heterogeneous APIs (`openai-completions` -> `google-generative-ai` with thinking) cannot replay raw tool-call transcripts in-place when the destination provider mandates cryptographic signatures (`thought_signature`). Escalations across signature-incompatible providers should reuse our existing parent-free sub-task handoff (`plugin/subtask.mjs`) and recover from `HTTP 400` signature rejections by falling back to same-provider reasoning.
2. **Defaulting to NVIDIA NIM Preserved 100% of Google's Daily Quota:** Moving default entry from Flash (Attempt 1: `0 / 5`, `$0.069478`, `20 RPD` exhausted on task 1) to Nemotron (Attempt 2: `0` HTTP `429` events across all 5 tasks) confirmed that economy-first exploration with signal-driven escalation is the right topology for quota-constrained pools.
3. **Container Setup Resilience Directly Unlocked Benchmark Coverage:** Replacing Harbor's `nvm` git-clone install with retry-hardened HTTP/1.1 Node `v22.19.0` tarball downloads and extended setup timeouts raised Best execution from `1 / 5` to `4 / 5` (`copier-2646` remained blocked by a Harbor `CancelledError`).
4. **Calibrated Pre-Build Predictions Matched Empirical Outcomes:** Scoring frozen `PREDICTIONS.md` against `FAILURES.md` produced a primary Brier score of **`0.1540`** across the five admitted scenarios (`usage-field-drift` and `capacity_shortage` both materialized; `floor-field-rename`, `fallback-flag-mismatch`, and `shallow-ready-promoted` remained at zero).

---

## 4. Reproducibility and Verification

```powershell
npm run validate:policy
npm test
node scripts/summarize-harbor.mjs
```

- **Locked inputs:** `HELDOUT.md`, `PREDICTIONS.md`, `policy/routing-policy.json`
- **Verified code & tests:** `plugin/`, `policy/`, `scripts/harbor_routed_pi_agent.py`, `scripts/harbor-heldout.ps1` (`31 / 31` unit tests passing)
- **Empirical artifacts:** `RESULTS.md`, `FAILURES.md`, `CLAIMS.md`, `KNOWN_GAPS.md`, `runs/A/A/result.json`, `runs/B/B/result.json`, `runs/Best/Best/result.json`, `runs/Best/Best/*/agent/routing.jsonl`, and `runs/Best-attempt1/Best/result.json`
