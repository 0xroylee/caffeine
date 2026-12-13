import { afterEach, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Claude } from "../src/score/judge.ts";
import starter from "../scorers/task-compliance/scorer.md" with { type: "text" };
const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const root = resolve(import.meta.dir, "..");
function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "score-cli-")); dirs.push(dir);
  const bin = join(dir, "bin"), repo = join(dir, "repo"), state = join(dir, "state"), log = join(dir, "log");
  mkdirSync(bin); mkdirSync(repo);
  for (const name of ["gh", "claude"]) {
    const file = join(bin, name);
    writeFileSync(file, `#!/bin/sh\nexec '${process.execPath}' '${join(root, `test/parity/fake-score-${name}.ts`)}' "$@"\n`); chmodSync(file, 0o755);
  }
  const env = { ...process.env, PATH: bin, XDG_STATE_HOME: state, FAKE_SCORE_LOG: log };
  const treeHash = () => {
    const digest = createHash("sha256");
    const walk = (dir: string) => { for (const item of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) { const path = join(dir, item.name); digest.update(path.slice(repo.length)); if (item.isDirectory()) walk(path); else digest.update(readFileSync(path)); } };
    walk(repo); return digest.digest("hex");
  };
  const run = (args: string[], mode = "grade") => {
    const before = treeHash();
    const result = spawnSync(process.execPath, [join(root, "score/cli.mjs"), ...args, "--repo", repo], { encoding: "utf8", env: { ...env, FAKE_SCORE_MODE: mode } });
    expect(treeHash()).toBe(before);
    return result;
  };
  const scorer = (raw: string) => { const path = join(repo, ".coffee-bean/scorers/task-compliance"); mkdirSync(path, { recursive: true }); writeFileSync(join(path, "scorer.md"), raw); };
  return { dir, bin, repo, state, log, env, run, scorer };
}
test("CLI grades, reuses, deduplicates, reports and never writes to repo or GitHub", () => {
  const f = fixture();
  const first = f.run(["--pr", "17", "--pr", "17"]); expect(first.status).toBe(0); expect(first.stdout).toContain("#17  task-compliance  compliant  1.00  pass"); expect(first.stdout.trim().split("\n")).toHaveLength(1);
  expect(readFileSync(f.log, "utf8").match(/^JUDGE/gm)).toHaveLength(1);
  const second = f.run(["--pr", "17"]); expect(second.stdout).toContain("reused"); expect(readFileSync(f.log, "utf8").match(/^JUDGE/gm)).toHaveLength(1);
  expect(f.run(["report"]).stdout).toContain("compliant 1"); expect(JSON.parse(f.run(["report", "--json"]).stdout).scorers[0].graded).toBe(1);
  expect(readFileSync(f.log, "utf8")).not.toContain("WRITE"); expect(existsSync(join(f.repo, ".coffee-bean"))).toBe(false);
});
test.each([[[]], [["--pr", "abc"]], [["--pr", "0"]], [["--pr", "-3"]], [["--pr", "1", "--pr", "2", "--brief", "x"]], [["--pr", "1", "--max-chars", "0"]]])("rejects bad usage %j", args => {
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
  const bin = join(f.bin, "gh"); writeFileSync(bin, `#!/bin/sh\nexec '${process.execPath}' '${join(root, "test/parity/fake-gh.ts")}' "$@"\n`); chmodSync(bin, 0o755);
  const bytes = Buffer.concat([Buffer.from([0xff, 0x0a]), Buffer.from(`Reviewed-tree: ${tree}\nVERDICT: PASS\n`)]);
  const review = join(f.dir, "review"), required = join(f.dir, "required"), receipts = join(f.dir, "receipts"), body = join(f.dir, "body");
  writeFileSync(review, bytes); writeFileSync(required, JSON.stringify({ baseline_commit: sha, required_checks: [] })); writeFileSync(receipts, "[]"); writeFileSync(body, "Body");
  const cli = join(root, "skills/intake-task/scripts/open-reviewed-pr.mjs");
  const result = spawnSync(process.execPath, [cli, "--repo", "demo/product", "--base", "trunk", "--head", "delivery/17", "--sha", sha, "--tree", tree, "--review", review, "--required-checks", required, "--receipts", receipts, "--title", "Title", "--body-file", body], { encoding: "utf8", env: { ...f.env, FAKE_GH_MODE: "existing", FAKE_GH_DIR: f.dir } });
  expect(result.status).toBe(0); expect(readFileSync(join(f.state, "coffee-bean/reviews/demo/product/pr-17/review.md"))).toEqual(bytes);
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
  expect(existsSync(join(f.state, "coffee-bean/scores/demo/repo/pr-17--task-compliance.json"))).toBe(false);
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
  const saved = JSON.parse(readFileSync(join(f.state, "coffee-bean/scores/demo/repo/pr-56--task-compliance.json"), "utf8")); expect(saved.pass).toBe(false); expect(saved.score).toBe(.5);
});

test.each(["bad-json", "invalid-label"])("invalid judge response %s is not saved", mode => {
  const f = fixture(), result = f.run(["--pr", "57"], mode);
  expect(result.status).toBe(1); expect(result.stdout).toContain("#57  task-compliance  failed:"); expect(existsSync(join(f.state, "coffee-bean/scores/demo/repo/pr-57--task-compliance.json"))).toBe(false);
  expect((readFileSync(f.log, "utf8").match(/^JUDGE/gm) ?? []).length).toBe(mode === "invalid-label" ? 2 : 1);
});

test("the authoritative closing list excludes issues from another repo", () => {
  const f = fixture(), result = f.run(["--pr", "58"], "cross-repo");
  expect(result.status).toBe(0); expect(result.stdout).toContain("#58  task-compliance  compliant");
  const saved = JSON.parse(readFileSync(join(f.state, "coffee-bean/scores/demo/repo/pr-58--task-compliance.json"), "utf8"));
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
  const saved = JSON.parse(readFileSync(join(f.state, "coffee-bean/scores/demo/repo/pr-59--task-compliance.json"), "utf8"));
  expect(saved.briefSource.issues).toEqual([3, 8, 9]);
  expect(readFileSync(f.log, "utf8")).not.toContain("issues/99");
});

test("a runtime unknown-model response is a judge failure", () => {
  const f = fixture(), result = f.run(["--pr", "60"], "unknown-model");
  expect(result.status).toBe(1); expect(result.stdout).toContain("#60  task-compliance  failed:"); expect(result.stdout).toContain("unknown model");
  expect(existsSync(join(f.state, "coffee-bean/scores/demo/repo/pr-60--task-compliance.json"))).toBe(false);
});
