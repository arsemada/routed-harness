# Empirical Benchmark Results

- **Dataset:** `swe-rebench/swe-rebench-leaderboard@sha256:ebe7444e313a0d8db94fa541139826eaebe2b0abcd4900c6f73e750494910dca` (5 locked held-out tasks in `HELDOUT.md`)
- **Harness:** `@earendil-works/pi-coding-agent` (`1.10.0`) inside Harbor (`0.28.0`) Docker containers
- **Evaluation date:** December 12, 2026
- **Summary command:** `node scripts/summarize-harbor.mjs`
- **Billing & latency basis:** Actual spend is `$0.00` across all configurations on free-tier endpoints. Reference spend applies list prices from `policy/routing-policy.json` with reasoning tokens billed at the output rate. Counterfactual savings versus Configuration A is an **estimate** obtained by pricing each configuration's recorded token stream on `google/gemini-4-hydrogen` and subtracting that configuration's reference spend. Per-call latency is measured from Pi session JSONL assistant records (`Date.parse(row.timestamp) - row.message.timestamp`), capturing pure provider response time excluding local tool execution.

---

## 1. Master 3-Way Scorecard (Final Runs: `runs/A/A`, `runs/B/B`, `runs/Best/Best`)

Pass rate uses all five held-out tasks as the denominator. Any trial that did not complete counts as a non-pass.

| Metric | Config A (`gemini-4-hydrogen` pinned) | Config B (`nemotron-3.5-lightning-30b-a3b` pinned) | Config Best (Routed Plugin — Attempt 2) |
| --- | ---: | ---: | ---: |
| **Pass rate (all 5 tasks)** | `0 / 5` (`0.0%`) | **`1 / 5` (`20.0%`)** | `0 / 5` (`0.0%`) |
| **Executed trials with verifier reward** | `5 / 5` (mean `0.000`, `0` exceptions) | `4 / 5` (mean `0.250`, `1` exception) | `4 / 5` (mean `0.000`, `1` exception) |
| **Job wall-clock time** | `52m 51s` (`3,169.9 s` sum of trials) | `44m 28s` (`2,667.2 s` sum of trials) | `40m 24s` (`2,400.7 s` sum of trials) |
| **Median call latency (all calls)** | `7,643 ms` (`27` calls) | **`2,938 ms`** (`418` calls) | `4,451 ms` (`74` calls) |
| **Input tokens** | `114,338` | `14,927,060` | `1,478,035` |
| **Cached input tokens (hit rate)** | `4,432` (`3.9%`) | `14,363,712` (`96.2%`) | `1,322,112` (`89.5%`) |
| **Output / reasoning tokens** | `1,811` / `1,113` | `94,416` / `43,863` | `23,230` / `18,437` |
| **Completed-response switches (`summarize-harbor.mjs`)** | `0` | `0` | `0` |
| **Live router escalations (`traces/best/*.jsonl`)** | N/A | N/A | **`4`** (`1` per executed task) |
| **Metered model mix** | `gemini-4-hydrogen` `100.0%` | `nemotron-3.5-lightning-30b-a3b` `100.0%` | `nemotron-3.5-lightning-30b-a3b` `100.0%` |
| **Actual spend (USD)** | `$0.00` | `$0.00` | `$0.00` |
| **Reference spend — total (USD)** | `$0.187121` | `$0.199460` | **`$0.029351`** |
| **Reference spend — uncached input** | `$0.164859` | `$0.028167` | `$0.007796` |
| **Reference spend — cached read** | `$0.000332` | `$0.143637` | `$0.013221` |
| **Reference spend — cache write** | `$0.000000` | `$0.000000` | `$0.000000` |
| **Reference spend — output (incl. reasoning)** | `$0.021930` | `$0.027656` | `$0.008333` |
| **Estimated reference savings vs. A (same tokens)** | `$0.000000` (`0.0%`) | `$2.759933` (`93.3%`) | **`$0.616195` (`95.5%`)** |

### 1.1 Cache-Split Reference Cost per Passed Task

