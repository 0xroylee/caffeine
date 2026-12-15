import { lstatSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import taskCompliance from "../../scorers/task-compliance/scorer.md" with { type: "text" };
import reviewQuality from "../../scorers/review-quality/scorer.md" with { type: "text" };
import { describeValue, evalRoot, readEvalFiles } from "./eval-files.ts";
import { Gh } from "../score/github.ts";
import { harvest, HarvestError } from "./harvest.ts";
import { factoryName } from "./factory-name.ts";
import { compareTrials, runTrials } from "./trials.ts";
import { policyRunner, propose, runWithPolicy } from "../upgrade/upgrade.ts";
import { rollback, status as upgradeStatus } from "../upgrade/state.ts";
import { readFileSync } from "node:fs";
import type { Task } from "../intake-task/repo-config.ts";

const usage = "Usage: bean bench check|init|harvest|run|compare|upgrade [--repo DIR]";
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
        help: { type: "boolean", short: "h" },
      },
      strict: true,
    });
  } catch {
    printLine(harvesting ? `bean bench harvest: ${usage}` : usage, true);
    return 2;
  }
  if (args.values.help && !args.positionals.length) {
    printLine(usage);
    return 0;
  }
  if (
    (!(
      ["init", "check", "harvest", "run", "compare"].includes(args.positionals[0]!) &&
      args.positionals.length === 1
    ) &&
      !(
        args.positionals[0] === "upgrade" &&
        args.positionals.length === 2 &&
        ["propose", "status", "rollback"].includes(args.positionals[1]!)
      )) ||
    args.values.help
  ) {
    printLine(harvesting ? `bean bench harvest: ${usage}` : usage, true);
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
  if (args.positionals[0] === "upgrade") {
    const command = args.positionals[1];
    const accepted =
      command === "propose"
        ? ["repo", "task", "base", "stage", "prompt-file", "evidence", "output"]
        : command === "rollback"
          ? ["repo", "version"]
          : ["repo"];
    if (Object.keys(args.values).some((key) => !accepted.includes(key)))
      throw new Error("Unexpected upgrade option.");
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
  if (args.positionals[0] === "run" || args.positionals[0] === "compare") {
    const accepted =
      args.positionals[0] === "run"
        ? [
            "repo",
            "suite",
            "baseline",
            "candidate",
            "runner",
            "output",
            "samples",
            "scorer",
            "policy",
            "task",
            "base",
          ]
        : ["repo", "runner", "evidence"];
    if (Object.keys(args.values).some((key) => !accepted.includes(key)))
      throw new Error("Unexpected benchmark option.");
    const get = (name: "suite" | "baseline" | "candidate" | "runner" | "output" | "evidence") => {
      const value = args.values[name];
      if (typeof value !== "string" || !value) throw new Error(`Missing --${name}.`);
      return value;
    };
    if (args.positionals[0] === "run") {
      const policy = typeof args.values.policy === "string" ? args.values.policy : undefined;
      if (!policy && (args.values.task !== undefined || args.values.base !== undefined))
        throw new Error("--task and --base require --policy.");
      const options = {
        repo,
        suite: get("suite"),
        baseline: get("baseline"),
        candidate: get("candidate"),
        runner:
          typeof args.values.runner === "string"
            ? args.values.runner
            : policy
              ? policyRunner(policy, repo)
              : get("runner"),
        output: get("output"),
        samples: Number(args.values.samples ?? "2"),
        ...(typeof args.values.scorer === "string" ? { scorer: args.values.scorer } : {}),
      };
      printLine(
        JSON.stringify(
          policy
            ? runWithPolicy({ ...options, policy, task: task(), ...optionalBase() })
            : runTrials(options),
        ),
      );
    } else {
      const result = compareTrials(get("evidence"), repo, get("runner"));
      printLine(JSON.stringify(result));
      return result.eligible ? 0 : 1;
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
  if (args.positionals[0] === "check") {
    const { problems, problemDetails, scorers, suites } = readEvalFiles(repo);
    for (const problem of problemDetails)
      printLine(
        `${describeValue(problem.path, 2048)}: ${describeValue(problem.message, 2048)}`,
        true,
      );
    if (!problems.length && !scorers.length && !suites.length)
      printLine("No scorers or benchmarks under .coffee-bean.");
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
        `schemaVersion: "0.1"\nname: ${name}\nrepositories: []\nworkerDefaults:\n  model: auto\n`,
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
        line.startsWith("bean bench harvest:") ? line : `bean bench harvest: ${line}`,
        true,
      );
    process.exitCode = e.code;
  } else {
    printLine(
      harvesting
        ? `bean bench harvest: ${message}`
        : checking && !message.startsWith(".coffee-bean:") && !message.startsWith(".coffee-bean/")
          ? `bean bench check: ${message}`
          : message,
      true,
    );
    process.exitCode = e instanceof HarvestError ? e.code : 1;
  }
}
