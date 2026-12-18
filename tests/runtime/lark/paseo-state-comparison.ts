import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, realpathSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createPaseoDelivery as candidate } from "../../../packages/messaging/src/paseo-delivery.ts";

const baselineRoot = process.argv[2];
if (!baselineRoot) throw new Error("Supply the baseline export directory");
const legacy = resolve(baselineRoot, "automation/caffeine/lark/paseo-delivery.mjs");
const previous = resolve(baselineRoot, "automation/caffeine/src/lark/paseo-delivery.ts");
const baselineModule = await import(pathToFileURL(existsSync(legacy) ? legacy : existsSync(previous) ? previous :
  resolve(baselineRoot, "automation/caffeine/src/plugins/paseo-delivery.ts")).href);
const baseline = baselineModule.createPaseoDelivery as typeof candidate;
const scratch = mkdtempSync(join(tmpdir(), "caffeine-delivery-compare-"));
const saved = { PATH: process.env.PATH, HOME: process.env.HOME, PASEO_HOST: process.env.PASEO_HOST };
const job = { root: "root", issueUrl: "https://github.com/owner/repo/issues/9", request: "request", accepted: "accept" };
const attempt = "11111111-1111-4111-8111-111111111111";
const runId = "agent-1";
const token = "COORD1-" + attempt;
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

function snapshot(root: string): Array<{ path: string; mode: number; contents: string | null }> {
  const result: Array<{ path: string; mode: number; contents: string | null }> = [];
  const visit = (dir: string, prefix = "") => {
    for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const relative = prefix ? prefix + "/" + entry.name : entry.name;
      const path = join(dir, entry.name);
      result.push({ path: relative, mode: statSync(path).mode & 0o777,
        contents: entry.isDirectory() ? null : readFileSync(path, "utf8") });
      if (entry.isDirectory()) visit(path, relative);
    }
  };
  visit(root);
  return result;
}

