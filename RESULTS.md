# Empirical Benchmark Results

- **Dataset:** `swe-rebench/swe-rebench-leaderboard@sha256:ebe7444e313a0d8db94fa541139826eaebe2b0abcd4900c6f73e750494910dca` (5 locked held-out tasks in `HELDOUT.md`)
- **Harness:** `@earendil-works/pi-coding-agent` (`1.10.0`) inside Harbor (`0.28.0`) Docker containers
- **Evaluation date:** December 12, 2026
- **Summary command:** `node scripts/summarize-harbor.mjs`
- **Billing basis:** Actual spend is `$0.00` across all configurations on free-tier endpoints. Reference spend applies list prices from `policy/routing-policy.json` with reasoning tokens billed at the output rate. Reference savings versus Configuration A prices each configuration's recorded token stream on `google/gemini-4-hydrogen` and subtracts that configuration's reference spend.

---

## 1. Master 3-Way Scorecard (Final Runs: `runs/A/A`, `runs/B/B`, `runs/Best/Best`)

Pass rate uses all five held-out tasks as the denominator. Any trial that did not complete counts as a non-pass.

| Metric | Config A (`gemini-4-hydrogen` pinned) | Config B (`nemotron-3.5-lightning-30b-a3b` pinned) | Config Best (Routed Plugin — Attempt 2) |
| --- | ---: | ---: | ---: |
| **Pass rate (all 5 tasks)** | `0 / 5` (`0.0%`) | **`1 / 5` (`20.0%`)** | `0 / 5` (`0.0%`) |
| **Executed trials with verifier reward** | `5 / 5` (mean `0.000`, `0` exceptions) | `4 / 5` (mean `0.250`, `1` exception) | `4 / 5` (mean `0.000`, `1` exception) |
| **Total wall time** | `52m 51s` | `44m 28s` | `40m 24s` |
| **Input tokens** | `114,338` | `14,927,060` | `1,478,035` |
| **Cached input tokens (hit rate)** | `4,432` (`3.9%`) | `14,363,712` (`96.2%`) | `1,322,112` (`89.5%`) |
| **Output tokens** | `1,811` | `94,416` | `23,230` |
| **Reasoning tokens** | `1,113` | `43,863` | `18,437` |
| **Completed-response switches (`summarize-harbor.mjs`)** | `0` | `0` | `0` |
| **Live router escalations (`routing.jsonl`)** | N/A | N/A | **`4`** (`1` per executed task) |
| **Metered model mix** | `gemini-4-hydrogen` `100.0%` | `nemotron-3.5-lightning-30b-a3b` `100.0%` | `nemotron-3.5-lightning-30b-a3b` `100.0%` |
| **Actual spend (USD)** | `$0.00` | `$0.00` | `$0.00` |
| **Reference spend (USD)** | `$0.187121` | `$0.199460` | **`$0.029351`** |
| **Reference savings vs. A (same tokens)** | `$0.000000` (`0.0%`) | `$2.759933` (`93.3%`) | **`$0.616195` (`95.5%`)** |

**Note on switch counts:** In Configuration Best (Attempt 2), `routing.jsonl` logged **4 live cross-provider escalations** (`nvidia/nemotron-3.5-lightning-30b-a3b` -> `google/gemini-3.8-flash` on `"consecutive failures"`, each with `model_applied: true` and `switches: 1` in the task receipt). `summarize-harbor.mjs` reports `0` completed-response switches because Google's `google-generative-ai` API returned `HTTP 400 INVALID_ARGUMENT` (`0` tokens) on the first post-switch request due to missing Gemini `thought_signature` metadata on prior NVIDIA tool calls.

---

## 2. Job Timestamps and Artifacts

