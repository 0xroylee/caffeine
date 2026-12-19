import { projectSettingsRoot } from "@caffeine/core/shared/paths";
import { lstatSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import taskCompliance from "../../../scorers/task-compliance/scorer.md" with { type: "text" };
import reviewQuality from "../../../scorers/review-quality/scorer.md" with { type: "text" };
import { describeValue, readEvalFiles } from "@caffeine/core/bench/eval-files";
import { Gh } from "@caffeine/core/score/github";
import { harvest, HarvestError } from "@caffeine/core/bench/harvest";
import { factoryName } from "@caffeine/core/bench/factory-name";
import { compareTrials, previewTrials, runTrials } from "@caffeine/core/bench/trials";
import {
  adopt,
  compareUpgrade,
  previewWithPolicy,
  propose,
  runWithPolicy,
} from "@caffeine/core/upgrade/upgrade";
import { rollback, status as upgradeStatus } from "@caffeine/core/upgrade/state";
import type { Task } from "@caffeine/core/intake-task/repo-config";

const usage = "Usage: caffeine bench check|init|harvest|preview|run|compare|upgrade [--repo DIR]";
let checking = false;
const harvesting = process.argv.slice(2).includes("harvest");
const printLine = (value: unknown, error = false, limit = 4096) => {
  const line = describeValue(value, limit);
  if (error) console.error(line);
  else console.log(line);
};
function main() {
  let args: ReturnType<typeof parseArgs>;
  try {
    args = parseArgs({
      allowPositionals: true,
      options: {
        repo: { type: "string" },
        pr: { type: "string" },
        suite: { type: "string" },
        issue: { type: "string" },
        slug: { type: "string" },
        "prompt-file": { type: "string" },
        "criteria-file": { type: "string" },
        baseline: { type: "string" },
        candidate: { type: "string" },
        runner: { type: "string" },
        output: { type: "string" },
        evidence: { type: "string" },
        samples: { type: "string" },
        scorer: { type: "string" },
        policy: { type: "string" },
        task: { type: "string" },
        base: { type: "string" },
        stage: { type: "string" },
        version: { type: "string" },
        json: { type: "boolean" },
        help: { type: "boolean", short: "h" },
      },
      strict: true,
    });
  } catch {
    printLine(harvesting ? `caffeine bench harvest: ${usage}` : usage, true);
    return 2;
  }
  if (args.values.help && args.positionals.length === 1 && args.positionals[0] === "upgrade") {
    printLine(
      "Usage: caffeine upgrade propose --stage NAME (--prompt-file FILE | --evidence FILE) --output FILE [options]",
    );
    printLine("       caffeine upgrade compare --policy FILE --candidate FILE --output FILE [options]");
    printLine(
      "         [--repo DIR] [--base REV] [--task FILE] [--samples N] [--suite NAME] [--baseline FILE] [--scorer NAME] [--runner PATH]",
    );
    printLine(
      "       caffeine upgrade adopt --policy FILE --evidence FILE [--repo DIR] [--task FILE] [--base REV]",
    );
    printLine("       caffeine upgrade rollback --version DIGEST [--repo DIR]");
    printLine("       caffeine upgrade status [--repo DIR]");
    printLine("Compare can automatically promote when the team policy enables it and checks pass.");
    return 0;
  }
  if (
    args.values.help &&
    (!args.positionals.length ||
      (args.positionals.length === 1 && ["preview", "run"].includes(args.positionals[0]!)))
  ) {
    printLine(usage);
    printLine("       caffeine bench preview --policy FILE --candidate FILE [--json]");
    printLine("       caffeine bench run --policy FILE --candidate FILE --output FILE");
    printLine(
      "       caffeine bench preview|run --suite NAME --baseline FILE --candidate FILE --runner /PATH [--samples N] [--scorer NAME] (run: --output FILE)",
    );
    printLine("       caffeine bench compare --evidence FILE --runner /PATH");
    return 0;
  }
  if (
    (!(
      ["init", "check", "harvest", "preview", "run", "compare"].includes(args.positionals[0]!) &&
      args.positionals.length === 1
    ) &&
      !(
        args.positionals[0] === "upgrade" &&
        args.positionals.length === 2 &&
        ["propose", "compare", "adopt", "status", "rollback"].includes(args.positionals[1]!)
      )) ||
    args.values.help
  ) {
    printLine(harvesting ? `caffeine bench harvest: ${usage}` : usage, true);
    return 2;
  }
  checking = args.positionals[0] === "check";
  const repo = resolve(typeof args.values.repo === "string" ? args.values.repo : ".");
  const task = (): Task =>
    typeof args.values.task === "string"
      ? (JSON.parse(readFileSync(args.values.task, "utf8")) as Task)
      : { requiredChecks: [] };
  const optionalBase = () =>
    typeof args.values.base === "string" ? { base: args.values.base } : {};
  if (args.positionals[0] === "upgrade" && args.positionals[1] !== "compare") {
    const command = args.positionals[1];
    const accepted =
      command === "propose"
        ? ["repo", "task", "base", "stage", "prompt-file", "evidence", "output"]
        : command === "adopt"
          ? ["repo", "policy", "evidence", "task", "base"]
          : command === "rollback"
            ? ["repo", "version"]
            : ["repo"];
    if (Object.keys(args.values).some((key) => !accepted.includes(key)))
      throw new Error("Unexpected upgrade option.");
    if (command === "adopt") {
      for (const [key, value] of Object.entries(args.values))
        if (typeof value === "string" && !value.trim()) throw new Error(`Missing --${key}.`);
      if (typeof args.values.policy !== "string") throw new Error("Missing --policy.");
      if (typeof args.values.evidence !== "string") throw new Error("Missing --evidence.");
      printLine(
        JSON.stringify(
          adopt({
            repo,
            policy: args.values.policy,
            evidence: args.values.evidence,
            task: task(),
            ...optionalBase(),
          }),
        ),
        false,
        Infinity,
      );
      return 0;
    }
    if (command === "status") printLine(JSON.stringify(upgradeStatus(repo)), false, Infinity);
    else if (command === "rollback") {
      if (typeof args.values.version !== "string") throw new Error("Missing --version.");
      printLine(JSON.stringify(rollback(repo, args.values.version)));
    } else {
      if (typeof args.values.stage !== "string" || typeof args.values.output !== "string")
        throw new Error("Propose requires --stage and --output.");
      printLine(
        JSON.stringify(
          propose({
            repo,
            task: task(),
            ...optionalBase(),
            stage: args.values.stage,
            output: args.values.output,
            ...(typeof args.values["prompt-file"] === "string"
              ? { promptFile: args.values["prompt-file"] }
              : {}),
            ...(typeof args.values.evidence === "string" ? { evidence: args.values.evidence } : {}),
          }),
        ),
      );
    }
    return 0;
  }
  const upgradeCompare = args.positionals[0] === "upgrade";
  const action = upgradeCompare ? "run" : args.positionals[0];
  if (action === "preview" || action === "run" || action === "compare") {
    const accepted =
      action === "compare"
        ? ["repo", "runner", "evidence"]
        : [
            "repo",
            "suite",
            "baseline",
            "candidate",
            "runner",
            "samples",
            "scorer",
            "policy",
            "task",
            "base",
            action === "run" ? "output" : "json",
          ];
    for (const [key, value] of Object.entries(args.values)) {
      if (!accepted.includes(key)) throw new Error("Unexpected benchmark option.");
      if (typeof value === "string" && !value.trim()) throw new Error(`Missing --${key}.`);
    }
    const get = (name: "suite" | "baseline" | "candidate" | "runner" | "output" | "evidence") => {
      const value = args.values[name];
      if (typeof value !== "string" || !value) throw new Error(`Missing --${name}.`);
      return value;
    };
    if (action === "compare") {
      const result = compareTrials(get("evidence"), repo, get("runner"));
      printLine(JSON.stringify(result));
      return result.eligible ? 0 : 1;
    }
    const v = args.values;
    const policy = typeof v.policy === "string" ? v.policy : undefined;
    if (upgradeCompare && !policy) throw new Error("Missing --policy.");
    if (!policy && (v.task !== undefined || v.base !== undefined))
      throw new Error("--task and --base require --policy.");
    const common = {
      repo,
      candidate: get("candidate"),
      samples: Number(v.samples ?? "2"),
      ...(typeof v.scorer === "string" ? { scorer: v.scorer } : {}),
    };
    const inputs = policy
      ? {
          ...common,
          policy,
          task: task(),
          ...optionalBase(),
          ...(typeof v.suite === "string" ? { suite: v.suite } : {}),
          ...(typeof v.baseline === "string" ? { baseline: v.baseline } : {}),
          ...(typeof v.runner === "string" ? { runner: v.runner } : {}),
        }
      : { ...common, suite: get("suite"), baseline: get("baseline"), runner: get("runner") };
    if (action === "run") {
      const output = get("output");
      if (upgradeCompare && "policy" in inputs) {
        printLine(JSON.stringify(compareUpgrade({ ...inputs, output })), false, Infinity);
        return 0;
      }
      const result =
        "policy" in inputs
          ? runWithPolicy({ ...inputs, output })
          : runTrials({ ...inputs, output });
      printLine(JSON.stringify(result));
      return 0;
    }
    const plan = "policy" in inputs ? previewWithPolicy(inputs) : previewTrials(inputs);
    if (v.json) printLine(JSON.stringify(plan), false, Infinity);
    else {
      printLine(
        `${plan.suite} · ${plan.cases} cases × ${plan.samplesPerCase} samples × 2 versions = ${plan.trials} trials`,
      );
      printLine(`Baseline   ${plan.baseline}`);
      printLine(`Candidate  ${plan.candidate}`);
      printLine(`Runner     ${plan.runner}`);
      printLine(`Scorer     ${plan.scorer ?? "runner score"}`);
      printLine(`Automatic promotion ${plan.autoPromote ? "enabled" : "disabled"}`);
      if ("goal" in plan) {
        const { metric, minimumImprovement, minimumScore } = plan.goal;
        const percent = Number((minimumImprovement * 100).toFixed(8));
        printLine(
          `Team goal  Reduce ${metric} by at least ${percent}% with every score at or above ${minimumScore}/100`,
        );
      }
    }
    return 0;
  }
  if (
    [
      "baseline",
      "candidate",
      "runner",
      "output",
      "evidence",
      "samples",
      "scorer",
      "policy",
      "task",
      "base",
      "stage",
      "version",
      "json",
    ].some((key) => args.values[key] !== undefined)
  )
    throw new Error("Unexpected benchmark option.");
  if (args.positionals[0] === "harvest") {
    const number = (value: unknown) =>
      typeof value === "string" && /^[1-9]\d*$/.test(value) ? Number(value) : NaN;
    const options = {
      repo,
      pr: number(args.values.pr),
      ...(args.values.issue !== undefined ? { issue: number(args.values.issue) } : {}),
      ...(typeof args.values.suite === "string" ? { suite: args.values.suite } : {}),
      ...(typeof args.values.slug === "string" ? { slug: args.values.slug } : {}),
      ...(typeof args.values["prompt-file"] === "string"
        ? { promptFile: args.values["prompt-file"] }
        : {}),
      ...(typeof args.values["criteria-file"] === "string"
        ? { criteriaFile: args.values["criteria-file"] }
        : {}),
    };
    for (const line of harvest(options, new Gh(repo))) printLine(line);
    return 0;
  }
  if (
    ["pr", "suite", "issue", "slug", "prompt-file", "criteria-file"].some(
      (key) => args.values[key] !== undefined,
    )
  ) {
    printLine(usage, true);
    return 2;
  }
  const evalRoot = projectSettingsRoot(repo);
  if (args.positionals[0] === "check") {
    const { problems, problemDetails, scorers, suites } = readEvalFiles(repo);
    for (const problem of problemDetails)
      printLine(
        `${describeValue(problem.path, 2048)}: ${describeValue(problem.message, 2048)}`,
        true,
      );
    if (!problems.length && !scorers.length && !suites.length)
      printLine(`No scorers or benchmarks under ${evalRoot}.`);
    for (const item of scorers)
      printLine(
        `${describeValue(item.slug)}: ${describeValue(item.name)}, ${describeValue(item.target)}, ${item.count} labels`,
      );
    for (const item of suites)
      printLine(
        `${describeValue(item.slug)}: ${describeValue(item.name)}, ${describeValue(item.target)}, ${item.count} tasks`,
      );
    return problems.length ? 1 : 0;
  }
  const status = (p: string) => {
    try {
      return lstatSync(join(repo, p));
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw e;
    }
  };
  const factory = `${evalRoot}/factory.yaml`;
  const files: [string, string][] = [
    [`${evalRoot}/scorers/task-compliance/scorer.md`, taskCompliance],
    [`${evalRoot}/scorers/review-quality/scorer.md`, reviewQuality],
  ];
  // Inspect ancestors before probing descendants to avoid traversing a symlink.
  const check = (p: string, directory: boolean) => {
    const s = status(p);
    if (s && (s.isSymbolicLink() || (directory ? !s.isDirectory() : !s.isFile())))
      throw new Error(`${p}: must be a regular ${directory ? "directory" : "file"}.`);
    return s;
  };
  check(evalRoot, true);
  const existingFactory = check(factory, false);
  if (!existingFactory) {
    const name = JSON.stringify(factoryName(repo));
    files.unshift(
      [
        factory,
        `schemaVersion: "0.2.0"\nname: ${name}\nrepositories: []\nworkerDefaults:\n  model: auto\n`,
      ],
      [`${evalRoot}/workers/coordinator-long/worker.md`, "---\nworkerRole: foreman\n---\n"],
    );
  }
  const dirs = new Set<string>();
  for (const [p] of files) {
    let parent = dirname(p);
    while (parent !== ".") {
      dirs.add(parent);
      parent = dirname(parent);
    }
  }
  for (const dir of [...dirs].sort((a, b) => a.length - b.length)) check(dir, true);
  for (const [p] of files) check(p, false);
  for (const [p, content] of files) {
    if (status(p)) printLine(`Kept   ${p}`);
    else {
      mkdirSync(join(repo, dirname(p)), { recursive: true });
      writeFileSync(join(repo, p), content, { flag: "wx" });
      printLine(`Added  ${p}`);
    }
  }
  return 0;
}
try {
  process.exitCode = main();
} catch (e) {
  const message = describeValue(e instanceof Error ? e.message : e);
  if (harvesting && e instanceof HarvestError && e.message.includes("\n")) {
    for (const line of e.message.split("\n"))
      printLine(
        line.startsWith("caffeine bench harvest:") ? line : `caffeine bench harvest: ${line}`,
        true,
      );
    process.exitCode = e.code;
  } else {
    printLine(
      harvesting
        ? `caffeine bench harvest: ${message}`
        : checking && !message.startsWith(".caffeine:") && !message.startsWith(".caffeine/")
          ? `caffeine bench check: ${message}`
          : message,
      true,
    );
    process.exitCode = e instanceof HarvestError ? e.code : 1;
  }
}
