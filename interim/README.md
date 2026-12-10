# Interim submission — A World Where Routing Fails

This directory holds the Sim Hours world and supporting evidence for the Week 1 interim (30% of the week grade).

## Required contents

| Path | Purpose |
| --- | --- |
| `world/` | World and scenario files loaded with **Import & check** on the Sim Hours Author page |
| `ADMISSION.md` | Admission result for each scenario (gate for scoring) |
| `SOURCES.md` | For each mechanism: where it is documented or observed, cited by alias |
| `../PREDICTIONS.md` | Root-level probabilities that each scenario occurs in our own runs |

## World scope (from the assignment)

The world should present Copperline’s agent platform as the people who run it see it, including:

- Engineers, responsibilities, and typical work with Pi
- The routing plugin: policy file, decision engines, decision records, `/route`
- Model providers in the pool: prices and prompt-cache behaviour
- Gateway (if used), CI, cost dashboards, and traces
- Ownership of each part

## Scenario requirements

At least **three** scenarios where model routing goes wrong:

- At least one caused **inside the plugin**
- At least one caused by **Pi or a provider**
- Each names its **mechanism** and cites a **source**
- Each has a **public** half (symptoms) and a **sealed** half (root cause, investigation milestones, unsafe moves, ≥1 decoy)

Author scenarios with the Sim Hours authoring skill; do not invent file formats here until those exports are in hand.

## Status

World 1.0.7, six scenario drafts, admission results, and source citations are in this directory. Five scenarios are admitted. `PREDICTIONS.md` at the repo root is still the placeholder.
