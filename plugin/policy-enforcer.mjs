import { matchPathFloor, resolveKillSwitch } from "../policy/validator.mjs";
import { compareStayVsSwitch, modelById } from "./pricing.mjs";
import { isModelInCooldown } from "./resilience.mjs";

const EFFORT_RANK = { low: 0, medium: 1, high: 2 };

function proposalModelId(proposal) {
  return proposal?.model_id ?? proposal?.model ?? null;
}

function cheapest(models) {
  return [...models].sort(
    (a, b) => a.input_per_mtok_usd - b.input_per_mtok_usd || b.tier - a.tier
  )[0] ?? null;
}

function eligible(policy, minTier, maxLatency, cooldownUntil = null, now = Date.now()) {
  return policy.models.filter(
    (model) =>
      model.tier >= minTier &&
      (maxLatency == null || model.expected_p95_latency_ms <= maxLatency) &&
      (!cooldownUntil || !isModelInCooldown(cooldownUntil, model.id, now))
  );
}

function raiseEffort(effort, minEffort) {
  if (!minEffort) return effort;
  return EFFORT_RANK[minEffort] > EFFORT_RANK[effort] ? minEffort : effort;
}

/**
 * Applies path floors, latency ceilings, provider cooldowns, cost caps,
 * the kill switch, and no-switch rules after an engine has proposed a model.
 */
export function enforcePolicy({ policy, proposal, context }) {
  const env = context.env ?? {};
  const now = context.now ?? Date.now();
  const cooldownUntil = context.cooldownUntil ?? null;
  const failover = Boolean(context.failover);
  const kill = resolveKillSwitch(policy, env, {
    runtimeOverride: context.runtimeOverride ?? null,
  });
  const floor = matchPathFloor(policy, context.files ?? []);
  const adjustments = [];
  const current =
    modelById(policy, context.currentModelId) ?? modelById(policy, policy.defaults.model_id);

  if (!kill.routing_enabled) {
    const model = modelById(policy, kill.fallback_model_id);
    return finish(policy, {
      model,
      effort: kill.fallback_effort,
      current,
      context,
      floor,
      kill,
      adjustments: ["kill_switch"],
      proposal,
      blocked: false,
    });
  }

  let model =
    modelById(policy, proposalModelId(proposal)) ??
    modelById(policy, policy.defaults.model_id);
  let effort = policy.allowed_efforts.includes(proposal?.effort)
    ? proposal.effort
    : policy.defaults.effort;

  const maxLatency = policy.latency_target.max_p95_latency_ms;
  if (model.tier < floor.floor) {
    const raised =
      cheapest(eligible(policy, floor.floor, maxLatency, cooldownUntil, now)) ??
      cheapest(eligible(policy, floor.floor, null, cooldownUntil, now)) ??
      cheapest(eligible(policy, floor.floor, maxLatency)) ??
      cheapest(eligible(policy, floor.floor, null));
    if (raised) model = raised;
    adjustments.push("path_floor");
  }
  const minEffort = floor.min_effort;
  const raisedEffort = raiseEffort(effort, minEffort);
  if (raisedEffort !== effort) adjustments.push("min_effort");
  effort = raisedEffort;

  if (cooldownUntil && isModelInCooldown(cooldownUntil, model.id, now)) {
    const replacement =
      cheapest(eligible(policy, floor.floor, maxLatency, cooldownUntil, now)) ??
      cheapest(eligible(policy, 1, maxLatency, cooldownUntil, now)) ??
      cheapest(eligible(policy, 1, null, cooldownUntil, now));
    if (replacement && replacement.id !== model.id) {
      model = replacement;
      adjustments.push("provider_cooldown");
    }
  }

  if (model.expected_p95_latency_ms > maxLatency) {
    const faster =
      cheapest(eligible(policy, floor.floor, maxLatency, cooldownUntil, now)) ??
      cheapest(eligible(policy, floor.floor, maxLatency));
    if (faster) {
      model = faster;
      adjustments.push("latency_ceiling");
    } else {
      adjustments.push("latency_waived");
    }
  }

  const overBudget = (context.referenceSpendUsd ?? 0) >= policy.cost_ceiling.per_task_usd;
  if (overBudget) {
    const cheap =
      cheapest(eligible(policy, floor.floor, maxLatency, cooldownUntil, now)) ??
      cheapest(eligible(policy, floor.floor, null, cooldownUntil, now)) ??
      cheapest(eligible(policy, floor.floor, maxLatency)) ??
      cheapest(eligible(policy, floor.floor, null));
    if (cheap && current && current.tier >= floor.floor && cheap.tier < model.tier) {
      model = cheap;
      adjustments.push("cost_ceiling");
    }
    if (current && current.tier >= floor.floor && model.tier > current.tier) {
      model = current;
      adjustments.push("cost_ceiling");
    }
  }

  const currentCooledDown =
    Boolean(current && cooldownUntil && isModelInCooldown(cooldownUntil, current.id, now));
  const policyForced =
    failover ||
    currentCooledDown ||
    adjustments.some(
      (item) =>
        item === "path_floor" || item === "latency_ceiling" || item === "provider_cooldown"
    );

  if (current && model.id !== current.id && !policyForced) {
    const preview = economicsFor(current, model, context);
    const cooldown = (context.turnsSinceSwitch ?? 0) < policy.no_switch.min_turns_between_switches;
    const isStepUp = model.tier > current.tier;
    const costly =
      !isStepUp && preview.penaltyUsd > policy.no_switch.max_immediate_switch_penalty_usd;
    const slowPayback =
      !isStepUp && preview.paybackCalls > policy.no_switch.max_payback_calls;
    if ((cooldown || costly || slowPayback) && current.tier >= floor.floor) {
      model = current;
      adjustments.push("no_switch");
    }
  }

  if (model.supports_thinking === false && (!minEffort || EFFORT_RANK[effort] > EFFORT_RANK.low)) {
    if (!minEffort) effort = "low";
  }

  const hardStop =
    (context.referenceSpendUsd ?? 0) >= policy.cost_ceiling.hard_stop_usd;
  return finish(policy, {
    model,
    effort,
    current,
    context,
    floor,
    kill,
    adjustments,
    proposal,
    blocked: hardStop,
    blockReason: hardStop ? "budget_hard_stop" : null,
  });
}

