import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync, readFileSync, openSync, closeSync } from "node:fs";
import { join, resolve } from "node:path";
import { cases, schedule, artifact, prompt } from "./cases.mjs";
import { view } from "./views.mjs";

if (!process.argv[2]) throw Error("Usage: node run.mjs NEW_DIRECTORY [--retry-setup]");
const retry = process.argv[3] === "--retry-setup";
const root = resolve(process.argv[2]);
const out = retry ? join(root, "retry") : root;
mkdirSync(out); // refuse to overwrite any previous attempt
const cli = (cwd, command, ...args) => execFileSync(command, args, { cwd, encoding: "utf8", timeout: 30000 });
const save = (path, data) => writeFileSync(path, JSON.stringify(data, null, 2) + "\n");
const model = "gpt-6.2-sol", effort = "low";
const args = ["-p", "--mode", "json", "--provider", "openai-codex", "--model", model,
  "--thinking", effort, "--no-session", "--no-builtin-tools", "--no-mcp", "--no-extensions",
  "--no-context-files", "--no-skills", "--no-prompt-templates", "--offline",
  "-e", join(import.meta.dirname, "evidence.ts")];
const versions = Object.fromEntries(["rtk", "codegraph", "pi"].map(cmd => [cmd, cli(out, cmd, "--version").trim()]));
const manifest = { model, effort, node: process.version, versions, schedule: schedule() };
if (retry && JSON.stringify(manifest) !== JSON.stringify(JSON.parse(readFileSync(join(root, "manifest.json"))))) {
  throw Error("Cannot retry with a different runtime or schedule");
}
save(join(out, "manifest.json"), manifest);

// Freeze the shared code snapshot once, like the pre-indexed checkout.
const project = join(out, "project");
mkdirSync(project);
for (const [file, text] of Object.entries(cases.debug.sources)) writeFileSync(join(project, file), text);
cli(project, "codegraph", "init", "-y", ".");
const graph = ["lookup", "render"].map(symbol => cli(project, "codegraph", "node", symbol)).join("\n");
if (!graph.includes("record.label") || !graph.includes("return lookup")) throw Error("Missing CodeGraph source");
writeFileSync(join(out, "graph.txt"), graph);

for (const [n, slot] of schedule().entries()) {
  const { arm, task } = slot;
  const id = String(n + 1).padStart(2, "0");
  const cwd = join(out, id);
  if (retry) {
    const first = join(root, id);
    const previous = JSON.parse(readFileSync(join(first, "attempt.json")));
    if (!previous.error || existsSync(join(first, "events.jsonl"))) continue;
    if (readFileSync(join(first, "evidence.log"), "utf8") !== artifact(cases[task])) throw Error("Changed fixture");
  }
  mkdirSync(cwd);
  writeFileSync(join(cwd, "evidence.log"), artifact(cases[task]));
  const metrics = { ...slot, searches: 0, indexMs: null };
  const start = performance.now();
  try {
    const initial = await view(cwd, arm, cases[task], metrics);
    metrics.viewMs = Math.round(performance.now() - start);
    const input = prompt(cases[task], cases[task].sources ? graph : "", initial);
    writeFileSync(join(cwd, "prompt.txt"), input);
    const files = ["events.jsonl", "stderr.txt"].map(f => openSync(join(cwd, f), "w"));
    try {
      const result = spawnSync("pi", args, { cwd, input, stdio: ["pipe", ...files], timeout: 120000 });
      if (result.error || result.status !== 0) throw result.error ?? Error("Pi exit " + result.status);
    } finally {
      files.forEach(fd => closeSync(fd));
    }
    if (readFileSync(join(cwd, "stderr.txt"), "utf8").includes("Failed to load extension")) {
      throw Error("Extension unavailable");
    }
  } catch (e) {
    metrics.error = e.message;
  }
  metrics.ms = Math.round(performance.now() - start);
  save(join(cwd, "attempt.json"), metrics);
  console.log(n + 1, task, arm, metrics.ms, metrics.error ?? "");
}
