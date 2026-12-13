import { lstatSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import taskCompliance from "../../scorers/task-compliance/scorer.md" with { type: "text" };
import reviewQuality from "../../scorers/review-quality/scorer.md" with { type: "text" };
import { describeValue, evalRoot, readEvalFiles } from "./eval-files.ts";
import { factoryName } from "./factory-name.ts";

const usage = "Usage: bean bench check|init [--repo DIR]";
let checking = false;
const printLine = (value: unknown, error = false) => {
  const line = describeValue(value, 4096);
  if (error) console.error(line); else console.log(line);
};
function main() {
  let args: ReturnType<typeof parseArgs>;
  try { args = parseArgs({ allowPositionals: true, options: { repo: { type: "string" }, help: { type: "boolean", short: "h" } }, strict: true }); }
  catch { printLine(usage, true); return 2; }
  if (args.values.help && !args.positionals.length) { printLine(usage); return 0; }
  if (args.positionals.length !== 1 || !["init", "check"].includes(args.positionals[0]!) || args.values.help) { printLine(usage, true); return 2; }
  checking = args.positionals[0] === "check";
  const repo = resolve(typeof args.values.repo === "string" ? args.values.repo : ".");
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
try { process.exitCode = main(); } catch (e) { const message = describeValue(e instanceof Error ? e.message : e); printLine(checking && !message.startsWith(".coffee-bean:") && !message.startsWith(".coffee-bean/") ? `bean bench check: ${message}` : message, true); process.exitCode = 1; }
