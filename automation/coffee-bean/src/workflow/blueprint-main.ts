import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { resolveBaseline, resolveLocalConfig } from "../intake-task/repo-config.ts";
import { defaultBlueprint } from "./blueprint.ts";

try {
  const [command, ...args] = process.argv.slice(2);
  if (command !== "preview")
    throw new Error("Usage: bean blueprint preview --repo DIR [--base REV] [--task FILE] [--json]");
  const { values: options, positionals } = parseArgs({
    args,
    options: {
      repo: { type: "string" },
      base: { type: "string" },
      task: { type: "string" },
      json: { type: "boolean" },
    },
    allowPositionals: true,
  });
  if (!options.repo || positionals.length)
    throw new Error("Usage: bean blueprint preview --repo DIR [--base REV] [--task FILE] [--json]");
  const { repo, base } = resolveBaseline(options.repo, options.base);
  const task = options.task
    ? JSON.parse(readFileSync(options.task, "utf8"))
    : { requiredChecks: [] };
  const pin = resolveLocalConfig(repo, base, task);
  const blueprint = pin.blueprint ?? defaultBlueprint;
  if (options.json)
    process.stdout.write(
      JSON.stringify(
        {
          ...blueprint,
          ...(pin.adaptive ? { adaptive: pin.adaptive } : {}),
          ...(pin.workflow_policy === undefined ? {} : { workflow_policy: pin.workflow_policy }),
        },
        null,
        2,
      ) + "\n",
    );
  else {
    process.stdout.write(`Blueprint ${blueprint.digest} (start: ${blueprint.start})\n`);
    if (pin.workflow_policy?.acceptance)
      process.stdout.write("Acceptance " + JSON.stringify(pin.workflow_policy.acceptance) + "\n");
    if (pin.workflow_policy?.recovery?.maxReviewRounds !== undefined)
      process.stdout.write(
        "Review round limit per checkpoint " + pin.workflow_policy.recovery.maxReviewRounds + "\n",
      );
    if (pin.adaptive)
      process.stdout.write(
        "Routing " + pin.adaptive.complexity + " · " + pin.adaptive.decisions.join(", ") + "\n",
      );
    for (const [id, stage] of Object.entries(blueprint.stages))
      process.stdout.write(
        `${id} [${stage.action}] ${stage.label} · ${stage.worker}${stage.check ? ` · ${stage.check}` : ""} → ${Object.entries(
          stage.next,
        )
          .map(([outcome, target]) => `${outcome}: ${target}`)
          .join(", ")}\n`,
      );
  }
} catch (error) {
  console.error((error as Error).message);
  process.exitCode = 1;
}
