import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  PolicyValidationError,
  loadPolicy,
  matchPathFloor,
  resolveKillSwitch,
  validatePolicy,
} from "./validator.mjs";

const DEFAULT_POLICY_PATH = path.resolve("policy", "routing-policy.json");
const rawDefaultPolicy = JSON.parse(fs.readFileSync(DEFAULT_POLICY_PATH, "utf8"));

function cloneDefault() {
  return structuredClone(rawDefaultPolicy);
}

test("default policy/routing-policy.json loads and validates cleanly", () => {
  const policy = loadPolicy(DEFAULT_POLICY_PATH);
  assert.equal(policy.policy_version, "1.0.0");
  assert.equal(policy.policy_name, "copperline-routed-harness-free-tier");
  assert.ok(Object.isFrozen(policy));
  const providers = new Set(policy.models.map((m) => m.provider));
  assert.deepEqual([...providers].sort(), ["google", "nvidia"]);
  assert.deepEqual(
    policy.models.map((m) => m.id).sort(),
    [
      "google/gemini-3.8-flash",
      "google/gemini-4-hydrogen",
      "nvidia/nemotron-3.5-lightning-30b-a3b",
    ]
  );
  const inputPrices = policy.models.map((m) => m.input_per_mtok_usd);
  const outputPrices = policy.models.map((m) => m.output_per_mtok_usd);
  const inputSpread = Math.max(...inputPrices) / Math.min(...inputPrices);
  const outputSpread = Math.max(...outputPrices) / Math.min(...outputPrices);
  assert.ok(Math.abs(inputSpread - 30) < 1e-9);
  assert.ok(Math.abs(outputSpread - 37.5) < 1e-9);
  assert.equal(policy.kill_switch.fallback_model_id, "google/gemini-4-hydrogen");
  assert.equal(policy.defaults.model_id, "nvidia/nemotron-3.5-lightning-30b-a3b");
  assert.equal(policy.defaults.effort, "low");
});

test("fail-closed regression (floor-field-rename): renaming floor -> min_tier throws", () => {
  const broken = cloneDefault();
  delete broken.path_floors[0].floor;
  broken.path_floors[0].min_tier = 3;

  assert.throws(
    () => validatePolicy(broken),
    (err) => {
      assert.ok(err instanceof PolicyValidationError);
      assert.ok(err.errors.some((e) => e.includes("path_floors[0].floor: missing required field")));
      assert.ok(err.errors.some((e) => e.includes("path_floors[0].min_tier: unknown field")));
      return true;
    }
  );
});

test("unknown top-level field is rejected fail-closed", () => {
  const broken = cloneDefault();
  broken.unexpected_rule = true;
  assert.throws(() => validatePolicy(broken), PolicyValidationError);
});

test("rejects model pool with fewer than 2 distinct providers", () => {
  const broken = cloneDefault();
  for (const m of broken.models) {
    m.provider = "anthropic";
  }
  assert.throws(
    () => validatePolicy(broken),
    (err) => err instanceof PolicyValidationError && err.message.includes("2 distinct providers")
  );
});

test("rejects model pool with price spread below 3x", () => {
  const broken = cloneDefault();
  broken.models[0].input_per_mtok_usd = 2.0;
  broken.models[1].input_per_mtok_usd = 1.5;
  broken.models[2].input_per_mtok_usd = 1.0;
  assert.throws(
    () => validatePolicy(broken),
    (err) => err instanceof PolicyValidationError && err.message.includes("spread must be >= 3x")
  );
});

test("rejects defaults.model_id or kill_switch.fallback_model_id missing from pool", () => {
  const brokenDefault = cloneDefault();
  brokenDefault.defaults.model_id = "nonexistent/model";
  assert.throws(() => validatePolicy(brokenDefault), PolicyValidationError);

  const brokenFallback = cloneDefault();
  brokenFallback.kill_switch.fallback_model_id = "nonexistent/model";
  assert.throws(() => validatePolicy(brokenFallback), PolicyValidationError);
});

test("rejects hard_stop_usd lower than per_task_usd", () => {
  const broken = cloneDefault();
  broken.cost_ceiling.per_task_usd = 3.0;
  broken.cost_ceiling.hard_stop_usd = 2.0;
  assert.throws(() => validatePolicy(broken), PolicyValidationError);
});

test("rejects unsatisfiable path floor when no model reaches that tier", () => {
  const broken = cloneDefault();
  for (const m of broken.models) {
    if (m.tier === 3) m.tier = 2;
  }
  assert.throws(
    () => validatePolicy(broken),
    (err) => err instanceof PolicyValidationError && err.message.includes("exceeds highest tier")
  );
});

test("matchPathFloor enforces Tier 3 / high on payments and auth, Tier 2 on migrations, Tier 1 elsewhere", () => {
  const policy = loadPolicy(DEFAULT_POLICY_PATH);

  const payments = matchPathFloor(policy, ["src/payments/checkout.ts"]);
  assert.equal(payments.floor, 3);
  assert.equal(payments.min_effort, "high");
  assert.equal(payments.matched_rules.length, 1);

  const auth = matchPathFloor(policy, ["auth/jwt.py"]);
  assert.equal(auth.floor, 3);
  assert.equal(auth.min_effort, "high");

  const migration = matchPathFloor(policy, ["db/migrations/2026_add_index.sql"]);
  assert.equal(migration.floor, 2);
  assert.equal(migration.min_effort, "medium");

  const regular = matchPathFloor(policy, ["src/utils/string.ts", "README.md"]);
  assert.equal(regular.floor, 1);
  assert.equal(regular.min_effort, null);
  assert.equal(regular.matched_rules.length, 0);

  const combined = matchPathFloor(policy, ["db/migrations/001.sql", "payments/refund.ts"]);
  assert.equal(combined.floor, 3);
  assert.equal(combined.min_effort, "high");
});

test("resolveKillSwitch reads live env and runtime overrides with fail-safe on malformed values", () => {
  const policy = loadPolicy(DEFAULT_POLICY_PATH);

  assert.equal(resolveKillSwitch(policy, {}).routing_enabled, true);
  assert.equal(resolveKillSwitch(policy, { ROUTED_HARNESS_ENABLED: "false" }).routing_enabled, false);
  assert.equal(resolveKillSwitch(policy, { ROUTED_HARNESS_ENABLED: "0" }).routing_enabled, false);
  assert.equal(resolveKillSwitch(policy, { ROUTED_HARNESS_ENABLED: "true" }).routing_enabled, true);

  // Malformed value fails safe to disabled (pinned frontier fallback)
  const malformed = resolveKillSwitch(policy, { ROUTED_HARNESS_ENABLED: "maybe" });
  assert.equal(malformed.routing_enabled, false);
  assert.match(malformed.source, /malformed_fail_safe/);

  // Runtime command override takes precedence without stale caching
  const runtimeOff = resolveKillSwitch(
    policy,
    { ROUTED_HARNESS_ENABLED: "true" },
    { runtimeOverride: false }
  );
  assert.equal(runtimeOff.routing_enabled, false);
  assert.equal(runtimeOff.source, "runtime_command");
});
