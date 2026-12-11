import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const EFFORT_ORDER = ["low", "medium", "high"];
const SEMVER_RE = /^[0-9]+\.[0-9]+\.[0-9]+$/;

export class PolicyValidationError extends Error {
  /**
   * @param {string[]} errors
   */
  constructor(errors) {
    super(`Invalid routing policy (fail-closed):\n- ${errors.join("\n- ")}`);
    this.name = "PolicyValidationError";
    this.errors = errors;
  }
}

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function checkExactKeys(obj, requiredKeys, prefix, errors) {
  if (!isPlainObject(obj)) {
    errors.push(`${prefix}: expected object`);
    return false;
  }
  const allowed = new Set(requiredKeys);
  for (const key of requiredKeys) {
    if (!Object.prototype.hasOwnProperty.call(obj, key)) {
      errors.push(`${prefix}.${key}: missing required field`);
    }
  }
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) {
      errors.push(`${prefix}.${key}: unknown field rejected (fail-closed)`);
    }
  }
  return true;
}

function assertNonEmptyString(value, field, errors) {
  if (typeof value !== "string" || value.trim().length === 0) {
    errors.push(`${field}: must be a non-empty string`);
  }
}

function assertBoolean(value, field, errors) {
  if (typeof value !== "boolean") {
    errors.push(`${field}: must be a boolean`);
  }
}

function assertPositiveNumber(value, field, errors) {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    errors.push(`${field}: must be a finite number > 0`);
  }
}

function assertNonNegativeNumber(value, field, errors) {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    errors.push(`${field}: must be a finite number >= 0`);
  }
}

function assertIntRange(value, min, max, field, errors) {
  if (!Number.isInteger(value) || value < min || (max !== null && value > max)) {
    const bounds = max === null ? `>= ${min}` : `in [${min}, ${max}]`;
    errors.push(`${field}: must be an integer ${bounds}`);
  }
}

/**
 * Strictly validates a parsed routing policy object.
 * Fails closed on any missing required field, unknown key (e.g., `floor` renamed to `min_tier`),
 * type mismatch, or broken cross-field invariant.
 *
 * @param {unknown} raw
 * @returns {object} Deep-frozen validated policy
 */
