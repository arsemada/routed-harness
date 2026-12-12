import { createHeuristicEngine } from "./heuristic-engine.mjs";

const JUDGE_URL = "https://integrate.api.nvidia.com/v1/chat/completions";
const JUDGE_MODEL = "nvidia/nemotron-3.5-lightning-30b-a3b";

function stripFences(text) {
  const trimmed = String(text ?? "").trim();
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  return fenced ? fenced[1].trim() : trimmed;
}

/**
 * Parses untrusted classifier text. Only { model, effort, confidence } is accepted,
 * and only when model and effort are inside the policy pool.
 */
export function parseJudgeAdvice(text, policy) {
  let parsed;
  try {
    parsed = JSON.parse(stripFences(text));
  } catch {
    return { ok: false, reason: "unparseable" };
  }
  if (parsed == null || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false, reason: "not_object" };
  }
  const modelId = typeof parsed.model === "string" ? parsed.model : "";
  if (!policy.models.some((model) => model.id === modelId)) {
    return { ok: false, reason: "unknown_model" };
  }
  if (!policy.allowed_efforts.includes(parsed.effort)) {
    return { ok: false, reason: "bad_effort" };
  }
  if (
    typeof parsed.confidence !== "number" ||
    !Number.isFinite(parsed.confidence) ||
    parsed.confidence < 0 ||
    parsed.confidence > 1
  ) {
    return { ok: false, reason: "bad_confidence" };
  }
  return {
    ok: true,
    value: {
      model: modelId,
      model_id: modelId,
      effort: parsed.effort,
      confidence: parsed.confidence,
      reasons: ["llm-judge"],
      source: "llm-judge",
    },
  };
}

async function defaultComplete(input) {
  const apiKey = input.env?.NVIDIA_API_KEY;
  if (!apiKey) return "";
  const fetchImpl = input.fetchImpl ?? globalThis.fetch;
  const response = await fetchImpl(JUDGE_URL, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model: JUDGE_MODEL,
      temperature: 0,
      messages: [
        {
          role: "system",
          content:
            'Reply with one JSON object only: {"model":string,"effort":"low"|"medium"|"high","confidence":number}. Do not apply path floors or cost caps.',
        },
        {
          role: "user",
          content: JSON.stringify({
            signals: input.signals ?? {},
            models: input.policy.models.map((model) => ({
              id: model.id,
              tier: model.tier,
              label: model.label,
            })),
          }),
        },
      ],
    }),
  });
  if (!response.ok) return "";
  const body = await response.json();
  return body?.choices?.[0]?.message?.content ?? "";
}

export function createLlmJudgeEngine(options = {}) {
  const complete = options.complete ?? defaultComplete;
  const heuristic = options.heuristic ?? createHeuristicEngine();
  return {
    id: "llm-judge",
    async propose(input) {
      let text = "";
      try {
        text = await complete(input);
      } catch {
        text = "";
      }
      const parsed = parseJudgeAdvice(text, input.policy);
      if (!parsed.ok) {
        const fallback = await heuristic.propose(input);
        return {
          ...fallback,
          source: "heuristic-fallback",
          rejected_advice: text,
          reject_reason: parsed.reason,
        };
      }
      return { ...parsed.value, rejected_advice: null, reject_reason: null };
    },
  };
}
