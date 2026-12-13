import { test, expect, beforeAll, afterAll } from "bun:test";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { parse, stringify } from "yaml";
import { readEvalFiles } from "../src/bench/eval-files.ts";

const root = join(import.meta.dirname, "..");
const originalScorer = readFileSync(join(root, "scorers/task-compliance/scorer.md"), "utf8");
const scorer = parse(originalScorer.split("---")[1]!) as Record<string, unknown>;
const suite = parse("name: Replay\nscopeMode: task\nconfigurations: [{name: build, workers: [{worker: build, harness: {type: codex, model: m}}]}]\ntasks: [fix]\n") as Record<string, unknown>;
const task = parse("title: Fix\nprompt: Fix it\nsuccessCriteria: Works\nstartingRepoRefs: [{codeForge: github, owner: acme, repo: app, ref: 4b825dc642cb6eb9a060e54bf8d69288fbee4904}]\n") as Record<string, unknown>;
const paths = ["scorers/task/scorer.md", "benchmarks/delivery/suite.yaml", "benchmarks/delivery/tasks/fix.yaml"];
function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "bean-class-"));
  const put = (path: string, content: string) => { const file = join(dir, ".coffee-bean", path); mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, content); };
  const set = (index: number, value: unknown) => put(paths[index]!, index === 0 ? `---\n${stringify(value)}---\nRubric\n` : stringify(value));
  set(0, scorer); set(1, suite); set(2, task);
  return { dir, put, set, close: () => rmSync(dir, { recursive: true, force: true }) };
}
const cli = (dir: string) => spawnSync(process.execPath, [join(root, "src/bench/cli-main.ts"), "check", "--repo", dir], { encoding: "utf8" });
let bundleDir: string, nodeFile: string;
beforeAll(async () => {
  bundleDir = mkdtempSync(join(tmpdir(), "bean-node-bundle-")); nodeFile = join(bundleDir, "cli.mjs");
  const bundle = await Bun.build({ entrypoints: [join(root, "src/bench/cli-main.ts")], target: "node", format: "esm" });
  if (!bundle.success) throw new Error("Node bundle failed");
  await Bun.write(nodeFile, await bundle.outputs[0]!.text());
});
afterAll(() => { if (bundleDir) rmSync(bundleDir, { recursive: true, force: true }); });
const planted = ["scorers/planted/scorer.md", "benchmarks/planted/suite.yaml", "benchmarks/planted/tasks/bad.yaml"];
function plant(f: ReturnType<typeof fixture>) {
  f.put(planted[0]!, originalScorer.replace("name: Task compliance", "name: Planted").replace("passingScore: 1", "passingScore: 0"));
  f.put(planted[1]!, "name: Planted suite\nscopeMode: task\nwrong: true\ntasks: [bad]\n");
  f.put(planted[2]!, "title: Bad\nprompt: Bad\n");
}
const shapes: [string, unknown][] = [
  ["mapping", {}], ["toString", { toString: 1 }], ["valueOf", { valueOf: 1 }], ["constructor", { constructor: 1 }],
  ["__proto__", parse("__proto__: 1")], ["list", []], ["null", null], ["number", 3], ["boolean", true], ["empty string", ""], ["long string", "x".repeat(500)],
];
type Field = { index: number; path: (string | number)[]; valid?: string[]; prepare?: (v: Record<string, unknown>) => void };
const fields: Field[] = [
  ...["name", "description", "scopeMode", "output", "labels", "passingScore", "samplingRate", "model"].map(key => ({ index: 0, path: [key], valid: key === "description" ? ["null", "empty string", "long string"] : key === "name" || key === "model" ? ["long string"] : key === "samplingRate" ? ["number"] : [] })),
  { index: 0, path: ["workers"], prepare: v => { delete v.scopeMode; } },
  { index: 0, path: ["workers", 0], prepare: v => { delete v.scopeMode; v.workers = ["build"]; } },
  { index: 0, path: ["labels", 0] },
  ...["value", "score", "description"].map(key => ({ index: 0, path: ["labels", 0, key], valid: key === "value" ? ["long string"] : key === "description" ? ["null", "empty string", "long string"] : [] })),
  ...["name", "description", "worker", "scopeMode", "configurations", "tasks"].map(key => ({ index: 1, path: [key], valid: key === "name" ? ["long string"] : key === "description" ? ["null", "empty string", "long string"] : key === "tasks" ? ["list"] : [], prepare: key === "worker" ? (v: Record<string, unknown>) => { delete v.scopeMode; } : undefined })),
  { index: 1, path: ["tasks", 0] }, { index: 1, path: ["configurations", 0] },
  { index: 1, path: ["configurations", 0, "name"], valid: ["long string"] },
  { index: 1, path: ["configurations", 0, "workers"], valid: ["list"] },
  { index: 1, path: ["configurations", 0, "workers", 0] },
  { index: 1, path: ["configurations", 0, "workers", 0, "worker"] },
  { index: 1, path: ["configurations", 0, "workers", 0, "model"], valid: ["long string"], prepare: v => { const w = ((v.configurations as any[])[0].workers as any[])[0]; delete w.harness; w.model = "m"; } },
  { index: 1, path: ["configurations", 0, "workers", 0, "harness"] },
  ...["type", "model"].map(key => ({ index: 1, path: ["configurations", 0, "workers", 0, "harness", key], valid: ["long string"] })),
  ...["title", "prompt", "successCriteria"].map(key => ({ index: 2, path: [key], valid: ["long string"] })),
  { index: 2, path: ["tags"], valid: ["list"] },
  { index: 2, path: ["tags", 0], valid: ["empty string", "long string"], prepare: v => { v.tags = ["tag"]; } },
  { index: 2, path: ["startingRepoRefs"], valid: ["list"] }, { index: 2, path: ["startingRepoRefs", 0] },
  ...["codeForge", "owner", "repo", "ref"].map(key => ({ index: 2, path: ["startingRepoRefs", 0, key], valid: key === "ref" ? [] : ["long string"] })),
];
for (const field of fields) for (const [label, value] of shapes) test(`value class ${paths[field.index]} ${field.path.join(".")} ${label}`, () => {
  const f = fixture();
  try {
    const v = structuredClone([scorer, suite, task][field.index]!) as Record<string, unknown>;
    field.prepare?.(v);
    let parent: any = v;
    for (const key of field.path.slice(0, -1)) parent = parent[key];
    parent[field.path.at(-1)!] = value;
    f.set(field.index, v);
    if (field.index === 1 && field.path.length === 1 && field.path[0] === "tasks" && label === "list") rmSync(join(f.dir, ".coffee-bean", paths[2]!));
    const valid = field.valid?.includes(label) ?? false;
    const alone = readEvalFiles(f.dir);
    expect(alone.problems.length === 0).toBe(valid);
    const result = cli(f.dir); expect(result.status).toBe(valid ? 0 : 1);
    for (const line of result.stderr.trim().split("\n").filter(Boolean)) expect(line.startsWith(".coffee-bean/")).toBe(true);
    plant(f);
    const plantedResult = readEvalFiles(f.dir); const output = cli(f.dir);
    expect(output.status).toBe(1);
    const node = spawnSync("node", [nodeFile, "check", "--repo", f.dir], { encoding: "utf8" });
    expect([node.status, node.stdout, node.stderr]).toEqual([output.status, output.stdout, output.stderr]);
    for (const line of output.stderr.trim().split("\n").filter(Boolean)) expect(line.startsWith(".coffee-bean/")).toBe(true);
    for (const path of planted) { expect(plantedResult.problems.join("\n")).toContain(path); expect(output.stderr).toContain(path); }
    if (!valid && field.index < 2) expect(output.stdout).not.toContain(field.index === 0 ? "task: " : "delivery: ");
  } finally { f.close(); }
});

