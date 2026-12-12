/** HTTP guardrails and provider cooldown helpers for the free-tier pool. */

const DAILY_QUOTA_MS = 24 * 60 * 60 * 1000;
const TRANSIENT_429_MS = 2 * 60 * 1000;
const TRANSIENT_503_MS = 60 * 1000;

function errorText(message) {
  if (!message) return "";
  if (typeof message === "string") return message;
  const parts = [message.errorMessage, message.error, message.message];
  return parts
    .filter((value) => typeof value === "string" && value.length > 0)
    .join(" ");
}

export function isModelInCooldown(cooldownUntil, modelId, now = Date.now()) {
  if (!cooldownUntil || !modelId) return false;
  const until = cooldownUntil[modelId];
  return typeof until === "number" && Number.isFinite(until) && until > now;
}

export function isDailyQuotaError(message) {
  const text = errorText(message);
  if (!text) return false;
  return /generate_content_free_tier_requests|requests?\s+per\s+day|daily\s+(?:limit|quota)|limit:\s*20\b|retry\s+in\s+\d+h/i.test(
    text
  );
}

export function extractErrorStatus(message, fallbackStatus = null) {
  if (fallbackStatus === 429 || fallbackStatus === 503 || fallbackStatus === 413) {
    return fallbackStatus;
  }
  const text = errorText(message);
  if (!text && message?.stopReason !== "error") return null;
  if (
    /\b429\b|"code"\s*:\s*429|RESOURCE_EXHAUSTED|quota\s+exceeded|rate[- ]limit|too many requests/i.test(
      text
    )
  ) {
    return 429;
  }
  if (
    /\b503\b|"code"\s*:\s*503|service\s+unavailable|overloaded|UNAVAILABLE/i.test(text)
  ) {
    return 503;
  }
  if (/\b413\b|"code"\s*:\s*413|payload\s+too\s+large|request\s+too\s+large/i.test(text)) {
    return 413;
  }
  return null;
}

export function cooldownDurationMs(status, message) {
  if (status === 429) {
    return isDailyQuotaError(message) ? DAILY_QUOTA_MS : TRANSIENT_429_MS;
  }
  if (status === 503) {
    return TRANSIENT_503_MS;
  }
  return 0;
}

function failoverModelId(policy, currentModelId, cooldownUntil = {}, now = Date.now()) {
  const current = policy.models.find((model) => model.id === currentModelId);
  const others = policy.models.filter((model) => model.id !== currentModelId);
  const available = others.filter((model) => !isModelInCooldown(cooldownUntil, model.id, now));
  const candidates = available.length > 0 ? available : others;
  const crossProvider = candidates.filter(
    (model) => !current || model.provider !== current.provider
  );
  const pool = crossProvider.length > 0 ? crossProvider : candidates;
  pool.sort((a, b) => a.input_per_mtok_usd - b.input_per_mtok_usd);
  return pool[0]?.id ?? null;
}

export function planProviderGuardrail({
  status,
  attempt = 0,
  policy,
  currentModelId,
  cooldownUntil = {},
  now = Date.now(),
}) {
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
      modelId: failoverModelId(policy, currentModelId, cooldownUntil, now),
      reason: "rate_limited",
    };
  }
  if (status === 503) {
    return {
      action: "failover",
      backoffMs: 0,
      modelId: failoverModelId(policy, currentModelId, cooldownUntil, now),
      reason: "unavailable",
    };
  }
  return { action: "none", backoffMs: 0, modelId: null, reason: null };
}
