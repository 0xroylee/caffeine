import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { readScorer } from "../../packages/core/src/bench/eval-files.ts";
import { answer, type Judge } from "../../packages/core/src/score/judge.ts";
import { ensureReadOnlyGh, type Github, type Issue } from "../../packages/core/src/score/github.ts";
import { score, type Scorer } from "../../packages/core/src/score/run.ts";
import { report } from "../../packages/core/src/score/report.ts";
import { read } from "../../packages/core/src/score/store.ts";
import starter from "../../scorers/task-compliance/scorer.md" with { type: "text" };
const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "caffeine-score-test-")); dirs.push(dir);
  const repo = join(dir, "repo"), state = join(dir, "state"); mkdirSync(repo);
  const scorer: Scorer = { slug: "task-compliance", name: "Task compliance", body: "Rubric", labels: [{ value: "compliant", score: 1 }, { value: "partial", score: .5 }], passingScore: 1, model: "claude-haiku-5-5", hash: "abc", builtin: true };
  const issue: Issue = { number: 8, title: "Goal", body: "Do it", comments: [
    { id: 1, body: "Confirmed brief\nFirst", association: "MEMBER" },
    { id: 2, body: "Brief correction\nSecond", association: "OWNER" },
    { id: 3, body: "Brief amendment\nThird", association: "COLLABORATOR" },
    { id: 4, body: "Confirmed brief\nIgnore", association: "CONTRIBUTOR" },
    { id: 5, body: "Brief correction\nIgnore", association: "NONE" },
    { id: 6, body: "Brief amendment\nIgnore", association: "FIRST_TIME_CONTRIBUTOR" },
  ] };
  let head = "abc", issueNumbers = [8], diff: string | null = "diff", calls = 0, prompt = "", response = "LABEL: compliant\nREASON: Good.";
  const github: Github = { repo: () => "demo/repo", pull: () => ({ head, issues: issueNumbers }), diff: () => diff, issue: () => issue };
  const judge: Judge = { call: p => { calls++; prompt = p; return { text: response, tokens: { input: 4, output: 2, cacheCreation: 1, cacheRead: 3, total: 10 } }; } };
  const options = { repo: "demo/repo", pr: 17, scorer, maxChars: 400000, fresh: false, state };
  return { dir, repo, state, scorer, github, judge, options, calls: () => calls, prompt: () => prompt, setHead: (v: string) => { head = v; }, setIssues: (v: number[]) => { issueNumbers = v; }, setDiff: (v: string | null) => { diff = v; }, setResponse: (v: string) => { response = v; } };
}
describe("scoring", () => {
  test("grades and saves full results and discovers only trusted briefs in order", () => {
    const f = fixture(), result = score(f.options, f.github, f.judge);
    expect(result.record).toMatchObject({ repo: "demo/repo", pr: 17, headSha: "abc", scorer: "task-compliance", scorerName: "Task compliance", scorerHash: "abc", builtin: true, label: "compliant", score: 1, pass: true, reason: "Good.", judgeModel: "claude-haiku-5-5", tokens: { total: 10 }, briefSource: { issues: [8], comments: [1, 2, 3] } });
    expect(result.record.durationMs).toBeGreaterThanOrEqual(0);
    const text = f.prompt(); expect(text.indexOf("Goal")).toBeLessThan(text.indexOf("First")); expect(text.indexOf("First")).toBeLessThan(text.indexOf("Second")); expect(text.indexOf("Second")).toBeLessThan(text.indexOf("Third")); expect(text).not.toContain("Ignore");
    expect(read(f.state, "demo/repo", 17, "task-compliance")).toEqual(result.record);
    expect(readdirSync(f.repo)).toEqual([]);
  });
  test("failed grades are still results, and only matching inputs reuse", () => {
    const f = fixture(); f.setResponse("LABEL: partial\nREASON: Missing work.");
    expect(score(f.options, f.github, f.judge).record.pass).toBe(false);
    expect(score(f.options, f.github, f.judge).reused).toBe(true); expect(f.calls()).toBe(1);
    f.setHead("def"); score(f.options, f.github, f.judge); expect(f.calls()).toBe(2);
    f.scorer.hash = "different"; score(f.options, f.github, f.judge); expect(f.calls()).toBe(3);
    f.scorer.model = "sonnet"; score(f.options, f.github, f.judge); expect(f.calls()).toBe(4);
    const brief = join(f.dir, "brief"); writeFileSync(brief, "Changed brief"); score({ ...f.options, briefFile: brief }, f.github, f.judge); expect(f.calls()).toBe(5);
    score({ ...f.options, briefFile: brief, fresh: true }, f.github, f.judge); expect(f.calls()).toBe(6);
  });
  test("no brief, no diff, and too-large inputs are saved without a judge", () => {
    const f = fixture(); f.setIssues([]); expect(score(f.options, f.github, f.judge).record.notScored).toBe("no brief");
    f.setDiff(null); expect(score(f.options, f.github, f.judge).record.notScored).toBe("GitHub did not return the diff");
    f.setDiff("oversized"); f.setIssues([8]); expect(score({ ...f.options, maxChars: 2 }, f.github, f.judge).record.notScored).toContain("too large"); expect(f.calls()).toBe(0);
  });
  test("explicit brief replaces issue discovery", () => {
    const f = fixture(), file = join(f.dir, "brief.md"); writeFileSync(file, "Custom"); f.setIssues([]);
    expect(score({ ...f.options, briefFile: file }, f.github, f.judge).record.briefSource).toEqual({ file }); expect(f.prompt()).toContain("Custom"); expect(f.prompt()).not.toContain("Goal");
  });
  test("invalid answers retry once and never save", () => {
    const f = fixture(); f.setResponse("LABEL: Compliant\nREASON: no"); expect(() => score(f.options, f.github, f.judge)).toThrow("judge gave no valid label"); expect(f.calls()).toBe(2); expect(read(f.state, "demo/repo", 17, "task-compliance")).toBeUndefined();
  });
  test.each(["", "compliant", "The label is compliant", "LABEL: compliant\nLABEL: partial\nREASON: x", "LABEL: Compliant\nREASON: x", "LABEL: other\nREASON: x", "LABEL: compliant trailing\nREASON: x", "   ", '{"label":"compliant"}'])('rejects invalid answer %s', text => { expect(answer(text, ["compliant", "partial"])).toBeUndefined(); });
  test("report aggregates grades and unscored, and produces JSON", () => {
    const f = fixture(); expect(report(f.state, "demo/repo", false, () => {})).toContain("No saved scores");
    score(f.options, f.github, f.judge); f.setResponse("LABEL: partial\nREASON: x"); score({ ...f.options, pr: 18 }, f.github, f.judge); f.setIssues([]); score({ ...f.options, pr: 19 }, f.github, f.judge);
    const text = report(f.state, "demo/repo", false, () => {}); expect(text).toContain("pass rate 50%"); expect(text).toContain("mean 0.75"); expect(text).toContain("#19 no brief"); expect(text).toContain("20 tokens");
    expect(JSON.parse(report(f.state, "demo/repo", true, () => {})).scorers[0].graded).toBe(2);
  });
  test("starter and working scorer share bench validation", () => {
    const f = fixture(); const built = readScorer(f.repo, "task-compliance", starter); expect(built.builtin).toBe(true); expect(built.problems).toEqual([]);
    const dir = join(f.repo, ".caffeine/scorers/task-compliance"); mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, "scorer.md"), starter.replace("Task compliance", "Custom"));
    const custom = readScorer(f.repo, "task-compliance", starter); expect(custom.builtin).toBe(false); expect(custom.hash).not.toBe(built.hash); expect(custom.parsed?.value.name).toBe("Custom");
    writeFileSync(join(dir, "scorer.md"), starter.replace("passingScore: 1", "passingScore: 9")); expect(readScorer(f.repo, "task-compliance", starter).problems.join()).toContain("passingScore");
    expect(readFileSync(join(dir, "scorer.md"), "utf8")).toContain("passingScore: 9");
  });
});

