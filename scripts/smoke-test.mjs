import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const root = process.cwd();
const image = "routed-harness-pi:1.10.0";
const envFile = path.join(root, ".env");

if (!fs.existsSync(envFile)) {
  console.error("Missing .env. Add GEMINI_API_KEY and NVIDIA_API_KEY before the smoke test.");
  process.exit(1);
}

function run(command, args) {
  const result = spawnSync(command, args, { stdio: "inherit", cwd: root });
  if (result.error) {
    console.error(result.error.message);
    process.exit(1);
  }
  if (result.status !== 0) process.exit(result.status ?? 1);
}

run("docker", ["build", "-t", image, "-f", "Dockerfile", "."]);
fs.mkdirSync(path.join(root, "traces"), { recursive: true });

const mount = (hostPath, containerPath) => [
  "-v",
  `${path.resolve(root, hostPath)}:${containerPath}`,
];

run("docker", [
  "run",
  "--rm",
  "--env-file",
  envFile,
  "-e",
  "ROUTED_HARNESS_TRACE_FILE=smoke.jsonl",
  ...mount("plugin", "/workspace/plugin"),
  ...mount("policy", "/workspace/policy"),
  ...mount("package.json", "/workspace/package.json"),
  ...mount("scripts", "/workspace/scripts"),
  ...mount("traces", "/workspace/traces"),
  "-w",
  "/workspace",
  image,
  "node",
  "scripts/smoke-inside.mjs",
]);
