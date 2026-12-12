# Empirical Benchmark Results

- **Dataset:** `swe-rebench/swe-rebench-leaderboard@sha256:ebe7444e313a0d8db94fa541139826eaebe2b0abcd4900c6f73e750494910dca` (5 held-out tasks in `HELDOUT.md`)
- **Harness:** `@earendil-works/pi-coding-agent` (`1.10.0`) inside Harbor (`0.28.0`) Docker containers
- **Evaluation date:** December 12, 2026
- **Summary command:** `node scripts/summarize-harbor.mjs`
- **Billing basis:** Actual spend is `$0.00` across all runs on free-tier endpoints. Reference spend applies list prices from `policy/routing-policy.json` with reasoning tokens billed at the output rate. Reference savings versus Configuration A prices the recorded token stream of each configuration as `google/gemini-4-hydrogen` and subtracts that configuration's reference spend.

---

## 1. Master 3-Way Scorecard

Pass rate uses all five held-out tasks as the denominator. Any trial that failed to start counts as a non-pass.

| Metric | Config A (`gemini-4-hydrogen` pinned) | Config B (`nemotron-3.5-lightning-30b-a3b` pinned) | Config Best (Routed Plugin) |
| --- | ---: | ---: | ---: |
| **Pass rate (all 5 tasks)** | `0 / 5` (`0.0%`) | **`1 / 5` (`20.0%`)** | `0 / 5` (`0.0%`) |
| **Harbor trials with verifier reward** | `5` (mean `0.000`, `0` exceptions) | `4` (mean `0.250`, `1` exception) | `3` (mean `0.000`, `2` exceptions) |
| **Total wall time** | `52m 51s` | `44m 28s` | `30m 08s` |
| **Input tokens** | `114,338` | `14,927,060` | `176,061` |
| **Cached input tokens (hit rate)** | `4,432` (`3.9%`) | `14,363,712` (`96.2%`) | `134,637` (`76.5%`) |
| **Output tokens** | `1,811` | `94,416` | `4,082` |
| **Reasoning tokens** | `1,113` | `43,863` | `3,468` |
| **Model switches** | `0` | `0` | `0` |
| **Model mix (by metered turns)** | `gemini-4-hydrogen` `100.0%` | `nemotron-3.5-lightning-30b-a3b` `100.0%` | `gemini-3.8-flash` `100.0%` |
| **Actual spend (USD)** | `$0.00` | `$0.00` | `$0.00` |
| **Reference spend (USD)** | `$0.187121` | `$0.199460` | `$0.069478` |
| **Reference savings vs. A (same tokens)** | `$0.000000` (`0.0%`) | **`$2.759933` (`93.3%`)** | **`$0.059381` (`46.1%`)** |

**Note on savings:** Each configuration executed a different number of turns and tokens. The savings row is the counterfactual receipt for each run's recorded token volume priced on `google/gemini-4-hydrogen`.

---

## 2. Job Timestamps and Artifacts

| Configuration | Job Artifact | Start (Local) | End (Local) | Duration |
| --- | --- | --- | --- | ---: |
| **A** | `runs/A/A/result.json` | `2026-12-12 12:57:41` | `2026-12-12 13:50:32` | `52m 51s` |
| **B** | `runs/B/B/result.json` | `2026-12-12 14:00:35` | `2026-12-12 14:45:04` | `44m 28s` |
| **Best** | `runs/Best/Best/result.json` | `2026-12-12 14:52:13` | `2026-12-12 15:22:21` | `30m 08s` |

*(An earlier parallel Configuration A attempt with 4 concurrent builds timed out during Docker image builds and is archived at `runs/A-docker-timeout/A/`; see `FAILURES.md`.)*

---

## 3. Per-Task Breakdown

### 3.1 Configuration A (`google/gemini-4-hydrogen` pinned)

Five trials completed with zero Harbor exceptions and `0.0` reward on every task. Every `agent/pi.txt` log records Google's free-tier daily cap (`generate_content_free_tier_requests`, `limit: 20`, model `gemini-4-hydrogen`, retry delay ~21 hours). Execution order: `copier`, `fusesoc`, `pyinfra`, `ytmusicapi`, `hermes`.

| Task ID | Outcome | Input Tokens | Cached Tokens | Output / Reasoning | Reference Spend | Notes |
| --- | :---: | ---: | ---: | ---: | ---: | --- |
| `nesquena__hermes-webui-330_interface` | Fail (`0.0`) | `0` | `0` | `0 / 0` | `$0.000000` | HTTP `429` daily cap (`limit: 20`) on first call |
| `pyinfra-dev__pyinfra-1679_interface` | Fail (`0.0`) | `0` | `0` | `0 / 0` | `$0.000000` | HTTP `429` daily cap (`limit: 20`) on first call |
| `copier-org__copier-2646` | Fail (`0.0`) | `16,509` | `4,432` | `482 / 218` | `$0.023698` | Ran turns before hitting HTTP `429` daily cap |
| `olofk__fusesoc-776_interface` | Fail (`0.0`) | `95,804` | `0` | `1,230 / 862` | `$0.159396` | Ran turns before hitting HTTP `429` daily cap |
| `sigma67__ytmusicapi-909_interface` | Fail (`0.0`) | `2,025` | `0` | `99 / 33` | `$0.004027` | Completed 1 turn before HTTP `429` daily cap |

