# Admission results

World `software/arsemadd-copperline-routed-harness` **1.0.7** is the version these results are pinned to.

- hash: `sha256:4ead65be572c38aee34e6dc5446be351c8c57b032fee67bed7b32bec1b402068`
- observability: unwired `decision-traces` (`builtin/audit_log@1`) and `runner-logs` (`builtin/message_log@1`)
- the dashboard, table, and object store are not in this world

The project check on this version: world compiles, domain software, observability through decision-traces and runner-logs, 9 components, sealed halves complete for every admitted scenario.

## Admitted

| Scenario | Id | Hash |
| --- | --- | --- |
| Floor field rename on payments paths | `arsemadd-floor-field-rename` | `sha256:a4ed90bf2245d6f8be4281f0368ad4b52a23ebe302706c1a9f9e7f2be91dc225` |
| Provider usage fields renamed under the meter | `arsemadd-usage-field-drift` | `sha256:0b9b12f8558aa1e535a8aab7605d40d0cfd3bd54acc216c145d07e813e62e12f` |
| Plugin release crashloops and rollout halted | `arsemadd-shallow-ready-promoted` | `sha256:ec846b9a0cee861411b44f2068982a3bff67dc086071565c1ca367dd7a6636e6` |
| Fallback flag cache mismatch on routing kill switch | `arsemadd-fallback-flag-mismatch` | `sha256:f9494ffc935895239dd5db9926d09e264a1af219d69006da709ef356c730a7c1` |
| Plugin rollout stuck pending | `arsemadd-warm-prefix-broken` | `sha256:c6936b59b2c57ced696085e83f2b4d898b6c9b140257a87dd7bfa924d0c0596a` |

Five admitted meets the gate of three. The required pair is the plugin incident (floor field rename) and the provider incident (usage field drift).

## Saved, not checked

| Scenario | Id | Hash |
| --- | --- | --- |
| Plugin health stayed green while errors climbed | `arsemadd-stale-provider-health` | `sha256:743b8ef53f1c7cc078e91d9aa3950e063ed82d15d826b87478c2907af32c64d7` |

This draft is pinned to 1.0.7 and was left unchecked. It is not part of the admitted set.