| Configuration | Passed Tasks | Basis | Total / Pass | Uncached Input / Pass | Cached Read / Pass | Cache Write / Pass | Output (incl. Reasoning) / Pass |
| --- | :---: | --- | ---: | ---: | ---: | ---: | ---: |
| **A** | `0 / 5` | — | `N/A (0 passes)` | `N/A` | `N/A` | `N/A` | `N/A` |
| **B** | **`1 / 5`** | All-trials spend / passed | `$0.199460` | `$0.028167` | `$0.143637` | `$0.000000` | `$0.027656` |
| **B** | **`1 / 5`** | Passed-only (`fusesoc-776`) | `$0.015170` | `$0.003959` | `$0.009018` | `$0.000000` | `$0.002192` |
| **Best (Attempt 2)** | `0 / 5` | — | `N/A (0 passes)` | `N/A` | `N/A` | `N/A` | `N/A` |

**Note on switch counts:** In Configuration Best (Attempt 2), `traces/best/*.jsonl` logged **4 live cross-provider escalations** (`nvidia/nemotron-3.5-lightning-30b-a3b` -> `google/gemini-3.8-flash` on `"consecutive failures"`, each with `model_applied: true` and `switches: 1` in the task receipt). `summarize-harbor.mjs` reports `0` completed-response switches because Google's `google-generative-ai` API returned `HTTP 400 INVALID_ARGUMENT` (`0` tokens) on the first post-switch request due to missing Gemini `thought_signature` metadata on prior NVIDIA tool calls.

---

## 2. Where Configuration Best Is Worse Than Configuration A on the Held-Out Set

Despite achieving lower total reference spend (`$0.029351` vs. `$0.187121`) and faster overall median call latency (`4,451 ms` vs. `7,643 ms`), Configuration Best performed **worse than Configuration A** on several concrete held-out dimensions:

1. **Trial completion reliability (`4 / 5` vs. `5 / 5`):** Configuration A completed all five Harbor trials with `0` container/harness exceptions; Configuration Best lost `copier-org__copier-2646` to a Harbor `CancelledError` after `211.2 s` before agent execution began.
2. **Protocol-level hard failures on switched tasks (`4` `HTTP 400` terminations vs. `0`):** Configuration A ran valid single-provider Google requests with zero schema/protocol errors until hitting Google's `20 RPD` free-tier cap. Configuration Best terminated all `4` executed tasks immediately upon cross-provider escalation (`HTTP 400 INVALID_ARGUMENT: Function call is missing a thought_signature`).
3. **Dropped thinking tokens (`1,234` vs. `0`):** Configuration A retained all reasoning context within its pinned model (`0` dropped thinking tokens), whereas Configuration Best dropped `1,234` thinking tokens across the 4 cross-provider switches (`1,187` on `hermes`, `12` on `pyinfra`, `27` on `fusesoc`, `8` on `ytmusicapi`).
4. **Per-task wall-clock and median call latency on three individual tasks:** Configuration Best took longer than Configuration A in both trial wall-clock time and median call latency on `nesquena__hermes-webui-330_interface` (`822.5 s` / `6,064 ms` vs. `251.9 s` / `1,283 ms`), `pyinfra-dev__pyinfra-1679_interface` (`581.1 s` / `2,604 ms` vs. `471.1 s` / `1,261 ms`), and `sigma67__ytmusicapi-909_interface` median call latency (`4,929 ms` vs. `3,031 ms`) — largely because Configuration A failed fast on Google `429` rejections while Best ran `12–27` NVIDIA turns before aborting on `HTTP 400`.
5. **No pass-rate gain (`0 / 5` vs. `0 / 5`):** Both Configuration A and Configuration Best produced `N/A (0 passes)` for cost per passed task; routing did not yet convert its `95.5%` counterfactual cost savings into a single solved held-out task.

---

## 3. Verified Switch Economics Walkthrough (`traces/best/`)

Every `route` event in `traces/best/*.jsonl` records the pre-switch estimate computed by `plugin/pricing.mjs :: compareStayVsSwitch()` alongside cumulative usage.

### 3.1 Connecting Verified Route Traces to Reported Usage

