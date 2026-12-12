/**
 * Summarize Harbor runs/ for Configurations A, B, and Best.
 *
 * A trial is a directory that contains result.json with task_name.
 * Tokens come from a routed JSONL trace when it has usage rows, otherwise
 * from agent/trajectory.json (metrics.extra keeps reasoning and cache writes),
 * otherwise from pi.txt events, otherwise from result.json agent_result.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { referenceCostUsd } from "../plugin/pricing.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export const CONFIGS = ["A", "B", "Best"];

export const PINNED_MODEL = {
  A: "google/gemini-4-hydrogen",
  B: "nvidia/nemotron-3.5-lightning-30b-a3b",
  Best: null,
};

export const MODEL_IDS = [
  "google/gemini-4-hydrogen",
  "google/gemini-3.8-flash",
  "nvidia/nemotron-3.5-lightning-30b-a3b",
];

const TASK_BULLET = /^\s*-\s+`?([A-Za-z0-9_./:-]+)`?\s*$/;

export function loadHeldout(markdown) {
  const tasks = [];
  let dataset = null;
  for (const line of markdown.split(/\r?\n/)) {
    const datasetMatch = line.match(/Dataset:\s*`([^`]+)`/);
    if (datasetMatch) dataset = datasetMatch[1];
    const taskMatch = line.match(TASK_BULLET);
    if (taskMatch) tasks.push(taskMatch[1]);
  }
  return { dataset, tasks };
}

export function canonicalModel(name, fallback = null) {
  const text = String(name ?? "");
  if (text.includes("gemini-4-hydrogen")) return "google/gemini-4-hydrogen";
  if (text.includes("gemini-3.8-flash")) return "google/gemini-3.8-flash";
  if (text.includes("nemotron")) return "nvidia/nemotron-3.5-lightning-30b-a3b";
  return fallback;
}

function num(value) {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function emptyTotals() {
  return {
    input: 0,
    cached: 0,
    output: 0,
    reasoning: 0,
    cacheWrite: 0,
    switches: 0,
    turns: 0,
    mix: Object.fromEntries(MODEL_IDS.map((id) => [id, 0])),
    referenceUsd: 0,
    uncachedInputUsd: 0,
    cachedReadUsd: 0,
    cacheWriteUsd: 0,
    outputUsd: 0,
    configurationAUsd: 0,
  };
}

function cacheSplitCost(model, tokens, writeTokens) {
  if (!model) {
    return { uncachedInputUsd: 0, cachedReadUsd: 0, cacheWriteUsd: 0, outputUsd: 0 };
  }
  const inputRate = model.input_per_mtok_usd / 1_000_000;
  const outputRate = model.output_per_mtok_usd / 1_000_000;
  const cached = Math.max(0, tokens.cached_tokens ?? 0);
  const input = Math.max(num(tokens.input_tokens), cached);
  const uncached = input - cached;
  const write = Math.max(0, writeTokens ?? 0);
  return {
    uncachedInputUsd: uncached * inputRate,
    cachedReadUsd: cached * inputRate * model.cache_read_multiplier,
    cacheWriteUsd: write * inputRate * model.cache_write_multiplier,
    outputUsd: num(tokens.output_tokens) * outputRate,
  };
}

function addTurn(totals, turn, policy) {
  const model = policy.models.find((item) => item.id === turn.model);
  const hydrogen = policy.models.find((item) => item.id === PINNED_MODEL.A);
  const tokens = {
    input_tokens: turn.input,
    cached_tokens: turn.cached,
    output_tokens: turn.output + turn.reasoning,
  };
  const priced = model
    ? referenceCostUsd(model, tokens, { cache_write_tokens: turn.write })
    : { reference_usd: 0 };
  const split = cacheSplitCost(model, tokens, turn.write);
  const counterfactual = hydrogen
    ? referenceCostUsd(hydrogen, tokens, { cache_write_tokens: turn.write })
    : { reference_usd: 0 };
  totals.input += turn.input;
  totals.cached += turn.cached;
  totals.output += turn.output;
  totals.reasoning += turn.reasoning;
  totals.cacheWrite += turn.write;
  totals.referenceUsd += priced.reference_usd;
  totals.uncachedInputUsd += split.uncachedInputUsd;
  totals.cachedReadUsd += split.cachedReadUsd;
  totals.cacheWriteUsd += split.cacheWriteUsd;
  totals.outputUsd += split.outputUsd;
  totals.configurationAUsd += counterfactual.reference_usd;
  totals.turns += 1;
  if (MODEL_IDS.includes(turn.model)) totals.mix[turn.model] += 1;
}

function countSwitches(turns) {
  let switches = 0;
  let previous = null;
  for (const turn of turns) {
    if (!turn.model) continue;
    if (previous && previous !== turn.model) switches += 1;
    previous = turn.model;
  }
  return switches;
}

function turnsFromTrace(rows, fallback) {
  let model = fallback;
  const turns = [];
  for (const row of rows) {
    if (row?.event === "route" && row.model_id) model = canonicalModel(row.model_id, model);
    if (row?.event !== "usage" || row.usage?.field_drift) continue;
    const usage = row.usage ?? {};
    const reasoning = num(usage.thinking_tokens);
    turns.push({
      model: canonicalModel(model, fallback),
      input: num(usage.input_tokens),
      cached: num(usage.cached_tokens),
      output: Math.max(0, num(usage.output_tokens) - reasoning),
      reasoning,
      write: num(usage.cache_write_tokens),
    });
  }
  return turns.filter((turn) => turn.input > 0 || turn.output > 0 || turn.reasoning > 0);
}

function turnFromMetrics(metrics, modelName, fallback) {
  if (!metrics || typeof metrics !== "object") return null;
  const write = num(metrics.extra?.cache_write_tokens);
  const reasoning = num(metrics.extra?.reasoning_tokens);
  const prompt = num(metrics.prompt_tokens);
  const turn = {
    model: canonicalModel(modelName, fallback),
    input: Math.max(0, prompt - write),
    cached: num(metrics.cached_tokens),
    output: num(metrics.completion_tokens),
    reasoning,
    write,
  };
  if (turn.input === 0 && turn.output === 0 && turn.reasoning === 0 && turn.cached === 0) return null;
  return turn;
}

function turnsFromTrajectory(trajectory, fallback) {
  const steps = Array.isArray(trajectory?.steps) ? trajectory.steps : [];
  const turns = [];
  for (const step of steps) {
    if (step?.source !== "agent" || step?.is_copied_context === true) continue;
    const turn = turnFromMetrics(
      step.metrics,
      step.model_name || trajectory?.agent?.model_name,
      fallback
    );
    if (turn) turns.push(turn);
  }
  if (turns.length > 0) return turns;
  const finalMetrics = trajectory?.final_metrics;
  if (!finalMetrics) return [];
  const turn = turnFromMetrics(
    {
      prompt_tokens: finalMetrics.total_prompt_tokens,
      completion_tokens: finalMetrics.total_completion_tokens,
      cached_tokens: finalMetrics.total_cached_tokens,
      extra: finalMetrics.extra,
    },
    trajectory?.agent?.model_name,
    fallback
  );
  return turn ? [turn] : [];
}

function turnsFromPiText(text, fallback) {
  const turns = [];
  let model = fallback;
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("{")) continue;
    let event;
    try {
      event = JSON.parse(trimmed);
    } catch {
      continue;
    }
    if (event?.type === "model_change" && event.provider && event.modelId) {
      model = canonicalModel(`${event.provider}/${event.modelId}`, model);
    }
    const usage = event?.message?.usage ?? event?.usage;
    if (!usage || typeof usage !== "object") continue;
    const reasoning = num(usage.reasoning);
    const cacheRead = num(usage.cacheRead);
    const write = num(usage.cacheWrite);
    const input = num(usage.input) + cacheRead;
    if (input === 0 && num(usage.output) === 0 && reasoning === 0) continue;
    turns.push({
      model: canonicalModel(model, fallback),
      input,
      cached: cacheRead,
      output: num(usage.output),
      reasoning,
      write,
    });
  }
  return turns;
}

function turnsFromAgentResult(result, fallback) {
  const agent = result?.agent_result;
  if (!agent) return [];
  const input = num(agent.n_input_tokens);
  const cached = num(agent.n_cache_tokens);
  const output = num(agent.n_output_tokens);
  if (input === 0 && cached === 0 && output === 0) return [];
  const model = canonicalModel(
    agent.metadata?.model ??
      (result?.agent_info?.model_info
        ? `${result.agent_info.model_info.provider ?? ""}/${result.agent_info.model_info.name ?? ""}`
        : null),
    fallback
  );
  return [{ model, input, cached, output, reasoning: 0, write: 0 }];
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

function walk(dir, found = []) {
  if (!fs.existsSync(dir)) return found;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, found);
    else found.push(full);
  }
  return found;
}

function rewardOf(result) {
  const rewards = result?.verifier_result?.rewards;
  if (!rewards || typeof rewards !== "object") return null;
  if (typeof rewards.reward === "number") return rewards.reward;
  const values = Object.values(rewards).filter((value) => typeof value === "number");
  if (values.length === 0) return null;
  return Math.max(...values);
}

export function passedReward(reward) {
  return typeof reward === "number" && reward >= 1;
}

function taskMatches(result, trialDir, taskId) {
  const names = [result?.task_name, result?.trial_name, path.basename(trialDir), result?.source];
  return names.some((name) => typeof name === "string" && (name === taskId || name.includes(taskId)));
}

function collectTurns(trialDir, result, fallback) {
  const files = walk(trialDir);
  const traces = files.filter((file) => file.endsWith(".jsonl"));
  for (const file of traces) {
    const rows = fs
      .readFileSync(file, "utf8")
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => {
        try {
          return JSON.parse(line);
        } catch {
          return null;
        }
      })
      .filter(Boolean);
    if (!rows.some((row) => row?.event === "route" || row?.event === "usage")) continue;
    const turns = turnsFromTrace(rows, fallback);
    if (turns.length > 0) return turns;
  }
  const trajectoryFile = files.find((file) => path.basename(file) === "trajectory.json");
  if (trajectoryFile) {
    const turns = turnsFromTrajectory(readJson(trajectoryFile), fallback);
    if (turns.length > 0) return turns;
  }
  const piFile = files.find((file) => path.basename(file) === "pi.txt");
  if (piFile) {
    const turns = turnsFromPiText(fs.readFileSync(piFile, "utf8"), fallback);
    if (turns.length > 0) return turns;
  }
  return turnsFromAgentResult(result, fallback);
}

function durationSec(startIso, endIso) {
  if (!startIso || !endIso) return null;
  const start = Date.parse(startIso);
  const end = Date.parse(endIso);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return null;
  return (end - start) / 1000;
}

function median(values) {
  if (!Array.isArray(values) || values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function collectCallLatenciesMs(trialDir) {
  const files = walk(trialDir);
  const sessionFiles = files.filter(
    (file) => file.endsWith(".jsonl") && file.split(path.sep).includes("sessions")
  );
  const latencies = [];
  for (const file of sessionFiles) {
    for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/).filter(Boolean)) {
      try {
        const row = JSON.parse(line);
        if (
          row?.type === "message" &&
          row.message?.role === "assistant" &&
          row.timestamp &&
          typeof row.message.timestamp === "number"
        ) {
          const dt = Date.parse(row.timestamp) - row.message.timestamp;
          if (Number.isFinite(dt) && dt >= 0) latencies.push(dt);
        }
      } catch {
        // Ignore malformed JSONL rows.
      }
    }
  }
  if (latencies.length > 0) return latencies;

  const trajectoryFile = files.find((file) => path.basename(file) === "trajectory.json");
  if (trajectoryFile) {
    const trajectory = readJson(trajectoryFile);
    const steps = (Array.isArray(trajectory?.steps) ? trajectory.steps : []).filter(
      (step) => step?.timestamp
    );
    for (let i = 1; i < steps.length; i += 1) {
      if (steps[i].source !== "agent") continue;
      const dt = Date.parse(steps[i].timestamp) - Date.parse(steps[i - 1].timestamp);
      if (Number.isFinite(dt) && dt >= 0) latencies.push(dt);
    }
  }
  return latencies;
}

function finalize(totals) {
  const savings = totals.configurationAUsd - totals.referenceUsd;
  const percent = totals.configurationAUsd > 0 ? (savings / totals.configurationAUsd) * 100 : 0;
  const mix = {};
  for (const id of MODEL_IDS) {
    mix[id] = totals.turns > 0 ? (totals.mix[id] / totals.turns) * 100 : 0;
  }
  return {
    input: totals.input,
    cached: totals.cached,
    output: totals.output,
    reasoning: totals.reasoning,
    cacheWrite: totals.cacheWrite,
    switches: totals.switches,
    turns: totals.turns,
    mix,
    actualUsd: 0,
    referenceUsd: totals.referenceUsd,
    uncachedInputUsd: totals.uncachedInputUsd,
    cachedReadUsd: totals.cachedReadUsd,
    cacheWriteUsd: totals.cacheWriteUsd,
    outputUsd: totals.outputUsd,
    configurationAUsd: totals.configurationAUsd,
    savingsUsd: savings,
    savingsPercent: percent,
  };
}

function blankTask(taskId) {
  return {
    taskId,
    present: false,
    passed: false,
    reward: null,
    wallClockSec: null,
    agentWallClockSec: null,
    callLatenciesMs: [],
    medianCallLatencyMs: null,
    ...finalize(emptyTotals()),
  };
}

export function summarizeRuns({ runsDir, heldout, policy }) {
  const configs = {};
  for (const name of CONFIGS) {
    const configDir = path.join(runsDir, name);
    const trials = walk(configDir).filter((file) => path.basename(file) === "result.json");
    const tasks = heldout.tasks.map((taskId) => {
      const matches = [];
      for (const file of trials) {
        const result = readJson(file);
        if (!result || typeof result.task_name !== "string") continue;
        const trialDir = path.dirname(file);
        if (!taskMatches(result, trialDir, taskId)) continue;
        matches.push({ result, trialDir, mtime: fs.statSync(file).mtimeMs });
      }
      if (matches.length === 0) return blankTask(taskId);
      matches.sort((a, b) => passedReward(rewardOf(b.result)) - passedReward(rewardOf(a.result)) || b.mtime - a.mtime);
      const chosen = matches[0];
      const reward = rewardOf(chosen.result);
      const turns = collectTurns(chosen.trialDir, chosen.result, PINNED_MODEL[name]);
      const callLatenciesMs = collectCallLatenciesMs(chosen.trialDir);
      const totals = emptyTotals();
      for (const turn of turns) addTurn(totals, turn, policy);
      totals.switches = countSwitches(turns);
      return {
        taskId,
        present: true,
        passed: passedReward(reward),
        reward,
        trial: path.basename(chosen.trialDir),
        wallClockSec: durationSec(chosen.result?.started_at, chosen.result?.finished_at),
        agentWallClockSec: durationSec(
          chosen.result?.agent_execution?.started_at,
          chosen.result?.agent_execution?.finished_at
        ),
        callLatenciesMs,
        medianCallLatencyMs: median(callLatenciesMs),
        ...finalize(totals),
      };
    });
    const rolled = emptyTotals();
    const passedTotals = emptyTotals();
    const allLatenciesMs = [];
    let passed = 0;
    let totalWallClockSec = 0;
    let hasWallClock = false;
    for (const task of tasks) {
      if (task.passed) {
        passed += 1;
        passedTotals.referenceUsd += task.referenceUsd;
        passedTotals.uncachedInputUsd += task.uncachedInputUsd;
        passedTotals.cachedReadUsd += task.cachedReadUsd;
        passedTotals.cacheWriteUsd += task.cacheWriteUsd;
        passedTotals.outputUsd += task.outputUsd;
      }
      if (task.wallClockSec != null) {
        totalWallClockSec += task.wallClockSec;
        hasWallClock = true;
      }
      allLatenciesMs.push(...task.callLatenciesMs);
      rolled.input += task.input;
      rolled.cached += task.cached;
      rolled.output += task.output;
      rolled.reasoning += task.reasoning;
      rolled.cacheWrite += task.cacheWrite;
      rolled.switches += task.switches;
      rolled.turns += task.turns;
      rolled.referenceUsd += task.referenceUsd;
      rolled.uncachedInputUsd += task.uncachedInputUsd;
      rolled.cachedReadUsd += task.cachedReadUsd;
      rolled.cacheWriteUsd += task.cacheWriteUsd;
      rolled.outputUsd += task.outputUsd;
      rolled.configurationAUsd += task.configurationAUsd;
      for (const id of MODEL_IDS) rolled.mix[id] += task.mix[id] * task.turns / 100;
    }
    const costPerPassedTask =
      passed > 0
        ? {
            totalUsd: rolled.referenceUsd / passed,
            uncachedInputUsd: rolled.uncachedInputUsd / passed,
            cachedReadUsd: rolled.cachedReadUsd / passed,
            cacheWriteUsd: rolled.cacheWriteUsd / passed,
            outputUsd: rolled.outputUsd / passed,
            passedOnlyTotalUsd: passedTotals.referenceUsd / passed,
            passedOnlyUncachedInputUsd: passedTotals.uncachedInputUsd / passed,
            passedOnlyCachedReadUsd: passedTotals.cachedReadUsd / passed,
            passedOnlyCacheWriteUsd: passedTotals.cacheWriteUsd / passed,
            passedOnlyOutputUsd: passedTotals.outputUsd / passed,
          }
        : null;
    configs[name] = {
      name,
      pinnedModel: PINNED_MODEL[name],
      passed,
      total: heldout.tasks.length,
      passRate: `${passed} / ${heldout.tasks.length}`,
      totalWallClockSec: hasWallClock ? totalWallClockSec : null,
      medianCallLatencyMs: median(allLatenciesMs),
      costPerPassedTask,
      tasks,
      ...finalize(rolled),
    };
  }
  return { dataset: heldout.dataset, tasks: heldout.tasks, configs };
}

function money(value, digits = 6) {
  const sign = value < 0 ? "-" : "";
  return `${sign}$${Math.abs(value).toFixed(digits)}`;
}

function pct(value) {
  return `${value.toFixed(1)}%`;
}

function secText(value) {
  return typeof value === "number" && Number.isFinite(value) ? `${value.toFixed(1)}s` : "n/a";
}

function msText(value) {
  return typeof value === "number" && Number.isFinite(value) ? `${Math.round(value)}ms` : "n/a";
}

function mixText(mix) {
  return MODEL_IDS.map((id) => `${id.split("/")[1]} ${pct(mix[id])}`).join(", ");
}

export function formatReport(summary) {
  const lines = [];
  lines.push(`Dataset: ${summary.dataset ?? "(unset)"}`);
  lines.push(`Tasks: ${summary.tasks.length}`);
  lines.push("Actual spend is $0.00 on every free-tier run.");
  lines.push("Reference spend uses policy/routing-policy.json list prices. Reasoning tokens are billed as output. Reference savings vs Configuration A estimates pricing the same tokens on google/gemini-4-hydrogen.");
  lines.push("");
  for (const name of CONFIGS) {
    const config = summary.configs[name];
    lines.push(`## ${name}${config.pinnedModel ? ` (${config.pinnedModel} pinned)` : " (routed plugin)"}`);
    lines.push(`Pass rate: ${config.passRate}`);
    lines.push(
      `Tokens: input ${config.input}, cached ${config.cached}, output ${config.output}, reasoning ${config.reasoning}`
    );
    lines.push(`Model switches: ${config.switches}`);
    lines.push(`Model mix: ${mixText(config.mix)}`);
    lines.push(`Wall-clock time (sum of trials): ${secText(config.totalWallClockSec)}`);
    lines.push(`Median call latency: ${msText(config.medianCallLatencyMs)}`);
    lines.push(`Actual spend: $0.00`);
    lines.push(
      `Reference spend: ${money(config.referenceUsd)} (uncached input ${money(config.uncachedInputUsd)}, cached read ${money(config.cachedReadUsd)}, cache write ${money(config.cacheWriteUsd)}, output ${money(config.outputUsd)})`
    );
    if (config.costPerPassedTask) {
      const c = config.costPerPassedTask;
      lines.push(
        `Cache-split cost per passed task (all-trials / passed): ${money(c.totalUsd)} (uncached ${money(c.uncachedInputUsd)}, cached ${money(c.cachedReadUsd)}, write ${money(c.cacheWriteUsd)}, output ${money(c.outputUsd)})`
      );
      lines.push(
        `Cache-split cost per passed task (passed-only): ${money(c.passedOnlyTotalUsd)} (uncached ${money(c.passedOnlyUncachedInputUsd)}, cached ${money(c.passedOnlyCachedReadUsd)}, write ${money(c.passedOnlyCacheWriteUsd)}, output ${money(c.passedOnlyOutputUsd)})`
      );
    } else {
      lines.push(`Cache-split cost per passed task: N/A (0 passes)`);
    }
    lines.push(
      `Estimated reference savings vs Configuration A: ${money(config.savingsUsd)} (${pct(config.savingsPercent)})`
    );
    lines.push("");
    for (const task of config.tasks) {
      const status = task.present ? (task.passed ? "pass" : "fail") : "missing";
      lines.push(
        `- ${task.taskId}: ${status} | wall ${secText(task.wallClockSec)} (agent ${secText(task.agentWallClockSec)}) | median call ${msText(task.medianCallLatencyMs)} | in ${task.input} cached ${task.cached} out ${task.output} reasoning ${task.reasoning} | switches ${task.switches} | ${mixText(task.mix)} | actual $0.00 | reference ${money(task.referenceUsd)} (uncached ${money(task.uncachedInputUsd)}, cached ${money(task.cachedReadUsd)}, out ${money(task.outputUsd)}) | est. savings ${money(task.savingsUsd)} (${pct(task.savingsPercent)})`
      );
    }
    lines.push("");
  }
  return lines.join("\n");
}

function main() {
  const heldoutPath = path.join(ROOT, "HELDOUT.md");
  const policyPath = path.join(ROOT, "policy", "routing-policy.json");
  const runsDir = path.resolve(process.argv[2] ?? path.join(ROOT, "runs"));
  const heldout = loadHeldout(fs.readFileSync(heldoutPath, "utf8"));
  const policy = JSON.parse(fs.readFileSync(policyPath, "utf8"));
  const summary = summarizeRuns({ runsDir, heldout, policy });
  process.stdout.write(`${formatReport(summary)}\n`);
}

const invoked =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invoked) main();
