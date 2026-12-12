# Claims and Evidence Verification

Every quantitative and architectural claim in this repository is paired with a **numeric confidence (`0.00`–`1.00`)**, a verification status, and reproducible artifacts on disk.

---

## 1. Sample-Size and Generalization Limits (`n = 5`)

All empirical benchmark claims below are strictly bounded to **five locked held-out tasks** (`HELDOUT.md`, `swe-rebench/swe-rebench-leaderboard`, single trial per configuration, free-tier API quotas):

- **Statistical uncertainty at `n = 5`:** Under an exact Clopper-Pearson 95% binomial interval, a `1 / 5` (`20.0%`) pass rate spans **`0.5%` to `71.6%`**, and a `0 / 5` (`0.0%`) pass rate spans **`0.0%` to `52.2%`**. A 1-task difference on `n = 5` cannot establish general pass-rate superiority across larger benchmark suites, unseen repositories, or paid-tier rate limits.
- **Scope boundary:** Observed reference-cost savings (`95.5%` on Best Attempt 2, `93.3%` on B), cache hit rates (`89.5%`–`96.2%`), and median call latencies (`2,938 ms`–`7,643 ms`) reflect these five single-run Harbor trials under December 12, 2026 free-tier conditions and do not generalize automatically to paid tiers, other model families, or different task distributions.
- **Counterfactual spend is an estimate:** All Configuration A savings figures are list-price counterfactual estimates calculated by re-pricing recorded tokens on `google/gemini-4-hydrogen`, while actual billed spend is `$0.00`.

---

## 2. Verified Claims (Bounded to Artifacts and `n = 5` Runs)

| # | Claim | Status | Confidence | Scope / Limit | Supporting Artifact / Command |
| :---: | --- | :---: | :---: | --- | --- |
| **1** | Actual dollar spend is `$0.00` across all Configuration A, B, and Best trials | **Verified** | `0.98` | Free-tier keys used on Dec 12, 2026 | `node scripts/summarize-harbor.mjs`; `actualUsd: 0` in all `traces/best/*.jsonl` receipts; free-tier Google/NVIDIA keys in gitignored `.env` |
| **2** | Fail-closed policy validation enforces `>= 2` providers, `>= 3×` price spread, path floors, live kill switch, and warm-cache economics | **Verified** | `0.95` | Deterministic code & schema checks | `npm run validate:policy` (`30.00×` input / `37.5×` output spread); `npm test` (`31 / 31` passing) |
| **3** | On the 5 held-out tasks, Configuration B achieved the sole pass (`1 / 5` overall; `1 / 4` executed) at `$0.015170` passed-task / `$0.199460` all-trials reference cost per pass | **Verified** | `0.95` | Strict to `n = 5` single run (95% CI `0.5%–71.6%`) | `runs/B/B/olofk__fusesoc-776_interface__z7NfgNs/result.json` (`reward: 1.0`); `node scripts/summarize-harbor.mjs` (`96.2%` cache hit, `2,938 ms` median call latency) |
| **4** | Hardening `RoutedPi.install()` raised Best container execution from `1 / 5` (Attempt 1) to `4 / 5` (Attempt 2) on this 5-task batch | **Verified** | `0.85` | `n = 5`; `copier-2646` still hit `CancelledError` | `runs/Best-attempt1/Best/` (`1` executed, `2` setup errors) vs. `runs/Best/Best/` (`4` executed, `1` `CancelledError`) |
| **5** | On the 4 executed Attempt 2 tasks, Configuration Best recorded the lowest total reference spend (`$0.029351`, estimated `95.5%` savings vs. Config A) and `89.5%` cache hit rate | **Verified** | `0.90` | Strict to `n = 5` (`0 / 5` passes; truncated by `HTTP 400`) | `node scripts/summarize-harbor.mjs` (`$0.007796` uncached + `$0.013221` cached + `$0.008333` output; `4,451 ms` median call latency) |
| **6** | Defaulting entry to NVIDIA NIM eliminated Google `20 RPD` quota errors in Attempt 2 and executed `4` live cross-provider escalations (`nemotron` -> `flash`) | **Verified** | `0.95` | Strict to `n = 5` Attempt 2 traces | `traces/best/*.jsonl`: `0` HTTP `429` events; `4` `event: "route"` escalations with `model_applied: true` and logged `stay_cost_usd` / `switch_cost_usd` / `penalty_usd` |
| **7** | Immediate mid-turn `429`/`503` cooldown, failover, `followUp` continuation, and voluntary `no_switch` cache veto work under deterministic unit tests | **Verified (Unit Only)** | `0.90` | Mocked Pi runtime; unexercised live in Attempt 2 | `npm test` (`plugin/plugin.test.mjs`, `31 / 31` passing) |

---

## 3. Partial Implementations, Open Gaps, and Refuted Hypotheses

| # | Claim / Hypothesis | Status | Confidence | Empirical Finding & Evidence |
| :---: | --- | :---: | :---: | --- |
| **8** | `plugin/subtask.mjs` launches an isolated child Pi session on HTTP `413` or compaction | **Refuted (Partial Implementation)** | `0.05` | `spawnFreshSubtask()` builds an in-memory parent-free task object (`messages: []`), appends a `"routed-harness-subtask"` session entry, and emits a trace event without spawning a separate child Pi process; `session_compact` resets cache counters without triggering `spawnFreshSubtask()`. See `DESIGN.md` §3.5 and `KNOWN_GAPS.md` #2. |
| **9** | In-session cross-provider transcript replay from NVIDIA (`openai-completions`) to Gemini thinking (`google-generative-ai`) succeeds without a handoff boundary | **Refuted (Known Gap)** | `0.05` | All 4 executed Attempt 2 tasks (`runs/Best/Best/*/agent/pi.txt`) terminated immediately after escalation with `HTTP 400 INVALID_ARGUMENT: Function call is missing a thought_signature in functionCall parts` (`0` tokens returned, `0` completed-response switches in `summarize-harbor.mjs`). See `KNOWN_GAPS.md` #1. |
| **10** | Configuration Best outperforms Configuration A or Configuration B on held-out `SWE-rebench` pass rate | **Refuted** | `0.05` | Configuration B scored `1 / 5`; both Configuration A and Configuration Best scored `0 / 5` (`N/A` cost per passed task). Best was also worse than A on trial completion (`4 / 5` vs. `5 / 5`), protocol errors (`4` `HTTP 400` vs. `0`), and dropped thinking tokens (`1,234` vs. `0`). |
| **11** | Configuration B (`nemotron-3.5-lightning-30b-a3b`) will outperform Configuration A or Best on unseen repositories beyond this 5-task set | **Unproven (`n = 5` Limit)** | `0.30` | `1 / 5` vs. `0 / 5` has overlapping 95% confidence intervals (`0.5%–71.6%` vs. `0.0%–52.2%`) and was heavily shaped by Google's free-tier `20 RPD` cap and the unpatched `HTTP 400` handoff bug. |
| **12** | Live mid-turn `429`/`503` failover or `llm-judge` routing has been proven inside Harbor containers | **Untested Live (Unit-Tested Only)** | `0.35` | Attempt 2 used `ROUTED_HARNESS_ENGINE=heuristic` and incurred `0` Google `429`/`503` errors; both `llm-judge-engine.mjs` and mid-turn failover are unit-tested only (`plugin/plugin.test.mjs`). See `KNOWN_GAPS.md` #3. |