| Trace File | Last Pre-Switch Turn (Reported Usage) | Cache Warmth | Reported Turn Cost (NVIDIA) | Pre-Switch `stay_cost_usd` | Pre-Switch `switch_cost_usd` (`flash`) | Immediate `penalty_usd` | Final Policy Decision |
| --- | --- | ---: | ---: | ---: | ---: | ---: | --- |
| `traces/best/hermes-webui-330.jsonl` (lines 51 & 53) | `57,064` in / `54,912` cached / `3,127` out (`1,187` think) | `96.2%` | `$0.00128212` (`$0.00054912` cached read) | `$0.00057064` | `$0.04279800` | **`+$0.04222736`** | Allowed (`model_applied: true`) — struggle step-up bypasses `no_switch` |
| `traces/best/ytmusicapi-909.jsonl` | `25,629` in / `25,344` cached / `58` out (`8` think) | `98.9%` | `$0.00027929` (`$0.00025344` cached read) | `$0.00025629` | `$0.01922175` | **`+$0.01896546`** | Allowed (`model_applied: true`) — struggle step-up bypasses `no_switch` |
| `traces/best/fusesoc-776.jsonl` | `10,283` in / `8,448` cached / `100` out (`27` think) | `82.2%` | `$0.00019623` (`$0.00008448` cached read) | `$0.00010283` | `$0.00771225` | **`+$0.00760942`** | Allowed (`model_applied: true`) — struggle step-up bypasses `no_switch` |
| `traces/best/pyinfra-1679.jsonl` | `7,985` in / `6,336` cached / `77` out (`12` think) | `79.3%` | `$0.00016121` (`$0.00006336` cached read) | `$0.00007985` | `$0.00598875` | **`+$0.00590890`** | Allowed (`model_applied: true`) — struggle step-up bypasses `no_switch` |

**Detailed walkthrough of `traces/best/hermes-webui-330.jsonl` (lines 51–53):**
1. **Reported Turn 24 usage (`18:22:09.760Z`, line 51):** NVIDIA reported `57,064` input tokens (`54,912` cached = `96.2%` warm, `2,152` uncached) and `3,127` output tokens (`1,187` thinking). Actual reference billing for Turn 24 was `$0.00010760` (uncached) + `$0.00054912` (cached read) + `$0.00062540` (output) = **`$0.00128212`**, bringing cumulative reference spend from `$0.01572574` to `$0.01700786`.
2. **Pre-switch estimate (`18:22:09.771Z`, line 53 — `11 ms` later, within `cache_ttl_sec = 300 s`):** Using `prefixTokens = 57,064` (the full warm prefix entering Turn 25):
   - **`stay_cost_usd`:** `57,064 × $0.010 / 1,000,000` = **`$0.00057064`**. This tracks Turn 24's reported cached-read spend (`$0.00054912`) within `3.9%` (the `$0.00002152` difference is precisely the `2,152` new Turn 24 tokens warming into the Turn 25 prefix).
   - **`switch_cost_usd`:** `57,064 × $0.750 / 1,000,000 × 1.00` = **`$0.04279800`** (cold write of the entire warm prefix onto `google/gemini-3.8-flash`).
   - **`penalty_usd`:** `$0.04279800 - $0.00057064` = **`$0.04222736`** (`75.0×` prefix-read jump; `2.11×` above the `$0.02` voluntary penalty cap).
3. **Final policy decision:** Because this proposal was an upward struggle escalation (`tier 2 > tier 1`, `"consecutive failures"`), `enforcePolicy()` intentionally exempted it from the voluntary `no_switch` cost-payback veto (`policy_overrides: []`, `model_applied: true`).

### 3.2 Exact Numeric Break-Even Points (`plugin/pricing.mjs :: compareStayVsSwitch`)

For a warm prefix \(P\) (within `cache_ttl_sec = 300 s`), incremental turn tokens \(D\), and output tokens \(O\), a voluntary switch from model \(A\) (warm cache-read rate \(r_A\)) to model \(B\) (cold write rate \(w_B\), warm read rate \(r_B\)) incurs immediate penalty \(\Delta = \text{switch\_cost} - \text{stay\_cost}\) and recovers \(S_{\text{call}}\) per subsequent warm call, yielding exact break-even horizon \(N_{\text{break-even}} = \Delta / S_{\text{call}}\). Policy `no_switch` vetoes voluntary switches whenever \(\Delta > \$0.02\) **or** \(N_{\text{break-even}} > 3\) calls:

