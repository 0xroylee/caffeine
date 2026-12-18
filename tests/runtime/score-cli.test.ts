import { afterEach, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Claude } from "../../packages/core/src/score/judge.ts";
import { readScorer } from "../../packages/core/src/bench/eval-files.ts";
import starter from "../../scorers/task-compliance/scorer.md" with { type: "text" };
const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const root = resolve(import.meta.dir, "../..");
function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "score-cli-")); dirs.push(dir);
  const bin = join(dir, "bin"), repo = join(dir, "repo"), state = join(dir, "state"), log = join(dir, "log");
  mkdirSync(bin); mkdirSync(repo);
  for (const name of ["gh", "claude"]) {
    const file = join(bin, name);
    writeFileSync(file, `#!/bin/sh\nexec '${process.execPath}' '${join(root, `tests/runtime/parity/fake-score-${name}.ts`)}' "$@"\n`); chmodSync(file, 0o755);
  }
  const env = { ...process.env, PATH: bin, XDG_STATE_HOME: state, FAKE_SCORE_LOG: log };
  const treeHash = () => {
    const digest = createHash("sha256");
    const walk = (dir: string) => { for (const item of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) { const path = join(dir, item.name); digest.update(path.slice(repo.length)); if (item.isDirectory()) walk(path); else digest.update(readFileSync(path)); } };
    walk(repo); return digest.digest("hex");
  };
  const run = (args: string[], mode = "grade", repoDir = repo, stateHome = state) => {
    const before = treeHash();
    const result = spawnSync(process.execPath, [join(root, "runtime/score/cli.mjs"), ...args, "--repo", repoDir], { encoding: "utf8", env: { ...env, XDG_STATE_HOME: stateHome, FAKE_SCORE_MODE: mode } });
    expect(treeHash()).toBe(before);
    if (args.includes("--pr") && result.stdout) {
      const output = result.stdout.endsWith("\n") ? result.stdout.slice(0, -1) : result.stdout;
      for (const line of output.split(/\r?\n/)) expect(line).toMatch(/^#[1-9]\d*\s/);
    }
    return result;
  };
  const scorer = (raw: string) => { const path = join(repo, ".caffeine/scorers/task-compliance"); mkdirSync(path, { recursive: true }); writeFileSync(join(path, "scorer.md"), raw); };
  return { dir, bin, repo, state, log, env, run, scorer };
}
test("CLI grades, reuses, deduplicates, reports and never writes to repo or GitHub", () => {
  const f = fixture();
  const first = f.run(["--pr", "17", "--pr", "17"]); expect(first.status).toBe(0); expect(first.stdout).toContain("#17  task-compliance  compliant  1.00  pass"); expect(first.stdout.trim().split("\n")).toHaveLength(1);
  expect(readFileSync(f.log, "utf8").match(/^JUDGE/gm)).toHaveLength(1);
  const second = f.run(["--pr", "17"]); expect(second.stdout).toContain("reused"); expect(readFileSync(f.log, "utf8").match(/^JUDGE/gm)).toHaveLength(1);
  expect(f.run(["report"]).stdout).toContain("compliant 1"); expect(JSON.parse(f.run(["report", "--json"]).stdout).scorers[0].graded).toBe(1);
  expect(readFileSync(f.log, "utf8")).not.toContain("WRITE"); expect(existsSync(join(f.repo, ".caffeine"))).toBe(false);
});
test.each([[[]], [["--pr", "abc"]], [["--pr", "0"]], [["--pr", "-3"]], [["--help", "--pr", "17"]], [["--pr", "1", "--pr", "2", "--brief", "x"]], [["--pr", "1", "--max-chars", "0"]]])("rejects bad usage %j", args => {
  const f = fixture(), result = f.run(args); expect(result.status).toBe(2); expect(result.stderr).toContain("Usage:"); expect(existsSync(f.log)).toBe(false);
});
test("missing brief and judge errors use per-PR lines and continue a batch", () => {
  const f = fixture(); const noBrief = f.run(["--pr", "18"], "no-brief"); expect(noBrief.status).toBe(0); expect(noBrief.stdout).toContain("#18  task-compliance  not scored: no brief");
  const missing = f.run(["--pr", "404", "--pr", "17"]); expect(missing.status).toBe(1); expect(missing.stdout).toContain("#404  task-compliance  failed:"); expect(missing.stdout).toContain("#17  task-compliance  compliant");
  const judge = f.run(["--pr", "19"], "judge-fail"); expect(judge.status).toBe(1); expect(judge.stdout).toContain("#19  task-compliance  failed:");
  rmSync(join(f.bin, "claude")); const missingJudge = f.run(["--pr", "20"]); expect(missingJudge.status).toBe(1); expect(missingJudge.stdout).toContain("#20  task-compliance  failed:");
});
test.each(["openai-codex/gpt-6.2-sol", "gpt-4", "claude-", "Claude-haiku", "haiku/other"])("rejects unsupported model %s before GitHub", model => {
  const f = fixture(); f.scorer(starter.replace("scopeMode: task", `scopeMode: task\nmodel: ${model}`)); const result = f.run(["--pr", "1"]); expect(result.status).toBe(2); expect(result.stderr).toContain("judge model not supported"); expect(existsSync(f.log)).toBe(false);
});
test("invalid and worker scorers fail before GitHub", () => {
  const f = fixture(); f.scorer(starter.replace("passingScore: 1", "passingScore: 9")); let result = f.run(["--pr", "1"]); expect(result.status).toBe(2); expect(result.stderr).toContain("passingScore");
  f.scorer(starter.replace("scopeMode: task", "workers: [build]")); result = f.run(["--pr", "1"]); expect(result.status).toBe(2); expect(result.stderr).toContain("not supported yet"); expect(existsSync(f.log)).toBe(false);
});
test("judge timeout is a failure and cannot save a grade", () => {
  const f = fixture(), file = join(f.bin, "claude"); writeFileSync(file, "#!/bin/sh\nexec /bin/sleep 2\n"); chmodSync(file, 0o755);
  const old = process.env.PATH; process.env.PATH = f.bin;
  try { expect(() => new Claude(30).call("prompt", "haiku")).toThrow(); expect(existsSync(f.state)).toBe(false); } finally { process.env.PATH = old; }
});

