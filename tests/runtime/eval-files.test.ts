import { test, expect } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync, statSync, readdirSync, lstatSync, readlinkSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Effect } from "effect";
import Ajv2020 from "ajv/dist/2020.js";
import { parse } from "yaml";
import { readFactorySettings, resolveFactoryRoutes } from "@caffeine/core/intake-task/factory-settings";
import { readEvalFiles } from "@caffeine/core/bench/eval-files";
import { factoryName } from "@caffeine/core/bench/factory-name";
const root = join(import.meta.dirname, "../..");
const scorer = readFileSync(join(root, "scorers/task-compliance/scorer.md"), "utf8");
const suite = "name: Replay\nscopeMode: task\nconfigurations: [{name: build, workers: [{worker: build, harness: {type: codex, model: m}}]}]\ntasks: [fix]\n";
const task = "title: Fix\nprompt: Fix it\nsuccessCriteria: Works\nstartingRepoRefs: [github.com:acme/app@4b825dc642cb6eb9a060e54bf8d69288fbee4904]\n";
const paths = ["scorers/task/scorer.md", "benchmarks/delivery/suite.yaml", "benchmarks/delivery/tasks/fix.yaml"];
function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "caffeine-eval-"));
  const put = (p: string, contents: string) => { const path = join(dir, ".caffeine", p); mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, contents); };
  put(paths[0]!, scorer); put(paths[1]!, suite); put(paths[2]!, task);
  return { dir, put, close: () => rmSync(dir, { recursive: true, force: true }) };
}
test("valid scorer and suite are listed", () => { const f = fixture(); try { const r = readEvalFiles(f.dir); expect(r.problems).toEqual([]); expect(r.scorers.length).toBe(1); expect(r.suites.length).toBe(1); } finally { f.close(); } });
const cases: [string, number, (s: string) => string, string][] = [
  ["cannot fail", 0, s => s.replace("passingScore: 1", "passingScore: 0"), "label has to pass"],
  ["cannot pass", 0, s => s.replace("score: 1", "score: 0.9"), "label has to pass"],
  ["passing score", 0, s => s.replace("passingScore: 1", "passingScore: 2"), "passingScore"],
  ["sampling rate", 0, s => s.replace("samplingRate: 25", "samplingRate: -1"), "samplingRate"],
  ["duplicate scorer key", 0, s => s.replace("name: Task compliance", "name: Task compliance\nname: duplicate"), "invalid YAML"],
  ["duplicate suite key", 1, s => s + "name: duplicate\n", "invalid YAML"],
  ["duplicate task key", 2, s => s + "title: duplicate\n", "invalid YAML"],
  ["unknown scorer field", 0, s => s.replace("samplingRate", "sampleRate"), "unknown field sampleRate"],
  ["unknown suite field", 1, s => s + "wrong: true\n", "unknown field wrong"],
  ["unknown task field", 2, s => s + "wrong: true\n", "unknown field wrong"],
  ["short ref", 2, s => s.replace("4b825dc642cb6eb9a060e54bf8d69288fbee4904", "abc"), "invalid startingRepoRefs"],
  ["harness auth", 1, s => s.replace("model: m", "model: m, auth: {}"), "does not act on auth"],
  ["harness reasoning", 1, s => s.replace("model: m", "model: m, reasoningLevel: high"), "unknown field reasoningLevel"],
  ["unsupported scorer stages", 0, s => s.replace("scopeMode: task", "scopeMode: task\nstages: [build]"), "does not act on stages"],
  ["unsupported suite stage", 1, s => s + "stage: build\n", "does not act on stage"],
  ["grill", 1, s => s.replace("worker: build", "worker: grill"), "invalid worker"],
];
for (const [name, index, change, expected] of cases) test(`check reports ${name} with path`, () => { const f = fixture(); try { f.put(paths[index]!, change([scorer, suite, task][index]!)); const p = readEvalFiles(f.dir).problems.join("\n"); expect(p).toContain(`${paths[index]}:`); expect(p).toContain(expected); } finally { f.close(); } });
test("check collects independent problems in one file", () => { const f = fixture(); try { f.put(paths[0]!, scorer.replace("passingScore: 1", "passingScore: 2").replace("samplingRate: 25", "samplingRate: 101")); const p = readEvalFiles(f.dir).problems.join("\n"); expect(p).toContain("passingScore"); expect(p).toContain("samplingRate"); } finally { f.close(); } });
test("check refuses a symlink", () => { const f = fixture(); try { symlinkSync("missing", join(f.dir, ".caffeine/scorers/link")); expect(readEvalFiles(f.dir).problems.join("\n")).toContain("scorers/link"); } finally { f.close(); } });
test("init keeps edited starters and rejects symlink before any write", () => {
  const f = fixture(); try {
    const cli = (...args: string[]) => spawnSync(process.execPath, [import.meta.resolveSync("@caffeine/cli/bench-main"), ...args, "--repo", f.dir], { encoding: "utf8" });
    expect(cli("init").status).toBe(0); const target = join(f.dir, ".caffeine/scorers/task-compliance/scorer.md"); writeFileSync(target, "edited"); expect(cli("init").status).toBe(0); expect(readFileSync(target, "utf8")).toBe("edited");
    rmSync(join(f.dir, ".caffeine/scorers/review-quality"), { recursive: true }); symlinkSync("missing", join(f.dir, ".caffeine/scorers/review-quality")); expect(cli("init").status).toBe(1); expect(readFileSync(target, "utf8")).toBe("edited");
  } finally { f.close(); }
});
test("Bun and Node init and check produce the same results", () => {
  const dir = mkdtempSync(join(tmpdir(), "caffeine-parity-"));
  try {
    const repos = [join(dir, "bun", "fixture"), join(dir, "node", "fixture")]; repos.forEach(p => mkdirSync(p, { recursive: true }));
    for (const command of ["check", "init", "init", "check"]) {
      const result = repos.map((repo, i) => spawnSync(i ? "node" : process.execPath, [i ? join(root, "runtime/bench/cli.mjs") : import.meta.resolveSync("@caffeine/cli/bench-main"), command, "--repo", repo], { encoding: "utf8" }));
      expect([result[0]!.status, result[0]!.stdout, result[0]!.stderr]).toEqual([result[1]!.status, result[1]!.stdout, result[1]!.stderr]);
      expect(result[0]!.status).toBe(0);
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
const moreCases: [string, number, (s: string) => string, string][] = [
  ["negative passingScore", 0, s => s.replace("passingScore: 1", "passingScore: -0.1"), "passingScore"],
  ["high samplingRate", 0, s => s.replace("samplingRate: 25", "samplingRate: 101"), "samplingRate"],
  ["low label score", 0, s => s.replace("score: 0.5", "score: -1"), "label score"],
  ["high label score", 0, s => s.replace("score: 0.5", "score: 2"), "label score"],
  ["duplicate label", 0, s => s.replace("value: partial", "value: compliant"), "label values"],
  ["few labels", 0, s => s.replace(/  - value: partial[\s\S]*?passingScore:/, "passingScore:"), "two labels"],
  ["both scorer targets", 0, s => s.replace("scopeMode: task", "scopeMode: task\nworkers: [review]"), "exactly one"],
  ["neither scorer target", 0, s => s.replace("scopeMode: task\n", ""), "exactly one"],
  ["both suite targets", 1, s => s.replace("scopeMode: task", "scopeMode: task\nworker: build"), "exactly one"],
  ["neither suite target", 1, s => s.replace("scopeMode: task\n", ""), "exactly one"],
  ["scorer grill", 0, s => s.replace("scopeMode: task", "workers: [grill]"), "invalid worker"],
  ["suite grill", 1, s => s.replace("scopeMode: task", "worker: grill"), "invalid worker"],
  ["missing rubric", 0, s => s.slice(0, s.indexOf("---", 4) + 3), "rubric"],
  ["whitespace rubric", 0, s => s.slice(0, s.indexOf("---", 4) + 3) + "\n  \n", "rubric"],
  ["configuration typo", 1, s => s.replace("name: build, workers", "name: build, typo: x, workers"), "unknown field typo"],
  ["harness typo", 1, s => s.replace("type: codex", "typo: x, type: codex"), "unknown field typo"],
  ["configuration duplicate", 1, s => s.replace("tasks: [fix]", "tasks: [fix]").replace("}]}]", "}]}, {name: build}]") , "configuration names"],
  ["model and harness", 1, s => s.replace("worker: build, harness", "worker: build, model: m, harness"), "exactly one"],
  ["neither model nor harness", 1, s => s.replace(", harness: {type: codex, model: m}", ""), "exactly one"],
  ["41 digit ref", 2, s => s.replace("fbee4904", "fbee49040"), "invalid startingRepoRefs"],
  ["nonhex ref", 2, s => s.replace("fbee4904", "fbee490z"), "invalid startingRepoRefs"],
  ["invalid object ref", 2, s => s.replace("github.com:acme/app@4b825dc642cb6eb9a060e54bf8d69288fbee4904", "{codeForge: github, owner: acme, repo: app, ref: short}"), "invalid startingRepoRefs"],
  ...["runner", "secrets", "mcpServers"].map((key): [string, number, (s: string) => string, string] => [key, 0, s => s.replace("scopeMode: task", `scopeMode: task\n${key}: []`), `does not act on ${key}`]),
  ["correctnessScorer", 1, s => s + "correctnessScorer: {}\n", "does not act on correctnessScorer"],
];
for (const [name, index, change, expected] of moreCases) test(`check rejects ${name}`, () => { const f = fixture(); try { f.put(paths[index]!, change([scorer, suite, task][index]!)); const p = readEvalFiles(f.dir).problems.join("\n"); expect(p).toContain(`${paths[index]}:`); expect(p).toContain(expected); } finally { f.close(); } });
test("check accepts object form refs", () => { const f = fixture(); try { f.put(paths[2]!, task.replace("github.com:acme/app@4b825dc642cb6eb9a060e54bf8d69288fbee4904", "{codeForge: github, owner: acme, repo: app, ref: 4b825dc642cb6eb9a060e54bf8d69288fbee4904}")); expect(readEvalFiles(f.dir).problems).toEqual([]); } finally { f.close(); } });
test("check reports missing, unlisted and non-yaml tasks", () => { const f = fixture(); try { f.put("benchmarks/delivery/tasks/extra.yaml", task); f.put("benchmarks/delivery/tasks/note.txt", "note"); rmSync(join(f.dir, ".caffeine", paths[2]!)); const p = readEvalFiles(f.dir).problems.join("\n"); for (const name of ["fix.yaml", "extra.yaml", "note.txt"]) expect(p).toContain(name); } finally { f.close(); } });
test("check reports duplicate scorer and suite names", () => { const f = fixture(); try { f.put("scorers/other/scorer.md", scorer); f.put("benchmarks/other/suite.yaml", suite.replace("tasks: [fix]", "tasks: []")); const p = readEvalFiles(f.dir).problems.join("\n"); expect(p).toContain("scorers/other/scorer.md"); expect(p).toContain("benchmarks/other/suite.yaml"); } finally { f.close(); } });

const cli = (repo: string, action: string) => spawnSync(process.execPath, [import.meta.resolveSync("@caffeine/cli/bench-main"), action, "--repo", repo], { encoding: "utf8" });
const initPaths = ["factory.yaml", "workers/coordinator-long/worker.md", "scorers/task-compliance/scorer.md", "scorers/review-quality/scorer.md"];
function settingsFromFiles(repo: string) {
  const entries: string[] = [], blobs = new Map<string, string>(); let n = 0;
  const id = () => (++n).toString(16).padStart(40, "0");
  function visit(path: string) {
    const full = join(repo, path), s = statSync(full), hash = id();
    entries.push(`${s.isDirectory() ? "040000 tree" : "100644 blob"} ${hash}\t${path}`);
    if (s.isDirectory()) for (const child of readdirSync(full).sort()) visit(`${path}/${child}`);
    else blobs.set(hash, readFileSync(full, "utf8"));
  }
  visit(".caffeine");
  return Effect.runSync(readFactorySettings(Effect.succeed(entries.join("\0") + "\0"), id => Effect.succeed(blobs.get(id)!)));
}
const schemaPath = join(root, "tests/runtime/fixtures/open-factory-spec/131a6e0/schemas");
const schema = (name: string) => JSON.parse(readFileSync(join(schemaPath, `${name}.schema.json`), "utf8"));
function validators() {
  const ajv = new Ajv2020({ allErrors: true, strict: true, strictRequired: false, strictTypes: false });
  ajv.addSchema(schema("common"), "common.schema.json");
  ajv.addSchema(schema("import"), "import.schema.json");
  return Object.fromEntries(["factory", "worker", "scorer", "benchmark-suite", "benchmark-task"].map(name => [name, ajv.compile(schema(name))]));
}

test("fresh init creates four schema-valid files with default routes and no checks", () => {
  const dir = mkdtempSync(join(tmpdir(), "caffeine-init-"));
  try {
    const noSettings = Effect.runSync(readFactorySettings(Effect.succeed(""), () => Effect.succeed("")));
    expect(noSettings).toBeNull();
    expect(cli(dir, "init").status).toBe(0);
    for (const path of initPaths) expect(statSync(join(dir, ".caffeine", path)).isFile()).toBe(true);
    const settings = settingsFromFiles(dir)!;
    expect(settings.requiredChecks).toEqual([]);
    expect(resolveFactoryRoutes({ repo: { routes: settings.routes } })).toEqual(resolveFactoryRoutes({}));
    const v = validators();
    expect(v.factory!(parse(readFileSync(join(dir, ".caffeine/factory.yaml"), "utf8")))).toBe(true);
    expect(v.worker!(parse(readFileSync(join(dir, ".caffeine/workers/coordinator-long/worker.md"), "utf8").split("---")[1]!))).toBe(true);
    const checked = cli(dir, "check"); expect(checked.status).toBe(0); expect(checked.stderr).toBe("");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
test("init preserves bytes and mtimes and keeps an edited starter", () => {
  const dir = mkdtempSync(join(tmpdir(), "caffeine-init-"));
  try {
    expect(cli(dir, "init").status).toBe(0);
    const edited = join(dir, ".caffeine", initPaths[2]!); writeFileSync(edited, "edited rubric\n");
    const before = initPaths.map(p => { const file = join(dir, ".caffeine", p); return [readFileSync(file, "utf8"), statSync(file).mtimeMs]; });
    expect(cli(dir, "init").status).toBe(0);
    const after = initPaths.map(p => { const file = join(dir, ".caffeine", p); return [readFileSync(file, "utf8"), statSync(file).mtimeMs]; });
    expect(after).toEqual(before); expect(readFileSync(edited, "utf8")).toBe("edited rubric\n");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
test("init preserves existing settings and workers and adds only missing scorers", () => {
  const f = fixture();
  try {
    const factory = "existing factory content\n", worker = "existing worker content\n";
    f.put("factory.yaml", factory); f.put("workers/build/worker.md", worker); f.put("scorers/task-compliance/scorer.md", "custom\n");
    const result = cli(f.dir, "init"); expect(result.status).toBe(0);
    expect(result.stdout).toContain("Added  .caffeine/scorers/review-quality/scorer.md");
    expect(result.stdout).not.toContain("Added  .caffeine/factory.yaml");
    for (const [name, bytes] of [["factory.yaml", factory], ["workers/build/worker.md", worker], ["scorers/task-compliance/scorer.md", "custom\n"], ...paths.map((p, i) => [p, [scorer, suite, task][i]!] as [string, string])] as [string, string][]) expect(readFileSync(join(f.dir, ".caffeine", name), "utf8")).toBe(bytes);
    expect(() => statSync(join(f.dir, ".caffeine/workers/coordinator-long"))).toThrow();
  } finally { f.close(); }
});
test("existing factory alone never causes init to create workers", () => {
  const dir = mkdtempSync(join(tmpdir(), "caffeine-init-"));
  try { mkdirSync(join(dir, ".caffeine")); const path = join(dir, ".caffeine/factory.yaml"); writeFileSync(path, "custom settings\n"); expect(cli(dir, "init").status).toBe(0); expect(readFileSync(path, "utf8")).toBe("custom settings\n"); expect(() => statSync(join(dir, ".caffeine/workers"))).toThrow(); }
  finally { rmSync(dir, { recursive: true, force: true }); }
});

test("check fixtures conform to schemas and ignore extension keys", () => {
  const f = fixture();
  try {
    const extendedScorer = scorer.replace("scopeMode: task", "scopeMode: task\nx-caffeine: {arbitrary: {x-caffeine: value}}")
      .replace("value: compliant", "value: compliant\n    x-caffeine: {anything: true}");
    const extendedSuite = suite.replace("type: codex", "x-caffeine: {x-caffeine: x}, type: codex");
    const objectTask = task.replace("github.com:acme/app@4b825dc642cb6eb9a060e54bf8d69288fbee4904", "{codeForge: github, owner: acme, repo: app, ref: 4b825dc642cb6eb9a060e54bf8d69288fbee4904}") + "x-caffeine: {x-caffeine: anything}\n";
    const v = validators();
    for (const text of [scorer, extendedScorer, readFileSync(join(root, "scorers/review-quality/scorer.md"), "utf8")]) expect(v.scorer!(parse(text.split("---")[1]!))).toBe(true);
    for (const text of [suite, extendedSuite, suite.replace("tasks: [fix]", "tasks: []")]) expect(v["benchmark-suite"]!(parse(text))).toBe(true);
    for (const text of [task, objectTask]) expect(v["benchmark-task"]!(parse(text))).toBe(true);
    f.put(paths[0]!, extendedScorer); f.put(paths[1]!, extendedSuite); f.put(paths[2]!, objectTask);
    expect(readEvalFiles(f.dir).problems).toEqual([]);
    const reasoning = suite.replace("model: m", "model: m, reasoningLevel: high");
    expect(v["benchmark-suite"]!(parse(reasoning))).toBe(false);
    f.put(paths[1]!, reasoning); expect(readEvalFiles(f.dir).problems.join("\n")).toContain("unknown field reasoningLevel");
    // The published schema permits valid auth; Caffeine deliberately refuses it.
    const auth = suite.replace("model: m", "model: m, auth: {source: environment}");
    expect(v["benchmark-suite"]!(parse(auth))).toBe(true);
    f.put(paths[1]!, auth); expect(readEvalFiles(f.dir).problems.join("\n")).toContain("does not act on auth");
  } finally { f.close(); }
});
test("malformed suite YAML does not suppress other results or invent task-list findings", () => {
  const f = fixture();
  try {
    f.put(paths[1]!, suite + "name: duplicate\n");
    f.put("benchmarks/good/suite.yaml", suite.replace("name: Replay", "name: Good"));
    f.put("benchmarks/good/tasks/fix.yaml", task);
    const result = readEvalFiles(f.dir);
    expect(result.problems).toHaveLength(1); expect(result.problems[0]).toContain("benchmarks/delivery/suite.yaml");
    expect(result.problems.join("\n")).not.toContain("not listed");
    expect(result.scorers.map(x => x.name)).toContain("Task compliance"); expect(result.suites.map(x => x.name)).toContain("Good");
    const output = cli(f.dir, "check"); expect(output.status).toBe(1); expect(output.stdout).toContain("Task compliance"); expect(output.stdout).toContain("Good"); expect(output.stderr).not.toContain("not listed");
  } finally { f.close(); }
});
for (const tree of ["scorers", "benchmarks", "benchmarks/delivery/tasks"]) {
  for (const kind of ["file link", "directory link", "fifo"]) test(`check reports ${kind} under ${tree} without following`, () => {
    const f = fixture();
    try {
      const external = join(f.dir, "outside"); mkdirSync(external); writeFileSync(join(external, "sentinel"), "POISON_READ_THROUGH\n");
      const rel = `.caffeine/${tree}/hazard`, hazard = join(f.dir, rel); mkdirSync(dirname(hazard), { recursive: true });
      if (kind === "fifo") {
        const made = spawnSync("mkfifo", [hazard], { encoding: "utf8" });
        if (made.error && (made.error as NodeJS.ErrnoException).code === "ENOENT") { console.log("SKIP FIFO: mkfifo is unavailable"); return; }
        expect(made.status).toBe(0);
      } else symlinkSync(kind === "file link" ? join(external, "sentinel") : external, hazard);
      const p = readEvalFiles(f.dir).problems.join("\n"); expect(p).toContain(`${rel}:`); expect(p).not.toContain("POISON_READ_THROUGH"); expect(p).not.toContain("hazard/sentinel");
    } finally { f.close(); }
  });
}
for (const rootPath of [".caffeine", ".caffeine/scorers", ".caffeine/benchmarks"]) test(`check refuses symlinked ${rootPath} root without following`, () => {
  const dir = mkdtempSync(join(tmpdir(), "caffeine-link-"));
  try {
    const outside = join(dir, "outside"); mkdirSync(outside); writeFileSync(join(outside, "sentinel"), "POISON_READ_THROUGH");
    const target = join(dir, rootPath); mkdirSync(dirname(target), { recursive: true }); symlinkSync(outside, target);
    const problems = readEvalFiles(dir).problems.join("\n"); expect(problems).toContain(`${rootPath}:`); expect(problems).not.toContain("sentinel"); expect(problems).not.toContain("POISON_READ_THROUGH");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
for (const path of ["scorers/task/scorer.md", "benchmarks/delivery/suite.yaml", "benchmarks/delivery/tasks/fix.yaml", "benchmarks/delivery/tasks"]) test(`check does not read through required path ${path}`, () => {
  const f = fixture();
  try {
    const target = join(f.dir, ".caffeine", path); rmSync(target, { recursive: true, force: true });
    const outside = join(f.dir, "outside");
    if (path.endsWith("tasks")) { mkdirSync(outside); writeFileSync(join(outside, "fix.yaml"), "POISON: [\n"); }
    else writeFileSync(outside, "POISON: [\n");
    symlinkSync(outside, target);
    const problems = readEvalFiles(f.dir).problems.join("\n"); expect(problems).toContain(`.caffeine/${path}:`); expect(problems).not.toContain("POISON"); expect(problems).not.toContain("invalid YAML");
  } finally { f.close(); }
});
function workerError(content: string): string {
  const names = [".caffeine", ".caffeine/factory.yaml", ".caffeine/workers", ".caffeine/workers/coordinator-long", ".caffeine/workers/coordinator-long/worker.md"];
  const ids = names.map((_, i) => (i + 1).toString(16).padStart(40, "0"));
  const entries = names.map((path, i) => `${i === 1 || i === 4 ? "100644 blob" : "040000 tree"} ${ids[i]}\t${path}`).join("\0") + "\0";
  try {
    Effect.runSync(readFactorySettings(Effect.succeed(entries), id => Effect.succeed(id === ids[1] ? 'schemaVersion: "0.1"\nname: test\nrepositories: []\nworkerDefaults: {model: auto}\n' : content)));
    return "";
  } catch (e) { return String(e); }
}
test("scorer frontmatter BOM handling matches worker without a second canonicalization", () => {
  const f = fixture();
  try {
    f.put(paths[0]!, scorer.replace("---\n", "---\n\uFEFF\uFEFF"));
    const problems = readEvalFiles(f.dir).problems.join("\n");
    const worker = workerError("---\n\uFEFF\uFEFFworkerRole: foreman\n---\n");
    expect(problems).toContain(`${paths[0]}:`); expect(problems).toContain("BOM in unquoted scalar is not accepted.");
    expect(worker).toContain("BOM in unquoted scalar is not accepted.");
    f.put(paths[0]!, scorer.replace("---\n", "---\n\uFEFF"));
    expect(readEvalFiles(f.dir).problems).toEqual([]);
    expect(workerError("---\n\uFEFFworkerRole: foreman\n---\n")).toBe("");
  } finally { f.close(); }
});
for (const index of [1, 2]) test(`suite/task ${index} reports double leading BOM and mid-file BOM like workers`, () => {
  const f = fixture();
  try {
    const original = [scorer, suite, task][index]!;
    f.put(paths[index]!, "\uFEFF\uFEFF" + original);
    let problems = readEvalFiles(f.dir).problems.join("\n");
    expect(problems).toContain(`${paths[index]}:`); expect(problems).toContain("multiple leading BOMs are not accepted.");
    expect(workerError("\uFEFF\uFEFF---\nworkerRole: foreman\n---\n")).toContain("multiple leading BOMs are not accepted.");
    f.put(paths[index]!, original.replace("\n", "\n\uFEFF"));
    problems = readEvalFiles(f.dir).problems.join("\n");
    expect(problems).toContain(`${paths[index]}:`); expect(problems).toContain("BOM in unquoted scalar is not accepted.");
    expect(workerError("---\nworkerRole: foreman\n\uFEFFdescription: x\n---\n")).toContain("BOM in unquoted scalar is not accepted.");
  } finally { f.close(); }
});
test("factory name uses directory basename and falls back when it is empty", () => {
  expect(factoryName("/")).toBe("factory"); expect(factoryName("")).toBe("factory"); expect(factoryName("/work/   ")).toBe("factory"); expect(factoryName("/work/storefront")).toBe("storefront");
  const dir = mkdtempSync(join(tmpdir(), "caffeine-name-"));
  try { expect(cli(dir, "init").status).toBe(0); const value = parse(readFileSync(join(dir, ".caffeine/factory.yaml"), "utf8")); expect(value.name).toBe(factoryName(dir)); }
  finally { rmSync(dir, { recursive: true, force: true }); }
});

function snapshotTree(rootPath: string): string[] {
  const result: string[] = [];
  const walk = (relative: string) => {
    const absolute = join(rootPath, relative), stat = lstatSync(absolute);
    if (stat.isSymbolicLink()) result.push(`${relative}:link:${readlinkSync(absolute)}`);
    else if (stat.isDirectory()) { result.push(`${relative}:directory`); for (const name of readdirSync(absolute).sort()) walk(join(relative, name)); }
    else result.push(`${relative}:file:${readFileSync(absolute).toString("hex")}`);
  };
  walk("."); return result;
}
for (const kind of ["scorers directory", "scorer file", "factory file", "settings directory"]) test(`init refuses existing ${kind} symlink without changing either tree`, () => {
  const dir = mkdtempSync(join(tmpdir(), "caffeine-init-symlink-"));
  try {
    const repo = join(dir, "repo"), outside = join(dir, "outside");
    mkdirSync(repo); mkdirSync(outside);
    writeFileSync(join(outside, "sentinel"), "outside bytes\n");
    const settings = join(repo, ".caffeine");
    if (kind === "settings directory") symlinkSync(outside, settings);
    else {
      mkdirSync(settings);
      if (kind === "scorers directory") symlinkSync(outside, join(settings, "scorers"));
      if (kind === "scorer file") {
        mkdirSync(join(settings, "scorers/task-compliance"), { recursive: true });
        symlinkSync(join(outside, "sentinel"), join(settings, "scorers/task-compliance/scorer.md"));
      }
      if (kind === "factory file") symlinkSync(join(outside, "sentinel"), join(settings, "factory.yaml"));
    }
    const beforeRepo = snapshotTree(repo), beforeOutside = snapshotTree(outside);
    const result = cli(repo, "init");
    expect(result.status).toBe(1); expect(result.stderr).toContain("must be a regular");
    expect(result.stdout).not.toContain("Added");
    expect(snapshotTree(repo)).toEqual(beforeRepo); expect(snapshotTree(outside)).toEqual(beforeOutside);
    expect(readFileSync(join(outside, "sentinel"), "utf8")).toBe("outside bytes\n");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

for (const [label, manifest] of [
  ["duplicate key", suite + "name: duplicate\n"],
  ["invalid YAML", "name: [\n"],
  ["non-mapping", "- not a mapping\n"],
  ["missing", null],
  ["schema-invalid", suite + "wrong: true\n"],
] as const) test(`task errors remain visible with ${label} manifest`, () => {
  const f = fixture();
  try {
    if (manifest === null) rmSync(join(f.dir, ".caffeine", paths[1]!)); else f.put(paths[1]!, manifest);
    f.put(paths[2]!, task.replace("4b825dc642cb6eb9a060e54bf8d69288fbee4904", "short"));
    const output = cli(f.dir, "check");
    expect(output.status).toBe(1); expect(output.stderr).toContain(`${paths[1]}:`);
    expect(output.stderr).toContain(`${paths[2]}: invalid startingRepoRefs entry.`);
    if (label !== "schema-invalid") expect(output.stderr).not.toContain("not listed");
  } finally { f.close(); }
});
test("bad scorer does not hide another scorer or suite task error", () => {
  const f = fixture();
  try {
    f.put(paths[0]!, "---\nname: [\n---\nbody\n");
    f.put("scorers/other/scorer.md", scorer.replace("passingScore: 1", "passingScore: 0"));
    f.put(paths[2]!, task.replace("4b825dc642cb6eb9a060e54bf8d69288fbee4904", "short"));
    const output = cli(f.dir, "check"); expect(output.status).toBe(1);
    for (const p of [paths[0]!, "scorers/other/scorer.md", paths[2]!]) expect(output.stderr).toContain(`${p}:`);
  } finally { f.close(); }
});
for (const [label, path, directory] of [
  ["scorers root", "scorers", true],
  ["benchmarks root", "benchmarks", true],
  ["scorer directory", "scorers/task", true],
  ["suite directory", "benchmarks/delivery", true],
  ["tasks directory", "benchmarks/delivery/tasks", true],
  ["scorer file", "scorers/task/scorer.md", false],
  ["task file", "benchmarks/delivery/tasks/fix.yaml", false],
] as const) test(`unreadable ${label} is reported without hiding another problem`, () => {
  const f = fixture(); const blocked = join(f.dir, ".caffeine", path);
  try {
    const unrelated = path.startsWith("scorers") ? paths[2]! : "scorers/other/scorer.md";
    if (path.startsWith("scorers")) f.put(unrelated, task.replace("4b825dc642cb6eb9a060e54bf8d69288fbee4904", "short"));
    else f.put(unrelated, scorer.replace("passingScore: 1", "passingScore: 0"));
    chmodSync(blocked, 0);
    let inaccessible = false;
    try { if (directory) readdirSync(blocked); else readFileSync(blocked); }
    catch (e) { if ((e as NodeJS.ErrnoException).code === "EACCES") inaccessible = true; else throw e; }
    if (!inaccessible) { console.log(`SKIP unreadable ${label}: chmod 000 has no effect for this process`); return; }
    const result = cli(f.dir, "check");
    expect(result.status).toBe(1); expect(result.stderr).toContain(`.caffeine/${path}: cannot read (EACCES).`);
    expect(result.stderr).toContain(`.caffeine/${unrelated}:`);
    if (directory) expect(result.stderr).not.toContain("listed task is missing");
  } finally { chmodSync(blocked, directory ? 0o755 : 0o644); f.close(); }
});
