/** HTTP guardrails for the free-tier pool. Floors are applied later by the enforcer. */

function failoverModelId(policy, currentModelId) {
  const current = policy.models.find((model) => model.id === currentModelId);
  const others = policy.models.filter((model) => model.id !== currentModelId);
  const crossProvider = others.filter(
    (model) => !current || model.provider !== current.provider
  );
  const pool = crossProvider.length > 0 ? crossProvider : others;
  pool.sort((a, b) => a.input_per_mtok_usd - b.input_per_mtok_usd);
  return pool[0]?.id ?? null;
}

export function planProviderGuardrail({ status, attempt = 0, policy, currentModelId }) {
  if (status === 413) {
    return {
      action: "fresh_subtask",
      backoffMs: 0,
      modelId: null,
      reason: "payload_too_large",
    };
  }
  if (status === 429) {
    return {
      action: "backoff_failover",
      backoffMs: Math.min(8000, 500 * 2 ** attempt),
      modelId: failoverModelId(policy, currentModelId),
      reason: "rate_limited",
    };
  }
  if (status === 503) {
    return {
      action: "failover",
      backoffMs: 0,
      modelId: failoverModelId(policy, currentModelId),
      reason: "unavailable",
    };
  }
  return { action: "none", backoffMs: 0, modelId: null, reason: null };
}
