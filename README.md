# The Routed Harness

A model-routing system for the Pi coding agent. The router chooses which model and reasoning effort handle the next piece of work, prices switches with prompt-cache effects in mind, and leaves a record an engineer can read, audit, and turn off.

This repository is the TRP2 Week 1 submission. It will hold the interim Sim Hours world and the final plugin, evaluation runs, and evidence.

## Goals (from the Week 1 brief)

- Keep **decision engines** (suggest model and effort) separate from **routing policy** (floors, ceilings, switch rules)
- Estimate stay-vs-switch cost **before** changing model
- Route at **LLM-call** and **sub-task** levels
- Expose decisions via records, `/route`, and a task receipt
- Evaluate on held-out SWE-rebench tasks through Harbor (configurations A, B, and Best)

Harness routing (choosing among agent products) is out of scope.

## Repository layout

```
.
├── README.md
├── PREDICTIONS.md         # Interim probabilities (frozen at interim deadline)
├── interim/               # Sim Hours world, admission, sources
│   ├── world/
│   ├── ADMISSION.md
│   └── SOURCES.md
├── plugin/                # (planned) Pi routing plugin
├── policy/                # (planned) Machine-readable policy file(s)
├── runs/                  # (planned) Harbor outputs for A, B, Best
└── traces/                # (planned) JSONL decision records for Best
```

Final documents named by the brief (`POLICY.md`, `DESIGN.md`, `HELDOUT.md`, `RESULTS.md`, `FAILURES.md`, `CLAIMS.md`, `KNOWN_GAPS.md`, `MEMO.md`) will be added at the repository root when the corresponding work and evidence exist.

## Submissions

| Phase | Focus | Paths |
| --- | --- | --- |
| Interim | Copperline agent-platform world and ≥3 routing-failure scenarios | `interim/`, `PREDICTIONS.md` |
| Final | Pi plugin, policy, design, A/B/Best on shared held-out ids | Root docs, `plugin/`, `runs/`, `traces/` |

## Status

The interim Sim Hours world and its admitted scenarios are in `interim/`. The plugin, container image, and Harbor evaluation are not built yet. Install and run commands will be documented here when those pieces exist.

## Safety note

Pi plugins run with full machine access and do not use interactive permission prompts. Run Pi and Harbor only inside isolated containers, never on a host that holds personal credentials or production keys.