test("head movement retries the diff once and rejects repeated changes", () => {
  const f = fixture(); let reads = 0, diffs = 0;
  const gh: Github = { ...f.github, pull: () => ({ head: ["a", "b", "b"][Math.min(reads++, 2)]!, issues: [8] }), diff: () => { diffs++; return "diff"; } };
  expect(score(f.options, gh, f.judge).record.headSha).toBe("b"); expect(diffs).toBe(2);
  reads = 0; gh.pull = () => ({ head: String(reads++), issues: [8] });
  expect(() => score({ ...f.options, pr: 18 }, gh, f.judge)).toThrow("head changed");
  expect(read(f.state, "demo/repo", 18, "task-compliance")).toBeUndefined();
});
test("invalid then valid answer retries, and a failed save cannot return a grade", () => {
  const f = fixture(); let calls = 0;
  const judge: Judge = { call: () => ({ text: calls++ ? "LABEL: compliant\nREASON: valid" : "wrong", tokens: { input: 0, output: 1, cacheCreation: 0, cacheRead: 0, total: 1 } }) };
  expect(score(f.options, f.github, judge).record.label).toBe("compliant"); expect(calls).toBe(2);
  const file = join(f.dir, "state-file"); writeFileSync(file, "not a directory");
  expect(() => score({ ...f.options, pr: 18, state: file }, f.github, judge)).toThrow();
});
test("report skips corrupt saved files and warns", () => {
  const f = fixture(); score(f.options, f.github, f.judge);
  const dir = join(f.state, "demo/repo"); writeFileSync(join(dir, "pr-18--task-compliance.json"), "{");
  writeFileSync(join(dir, "pr-19--task-compliance.json"), JSON.stringify({ ...score(f.options, f.github, f.judge).record, label: "bad", notScored: "no brief", tokens: undefined }));
  writeFileSync(join(dir, "pr-20--task-compliance.json"), JSON.stringify({ ...score(f.options, f.github, f.judge).record, tokens: { total: 10 } }));
  const warnings: string[] = []; const text = report(f.state, "demo/repo", false, w => warnings.push(w));
  expect(warnings).toHaveLength(3); expect(text).toContain("1 graded");
});
test("problems owned by unrelated scorers do not block the selected starter", () => {
  const f = fixture(), dir = join(f.repo, ".caffeine/scorers/broken"); mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, "scorer.md"), "invalid");
  expect(readScorer(f.repo, "task-compliance", starter).problems).toEqual([]);
});
test("multiple issues are sorted and trusted comments stay in source order", () => {
  const f = fixture(); f.setIssues([9, 3, 9]);
  const github: Github = { ...f.github, issue: (_repo, number) => ({ number, title: `Issue ${number}`, body: `Body ${number}`, comments: [{ id: number * 10, association: "OWNER", body: `Confirmed brief ${number}` }, { id: number * 10 + 1, association: "NONE", body: "Brief amendment excluded" }] }) };
  const result = score(f.options, github, f.judge).record;
  expect(result.briefSource).toEqual({ issues: [3, 9], comments: [30, 90] }); expect(f.prompt().indexOf("Issue 3")).toBeLessThan(f.prompt().indexOf("Issue 9")); expect(f.prompt()).not.toContain("excluded");
});
test("size counts Unicode code points without cutting the input", () => {
  const f = fixture(); f.setDiff("😀"); const result = score(f.options, f.github, f.judge);
  expect(result.record.sizes?.diff).toBe(1); expect(f.prompt()).toContain("😀");
});
test('a malformed cached label is judged again', () => {
  const f = fixture(); score(f.options, f.github, f.judge);
  const file = join(f.state, 'demo/repo/pr-17--task-compliance.json');
  const old = JSON.parse(readFileSync(file, 'utf8')); old.label = 'unknown'; writeFileSync(file, JSON.stringify(old));
  expect(score(f.options, f.github, f.judge).reused).toBe(false); expect(f.calls()).toBe(2);
});

test("GitHub adapter permits only reads and rejects mutation documents", () => {
  for (const args of [["repo", "view", "--json", "nameWithOwner", "-q", ".nameWithOwner"], ["pr", "view", "17", "--json", "closingIssuesReferences,headRefOid,state"], ["api", "repos/demo/repo/issues/8"], ["api", "repos/demo/repo/issues/8", "--method", "GET"], ["api", "graphql", "-f", "query=query { viewer { login } }"]]) expect(() => ensureReadOnlyGh(args)).not.toThrow();
  for (const args of [["api", "repos/demo/repo/issues/8", "--method", "POST"], ["api", "repos/demo/repo/issues/8", "-X", "DELETE"], ["api", "repos/demo/repo/issues/8", "-f", "title=x"], ["api", "graphql", "-f", "query=mutation { deleteThing }"], ["api", "graphql", "-f", "query=query { viewer { login } } mutation { change }"], ["pr", "edit", "17"], ["api", "graphql", "-f", "query={ viewer { login } }"]]) expect(() => ensureReadOnlyGh(args)).toThrow();
});