test("input limits and rejected diffs are reported and saved without judging", () => {
  const f = fixture();
  const tooLarge = f.run(["--pr", "31", "--max-chars", "2"]); expect(tooLarge.status).toBe(0); expect(tooLarge.stdout).toContain("#31"); expect(tooLarge.stdout).toContain("too large"); expect(tooLarge.stdout).toContain("limit 2");
  const noDiff = f.run(["--pr", "32"], "diff-refused"); expect(noDiff.status).toBe(0); expect(noDiff.stdout).toContain("GitHub did not return the diff");
  expect(readFileSync(f.log, "utf8")).not.toContain("JUDGE");
});

test("publisher CLI copies the exact non-UTF-8 report bytes from its gate input", () => {
  const f = fixture(), tree = "b".repeat(40), sha = "a".repeat(40);
  const bin = join(f.bin, "gh"); writeFileSync(bin, `#!/bin/sh\nexec '${process.execPath}' '${join(root, "tests/runtime/parity/fake-gh.ts")}' "$@"\n`); chmodSync(bin, 0o755);
  const bytes = Buffer.concat([Buffer.from([0xff, 0x0a]), Buffer.from(`Reviewed-tree: ${tree}\nVERDICT: PASS\n`)]);
  const review = join(f.dir, "review"), required = join(f.dir, "required"), receipts = join(f.dir, "receipts"), body = join(f.dir, "body");
  writeFileSync(review, bytes); writeFileSync(required, JSON.stringify({ baseline_commit: sha, required_checks: [] })); writeFileSync(receipts, "[]"); writeFileSync(body, "Body");
  const cli = join(root, "skills/intake-task/scripts/open-reviewed-pr.mjs");
  const result = spawnSync(process.execPath, [cli, "--repo", "demo/product", "--base", "trunk", "--head", "delivery/17", "--sha", sha, "--tree", tree, "--review", review, "--required-checks", required, "--receipts", receipts, "--title", "Title", "--body-file", body], { encoding: "utf8", env: { ...f.env, FAKE_GH_MODE: "existing", FAKE_GH_DIR: f.dir } });
  expect(result.status).toBe(0); expect(readFileSync(join(f.state, "caffeine/reviews/demo/product/pr-17/review.md"))).toEqual(bytes);
  rmSync(f.state, { recursive: true }); writeFileSync(f.state, "not a directory");
  const failedCopy = spawnSync(process.execPath, [cli, "--repo", "demo/product", "--base", "trunk", "--head", "delivery/17", "--sha", sha, "--tree", tree, "--review", review, "--required-checks", required, "--receipts", receipts, "--title", "Title", "--body-file", body], { encoding: "utf8", env: { ...f.env, FAKE_GH_MODE: "existing", FAKE_GH_DIR: f.dir } });
  expect(failedCopy.status).toBe(0); expect(failedCopy.stdout).toBe(result.stdout); expect(failedCopy.stderr).toContain("Warning: could not save review report");
});

