import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadPolicy } from "../policy/validator.mjs";
import { createHeuristicEngine } from "./engines/heuristic-engine.mjs";
import { createLlmJudgeEngine, parseJudgeAdvice } from "./engines/llm-judge-engine.mjs";
import {
  PI_HOOKS,
  applyDecision,
  buildReceipt,
  createExtension,
  createSessionState,
  noteTurnEnd,
  noteUsage,
  resolvePiModel,
  restoreSessionState,
  routeTurn,
  saveSessionState,
} from "./index.mjs";
import { enforcePolicy } from "./policy-enforcer.mjs";
import { compareStayVsSwitch, normalizeUsage, referenceCostUsd } from "./pricing.mjs";
import { planProviderGuardrail } from "./resilience.mjs";
import { spawnFreshSubtask, writeSubtaskSpec } from "./subtask.mjs";
import { createTracer, formatReceipt } from "./tracer.mjs";

const policy = loadPolicy(path.resolve("policy/routing-policy.json"));
const hydrogen = policy.models.find((model) => model.id === "google/gemini-4-hydrogen");
const flash = policy.models.find((model) => model.id === "google/gemini-3.8-flash");
const lightning = policy.models.find((model) => model.id === "nvidia/nemotron-3.5-lightning-30b-a3b");

function context(extra = {}) {
  return {
    env: {},
    files: [],
    runtimeOverride: null,
    currentModelId: flash.id,
    turnsSinceSwitch: 5,
    referenceSpendUsd: 0,
    prefixTokens: 0,
    deltaTokens: 0,
    outputTokens: 0,
    elapsedSec: 0,
    compacted: false,
    thinkingTokens: 0,
    ...extra,
  };
}

test("usage normalizer keeps Google and NVIDIA cache fields and flags drift", () => {
  const google = normalizeUsage(
    { usageMetadata: { promptTokenCount: 1200, candidatesTokenCount: 30, cachedContentTokenCount: 1000, thoughtsTokenCount: 12 } },
    "google"
  );
  assert.equal(google.field_drift, false);
  assert.equal(google.cached_tokens, 1000);
  assert.equal(google.thinking_tokens, 12);
  assert.equal(google.actual_usd, 0);

  const openaiOnGoogle = normalizeUsage(
    { usage: { prompt_tokens: 500, completion_tokens: 20, prompt_tokens_details: { cached_tokens: 400 } } },
    "google"
  );
  assert.equal(openaiOnGoogle.field_drift, false);
  assert.equal(openaiOnGoogle.cached_tokens, 400);
  assert.equal(openaiOnGoogle.observed_cache_field, "prompt_tokens_details.cached_tokens");

  const nvidia = normalizeUsage(
    { usage: { prompt_tokens: 800, completion_tokens: 40, prompt_tokens_details: { cached_tokens: 600 } } },
    "nvidia"
  );
  assert.equal(nvidia.field_drift, false);
  assert.equal(nvidia.cached_tokens, 600);

  const missing = normalizeUsage({ usage: { prompt_tokens: 800, completion_tokens: 10 } }, "nvidia");
  assert.equal(missing.field_drift, false);
  assert.equal(missing.cached_tokens, null);
  const unknown = normalizeUsage({ usage: { totalTokens: 10, cost: { total: 1 } } }, "google");
  assert.equal(unknown.field_drift, true);
  assert.equal(unknown.input_tokens, 0);
  const cost = referenceCostUsd(lightning, { ...missing, cached_tokens: missing.cached_tokens });
  assert.equal(cost.actual_usd, 0);
  assert.ok(Math.abs(cost.reference_usd - (800 * 0.05) / 1e6 - (10 * 0.2) / 1e6) < 1e-12);
});

