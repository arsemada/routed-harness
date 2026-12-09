# Admission results

Record the automatic **Admission** check outcome for each interim scenario after **Import & check**.

Per the Interim Rubric: unadmitted scenarios score zero on every row; with fewer than three admitted scenarios, no row scores above 3.

| Scenario id | Swan draft id | Draft hash | Admission status | Checked at (UTC) | Notes |
| --- | --- | --- | --- | --- | --- |
| floor-field-rename | arsemadd-floor-field-rename | sha256:c71810f33f71961c034abb146aeef5d786c72af477a8737a119f9926fa0f59d7 | draft saved (compile ok via save_draft) | 2026-12-09T02:46:00Z | Open draft in Author UI → **Check** for the six Admission rows. MCP `scenario_check` rejects uploaded world v2 as v1 (`world_v1_not_v2`) even though the same YAML saves. |
| warm-prefix-broken | arsemadd-warm-prefix-broken | sha256:cfb33ce00b365ed2a199a097425b6e9393620f293c80eb707722dacb16e7c36c | draft saved (compile ok via save_draft) | 2026-12-09T02:46:00Z | World pin `software/arsemadd-copperline-routed-harness@1.0.0` (sha256:9b727b66…). Same UI Check step. |
| usage-field-drift | arsemadd-usage-field-drift | sha256:81570475f94f79943db7e92956a8c104407ed57f47bd47e45cfd1f855904e70c | draft saved (compile ok via save_draft) | 2026-12-09T02:46:00Z | Same world pin and UI Check step. |

## Six Admission checks (target)

When Import & check succeeds on each draft, record pass/fail for:

1. Schema + lints  
2. Oracle 5×  
3. No-op (no symptom / no drift)  
4. Baselines fail  
5. Browser ≈ headless  
6. No sealed leak  

## Authoring notes used for compile

- Evidence for composed software components: `generator.name: component.observations` with `params.component_id`
- Brief template: `alert-page` (fields: when, now, alert, channel, threshold, impact, on_call_for, ask)
- Exactly one `solver.page` beat; faults use opaque ids (`flt-5c1e` style)
- Plantable mechanisms only: `policy_field_renamed`, `prompt_prefix_changed`, `usage_fields_renamed`