for (const path of [".coffee-bean/scorers/task", ".coffee-bean/benchmarks/delivery/suite.yaml", ".coffee-bean/benchmarks/delivery/tasks/fix.yaml"]) test(`item guard isolates thrown errors at ${path}`, () => {
  const f = fixture(); try {
    plant(f);
    const result = readEvalFiles(f.dir, p => { if (p === path) throw new Error("injected failure"); });
    expect(result.problems.join("\n")).toContain(`${path}: injected failure`);
    for (const p of planted) expect(result.problems.join("\n")).toContain(p);
  } finally { f.close(); }
});

test("broken items are omitted and duplicate names include broken items", () => {
  const f = fixture(); try {
    f.put("scorers/duplicate/scorer.md", originalScorer.replace("passingScore: 1", "passingScore: 0"));
    f.put("benchmarks/duplicate/suite.yaml", "name: Replay\nscopeMode: task\nwrong: true\n");
    f.put("scorers/good/scorer.md", originalScorer.replace("name: Task compliance", "name: Good scorer"));
    f.put("benchmarks/good/suite.yaml", "name: Good suite\nscopeMode: task\n");
    const r = readEvalFiles(f.dir); expect(r.problems.filter(p => p.includes("not unique"))).toHaveLength(4);
    expect(r.scorers.map(x => x.name)).toEqual(["Good scorer"]); expect(r.suites.map(x => x.name)).toEqual(["Good suite"]);
    const out = cli(f.dir); expect(out.stdout).toContain("Good scorer"); expect(out.stdout).toContain("Good suite"); expect(out.stdout).not.toContain("duplicate:"); expect(out.stdout).not.toContain("delivery:");
  } finally { f.close(); }
});

