/** Feature/rule engine. It never reads path floors, latency caps, or cost caps. */

function cheapestAtTier(policy, tier) {
  const atTier = policy.models.filter((model) => model.tier === tier);
  const pool = atTier.length > 0 ? atTier : policy.models;
  return [...pool].sort((a, b) => a.input_per_mtok_usd - b.input_per_mtok_usd)[0];
}

const EFFORT_BY_TIER = { 1: "low", 2: "medium", 3: "high" };

export function createHeuristicEngine() {
  return {
    id: "heuristic",
    /**
     * @returns {Promise<{ model: string, model_id: string, effort: string, confidence: number, reasons: string[], source: string }>}
     */
    async propose({ policy, signals = {}, currentModelId }) {
      const current =
        policy.models.find((model) => model.id === currentModelId) ??
        policy.models.find((model) => model.id === policy.defaults.model_id);
      let tier = current?.tier ?? 2;
      const reasons = [];
      const failures = signals.consecutiveFailures ?? 0;
      const edits = signals.repeatedRegionEdits ?? 0;
      const stalled = signals.stalledTurns ?? 0;
      const clean = signals.consecutiveCleanTurns ?? 0;
      if (failures >= policy.step_up.consecutive_failures) reasons.push("consecutive failures");
      if (edits >= policy.step_up.repeated_region_edits) reasons.push("repeated edits in the same region");
      if (stalled >= policy.step_up.stalled_turns) reasons.push("stalled turns");
      const stepUp = reasons.length > 0;
      const stepDown =
        !stepUp &&
        (clean >= policy.step_down.consecutive_clean_turns ||
          (policy.step_down.allow_on_read_only && signals.readOnly));
      if (stepUp) tier += 1;
      else if (stepDown) {
        tier -= 1;
        reasons.push(
          clean >= policy.step_down.consecutive_clean_turns ? "clean streak" : "read-only turn"
        );
      }
      tier = Math.max(1, Math.min(3, tier));
      const model = cheapestAtTier(policy, tier) ?? current;
      const effort = EFFORT_BY_TIER[model.tier] ?? policy.defaults.effort;
      return {
        model: model.id,
        model_id: model.id,
        effort,
        confidence: stepUp ? 0.8 : 0.55,
        reasons,
        source: "heuristic",
      };
    },
  };
}