test("a PR with no authoritative closing links has no brief", () => {
  const f = fixture(), result = f.run(["--pr", "44"], "body-code");
  expect(result.status).toBe(0); expect(result.stdout).toContain("not scored: no brief");
});

test("a judge failure leaves other PRs in the batch able to finish", () => {
  const f = fixture(), result = f.run(["--pr", "17", "--pr", "18"], "judge-fail-first");
  expect(result.status).toBe(1); expect(result.stdout).toContain("#17  task-compliance  failed:"); expect(result.stdout).toContain("#18  task-compliance  compliant");
  expect(existsSync(join(f.state, "caffeine/scores/demo/repo/pr-17--task-compliance.json"))).toBe(false);
});
test("a state write error is reported for the PR without a saved grade", () => {
  const f = fixture(); writeFileSync(f.state, "not a directory");
  const result = f.run(["--pr", "55"]);
  expect(result.status).toBe(1); expect(result.stdout).toContain("#55  task-compliance  failed:"); expect(readFileSync(f.state, "utf8")).toBe("not a directory");
});

test("the authoritative closing list discovers its same-repo brief", () => {
  const f = fixture(), result = f.run(["--pr", "45"], "body-linked");
  expect(result.status).toBe(0); expect(result.stdout).toContain("#45  task-compliance  compliant");
});

test("a failing grade is saved and exits successfully", () => {
  const f = fixture(), result = f.run(["--pr", "56"], "partial");
  expect(result.status).toBe(0); expect(result.stdout).toContain("partial  0.50  fail");
  const saved = JSON.parse(readFileSync(join(f.state, "caffeine/scores/demo/repo/pr-56--task-compliance.json"), "utf8")); expect(saved.pass).toBe(false); expect(saved.score).toBe(.5);
});

test.each(["bad-json", "invalid-label"])("invalid judge response %s is not saved", mode => {
  const f = fixture(), result = f.run(["--pr", "57"], mode);
  expect(result.status).toBe(1); expect(result.stdout).toContain("#57  task-compliance  failed:"); expect(existsSync(join(f.state, "caffeine/scores/demo/repo/pr-57--task-compliance.json"))).toBe(false);
  expect((readFileSync(f.log, "utf8").match(/^JUDGE/gm) ?? []).length).toBe(mode === "invalid-label" ? 2 : 1);
});

test("the authoritative closing list excludes issues from another repo", () => {
  const f = fixture(), result = f.run(["--pr", "58"], "cross-repo");
  expect(result.status).toBe(0); expect(result.stdout).toContain("#58  task-compliance  compliant");
  const saved = JSON.parse(readFileSync(join(f.state, "caffeine/scores/demo/repo/pr-58--task-compliance.json"), "utf8"));
  expect(saved.briefSource.issues).toEqual([8]);
});
test("fake gh rejects writes while permitting GET and query operations", () => {
  const f = fixture(), gh = join(f.bin, "gh");
  const call = (args: string[]) => spawnSync(gh, args, { encoding: "utf8", env: f.env });
  expect(call(["api", "repos/demo/repo/issues/8", "--method", "GET"]).status).toBe(0);
  expect(call(["api", "graphql", "-f", "query=query { viewer { login } }"]).status).toBe(0);
  expect(call(["api", "repos/demo/repo/issues/8", "--method", "POST"]).status).toBe(1);
  expect(call(["api", "graphql", "-f", "query=mutation { deleteThing }"]).status).toBe(1);
  expect(call(["pr", "edit", "17"]).status).toBe(1);
  expect(readFileSync(f.log, "utf8").match(/^WRITE/gm)).toHaveLength(3);
});

