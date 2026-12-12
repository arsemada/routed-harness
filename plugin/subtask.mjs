import { resolveKillSwitch } from "../policy/validator.mjs";

/**
 * Written spec for a sub-task whose message list starts empty.
 * Parent transcript tokens are not copied in.
 */
export function writeSubtaskSpec({ goal, files = [], constraints = [], acceptance = [] }) {
  const fileLines = files.length > 0 ? files.map((file) => `- ${file}`) : ["- (none named)"];
  const constraintLines =
    constraints.length > 0
      ? constraints.map((item) => `- ${item}`)
      : ["- Do not assume parent chat history. This context starts empty."];
  const acceptanceLines =
    acceptance.length > 0
      ? acceptance.map((item) => `- ${item}`)
      : ["- The goal is done and the result stands alone."];
  const spec = [
    "# Fresh-context sub-task",
    "",
    "## Goal",
    String(goal ?? "").trim(),
    "",
    "## Files",
    ...fileLines,
    "",
    "## Constraints",
    ...constraintLines,
    "",
    "## Acceptance",
    ...acceptanceLines,
    "",
  ].join("\n");
  return {
    kind: "fresh-context-subtask",
    messages: [],
    parent_messages: "excluded",
    spec,
  };
}

/**
 * Reads the kill switch at spawn time. The child context does not reuse a session-start snapshot.
 */
export async function spawnFreshSubtask(spec, { policy, env, runtimeOverride = null, run }) {
  const killSwitch = resolveKillSwitch(policy, env ?? {}, { runtimeOverride });
  const task = {
    ...spec,
    messages: [],
    parent_messages: "excluded",
    kill_switch: killSwitch,
  };
  const result = await run(task);
  return { task, result };
}