async function trial(label: string, create: typeof candidate, generated = false) {
  const root = join(scratch, label);
  const home = join(root, "home"), bin = join(root, "bin"), state = join(root, "state");
  const work = join(state, "owner", "repo", "9"), checkout = join(work, "checkout");
  const handoffs = join(work, "handoffs");
  for (const path of [home, bin, checkout, handoffs, join(home, ".paseo/agents/p"), join(home, ".claude/projects/p")]) {
    mkdirSync(path, { recursive: true, mode: 0o700 });
  }
  const revision = hash([job.root, job.request, job.accepted]);
  const key = ["owner/repo", "9", revision, "paseo-review-ready-pr-v1"];
  const claim = hash(key);
  writeFileSync(join(handoffs, claim + ".json"), JSON.stringify({ key, workspace: "workspace-1", host: null,
    model: "claude-sonnet-5-5", effort: "high", attempt }), { mode: 0o600 });
  writeFileSync(join(handoffs, claim + ".receipt.json"), JSON.stringify({ attempt, runId }), { mode: 0o600 });
  if (!generated) {
    writeFileSync(join(work, "assignment.md"), "legacy assignment bytes\n", { mode: 0o600 });
  }
  writeFileSync(join(home, ".paseo/agents/p", runId + ".json"), JSON.stringify({ runtimeInfo: { sessionId: "session-1" } }));
  writeFileSync(join(home, ".claude/projects/p/session-1.jsonl"), [
    { type: "api-request", id: "req", params: { output_config: { effort: "high" } } },
    { type: "assistant", requestRef: "req", message: { model: "claude-sonnet-5-5", content: [{ type: "text", text: "READY " + token }] } },
  ].map(item => JSON.stringify(item)).join("\n"));
  const report = "Reviewed-tree: " + "c".repeat(40) + "\nVERDICT: PASS";
  const fake = `#!/usr/bin/env node
const fs = require("node:fs"), path = require("node:path");
const args = process.argv.slice(2), name = path.basename(process.argv[1]);
const checkout = ${JSON.stringify(checkout)}, home = ${JSON.stringify(home)}, token = ${JSON.stringify(token)};
let out;
if (name === "git") {
  if (args[0] === "-C" && args[2] === "cat-file") out = "commit";
  else if (args[0] === "-C" && args[2] === "ls-tree") out = "";
  else if (args[0] === "remote") out = "https://github.com/owner/repo.git";
  else if (args[0] === "branch") out = "codex/caffeine-issue-9";
  else if (args[1] === "--show-toplevel") out = checkout;
  else out = "a".repeat(40);
} else if (name === "gh") {
  const route = args[1];
  if (route === "repos/owner/repo") out = { default_branch: "main" };
  else if (route.includes("/compare/")) out = { status: "ahead" };
  else if (route.includes("/pulls/")) out = { state: "open", draft: false,
    html_url: "https://github.com/owner/repo/pull/12", base: { ref: "main", repo: { full_name: "owner/repo" } },
    head: { ref: "codex/caffeine-issue-9", repo: { full_name: "owner/repo" }, sha: "b".repeat(40) } };
  else out = { commit: { sha: "b".repeat(40), commit: { tree: { sha: "c".repeat(40) } } } };
} else if (name === "paseo") {
  if (args[0] === "workspace") out = [{ workspaceId: "workspace-1", cwd: checkout, isolation: "local" }];
  else if (args[0] === "inspect") out = { Id: args[1], Name: args[1] === "reviewer" ? "job/reviewer/1" : args[1] === "builder" ? "job/builder/1" : "job/coordinator/1", Cwd: checkout, Provider: "claude", Model: "claude-sonnet-5-5", Thinking: "high", Mode: "auto" };
  else if (args[0] === "send") { fs.copyFileSync(args[args.indexOf("--prompt-file") + 1], home + "/sent"); out = {}; }
  else if (args[0] === "logs" && args[1] === "reviewer") out = { agentId: "reviewer", items: [{ type: "assistant_message", text: ${JSON.stringify(report)} }] };
  else if (args[0] === "logs") { const items = [{ type: "assistant_message", text: "READY " + token }]; if (fs.existsSync(home + "/sent")) items.push({ type: "user_message", text: fs.readFileSync(home + "/sent", "utf8"), messageId: "m1" }); out = { agentId: "agent-1", items }; }
  else throw Error("unexpected paseo call: " + args.join(" "));
} else throw Error("unexpected binary");
console.log(typeof out === "string" ? out : JSON.stringify(out));`;
  for (const name of ["git", "gh", "paseo"]) writeFileSync(join(bin, name), fake, { mode: 0o755 });
  process.env.PATH = bin + ":" + saved.PATH;
  process.env.HOME = home;
  delete process.env.PASEO_HOST;
  const delivery = create({ repo: "owner/repo", stateDir: state });
  assert.deepEqual(await delivery.advance(job), { state: "running", runId });
  const tree = "c".repeat(40), sha = "b".repeat(40), base = "a".repeat(40);
  writeFileSync(join(work, "release.json"), JSON.stringify({ prUrl: "https://github.com/owner/repo/pull/12", sha, tree, reviewerRunId: "reviewer", implementerRunId: "builder" }), { mode: 0o600 });
  assert.equal(existsSync(join(work, "routes.json")), false, "never repin a legacy claim");
  writeFileSync(join(work, "review.txt"), report, {mode:0o600});
  writeFileSync(join(work, "receipts.json"), JSON.stringify([{ required_check: "confirmed-acceptance", baseline_commit: base, candidate_tree: tree, status: "PASS" }]), { mode: 0o600 });
  assert.deepEqual(await delivery.advance({ ...job, expectedRunId: runId }), { state: "review-ready", runId, prUrl: "https://github.com/owner/repo/pull/12" });
  return snapshot(work);
}
async function commandFailure(label: string, create: typeof candidate) {
  const dir = join(scratch, label);
  const bin = join(dir, "bin");
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, "gh"), "#!/bin/sh\necho fixture-failure >&2\nexit 42\n", { mode: 0o700 });
  process.env.PATH = bin + ":" + saved.PATH;
  process.env.HOME = dir;
  delete process.env.PASEO_HOST;
  try {
    await create({ repo: "owner/repo", stateDir: join(dir, "state") }).advance(job);
    throw new Error("Expected command failure");
  } catch (error) {
    return (error as Error).message;
  }
}
try {
  const expected = await trial("baseline", baseline);
  const actual = await trial("candidate", candidate);
  assert.deepEqual(actual, expected);
  console.log(`PASS full delivery state: ${actual.length} files and directories`);
  const oldGenerated = await trial("baseline-generated", baseline, true);
  const newGenerated = await trial("candidate-generated", candidate, true);
  const packet = (entries: typeof actual, label: string, project: string) => {
    const assignment = entries.find(entry => entry.path === "assignment.md")?.contents;
    assert.ok(assignment);
    const sent = entries.find(entry => entry.path.endsWith(".assignment.txt"))?.contents;
    const receipt = entries.find(entry => entry.path.endsWith(".delivered.json"))?.contents;
    assert.ok(sent && receipt);
    assert.equal(JSON.parse(receipt).sha256, createHash("sha256").update(sent).digest("hex"));
    return assignment.replaceAll(join(scratch, label), "<RUN>").replaceAll(project, "<PROJECT>");
  };
  const projectRoot = resolve(import.meta.dir, "../../..");
  const revised = packet(newGenerated, "candidate-generated", projectRoot);
  const original = packet(oldGenerated, "baseline-generated", realpathSync(join(baselineRoot, "automation/caffeine")));
  for (const file of ["deliver-task/SKILL.md", "intake-task/references/review-to-pr.md", "intake-task/scripts/open-reviewed-pr.mjs"]) {
    assert.ok(revised.includes("<PROJECT>/skills/" + file));
    assert.ok(existsSync(join(projectRoot, "skills", file)));
  }
  assert.doesNotMatch(revised, /--review-plan|review-plan.json/);
  assert.match(revised, /reviewerRunId/);
  const withoutReviewInstructions = (text: string) => text.replace(
    / (?:Allow at most two review rounds|Keep the legacy single-reviewer).*?\n\nFollow all required/, "\nFollow all required");
  assert.equal(withoutReviewInstructions(revised), withoutReviewInstructions(original));
  console.log("PASS generated assignment and delivery digest");
  const baselineFailure = await commandFailure("baseline-error", baseline);
  assert.match(baselineFailure, /fixture-failure/);
  assert.equal(await commandFailure("candidate-error", candidate), baselineFailure);
  console.log("PASS command failure message");
} finally {
  for (const [name, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[name]; else process.env[name] = value;
  }
  rmSync(scratch, { recursive: true, force: true });
}