| Transition | Evaluated Workload (`P`, `D`, `O`) | `stay_cost_usd` | `switch_cost_usd` | `penalty_usd` | `savingsPerCallUsd` | Exact Break-Even (`paybackCalls`) | Policy Enforcer Verdict |
| --- | --- | ---: | ---: | ---: | ---: | ---: | --- |
| `gemini-3.8-flash` -> `nemotron-3.5-lightning` (step-down) | `P=57,064`, `D=2,000`, `O=500` | `$0.007655` | `$0.003053` | **`-$0.004602`** | `$0.006884` | **`0.0` calls** (immediate savings) | Allowed (after 2-turn cooldown) |
| `gemini-4-hydrogen` -> `gemini-3.8-flash` (step-down) | `P=29,630`, `D=0`, `O=0` | `$0.002222` | `$0.022223` | **`+$0.020000`** | `$0.000000` | **`∞` calls** (identical `$0.075/M` cache read) | **Vetoed** (`costly` & `slowPayback`) |
| `gemini-4-hydrogen` -> `gemini-3.8-flash` (step-down) | `P=40,000`, `D=2,000`, `O=500` | `$0.009750` | `$0.033375` | **`+$0.023625`** | `$0.003375` | **`7.0` calls** (`> 3` call cap) | **Vetoed** (`costly` & `slowPayback`) |
| `nemotron-3.5-lightning` -> `gemini-3.8-flash` (step-up) | `P=57,064`, `D=0`, `O=0` (Hermes live) | `$0.000571` | `$0.042798` | **`+$0.042227`** | `-$0.003709` | **`∞` calls** (cost increases every call) | Allowed strictly as capability escalation |

*(Key threshold: for `gemini-4-hydrogen` -> `gemini-3.8-flash`, both models share the exact `$0.075/Mtok` cached read rate, so pure prefix cost never breaks even and hits the `$0.02` immediate-penalty wall at exactly **`P = 29,630` tokens**.)*

---

## 4. Job Timestamps and Artifacts

| Configuration | Job Artifact | Start (Local) | End (Local) | Job Duration | Sum of Trial Wall-Clock |
| --- | --- | --- | --- | ---: | ---: |
| **A** | `runs/A/A/result.json` | `2026-12-12 12:57:41` | `2026-12-12 13:50:32` | `52m 51s` | `3,169.9 s` |
| **B** | `runs/B/B/result.json` | `2026-12-12 14:00:35` | `2026-12-12 14:45:04` | `44m 28s` | `2,667.2 s` |
| **Best (Attempt 2)** | `runs/Best/Best/result.json` | `2026-12-12 20:42:03` | `2026-12-12 21:22:27` | `40m 24s` | `2,400.7 s` |
| **Best (Attempt 1, archived)** | `runs/Best-attempt1/Best/result.json` | `2026-12-12 14:52:13` | `2026-12-12 15:22:21` | `30m 08s` | — |

*(An initial parallel Configuration A attempt with 4 concurrent builds timed out during Docker image builds and is archived at `runs/A-docker-timeout/A/`; see `FAILURES.md`.)*

---

## 5. Per-Task Breakdown (Wall-Clock, Call Latency, and Cache-Split Cost)

### 5.1 Configuration A (`google/gemini-4-hydrogen` pinned)

Five trials completed with zero Harbor exceptions and `0.0` reward on every task. Every `agent/pi.txt` log records Google's free-tier daily quota (`generate_content_free_tier_requests`, `limit: 20`, model `gemini-4-hydrogen`, retry ~21 hours). Execution order: `copier`, `fusesoc`, `pyinfra`, `ytmusicapi`, `hermes`.