test("Pi 1.10.0 usage fields count cache read and write without drift", () => {
  const usage = normalizeUsage(
    {
      usage: {
        input: 400,
        output: 25,
        cacheRead: 100,
        cacheWrite: 50,
        reasoning: 5,
        totalTokens: 580,
        cost: { total: 0.01 },
      },
    },
    "google"
  );
  assert.equal(usage.field_drift, false);
  assert.equal(usage.observed_cache_field, "cacheRead");
  assert.equal(usage.input_tokens, 500);
  assert.equal(usage.cached_tokens, 100);
  assert.equal(usage.cache_write_tokens, 50);
  assert.equal(usage.output_tokens, 30);
  assert.equal(usage.thinking_tokens, 5);
  assert.equal(usage.actual_usd, 0);
  const cost = referenceCostUsd(
    flash,
    usage,
    { cache_write_tokens: usage.cache_write_tokens }
  );
  const expected =
    (400 * 0.75) / 1e6 +
    (100 * 0.75 * 0.1) / 1e6 +
    (50 * 0.75) / 1e6 +
    (30 * 3.75) / 1e6;
  assert.equal(cost.actual_usd, 0);
  assert.ok(Math.abs(cost.reference_usd - expected) < 1e-12);
});

test("a clean read-only turn steps down to lightning on the next Pi process", async () => {
  const first = createSessionState(policy);
  first.currentModelId = flash.id;
  first.effort = "medium";
  const usage = noteUsage(first, policy, {
    usage: { input: 200, output: 10, cacheRead: 0, cacheWrite: 0, reasoning: 0 },
  });
  assert.equal(usage.field_drift, false);
  assert.ok(usage.input_tokens > 0);
  assert.equal(usage.actual_usd, 0);
  assert.ok(first.referenceUsd > 0);
  noteTurnEnd(first);
  assert.equal(first.signals.readOnly, true);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "routed-state-"));
  const file = path.join(dir, "session-state.json");
  saveSessionState(file, first);
  const second = restoreSessionState(createSessionState(policy), JSON.parse(fs.readFileSync(file, "utf8")));
  fs.rmSync(dir, { recursive: true, force: true });

  const outcome = await routeTurn({
    policy,
    engine: createHeuristicEngine(),
    state: second,
    context: { env: {}, files: [], prompt: "Reply with the single word done.", elapsedSec: 1 },
  });
  assert.equal(outcome.decision.model_id, lightning.id);
  assert.equal(outcome.decision.blocked, false);
  assert.equal(outcome.decision.adjustments.includes("no_switch"), false);
  applyDecision(second, outcome.decision);
  const nvidia = noteUsage(second, policy, {
    usage: { input: 180, output: 4, cacheRead: 0, cacheWrite: 0, reasoning: 0 },
  });
  assert.equal(nvidia.field_drift, false);
  assert.ok(nvidia.input_tokens > 0);
  assert.equal(nvidia.actual_usd, 0);
  assert.ok(second.referenceUsd > first.referenceUsd);
});

test("reference cost matches the published cards and actual spend stays 0", () => {
  const cost = referenceCostUsd(hydrogen, { input_tokens: 1000, cached_tokens: 0, output_tokens: 100 });
  assert.equal(cost.actual_usd, 0);
  assert.ok(Math.abs(cost.reference_usd - 0.00225) < 1e-12);
});

test("warm-cache switch penalty and compaction reset", () => {
  const warm = compareStayVsSwitch({
    fromModel: hydrogen,
    toModel: flash,
    prefixTokens: 1_000_000,
    elapsedSec: 10,
    thinkingTokens: 250,
  });
  assert.equal(warm.cacheWarm, true);
  assert.ok(Math.abs(warm.stayCostUsd - 0.075) < 1e-12);
  assert.ok(Math.abs(warm.switchCostUsd - 0.75) < 1e-12);
  assert.ok(warm.penaltyUsd > 0.02);
  assert.equal(warm.droppedThinkingTokens, 250);

  const reset = compareStayVsSwitch({
    fromModel: hydrogen,
    toModel: lightning,
    prefixTokens: 1_000_000,
    elapsedSec: 10,
    compacted: true,
    thinkingTokens: 80,
  });
  assert.equal(reset.cacheWarm, false);
  assert.equal(reset.cacheReset, true);
  assert.equal(reset.droppedThinkingTokens, 80);
  assert.ok(reset.switchCostUsd < reset.stayCostUsd);
});