| Configuration | Job Artifact | Start (Local) | End (Local) | Duration |
| --- | --- | --- | --- | ---: |
| **A** | `runs/A/A/result.json` | `2026-12-12 12:57:41` | `2026-12-12 13:50:32` | `52m 51s` |
| **B** | `runs/B/B/result.json` | `2026-12-12 14:00:35` | `2026-12-12 14:45:04` | `44m 28s` |
| **Best (Attempt 2)** | `runs/Best/Best/result.json` | `2026-12-12 20:42:03` | `2026-12-12 21:22:27` | `40m 24s` |
| **Best (Attempt 1, archived)** | `runs/Best-attempt1/Best/result.json` | `2026-12-12 14:52:13` | `2026-12-12 15:22:21` | `30m 08s` |

*(An initial parallel Configuration A attempt with 4 concurrent builds timed out during Docker image builds and is archived at `runs/A-docker-timeout/A/`; see `FAILURES.md`.)*

---

## 3. Per-Task Breakdown

### 3.1 Configuration A (`google/gemini-4-hydrogen` pinned)

Five trials completed with zero Harbor exceptions and `0.0` reward on every task. Every `agent/pi.txt` log records Google's free-tier daily quota (`generate_content_free_tier_requests`, `limit: 20`, model `gemini-4-hydrogen`, retry ~21 hours). Execution order: `copier`, `fusesoc`, `pyinfra`, `ytmusicapi`, `hermes`.

| Task ID | Outcome | Input Tokens | Cached Tokens | Output / Reasoning | Reference Spend | Notes |
| --- | :---: | ---: | ---: | ---: | ---: | --- |
| `nesquena__hermes-webui-330_interface` | Fail (`0.0`) | `0` | `0` | `0 / 0` | `$0.000000` | HTTP `429` daily cap (`limit: 20`) on turn 1 |
| `pyinfra-dev__pyinfra-1679_interface` | Fail (`0.0`) | `0` | `0` | `0 / 0` | `$0.000000` | HTTP `429` daily cap (`limit: 20`) on turn 1 |
| `copier-org__copier-2646` | Fail (`0.0`) | `16,509` | `4,432` | `482 / 218` | `$0.023698` | Ran turns before hitting HTTP `429` daily cap |
| `olofk__fusesoc-776_interface` | Fail (`0.0`) | `95,804` | `0` | `1,230 / 862` | `$0.159396` | Ran turns before hitting HTTP `429` daily cap |
| `sigma67__ytmusicapi-909_interface` | Fail (`0.0`) | `2,025` | `0` | `99 / 33` | `$0.004027` | Completed 1 turn before HTTP `429` daily cap |

### 3.2 Configuration B (`nvidia/nemotron-3.5-lightning-30b-a3b` pinned)

Four trials completed and one passed (`olofk__fusesoc-776_interface`, reward `1.0`). Sustained high-throughput NVIDIA NIM execution achieved a `96.2%` prompt-cache hit rate across `14.9M` input tokens.

| Task ID | Outcome | Input Tokens | Cached Tokens | Output / Reasoning | Reference Spend | Savings vs. A (Same Tokens) |
| --- | :---: | ---: | ---: | ---: | ---: | ---: |
| `nesquena__hermes-webui-330_interface` | `RuntimeError` | `0` | `0` | `0 / 0` | `$0.000000` | `$0.000000` (`0.0%`) |
| `pyinfra-dev__pyinfra-1679_interface` | Fail (`0.0`) | `808,351` | `741,312` | `12,468 / 3,740` | `$0.014007` | `$0.263710` (`95.0%`) |
| `copier-org__copier-2646` | Fail (`0.0`) | `9,879,592` | `9,607,488` | `42,440 / 20,386` | `$0.122245` | `$1.477667` (`92.4%`) |
| `olofk__fusesoc-776_interface` | **Pass (`1.0`)** | `981,004` | `901,824` | `8,729 / 2,233` | `$0.015170` | `$0.253452` (`94.4%`) |
| `sigma67__ytmusicapi-909_interface` | Fail (`0.0`) | `3,258,113` | `3,113,088` | `30,779 / 17,504` | `$0.048039` | `$0.765103` (`94.1%`) |

