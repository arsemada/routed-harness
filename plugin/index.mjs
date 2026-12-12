import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadPolicy, resolveKillSwitch } from "../policy/validator.mjs";
import { createHeuristicEngine } from "./engines/heuristic-engine.mjs";
import { createLlmJudgeEngine } from "./engines/llm-judge-engine.mjs";
import { enforcePolicy, explainDecision } from "./policy-enforcer.mjs";
import {
  configurationAReferenceUsd,
  modelById,
  normalizeUsage,
  referenceCostUsd,
} from "./pricing.mjs";
import { planProviderGuardrail } from "./resilience.mjs";
import { spawnFreshSubtask, writeSubtaskSpec } from "./subtask.mjs";
import { createTracer, formatReceipt } from "./tracer.mjs";

const POLICY_PATH = fileURLToPath(new URL("../policy/routing-policy.json", import.meta.url));

/** Hook names confirmed on @earendil-works/pi-coding-agent@1.10.0 ExtensionAPI.on. */
export const PI_HOOKS = [
  "session_start",
  "before_agent_start",
  "message_end",
  "turn_end",
  "tool_execution_end",
  "session_compact",
  "after_provider_response",
  "agent_end",
  "model_select",
];

const READ_TOOLS = new Set(["read", "grep", "find", "ls", "search"]);
const WRITE_TOOLS = new Set(["edit", "write"]);

export function createSessionState(policy, now = Date.now()) {
  return {
    currentModelId: policy.defaults.model_id,
    effort: policy.defaults.effort,
    turns: 0,
    turnsSinceSwitch: policy.no_switch.min_turns_between_switches,
    switches: 0,
    referenceUsd: 0,
    actualUsd: 0,
    inputTokens: 0,
    cachedTokens: 0,
    outputTokens: 0,
    droppedThinkingTokens: 0,
    cacheAnchorMs: now,
    compacted: false,
    prefixTokens: 0,
    thinkingTokens: 0,
    runtimeOverride: null,
    lastHttpStatus: null,
    httpAttempt: 0,
    lastDecision: null,
    turnWrote: false,
    turnFailed: false,
    turnRead: false,
    signals: {
      consecutiveFailures: 0,
      consecutiveCleanTurns: 0,
      repeatedRegionEdits: 0,
      stalledTurns: 0,
      readOnly: false,
      lastRegion: null,
    },
  };
}

export function selectEngine(env, options = {}) {
  const name = (env?.ROUTED_HARNESS_ENGINE ?? "heuristic").trim().toLowerCase();
  if (name === "llm-judge" || name === "llm_judge") {
    return options.llmJudge ?? createLlmJudgeEngine();
  }
  return options.heuristic ?? createHeuristicEngine();
}

export function resolvePiModel(ctx, policyModel) {
  const registry = ctx?.modelRegistry;
  if (!registry || !policyModel) return null;
  const ids = [policyModel.api_model, policyModel.id];
  if (typeof registry.find === "function") {
    for (const id of ids) {
      const found = registry.find(policyModel.provider, id);
      if (found) return found;
    }
  }
  const all = typeof registry.getAll === "function" ? registry.getAll() : registry.models;
  if (!Array.isArray(all)) return null;
  return all.find((model) => model.provider === policyModel.provider && ids.includes(model.id)) ?? null;
}

function loadDotEnv(env) {
  const file = fileURLToPath(new URL("../.env", import.meta.url));
  if (!fs.existsSync(file)) return env;
  const text = fs.readFileSync(file, "utf8");
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#") || !trimmed.includes("=")) continue;
    const idx = trimmed.indexOf("=");
    const key = trimmed.slice(0, idx).trim();
    let value = trimmed.slice(idx + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (key && env[key] == null) env[key] = value;
  }
  return env;
}

