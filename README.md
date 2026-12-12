# The Routed Harness

A policy-driven, cache-aware model routing plugin for `@earendil-works/pi-coding-agent` (`1.10.0`), evaluated on held-out `SWE-rebench` tasks through Harbor (`0.28.0`) at `$0.00` actual spend.

- **Submission:** TRP2 Week 1
- **Policy:** `copperline-routed-harness-free-tier` (`v1.0.0`)
- **Evaluation date:** December 12, 2026
- **Frozen predictions:** `PREDICTIONS.md` (locked at commit `c6ae7c4` prior to plugin build and Harbor runs)

---

## 1. Architecture Summary

- **Engine and policy separation:** Decision engines (`plugin/engines/heuristic-engine.mjs`, `plugin/engines/llm-judge-engine.mjs`) propose a `(model, effort)` pair. `plugin/policy-enforcer.mjs` validates proposals against `policy/routing-policy.json` and enforces path floors, cost ceilings, latency targets, and prompt-cache switch rules.
- **Cache-aware switch pricing:** `plugin/pricing.mjs` normalizes Pi `1.10.0`, Google, and OpenAI/NVIDIA usage schemas and compares warm-cache stay cost against cross-provider switch write cost before changing models.
- **Multi-level routing and resilience:** Routes at the LLM-call level via Pi's `before_agent_start` hook and plans fresh-context sub-tasks (`plugin/subtask.mjs`) and HTTP `429`/`503`/`413` guardrails (`plugin/resilience.mjs`).
- **Auditability and kill switch:** Emits structured JSONL decision records (`plugin/tracer.mjs`), exposes `/route`, prints an end-of-task cost receipt against pinned Configuration A (`google/gemini-4-hydrogen`), and reads `ROUTED_HARNESS_ENABLED` live on every decision.

---

## 2. Quick Start

### Prerequisites

- Node.js `>=20` on the host (`>=22.19` inside Docker via `Dockerfile`)
- Docker Desktop for the live Pi `1.10.0` smoke test and Harbor containers
- `.env` (gitignored) containing free-tier `GEMINI_API_KEY` and `NVIDIA_API_KEY`
- Harbor `0.28.0` installed in `.venv-harbor` for held-out evaluation

### Validation, Tests, and Smoke Proof

```powershell
npm run validate:policy
npm test
npm run smoke
```

- `npm run validate:policy` runs the fail-closed JSON schema and invariant validator on `policy/routing-policy.json`.
- `npm test` runs all 28 unit tests across `policy/validator.test.mjs`, `plugin/plugin.test.mjs`, and `scripts/summarize-harbor.test.mjs`.
- `npm run smoke` builds `routed-harness-pi:1.10.0` and verifies a live multi-turn `google/gemini-3.8-flash` to `nvidia/nemotron-3.5-lightning-30b-a3b` step-down.

### Held-Out Harbor Evaluation

```powershell
.\scripts\harbor-heldout.ps1 -Config A
.\scripts\harbor-heldout.ps1 -Config B
.\scripts\harbor-heldout.ps1 -Config Best
node scripts/summarize-harbor.mjs
```

---

## 3. Repository Layout

```text
.
├── README.md                  # Repository overview and commands
├── POLICY.md                  # Human-readable routing policy and code traceability
├── DESIGN.md                  # Plugin architecture, hooks, and container integration
├── HELDOUT.md                 # Official 5-task SWE-rebench held-out manifest
├── RESULTS.md                 # 3-way empirical scorecard (A vs B vs Best)
├── PREDICTIONS.md             # Frozen failure-mode probabilities (locked at c6ae7c4)
├── FAILURES.md                # Observed failures, root causes, and Brier score
├── CLAIMS.md                  # Claim-to-artifact verification matrix
├── KNOWN_GAPS.md              # Engineering gaps and next iterations
├── MEMO.md                    # Executive engineering memo
├── Dockerfile                 # Reproducible Node 22 + Pi 1.10.0 smoke image
├── policy/                    # routing-policy.json, JSON schema, fail-closed validator, tests
├── plugin/                    # Pi 1.10.0 extension, engines, enforcer, pricing, tracer, tests
├── scripts/                   # Smoke runner, Harbor RoutedPi subclass, runner, summarizer
├── traces/                    # Archived first-smoke drift trace (live traces are gitignored)
├── runs/                      # Local Harbor outputs for A, B, Best (gitignored)
└── interim/                   # Sim Hours world (1.0.7), admitted scenarios, sources
```

---

## 4. Headline Results

| Configuration | Pass Rate | Reference Spend | Reference Savings vs. A (Same Tokens) | Actual Spend |
| --- | :---: | ---: | ---: | ---: |
| **A** (`google/gemini-4-hydrogen` pinned) | `0 / 5` | `$0.187121` | `$0.000000` (`0.0%`) | `$0.00` |
| **B** (`nvidia/nemotron-3.5-lightning-30b-a3b` pinned) | **`1 / 5`** | `$0.199460` | `$2.759933` (`93.3%`) | `$0.00` |
| **Best** (routed plugin, default `gemini-3.8-flash`) | `0 / 5` | `$0.069478` | `$0.059381` (`46.1%`) | `$0.00` |

See `RESULTS.md`, `FAILURES.md`, and `MEMO.md` for full per-task data and engineering analysis.

---

## 5. Safety Note

Pi extensions execute with full container filesystem and shell access without interactive confirmation prompts. Run Pi and Harbor exclusively inside isolated Docker containers on hosts free of production credentials.