test("the authoritative list sorts and deduplicates same-repo issues", () => {
  const f = fixture(), result = f.run(["--pr", "59"], "multiple");
  expect(result.status).toBe(0);
  const saved = JSON.parse(readFileSync(join(f.state, "caffeine/scores/demo/repo/pr-59--task-compliance.json"), "utf8"));
  expect(saved.briefSource.issues).toEqual([3, 8, 9]);
  expect(readFileSync(f.log, "utf8")).not.toContain("issues/99");
});

test("a runtime unknown-model response is a usage-level failure", () => {
  const f = fixture(), result = f.run(["--pr", "60"], "unknown-model");
  expect(result.status).toBe(2); expect(result.stdout).toBe(""); expect(result.stderr.trim()).toBe("caffeine score: judge model not supported: claude-haiku-5-5");
  expect(existsSync(join(f.state, "caffeine/scores/demo/repo/pr-60--task-compliance.json"))).toBe(false);
});


test.each([
  ["missing", "one"], ["missing", "batch"], ["missing", "report"],
  ["nonzero", "one"], ["nonzero", "batch"], ["nonzero", "report"],
  ["offline", "one"], ["offline", "batch"], ["offline", "report"],
  ["invalid", "one"], ["invalid", "batch"], ["invalid", "report"],
])("R1-1 repo lookup failure %s for %s", (failure, shape) => {
  const f = fixture();
  if (failure === "missing") rmSync(join(f.bin, "gh"));
  const mode = failure === "nonzero" ? "repo-fail" : failure === "offline" ? "repo-offline" : failure === "invalid" ? "repo-invalid" : "grade";
  const args = shape === "report" ? ["report"] : shape === "batch" ? ["--pr", "18", "--pr", "17", "--pr", "18"] : ["--pr", "17"];
  const result = f.run(args, mode), cause = failure === "missing" ? "gh" : failure === "nonzero" ? "signed out" : failure === "offline" ? "network unavailable" : "invalid repo name";
  expect(result.status).toBe(1);
  if (shape === "report") { expect(result.stdout).toBe(""); expect(result.stderr.trim().split("\n")).toHaveLength(1); expect(result.stderr).toContain("caffeine score report:"); expect(result.stderr).toContain(cause); }
  else {
    expect(result.stderr).toBe(""); const lines = result.stdout.trim().split("\n");
    const numbers = shape === "batch" ? [18, 17] : [17]; expect(lines).toHaveLength(numbers.length);
    numbers.forEach((number, i) => { expect(lines[i]).toStartWith(`#${number}  task-compliance  failed:`); expect(lines[i]).toContain(cause); });
  }
});
test("R1-1 invalid directory is a usage error and scorer errors precede lookup", () => {
  const f = fixture();
  const missingDir = f.run(["--pr", "17"], "grade", join(f.dir, "absent")); expect(missingDir.status).toBe(2); expect(missingDir.stderr).toContain("not an existing directory");
  const file = join(f.dir, "file"); writeFileSync(file, "not a directory"); expect(f.run(["report"], "grade", file).status).toBe(2);
  f.scorer(starter.replace("passingScore: 1", "passingScore: 9")); rmSync(join(f.bin, "gh")); const invalid = f.run(["--pr", "17"]); expect(invalid.status).toBe(2); expect(invalid.stderr).toContain("passingScore"); expect(invalid.stdout).toBe("");
});
test.each([
  ["unknown-model-marker", "claude-nonexistent-9-9", false], ["unknown-model-json", "claude-unavailable-4", false],
  ["unknown-model-second-marker", "claude-nonexistent-9-9", true], ["unknown-model-second-json", "claude-unavailable-4", true],
])("R1-2 model rejection %s for %s", (mode, model, second) => {
  const f = fixture(); f.scorer(starter.replace("scopeMode: task", `scopeMode: task\nmodel: ${model}`));
  const result = f.run(second ? ["--pr", "17", "--pr", "18", "--pr", "19"] : ["--pr", "18", "--pr", "19"], mode);
  expect(result.status).toBe(2); expect(result.stderr.trim()).toBe(`caffeine score: judge model not supported: ${model}`);
  const lines = result.stdout.trim() ? result.stdout.trim().split("\n") : []; expect(lines).toHaveLength(second ? 1 : 0);
  if (second) { expect(lines[0]).toStartWith("#17  task-compliance  compliant"); expect(existsSync(join(f.state, "caffeine/scores/demo/repo/pr-17--task-compliance.json"))).toBe(true); }
  expect(existsSync(join(f.state, "caffeine/scores/demo/repo/pr-18--task-compliance.json"))).toBe(false);
  expect(existsSync(join(f.state, "caffeine/scores/demo/repo/pr-19--task-compliance.json"))).toBe(false);
  expect(readFileSync(f.log, "utf8")).not.toContain("pr view 19");
});
test.each(["judge-rate-limit", "judge-server-error", "judge-signed-out", "judge-timeout", "judge-other-404"])("R1-2 ordinary judge error %s stays per PR", mode => {
  const f = fixture(), result = f.run(["--pr", "61", "--pr", "62"], mode);
  expect(result.status).toBe(1); expect(result.stderr).toBe(""); const lines = result.stdout.trim().split("\n"); expect(lines).toHaveLength(2); expect(lines[0]).toStartWith("#61  task-compliance  failed:"); expect(lines[1]).toStartWith("#62  task-compliance  failed:");
  expect(existsSync(join(f.state, "caffeine/scores/demo/repo/pr-61--task-compliance.json"))).toBe(false);
});
test.each([[true, 0], [true, 1], [false, 0], [false, 1]])("R1-4 size boundary custom=%s excess=%i", (custom, excess) => {
  const f = fixture(), limit = custom ? 2000 : 400000;
  const rubric = readScorer(f.repo, "task-compliance", starter).parsed!.body;
  const diffSize = [..."diff contents\n"].length, briefSize = limit + excess - [...rubric].length - diffSize;
  const brief = join(f.dir, "brief"); writeFileSync(brief, "b".repeat(briefSize));
  const args = ["--pr", "71", "--brief", brief, ...(custom ? ["--max-chars", String(limit)] : [])];
  const result = f.run(args); expect(result.status).toBe(0);
  const saved = JSON.parse(readFileSync(join(f.state, "caffeine/scores/demo/repo/pr-71--task-compliance.json"), "utf8"));
  expect(saved.sizes.total).toBe(limit + excess); expect(saved.sizes.labels).toBeGreaterThan(0); expect(saved.sizes.limit).toBe(limit);
  if (excess) { expect(result.stdout).toContain("not scored: too large"); expect(readFileSync(f.log, "utf8")).not.toContain("JUDGE"); }
  else { expect(result.stdout).toContain("compliant"); expect(readFileSync(f.log, "utf8")).toContain("JUDGE"); }
});


