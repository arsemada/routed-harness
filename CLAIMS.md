# Claims and Evidence Verification

Every quantitative and architectural claim in this repository is mapped to reproducible artifacts and command outputs on disk. Claims below distinguish strictly between verified behaviors, open architectural gaps, and refuted hypotheses.

---

## 1. Verified Claims

| # | Claim | Status | Supporting Artifact / Command |
| :---: | --- | :---: | --- |
| **1** | Actual dollar spend is `$0.00` across Configurations A, B, and Best | **Verified** | `node scripts/summarize-harbor.mjs`; `actualUsd: 0` in all `runs/Best/Best/*/agent/routing.jsonl` receipts; free-tier Google and NVIDIA keys in gitignored `.env` |
| **2** | Fail-closed policy validation enforces `>= 2` providers, `>= 3x` price spread, path floors, kill switch, and warm-cache economics | **Verified** | `npm run validate:policy` (`30.00x` input / `37.5x` output spread across `google` and `nvidia`); `npm test` (**`31 / 31` passing** across `policy/validator.test.mjs`, `plugin/plugin.test.mjs`, and `scripts/summarize-harbor.test.mjs`) |
| **3** | Configuration B is the sole configuration to solve a held-out task (`1 / 5` overall, `1 / 4` executed trials) | **Verified** | `runs/B/B/olofk__fusesoc-776_interface__z7NfgNs/result.json` (`reward: 1.0`); `runs/B/B/result.json` (mean `0.250`); summarizer: `14,927,060` input (`96.2%` cache hit), `$0.199460` reference spend (`$2.759933` / `93.3%` counterfactual savings vs. Config A) |
| **4** | Hardened `RoutedPi.install()` raised Configuration Best container execution from `1 / 5` (Attempt 1) to `4 / 5` (Attempt 2) | **Verified** | `runs/Best-attempt1/Best/` (`1` multi-turn task, `2` Pi install/setup errors) vs. `runs/Best/Best/` (`4` executed multi-turn tasks, `1` Harbor `CancelledError` on `copier-2646`) |
| **5** | Configuration Best (Attempt 2) achieved the lowest reference spend (`$0.029351`, `95.5%` counterfactual savings vs. Config A) and `89.5%` cache reuse across executed trajectories | **Verified** | `node scripts/summarize-harbor.mjs`: `1,478,035` input (`1,322,112` cached), `23,230` output (`18,437` reasoning), `$0.029351` reference spend, `$0.616195` (`95.5%`) savings vs. pricing the same tokens on `google/gemini-4-hydrogen` |
| **6** | Defaulting entry to NVIDIA NIM eliminated Google `20 RPD` quota starvation and produced **4 live cross-provider escalations** inside Harbor containers | **Verified** | `runs/Best/Best/*/agent/routing.jsonl`: `0` HTTP `429` events; `4` live `event: "route"` escalations (`nvidia/nemotron-3.5-lightning-30b-a3b` -> `google/gemini-3.8-flash` on `"consecutive failures"`, `model_applied: true`, `switches: 1` per executed task receipt) |
| **7** | Immediate mid-turn `429`/`503` cooldown, cross-provider failover, and `followUp` continuation pass deterministic unit tests | **Verified** | `npm test` (`plugin/plugin.test.mjs`: `31 / 31` tests passing, including mid-turn `429` daily-cooldown + continuation, mid-turn `503` failover, and default NVIDIA -> Flash -> NVIDIA routing) |

---

## 2. Open Gaps and Refuted Hypotheses

| # | Claim / Hypothesis | Status | Empirical Finding & Evidence |
| :---: | --- | :---: | --- |
| **8** | Mid-session cross-provider transcript replay from NVIDIA (`openai-completions`) to Gemini thinking (`google-generative-ai`) succeeds in-place | **Refuted (Known Gap)** | On all 4 executed Attempt 2 tasks (`runs/Best/Best/*/agent/pi.txt`), Google rejected replayed NVIDIA tool calls with `HTTP 400 INVALID_ARGUMENT: Function call is missing a thought_signature in functionCall parts` (`0` tokens returned), causing `summarize-harbor.mjs` to count `0` completed-response switches. See `KNOWN_GAPS.md` #1. |
| **9** | Configuration Best outperforms Configuration B on held-out `SWE-rebench` pass rate | **Refuted** | Configuration B scored `1 / 5`; Configuration Best scored `0 / 5` in Attempt 1 (Google `20 RPD` cap + setup errors) and `0 / 5` in Attempt 2 (post-escalation `HTTP 400 thought_signature` termination on all 4 executed tasks plus `CancelledError` on `copier-2646`). |
| **10** | Live mid-turn `429`/`503` failover executed inside a Harbor Attempt 2 container | **Untested Live (Unit-Tested Only)** | Defaulting to NVIDIA NIM prevented Google `429`/`503` responses from occurring in Attempt 2 (`0` `429`/`503` events logged); the failover code is verified in `plugin/plugin.test.mjs` and ready for live quota pressure once cross-provider replay is resolved. |