| Task ID | Outcome | Trial Wall / Agent Wall | Median Call Latency | Input / Cached | Output / Reasoning | Ref Total (Uncached / Cached / Output) | Notes |
| --- | :---: | ---: | ---: | ---: | ---: | ---: | --- |
| `nesquena__hermes-webui-330_interface` | Fail (`0.0`) | `251.9 s` / `2.4 s` | `1,283 ms` (`1` call) | `0` / `0` | `0` / `0` | `$0.000000` (`$0` / `$0` / `$0`) | HTTP `429` daily cap on turn 1 |
| `pyinfra-dev__pyinfra-1679_interface` | Fail (`0.0`) | `471.1 s` / `2.2 s` | `1,261 ms` (`1` call) | `0` / `0` | `0` / `0` | `$0.000000` (`$0` / `$0` / `$0`) | HTTP `429` daily cap on turn 1 |
| `copier-org__copier-2646` | Fail (`0.0`) | `502.0 s` / `52.1 s` | `1,847 ms` (`7` calls) | `16,509` / `4,432` | `482` / `218` | `$0.023698` (`$0.018115` / `$0.000332` / `$0.005250`) | Hit `429` daily cap |
| `olofk__fusesoc-776_interface` | Fail (`0.0`) | `1,410.4 s` / `623.0 s` | `31,864 ms` (`16` calls) | `95,804` / `0` | `1,230` / `862` | `$0.159396` (`$0.143706` / `$0.000000` / `$0.015690`) | Hit `429` daily cap |
| `sigma67__ytmusicapi-909_interface` | Fail (`0.0`) | `534.5 s` / `7.3 s` | `3,031 ms` (`2` calls) | `2,025` / `0` | `99` / `33` | `$0.004027` (`$0.003038` / `$0.000000` / `$0.000990`) | 1 turn before `429` |

### 5.2 Configuration B (`nvidia/nemotron-3.5-lightning-30b-a3b` pinned)

Four trials completed and one passed (`olofk__fusesoc-776_interface`, reward `1.0`). Sustained high-throughput NVIDIA NIM execution achieved a `96.2%` prompt-cache hit rate across `14.9M` input tokens.

| Task ID | Outcome | Trial Wall / Agent Wall | Median Call Latency | Input / Cached | Output / Reasoning | Ref Total (Uncached / Cached / Output) | Est. Savings vs. A |
| --- | :---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `nesquena__hermes-webui-330_interface` | `RuntimeError` | `8.2 s` / `n/a` | `n/a` | `0` / `0` | `0` / `0` | `$0.000000` (`$0` / `$0` / `$0`) | `$0.000000` (`0.0%`) |
| `pyinfra-dev__pyinfra-1679_interface` | Fail (`0.0`) | `308.2 s` / `211.1 s` | `2,398 ms` (`50` calls) | `808,351` / `741,312` | `12,468` / `3,740` | `$0.014007` (`$0.003352` / `$0.007413` / `$0.003242`) | `$0.263710` (`95.0%`) |
| `copier-org__copier-2646` | Fail (`0.0`) | `1,421.6 s` / `1,295.4 s` | `2,921 ms` (`209` calls) | `9,879,592` / `9,607,488` | `42,440` / `20,386` | `$0.122245` (`$0.013605` / `$0.096075` / `$0.012565`) | `$1.477667` (`92.4%`) |
| `olofk__fusesoc-776_interface` | **Pass (`1.0`)** | `364.4 s` / `224.1 s` | `2,484 ms` (`54` calls) | `981,004` / `901,824` | `8,729` / `2,233` | `$0.015170` (`$0.003959` / `$0.009018` / `$0.002192`) | `$0.253452` (`94.4%`) |
| `sigma67__ytmusicapi-909_interface` | Fail (`0.0`) | `564.8 s` / `464.9 s` | `3,191 ms` (`105` calls) | `3,258,113` / `3,113,088` | `30,779` / `17,504` | `$0.048039` (`$0.007251` / `$0.031131` / `$0.009657`) | `$0.765103` (`94.1%`) |

- **`nesquena__hermes-webui-330_interface`:** `docker compose build` failed before container creation with `lookup registry-1.docker.io: no such host`.

### 5.3 Configuration Best — Attempt 2 (`RoutedPi` plugin, NVIDIA default entry, `runs/Best/Best`)

