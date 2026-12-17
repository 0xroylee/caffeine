import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cases, artifact, prompt } from "../cases.mjs";
import { piArgs } from "../pi.mjs";
import { score } from "../score.mjs";

export const model = "gpt-6-luna";

// Only the file names and sizes at the original revision supplied the filler lines.
export function fixtures() {
  const tree = execFileSync("git", ["ls-tree", "-rl", "--full-tree", "06422a531b0960ee5363d9bd06c1d024b83468f9"],
    { cwd: import.meta.dirname, encoding: "utf8" });
  const files = tree.split("\n").filter(s => s.startsWith("100")).map(s => {
    const [meta, file] = s.split("\t");
    return "archive inventory " + file + " | bytes=" + meta.split(/\s+/).at(-1);
  });
  const tasks = JSON.parse(readFileSync(new URL("tasks.json", import.meta.url), "utf8"));
  const result = { build: cases.build };
  for (const [i, [id, task]] of Object.entries(tasks).entries()) {
    result[id] = { ...task, noise: n => files[n + i * 157] };
  }
  return result;
}

export function excerpt(terms, log) {
  const match = spawnSync("rg", ["--no-config", "-i", "-w", "-F", "-C", "1",
    ...terms.flatMap(t => ["-e", t]), "evidence.log"], { encoding: "utf8" });
  if (match.error) throw match.error;
  if (match.status === 1 && !match.stdout && !match.stderr) return log;
  if (match.status !== 0) throw Error(match.stderr || "Evidence search failed");
  return "[Partial. Other lines omitted. Original in evidence.log.]\n" + match.stdout;
}

// Pi accepts partial model names. Reject a fuzzy match before sending any evidence.
function checkProfile() {
  const agentDir = join(process.env.HOME, ".pi", "agent");
  for (const name of ["SYSTEM.md", "APPEND_SYSTEM.md"]) {
    if (existsSync(join(agentDir, name))) throw Error("Custom Pi prompt would change this benchmark: " + name);
  }
  const catalog = execFileSync("pi", ["--offline", "--no-extensions", "--no-skills", "--no-mcp",
    "--no-context-files", "--no-prompt-templates", "--list-models", model], { encoding: "utf8", timeout: 30000 });
  if (!catalog.split("\n").some(line => {
    const [provider, id] = line.trim().split(/\s+/);
    return provider === "openai-codex" && id === model;
  })) throw Error("Pi needs the exact openai-codex/" + model + " model");
}

// Only credit complete, reviewed explanations. Keyword hits can deny the cause.
// Unrecognized wording stays in the observations for manual inspection.
const causes = JSON.parse(readFileSync(new URL("causes.json", import.meta.url), "utf8"));
export function checkCause(row) {
  const rule = causes[row.task];
  if (!row.qualified || !rule) return;
  for (const [check, accepted] of Object.entries(rule)) {
    const reason = row.answer.checks[check].reason.trim().toLowerCase().replace(/\.$/, "");
    if (!accepted.includes(reason)) row.unverified.push(check);
  }
}

if (import.meta.main) {
  const { task, sample, blueprint } = JSON.parse(readFileSync(0, "utf8"));
  const fixture = fixtures()[task.id], stage = blueprint.stages.review;
  if (!fixture || task.prompt !== fixture.brief || stage.action !== "review") throw Error("Unknown input");
  checkProfile();
  const start = performance.now();
  const log = artifact(fixture);
  writeFileSync("evidence.log", log, { flag: "wx", mode: 0o600 });
  const view = stage.prompt.includes("hand off numbered matches") ? excerpt(fixture.terms, log) : log;
  const input = stage.prompt + "\n" + prompt(fixture, "", view);
  const call = spawnSync("pi", piArgs(model), { input, encoding: "utf8", timeout: 120000, maxBuffer: 32 * 1024 * 1024 });
  const row = score({ task: task.id, sample, digest: blueprint.digest, model,
    inputHash: createHash("sha256").update(input).digest("hex") }, call.stdout ?? "", model, fixture);
  row.ms = Math.max(1, Math.round(performance.now() - start));
  if (call.error || call.status !== 0 || call.stderr?.includes("Failed to load extension"))
    row.errors.push(call.error?.message ?? "Pi setup or exit failure");
  checkCause(row);
  row.qualified = row.qualified && !row.unverified.length && !row.retries && !row.errors.length;
  appendFileSync(join(process.argv[2], "observations.jsonl"), JSON.stringify(row) + "\n", { mode: 0o600 });
  if (!row.fresh || row.errors.length) throw Error("Invalid session: " + row.errors.join(", "));
  const defects = row.missed.length + row.unsupported.length + row.unverified.length + Number(row.wrong);
  console.log(JSON.stringify({ score: row.qualified ? 100 : 0, defects, regressions: 0,
    firstPass: row.qualified, freshTokens: row.fresh, durationMs: row.ms }));
}