test("unreadable .coffee-bean root is reported once without child probes", () => {
  const f = fixture(), dir = join(f.dir, ".coffee-bean"); try {
    chmodSync(dir, 0); try { readdirSync(dir); console.log("SKIP unreadable root: chmod 000 has no effect for this process"); return; } catch (e) { expect((e as NodeJS.ErrnoException).code).toBe("EACCES"); }
    expect(readEvalFiles(f.dir).problems).toEqual([".coffee-bean: cannot read (EACCES)."]);
    const out = cli(f.dir); expect(out.status).toBe(1); expect(out.stderr.trim()).toBe(".coffee-bean: cannot read (EACCES).");
  } finally { chmodSync(dir, 0o755); f.close(); }
});

for (const [label, change] of [
  ["scorer worker item with non-callable toString", (f: ReturnType<typeof fixture>) => f.put(paths[0]!, originalScorer.replace("scopeMode: task", "workers: [{toString: 1}]"))],
  ["suite worker with non-callable toString", (f: ReturnType<typeof fixture>) => f.put(paths[1]!, "name: Replay\nworker: {toString: 1}\ntasks: [fix]\n")],
  ["scorer workers mapping with non-callable toString", (f: ReturnType<typeof fixture>) => f.put(paths[0]!, originalScorer.replace("scopeMode: task", "workers: {toString: 1}"))],
  ["scorer name mapping and workers number", (f: ReturnType<typeof fixture>) => f.put(paths[0]!, originalScorer.replace("name: Task compliance", "name: {toString: 1}").replace("scopeMode: task", "workers: 5"))],
  ["suite task item mapping", (f: ReturnType<typeof fixture>) => f.put(paths[1]!, "name: Replay\nscopeMode: task\ntasks: [{toString: 1}]\n")],
] as const) test(`Bun and Node preserve other problems: ${label}`, async () => {
  const f = fixture(); try {
    change(f); plant(f);
    const bundle = await Bun.build({ entrypoints: [join(root, "src/bench/cli-main.ts")], target: "node", format: "esm" });
    expect(bundle.success).toBe(true);
    const nodeFile = join(f.dir, "cli.mjs"); await Bun.write(nodeFile, await bundle.outputs[0]!.text());
    const bun = cli(f.dir), node = spawnSync("node", [nodeFile, "check", "--repo", f.dir], { encoding: "utf8" });
    expect(node.status).toBe(1); expect(bun.status).toBe(1); expect(node.stderr).toBe(bun.stderr); expect(node.stdout).toBe(bun.stdout);
    for (const path of planted) expect(bun.stderr).toContain(path);
    expect(bun.stderr).not.toContain("No default value");
    for (const line of bun.stderr.trim().split("\n")) expect(line.startsWith(".coffee-bean/")).toBe(true);
    if (label === "scorer worker item with non-callable toString") expect(bun.stderr.split("\n").filter(line => line.includes(paths[0]!))).toHaveLength(1);
  } finally { f.close(); }
});