### 3.2 Configuration B (`nvidia/nemotron-3.5-lightning-30b-a3b` pinned)

Four trials completed and one passed (`olofk__fusesoc-776_interface`, reward `1.0`). High sustained throughput on NVIDIA NIM enabled deep multi-turn repair loops with a `96.2%` prompt-cache hit rate.

| Task ID | Outcome | Input Tokens | Cached Tokens | Output / Reasoning | Reference Spend | Savings vs. A (Same Tokens) |
| --- | :---: | ---: | ---: | ---: | ---: | ---: |
| `nesquena__hermes-webui-330_interface` | `RuntimeError` | `0` | `0` | `0 / 0` | `$0.000000` | `$0.000000` (`0.0%`) |
| `pyinfra-dev__pyinfra-1679_interface` | Fail (`0.0`) | `808,351` | `741,312` | `12,468 / 3,740` | `$0.014007` | `$0.263710` (`95.0%`) |
| `copier-org__copier-2646` | Fail (`0.0`) | `9,879,592` | `9,607,488` | `42,440 / 20,386` | `$0.122245` | `$1.477667` (`92.4%`) |
| `olofk__fusesoc-776_interface` | **Pass (`1.0`)** | `981,004` | `901,824` | `8,729 / 2,233` | `$0.015170` | `$0.253452` (`94.4%`) |
| `sigma67__ytmusicapi-909_interface` | Fail (`0.0`) | `3,258,113` | `3,113,088` | `30,779 / 17,504` | `$0.048039` | `$0.765103` (`94.1%`) |

- **`nesquena__hermes-webui-330_interface`:** `docker compose build` failed before container creation with `lookup registry-1.docker.io: no such host`.

### 3.3 Configuration Best (`RoutedPi` plugin, starting model `google/gemini-3.8-flash`)

Three trials reached Pi and wrote `agent/routing.jsonl`; two failed during Harbor's container agent setup phase. Execution order: `copier`, `fusesoc`, `pyinfra`, `ytmusicapi`, `hermes`.

| Task ID | Outcome | Input Tokens | Cached Tokens | Output / Reasoning | Reference Spend | Savings vs. A (Same Tokens) |
| --- | :---: | ---: | ---: | ---: | ---: | ---: |
| `nesquena__hermes-webui-330_interface` | Fail (`0.0`) | `0` | `0` | `0 / 0` | `$0.000000` | `$0.000000` (`0.0%`) |
| `pyinfra-dev__pyinfra-1679_interface` | Fail (`0.0`) | `176,061` | `134,637` | `4,082 / 3,468` | `$0.069478` | **`$0.059381` (`46.1%`)** |
| `copier-org__copier-2646` | `NonZeroAgentExitCodeError` | `0` | `0` | `0 / 0` | `$0.000000` | `$0.000000` (`0.0%`) |
| `olofk__fusesoc-776_interface` | `AgentSetupTimeoutError` | `0` | `0` | `0 / 0` | `$0.000000` | `$0.000000` (`0.0%`) |
| `sigma67__ytmusicapi-909_interface` | Fail (`0.0`) | `0` | `0` | `0 / 0` | `$0.000000` | `$0.000000` (`0.0%`) |

- **`copier-org__copier-2646`:** In-container installation of `nvm`, Node `22`, and `@earendil-works/pi-coding-agent@1.10.0` exited with code `1` prior to launching Pi.
- **`olofk__fusesoc-776_interface`:** Exceeded Harbor's `360.0 s` agent setup timeout prior to launching Pi.
- **`pyinfra-dev__pyinfra-1679_interface`:** Loaded `copperline-routed-harness-free-tier@1.0.0`, ran 22 turns on `google/gemini-3.8-flash` (reaching `17,704 / 19,946 = 88.8%` cache reuse on the final usage call), recorded `0` dropped thinking tokens and `$0.05938050` (`46.1%`) counterfactual reference savings, weathered five transient HTTP `503` responses, and terminated at `2026-12-12T12:14:06.932Z` on Google's free-tier daily cap (`generate_content_free_tier_requests`, `limit: 20`, model `gemini-3.8-flash`, retry ~19h 52m).
- **`sigma67__ytmusicapi-909_interface` & `nesquena__hermes-webui-330_interface`:** Loaded the plugin, routed turn 1 to `google/gemini-3.8-flash` (`model_applied: true`), and immediately received HTTP `429` with zero tokens because the 20-request daily Flash budget had already been exhausted during `pyinfra`.