test("heuristic scores features and does not apply path floors", () => {
  const source = fs.readFileSync(new URL("./engines/heuristic-engine.mjs", import.meta.url), "utf8");
  const judge = fs.readFileSync(new URL("./engines/llm-judge-engine.mjs", import.meta.url), "utf8");
  assert.equal(source.includes("path_floors"), false);
  assert.equal(source.includes("matchPathFloor"), false);
  assert.equal(judge.includes("matchPathFloor"), false);

  const engine = createHeuristicEngine();
  return engine
    .propose({
      policy,
      currentModelId: flash.id,
      signals: { readOnly: true, consecutiveCleanTurns: 0, consecutiveFailures: 0, repeatedRegionEdits: 0, stalledTurns: 0 },
    })
    .then((proposal) => {
      assert.equal(proposal.model, lightning.id);
      assert.equal(proposal.effort, "low");
    });
});

test("enforcer raises a payments proposal to tier 3 after the engine runs", () => {
  const decision = enforcePolicy({
    policy,
    proposal: { model: lightning.id, effort: "low", confidence: 0.4 },
    context: context({ files: ["src/payments/checkout.ts"], currentModelId: lightning.id }),
  });
  assert.equal(decision.model_id, hydrogen.id);
  assert.equal(decision.effort, "high");
  assert.ok(decision.adjustments.includes("path_floor"));
  assert.equal(decision.blocked, false);
});

test("enforcer blocks a voluntary switch that blows the warm cache", () => {
  const decision = enforcePolicy({
    policy,
    proposal: { model: flash.id, effort: "medium", confidence: 0.5 },
    context: context({
      currentModelId: hydrogen.id,
      prefixTokens: 1_000_000,
      elapsedSec: 5,
      thinkingTokens: 40,
    }),
  });
  assert.equal(decision.model_id, hydrogen.id);
  assert.ok(decision.adjustments.includes("no_switch"));
  assert.equal(decision.economics.droppedThinkingTokens, 0);
});

test("latency ceiling and hard stop", () => {
  const slow = structuredClone(policy);
  slow.models.find((model) => model.tier === 3).expected_p95_latency_ms = 9000;
  slow.models.find((model) => model.tier === 2).expected_p95_latency_ms = 8000;
  const capped = enforcePolicy({
    policy: slow,
    proposal: { model: hydrogen.id, effort: "high", confidence: 0.9 },
    context: context({ currentModelId: hydrogen.id }),
  });
  assert.equal(capped.model_id, lightning.id);
  assert.ok(capped.adjustments.includes("latency_ceiling"));

  const stopped = enforcePolicy({
    policy,
    proposal: { model: flash.id, effort: "medium", confidence: 0.5 },
    context: context({ referenceSpendUsd: 3.5 }),
  });
  assert.equal(stopped.blocked, true);
  assert.equal(stopped.block_reason, "budget_hard_stop");
});

test("llm judge treats classifier JSON as untrusted advice", async () => {
  const accepted = parseJudgeAdvice(
    '```json\n{"model":"nvidia/nemotron-3.5-lightning-30b-a3b","effort":"low","confidence":0.42}\n```',
    policy
  );
  assert.equal(accepted.ok, true);
  assert.equal(parseJudgeAdvice("not json", policy).ok, false);
  assert.equal(
    parseJudgeAdvice('{"model":"openai/gpt-4.1-mini","effort":"low","confidence":0.2}', policy).reason,
    "unknown_model"
  );

  const engine = createLlmJudgeEngine({
    complete: async () => '{"model":"google/gemini-4-hydrogen","effort":"high","confidence":2}',
  });
  const fallback = await engine.propose({
    policy,
    currentModelId: flash.id,
    signals: { consecutiveFailures: 2, repeatedRegionEdits: 0, stalledTurns: 0 },
  });
  assert.equal(fallback.source, "heuristic-fallback");
  assert.equal(fallback.reject_reason, "bad_confidence");
  assert.equal(fallback.model, hydrogen.id);
});