const pathCases = [
  ["prefix with colon", "good:x", "good:x", false], ["valid prefix sibling", "good-2", "good-2", true],
  ["space", "good x", "good x", false], ["fullwidth slash", "good／x", "good／x", false], ["division slash", "good∕x", "good∕x", false],
  ["line feed", "good\nx", "good\\nx", false], ["carriage return", "good\rx", "good\\rx", false], ["tab", "good\tx", "good\\tx", false],
  ["escape", "good\u001bx", "good\\u001bx", false], ["backspace", "good\bx", "good\\u0008x", false],
  ["delete", "good\u007fx", "good\\u007fx", false], ["next line", "good\u0085x", "good\\u0085x", false],
  ["line separator", "good\u2028x", "good\\u2028x", false], ["paragraph separator", "good\u2029x", "good\\u2029x", false],
] as const;
function assertSafeLines(output: string) {
  for (const line of output.split("\n")) for (const ch of line) {
    const n = ch.charCodeAt(0);
    expect(n < 32 || (n >= 127 && n <= 159) || n === 0x2028 || n === 0x2029).toBe(false);
  }
}
for (const kind of ["scorer", "suite", "task"] as const) for (const [label, name, shown, valid] of pathCases) test(`path display and ownership: ${kind} ${label}`, () => {
  const f = fixture(); try {
    f.put("scorers/good/scorer.md", originalScorer.replace("name: Task compliance", "name: Good scorer"));
    f.put("benchmarks/good/suite.yaml", "name: Good suite\nscopeMode: task\n");
    plant(f);
    let path: string, displayPath: string;
    if (kind === "scorer") {
      path = `scorers/${name}/scorer.md`; displayPath = `scorers/${shown}`;
      f.put(path, originalScorer.replace("name: Task compliance", "name: Candidate scorer"));
    } else if (kind === "suite") {
      path = `benchmarks/${name}/suite.yaml`; displayPath = `benchmarks/${shown}`;
      f.put(path, "name: Candidate suite\nscopeMode: task\n");
    } else {
      path = `benchmarks/subject/tasks/${name}.yaml`; displayPath = `benchmarks/subject/tasks/${shown}.yaml`;
      f.put("benchmarks/subject/suite.yaml", `name: Subject\nscopeMode: task\ntasks: ${valid ? `[${name}]` : "[]"}\n`);
      f.put(path, "title: Fix\nprompt: Fix\nsuccessCriteria: Works\n");
    }
    const result = readEvalFiles(f.dir), out = cli(f.dir);
    const node = spawnSync("node", [nodeFile, "check", "--repo", f.dir], { encoding: "utf8" });
    expect([node.status, node.stdout, node.stderr]).toEqual([out.status, out.stdout, out.stderr]);
    expect(out.status).toBe(1); assertSafeLines(out.stdout); assertSafeLines(out.stderr);
    const lines = out.stderr.trimEnd().split("\n"); expect(lines).toHaveLength(result.problemDetails.length);
    for (const line of lines) expect(line.startsWith(".coffee-bean/")).toBe(true);
    expect(out.stdout).toContain("good: Good scorer"); expect(out.stdout).toContain("good: Good suite");
    expect(out.stderr).toContain(".coffee-bean/scorers/planted/scorer.md:");
    if (valid) expect(out.stdout).toContain(kind === "scorer" ? "good-2: Candidate scorer" : kind === "suite" ? "good-2: Candidate suite" : "subject: Subject");
    else expect(out.stderr).toContain(`.coffee-bean/${displayPath}:`);
  } finally { f.close(); }
});
test.skip("NUL in filesystem paths is unsupported by the operating system", () => {});

test("summary names and other parsed strings render as single safe lines", () => {
  const f = fixture(); try {
    const s = structuredClone(scorer) as any;
    s.name = "Task compliance\nsecond line\r\t\u001b\u2028\u2029";
    s.description = "description\nsecond line";
    s.labels[0].description = "label\nsecond line";
    f.set(0, s);
    f.put(paths[1]!, 'name: |-\n  Suite\n  second suite line\nscopeMode: task\ntasks: [fix]\n');
    f.put("scorers/control/scorer.md", `---\n${stringify({ ...scorer, name: "\u001b\u0001" })}---\nRubric\n`);
    f.put("scorers/long/scorer.md", `---\n${stringify({ ...scorer, name: "z".repeat(500) })}---\nRubric\n`);
    plant(f);
    const out = cli(f.dir); const node = spawnSync("node", [nodeFile, "check", "--repo", f.dir], { encoding: "utf8" });
    expect([node.status, node.stdout, node.stderr]).toEqual([out.status, out.stdout, out.stderr]);
    expect(out.status).toBe(1); assertSafeLines(out.stdout); assertSafeLines(out.stderr);
    expect(out.stdout).toContain("Task compliance\\nsecond line\\r\\t\\u001b\\u2028\\u2029");
    expect(out.stdout).toContain("Suite\\nsecond suite line"); expect(out.stdout).toContain("control: \\u001b\\u0001");
    expect(out.stdout).toContain("z".repeat(160)); expect(out.stdout).not.toContain("z".repeat(161));
    expect(out.stdout.split("\n").filter(Boolean)).toHaveLength(4);
    expect(out.stdout).not.toContain("description"); expect(out.stdout).not.toContain("label\\nsecond line");
    expect(out.stderr).toContain("scorers/planted/scorer.md:");
  } finally { f.close(); }
});

test("CLI formats paths and names before the shared output boundary", () => {
  const source = readFileSync(join(root, "src/bench/cli-main.ts"), "utf8");
  expect(source).toContain("describeValue(problem.path, 2048)");
  expect(source.match(/describeValue\(item\.name\)/g)).toHaveLength(2);
  expect(source.match(/console\.(?:log|error)\(/g)).toHaveLength(2);
});
