import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const sessionDir = "/tmp/routed-harness-smoke";
const traceFile = process.env.ROUTED_HARNESS_TRACE_FILE || "smoke.jsonl";
const tracePath = path.resolve("traces", traceFile);
const extension = path.resolve("plugin/index.mjs");

fs.rmSync(sessionDir, { recursive: true, force: true });
fs.mkdirSync(path.dirname(tracePath), { recursive: true });
fs.rmSync(tracePath, { force: true });
fs.rmSync(path.resolve("traces", "session-state.json"), { force: true });

function runTurn(prompt, args, extraEnv = {}) {
  const result = spawnSync(
    "pi",
    [
      "--print",
      "--mode",
      "json",
      "--session-dir",
      sessionDir,
      "--extension",
      extension,
      ...args,
    ],
    {
      input: prompt,
      encoding: "utf8",
      env: { ...process.env, ...extraEnv },
    }
  );
  if (result.status !== 0) {
    process.stderr.write(result.stdout ?? "");
    process.stderr.write(result.stderr ?? "");
    process.exit(result.status || 1);
  }
}

runTurn(
  "Reply with the single word ready. Do not call tools or edit files.",
  ["--provider", "nvidia", "--model", "nvidia/nemotron-3.5-lightning-30b-a3b"]
);
runTurn(
  "Reply with the single word done. Do not call tools or edit files.",
  ["--continue"],
  { ROUTED_HARNESS_ENABLED: "false" }
);

const rows = fs
  .readFileSync(tracePath, "utf8")
  .trim()
  .split(/\n/)
  .filter(Boolean)
  .map((line) => JSON.parse(line));
const routes = rows.filter((row) => row.event === "route");
const first = routes[0];
const second = routes[1];
const secondIndex = second ? rows.indexOf(second) : -1;
const nextUsage = rows
  .slice(secondIndex + 1)
  .find(
    (row) =>
      row.event === "usage" &&
      row.provider === "google" &&
      (row.usage?.input_tokens ?? 0) > 0
  );

const proved =
  routes.length >= 2 &&
  first.model_id === "nvidia/nemotron-3.5-lightning-30b-a3b" &&
  first.model_applied === true &&
  second.model_id === "google/gemini-4-hydrogen" &&
  second.model_applied === true &&
  nextUsage?.actual_usd === 0 &&
  (nextUsage?.reference_usd ?? 0) > 0;

if (!proved) {
  console.error("Smoke proof failed. Route events:");
  console.error(JSON.stringify(routes, null, 2));
  process.exit(1);
}

console.log(
  `Smoke proof: ${first.model_id} -> ${second.model_id} applied before the next ${nextUsage.provider} call.`
);
console.log(`Trace: ${tracePath}`);