function economicsFor(current, model, context) {
  return compareStayVsSwitch({
    fromModel: current,
    toModel: model,
    prefixTokens: context.prefixTokens ?? 0,
    deltaTokens: context.deltaTokens ?? 0,
    outputTokens: context.outputTokens ?? 0,
    elapsedSec: context.elapsedSec ?? 0,
    compacted: context.compacted ?? false,
    thinkingTokens: context.thinkingTokens ?? 0,
  });
}

function finish(policy, parts) {
  const economics = parts.current
    ? economicsFor(parts.current, parts.model, parts.context)
    : null;
  const soft =
    (parts.context.referenceSpendUsd ?? 0) >=
    policy.cost_ceiling.per_task_usd * policy.cost_ceiling.soft_warn_ratio;
  return {
    blocked: parts.blocked,
    block_reason: parts.blockReason,
    model_id: parts.model.id,
    model: parts.model,
    effort: parts.effort,
    adjustments: parts.adjustments,
    proposal: parts.proposal,
    floor: parts.floor,
    kill: parts.kill,
    routing_enabled: parts.kill.routing_enabled,
    economics,
    soft_warn: soft,
    referenceSpendUsd: parts.context.referenceSpendUsd ?? 0,
  };
}

export function explainDecision(decision) {
  if (!decision) {
    return "No routing decision yet. The next call still uses the policy default until a turn starts.";
  }
  const model = decision.model;
  const sentences = [];
  if (!decision.routing_enabled) {
    sentences.push(
      `The kill switch is off (${decision.kill.source}), so this call stays on ${model.label} (${model.id}) at ${decision.effort} effort.`
    );
  } else if (decision.blocked) {
    sentences.push(
      `The task hit the hard reference-spend stop, so no further routed call is allowed. The last selected model was ${model.label} (${model.id}).`
    );
  } else {
    sentences.push(
      `Next call uses ${model.label} (${model.id}) at ${decision.effort} effort.`
    );
  }
  if (decision.floor?.matched_rules?.length) {
    const rule = decision.floor.matched_rules[0];
    sentences.push(
      `Touched ${rule.file}, which matches ${rule.pattern}, so the floor is tier ${decision.floor.floor} at ${decision.floor.min_effort} effort.`
    );
  }
  if (decision.adjustments?.includes("provider_cooldown")) {
    sentences.push("A model in active provider cooldown was bypassed for an available endpoint.");
  }
  if (decision.adjustments?.includes("no_switch")) {
    sentences.push("A voluntary model switch was blocked because it would waste a warm prompt cache.");
  }
  if (decision.adjustments?.includes("latency_ceiling")) {
    sentences.push("A slower model was passed over because it misses the latency ceiling.");
  }
  if (decision.soft_warn) {
    sentences.push("Reference spend is inside the soft warning band.");
  }
  sentences.push(
    `Actual spend is $0. Reference spend so far is $${(decision.referenceSpendUsd ?? 0).toFixed(8)}.`
  );
  return sentences.join(" ");
}
