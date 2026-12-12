import fs from "node:fs";
import path from "node:path";
import { CONFIGURATION_A_MODEL_ID } from "./pricing.mjs";

export function createTracer(options = {}) {
  const dir = options.dir ?? path.resolve("traces");
  const file = options.file ?? "routing.jsonl";
  const events = [];
  return {
    events,
    path: path.join(dir, file),
    write(event) {
      const row = { ts: new Date().toISOString(), ...event };
      events.push(row);
      if (!options.memoryOnly) {
        fs.mkdirSync(dir, { recursive: true });
        fs.appendFileSync(path.join(dir, file), `${JSON.stringify(row)}\n`, "utf8");
      }
      return row;
    },
  };
}

function money(value) {
  return `$${(Number(value) || 0).toFixed(8)}`;
}

export function formatReceipt(summary) {
  return [
    "Routed Harness receipt",
    `Actual spend: ${money(summary.actualUsd)}`,
    `Reference spend: ${money(summary.referenceUsd)}`,
    `Configuration A reference estimate (${summary.configurationAModelId ?? CONFIGURATION_A_MODEL_ID}): ${money(summary.configurationAUsd)}`,
    `Estimated reference savings vs Configuration A: ${money((summary.configurationAUsd ?? 0) - (summary.referenceUsd ?? 0))}`,
    `Turns: ${summary.turns ?? 0}`,
    `Model switches: ${summary.switches ?? 0}`,
    `Dropped thinking tokens: ${summary.droppedThinkingTokens ?? 0}`,
  ].join("\n");
}