- **`nesquena__hermes-webui-330_interface`:** `docker compose build` failed before container creation with `lookup registry-1.docker.io: no such host`.

### 3.3 Configuration Best — Attempt 2 (`RoutedPi` plugin, NVIDIA default entry, `runs/Best/Best`)

Hardening `RoutedPi.install()` raised successful container execution from `1 / 5` (Attempt 1) to `4 / 5` (`copier-2646` hit Harbor `CancelledError`). All four executed tasks started on `nvidia/nemotron-3.5-lightning-30b-a3b`, built an `89.5%` prompt-cache hit rate, triggered a live escalation to `google/gemini-3.8-flash` (`medium` effort) on `"consecutive failures"`, and terminated on Google's `HTTP 400 thought_signature` validation error when replaying prior NVIDIA tool calls.

| Task ID | Outcome | Turns | Live Escalations | Input / Cached | Output / Reasoning | Reference Spend | Savings vs. A (Same Tokens) |
| --- | :---: | ---: | :---: | ---: | ---: | ---: | ---: |
| `nesquena__hermes-webui-330_interface` | Fail (`0.0`) | `24` | `1` (`nemotron` -> `flash`) | `889,518` / `819,456` | `14,286` / `12,265` | `$0.017008` | `$0.348677` (`95.3%`) |
| `pyinfra-dev__pyinfra-1679_interface` | Fail (`0.0`) | `12` | `1` (`nemotron` -> `flash`) | `67,579` / `46,464` | `1,694` / `1,110` | `$0.002081` | `$0.054106` (`96.3%`) |
| `copier-org__copier-2646` | `CancelledError` | `0` | `0` | `0` / `0` | `0` / `0` | `$0.000000` | `$0.000000` (`0.0%`) |
| `olofk__fusesoc-776_interface` | Fail (`0.0`) | `11` | `1` (`nemotron` -> `flash`) | `61,547` / `42,240` | `1,149` / `704` | `$0.001758` | `$0.044268` (`96.2%`) |
| `sigma67__ytmusicapi-909_interface` | Fail (`0.0`) | `27` | `1` (`nemotron` -> `flash`) | `459,391` / `413,952` | `6,101` / `4,358` | `$0.008503` | `$0.169144` (`95.2%`) |

- **Dropped thinking tokens logged on cross-provider switch (`routing.jsonl` receipts):** `1,187` (`hermes`), `12` (`pyinfra`), `27` (`fusesoc`), `8` (`ytmusicapi`).
- **Execution order:** `copier`, `fusesoc`, `pyinfra`, `ytmusicapi`, `hermes`.

---

## 4. Attempt 1 Reference (`runs/Best-attempt1`)

Prior to shifting default entry to NVIDIA NIM and hardening `RoutedPi.install()`, Configuration Best Attempt 1 started on `google/gemini-3.8-flash` (`medium` effort):

- **Scorecard:** `0 / 5` pass rate; `1 / 5` tasks executed multi-turn tokens (`pyinfra-dev__pyinfra-1679_interface`: `176,061` input, `134,637` cached / `76.5%`, `4,082` output, `3,468` reasoning, `$0.069478` reference spend, `$0.059381` / `46.1%` counterfactual savings vs. Configuration A, `0` switches, `0` dropped thinking tokens).
- **Failure modes resolved before Attempt 2:** Starting on Flash exhausted Google AI Studio's `20 RPD` daily quota during task 1 (`pyinfra-1679`), causing `ytmusicapi` and `hermes` to fail on turn 1 with `HTTP 429`; Harbor's default `nvm` git-clone setup caused `copier-2646` (`NonZeroAgentExitCodeError`, exit `1`) and `fusesoc-776` (`AgentSetupTimeoutError`, `360 s`) to fail prior to launching Pi.
