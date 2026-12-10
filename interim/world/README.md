# Sim Hours world

Place the Copperline agent-platform **world** and **scenario** files here after exporting them from the Sim Hours Author flow (**Import & check**).

Expected contents (exact filenames depend on the Sim Hours export):

- World definition: engineers, ownership, plugin surface, providers, CI, dashboards, traces
- At least three routing-failure scenarios (public + sealed halves)

`world.yaml` is Copperline Routed Harness 1.0.7. Each scenario directory holds the public half, the sealed half, and the rubric. Upload scratch (`_b64/`, `_b64_upload/`, `_world*.json`) is local only and is gitignored.