export async function routeTurn({ policy, engine, state, context }) {
  const guard = planProviderGuardrail({
    status: context.httpStatus,
    attempt: state.httpAttempt ?? 0,
    policy,
    currentModelId: state.currentModelId,
  });
  if (guard.action === "fresh_subtask") {
    const spec = writeSubtaskSpec({
      goal: context.prompt || "Continue the task in a smaller fresh context.",
      files: context.files ?? [],
      constraints: [
        "Parent conversation is excluded.",
        `The previous provider call returned HTTP ${context.httpStatus}.`,
      ],
      acceptance: ["The sub-task result stands alone without the parent transcript."],
    });
    const spawned = await spawnFreshSubtask(spec, {
      policy,
      env: context.env ?? {},
      runtimeOverride: state.runtimeOverride,
      run: async (task) => task,
    });
    return { kind: "subtask", guard, subtask: spawned.task, decision: state.lastDecision };
  }

  const kill = resolveKillSwitch(policy, context.env ?? {}, {
    runtimeOverride: state.runtimeOverride ?? null,
  });
  let proposal = null;
  if (kill.routing_enabled) {
    proposal = await engine.propose({
      policy,
      signals: state.signals,
      currentModelId: state.currentModelId,
      currentEffort: state.effort,
      env: context.env,
    });
    if (guard.modelId) {
      proposal = {
        ...proposal,
        model: guard.modelId,
        model_id: guard.modelId,
        source: `${proposal.source}+${guard.reason}`,
        reasons: [...(proposal.reasons ?? []), guard.reason],
      };
    }
  }
  const decision = enforcePolicy({
    policy,
    proposal,
    context: {
      ...context,
      runtimeOverride: state.runtimeOverride ?? null,
      currentModelId: state.currentModelId,
      turnsSinceSwitch: state.turnsSinceSwitch,
      referenceSpendUsd: state.referenceUsd,
      prefixTokens: state.prefixTokens,
      thinkingTokens: state.thinkingTokens,
      compacted: state.compacted,
    },
  });
  return { kind: "route", guard, decision };
}

export function applyDecision(state, decision, now = Date.now()) {
  if (!decision || decision.blocked) {
    state.lastDecision = decision;
    return state;
  }
  if (decision.model_id !== state.currentModelId) {
    state.droppedThinkingTokens += decision.economics?.droppedThinkingTokens ?? 0;
    state.switches += 1;
    state.turnsSinceSwitch = 0;
    state.prefixTokens = 0;
    state.compacted = false;
    state.cacheAnchorMs = now;
  }
  state.currentModelId = decision.model_id;
  state.effort = decision.effort;
  state.lastDecision = decision;
  return state;
}

export function noteTool(state, event) {
  const name = String(event?.toolName ?? event?.name ?? "");
  const failed = Boolean(event?.isError || event?.error || event?.result?.isError);
  const file = event?.args?.path ?? event?.args?.file_path ?? event?.input?.path ?? null;
  if (failed) {
    state.turnFailed = true;
    state.signals.consecutiveFailures += 1;
    state.signals.consecutiveCleanTurns = 0;
    return;
  }
  if (WRITE_TOOLS.has(name)) {
    state.turnWrote = true;
    if (file && file === state.signals.lastRegion) state.signals.repeatedRegionEdits += 1;
    else if (file) state.signals.repeatedRegionEdits = 1;
    if (file) state.signals.lastRegion = file;
    return;
  }
  if (READ_TOOLS.has(name)) state.turnRead = true;
}

export function noteTurnEnd(state) {
  state.turns += 1;
  state.turnsSinceSwitch += 1;
  if (state.turnFailed) {
    state.signals.stalledTurns += 1;
    state.signals.readOnly = false;
    state.signals.consecutiveCleanTurns = 0;
  } else if (state.turnWrote) {
    state.signals.stalledTurns = 0;
    state.signals.readOnly = false;
    state.signals.consecutiveFailures = 0;
    state.signals.consecutiveCleanTurns += 1;
  } else {
    state.signals.readOnly = true;
    state.signals.stalledTurns = 0;
    state.signals.consecutiveCleanTurns += 1;
  }
  state.turnWrote = false;
  state.turnFailed = false;
  state.turnRead = false;
}