export function validatePolicy(raw) {
  const errors = [];

  const rootRequired = [
    "policy_version",
    "policy_name",
    "kill_switch",
    "defaults",
    "allowed_efforts",
    "models",
    "path_floors",
    "cost_ceiling",
    "latency_target",
    "step_up",
    "step_down",
    "no_switch",
  ];

  if (!checkExactKeys(raw, rootRequired, "policy", errors)) {
    throw new PolicyValidationError(errors);
  }

  // Top-level identity
  if (typeof raw.policy_version !== "string" || !SEMVER_RE.test(raw.policy_version)) {
    errors.push("policy.policy_version: must match semver X.Y.Z");
  }
  assertNonEmptyString(raw.policy_name, "policy.policy_name", errors);

  // allowed_efforts
  const allowedEfforts = new Set();
  if (!Array.isArray(raw.allowed_efforts) || raw.allowed_efforts.length === 0) {
    errors.push("policy.allowed_efforts: must be a non-empty array");
  } else {
    raw.allowed_efforts.forEach((effort, idx) => {
      if (!EFFORT_ORDER.includes(effort)) {
        errors.push(`policy.allowed_efforts[${idx}]: invalid effort "${effort}"`);
      } else if (allowedEfforts.has(effort)) {
        errors.push(`policy.allowed_efforts[${idx}]: duplicate effort "${effort}"`);
      } else {
        allowedEfforts.add(effort);
      }
    });
  }

  // models
  const modelById = new Map();
  const providers = new Set();
  if (!Array.isArray(raw.models) || raw.models.length < 2) {
    errors.push("policy.models: must contain at least 2 models");
  } else {
    const modelKeys = [
      "id",
      "provider",
      "api_model",
      "tier",
      "label",
      "input_per_mtok_usd",
      "output_per_mtok_usd",
      "cache_read_multiplier",
      "cache_write_multiplier",
      "cache_ttl_sec",
      "expected_p95_latency_ms",
      "supports_thinking",
    ];
    raw.models.forEach((m, idx) => {
      const p = `policy.models[${idx}]`;
      if (!checkExactKeys(m, modelKeys, p, errors)) return;
      assertNonEmptyString(m.id, `${p}.id`, errors);
      assertNonEmptyString(m.provider, `${p}.provider`, errors);
      assertNonEmptyString(m.api_model, `${p}.api_model`, errors);
      assertIntRange(m.tier, 1, 3, `${p}.tier`, errors);
      assertNonEmptyString(m.label, `${p}.label`, errors);
      assertPositiveNumber(m.input_per_mtok_usd, `${p}.input_per_mtok_usd`, errors);
      assertPositiveNumber(m.output_per_mtok_usd, `${p}.output_per_mtok_usd`, errors);
      if (
        typeof m.cache_read_multiplier !== "number" ||
        !Number.isFinite(m.cache_read_multiplier) ||
        m.cache_read_multiplier < 0 ||
        m.cache_read_multiplier > 1
      ) {
        errors.push(`${p}.cache_read_multiplier: must be in [0, 1]`);
      }
      if (
        typeof m.cache_write_multiplier !== "number" ||
        !Number.isFinite(m.cache_write_multiplier) ||
        m.cache_write_multiplier < 1 ||
        m.cache_write_multiplier > 5
      ) {
        errors.push(`${p}.cache_write_multiplier: must be in [1, 5]`);
      }
      assertIntRange(m.cache_ttl_sec, 1, null, `${p}.cache_ttl_sec`, errors);
      assertIntRange(m.expected_p95_latency_ms, 1, null, `${p}.expected_p95_latency_ms`, errors);
      assertBoolean(m.supports_thinking, `${p}.supports_thinking`, errors);

      if (typeof m.id === "string" && m.id.trim()) {
        if (modelById.has(m.id)) {
          errors.push(`${p}.id: duplicate model id "${m.id}"`);
        } else {
          modelById.set(m.id, m);
        }
      }
      if (typeof m.provider === "string" && m.provider.trim()) {
        providers.add(m.provider.trim());
      }
    });
  }

  // Pool diversity & price spread invariants (>=2 providers, >=3x spread)
  if (providers.size < 2) {
    errors.push(
      `policy.models: pool must span at least 2 distinct providers (found ${providers.size})`
    );
  }
  const validInputPrices = Array.from(modelById.values())
    .map((m) => m.input_per_mtok_usd)
    .filter((n) => typeof n === "number" && Number.isFinite(n) && n > 0);
  if (validInputPrices.length >= 2) {
    const minPrice = Math.min(...validInputPrices);
    const maxPrice = Math.max(...validInputPrices);
    const spread = maxPrice / minPrice;
    if (spread < 3) {
      errors.push(
        `policy.models: input price spread must be >= 3x (got ${spread.toFixed(2)}x: $${minPrice}..$${maxPrice}/Mtok)`
      );
    }
  }

  // kill_switch
  if (
    checkExactKeys(
      raw.kill_switch,
      ["enabled", "env_var", "fallback_model_id", "fallback_effort"],
      "policy.kill_switch",
      errors
    )
  ) {
    assertBoolean(raw.kill_switch.enabled, "policy.kill_switch.enabled", errors);
    assertNonEmptyString(raw.kill_switch.env_var, "policy.kill_switch.env_var", errors);
    assertNonEmptyString(
      raw.kill_switch.fallback_model_id,
      "policy.kill_switch.fallback_model_id",
      errors
    );
    if (
      typeof raw.kill_switch.fallback_model_id === "string" &&
      modelById.size > 0 &&
      !modelById.has(raw.kill_switch.fallback_model_id)
    ) {
      errors.push(
        `policy.kill_switch.fallback_model_id: unknown model "${raw.kill_switch.fallback_model_id}"`
      );
    }
    if (!allowedEfforts.has(raw.kill_switch.fallback_effort)) {
      errors.push(
        `policy.kill_switch.fallback_effort: "${raw.kill_switch.fallback_effort}" is not in allowed_efforts`
      );
    }
  }

  // defaults
  if (checkExactKeys(raw.defaults, ["model_id", "effort"], "policy.defaults", errors)) {
    assertNonEmptyString(raw.defaults.model_id, "policy.defaults.model_id", errors);
    if (
      typeof raw.defaults.model_id === "string" &&
      modelById.size > 0 &&
      !modelById.has(raw.defaults.model_id)
    ) {
      errors.push(`policy.defaults.model_id: unknown model "${raw.defaults.model_id}"`);
    }
    if (!allowedEfforts.has(raw.defaults.effort)) {
      errors.push(`policy.defaults.effort: "${raw.defaults.effort}" is not in allowed_efforts`);
    }
  }

  // path_floors
  if (!Array.isArray(raw.path_floors) || raw.path_floors.length === 0) {
    errors.push("policy.path_floors: must be a non-empty array");
  } else {
    const maxTierAvailable = Math.max(
      0,
      ...Array.from(modelById.values()).map((m) => (Number.isInteger(m.tier) ? m.tier : 0))
    );
    raw.path_floors.forEach((pf, idx) => {
      const p = `policy.path_floors[${idx}]`;
      if (!checkExactKeys(pf, ["pattern", "floor", "min_effort", "reason"], p, errors)) return;
      assertNonEmptyString(pf.pattern, `${p}.pattern`, errors);
      assertIntRange(pf.floor, 1, 3, `${p}.floor`, errors);
      if (!allowedEfforts.has(pf.min_effort)) {
        errors.push(`${p}.min_effort: "${pf.min_effort}" is not in allowed_efforts`);
      }
      assertNonEmptyString(pf.reason, `${p}.reason`, errors);
      if (Number.isInteger(pf.floor) && maxTierAvailable > 0 && pf.floor > maxTierAvailable) {
        errors.push(
          `${p}.floor: required tier ${pf.floor} exceeds highest tier in pool (${maxTierAvailable})`
        );
      }
    });
  }

  // cost_ceiling
  if (
    checkExactKeys(
      raw.cost_ceiling,
      ["per_task_usd", "soft_warn_ratio", "hard_stop_usd"],
      "policy.cost_ceiling",
      errors
    )
  ) {
    assertPositiveNumber(raw.cost_ceiling.per_task_usd, "policy.cost_ceiling.per_task_usd", errors);
    if (
      typeof raw.cost_ceiling.soft_warn_ratio !== "number" ||
      !Number.isFinite(raw.cost_ceiling.soft_warn_ratio) ||
      raw.cost_ceiling.soft_warn_ratio <= 0 ||
      raw.cost_ceiling.soft_warn_ratio > 1
    ) {
      errors.push("policy.cost_ceiling.soft_warn_ratio: must be in (0, 1]");
    }
    assertPositiveNumber(
      raw.cost_ceiling.hard_stop_usd,
      "policy.cost_ceiling.hard_stop_usd",
      errors
    );
    if (
      typeof raw.cost_ceiling.per_task_usd === "number" &&
      typeof raw.cost_ceiling.hard_stop_usd === "number" &&
      raw.cost_ceiling.hard_stop_usd < raw.cost_ceiling.per_task_usd
    ) {
      errors.push("policy.cost_ceiling.hard_stop_usd: must be >= per_task_usd");
    }
  }

  // latency_target
  if (
    checkExactKeys(raw.latency_target, ["max_p95_latency_ms"], "policy.latency_target", errors)
  ) {
    assertIntRange(
      raw.latency_target.max_p95_latency_ms,
      1,
      null,
      "policy.latency_target.max_p95_latency_ms",
      errors
    );
    if (Number.isInteger(raw.latency_target.max_p95_latency_ms) && modelById.size > 0) {
      const anyFits = Array.from(modelById.values()).some(
        (m) => m.expected_p95_latency_ms <= raw.latency_target.max_p95_latency_ms
      );
      if (!anyFits) {
        errors.push(
          `policy.latency_target.max_p95_latency_ms: no model in pool meets <= ${raw.latency_target.max_p95_latency_ms}ms`
        );
      }
    }
  }

  // step_up
  if (
    checkExactKeys(
      raw.step_up,
      ["consecutive_failures", "repeated_region_edits", "stalled_turns"],
      "policy.step_up",
      errors
    )
  ) {
    assertIntRange(
      raw.step_up.consecutive_failures,
      1,
      null,
      "policy.step_up.consecutive_failures",
      errors
    );
    assertIntRange(
      raw.step_up.repeated_region_edits,
      1,
      null,
      "policy.step_up.repeated_region_edits",
      errors
    );
    assertIntRange(raw.step_up.stalled_turns, 1, null, "policy.step_up.stalled_turns", errors);
  }

  // step_down
  if (
    checkExactKeys(
      raw.step_down,
      ["consecutive_clean_turns", "allow_on_read_only"],
      "policy.step_down",
      errors
    )
  ) {
    assertIntRange(
      raw.step_down.consecutive_clean_turns,
      1,
      null,
      "policy.step_down.consecutive_clean_turns",
      errors
    );
    assertBoolean(
      raw.step_down.allow_on_read_only,
      "policy.step_down.allow_on_read_only",
      errors
    );
  }

  // no_switch
  if (
    checkExactKeys(
      raw.no_switch,
      ["min_turns_between_switches", "max_immediate_switch_penalty_usd", "max_payback_calls"],
      "policy.no_switch",
      errors
    )
  ) {
    assertIntRange(
      raw.no_switch.min_turns_between_switches,
      0,
      null,
      "policy.no_switch.min_turns_between_switches",
      errors
    );
    assertNonNegativeNumber(
      raw.no_switch.max_immediate_switch_penalty_usd,
      "policy.no_switch.max_immediate_switch_penalty_usd",
      errors
    );
    assertNonNegativeNumber(
      raw.no_switch.max_payback_calls,
      "policy.no_switch.max_payback_calls",
      errors
    );
  }

  if (errors.length > 0) {
    throw new PolicyValidationError(errors);
  }

  return deepFreeze(structuredClone(raw));
}

