# The Routed Harness

**Fail-closed, policy-driven, cache-aware multi-provider model routing for [`@earendil-works/pi-coding-agent`](https://www.npmjs.com/package/@earendil-works/pi-coding-agent) (`1.10.0`), evaluated on 5 locked held-out `SWE-rebench` tasks through Harbor at `$0.00` actual spend.**

![The Routed Harness Architecture](docs/architecture.svg)

| Submission | Policy | Model Pool | Automated Tests | Calibration (`PREDICTIONS.md`) |
| --- | --- | --- | :---: | :---: |
| TRP2 Week 1 (Dec 12, 2026) | `copperline-routed-harness-free-tier@1.0.0` | 3 models · 2 providers (`google`, `nvidia`) · `30.0×` input spread | **`31 / 31`** passing | **Brier `0.1540`** (locked at `c6ae7c4`) |

---

## 1. What This Project Does

Running a coding agent on a single pinned model forces an awkward trade-off: frontier models burn through cost ceilings or daily rate limits during routine file reading, whereas economy models struggle when debugging complex failures.

**The Routed Harness** sits inside Pi (`1.10.0`) as a lifecycle extension and makes every model switch explicit, economical, and auditable:

1. **Starts fast and quota-safe on Tier 1:** Sessions begin on `nvidia/nemotron-3.5-lightning-30b-a3b` (`low` effort) for high-throughput repository exploration, preserving Google AI Studio's strict `20` requests/day free-tier cap.
2. **Escalates dynamically on struggle or sensitive files:** On every inner turn (`turn_start`), the plugin tracks failing commands, repeated region edits, stalled turns, and touched file paths. Two consecutive tool failures escalate to `google/gemini-3.8-flash` (`medium` effort); sensitive paths (`payments/**`, `auth/**`, `security/**`) clamp immediately to Tier 3 (`google/gemini-4-hydrogen`, `high` effort).
3. **Protects warm prompt caches before switching:** `plugin/pricing.mjs` (`compareStayVsSwitch`) prices warm-cache reads against destination cache-write penalties and payback calls, vetoing voluntary step-downs that destroy warm context.
4. **Enforces policy fail-closed with a live kill switch:** Decision engines (`heuristic` or `llm-judge`) are treated as untrusted advisors; `plugin/policy-enforcer.mjs` enforces `policy/routing-policy.json` (strict `additionalProperties: false` schema), tracks `$2.50` / `$3.50` task ceilings, applies `429` / `503` cooldown failovers, and checks `ROUTED_HARNESS_ENABLED` and `/route on|off` live on every decision.

---

## 2. Model Pool & Guardrails at a Glance

Actual spend across all free-tier calls is **`$0.00`**. Published list cards serve as the reference cost meter (`30.0×` input spread, `37.5×` output spread):

| Tier | Model ID | Provider | Role | List Input / Output ($/Mtok) | Cache Read | Thinking |
| ---: | --- | --- | --- | ---: | ---: | :---: |
| **3** | `google/gemini-4-hydrogen` | `google` | Frontier · Kill-switch fallback · `payments/**`, `auth/**`, `security/**` floor | `$1.50` / `$7.50` | `0.05×` | Yes |
| **2** | `google/gemini-3.8-flash` | `google` | Struggle escalation · `migrations/**` floor | `$0.75` / `$3.75` | `0.10×` | Yes |
| **1** | `nvidia/nemotron-3.5-lightning-30b-a3b` | `nvidia` | Default entry (`low` effort) · Fast exploration | `$0.05` / `$0.20` | `0.20×` | No |

---

## 3. Master Benchmark Scorecard (`node scripts/summarize-harbor.mjs`)

All three configurations ran on the same 5 locked `swe-rebench/swe-rebench-leaderboard` tasks (`HELDOUT.md`, `sha256:ebe7444e...910dca`):

| Configuration | Pass Rate (`n = 5`) | Executed Trials | Median Call Latency | Input Tokens (Cache Hit %) | Reference Spend | Cost / Passed Task | Est. Savings vs. A | Actual Spend |
| --- | :---: | :---: | ---: | ---: | ---: | ---: | ---: | ---: |
| **A** (`google/gemini-4-hydrogen` pinned) | `0 / 5` | `5 / 5` | `7,643 ms` | `114,338` (`3.9%`) | `$0.187121` | `N/A (0 passes)` | `$0.000000` (`0.0%`) | `$0.00` |
| **B** (`nvidia/nemotron-3.5-lightning-30b-a3b` pinned) | **`1 / 5`** | `4 / 5` | **`2,938 ms`** | `14,927,060` (`96.2%`) | `$0.199460` | **`$0.199460`** (`$0.015170` passed-only) | `$2.759933` (`93.3%`) | `$0.00` |
| **Best** (routed plugin — Attempt 2) | `0 / 5` | `4 / 5` | `4,451 ms` | `1,478,035` (`89.5%`) | **`$0.029351`** | `N/A (0 passes)` | **`$0.616195` (`95.5%`)** | `$0.00` |

### Key Takeaways from the Held-Out Runs
- **Hardened Harbor setup & lowest reference spend:** Replacing Harbor's fragile `nvm` git-clone setup with direct HTTP/1.1 Node `22.19.0` tarball downloads in `RoutedPi.install()` raised Best container execution from `1 / 5` (Attempt 1) to **`4 / 5`** (Attempt 2), achieved **`89.5%`** prompt-cache hit rate with `0` HTTP `429` quota errors, and produced **`95.5%`** counterfactual reference savings vs. Configuration A.
- **Configuration B earned the sole held-out pass (`1 / 5`):** `olofk__fusesoc-776_interface` passed with `96.2%` cache hits on pinned NVIDIA NIM (`$0.00` actual spend).
- **Real cross-provider protocol boundary uncovered:** On all 4 executed Best tasks, `traces/best/*.jsonl` confirms a live mid-session escalation (`nvidia/nemotron-3.5-lightning-30b-a3b` -> `google/gemini-3.8-flash` on `"consecutive failures"`, `model_applied: true`). Google's `google-generative-ai` API then immediately returned `HTTP 400 INVALID_ARGUMENT` because replayed NVIDIA OpenAI-compatible `toolCall` history lacks Gemini's cryptographic `thought_signature` (resulting in `0` completed-response transitions in `summarize-harbor.mjs`). Full diagnosis and handoff design are documented in `FAILURES.md`, `DESIGN.md`, and `KNOWN_GAPS.md`.

---

## 4. Quick Start

### Prerequisites
- Node.js `>=20` on the host (`>=22.19` inside Docker via `Dockerfile`)
- Docker Desktop for the live Pi `1.10.0` smoke test and Harbor containers
- `.env` (gitignored; copy keys from `.env.example`) containing free-tier `GEMINI_API_KEY` and `NVIDIA_API_KEY`
- Harbor `0.28.0` installed in `.venv-harbor` (only required for full benchmark runs)

### Validate Policy, Run Unit Tests, and Verify Live Routing

```powershell
# 1. Fail-closed JSON Schema and invariant validation
npm run validate:policy

# 2. Run all 31 unit tests (validator, plugin, enforcer, resilience, summarizer)
npm test

# 3. Live multi-turn Docker smoke proof (NVIDIA default -> live kill-switch handoff to Google)
npm run smoke
```

### Run Held-Out Harbor Benchmarks & Reproduce Scorecard

```powershell
.\scripts\harbor-heldout.ps1 -Config A
.\scripts\harbor-heldout.ps1 -Config B
.\scripts\harbor-heldout.ps1 -Config Best
node scripts/summarize-harbor.mjs
```

### Interactive Plugin Controls (inside Pi)
- `/route` or `/route status` — displays the active model, effort, policy overrides, warm-cache economics, and cumulative reference spend.
- `/route off` / `/route on` — toggles the live kill switch at runtime (pins `google/gemini-4-hydrogen` at `high` effort when off).

---

## 5. Documentation Guide & Repository Layout

Start with the document that matches what you want to inspect:

| Document | What You Will Find |
| --- | --- |
| [`POLICY.md`](POLICY.md) | Routing invariants, model pool, path floors, cache math, and rule-to-code traceability |
| [`DESIGN.md`](DESIGN.md) | Plugin architecture, 10 Pi `1.10.0` hooks, failover flow, and `RoutedPi` Harbor bridge |
| [`HELDOUT.md`](HELDOUT.md) | Locked 5-task `SWE-rebench` manifest and dataset checksum |
| [`RESULTS.md`](RESULTS.md) | Complete 3-way scorecard (A, B, Best Attempt 2 & archived Attempt 1) with per-task tables |
| [`PREDICTIONS.md`](PREDICTIONS.md) | Frozen pre-build failure-mode probabilities (locked at commit `c6ae7c4`) |
| [`FAILURES.md`](FAILURES.md) | Observed failures, `HTTP 400 thought_signature` root cause, and exact Brier score (`0.1540`) |
| [`CLAIMS.md`](CLAIMS.md) | Claim-to-artifact verification matrix separating verified, unit-tested, and refuted claims |
| [`KNOWN_GAPS.md`](KNOWN_GAPS.md) | Concrete architectural gaps and next engineering fixes |
| [`MEMO.md`](MEMO.md) | Concise executive engineering memo |

```text
.
├── docs/
│   └── architecture.svg       # System architecture diagram
├── policy/                    # routing-policy.json, fail-closed schema, validator, unit tests
├── plugin/                    # Pi 1.10.0 extension, engines, enforcer, pricing, resilience, tracer
│   └── engines/               # Untrusted heuristic & llm-judge advisors
├── scripts/                   # Smoke runner, Harbor RoutedPi subclass, runner, summarizer
├── traces/
│   ├── best/                  # 4 sanitized Attempt 2 Best routing.jsonl decision traces
│   └── smoke-run1-usage-drift.jsonl
├── runs/                      # Local Harbor outputs for A, B, Best, Best-attempt1 (gitignored)
└── interim/                   # Sim Hours world (1.0.7), admitted scenarios, sources
```

---

## 6. Safety Note

Pi extensions execute with full container filesystem and shell access without interactive confirmation prompts. Run Pi and Harbor exclusively inside isolated Docker containers on hosts free of production credentials.