test.each([
  ["equal", "score"], ["equal", "report"], ["existing-child", "score"], ["existing-child", "report"],
  ["missing-child", "score"], ["missing-child", "report"], ["state-symlink", "score"], ["state-symlink", "report"],
  ["repo-symlink", "score"], ["repo-symlink", "report"], ["outside", "score"], ["outside", "report"],
])("R1-3 state containment %s for %s", (kind, action) => {
  const f = fixture(); let repo = f.repo, state = f.state;
  if (kind === "equal") { state = join(f.dir, "equal"); repo = join(state, "caffeine", "scores"); mkdirSync(repo, { recursive: true }); }
  if (kind === "existing-child") { state = join(f.repo, "existing"); mkdirSync(join(state, "caffeine", "scores"), { recursive: true }); }
  if (kind === "missing-child") state = join(f.repo, "missing");
  if (kind === "state-symlink") { state = join(f.dir, "state-link"); symlinkSync(f.repo, state, "dir"); }
  if (kind === "repo-symlink") { repo = join(f.dir, "repo-link"); symlinkSync(f.repo, repo, "dir"); state = join(f.repo, "nested"); }
  const args = action === "report" ? ["report"] : ["--pr", "80"];
  if (kind === "outside" && action === "report") expect(f.run(["--pr", "80"]).status).toBe(0);
  const before = readdirSync(repo).sort(); const result = f.run(args, "grade", repo, state);
  expect(readdirSync(repo).sort()).toEqual(before);
  if (kind === "outside") {
    expect(result.status).toBe(0); expect(result.stdout).toContain(action === "report" ? "task-compliance:" : "#80  task-compliance  compliant");
  } else {
    expect(result.status).toBe(2); expect(result.stdout).toBe(""); expect(result.stderr.trim().split("\n")).toHaveLength(1); expect(result.stderr).toContain("state directory"); expect(result.stderr).toContain("inside the repo"); expect(existsSync(f.log)).toBe(false);
  }
});
