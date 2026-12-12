import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { referenceCostUsd } from "../plugin/pricing.mjs";
import {
  formatReport,
  loadHeldout,
  summarizeRuns,
} from "./summarize-harbor.mjs";

const policy = JSON.parse(fs.readFileSync(path.resolve("policy/routing-policy.json"), "utf8"));
const hydrogen = policy.models.find((model) => model.id === "google/gemini-4-hydrogen");
const flash = policy.models.find((model) => model.id === "google/gemini-3.8-flash");
const lightning = policy.models.find((model) => model.id === "nvidia/nemotron-3.5-lightning-30b-a3b");

const heldout = loadHeldout(fs.readFileSync(path.resolve("HELDOUT.md"), "utf8"));

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value));
}

test("HELDOUT.md lists the five official leaderboard tasks", () => {
  assert.equal(
    heldout.dataset,
    "swe-rebench/swe-rebench-leaderboard@sha256:ebe7444e313a0d8db94fa541139826eaebe2b0abcd4900c6f73e750494910dca"
  );
  assert.deepEqual(heldout.tasks, [
    "swe-rebench/nesquena__hermes-webui-330_interface",
    "swe-rebench/pyinfra-dev__pyinfra-1679_interface",
    "swe-rebench/copier-org__copier-2646",
    "swe-rebench/olofk__fusesoc-776_interface",
    "swe-rebench/sigma67__ytmusicapi-909_interface",
  ]);
});

