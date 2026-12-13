import { lstatSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import taskCompliance from "../../scorers/task-compliance/scorer.md" with { type: "text" };
import reviewQuality from "../../scorers/review-quality/scorer.md" with { type: "text" };
import { describeValue, evalRoot, readEvalFiles } from "./eval-files.ts";
import { Gh } from "../score/github.ts";
import { harvest, HarvestError } from "./harvest.ts";
import { factoryName } from "./factory-name.ts";

const usage = "Usage: bean bench check|init|harvest [--repo DIR]";
let checking = false;
const harvesting = process.argv.slice(2).includes("harvest");
const printLine = (value: unknown, error = false) => {
  const line = describeValue(value, 4096);
  if (error) console.error(line); else console.log(line);
};
function main() {
  let args: ReturnType<typeof parseArgs>;
  try { args = parseArgs({ allowPositionals: true, options: { repo: { type: "string" }, pr: { type: "string" }, suite: { type: "string" }, issue: { type: "string" }, slug: { type: "string" }, "prompt-file": { type: "string" }, "criteria-file": { type: "string" }, help: { type: "boolean", short: "h" } }, strict: true }); }
  catch { printLine(harvesting ? `bean bench harvest: ${usage}` : usage, true); return 2; }
  if (args.values.help && !args.positionals.length) { printLine(usage); return 0; }
  if (args.positionals.length !== 1 || !["init", "check", "harvest"].includes(args.positionals[0]!) || args.values.help) { printLine(harvesting ? `bean bench harvest: ${usage}` : usage, true); return 2; }
  checking = args.positionals[0] === "check";
  const repo = resolve(typeof args.values.repo === "string" ? args.values.repo : ".");
  if (args.positionals[0] === "harvest") {
    const number = (value: unknown) => typeof value === "string" && /^[1-9]\d*$/.test(value) ? Number(value) : NaN;
    const options = { repo, pr: number(args.values.pr), ...(args.values.issue !== undefined ? { issue: number(args.values.issue) } : {}), ...(typeof args.values.suite === "string" ? { suite: args.values.suite } : {}), ...(typeof args.values.slug === "string" ? { slug: args.values.slug } : {}), ...(typeof args.values["prompt-file"] === "string" ? { promptFile: args.values["prompt-file"] } : {}), ...(typeof args.values["criteria-file"] === "string" ? { criteriaFile: args.values["criteria-file"] } : {}) };
    for (const line of harvest(options, new Gh(repo))) printLine(line);
    return 0;
  }
  if (["pr", "suite", "issue", "slug", "prompt-file", "criteria-file"].some(key => args.values[key] !== undefined)) { printLine(usage, true); return 2; }
  if (args.positionals[0] === "check") {
    const { problems, problemDetails, scorers, suites } = readEvalFiles(repo);
    for (const problem of problemDetails) printLine(`${describeValue(problem.path, 2048)}: ${describeValue(problem.message, 2048)}`, true);
    if (!problems.length && !scorers.length && !suites.length) printLine("No scorers or benchmarks under .coffee-bean.");
    for (const item of scorers) printLine(`${describeValue(item.slug)}: ${describeValue(item.name)}, ${describeValue(item.target)}, ${item.count} labels`);
    for (const item of suites) printLine(`${describeValue(item.slug)}: ${describeValue(item.name)}, ${describeValue(item.target)}, ${item.count} tasks`);
    return problems.length ? 1 : 0;
  }
  const status = (p: string) => { try { return lstatSync(join(repo, p)); } catch (e) { if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined; throw e; } };
  const factory = `${evalRoot}/factory.yaml`;
  const files: [string, string][] = [
    [`${evalRoot}/scorers/task-compliance/scorer.md`, taskCompliance],
    [`${evalRoot}/scorers/review-quality/scorer.md`, reviewQuality],
  ];
  // Inspect ancestors before probing descendants to avoid traversing a symlink.
  const check = (p: string, directory: boolean) => {
    const s = status(p); if (s && (s.isSymbolicLink() || (directory ? !s.isDirectory() : !s.isFile()))) throw new Error(`${p}: must be a regular ${directory ? "directory" : "file"}.`);
    return s;
  };
  check(evalRoot, true);
  const existingFactory = check(factory, false);
  if (!existingFactory) {
    const name = JSON.stringify(factoryName(repo));
    files.unshift([factory, `schemaVersion: "0.1"\nname: ${name}\nrepositories: []\nworkerDefaults:\n  model: auto\n`], [`${evalRoot}/workers/coordinator-long/worker.md`, "---\nworkerRole: foreman\n---\n"]);
  }
  const dirs = new Set<string>();
  for (const [p] of files) {
    let parent = dirname(p); while (parent !== ".") { dirs.add(parent); parent = dirname(parent); }
  }
  for (const dir of [...dirs].sort((a, b) => a.length - b.length)) check(dir, true);
  for (const [p] of files) check(p, false);
  for (const [p, content] of files) {
    if (status(p)) printLine(`Kept   ${p}`);
    else { mkdirSync(join(repo, dirname(p)), { recursive: true }); writeFileSync(join(repo, p), content, { flag: "wx" }); printLine(`Added  ${p}`); }
  }
  return 0;
}
try { process.exitCode = main(); } catch (e) { const message = describeValue(e instanceof Error ? e.message : e); if (harvesting && e instanceof HarvestError && e.message.includes("\n")) { for (const line of e.message.split("\n")) printLine(line.startsWith("bean bench harvest:") ? line : `bean bench harvest: ${line}`, true); process.exitCode = e.code; } else { printLine(harvesting ? `bean bench harvest: ${message}` : checking && !message.startsWith(".coffee-bean:") && !message.startsWith(".coffee-bean/") ? `bean bench check: ${message}` : message, true); process.exitCode = e instanceof HarvestError ? e.code : 1; } }
