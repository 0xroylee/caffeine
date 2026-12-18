import { projectSettingsRoot } from "../shared/paths.ts";
import { accessSync, constants, lstatSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { canonicalYamlFile, splitFrontmatter, yaml } from "../intake-task/factory-settings.ts";
import { roleIds } from "../routes/resolve.ts";


type Obj = Record<string, unknown>;
type Summary = { slug: string; name: string; target: string; count: number };
const slugPattern = /^[a-z0-9][a-z0-9-]*$/;
const roles: readonly string[] = roleIds.filter(x => x !== "grill");
const text = (x: unknown): x is string => typeof x === "string" && /\S/u.test(x);
const mapping = (x: unknown): x is Obj => !!x && typeof x === "object" && !Array.isArray(x);
const has = (x: Obj, key: string) => Object.hasOwn(x, key);
const inRange = (x: unknown, max: number) => typeof x === "number" && x >= 0 && x <= max;

// Parsed YAML values may contain keys that disable ordinary object coercion.
export function describeValue(value: unknown, limit = 160): string {
  try {
    const result = typeof value === "string" ? value : JSON.stringify(value);
    return (result === undefined ? "unknown value" : result).split("").map(ch => {
      const code = ch.charCodeAt(0);
      if (!(code < 32 || (code >= 127 && code <= 159) || code === 0x2028 || code === 0x2029)) return ch;
      if (ch === "\n") return "\\n";
      if (ch === "\r") return "\\r";
      if (ch === "\t") return "\\t";
      return `\\u${ch.charCodeAt(0).toString(16).padStart(4, "0")}`;
    }).join("").slice(0, limit);
  } catch { return "unprintable value"; }
}

type Problem = { path: string; owner: string | null; message: string };
export function readEvalFiles(repo: string, inspectItem?: (path: string) => void, scorerCapture?: { slug: string; raw?: string; parsed?: { value: Obj; body: string } }) {
  const evalRoot = projectSettingsRoot(repo);
  const records: Problem[] = [], scorers: Summary[] = [], suites: Summary[] = [];
  const ownerOf = (p: string): string | null => {
    const parts = p.split("/");
    return parts[0] === evalRoot && (parts[1] === "scorers" || parts[1] === "benchmarks") && parts.length >= 3
      ? parts.slice(0, 3).join("/") : null;
  };
  const problem = (path: string, message: string) => records.push({ path, owner: ownerOf(path), message });
  const result = () => ({
    problems: records.map(p => `${describeValue(p.path, 2048)}: ${describeValue(p.message, 2048)}`),
    problemDetails: records,
    scorers: scorers.filter(item => !records.some(p => p.owner === `${evalRoot}/scorers/${item.slug}`)),
    suites: suites.filter(item => !records.some(p => p.owner === `${evalRoot}/benchmarks/${item.slug}`)),
  });
  const guard = (p: string, action: () => void) => {
    try { inspectItem?.(p); action(); }
    catch (e) { problem(p, describeValue(e instanceof Error ? e.message : e)); }
  };
  const names: { kind: "scorers" | "benchmarks"; slug: string; name: string; path: string }[] = [];
  const ioErrors = new Set<string>();
  const cannotRead = (p: string, e: unknown) => {
    if (ioErrors.has(p)) return;
    ioErrors.add(p);
    problem(p, `cannot read (${(e as NodeJS.ErrnoException).code ?? "UNKNOWN"}).`);
  };
  const stat = (p: string) => {
    try { return lstatSync(join(repo, p)); }
    catch (e) { if ((e as NodeJS.ErrnoException).code !== "ENOENT") cannotRead(p, e); return undefined; }
  };
  const readDirectory = (p: string) => {
    try { return readdirSync(join(repo, p)).sort(); }
    catch (e) { cannotRead(p, e); return []; }
  };
  const safe = (p: string, kind: "file" | "directory") => {
    const s = stat(p);
    if (!s) return false;
    if (s.isSymbolicLink() || (kind === "file" ? !s.isFile() : !s.isDirectory())) { problem(p, `must be a regular ${kind}.`); return false; }
    return true;
  };
  const keys = (v: Obj, allowed: string[], refused: string[], p: string) => {
    for (const k of Object.keys(v)) {
      if (refused.includes(k)) problem(p, `Caffeine does not act on ${describeValue(k)}; remove it.`);
      else if (!allowed.includes(k) && !k.startsWith("x-")) problem(p, `unknown field ${describeValue(k)}.`);
    }
  };
  const obj = (v: unknown, p: string): Obj => { if (!mapping(v)) { problem(p, "expected a mapping."); return {}; } return v; };
  const required = (v: unknown, k: string, p: string) => { if (!text(v)) problem(p, `${k} must be a non-empty string.`); };
  const role = (v: unknown, p: string) => { if (typeof v !== "string" || !roles.includes(v)) problem(p, `invalid worker ${describeValue(v)}.`); };
  const unique = (a: unknown[], label: string, p: string) => { if (new Set(a).size !== a.length) problem(p, `${label} must be unique.`); };
  const target = (v: Obj, key: string, p: string) => {
    if (has(v, key) === has(v, "scopeMode")) problem(p, `Set exactly one of ${key} or scopeMode.`);
    if (has(v, "scopeMode") && v.scopeMode !== "task") problem(p, "scopeMode must be task.");
  };
  const parse = (p: string, scorer = false): { value: Obj; body: string } | undefined => {
    if (!safe(p, "file")) { if (!stat(p) && !ioErrors.has(p)) problem(p, "missing file."); return; }
    let raw: string;
    try { raw = readFileSync(join(repo, p), "utf8"); }
    catch (e) { cannotRead(p, e); return; }
    try {
      const split = scorer ? splitFrontmatter(raw, p) : { settings: canonicalYamlFile(raw, p), body: "" };
      const value = yaml(split.settings, p);
      return { value, body: split.body };
    } catch (e) { const message = (e as Error).message; problem(p, message.startsWith(`${p}:`) ? message.slice(p.length + 1).trimStart() : message); return; }
  };
  const list = (p: string) => safe(p, "directory") ? readDirectory(p) : [];
  // Inspect every entry without traversing links, even in unexpected subdirectories.
  const scan = (p: string): void => {
    const s = stat(p); if (!s) return;
    if (s.isSymbolicLink() || (!s.isDirectory() && !s.isFile())) { problem(p, "must be a regular file or directory."); return; }
    if (s.isDirectory()) for (const name of readDirectory(p)) scan(`${p}/${name}`);
  };
  const root = stat(evalRoot);
  if (ioErrors.has(evalRoot)) return result();
  if (root && (!root.isDirectory() || root.isSymbolicLink())) { problem(evalRoot, "must be a regular directory."); return result(); }
  if (root) {
    try { accessSync(join(repo, evalRoot), constants.R_OK | constants.X_OK); }
    catch (e) { cannotRead(evalRoot, e); return result(); }
    readDirectory(evalRoot); if (ioErrors.has(evalRoot)) return result();
  }
  for (const kind of ["scorers", "benchmarks"]) { const p = `${evalRoot}/${kind}`; scan(p); }
  const validateScorer = (parsed: { value: Obj; body: string }, p: string) => {
    const v = parsed.value; keys(v, ["name", "description", "workers", "scopeMode", "output", "labels", "passingScore", "samplingRate", "model"], ["stages", "runner", "secrets", "mcpServers"], p);
    required(v.name, "name", p); if (v.description != null && typeof v.description !== "string") problem(p, "invalid description.");
    target(v, "workers", p);
    if (has(v, "workers")) { if (!Array.isArray(v.workers) || !v.workers.length) problem(p, "workers must be a non-empty list."); else { v.workers.forEach(x => role(x, p)); unique(v.workers, "workers", p); } }
    if (has(v, "output") && v.output !== "classification") problem(p, "output must be classification.");
    if (has(v, "model")) required(v.model, "model", p);
    if (!parsed.body.trim()) problem(p, "Write the rubric below the settings.");
    if (!inRange(v.passingScore, 1)) problem(p, "passingScore runs from 0 to 1.");
    if (has(v, "samplingRate") && !inRange(v.samplingRate, 100)) problem(p, "samplingRate runs from 0 to 100.");
    const labels = Array.isArray(v.labels) ? v.labels.map(x => obj(x, p)) : [];
    if (labels.length < 2) problem(p, "Give at least two labels.");
    for (const l of labels) { keys(l, ["value", "score", "description"], [], p); required(l.value, "value", p); if (!inRange(l.score, 1)) problem(p, "label score runs from 0 to 1."); if (l.description != null && typeof l.description !== "string") problem(p, "invalid description."); }
    unique(labels.map(l => l.value), "label values", p);
    if (inRange(v.passingScore, 1) && labels.length && labels.every(l => inRange(l.score, 1))) {
      const passing = labels.filter(l => (l.score as number) >= (v.passingScore as number)).length;
      if (!passing || passing === labels.length) problem(p, "At least one label has to pass and at least one has to fail.");
    }
  };
  for (const name of list(`${evalRoot}/scorers`)) {
    if (scorerCapture?.raw !== undefined && scorerCapture.slug === name) continue;
    const dir = `${evalRoot}/scorers/${name}`;
    guard(dir, () => {
    if (!slugPattern.test(name)) problem(dir, "invalid folder name.");
    if (!safe(dir, "directory")) return;
    const p = `${dir}/scorer.md`, parsed = parse(p, true); if (!parsed) return;
    if (text(parsed.value.name)) names.push({ kind: "scorers", slug: name, name: parsed.value.name, path: p });
    validateScorer(parsed, p);
    if (scorerCapture?.slug === name && scorerCapture.raw === undefined) scorerCapture.parsed = parsed;
    const v = parsed.value;
    const labels = Array.isArray(v.labels) ? v.labels.filter(mapping) : [];
    if (text(v.name)) scorers.push({ slug: name, name: v.name, target: Array.isArray(v.workers) ? v.workers.filter((x): x is string => typeof x === "string" && roles.includes(x)).join(", ") : "whole task", count: labels.length });
    });
  }
  if (scorerCapture?.raw !== undefined) {
    const p = `${evalRoot}/scorers/${scorerCapture.slug}/scorer.md`;
    try {
      const split = splitFrontmatter(scorerCapture.raw, p);
      const parsed = { value: yaml(split.settings, p), body: split.body };
      validateScorer(parsed, p);
      scorerCapture.parsed = parsed;
    } catch (e) {
      const message = (e as Error).message;
      problem(p, message.startsWith(`${p}:`) ? message.slice(p.length + 1).trimStart() : message);
    }
  }
  for (const name of list(`${evalRoot}/benchmarks`)) {
    const dir = `${evalRoot}/benchmarks/${name}`;
    guard(dir, () => {
    if (!slugPattern.test(name)) problem(dir, "invalid folder name.");
    if (!safe(dir, "directory")) return;
    // Validate task contents even if the manifest cannot establish a task list.
    const p = `${dir}/suite.yaml`, parsed = parse(p);
    const v = parsed?.value ?? {};
    if (text(v.name)) names.push({ kind: "benchmarks", slug: name, name: v.name, path: p });
    if (parsed) guard(p, () => {
    keys(v, ["name", "description", "worker", "scopeMode", "configurations", "tasks"], ["stage", "correctnessScorer"], p);
    required(v.name, "name", p); if (v.description != null && typeof v.description !== "string") problem(p, "invalid description.");
    target(v, "worker", p); if (has(v, "worker")) role(v.worker, p);
    if (has(v, "configurations")) {
      if (!Array.isArray(v.configurations) || !v.configurations.length) problem(p, "configurations must be a non-empty list.");
      else { const configs = v.configurations.map(x => obj(x, p)); unique(configs.map(x => x.name), "configuration names", p);
        for (const c of configs) { keys(c, ["name", "workers"], [], p); required(c.name, "configuration name", p);
          if (has(c, "workers")) { if (!Array.isArray(c.workers)) problem(p, "workers must be a list."); else for (const item of c.workers) {
            const w = obj(item, p); keys(w, ["worker", "model", "harness"], [], p); role(w.worker, p);
            if (has(w, "model") === has(w, "harness")) problem(p, "Set exactly one of model or harness.");
            if (has(w, "model")) required(w.model, "model", p);
            if (has(w, "harness")) { const h = obj(w.harness, p); keys(h, ["type", "model"], ["auth"], p); required(h.type, "harness.type", p); required(h.model, "harness.model", p); }
          } }
        }
      }
    }
    });
    let tasks: unknown[] = [];
    let taskListKnown = !!parsed;
    if (parsed && has(v, "tasks")) { if (!Array.isArray(v.tasks)) { problem(p, "tasks must be a list."); taskListKnown = false; } else tasks = v.tasks; }
    if (taskListKnown) unique(tasks, "tasks", p);
    for (const t of tasks) if (typeof t !== "string" || !slugPattern.test(t)) problem(p, "invalid task slug.");
    const taskDir = `${dir}/tasks`;
    const taskDirStat = stat(taskDir);
    const taskDirSafe = !ioErrors.has(taskDir) && (!taskDirStat || (taskDirStat.isDirectory() && !taskDirStat.isSymbolicLink()));
    for (const f of list(taskDir)) {
      const fp = `${taskDir}/${f}`;
      guard(fp, () => {
      if (!safe(fp, "file")) return;
      if (!f.endsWith(".yaml")) { problem(fp, "task files end in .yaml."); return; }
      const stem = f.slice(0, -5); if (!slugPattern.test(stem)) problem(fp, "invalid task slug.");
      if (taskListKnown && !tasks.includes(stem)) problem(fp, "task is not listed in suite.yaml.");
      const task = parse(fp); if (!task) return; const t = task.value;
      keys(t, ["title", "prompt", "successCriteria", "tags", "startingRepoRefs"], [], fp);
      for (const k of ["title", "prompt", "successCriteria"]) required(t[k], k, fp);
      if (has(t, "tags") && (!Array.isArray(t.tags) || t.tags.some(x => typeof x !== "string"))) problem(fp, "tags must be a list of strings.");
      if (has(t, "startingRepoRefs")) { if (!Array.isArray(t.startingRepoRefs)) problem(fp, "startingRepoRefs must be a list."); else for (const ref of t.startingRepoRefs) {
        if (typeof ref === "string") { if (!/^[^\s/:@]+:[^\s/:@]+(\/[^\s/:@]+)+@[0-9a-fA-F]{40}$/.test(ref)) problem(fp, "invalid startingRepoRefs entry."); }
        else { const r = obj(ref, fp); keys(r, ["codeForge", "owner", "repo", "ref"], [], fp); required(r.codeForge, "codeForge", fp);
          if (typeof r.owner !== "string" || !/^[^\s/:@]+(\/[^\s/:@]+)*$/.test(r.owner) || typeof r.repo !== "string" || !/^[^\s/:@]+$/.test(r.repo) || typeof r.ref !== "string" || !/^[0-9a-fA-F]{40}$/.test(r.ref)) problem(fp, "invalid startingRepoRefs entry."); }
      } }
      });
    }
    for (const t of tasks) if (typeof t === "string" && slugPattern.test(t) && taskDirSafe && !ioErrors.has(taskDir)) {
      const taskPath = `${taskDir}/${t}.yaml`;
      if (!stat(taskPath) && !ioErrors.has(taskPath)) problem(taskPath, "listed task is missing.");
    }
    if (text(v.name)) suites.push({ slug: name, name: v.name, target: text(v.worker) ? v.worker : "whole task", count: tasks.length });
    });
  }
  for (const item of names) {
    if (names.filter(x => x.kind === item.kind && x.name === item.name).length > 1) problem(item.path, `name ${describeValue(item.name)} is not unique.`);
  }
  return result();
}

/** Validate the selected scorer with the same rules as bench check. */
export function readScorer(repo: string, slug: string, starter?: string) {
  const evalRoot = projectSettingsRoot(repo);
  const path = `${evalRoot}/scorers/${slug}/scorer.md`;
  let bytes: Buffer | undefined, missing = false;
  try { bytes = readFileSync(join(repo, path)); }
  catch (error) { missing = (error as NodeJS.ErrnoException).code === "ENOENT"; }
  const builtin = missing && starter !== undefined;
  if (builtin) bytes = Buffer.from(starter!);
  const capture: { slug: string; raw?: string; parsed?: { value: Obj; body: string } } = { slug, ...(builtin ? { raw: starter } : {}) };
  const check = readEvalFiles(repo, undefined, capture);
  const owner = `${evalRoot}/scorers/${slug}`;
  const problems = check.problemDetails.filter(p => p.owner === null || p.owner === owner).map(p => `${describeValue(p.path, 2048)}: ${describeValue(p.message, 2048)}`);
  return { parsed: capture.parsed, problems, builtin, hash: bytes && createHash("sha256").update(bytes).digest("hex"), exists: !!bytes };
}