test("429 backs off, 503 fails over to the other provider, 413 requests a fresh sub-task", () => {
  const limited = planProviderGuardrail({ status: 429, attempt: 1, policy, currentModelId: hydrogen.id });
  assert.equal(limited.action, "backoff_failover");
  assert.equal(limited.backoffMs, 1000);
  assert.equal(limited.modelId, lightning.id);

  const down = planProviderGuardrail({ status: 503, attempt: 0, policy, currentModelId: lightning.id });
  assert.equal(down.action, "failover");
  assert.equal(policy.models.find((model) => model.id === down.modelId).provider, "google");

  const tooBig = planProviderGuardrail({ status: 413, attempt: 0, policy, currentModelId: flash.id });
  assert.equal(tooBig.action, "fresh_subtask");
});

test("fresh sub-task starts with an empty context and a live kill switch", async () => {
  const spec = writeSubtaskSpec({ goal: "Split the oversized prompt.", files: ["src/app.ts"] });
  assert.match(spec.spec, /Split the oversized prompt/);
  const spawned = await spawnFreshSubtask(spec, {
    policy,
    env: { ROUTED_HARNESS_ENABLED: "false" },
    runtimeOverride: null,
    run: async (task) => task,
  });
  assert.deepEqual(spawned.task.messages, []);
  assert.equal(spawned.task.parent_messages, "excluded");
  assert.equal(spawned.task.kill_switch.routing_enabled, false);
  assert.equal(spawned.task.kill_switch.fallback_model_id, hydrogen.id);
});

test("kill switch skips the engine and /route off is read on the next decision", async () => {
  let calls = 0;
  const engine = {
    id: "boom",
    async propose() {
      calls += 1;
      throw new Error("engine should not run while the kill switch is off");
    },
  };
  const state = createSessionState(policy);
  const outcome = await routeTurn({
    policy,
    engine,
    state,
    context: { env: { ROUTED_HARNESS_ENABLED: "false" }, files: ["auth/jwt.py"], prompt: "fix login" },
  });
  assert.equal(calls, 0);
  assert.equal(outcome.decision.model_id, hydrogen.id);
  assert.equal(outcome.decision.effort, "high");
  assert.equal(outcome.decision.routing_enabled, false);

  const notices = [];
  const hooks = {};
  const commands = {};
  const tracer = createTracer({ memoryOnly: true });
  const pi = {
    on(name, handler) {
      hooks[name] = handler;
    },
    registerCommand(name, options) {
      commands[name] = options;
    },
    async setModel() {
      return true;
    },
    setThinkingLevel() {},
    appendEntry() {},
  };
  const live = createSessionState(policy);
  createExtension({
    policy,
    env: {},
    engine,
    state: live,
    tracer,
  })(pi);
  assert.deepEqual(Object.keys(hooks).sort(), [...PI_HOOKS].sort());
  await commands.route.handler("off", { ui: { notify(message) { notices.push(message); } } });
  assert.equal(live.runtimeOverride, false);
  assert.match(notices[0], /kill switch is off/i);
  await hooks.before_agent_start({ prompt: "next" }, {
    ui: { notify() {} },
    modelRegistry: {
      find() {
        return { id: "gemini-4-hydrogen", provider: "google" };
      },
    },
  });
  assert.equal(calls, 0);
  assert.equal(live.currentModelId, hydrogen.id);
  const route = tracer.events.find((event) => event.event === "route");
  assert.ok(route);
  assert.equal(route.actual_usd, 0);
  assert.equal(typeof route.reference_usd, "number");
  assert.ok(Array.isArray(route.rationale));
  assert.deepEqual(route.policy_overrides, ["kill_switch"]);
  assert.equal(route.model_applied, true);
  assert.equal(route.input_tokens, 0);
});

