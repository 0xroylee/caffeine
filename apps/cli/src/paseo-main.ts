import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { advancePaseo, escalatePaseo, initPaseo, showPaseo } from "@caffeine/delivery/paseo";

const usage =
  "Usage: caffeine workflow paseo <init|current|advance|escalate> --run DIR --settings FILE [--checkpoints FILE | --decision FILE | --tree TREE --reason TEXT]";

function main() {
  const [command, ...args] = process.argv.slice(2);
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      help: { type: "boolean", short: "h" },
      run: { type: "string" },
      settings: { type: "string" },
      checkpoints: { type: "string" },
      tree: { type: "string" },
      reason: { type: "string" },
      decision: { type: "string" },
    },
  });
  if (values.help) {
    console.log(usage);
    return;
  }
  if (
    !values.run ||
    !values.settings ||
    positionals.length ||
    (command !== "escalate" && (values.tree !== undefined || values.reason !== undefined))
  )
    throw new Error(usage);
  const json = (file: string) => JSON.parse(readFileSync(file, "utf8"));
  const settings = json(values.settings);
  let result;
  if (command === "init" && values.checkpoints && !values.decision)
    result = initPaseo(values.run, settings, json(values.checkpoints), values.settings);
  else if (command === "current" && !values.checkpoints && !values.decision)
    result = showPaseo(values.run, settings);
  else if (command === "advance" && values.decision && !values.checkpoints)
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
}

try {
  main();
} catch (error) {
  console.error((error as Error).message);
  process.exitCode = 1;
}
