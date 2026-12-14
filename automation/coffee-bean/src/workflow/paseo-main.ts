import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { advancePaseo, initPaseo, showPaseo } from "./paseo.ts";

try {
  const [command, ...args] = process.argv.slice(2);
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      run: { type: "string" },
      settings: { type: "string" },
      checkpoints: { type: "string" },
      decision: { type: "string" },
    },
  });
  if (!values.run || !values.settings || positionals.length)
    throw new Error(
      "Usage: bean workflow paseo <init|current|advance> --run DIR --settings FILE [--checkpoints FILE | --decision FILE]",
    );
  const json = (file: string) => JSON.parse(readFileSync(file, "utf8"));
  const settings = json(values.settings);
  let result;
  if (command === "init" && values.checkpoints && !values.decision)
    result = initPaseo(values.run, settings, json(values.checkpoints), values.settings);
  else if (command === "current" && !values.checkpoints && !values.decision)
    result = showPaseo(values.run, settings);
  else if (command === "advance" && values.decision && !values.checkpoints)
    result = advancePaseo(values.run, settings, json(values.decision));
  else throw new Error("Invalid workflow command or arguments.");
  process.stdout.write(JSON.stringify(result, null, 2) + "\n");
} catch (error) {
  console.error((error as Error).message);
  process.exitCode = 1;
}