test("receipt compares $0 actual spend with Configuration A reference spend", () => {
  const state = createSessionState(policy);
  state.currentModelId = hydrogen.id;
  const usage = noteUsage(
    state,
    policy,
    { usageMetadata: { promptTokenCount: 1000, candidatesTokenCount: 100, cachedContentTokenCount: 0, thoughtsTokenCount: 0 } }
  );
  assert.equal(usage.field_drift, false);
  noteTurnEnd(state);
  const receipt = buildReceipt(policy, state);
  assert.equal(receipt.actualUsd, 0);
  assert.ok(Math.abs(receipt.referenceUsd - 0.00225) < 1e-12);
  assert.ok(Math.abs(receipt.configurationAUsd - 0.00225) < 1e-12);
  const text = formatReceipt(receipt);
  assert.match(text, /Actual spend: \$0\.00000000/);
  assert.match(text, /Configuration A reference estimate \(google\/gemini-4-hydrogen\)/);
  assert.match(text, /Estimated reference savings vs Configuration A: \$0\.00000000/);

  const switched = createSessionState(policy);
  switched.currentModelId = hydrogen.id;
  switched.thinkingTokens = 15;
  applyDecision(switched, { blocked: false, model_id: lightning.id, effort: "low", economics: { droppedThinkingTokens: 15 } });
  assert.equal(switched.droppedThinkingTokens, 15);
  assert.equal(switched.switches, 1);
});

test("tracer appends one JSON object per line", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "routed-traces-"));
  const tracer = createTracer({ dir, file: "routing.jsonl" });
  tracer.write({ event: "route", actual_usd: 0, reference_usd: 0.00225 });
  const lines = fs.readFileSync(tracer.path, "utf8").trim().split(/\n/);
  assert.equal(lines.length, 1);
  assert.equal(JSON.parse(lines[0]).event, "route");
  fs.rmSync(dir, { recursive: true, force: true });
});

test("Pi model lookup uses provider plus api model id", () => {
  const found = resolvePiModel(
    { modelRegistry: { find(provider, id) { return { provider, id }; } } },
    hydrogen
  );
  assert.equal(found.provider, "google");
  assert.equal(found.id, "gemini-4-hydrogen");
});

test("mid-turn 429 immediately puts Google in daily cooldown, fails over to NVIDIA, and queues continuation", async () => {
  let clock = 1_700_000_000_000;
  const hooks = {};
  const setModels = [];
  const followUps = [];
  const tracer = createTracer({ memoryOnly: true });
  const pi = {
    on(name, handler) {
      hooks[name] = handler;
    },
    registerCommand() {},
    async setModel(model) {
      setModels.push(model);
      return true;
    },
    setThinkingLevel() {},
    appendEntry() {},
    sendUserMessage(content, options) {
      followUps.push({ content, options });
    },
  };
  const state = createSessionState(policy, clock);
  state.currentModelId = flash.id;
  state.effort = "medium";
  createExtension({
    policy,
    env: {},
    state,
    tracer,
    now: () => clock,
  })(pi);

  const ctx = {
    ui: { notify() {} },
    modelRegistry: {
      find(provider, id) {
        return { provider, id };
      },
    },
  };
  const errorMsg = {
    role: "assistant",
    stopReason: "error",
    timestamp: clock,
    errorMessage:
      "Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_requests, limit: 20, model: gemini-3.8-flash, description: Generate content requests per day limit exceeded on Free Tier. Please retry in 19h51m39s.",
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0 },
  };

  await hooks.after_provider_response({ status: 429 });
  await hooks.message_end({ message: errorMsg }, ctx);
  await hooks.turn_end({ message: errorMsg }, ctx);

  assert.equal(state.currentModelId, lightning.id);
  assert.equal(state.switches, 1);
  assert.equal(setModels.length, 1);
  assert.equal(setModels[0].provider, "nvidia");
  assert.equal(setModels[0].id, lightning.api_model);
  assert.ok(state.cooldownUntil[flash.id] >= clock + 24 * 60 * 60 * 1000);
  assert.equal(followUps.length, 1);
  assert.equal(followUps[0].options?.deliverAs, "followUp");
  assert.ok(tracer.events.some((event) => event.event === "provider_failover" && event.status === 429));
  assert.ok(
    tracer.events.some(
      (event) => event.event === "route" && event.model_id === lightning.id && event.model_applied === true
    )
  );
  assert.ok(tracer.events.some((event) => event.event === "failover_continuation"));

  // Next turn struggle must not bounce back to the cooled-down Flash model.
  clock += 5000;
  state.turnsSinceSwitch = 3;
  state.signals.consecutiveFailures = 2;
  await hooks.turn_start({ turnIndex: 1 }, ctx);
  assert.notEqual(state.currentModelId, flash.id);
});