test("summary prices trajectory and routed traces against the list cards", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "harbor-summary-"));
  const task = heldout.tasks[0];
  writeJson(path.join(root, "A", `${task}__1`, "result.json"), {
    task_name: task,
    started_at: "2026-12-12T10:00:00.000Z",
    finished_at: "2026-12-12T10:01:30.000Z",
    agent_execution: {
      started_at: "2026-12-12T10:00:10.000Z",
      finished_at: "2026-12-12T10:00:40.000Z",
    },
    verifier_result: { rewards: { reward: 1 } },
  });
  fs.mkdirSync(path.join(root, "A", `${task}__1`, "agent", "pi", "sessions"), { recursive: true });
  fs.writeFileSync(
    path.join(root, "A", `${task}__1`, "agent", "pi", "sessions", "s1.jsonl"),
    [
      JSON.stringify({
        type: "message",
        timestamp: "2026-12-12T10:00:12.500Z",
        message: { role: "assistant", timestamp: Date.parse("2026-12-12T10:00:10.000Z") },
      }),
      JSON.stringify({
        type: "message",
        timestamp: "2026-12-12T10:00:21.500Z",
        message: { role: "assistant", timestamp: Date.parse("2026-12-12T10:00:20.000Z") },
      }),
    ].join("\n")
  );
  writeJson(path.join(root, "A", `${task}__1`, "agent", "trajectory.json"), {
    agent: { model_name: "google/gemini-4-hydrogen" },
    steps: [
      {
        source: "agent",
        model_name: "google/gemini-4-hydrogen",
        metrics: {
          prompt_tokens: 1000,
          completion_tokens: 100,
          cached_tokens: 0,
          extra: { cache_write_tokens: 0, reasoning_tokens: 0 },
        },
      },
    ],
  });
  writeJson(path.join(root, "B", `${task}__1`, "result.json"), {
    task_name: task,
    verifier_result: { rewards: { reward: 0 } },
  });
  fs.mkdirSync(path.join(root, "B", `${task}__1`, "agent"), { recursive: true });
  fs.writeFileSync(
    path.join(root, "B", `${task}__1`, "agent", "pi.txt"),
    `${JSON.stringify({
      type: "message",
      message: {
        role: "assistant",
        usage: { input: 800, output: 10, cacheRead: 0, cacheWrite: 0, reasoning: 0 },
      },
    })}\n`
  );
  const bestDir = path.join(root, "Best", `${task}__1`);
  writeJson(path.join(bestDir, "result.json"), {
    task_name: task,
    verifier_result: { rewards: { reward: 1 } },
  });
  fs.writeFileSync(
    path.join(bestDir, "routing.jsonl"),
    [
      JSON.stringify({ event: "route", model_id: "google/gemini-3.8-flash" }),
      JSON.stringify({
        event: "usage",
        usage: {
          input_tokens: 500,
          output_tokens: 30,
          cached_tokens: 100,
          thinking_tokens: 5,
          cache_write_tokens: 50,
          field_drift: false,
        },
      }),
      JSON.stringify({ event: "route", model_id: "nvidia/nemotron-3.5-lightning-30b-a3b" }),
      JSON.stringify({
        event: "usage",
        usage: {
          input_tokens: 200,
          output_tokens: 10,
          cached_tokens: 0,
          thinking_tokens: 0,
          cache_write_tokens: 0,
          field_drift: false,
        },
      }),
    ].join("\n")
  );

  const summary = summarizeRuns({ runsDir: root, heldout, policy });
  const a = summary.configs.A;
  const b = summary.configs.B;
  const best = summary.configs.Best;
  assert.equal(a.passRate, "1 / 5");
  assert.equal(b.passRate, "0 / 5");
  assert.equal(best.passRate, "1 / 5");
  assert.equal(a.tasks[0].passed, true);
  assert.equal(a.tasks[1].present, false);
  assert.equal(b.tasks[0].passed, false);

  const aCost = referenceCostUsd(hydrogen, { input_tokens: 1000, cached_tokens: 0, output_tokens: 100 });
  assert.ok(Math.abs(a.referenceUsd - aCost.reference_usd) < 1e-12);
  assert.equal(a.savingsUsd, 0);
  assert.equal(a.actualUsd, 0);

  const bCost = referenceCostUsd(lightning, { input_tokens: 800, cached_tokens: 0, output_tokens: 10 });
  assert.equal(b.tasks[0].input, 800);
  assert.ok(Math.abs(b.referenceUsd - bCost.reference_usd) < 1e-12);
  assert.ok(b.savingsUsd > 0);

  const flashTurn = referenceCostUsd(
    flash,
    { input_tokens: 500, cached_tokens: 100, output_tokens: 30 },
    { cache_write_tokens: 50 }
  );
  const lightningTurn = referenceCostUsd(lightning, {
    input_tokens: 200,
    cached_tokens: 0,
    output_tokens: 10,
  });
  assert.equal(best.tasks[0].switches, 1);
  assert.equal(best.tasks[0].reasoning, 5);
  assert.equal(best.tasks[0].output, 35);
  assert.ok(Math.abs(best.tasks[0].mix[flash.id] - 50) < 1e-9);
  assert.ok(Math.abs(best.tasks[0].mix[lightning.id] - 50) < 1e-9);
  assert.ok(Math.abs(best.referenceUsd - (flashTurn.reference_usd + lightningTurn.reference_usd)) < 1e-12);
  assert.equal(best.actualUsd, 0);

  assert.equal(a.tasks[0].wallClockSec, 90);
  assert.equal(a.tasks[0].agentWallClockSec, 30);
  assert.equal(a.tasks[0].medianCallLatencyMs, 2000);
  assert.equal(a.medianCallLatencyMs, 2000);
  assert.ok(a.costPerPassedTask != null);
  assert.ok(Math.abs(a.costPerPassedTask.totalUsd - aCost.reference_usd) < 1e-12);
  assert.equal(b.costPerPassedTask, null);

  const report = formatReport(summary);
  assert.match(report, /Pass rate: 1 \/ 5/);
  assert.match(report, /Wall-clock time \(sum of trials\): 90\.0s/);
  assert.match(report, /Median call latency: 2000ms/);
  assert.match(report, /Cache-split cost per passed task \(all-trials \/ passed\):/);
  assert.match(report, /Cache-split cost per passed task: N\/A \(0 passes\)/);
  assert.match(report, /Actual spend: \$0\.00/);
  assert.match(report, /nesquena__hermes-webui-330_interface: pass/);
  fs.rmSync(root, { recursive: true, force: true });
});