Hardening `RoutedPi.install()` raised successful container execution from `1 / 5` (Attempt 1) to `4 / 5` (`copier-2646` hit Harbor `CancelledError`). All four executed tasks started on `nvidia/nemotron-3.5-lightning-30b-a3b`, built an `89.5%` prompt-cache hit rate, triggered a live escalation to `google/gemini-3.8-flash` (`medium` effort) on `"consecutive failures"`, and terminated on Google's `HTTP 400 thought_signature` validation error when replaying prior NVIDIA tool calls.

| Task ID | Outcome | Trial Wall / Agent Wall | Median Call Latency | Live Escalations | Input / Cached | Output / Reasoning | Ref Total (Uncached / Cached / Output) | Est. Savings vs. A |
| --- | :---: | ---: | ---: | :---: | ---: | ---: | ---: | ---: |
| `nesquena__hermes-webui-330_interface` | Fail (`0.0`) | `822.5 s` / `561.5 s` | `6,064 ms` (`24` calls) | `1` (`nemotron` -> `flash`) | `889,518` / `819,456` | `14,286` / `12,265` | `$0.017008` (`$0.003503` / `$0.008195` / `$0.005310`) | `$0.348677` (`95.3%`) |
| `pyinfra-dev__pyinfra-1679_interface` | Fail (`0.0`) | `581.1 s` / `241.3 s` | `2,604 ms` (`12` calls) | `1` (`nemotron` -> `flash`) | `67,579` / `46,464` | `1,694` / `1,110` | `$0.002081` (`$0.001056` / `$0.000465` / `$0.000561`) | `$0.054106` (`96.3%`) |
| `copier-org__copier-2646` | `CancelledError` | `211.2 s` / `n/a` | `n/a` | `0` | `0` / `0` | `0` / `0` | `$0.000000` (`$0` / `$0` / `$0`) | `$0.000000` (`0.0%`) |
| `olofk__fusesoc-776_interface` | Fail (`0.0`) | `335.6 s` / `34.9 s` | `2,612 ms` (`11` calls) | `1` (`nemotron` -> `flash`) | `61,547` / `42,240` | `1,149` / `704` | `$0.001758` (`$0.000965` / `$0.000422` / `$0.000371`) | `$0.044268` (`96.2%`) |
| `sigma67__ytmusicapi-909_interface` | Fail (`0.0`) | `450.3 s` / `154.7 s` | `4,929 ms` (`27` calls) | `1` (`nemotron` -> `flash`) | `459,391` / `413,952` | `6,101` / `4,358` | `$0.008503` (`$0.002272` / `$0.004140` / `$0.002092`) | `$0.169144` (`95.2%`) |

- **Dropped thinking tokens logged on cross-provider switch (`traces/best/*.jsonl` receipts):** `1,187` (`hermes`), `12` (`pyinfra`), `27` (`fusesoc`), `8` (`ytmusicapi`) — `1,234` total.
- **Execution order:** `copier`, `fusesoc`, `pyinfra`, `ytmusicapi`, `hermes`.

---

## 6. Attempt 1 Reference (`runs/Best-attempt1`)

Prior to shifting default entry to NVIDIA NIM and hardening `RoutedPi.install()`, Configuration Best Attempt 1 started on `google/gemini-3.8-flash` (`medium` effort):

- **Scorecard:** `0 / 5` pass rate; `1 / 5` tasks executed multi-turn tokens (`pyinfra-dev__pyinfra-1679_interface`: `176,061` input, `134,637` cached / `76.5%`, `4,082` output, `3,468` reasoning, `$0.069478` reference spend, `$0.059381` / `46.1%` estimated savings vs. Configuration A, `0` switches, `0` dropped thinking tokens).
- **Failure modes resolved before Attempt 2:** Starting on Flash exhausted Google AI Studio's `20 RPD` daily quota during task 1 (`pyinfra-1679`), causing `ytmusicapi` and `hermes` to fail on turn 1 with `HTTP 429`; Harbor's default `nvm` git-clone setup caused `copier-2646` (`NonZeroAgentExitCodeError`, exit `1`) and `fusesoc-776` (`AgentSetupTimeoutError`, `360 s`) to fail prior to launching Pi.
