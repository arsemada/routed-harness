# Engineering Memo: Free-Tier Model Routing on Held-Out `SWE-rebench`

- **To:** Engineering and Evaluation Review
- **Date:** December 12, 2026
- **Subject:** Empirical Findings from Configurations A, B, and Best (`copperline-routed-harness-free-tier@1.0.0`)

---

## 1. Executive Summary

Evaluating `@earendil-works/pi-coding-agent` (`1.10.0`) across five locked, held-out `SWE-rebench` leaderboard tasks at `$0.00` actual spend established a clear operational finding: **under strict free-tier daily quotas, sustained request throughput and prompt-cache reuse dominate single-turn model capability for multi-turn software repair.**

- **Configuration B (`nvidia/nemotron-3.5-lightning-30b-a3b` pinned):** Achieved **`1 / 5`** overall pass rate (`1 / 4` non-infra trials, solving `olofk__fusesoc-776_interface` with reward `1.0`). Sustained multi-turn loops processed `14,927,060` input tokens with a `96.2%` cache hit rate at `$0.199460` reference spend — `$2.759933` (`93.3%`) below pricing the identical token stream on `google/gemini-4-hydrogen`.
- **Configuration A (`google/gemini-4-hydrogen` pinned):** Scored **`0 / 5`** in `52m 51s` (`$0.187121` reference spend across `114,338` input tokens). Every trial's `pi.txt` recorded Google's `20` requests-per-day free-tier cap (`generate_content_free_tier_requests`, retry ~21 hours), starving multi-turn verification.
- **Configuration Best (`RoutedPi` plugin, default `google/gemini-3.8-flash`):** Scored **`0 / 5`** in `30m 08s`. Two tasks failed during Harbor's in-container Pi installation (`copier` exited `1`; `fusesoc` timed out at `360 s`). On `pyinfra-1679`, the plugin loaded cleanly, ran 22 turns on Flash (`88.8%` cache hit on the final call, `0` dropped thinking tokens), and recorded `$0.069478` reference spend — `$0.059381` (`46.1%`) below pricing those tokens on Hydrogen — before exhausting Flash's `20` requests-per-day cap at `12:14:06Z`. Subsequent tasks (`ytmusicapi`, `hermes`) hit HTTP `429` on turn 1.

---

## 2. Key Architectural Lessons

1. **Request Throughput Outweighs Peak Tier Under Free-Tier Quotas:** A Tier 1 `30B` MoE model (`nemotron-3.5-lightning-30b-a3b`) solved a real multi-file repository task (`fusesoc-776`) by sustaining dozens of tool iterations with `96.2%` cached prefix reuse, while Tier 2 and Tier 3 Google endpoints hit `20 RPD` daily limits before completing patch verification.
2. **Cache-Aware Metering Works Inside Containers; Failover Must Fire Mid-Loop:** On `pyinfra-1679`, `routing.jsonl` confirmed accurate Pi `1.10.0` `cacheRead` metering, zero dropped thinking tokens, and live end-of-task receipts. However, `plugin/resilience.mjs` plans `429`/`503` failover for the next `before_agent_start`, and Pi terminated the process on `stopReason: "error"` before that hook ran. Mid-loop error failover is required to shift live sessions onto NVIDIA NIM.
3. **Free-Tier Routing Must Budget Daily Requests (`RPD`) as a First-Class Constraint:** Tracking only the `$2.50` per-task reference USD ceiling overlooks the `20 RPD` hard ceiling on Google AI Studio. Production free-tier routing should default high-turn exploration to high-throughput NVIDIA NIM and spend scarce daily Google calls selectively.
4. **Calibrated Failure Predictions Held Up:** Scoring the five admitted scenarios in frozen `PREDICTIONS.md` against `FAILURES.md` yields a primary Brier score of **`0.1540`** (correctly anticipating both `usage-field-drift` and `capacity_shortage`).

---

## 3. Reproducibility and Artifacts

```powershell
npm run validate:policy
npm test
node scripts/summarize-harbor.mjs
```

- **Locked inputs:** `HELDOUT.md`, `PREDICTIONS.md`, `policy/routing-policy.json`
- **Implementation:** `plugin/index.mjs`, `plugin/pricing.mjs`, `plugin/policy-enforcer.mjs`, `plugin/resilience.mjs`, `scripts/harbor_routed_pi_agent.py`
- **Evaluation artifacts:** `RESULTS.md`, `FAILURES.md`, `CLAIMS.md`, `KNOWN_GAPS.md`, `runs/A/A/result.json`, `runs/B/B/result.json`, `runs/Best/Best/result.json`, and `runs/Best/Best/pyinfra-dev__pyinfra-1679_interf__SMResGD/agent/routing.jsonl`
