/** Reference-price meter. Free-tier calls bill $0; list prices stay on the reference meter. */

export const CONFIGURATION_A_MODEL_ID = "google/gemini-4-hydrogen";
export const ACTUAL_SPEND_USD = 0;

const MTOK = 1_000_000;

export function roundUsd(value) {
  return Math.round(value * 1e12) / 1e12;
}

export function modelById(policy, id) {
  return policy.models.find((model) => model.id === id) ?? null;
}

function asNumber(value) {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function hasOwn(obj, key) {
  return obj != null && Object.prototype.hasOwnProperty.call(obj, key);
}

function cachedFromOpenAiUsage(usage) {
  if (!usage || typeof usage !== "object") return null;
  const details = usage.prompt_tokens_details ?? usage.input_tokens_details;
  if (details && typeof details === "object" && hasOwn(details, "cached_tokens")) {
    return asNumber(details.cached_tokens);
  }
  return null;
}

/**
 * Normalizes provider usage into one shape.
 * A missing cache field is drift: cached_tokens stays null so the meter does not invent a discount.
 * A foreign cache field is still counted, and field_drift is set.
 *
 * @param {unknown} payload
 * @param {string} provider `google` reads cachedContentTokenCount; `nvidia` and `openai` read prompt_tokens_details.cached_tokens.
 */
export function normalizeUsage(payload, provider) {
  const root = payload && typeof payload === "object" ? payload : {};
  const nested = root.response && typeof root.response === "object" ? root.response : null;
  const usageMeta = root.usageMetadata ?? root.usage_metadata ?? nested?.usageMetadata ?? null;
  const usage = root.usage ?? nested?.usage ?? null;
  const family = String(provider ?? "").toLowerCase();
  const google = family === "google" || family === "gemini";

  let inputTokens = 0;
  let outputTokens = 0;
  let thinkingTokens = 0;
  let cachedTokens = null;
  let observedCacheField = null;
  let fieldDrift = false;

  if (google) {
    const meta = usageMeta && typeof usageMeta === "object" ? usageMeta : {};
    inputTokens = asNumber(meta.promptTokenCount);
    outputTokens = asNumber(meta.candidatesTokenCount);
    thinkingTokens = asNumber(meta.thoughtsTokenCount);
    if (hasOwn(meta, "cachedContentTokenCount")) {
      cachedTokens = asNumber(meta.cachedContentTokenCount);
      observedCacheField = "cachedContentTokenCount";
    } else {
      const foreign = cachedFromOpenAiUsage(usage);
      if (foreign != null) {
        cachedTokens = foreign;
        observedCacheField = "prompt_tokens_details.cached_tokens";
        inputTokens = inputTokens || asNumber(usage.prompt_tokens);
        outputTokens = outputTokens || asNumber(usage.completion_tokens);
      }
      fieldDrift = true;
    }
  } else {
    const bag = usage && typeof usage === "object" ? usage : {};
    inputTokens = asNumber(bag.prompt_tokens ?? bag.input_tokens);
    outputTokens = asNumber(bag.completion_tokens ?? bag.output_tokens);
    thinkingTokens = asNumber(
      bag.completion_tokens_details?.reasoning_tokens ?? bag.reasoning_tokens
    );
    const cached = cachedFromOpenAiUsage(bag);
    if (cached != null) {
      cachedTokens = cached;
      observedCacheField = "prompt_tokens_details.cached_tokens";
    } else if (usageMeta && hasOwn(usageMeta, "cachedContentTokenCount")) {
      cachedTokens = asNumber(usageMeta.cachedContentTokenCount);
      observedCacheField = "cachedContentTokenCount";
      inputTokens = inputTokens || asNumber(usageMeta.promptTokenCount);
      outputTokens = outputTokens || asNumber(usageMeta.candidatesTokenCount);
      thinkingTokens = thinkingTokens || asNumber(usageMeta.thoughtsTokenCount);
      fieldDrift = true;
    } else {
      fieldDrift = true;
    }
  }

  return {
    input_tokens: inputTokens,
    output_tokens: outputTokens,
    cached_tokens: cachedTokens,
    thinking_tokens: thinkingTokens,
    field_drift: fieldDrift,
    observed_cache_field: observedCacheField,
    actual_usd: ACTUAL_SPEND_USD,
  };
}

export function referenceCostUsd(model, tokens, options = {}) {
  const inputRate = model.input_per_mtok_usd / MTOK;
  const outputRate = model.output_per_mtok_usd / MTOK;
  const cached = Math.max(0, tokens.cached_tokens ?? 0);
  const input = Math.max(asNumber(tokens.input_tokens), cached);
  const uncached = input - cached;
  const writeTokens = Math.max(0, options.cache_write_tokens ?? 0);
  const referenceUsd = roundUsd(
    uncached * inputRate +
      cached * inputRate * model.cache_read_multiplier +
      writeTokens * inputRate * model.cache_write_multiplier +
      asNumber(tokens.output_tokens) * outputRate
  );
  return { reference_usd: referenceUsd, actual_usd: ACTUAL_SPEND_USD };
}

function priceSide(model, { prefixTokens, deltaTokens, outputTokens, mode }) {
  if (mode === "read") {
    return referenceCostUsd(model, {
      input_tokens: prefixTokens + deltaTokens,
      cached_tokens: prefixTokens,
      output_tokens: outputTokens,
    });
  }
  if (mode === "write") {
    return referenceCostUsd(
      model,
      { input_tokens: deltaTokens, cached_tokens: 0, output_tokens: outputTokens },
      { cache_write_tokens: prefixTokens }
    );
  }
  return referenceCostUsd(model, {
    input_tokens: prefixTokens + deltaTokens,
    cached_tokens: 0,
    output_tokens: outputTokens,
  });
}

/**
 * Stay keeps the current model's cache. Switch pays the destination write penalty
 * and, when the model id changes, drops thinking tokens that the next model will not see.
 */
export function compareStayVsSwitch({
  fromModel,
  toModel,
  prefixTokens = 0,
  deltaTokens = 0,
  outputTokens = 0,
  elapsedSec = 0,
  compacted = false,
  thinkingTokens = 0,
}) {
  const warm =
    !compacted && prefixTokens > 0 && elapsedSec < fromModel.cache_ttl_sec;
  const args = { prefixTokens, deltaTokens, outputTokens };
  const stay = priceSide(fromModel, { ...args, mode: warm ? "read" : "miss" });
  const switched =
    fromModel.id === toModel.id
      ? stay
      : priceSide(toModel, { ...args, mode: "write" });
  const penaltyUsd = roundUsd(switched.reference_usd - stay.reference_usd);
  const futureStay = priceSide(fromModel, { ...args, mode: "read" });
  const futureSwitch = priceSide(toModel, { ...args, mode: "read" });
  const savingsPerCallUsd = roundUsd(futureStay.reference_usd - futureSwitch.reference_usd);
  let paybackCalls = 0;
  if (penaltyUsd > 0) {
    paybackCalls =
      savingsPerCallUsd > 0 ? penaltyUsd / savingsPerCallUsd : Number.POSITIVE_INFINITY;
  }
  return {
    stayCostUsd: stay.reference_usd,
    switchCostUsd: switched.reference_usd,
    penaltyUsd,
    paybackCalls,
    savingsPerCallUsd,
    cacheWarm: warm,
    cacheReset: Boolean(compacted),
    droppedThinkingTokens: fromModel.id === toModel.id ? 0 : Math.max(0, thinkingTokens),
  };
}

export function configurationAReferenceUsd(policy, totals) {
  const model = modelById(policy, CONFIGURATION_A_MODEL_ID);
  if (!model) return 0;
  return referenceCostUsd(model, totals).reference_usd;
}