test("mid-turn 503 immediately fails over to NVIDIA without waiting for before_agent_start", async () => {
  const clock = 1_700_000_000_000;
  const hooks = {};
  const setModels = [];
  const tracer = createTracer({ memoryOnly: true });
  const pi = {
    on(name, handler) {
      hooks[name] = handler;
    },
    registerCommand() {},
    async setModel(model) {
      setModels.push(model);
      return true;
    },
    setThinkingLevel() {},
    appendEntry() {},
    sendUserMessage() {},
  };
  const state = createSessionState(policy, clock);
  state.currentModelId = flash.id;
  state.effort = "medium";
  createExtension({ policy, env: {}, state, tracer, now: () => clock })(pi);

  const ctx = {
    ui: { notify() {} },
    modelRegistry: { find(provider, id) { return { provider, id }; } },
  };
  await hooks.after_provider_response({ status: 503 });
  await hooks.turn_end(
    { message: { role: "assistant", stopReason: "error", timestamp: clock, errorMessage: "503 Service Unavailable" } },
    ctx
  );

  assert.equal(state.currentModelId, lightning.id);
  assert.equal(setModels.length, 1);
  assert.equal(setModels[0].provider, "nvidia");
  assert.ok(state.cooldownUntil[flash.id] >= clock + 60_000);
});

test("default NVIDIA entry escalates to Flash mid-session on consecutive failures and steps back down when clean", async () => {
  const clock = 1_700_000_000_000;
  const hooks = {};
  const setModels = [];
  const tracer = createTracer({ memoryOnly: true });
  const pi = {
    on(name, handler) {
      hooks[name] = handler;
    },
    registerCommand() {},
    async setModel(model) {
      setModels.push(model);
      return true;
    },
    setThinkingLevel() {},
    appendEntry() {},
  };
  const state = createSessionState(policy, clock);
  assert.equal(state.currentModelId, lightning.id);
  state.prefixTokens = 30_000;
  createExtension({ policy, env: {}, state, tracer, now: () => clock })(pi);

  const ctx = {
    ui: { notify() {} },
    modelRegistry: { find(provider, id) { return { provider, id }; } },
  };

  await hooks.before_agent_start({ prompt: "Fix failing tests" }, ctx);
  assert.equal(state.currentModelId, lightning.id);

  // Two failing bash test runs trigger step-up on turn_start despite warm 30k prefix.
  await hooks.tool_execution_end({ toolName: "bash", result: { details: { exitCode: 1 } } });
  await hooks.turn_end({}, ctx);
  await hooks.tool_execution_end({ toolName: "bash", result: { details: { exitCode: 1 } } });
  await hooks.turn_end({}, ctx);
  await hooks.turn_start({ turnIndex: 2 }, ctx);

  assert.equal(state.currentModelId, flash.id);
  assert.equal(state.switches, 1);

  // Two clean read-only turns satisfy cooldown and step back down to NVIDIA.
  await hooks.turn_end({}, ctx);
  await hooks.turn_end({}, ctx);
  await hooks.turn_start({ turnIndex: 4 }, ctx);

  assert.equal(state.currentModelId, lightning.id);
  assert.equal(state.switches, 2);
});
