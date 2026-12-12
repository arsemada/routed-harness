# Failures

Observed Week 1 routing failures. Predictions live in `PREDICTIONS.md` and stay frozen.

## usage-field-drift (`p=0.65`)

Occurred on the first live Pi `@earendil-works/pi-coding-agent@1.10.0` smoke run, 2026-12-12.

Pi's assistant `message.usage` uses `{ input, output, cacheRead, cacheWrite, reasoning, totalTokens, cost }`. The meter only recognized raw Google `usageMetadata` and OpenAI `prompt_tokens` fields, so every row was `usage_field_drift` with zero tokens. Both smoke turns stayed on `google/gemini-3.8-flash` because the step-down never saw a completed read-only turn's token counts across the second `pi` process.

Evidence: `traces/smoke-run1-usage-drift.jsonl`.
