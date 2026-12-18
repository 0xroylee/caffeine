import { projectSettingsRoot } from "../shared/paths.ts";
import { closeSync, lstatSync, mkdirSync, openSync, renameSync, readFileSync, readdirSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Document, isScalar, Scalar, stringify } from "yaml";
import { canonicalYamlFile, yaml } from "../intake-task/factory-settings.ts";
import type { HarvestGithub } from "../score/github.ts";
import { isConfirmedBrief, trustedBriefComments } from "../score/run.ts";
import { splitBrief, trimBlank } from "./harvest-brief.ts";
import { readEvalFiles } from "./eval-files.ts";

export class HarvestError extends Error { code: number; constructor(message: string, code = 1) { super(message); this.code = code; } }
export type HarvestOptions = { repo: string; pr: number; suite?: string; issue?: number; slug?: string; promptFile?: string; criteriaFile?: string };
const slugPattern = /^[a-z0-9][a-z0-9-]*$/;
const shaPattern = /^[a-f0-9]{40}$/i;
export function harvest(o: HarvestOptions, gh: HarvestGithub): string[] {
  const suite = o.suite ?? "past-deliveries";
  if (!Number.isSafeInteger(o.pr) || o.pr < 1 || (o.issue !== undefined && (!Number.isSafeInteger(o.issue) || o.issue < 1)) || !slugPattern.test(suite) || (o.slug !== undefined && !slugPattern.test(o.slug))) throw new HarvestError("invalid number or slug", 2);
  const root = projectSettingsRoot(o.repo), base = `${root}/benchmarks`, dir = `${base}/${suite}`, taskDir = `${dir}/tasks`, manifest = `${dir}/suite.yaml`;
  const stat = (p: string) => { try { return lstatSync(join(o.repo, p)); } catch (e) { if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined; throw e; } };
  const guard = (p: string, directory: boolean) => { const s = stat(p); if (s && (s.isSymbolicLink() || (directory ? !s.isDirectory() : !s.isFile()))) throw new HarvestError(`${p}: must be a regular ${directory ? "directory" : "file"}`); return s; };
  guard(root, true);
  const factory = stat(`${root}/factory.yaml`);
  if (!factory || factory.isSymbolicLink() || !factory.isFile()) throw new HarvestError("run caffeine bench init first", 2);
  guard(base, true); guard(dir, true); guard(taskDir, true); guard(manifest, false);
  const repo = gh.repo(o.repo), pull = gh.harvestPull(repo, o.pr);
  if (pull.state !== "MERGED") throw new HarvestError("pull request is not merged");
  if (!shaPattern.test(pull.mergedCommit ?? "")) throw new HarvestError("missing or invalid merge commit");
  const parent = gh.commitParent(repo, pull.mergedCommit);
  if (!shaPattern.test(parent ?? "")) throw new HarvestError("missing or invalid first parent");
  const issues = [...new Set(pull.issues)].sort((a, b) => a - b);
  if ((issues.length > 1 && o.issue === undefined) || (o.issue !== undefined && !issues.includes(o.issue))) {
    const cause = o.issue === undefined ? "pull request closes several issues; choose one with --issue" : "issue is not a closing issue; choose one with --issue";
    throw new HarvestError([cause, ...issues.map(n => `caffeine bench harvest:   #${n}`)].join("\n"), 2);
  }
  const textFile = (p: string | undefined) => { if (p === undefined) return undefined; const value = trimBlank(readFileSync(p, "utf8")); if (!value.trim()) throw new HarvestError(`${p}: file is empty`); return value; };
  const promptFile = textFile(o.promptFile), criteriaFile = textFile(o.criteriaFile);
  let candidates: string[] = [];
  const selectedIssue = o.issue ?? issues[0];
  if (selectedIssue !== undefined && (promptFile === undefined || criteriaFile === undefined)) {
    const issue = gh.issue(repo, selectedIssue);
    const comment = trustedBriefComments(issue).filter(c => isConfirmedBrief(c.body.split(/\r?\n/, 1)[0] ?? "")).at(-1);
    candidates = [comment?.body, issue.body].filter((s): s is string => !!s?.trim());
  }
  const found = candidates.map(splitBrief).find(x => x.criteria !== undefined);
  const parts = found ?? (candidates[0] ? splitBrief(candidates[0]) : undefined);
  const prompt = promptFile ?? parts?.prompt, criteria = criteriaFile ?? found?.criteria;
  if (!candidates.length && !promptFile?.trim()) throw new HarvestError("missing brief to copy prompt");
  if (!criteria?.trim()) throw new HarvestError("missing success criteria");
  if (!prompt?.trim()) throw new HarvestError("missing brief to copy prompt");
  let slug = o.slug ?? `pr-${o.pr}${(pull.title.match(/[a-z0-9]+/gi) ?? []).slice(0, 6).map(x => `-${x.toLowerCase()}`).join("")}`;
  if (stat(taskDir)) for (const name of readdirSync(join(o.repo, taskDir)).sort()) {
    if (!name.endsWith(".yaml")) continue;
    const path = `${taskDir}/${name}`; guard(path, false);
    try { const data = yaml(canonicalYamlFile(readFileSync(join(o.repo, path), "utf8"), path), path); if ((data["x-caffeine"] as Record<string, unknown> | undefined)?.pullRequest === o.pr) { slug = name.slice(0, -5); break; } } catch { /* Ignore unparseable existing tasks. */ }
  }
  const task = `${taskDir}/${slug}.yaml`, kept = !!guard(task, false);
  const raw = stat(manifest) ? readFileSync(join(o.repo, manifest), "utf8") : undefined;
  const taskEntry = stringify(slug, { lineWidth: 0 }).trimEnd();
  let suiteText: string, suiteAction: string | undefined, previousTasks: unknown[] = [];
  if (raw === undefined) {
    const name = suite === "past-deliveries" ? "Past deliveries" : suite;
    if (readEvalFiles(o.repo).suites.some(s => s.name === name)) throw new HarvestError(`suite name ${name} already exists`);
    suiteText = `name: ${JSON.stringify(name)}\ndescription: Harvested pull requests.\nscopeMode: task\ntasks:\n  - ${taskEntry}\n`;
    suiteAction = `Added  ${manifest}`;
  } else {
    const parsed = yaml(canonicalYamlFile(raw, manifest), manifest);
    if (Object.hasOwn(parsed, "tasks")) {
      if (!Array.isArray(parsed.tasks)) throw new HarvestError("put tasks one entry per line", 2);
      previousTasks = parsed.tasks;
    }
    const lines = raw.split(/(?<=\n)/);
    const index = lines.findIndex(line => /^tasks\s*:/.test(line));
    if (index < 0 && Object.hasOwn(parsed, "tasks")) throw new HarvestError("put tasks one entry per line", 2);
    if (index < 0) suiteText = `${raw}${raw.endsWith("\n") || !raw ? "" : "\n"}tasks:\n  - ${taskEntry}\n`;
    else {
      if (!/^tasks\s*:\s*(?:#.*)?\r?\n?$/.test(lines[index]!)) throw new HarvestError("put tasks one entry per line", 2);
      let end = index + 1, last = index, indent = "  ";
      while (end < lines.length && (/^[ \t]*(?:#.*)?\r?\n?$/.test(lines[end]!) || /^\s+/.test(lines[end]!) || lines[end]!.startsWith("- ") || lines[end]!.startsWith("-\t"))) {
        const line = lines[end]!;
        if (!/^[ \t]*(?:#.*)?\r?\n?$/.test(line)) {
          const m = /^( *)-[ \t]+(?:[a-z0-9][a-z0-9-]*|'[a-z0-9][a-z0-9-]*'|"[a-z0-9][a-z0-9-]*")(?:[ \t]+#.*)?[ \t]*\r?\n?$/.exec(line);
          if (!m) throw new HarvestError("put tasks one entry per line", 2);
          indent = m[1]!; last = end;
        }
        end++;
      }
      if (!Array.isArray(parsed.tasks) || last === index) throw new HarvestError("put tasks one entry per line", 2);
      if ((parsed.tasks as unknown[]).includes(slug)) suiteText = raw;
      else { const before = lines.slice(0, last + 1).join(""); suiteText = `${before}${before.endsWith("\n") ? "" : "\n"}${indent}- ${taskEntry}\n${lines.slice(last + 1).join("")}`; }
    }
    if (suiteText !== raw) suiteAction = `Updated  ${manifest}`;
    const updated = yaml(canonicalYamlFile(suiteText, manifest), manifest);
    if (JSON.stringify({ ...updated, tasks: parsed.tasks }) !== JSON.stringify(parsed)) throw new HarvestError("suite edit changed other fields");
  }
  const verifiedSuite = yaml(canonicalYamlFile(suiteText, manifest), manifest);
  const expectedTasks = previousTasks.includes(slug) ? previousTasks : [...previousTasks, slug];
  if (JSON.stringify(verifiedSuite.tasks) !== JSON.stringify(expectedTasks)) throw new HarvestError("suite task list did not round trip");
  const document = new Document({ title: pull.title, prompt, successCriteria: criteria, tags: ["harvested"], startingRepoRefs: [`github.com:${repo}@${parent}`], "x-caffeine": { pullRequest: o.pr, issues, mergedCommit: pull.mergedCommit } });
  const render = () => document.toString({ lineWidth: 0, defaultStringType: "QUOTE_DOUBLE", defaultKeyType: "PLAIN" });
  for (const [key, value] of [["prompt", prompt], ["successCriteria", criteria]] as const) {
    if (!value.includes("\n")) continue;
    const node = document.get(key, true);
    if (!isScalar(node)) continue;
    node.type = Scalar.BLOCK_LITERAL;
    try { if (yaml(canonicalYamlFile(render(), task), task)[key] !== value) node.type = Scalar.QUOTE_DOUBLE; }
    catch { node.type = Scalar.QUOTE_DOUBLE; }
  }
  const taskText = render();
  const roundtrip = yaml(canonicalYamlFile(taskText, task), task);
  if (roundtrip.title !== pull.title || roundtrip.prompt !== prompt || roundtrip.successCriteria !== criteria) throw new HarvestError("task text did not round trip through YAML");
  const createdFiles: string[] = [], createdDirs: string[] = [];
  const create = (path: string, contents: string) => {
    const fd = openSync(join(o.repo, path), "wx");
    createdFiles.push(path);
    try { writeFileSync(fd, contents); } finally { closeSync(fd); }
  };
  try {
    for (const path of [base, dir, taskDir]) if (!stat(path)) { mkdirSync(join(o.repo, path)); createdDirs.push(path); }
    if (!kept) create(task, taskText);
    if (suiteAction && raw === undefined) create(manifest, suiteText);
    else if (suiteAction) {
      const temp = `${dir}/.harvest-${process.pid}-${Date.now()}.tmp`;
      create(temp, suiteText);
      renameSync(join(o.repo, temp), join(o.repo, manifest));
      createdFiles.pop();
    }
  } catch (error) {
    for (const path of createdFiles.reverse()) try { unlinkSync(join(o.repo, path)); } catch { /* best effort */ }
    for (const path of createdDirs.reverse()) try { rmdirSync(join(o.repo, path)); } catch { /* best effort */ }
    throw error;
  }
  return [...(suiteAction ? [suiteAction] : []), `${kept ? "Kept  " : "Added "} ${task}`, ...(!kept ? ["Read the task file before you commit it: it copies text from the brief."] : [])];
}