function deepFreeze(obj) {
  if (obj && typeof obj === "object" && !Object.isFrozen(obj)) {
    Object.freeze(obj);
    for (const value of Object.values(obj)) {
      deepFreeze(value);
    }
  }
  return obj;
}

/**
 * Loads and strictly validates a JSON routing policy file from disk.
 * Throws PolicyValidationError (fail-closed) if unreadable, invalid JSON, or schema-invalid.
 *
 * @param {string} filePath
 * @returns {object}
 */
export function loadPolicy(filePath) {
  const resolved = path.resolve(filePath);
  let text;
  try {
    text = fs.readFileSync(resolved, "utf8");
  } catch (err) {
    throw new PolicyValidationError([`Cannot read policy file "${resolved}": ${err.message}`]);
  }
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    throw new PolicyValidationError([`Invalid JSON in "${resolved}": ${err.message}`]);
  }
  return validatePolicy(parsed);
}

/**
 * Converts a simple path glob (supporting `**` and `*`) into a RegExp.
 * Matches both root-relative (`payments/charge.ts`) and nested (`src/payments/charge.ts`).
 *
 * @param {string} pattern
 * @returns {RegExp}
 */
function globToRegExp(pattern) {
  const normalized = pattern.replace(/\\/g, "/").replace(/^\/+/, "");
  const escaped = normalized
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*\*\//g, "(?:.*/)?")
    .replace(/\*\*/g, ".*")
    .replace(/\*/g, "[^/]*");
  return new RegExp(`^(?:.*/)?${escaped}$`, "i");
}

