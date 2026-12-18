import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { advancePaseo, escalatePaseo, initPaseo, paseoWorkerSkills, showPaseo } from "./paseo.ts";
import { WORKER_SKILL_INSTRUCTIONS } from "./worker-skills.ts";

try {
  const [command, ...args] = process.argv.slice(2);
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      run: { type: "string" },
      settings: { type: "string" },
      checkpoints: { type: "string" },
      tree: { type: "string" },
      reason: { type: "string" },
      decision: { type: "string" },
      role: { type: "string" },
    },
  });
  if (
    !values.run ||
    !values.settings ||
    positionals.length ||
    (command !== "coordinator" && values.role !== undefined) ||
    (command !== "escalate" && (values.tree !== undefined || values.reason !== undefined))
  )
    throw new Error(
      "Usage: caffeine workflow paseo <init|current|advance|escalate|coordinator> --run DIR --settings FILE [--checkpoints FILE | --decision FILE | --tree TREE --reason TEXT | --role coordinator-short|coordinator-long]",
    );
  const json = (file: string) => JSON.parse(readFileSync(file, "utf8"));
  const settings = json(values.settings);
  let result;
  if (command === "init" && values.checkpoints && !values.decision)
    result = initPaseo(values.run, settings, json(values.checkpoints), values.settings);
  else if (command === "current" && !values.checkpoints && !values.decision)
    result = showPaseo(values.run, settings);
  else if (
    command === "coordinator" &&
    !values.checkpoints &&
    !values.decision &&
    (values.role === "coordinator-short" || values.role === "coordinator-long")
  ) {
    const workerSkills = paseoWorkerSkills(process.cwd(), values.run, settings, values.role);
    result = workerSkills
      ? { workerSkills, workerSkillInstructions: WORKER_SKILL_INSTRUCTIONS }
      : {};
  } else if (command === "advance" && values.decision && !values.checkpoints)
    result = advancePaseo(values.run, settings, json(values.decision));
  else if (
    command === "escalate" &&
    values.tree &&
    values.reason &&
    !values.decision &&
    !values.checkpoints
  ) {
    result = escalatePaseo(values.run, settings, values.tree, values.reason);
    process.exitCode =
      result.status === "selected" ? 0 : result.status === "needs-approval" ? 5 : 6;
  } else throw new Error("Invalid workflow command or arguments.");
  process.stdout.write(JSON.stringify(result, null, 2) + "\n");
} catch (error) {
  console.error((error as Error).message);
  process.exitCode = 1;
}
