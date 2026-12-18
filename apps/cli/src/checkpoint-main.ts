import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { latestProgress, saveProgress } from "@caffeine/core/checkpoints";

const usage =
  "Usage: caffeine checkpoint save --run DIR --file SNAPSHOT.json (or - for stdin)\n       caffeine checkpoint show --run DIR";
function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      run: { type: "string" },
      file: { type: "string" },
      help: { type: "boolean", short: "h" },
    },
  });
  if (values.help) return console.log(usage);
  if (!values.run || positionals.length !== 1) throw new Error(usage);
  if (positionals[0] === "show" && values.file === undefined) {
    const latest = latestProgress(values.run);
    if (!latest) throw new Error("No checkpoint progress saved.");
    console.log(JSON.stringify(latest.data, null, 2));
  } else if (positionals[0] === "save" && values.file) {
    const input = readFileSync(values.file === "-" ? 0 : values.file, "utf8");
    const saved = saveProgress(values.run, JSON.parse(input));
    console.log("Saved checkpoint revision " + saved.revision);
  } else throw new Error(usage);
}
try {
  main();
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
