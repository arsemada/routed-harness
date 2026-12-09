# Sources

For each failure **mechanism** used in an interim scenario, cite where the behaviour is documented or where it was observed. Use stable aliases so scenarios and `PREDICTIONS.md` can refer to the same evidence.

| Alias | Mechanism | Source (doc URL, package, or observation log) | Used by scenario(s) |
| --- | --- | --- | --- |
| Policy field rename | `policy_field_renamed` on `software/model-router` | Component interface + SwanScript: fault clears `policy.floor` and writes `policy.min_tier`; plugin still reads `policy_field` (default `floor`) so `derive.floor` becomes 0 (renamed-field-read-as-default). | floor-field-rename |
| Warm prefix / compaction | `prompt_prefix_changed` on `software/task-runner` | **Pi-setModel-compact (first-hand):** `interim/observations/pi-setmodel-compact-2026-12-09.txt` — `@earendil-works/pi-coding-agent@0.81.1` in an isolated HOME; `session.setModel` is callable mid-session (attempt returned `No API key for test/dummy`, proving the switch path runs); `session.compact` is present; package exports `shouldCompact`, `compact`, `DEFAULT_COMPACTION_SETTINGS`. Docs: [Compaction Reference](https://docs.pi.dev/latest/compaction) (compaction rebuilds context; summarization disables prompt-cache writes). Brief: treat compaction as a cache reset (**Pi extensions** / context integrity). | warm-prefix-broken |
| Usage field drift | `usage_fields_renamed` on `software/llm-provider` | Component interface: provider emits usage; meter prop `cached_field` ∈ `{cached_tokens, cache_read_tokens}` — rename breaks cache-read accounting while economy traffic can look fine. | usage-field-drift |

## Reference aliases from the Week 1 brief

The brief already defines aliases such as **Prompt caching prices A**, **Prompt caching prices B**, **Pi extensions**, and **pi-jev-router**. Prefer those aliases when a mechanism rests on that material; add new aliases only for additional docs or first-hand observations.

## Observation detail (Pi-setModel-compact)

- Date (UTC): 2026-12-09  
- Package: `@earendil-works/pi-coding-agent@0.81.1`  
- Isolation: temp install under `HOME`/`USERPROFILE` = `AppData\Local\Temp\pi-obs-home` (no host credential store). Docker Desktop engine was not running, so container isolation was approximated with a clean HOME.  
- Result: mid-run `setModel` and `compact` APIs exist on `AgentSession`; `setModel` engages provider auth before applying the model (error `No API key for test/dummy`).

Do not invent citations. If a mechanism is only hypothesized, mark it clearly until evidence exists.
