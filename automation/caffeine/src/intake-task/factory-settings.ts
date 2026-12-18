import { settingsRoots } from "../shared/paths.ts";
import { validateRouting, type Routing } from "../routes/adaptive.ts";
import { IncompatibleRuntime, runtimeName, type RuntimeName } from "../shared/runtime-selection.ts";
import { parseWorkflowPolicy, type WorkflowPolicy } from "../workflow/policy.ts";
import { resolveBlueprint } from "../workflow/blueprint.ts";
import type { ReviewScope } from "./repo-config.ts";
import { CST, Lexer, Parser, isAlias, isMap, isPair, isScalar, isSeq, parseDocument, visit } from "yaml";
import { Effect } from "effect";
import { resolveRoutes, validateOverride } from "../routes/resolve.ts";
import type { RoleId, RouteLayer, RouteOverride, RouteLayers } from "../routes/resolve.ts";
import { skillEntryPath, validSkillName } from "./skill-scope.ts";
import type { ProjectSkill, WorkerSkillsPin } from "./worker-skills.ts";
import { excludedSkillCompanion, validSkillFilePath } from "./worker-skill-paths.ts";

const roles = ["coordinator-short", "coordinator-long", "plan", "plan-specialist", "build", "build-mechanical", "review"] as const;
const specPaths = ["workers", "skills", "stages", "automations", "runners", "webhooks"];
type Entry = { mode: string; type: string; id: string };
type Obj = Record<string, unknown>;
const fail = (path: string, message: string): never => { throw new Error(`${path}: ${message}`); };
const contextual = (path: string, error: unknown): Error => {
  const message = error instanceof Error ? error.message : String(error);
  const detail = message.startsWith(`${path}:`) ? message : `${path}: ${message}`;
  return error instanceof IncompatibleRuntime ? new IncompatibleRuntime(detail) : new Error(detail);
};
const object = (v: unknown, p: string): Obj => v && typeof v === "object" && !Array.isArray(v) ? v as Obj : fail(p, "expected a mapping.");
const string = (v: unknown, p: string) => { if (typeof v !== "string" || !v.trim()) fail(p, "expected a non-empty string."); };
const fields = (v: Obj, allowed: string[], unenforced: string[], p: string) => {
  for (const k of Object.keys(v)) {
    if (unenforced.includes(k)) fail(p, `Caffeine does not act on ${k}; remove it.`);
    if (!allowed.includes(k) && !k.startsWith("x-")) fail(p, `unknown field ${k}.`);
  }
};
const noNestedNamespace = (v: unknown, p: string, seen = new Set<object>()): void => {
  if (!v || typeof v !== "object" || seen.has(v)) return;
  seen.add(v);
  if (Array.isArray(v)) { v.forEach(x => noNestedNamespace(x, p, seen)); return; }
  for (const [k, x] of Object.entries(v)) {
    if (k === "x-caffeine") fail(p, "x-caffeine is not allowed here.");
    noNestedNamespace(x, p, seen);
  }
};
function jsonTree(value: unknown, path: string, ancestors = new Set<object>()): void {
  if (value === null || typeof value === "string" || typeof value === "boolean") return;
  if (typeof value === "number" && Number.isFinite(value)) return;
  if (typeof value !== "object" || ancestors.has(value)) fail(path, "expected JSON data.");
  const item = value as object;
  if (!Array.isArray(item) && Object.getPrototypeOf(item) !== Object.prototype && Object.getPrototypeOf(item) !== null) fail(path, "expected JSON data.");
  ancestors.add(item);
  for (const child of Object.values(item)) jsonTree(child, path, ancestors);
  ancestors.delete(item);
}
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonical((value as Obj)[key])}`).join(",")}}`;
  return JSON.stringify(value);
}
// Only committed factory routes may inherit a provider when they specify a model.
export function resolveFactoryRoutes(layers: RouteLayers) {
  const earlier = resolveRoutes({ host: layers.host });
  const routes: RouteLayer = { ...layers.repo?.routes };
  const inherited = new Set<RoleId>();
  for (const role of roles) {
    const override = routes[role];
    if (override?.model !== undefined && override.provider === undefined) {
      inherited.add(role);
      routes[role] = { ...override, provider: earlier[role].route.provider };
    }
  }
  const resolved = resolveRoutes({ ...layers, repo: { ...layers.repo, routes } });
  for (const role of inherited) {
    if (resolved[role].sources.provider === "repo") resolved[role].sources.provider = earlier[role].sources.provider;
  }
  return resolved;
}
function printable(text: string, path: string): void {
  // YAML 1.2 permits only these source characters.
  // eslint-disable-next-line no-control-regex
  if (/[^\u0009\u000A\u000D\u0020-\u007E\u0085\u00A0-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/u.test(text)) fail(path, "invalid YAML source character.");
}
export function sourceTokens(text: string, path: string): void {
  let offset = 0;
  let scalarText = false;
  for (const token of new Lexer().lex(text)) {
    // The lexer marks plain and block scalar content with a synthetic token.
    if (scalarText) {
      if (token.includes("\uFEFF")) fail(path, "BOM in unquoted scalar is not accepted.");
      offset += token.length;
      scalarText = false;
      continue;
    }
    const kind = CST.tokenType(token);
    switch (kind) {
      case "scalar": scalarText = true; continue;
      case "doc-mode": continue;
      case "flow-error-end": return fail(path, "invalid YAML flow ending.");
      case "directive-line": case "alias": case "anchor": case "tag":
        return fail(path, `YAML ${kind} ${token} is not accepted.`);
      case "byte-order-mark":
        if (offset !== 0) fail(path, "BOM outside the start is not accepted.");
        break;
      case "double-quoted-scalar":
        if (/(?:^|[^\\])(?:\\\\)*\\[\r\n]/.test(token)) fail(path, "escaped line break in double-quoted scalar is not accepted.");
        break;
      case "single-quoted-scalar": break;
      case null: case "comment": case "newline": case "space":
      case "doc-start": case "doc-end": case "seq-item-ind": case "explicit-key-ind":
      case "map-value-ind": case "flow-map-start": case "flow-map-end":
      case "flow-seq-start": case "flow-seq-end": case "comma": case "block-scalar-header":
        if (token.includes("\uFEFF")) fail(path, `BOM in YAML ${kind ?? "text"} is not accepted.`);
        break;
      default: fail(path, `unknown YAML token ${String(kind)}.`);
    }
    offset += token.length;
  }
}
export function canonicalYamlFile(text: string, path: string): string {
  printable(text, path);
  if (text.startsWith("\uFEFF\uFEFF")) fail(path, "multiple leading BOMs are not accepted.");
  return text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
}
function checkFlowIndent(text: string, path: string): void {
  for (const document of new Parser().parse(text)) {
    if (document.type !== "document") continue;
    CST.visit(document, (item, itemPath) => {
      if (itemPath.length === 0) return;
      const parent = CST.visit.parentCollection(document, itemPath);
      if (parent.type !== "block-map" && parent.type !== "block-seq") return;
      for (const node of [item.key, item.value]) {
        if (node?.type !== "flow-collection") continue;
        const end = node.end[0];
        const lineStart = end ? text.lastIndexOf("\n", end.offset - 1) + 1 : 0;
        const indent = /^ */.exec(text.slice(lineStart, end?.offset))![0].length;
        if (end && (end.type === "flow-map-end" || end.type === "flow-seq-end") &&
            lineStart > node.offset && indent <= parent.indent) {
          fail(path, "flow collection closing indicator must be indented past its parent.");
        }
      }
    });
  }
}
export function parseYamlDocument(text: string, path: string, scan = sourceTokens, parse = parseDocument) {
  scan(text, path);
  checkFlowIndent(text, path);
  const doc = parse(text, { uniqueKeys: true, version: "1.2" });
  const directives = doc.directives;
  if (!directives || directives.yaml.explicit !== false || directives.yaml.version !== "1.2" ||
      Object.keys(directives.tags).length !== 1 || directives.tags["!!"] !== "tag:yaml.org,2002:") {
    fail(path, "YAML directives are not accepted.");
  }
  return doc;
}
export function yaml(text: string, path: string): Obj {
  const doc = parseYamlDocument(text, path);
  if (doc.errors.length || doc.warnings.length) fail(path, `invalid YAML: ${(doc.errors[0] ?? doc.warnings[0])!.message}`);
  const maps: { node: ReturnType<typeof doc.createNode>; key: string }[] = [];
  visit(doc, (_position, node, ancestors) => {
    if (node === null && ancestors.length === 1) return;
    const pair = [...ancestors].reverse().find(isPair);
    const key = pair && isScalar(pair.key) ? String(pair.key.value) : "<root>";
    if (isAlias(node)) fail(path, `alias at key ${key} is not accepted.`);
    if (!isMap(node) && !isSeq(node) && !isPair(node) && !isScalar(node)) fail(path, `unsupported YAML node at key ${key}.`);
    if (node && typeof node === "object" && "anchor" in node && node.anchor) fail(path, `anchor at key ${key} is not accepted.`);
    if (node && typeof node === "object" && "tag" in node && node.tag) fail(path, `tag at key ${key} is not accepted.`);
    if (isScalar(node) && typeof node.value === "string" && !node.value.isWellFormed()) fail(path, `ill-formed Unicode at key ${JSON.stringify(key)}.`);
    if (isScalar(node) && node.value !== null && typeof node.value !== "string" && typeof node.value !== "boolean" && !(typeof node.value === "number" && Number.isFinite(node.value))) fail(path, `invalid scalar at key ${key}.`);
    if (isMap(node)) maps.push({ node, key });
  });
  for (const { node, key } of maps) {
    if (isMap(node)) {
      const keys = new Set<unknown>();
      for (const item of node.items) {
        const label = isScalar(item.key) ? String(item.key.value) : String(item.key ?? "null");
        if (!isScalar(item.key) || typeof item.key.value !== "string" || item.key.value === "<<" || (item.key.type === "PLAIN" && /^\d{4}-\d{2}-\d{2}(?:$|[Tt \t])/.test(item.key.value))) fail(path, `invalid mapping key ${label}; expected a string key.`);
        // Normalize the old extension before duplicate detection. Never rewrite scalar values.
        if (isScalar(item.key) && item.key.value === "x-coffee-bean") item.key.value = "x-caffeine";
        const resolved = isScalar(item.key) ? item.key.value : undefined;
        if (keys.has(resolved)) fail(path, `duplicate mapping key ${label}.`);
        keys.add(resolved);
      }
      const converted: unknown = node.toJS(doc);
      if (converted && typeof converted === "object" && (Object.getPrototypeOf(converted) === Object.prototype || Object.getPrototypeOf(converted) === null) && node.items.length !== Object.keys(converted).length) {
        const labels = node.items.map(pair => isScalar(pair.key) ? String(pair.key.value) : String(pair.key)).join(", ");
        fail(path, `mapping key collision at ${key}: ${labels}.`);
      }
    }
  }
  const value = doc.contents === null ? {} : doc.toJS();
  jsonTree(value, path);
  return object(value, path);
}
function skillNames(value: unknown, path: string): string[] {
  if (!Array.isArray(value) || !value.every(validSkillName) || new Set(value).size !== value.length)
    return fail(path, "expected a list of unique lowercase skill names.");
  return value;
}

function factory(text: string, p: string): {requiredChecks: string[]; reviewScopes?: ReviewScope[]; runtime?: RuntimeName; blueprint?: unknown; routing?: Routing; workflowPolicy?: WorkflowPolicy; skills?: string[]} {
  const f = yaml(canonicalYamlFile(text, p), p);
  for (const [k, value] of Object.entries(f)) if (k !== "x-caffeine" && k !== "blueprint") noNestedNamespace(value, p);
  fields(f, ["schemaVersion", "name", "description", "repositories", "codeForges", "workerDefaults", "x-caffeine", "blueprint"], ["secrets", "mcpServers", "networkPolicy", "cloudProviders", "integrations", "scorerDefaults"], p);
  if (f.schemaVersion !== "0.1") fail(p, 'schemaVersion must be the string "0.1".');
  string(f.name, p);
  if (f.description != null && typeof f.description !== "string") fail(p, "invalid description.");
  if (!Array.isArray(f.repositories)) fail(p, "repositories must be a list.");
  const repos = f.repositories as unknown[];
  for (const item of repos) {
    const r = object(item, p); fields(r, ["owner", "name", "codeForge"], ["deferred"], p);
    string(r.owner, p); string(r.name, p); if (r.codeForge !== undefined) string(r.codeForge, p); noNestedNamespace(r, p);
  }
  const repoKeys = repos.map(canonical);
  if (new Set(repoKeys).size !== repoKeys.length) fail(p, "repositories must be unique.");
  if (f.codeForges !== undefined) {
    if (!Array.isArray(f.codeForges) || new Set(f.codeForges).size !== f.codeForges.length) fail(p, "codeForges must be a list of unique strings.");
    (f.codeForges as unknown[]).forEach(x => string(x, p));
    if ((f.codeForges as unknown[]).length > 1 && repos.some(item => !Object.hasOwn(item as Obj, "codeForge"))) fail(p, "repositories require codeForge when codeForges has multiple entries.");
  }
  const d = object(f.workerDefaults, p);
  if (d.model !== "auto" || Object.keys(d).some(k => k === "x-caffeine" || (k !== "model" && !k.startsWith("x-")))) fail(p, "workerDefaults must be {model: auto}; a literal default would move every unlisted role onto one model.");
  const ext = f["x-caffeine"] === undefined ? {} : object(f["x-caffeine"], p);
  if (Object.keys(ext).some(k => !["requiredChecks", "reviewScopes", "runtime", "workflowPolicy", "routing", "skills"].includes(k))) fail(p, "unknown field x-caffeine.");
  const checks = ext.requiredChecks ?? [];
  if (!Array.isArray(checks) || new Set(checks).size !== checks.length || checks.some(x => typeof x !== "string" || !/^\S(?:[\s\S]*\S)?(?![\s\S])/u.test(x))) fail(p, "invalid x-caffeine.requiredChecks.");
  const settings = {
    requiredChecks: checks as string[],
    ...(Object.hasOwn(f, "blueprint") ? { blueprint: f.blueprint } : {}),
    ...(Object.hasOwn(ext,"routing") ? {routing:validateRouting(ext.routing)} : {}),
    ...(ext.workflowPolicy === undefined && !Object.hasOwn(ext, "workflowPolicy") ? {} : { workflowPolicy: parseWorkflowPolicy(ext.workflowPolicy, p + " x-caffeine.workflowPolicy") }),
    ...(ext.runtime === undefined ? {} : { runtime: runtimeName(ext.runtime) }),
    ...(Object.hasOwn(ext, "skills") ? { skills: skillNames(ext.skills, p + " x-caffeine.skills") } : {}),
  };
  if (ext.reviewScopes === undefined) return settings;
  const path = p + " x-caffeine.reviewScopes";
  if (!Array.isArray(ext.reviewScopes)) return fail(path, "expected a list.");
  const ids = new Set<string>();
  const reviewScopes = ext.reviewScopes.map((item, index): ReviewScope => {
    const at = path + "[" + index + "]";
    const scope = object(item, at);
    if (Object.keys(scope).some(k => !["id", "when", "focus", "mode"].includes(k)))
      fail(at, "unknown review scope field.");
    if (typeof scope.id !== "string" || !/^[a-z][a-z0-9-]*$/.test(scope.id) || ids.has(scope.id))
      return fail(at, "expected a unique lowercase scope ID.");
    ids.add(scope.id);
    string(scope.when, at);
    string(scope.focus, at);
    if (scope.mode !== "required" && scope.mode !== "advisory") return fail(at, "invalid review mode.");
    if (scope.id === "correctness" && scope.mode !== "required") fail(at, "correctness must remain required.");
    return { id: scope.id, when: scope.when as string, focus: scope.focus as string, mode: scope.mode };
  });
  return { ...settings, reviewScopes };
}
export function splitFrontmatter(text: string, p: string, label = "worker.md"): { settings: string; body: string } {
  const normalized = canonicalYamlFile(text, p);
  if (!normalized.startsWith("---\n")) fail(p, `${label} needs frontmatter fences.`);
  let end = 4;
  while (end < normalized.length) {
    const next = normalized.indexOf("\n", end);
    const lineEnd = next === -1 ? normalized.length : next;
    if (normalized.slice(end, lineEnd) === "---") break;
    end = next === -1 ? normalized.length : next + 1;
  }
  if (end >= normalized.length) fail(p, `${label} needs frontmatter fences.`);
  const bodyStart = end + 3 + (normalized[end + 3] === "\n" ? 1 : 0);
  return { settings: normalized.slice(4, end), body: normalized.slice(bodyStart) };
}
export function skillDescription(text: string, name: string, p: string): string {
  const { settings } = splitFrontmatter(text, p, "SKILL.md");
  const skill = yaml(settings, p);
  if (skill.name !== name) fail(p, `skill name must match its folder name ${name}.`);
  if (typeof skill.description !== "string" || !skill.description.trim())
    return fail(p, "skill description must be a non-empty string.");
  return skill.description;
}

function worker(text: string, p: string, role: RoleId): { route?: RouteOverride; skills: string[] | undefined } {
  const { settings, body } = splitFrontmatter(text, p);
  if (/[^ \t\n]/.test(body)) fail(p, "Caffeine does not act on the worker body; remove it.");
  const w = yaml(settings, p);
  for (const [k, value] of Object.entries(w)) if (k !== "x-caffeine") noNestedNamespace(value, p);
  fields(w, ["description", "workerRole", "model", "harness", "x-caffeine"], ["spawnableBy", "runner", "secrets", "mcpServers", "requiredRepos", "networkPolicy"], p);
  if (w.description != null && typeof w.description !== "string") fail(p, "invalid description.");
  if (role === "coordinator-long" && w.workerRole !== "foreman") fail(p, "missing lead worker (workerRole: foreman).");
  if (role !== "coordinator-long" && w.workerRole === "foreman") fail(p, "second lead worker.");
  if (role !== "coordinator-long" && w.workerRole != null && w.workerRole !== "custom") fail(p, "workerRole comes from the folder name.");
  if (Object.hasOwn(w, "model")) fail(p, Object.hasOwn(w, "harness") ? "model and harness are mutually exclusive." : "use harness.type with harness.model.");
  const route: Record<string, unknown> = {};
  if (w.harness !== undefined) {
    const h = object(w.harness, p); fields(h, ["type", "model", "reasoningLevel"], ["auth"], p); noNestedNamespace(h, p);
    if (!["type", "model", "reasoningLevel"].some(k => Object.hasOwn(h, k))) fail(p, "harness is empty.");
    if (h.type !== undefined && h.model === undefined) fail(p, "set harness.type and harness.model together.");
    for (const k of ["type", "model", "reasoningLevel"]) if (Object.hasOwn(h, k)) {
      if (typeof h[k] !== "string" || !h[k] || h[k] !== (h[k] as string).trim()) fail(p, `invalid harness.${k}; omit the field to keep the earlier layer.`);
    }
    if (h.type !== undefined) {
      if (/\s/u.test(h.type as string)) fail(p, "invalid harness.type provider.");
      route.provider = h.type;
    }
    if (h.model !== undefined) route.model = h.model;
    if (h.reasoningLevel !== undefined) route.effort = h.reasoningLevel;
  }
  let skills: string[] | undefined;
  if (w["x-caffeine"] !== undefined) {
    const x = object(w["x-caffeine"], p);
    const { skills: names, ...override } = x;
    if (Object.hasOwn(x, "skills")) skills = skillNames(names, p + " x-caffeine.skills");
    for (const k of Object.keys(override)) if (!["mode", "fast", "fallback", "effortDowngrade"].includes(k)) fail(p, `unknown field x-caffeine.${k}.`);
    if (Object.keys(override).length) { try { validateOverride(override, "x-caffeine", false, true); } catch (e) { fail(p, (e as Error).message); } }
    Object.assign(route, override);
  }
  if (!Object.keys(route).length) return { skills };
  try { resolveFactoryRoutes({ repo: { routes: { [role]: route as RouteOverride } } }); } catch (e) { fail(p, (e as Error).message); }
  return { skills, route: route as RouteOverride };
}

function projectSkills(entries: Map<string, Entry>, skillRoot: string) {
  const folders = new Map<string, { entry?: string; files: ProjectSkill["files"] }>();
  for (const [path, item] of entries) {
    if (!path.startsWith(skillRoot + "/")) continue;
    const [name, ...parts] = path.slice(skillRoot.length + 1).split("/");
    if (!validSkillName(name)) return fail(path, "expected a lowercase skill folder name.");
    const file = parts.join("/");
    if (!file) {
      if (item.mode !== "040000" || item.type !== "tree") fail(path, "skill must be a directory at the baseline.");
      folders.set(name, { files: [] });
      continue;
    }
    const excluded = excludedSkillCompanion(file);
    if (!excluded && !validSkillFilePath(file)) fail(path, "unsafe skill file path.");
    if (item.mode === "040000" && item.type === "tree") continue;
    if (!/^100(644|755)$/.test(item.mode) || item.type !== "blob")
      fail(path, "must be a regular file at the baseline.");
    if (excluded) continue;
    const folder = folders.get(name);
    if (!folder) return fail(path, "missing skill folder at the baseline.");
    folder.files.push({ path: file, blob: item.id, mode: item.mode === "100755" ? "100755" : "100644" });
    if (file === "SKILL.md") folder.entry = item.id;
  }
  return [...folders].map(([name, { entry, files }]) => {
    const path = `${skillRoot}/${skillEntryPath(name)}`;
    if (!entry) return fail(path, "missing SKILL.md.");
    return { name, path, entry, files };
  });
}

export const readFactorySettings = <E>(listTree: Effect.Effect<string, E>, readBlob: (id: string, path: string) => Effect.Effect<string, E>) => Effect.gen(function* () {
  const entries = new Map<string, Entry>();
  const [current, legacy] = settingsRoots;
  const tree = yield* listTree;
  for (const line of tree.split("\0").filter(Boolean)) {
    const m = /^(\d+) (\w+) ([0-9a-f]{40})\t([\s\S]+)$/.exec(line);
    if (!m) return yield* Effect.die(new Error(`${current}: invalid Git tree entry.`));
    entries.set(m[4]!, { mode: m[1]!, type: m[2]!, id: m[3]! });
  }
  const root = entries.has(legacy) ? legacy : current;
  const checked = yield* Effect.try({ try: () => {
    if (entries.has(current) && entries.has(legacy)) fail(root, "keep only one project settings directory.");
    const expect = (p: string, type: "tree" | "file") => {
      const e = entries.get(p); if (!e) return undefined;
      if (type === "tree" ? e.mode !== "040000" || e.type !== "tree" : !/^100(644|755)$/.test(e.mode) || e.type !== "blob") fail(p, `must be a ${type === "file" ? "regular file" : "directory"} at the baseline.`);
      return e;
    };
    const parent = expect(root, "tree"); if (!parent) return null;
    const config = expect(`${root}/config.json`, "file");
    const f = expect(`${root}/factory.yaml`, "file");
    if (!f) {
      if (config || specPaths.some(k => entries.has(`${root}/${k}`))) fail(config ? `${root}/config.json` : root, `create ${root}/factory.yaml.`);
      return null;
    }
    if (config) fail(`${root}/config.json`, "remove it; no longer read.");
    for (const k of specPaths.slice(2)) if (entries.has(`${root}/${k}`)) fail(`${root}/${k}`, `Caffeine does not act on ${k}; remove it.`);
    const skillRoots = [`${root}/skills`];
    const workers = expect(`${root}/workers`, "tree");
    const files: { role: RoleId; path: string; id: string }[] = [];
    if (workers) for (const [path] of entries) {
      const prefix = `${root}/workers/`;
      if (!path.startsWith(prefix)) continue;
      const role = path.slice(prefix.length);
      if (!role || role.includes("/")) continue;
      if (!roles.includes(role as typeof roles[number])) fail(path, "unknown worker.");
      expect(path, "tree");
      skillRoots.push(`${path}/skills`);
      const file = expect(`${path}/worker.md`, "file"); if (!file) fail(`${path}/worker.md`, "missing worker.md.");
      files.push({ role: role as RoleId, path: `${path}/worker.md`, id: file!.id });
    }
    if (!files.some(x => x.role === "coordinator-long")) fail(`${root}/workers/coordinator-long/worker.md`, "missing lead worker.");
    const project = skillRoots.flatMap(p => expect(p, "tree") ? projectSkills(entries, p) : []);
    return { parent, f, files, project };
  }, catch: e => e as Error });
  if (!checked) return null;
  const factoryText = yield* readBlob(checked.f.id, `${root}/factory.yaml`);
  const settings = yield* Effect.try({ try: () => factory(factoryText, `${root}/factory.yaml`), catch: e => contextual(`${root}/factory.yaml`, e) });
  const routes: RouteLayer = {};
  const workers: WorkerSkillsPin["workers"] = {};
  let hasWorkerDeclarations = false;
  for (const f of checked.files) {
    const text = yield* readBlob(f.id, f.path);
    const { route, skills } = yield* Effect.try({ try: () => worker(text, f.path, f.role), catch: e => contextual(f.path, e) });
    if (route) routes[f.role] = route;
    hasWorkerDeclarations ||= skills !== undefined;
    workers[f.role] = skills ?? [];
  }
  const { blueprint: rawBlueprint, skills: shared, ...otherSettings } = settings;
  const project: WorkerSkillsPin["project"] = {};
  for (const skill of checked.project) {
    const text = yield* readBlob(skill.entry, skill.path);
    const description = yield* Effect.try({
      try: () => skillDescription(text, skill.name, skill.path),
      catch: e => contextual(skill.path, e),
    });
    project[skill.path] = { description, files: skill.files };
  }
  const workerSkills: WorkerSkillsPin | undefined = shared === undefined && !hasWorkerDeclarations && !checked.project.length
    ? undefined
    : { root, shared: shared ?? [], workers, project };
  let blueprint;
  if (rawBlueprint !== undefined) {
    // Check membership is resolved against the combined factory and task checks later.
    const rawStages = (rawBlueprint as { stages?: Record<string, { "x-caffeine"?: { check?: unknown } }> })?.stages;
    const checks = rawStages && typeof rawStages === "object" ? Object.values(rawStages).map(stage => stage?.["x-caffeine"]?.check).filter((check): check is string => typeof check === "string") : [];
    blueprint = yield* Effect.try({ try: () => resolveBlueprint(rawBlueprint, checks, checked.files.map(file => file.role)), catch: e => contextual(`${root}/factory.yaml`, e) });
  }
  return { settingsTree: checked.parent.id, ...otherSettings, ...(blueprint ? { blueprint } : {}), routes, ...(workerSkills === undefined ? {} : { workerSkills }) };
});