export function noteUsage(state, policy, payload) {
  const model = modelById(policy, state.currentModelId);
  if (!model) return null;
  const usage = normalizeUsage(payload, model.provider);
  const recognized =
    !usage.field_drift ||
    usage.input_tokens > 0 ||
    usage.output_tokens > 0 ||
    usage.cached_tokens != null ||
    usage.cache_write_tokens > 0;
  if (!recognized) return usage;
  const cached = usage.cached_tokens ?? 0;
  const cost = referenceCostUsd(
    model,
    { ...usage, cached_tokens: cached },
    { cache_write_tokens: usage.cache_write_tokens ?? 0 }
  );
  state.inputTokens += usage.input_tokens;
  state.cachedTokens += cached;
  state.outputTokens += usage.output_tokens;
  state.thinkingTokens = usage.thinking_tokens;
  state.prefixTokens = usage.input_tokens;
  state.referenceUsd = Math.round((state.referenceUsd + cost.reference_usd) * 1e12) / 1e12;
  state.actualUsd = 0;
  state.compacted = false;
  state.cacheAnchorMs = Date.now();
  return usage;
}

export function sessionStateFile(env = {}) {
  if (env.ROUTED_HARNESS_STATE_FILE) return env.ROUTED_HARNESS_STATE_FILE;
  const dir = env.ROUTED_HARNESS_TRACE_DIR || "traces";
  return path.join(dir, "session-state.json");
}

