# Engineering Memo: Recommendation for Copperline Model Routing

- **To:** Copperline Engineering Leadership and Evaluation Review
- **Date:** December 12, 2026
- **Subject:** Deployment Recommendation and Empirical Findings (`copperline-routed-harness-free-tier@1.0.0`)

---

## 1. Recommendation

**Do not enable cross-provider routing into Gemini thinking models in production yet.**

Based on our 3-way held-out evaluation (`RESULTS.md`, `n = 5` `SWE-rebench` tasks, `$0.00` actual spend):

- **Recommended immediate configuration for Copperline (free-tier / high-throughput budget):** Run **Configuration B (`nvidia/nemotron-3.5-lightning-30b-a3b` pinned)** until the cross-provider `thought_signature` handoff boundary is implemented and re-benchmarked. Configuration B was the **only** configuration to solve a held-out task (`1 / 5`, `olofk__fusesoc-776_interface`), achieved the fastest median call latency (`2,938 ms` across `418` calls), sustained `96.2%` prompt-cache hits, and delivered `$0.015170` passed-task / `$0.199460` all-trials reference cost per pass (an estimated `93.3%` reference savings vs. Configuration A).
- **Recommended path for sensitive codebases or paid frontier budgets:** Pin Tier 3 (`google/gemini-4-hydrogen`) on paid quota (by setting `ROUTED_HARNESS_ENABLED=false` or `/route off`) for `payments/**`, `auth/**`, and `security/**` repositories until cross-provider context handoff is verified end-to-end.
- **Gate to enable Configuration Best in production:** Implement real clean-context handoff (via Pi's `context` hook or child-session isolation) plus `HTTP 400` signature-mismatch fallback (`KNOWN_GAPS.md` #1 and #2), refine non-zero bash exit filtering (`KNOWN_GAPS.md` #4), and demonstrate `>= 1` completed post-switch pass on an expanded held-out set (`n >= 20`).

---

## 2. When Routing Should NOT Be Enabled

Copperline should explicitly **disable routing (`ROUTED_HARNESS_ENABLED=false` or `/route off`)** in the following situations:

1. **Cross-provider switching into thinking models without a sanitized handoff boundary:** As proven across all 4 executed Best Attempt 2 tasks, replaying OpenAI-compatible `toolCall` history (`nvidia`) directly into `google/gemini-3.8-flash` triggers `HTTP 400 INVALID_ARGUMENT` (`missing thought_signature`), terminating the agent loop with `0` post-switch tokens and `1,234` dropped thinking tokens.
2. **Tasks exclusively inside sensitive-path floors (`payments/**`, `auth/**`, `security/**`):** Policy clamps every turn to Tier 3 (`google/gemini-4-hydrogen`, `high` effort); routing adds decision overhead with zero tier-down savings opportunity.
3. **Strict single-provider quota caps without paid headroom:** Under Google AI Studio's `20 RPD` free-tier limit, pinning or escalating heavily into Google exhausts daily requests within 1–2 multi-turn tasks (Configuration A scored `0 / 5` with `3.9%` cache hits).
4. **Long warm-cache frontier sessions where switch penalties cannot pay back:** For `gemini-4-hydrogen` -> `gemini-3.8-flash`, both models share the `$0.075/Mtok` cached read rate; above `29,630` prefix tokens, switching immediately exceeds the `$0.02` penalty cap and takes `7+` calls (or `∞` on pure prefix) to break even, making staying on the warm cache strictly cheaper.
5. **Latency-sensitive interactive sessions when pool providers have uneven tail latency:** Configuration Best recorded slower median call latency (`4,451 ms`) than pinned NVIDIA (`2,938 ms`) and lost 1 trial (`copier-2646`) to setup cancellation (`4 / 5` completed vs. Configuration A's `5 / 5`).

---

## 3. Empirical Scorecard Summary (`node scripts/summarize-harbor.mjs`)

| Configuration | Pass Rate (`n = 5`) | Executed Trials | Median Call Latency | Cache Hit % | Reference Spend (Uncached / Cached / Output) | Cost / Passed Task | Est. Savings vs. A |
| --- | :---: | :---: | ---: | ---: | ---: | ---: | ---: |
| **A** (`gemini-4-hydrogen` pinned) | `0 / 5` | `5 / 5` | `7,643 ms` | `3.9%` | `$0.187121` (`$0.165` / `$0.0003` / `$0.022`) | `N/A (0 passes)` | `$0.000000` (`0.0%`) |
| **B** (`nemotron-3.5-lightning` pinned) | **`1 / 5`** | `4 / 5` | **`2,938 ms`** | **`96.2%`** | `$0.199460` (`$0.028` / `$0.144` / `$0.028`) | **`$0.199460`** (`$0.015170` passed-only) | `$2.759933` (`93.3%`) |
| **Best** (Routed Plugin — Attempt 2) | `0 / 5` | `4 / 5` | `4,451 ms` | `89.5%` | **`$0.029351`** (`$0.008` / `$0.013` / `$0.008`) | `N/A (0 passes)` | **`$0.616195` (`95.5%`)** |

*Actual spend is `$0.00` across all three configurations on free-tier keys. Results are strictly bounded to `n = 5` held-out tasks (see `CLAIMS.md` §1).*

---

## 4. What Worked Well and What Remains to Fix

1. **Policy, Engine Separation, and Fail-Closed Safety Are Production-Ready:** Untrusted decision engines (`heuristic`, `llm-judge`) stay strictly separate from `plugin/policy-enforcer.mjs`, fail-closed JSON Schema validation blocks config drift (`floor-field-rename`), and the live kill switch works via both env vars and `/route off` (`31 / 31` tests passing).
2. **Quota-Preserving Entry and Setup Hardening Worked as Designed:** Shifting default entry to NVIDIA NIM eliminated Google `429` errors across all 5 Attempt 2 tasks (`0` events) while executing `4` live struggle escalations; replacing Harbor's `nvm` git-clone setup with direct HTTP/1.1 Node `22` tarball downloads raised Best execution from `1 / 5` (Attempt 1) to `4 / 5` (Attempt 2).
3. **Calibrated Forecasting:** Scoring frozen `PREDICTIONS.md` (`c6ae7c4`) against observed outcomes in `FAILURES.md` achieved a primary Brier score of **`0.1540`** across the five admitted scenarios (`0.1988` including the 6th saved scenario).
4. **Top Engineering Priorities Before Rollout:** Fix cross-provider `thought_signature` handoff (`KNOWN_GAPS.md` #1), upgrade `plugin/subtask.mjs` from an in-memory spec object to true session/context isolation (`KNOWN_GAPS.md` #2), filter benign `grep` exit-1 codes (`KNOWN_GAPS.md` #4), and re-benchmark on `n >= 20` tasks.

---

## 5. Reproducibility

```powershell
npm run validate:policy
npm test
node scripts/summarize-harbor.mjs
```