/**
 * Computes the strictest floor tier and minimum effort across a list of touched file paths.
 *
 * @param {object} policy - Validated routing policy
 * @param {string[]} filePaths
 * @returns {{ floor: number, min_effort: string | null, matched_rules: Array<{ pattern: string, floor: number, min_effort: string, reason: string, file: string }> }}
 */
export function matchPathFloor(policy, filePaths = []) {
  let floor = 1;
  let minEffort = null;
  const matchedRules = [];

  for (const rawFile of filePaths) {
    if (typeof rawFile !== "string" || !rawFile.trim()) continue;
    const file = rawFile.replace(/\\/g, "/").replace(/^\.\//, "").replace(/^\/+/, "");
    for (const rule of policy.path_floors) {
      if (globToRegExp(rule.pattern).test(file)) {
        matchedRules.push({
          pattern: rule.pattern,
          floor: rule.floor,
          min_effort: rule.min_effort,
          reason: rule.reason,
          file,
        });
        if (rule.floor > floor) {
          floor = rule.floor;
        }
        if (
          minEffort === null ||
          EFFORT_ORDER.indexOf(rule.min_effort) > EFFORT_ORDER.indexOf(minEffort)
        ) {
          minEffort = rule.min_effort;
        }
      }
    }
  }

  return { floor, min_effort: minEffort, matched_rules: matchedRules };
}

/**
 * Reads kill-switch state live (never cached) so runtime env/command overrides take effect
 * immediately (guarding against `fallback-flag-mismatch` / stale-cache behavior).
 *
 * @param {object} policy - Validated routing policy
 * @param {Record<string, string | undefined>} [env=process.env]
 * @param {{ runtimeOverride?: boolean | null }} [options]
 * @returns {{ routing_enabled: boolean, source: string, fallback_model_id: string, fallback_effort: string }}
 */
export function resolveKillSwitch(policy, env = process.env, options = {}) {
  const { enabled, env_var, fallback_model_id, fallback_effort } = policy.kill_switch;

  if (typeof options.runtimeOverride === "boolean") {
    return {
      routing_enabled: options.runtimeOverride,
      source: "runtime_command",
      fallback_model_id,
      fallback_effort,
    };
  }

  const rawEnv = env?.[env_var];
  if (typeof rawEnv === "string" && rawEnv.trim().length > 0) {
    const val = rawEnv.trim().toLowerCase();
    if (["0", "false", "off", "no", "disabled"].includes(val)) {
      return {
        routing_enabled: false,
        source: `env:${env_var}`,
        fallback_model_id,
        fallback_effort,
      };
    }
    if (["1", "true", "on", "yes", "enabled"].includes(val)) {
      return {
        routing_enabled: true,
        source: `env:${env_var}`,
        fallback_model_id,
        fallback_effort,
      };
    }
    // Fail-safe on malformed kill-switch env value: pin to fallback model rather than guessing.
    return {
      routing_enabled: false,
      source: `env:${env_var}:malformed_fail_safe`,
      fallback_model_id,
      fallback_effort,
    };
  }

  return {
    routing_enabled: enabled,
    source: "policy.kill_switch.enabled",
    fallback_model_id,
    fallback_effort,
  };
}

// CLI entrypoint: `node policy/validator.mjs policy/routing-policy.json`
const isMain =
  process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isMain) {
  const target = process.argv[2] || path.join("policy", "routing-policy.json");
  try {
    const policy = loadPolicy(target);
    const providers = [...new Set(policy.models.map((m) => m.provider))];
    const prices = policy.models.map((m) => m.input_per_mtok_usd);
    const spread = (Math.max(...prices) / Math.min(...prices)).toFixed(2);
    console.log(
      `OK: ${policy.policy_name}@${policy.policy_version} ` +
        `(${policy.models.length} models, ${providers.length} providers [${providers.join(", ")}], ` +
        `price spread ${spread}x, ${policy.path_floors.length} path floors)`
    );
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
}