export function saveSessionState(file, state) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(state)}\n`);
}

export function restoreSessionState(state, saved) {
  if (!saved || typeof saved !== "object") return state;
  const signals = { ...state.signals, ...(saved.signals && typeof saved.signals === "object" ? saved.signals : {}) };
  Object.assign(state, saved, { signals });
  return state;
}

function loadSessionState(state, env) {
  const file = sessionStateFile(env);
  if (!fs.existsSync(file)) return state;
  try {
    return restoreSessionState(state, JSON.parse(fs.readFileSync(file, "utf8")));
  } catch {
    return state;
  }
}

export function buildReceipt(policy, state) {
  return {
    actualUsd: 0,
    referenceUsd: state.referenceUsd,
    configurationAModelId: "google/gemini-4-hydrogen",
    configurationAUsd: configurationAReferenceUsd(policy, {
      input_tokens: state.inputTokens,
      cached_tokens: state.cachedTokens,
      output_tokens: state.outputTokens,
    }),
    turns: state.turns,
    switches: state.switches,
    droppedThinkingTokens: state.droppedThinkingTokens,
  };
}

function notify(ctx, message, type = "info") {
  ctx?.ui?.notify?.(message, type);
}

async function applyModel(pi, ctx, policyModel, effort) {
  const model = resolvePiModel(ctx, policyModel);
  if (!model) {
    return { ok: false, reason: "model_unresolved" };
  }
  try {
    const ok = await pi.setModel(model);
    if (ok === false) return { ok: false, reason: "model_auth_missing" };
  } catch (error) {
    return { ok: false, reason: "model_set_failed", message: error?.message ?? String(error) };
  }
  try {
    const level = policyModel.supports_thinking ? effort : "off";
    pi.setThinkingLevel(level);
  } catch {
    // Pi clamps thinking to the model. A rejected level must not crash the turn.
  }
  return { ok: true };
}

function commandParts(args, ctx) {
  if (args && typeof args === "object" && (args.ui || args.sessionManager || args.cwd)) {
    return { args: "", ctx: args };
  }
  return { args: String(args ?? ""), ctx };
}

function providerModel(model, contextWindow, maxTokens) {
  return {
    id: model.api_model,
    name: `${model.label} (${model.id})`,
    reasoning: model.supports_thinking,
    input: ["text"],
    cost: {
      input: model.input_per_mtok_usd,
      output: model.output_per_mtok_usd,
      cacheRead: model.input_per_mtok_usd * model.cache_read_multiplier,
      cacheWrite: model.input_per_mtok_usd * model.cache_write_multiplier,
    },
    contextWindow,
    maxTokens,
  };
}

/** Registers the free-tier pool on Pi 1.10.0 so setModel can resolve both providers. */
export function registerFreeTierProviders(pi, policy) {
  if (typeof pi.registerProvider !== "function") return;
  const google = policy.models.filter((model) => model.provider === "google");
  const nvidia = policy.models.filter((model) => model.provider === "nvidia");
  if (google.length > 0) {
    pi.registerProvider("google", {
      apiKey: "$GEMINI_API_KEY",
      api: "google-generative-ai",
      models: google.map((model) => providerModel(model, 1048576, 65536)),
    });
  }
  if (nvidia.length > 0) {
    pi.registerProvider("nvidia", {
      baseUrl: "https://integrate.api.nvidia.com/v1",
      apiKey: "$NVIDIA_API_KEY",
      api: "openai-completions",
      models: nvidia.map((model) => providerModel(model, 131072, 8192)),
    });
  }
}

export function createExtension(options = {}) {
  const policy = options.policy ?? loadPolicy(options.policyPath ?? POLICY_PATH);
  const env = options.env ?? loadDotEnv(process.env);
  const tracer =
    options.tracer ??
    createTracer({
      dir: env.ROUTED_HARNESS_TRACE_DIR || undefined,
      file: env.ROUTED_HARNESS_TRACE_FILE || undefined,
    });
  const engine = options.engine ?? selectEngine(env);
  const now = options.now ?? Date.now;
  const state = options.state ?? loadSessionState(createSessionState(policy, now()), env);
  const stateFile = options.stateFile ?? sessionStateFile(env);
  const persistEnabled = options.persistState ?? options.state == null;
  const persist = () => {
    if (!persistEnabled) return;
    try {
      saveSessionState(stateFile, state);
    } catch {
      // A full disk must not abort the coding agent.
    }
  };

  return function activate(pi) {
    registerFreeTierProviders(pi, policy);

    pi.on("session_start", async (_event, ctx) => {
      tracer.write({
        event: "plugin_loaded",
        policy_version: policy.policy_version,
        policy_name: policy.policy_name,
        providers: [...new Set(policy.models.map((model) => model.provider))],
      });
      const applied = await applyModel(
        pi,
        ctx,
        modelById(policy, state.currentModelId),
        state.effort
      );
      if (!applied.ok) {
        tracer.write({ event: applied.reason, model_id: state.currentModelId, message: applied.message });
        notify(ctx, `Routing left the model unchanged (${applied.reason}).`, "warning");
      }
    });

    pi.on("before_agent_start", async (event, ctx) => {
      const elapsedSec = Math.max(0, (now() - state.cacheAnchorMs) / 1000);
      const outcome = await routeTurn({
        policy,
        engine,
        state,
        context: {
          env,
          files: ctx?.files ?? [],
          prompt: event?.prompt ?? "",
          httpStatus: state.lastHttpStatus,
          elapsedSec,
          deltaTokens: 0,
          outputTokens: 0,
        },
      });
      state.lastHttpStatus = null;
      if (outcome.kind === "subtask") {
        tracer.write({ event: "fresh_subtask", spec: outcome.subtask.spec, kill_switch: outcome.subtask.kill_switch });
        pi.appendEntry?.("routed-harness-subtask", { spec: outcome.subtask.spec, messages: [] });
        notify(ctx, outcome.subtask.spec, "warning");
        return;
      }
      const decision = outcome.decision;
      applyDecision(state, decision, now());
      const applied = decision.blocked
        ? { ok: false, reason: decision.block_reason }
        : await applyModel(pi, ctx, decision.model, decision.effort);
      tracer.write({
        event: decision.blocked ? "budget_hard_stop" : "route",
        model_id: decision.model_id,
        effort: decision.effort,
        engine: decision.proposal?.source ?? null,
        rationale: decision.proposal?.reasons ?? [],
        confidence: decision.proposal?.confidence ?? null,
        policy_overrides: decision.adjustments,
        proposal: decision.proposal?.model_id ?? decision.proposal?.model ?? null,
        actual_usd: 0,
        reference_usd: state.referenceUsd,
        input_tokens: state.inputTokens,
        cached_tokens: state.cachedTokens,
        output_tokens: state.outputTokens,
        stay_cost_usd: decision.economics?.stayCostUsd ?? null,
        switch_cost_usd: decision.economics?.switchCostUsd ?? null,
        penalty_usd: decision.economics?.penaltyUsd ?? null,
        model_applied: applied.ok,
      });
      if (!applied.ok && !decision.blocked) {
        tracer.write({ event: applied.reason, model_id: decision.model_id, message: applied.message });
      }
      if (decision.blocked) {
        notify(ctx, explainDecision(decision), "error");
        return;
      }
      if (outcome.guard.backoffMs > 0) {
        tracer.write({ event: "backoff", backoff_ms: outcome.guard.backoffMs, reason: outcome.guard.reason });
      }
    });

    pi.on("message_end", async (event) => {
      const usage = noteUsage(state, policy, event?.message ?? event);
      if (!usage) return;
      tracer.write({
        event: usage.field_drift ? "usage_field_drift" : "usage",
        provider: modelById(policy, state.currentModelId)?.provider,
        usage,
        actual_usd: 0,
        reference_usd: state.referenceUsd,
      });
      if (!usage.field_drift) persist();
    });

    pi.on("tool_execution_end", async (event) => {
      noteTool(state, event);
    });

    pi.on("turn_end", async () => {
      noteTurnEnd(state);
      persist();
    });

    pi.on("session_compact", async () => {
      state.droppedThinkingTokens += state.thinkingTokens;
      state.thinkingTokens = 0;
      state.prefixTokens = 0;
      state.compacted = true;
      state.cacheAnchorMs = now();
      tracer.write({
        event: "cache_reset",
        reason: "compaction",
        dropped_thinking_tokens: state.droppedThinkingTokens,
      });
    });

    pi.on("after_provider_response", async (event) => {
      const status = event?.status;
      if (status === 429) state.httpAttempt += 1;
      else state.httpAttempt = 0;
      if (status === 429 || status === 413 || status === 503) {
        state.lastHttpStatus = status;
        tracer.write({ event: "provider_status", status });
      }
    });

    pi.on("model_select", async (event) => {
      const id = event?.model?.id ?? event?.modelId;
      if (typeof id === "string" && modelById(policy, id)) state.currentModelId = id;
    });

    pi.on("agent_end", async (_event, ctx) => {
      const receipt = buildReceipt(policy, state);
      const text = formatReceipt(receipt);
      tracer.write({ event: "receipt", ...receipt, text });
      persist();
      notify(ctx, text, "info");
      console.log(text);
    });

    pi.registerCommand("route", {
      description: "Explain the last route. /route on or /route off flips the kill switch.",
      handler: async (args, ctx) => {
        const parsed = commandParts(args, ctx);
        const text = parsed.args.trim().toLowerCase();
        if (text === "on" || text === "off") {
          state.runtimeOverride = text === "on";
          const decision = enforcePolicy({
            policy,
            proposal: null,
            context: {
              env,
              files: [],
              runtimeOverride: state.runtimeOverride,
              currentModelId: state.currentModelId,
              turnsSinceSwitch: state.turnsSinceSwitch,
              referenceSpendUsd: state.referenceUsd,
              prefixTokens: state.prefixTokens,
              thinkingTokens: state.thinkingTokens,
              compacted: state.compacted,
              elapsedSec: 0,
            },
          });
          state.lastDecision = decision;
          tracer.write({
            event: "kill_switch",
            routing_enabled: decision.routing_enabled,
            source: "runtime_command",
            model_id: decision.model_id,
          });
          notify(parsed.ctx, explainDecision(decision), text === "on" ? "info" : "warning");
          return;
        }
        notify(parsed.ctx, explainDecision(state.lastDecision), "info");
      },
    });
  };
}

export default function routedHarness(pi) {
  return createExtension()(pi);
}
