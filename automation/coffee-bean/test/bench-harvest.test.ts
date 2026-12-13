import { afterEach, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { ensureReadOnlyGh } from "../src/score/github.ts";
import { canonicalYamlFile, yaml } from "../src/intake-task/factory-settings.ts";
import { harvest } from "../src/bench/harvest.ts";
import type { HarvestGithub } from "../src/score/github.ts";
import { readEvalFiles } from "../src/bench/eval-files.ts";
const paths: string[] = [];
afterEach(() => { for (const p of paths.splice(0)) rmSync(p, { recursive: true, force: true }); });
function fixture() {
  const root = mkdtempSync(join(import.meta.dir, "harvest-fixture-")); paths.push(root);
  const repo = join(root, "repo"), bin = join(root, "bin"); mkdirSync(repo); mkdirSync(bin); mkdirSync(join(repo, ".coffee-bean")); writeFileSync(join(repo, ".coffee-bean/factory.yaml"), "name: Test\n");
  const fake = join(bin, "gh");
  writeFileSync(fake, `#!/bin/sh\ncase "$*" in\n  "repo view --json nameWithOwner -q .nameWithOwner") echo demo/repo ;;\n  "pr view "*" --json closingIssuesReferences,mergeCommit,state,title") echo '{"state":"MERGED","title":"Fix four things","mergeCommit":{"oid":"${"b".repeat(40)}"},"closingIssuesReferences":[{"number":42,"repository":{"nameWithOwner":"demo/repo"}}]}' ;;\n  "api repos/demo/repo/commits/"*) echo '{"parents":[{"sha":"${"a".repeat(40)}"}]}' ;;\n  "api repos/demo/repo/issues/42") printf '%s\\n' '{"title":"Task","body":"Goal: fix it\\n\\n## Acceptance\\n- It works"}' ;;\n  "api repos/demo/repo/issues/42/comments?per_page=100&page=1") echo '[]' ;;\n  *) echo "WRITE OR UNKNOWN: $*" >&2; exit 1 ;;\nesac\n`); chmodSync(fake, 0o755);
  const run = (...args: string[]) => spawnSync(process.execPath, [resolve(import.meta.dir, "../src/bench/cli-main.ts"), ...args, "--repo", repo], { encoding: "utf8", env: { ...process.env, PATH: bin } });
  const runNodeWith = (env: NodeJS.ProcessEnv, ...args: string[]) => spawnSync(Bun.which("node")!, [resolve(import.meta.dir, "../bench/cli.mjs"), ...args, "--repo", repo], { encoding: "utf8", env: { ...process.env, PATH: bin, ...env } });
  const runNode = (...args: string[]) => runNodeWith({}, ...args);
  return { root, repo, run, runNode, runNodeWith, fake, bin };
}
function setIssue(f: ReturnType<typeof fixture>, body: string, comments: { id: number; body: string; author_association: string }[]) {
  const issueFile = join(f.root, "issue.json"), commentsFile = join(f.root, "comments.json");
  writeFileSync(issueFile, JSON.stringify({ title: "Task", body })); writeFileSync(commentsFile, JSON.stringify(comments));
  const lines = readFileSync(f.fake, "utf8").split("\n").map(line => {
    if (line.startsWith('  "api repos/demo/repo/issues/42")')) return `  "api repos/demo/repo/issues/42") /bin/cat '${issueFile}' ;;`;
    if (line.startsWith('  "api repos/demo/repo/issues/42/comments?per_page=100&page=1")')) return `  "api repos/demo/repo/issues/42/comments?per_page=100&page=1") /bin/cat '${commentsFile}' ;;`;
    return line;
  });
  writeFileSync(f.fake, lines.join("\n"));
}
test("harvest CLI copies a brief, records the first parent, checks, and keeps edited tasks", () => {
  const f = fixture(), result = f.run("harvest", "--pr", "12"); expect(result.stderr).toBe(""); expect(result.status).toBe(0); expect(result.stdout).toContain("Added  .coffee-bean/benchmarks/past-deliveries/suite.yaml");
  const task = join(f.repo, ".coffee-bean/benchmarks/past-deliveries/tasks/pr-12-fix-four-things.yaml"); const content = readFileSync(task, "utf8"); expect(content).toContain("Goal: fix it"); expect(content).toContain("- It works"); expect(content).toContain("a".repeat(40)); expect(f.run("check").status).toBe(0);
  writeFileSync(task, content + "# edited\n"); const again = f.run("harvest", "--pr", "12", "--slug", "different"); expect(again.status).toBe(0); expect(again.stdout).toContain("Kept"); expect(readFileSync(task, "utf8")).toBe(content + "# edited\n");
});
test.each([[["pr", "merge"]], [["pr", "edit"]], [["api", "repos/demo/repo/issues", "-X", "POST"]], [["api", "graphql", "-f", "query=mutation { updateThing } "]]])("GitHub read allow-list refuses writes %j", (args: string[]) => { expect(() => ensureReadOnlyGh(args)).toThrow(); });
test("GitHub read allow-list permits commit read", () => { expect(() => ensureReadOnlyGh(["api", `repos/demo/repo/commits/${"a".repeat(40)}`])).not.toThrow(); });
test("core harvest uses an injected read-only GitHub stand-in", () => {
  const f = fixture(), github: HarvestGithub = {
    repo: () => "demo/repo", harvestPull: () => ({ title: "Fixture", state: "MERGED", mergedCommit: "b".repeat(40), issues: [42] }),
    commitParent: () => "a".repeat(40), issue: () => ({ number: 42, title: "Fixture", body: "Task\n\n## Acceptance\nWorks", comments: [] }),
    pull: () => { throw new Error("unexpected GitHub operation"); }, diff: () => { throw new Error("unexpected GitHub operation"); },
  };
  const before = readFileSync(join(f.repo, ".coffee-bean/factory.yaml"), "utf8"); expect(harvest({ repo: f.repo, pr: 12 }, github)[0]).toContain("Added"); expect(readEvalFiles(f.repo).problems).toEqual([]); expect(readFileSync(join(f.repo, ".coffee-bean/factory.yaml"), "utf8")).toBe(before);
});
test("a second PR preserves suite comments and adds one entry", () => {
  const f = fixture(); expect(f.run("harvest", "--pr", "12").status).toBe(0);
  const file = join(f.repo, ".coffee-bean/benchmarks/past-deliveries/suite.yaml");
  const before = readFileSync(file, "utf8").replace("tasks:\n", "# A comment\ntasks:\n"); writeFileSync(file, before);
  expect(f.run("harvest", "--pr", "13").status).toBe(0);
  expect(readFileSync(file, "utf8")).toBe(before + "  - pr-13-fix-four-things\n"); expect(f.run("check").status).toBe(0);
});
test("a suite using indentless task entries keeps its indentation", () => {
  const f = fixture(); expect(f.run("harvest", "--pr", "12").status).toBe(0);
  const file = join(f.repo, ".coffee-bean/benchmarks/past-deliveries/suite.yaml"), before = readFileSync(file, "utf8").replace("  - ", "- "); writeFileSync(file, before);
  expect(f.run("harvest", "--pr", "13").status).toBe(0); expect(readFileSync(file, "utf8")).toBe(before + "- pr-13-fix-four-things\n"); expect(f.run("check").status).toBe(0);
});
test.each(["123", "0", "1e3", "0x10", "true", "false", "null", "yes", "no", "on", "off", "y", "n", "a-b", "007"]) ("scalar-looking slug %s stays a string across creation, append, and repeat", slug => {
  for (const existing of [false, true]) {
    const f = fixture(), suite = join(f.repo, ".coffee-bean/benchmarks/past-deliveries/suite.yaml");
    if (existing) expect(f.run("harvest", "--pr", "11", "--slug", "one").status).toBe(0);
    expect(f.run("harvest", "--pr", "12", "--slug", slug).status).toBe(0);
    const check = f.run("check"); expect(check.status).toBe(0); expect(check.stdout).toContain(`${existing ? 2 : 1} tasks`);
    const task = join(f.repo, `.coffee-bean/benchmarks/past-deliveries/tasks/${slug}.yaml`), suiteBefore = readFileSync(suite), taskBefore = readFileSync(task);
    const again = f.run("harvest", "--pr", "12", "--slug", slug); expect(again.status).toBe(0); expect(again.stdout).toContain("Kept"); expect(readFileSync(suite)).toEqual(suiteBefore); expect(readFileSync(task)).toEqual(taskBefore);
    expect(f.run("harvest", "--pr", "13", "--slug", "later").status).toBe(0);
    const after = f.run("check"); expect(after.status).toBe(0); expect(after.stdout).toContain(`${existing ? 3 : 2} tasks`);
    const raw = readFileSync(suite, "utf8"), parsed = yaml(canonicalYamlFile(raw, suite), suite); expect(parsed.tasks).toEqual(existing ? ["one", slug, "later"] : [slug, "later"]);
  }
});
test.each(["-  one  ", '- "one"', "- 'one'", "- one # note"]) ("suite editor accepts entry %s and keeps its bytes", entry => {
  const f = fixture(); expect(f.run("harvest", "--pr", "11", "--slug", "one").status).toBe(0);
  const file = join(f.repo, ".coffee-bean/benchmarks/past-deliveries/suite.yaml"), before = readFileSync(file, "utf8").replace("- one", entry); writeFileSync(file, before);
  expect(f.run("check").status).toBe(0); expect(f.run("harvest", "--pr", "12", "--slug", "two").status).toBe(0); expect(readFileSync(file, "utf8")).toBe(before + "  - two\n"); expect(f.run("check").status).toBe(0);
});
test.each([
  ["unmerged", '"state":"MERGED"', '"state":"OPEN"', "not merged", 1],
  ["missing criteria", "## Acceptance", "## Details", "success criteria", 1],
  ["ambiguous issues", '"number":42,"repository":{"nameWithOwner":"demo/repo"}', '"number":42,"repository":{"nameWithOwner":"demo/repo"}},{"number":43,"repository":{"nameWithOwner":"demo/repo"}', "closes several issues", 2],
])("%s leaves no benchmark files", (_label, from, to, message, status) => {
  const f = fixture(), source = readFileSync(f.fake, "utf8"); writeFileSync(f.fake, source.replace(from as string, to as string));
  const result = f.run("harvest", "--pr", "12"); expect(result.status).toBe(status); expect(result.stderr).toContain(message as string);
  if (_label === "ambiguous issues") expect(result.stderr).toBe("bean bench harvest: pull request closes several issues; choose one with --issue\nbean bench harvest:   #42\nbean bench harvest:   #43\n");
  expect(() => readFileSync(join(f.repo, ".coffee-bean/benchmarks/past-deliveries/suite.yaml"))).toThrow();
});
test("settings and suite list refusals leave files unchanged", () => {
  const f = fixture(); rmSync(join(f.repo, ".coffee-bean/factory.yaml")); let result = f.run("harvest", "--pr", "12"); expect(result.status).toBe(2); expect(result.stderr).toContain("bean bench init");
  writeFileSync(join(f.repo, ".coffee-bean/factory.yaml"), "name: Test\n"); const dir = join(f.repo, ".coffee-bean/benchmarks/past-deliveries"); mkdirSync(dir, { recursive: true }); const raw = "name: Past deliveries\nscopeMode: task\ntasks: []\n"; writeFileSync(join(dir, "suite.yaml"), raw);
  result = f.run("harvest", "--pr", "12"); expect(result.status).toBe(2); expect(result.stderr).toContain("one entry per line"); expect(readFileSync(join(dir, "suite.yaml"), "utf8")).toBe(raw);
});
test("criteria file supplies missing criteria without inventing brief text", () => {
  const f = fixture(); writeFileSync(f.fake, readFileSync(f.fake, "utf8").replace("## Acceptance", "## Details"));
  const file = join(f.root, "criteria.txt"); writeFileSync(file, "\n- Supplied criteria\n\n");
  expect(f.run("harvest", "--pr", "12", "--criteria-file", file).status).toBe(0);
  const task = readFileSync(join(f.repo, ".coffee-bean/benchmarks/past-deliveries/tasks/pr-12-fix-four-things.yaml"), "utf8"); expect(task).toContain("- Supplied criteria"); expect(f.run("check").status).toBe(0);
});
test("confirmed brief comment with bold criteria takes priority over the body", () => {
  const f = fixture(), raw = readFileSync(f.fake, "utf8");
  writeFileSync(f.fake, raw.replace("echo '[]'", "printf '%s\\n' '[{\"id\":1,\"author_association\":\"OWNER\",\"body\":\"Confirmed brief\\n\\nGoal in comment\\n\\n**Acceptance:** comment criterion\"}]'"));
  const result = f.run("harvest", "--pr", "12"); expect(result.stderr).toBe(""); expect(result.status).toBe(0);
  const task = readFileSync(join(f.repo, ".coffee-bean/benchmarks/past-deliveries/tasks/pr-12-fix-four-things.yaml"), "utf8"); expect(task).toContain("Goal in comment"); expect(task).toContain("comment criterion"); expect(task).not.toContain("Goal: fix it");
});
const confirmedLines = ["## Confirmed brief, revision r1 (2026-12-11)", "# Confirmed brief", "Confirmed brief, revision r1", "**Confirmed brief**", "Confirmed brief:"];
const otherLines = ["Brief correction", "Brief amendment", "Scope revision r1a: ...", "Other first line\nConfirmed brief"];
const commentCases: [string, string, boolean][] = [
  ...confirmedLines.flatMap(line => ["OWNER", "MEMBER", "COLLABORATOR"].map((author): [string, string, boolean] => [line, author, true])),
  ...otherLines.map((line): [string, string, boolean] => [line, "OWNER", false]),
  ...[...confirmedLines, ...otherLines].flatMap(line => ["NONE", "CONTRIBUTOR", "FIRST_TIME_CONTRIBUTOR"].map((author): [string, string, boolean] => [line, author, false])),
];
test.each(commentCases)("confirmed brief first line %j by %s selected: %s", (firstLine, author, selected) => {
  const f = fixture(); setIssue(f, "Body task\n\n## Acceptance\nBody criteria", [{ id: 1, author_association: author, body: `${firstLine}\n\nComment task\n\n## Acceptance\nComment criteria` }]);
  const result = f.run("harvest", "--pr", "12"); expect(result.status).toBe(0);
  const p = join(f.repo, ".coffee-bean/benchmarks/past-deliveries/tasks/pr-12-fix-four-things.yaml"), task = yaml(canonicalYamlFile(readFileSync(p, "utf8"), p), p);
  expect(task.successCriteria).toBe(selected ? "Comment criteria" : "Body criteria"); expect(String(task.prompt)).toContain(selected ? "Comment task" : "Body task");
});
test.each(["comment", "issue body"])("issue 96 real brief is copied correctly from %s", location => {
  const f = fixture(), brief = readFileSync(join(import.meta.dir, "fixtures/issue-96-confirmed-brief.md"), "utf8").trimEnd();
  setIssue(f, location === "issue body" ? brief : "No criteria here", location === "comment" ? [{ id: 1, author_association: "OWNER", body: brief }] : []);
  const result = f.run("harvest", "--pr", "12"); expect(result.stderr).toBe(""); expect(result.status).toBe(0);
  const p = join(f.repo, ".coffee-bean/benchmarks/past-deliveries/tasks/pr-12-fix-four-things.yaml"), task = yaml(canonicalYamlFile(readFileSync(p, "utf8"), p), p);
  const criteria = brief.split("**How we'll know it worked:**\n")[1]!.split("\n\n**Checks for the PR:**")[0]!;
  expect(task.successCriteria).toBe(criteria);
  const expected = brief.slice(brief.indexOf("**Goal:**"), brief.indexOf("\n\n**How we'll know it worked:**"));
  expect(String(task.prompt)).toContain(expected);
  for (const text of ["**Checks for the PR:**", "- changed links resolve", "**Routes:**", "All defaults, except review", "**Coordinator:**", "Claude Sonnet 5.5 High", "**Authorization:**", "Paid usage:"]) expect(String(task.prompt)).not.toContain(text);
});
test("Bun and Node harvest entry points agree", () => {
  const bun = fixture(), node = fixture();
  const a = bun.run("harvest", "--pr", "12"), b = node.runNode("harvest", "--pr", "12");
  expect([a.status, a.stdout, a.stderr]).toEqual([b.status, b.stdout, b.stderr]);
  const task = ".coffee-bean/benchmarks/past-deliveries/tasks/pr-12-fix-four-things.yaml";
  expect(readFileSync(join(bun.repo, task), "utf8")).toBe(readFileSync(join(node.repo, task), "utf8"));
});
test("issue template heading copies the prompt and criteria verbatim", () => {
  const f = fixture(); writeFileSync(f.fake, readFileSync(f.fake, "utf8").replace("## Acceptance", "## How will we know it worked?"));
  expect(f.run("harvest", "--pr", "12").status).toBe(0);
  const p = join(f.repo, ".coffee-bean/benchmarks/past-deliveries/tasks/pr-12-fix-four-things.yaml"), raw = readFileSync(p, "utf8"), task = yaml(canonicalYamlFile(raw, p), p);
  expect(task.prompt).toBe("Goal: fix it"); expect(task.successCriteria).toBe("- It works");
});
test.each([["merge commit", `{"sha":"${"a".repeat(40)}"},{"sha":"${"c".repeat(40)}"}`], ["squash", `{"sha":"${"a".repeat(40)}"}`]])("%s records first parent and merge result", (_style, parents) => {
  const f = fixture(), source = readFileSync(f.fake, "utf8");
  writeFileSync(f.fake, source.replace(`{"sha":"${"a".repeat(40)}"}`, parents));
  expect(f.run("harvest", "--pr", "12").status).toBe(0);
  const p = join(f.repo, ".coffee-bean/benchmarks/past-deliveries/tasks/pr-12-fix-four-things.yaml"), task = yaml(canonicalYamlFile(readFileSync(p, "utf8"), p), p);
  expect(task.startingRepoRefs).toEqual([`github.com:demo/repo@${"a".repeat(40)}`]); expect((task["x-coffee-bean"] as Record<string, unknown>).mergedCommit).toBe("b".repeat(40));
});
test("issue selection chooses the specified closing issue and rejects another", () => {
  const f = fixture(), source = readFileSync(f.fake, "utf8").replace('"number":42,"repository":{"nameWithOwner":"demo/repo"}', '"number":42,"repository":{"nameWithOwner":"demo/repo"}},{"number":43,"repository":{"nameWithOwner":"demo/repo"}');
  writeFileSync(f.fake, source.replace('  "api repos/demo/repo/issues/42")', `  "api repos/demo/repo/issues/43") printf '%s\\n' '{"title":"Other","body":"Chosen issue\\n\\n## Acceptance\\n- Chosen criterion"}' ;;\n  "api repos/demo/repo/issues/43/comments?per_page=100&page=1") echo '[]' ;;\n  "api repos/demo/repo/issues/42")`));
  const bad = f.run("harvest", "--pr", "12", "--issue", "44"); expect(bad.status).toBe(2); expect(bad.stderr).toBe("bean bench harvest: issue is not a closing issue; choose one with --issue\nbean bench harvest:   #42\nbean bench harvest:   #43\n"); expect(existsSync(join(f.repo, ".coffee-bean/benchmarks"))).toBe(false);
  const good = f.run("harvest", "--pr", "12", "--issue", "43"); expect(good.status).toBe(0);
  expect(readFileSync(join(f.repo, ".coffee-bean/benchmarks/past-deliveries/tasks/pr-12-fix-four-things.yaml"), "utf8")).toContain("Chosen criterion");
});
test("no closing issue requires a prompt, while two supplied files need no issue", () => {
  const f = fixture(); writeFileSync(f.fake, readFileSync(f.fake, "utf8").replace('[{"number":42,"repository":{"nameWithOwner":"demo/repo"}}]', "[]"));
  const missing = f.run("harvest", "--pr", "12"); expect(missing.status).toBe(1); expect(missing.stderr).toContain("brief"); expect(existsSync(join(f.repo, ".coffee-bean/benchmarks"))).toBe(false);
  const prompt = join(f.root, "prompt"), criteria = join(f.root, "criteria"); writeFileSync(prompt, "A task"); writeFileSync(criteria, "It works"); expect(f.run("harvest", "--pr", "12", "--prompt-file", prompt, "--criteria-file", criteria).status).toBe(0); expect(f.run("check").status).toBe(0);
});
test.each(["missing gh", "not found", "signed out", "no network", "not merged", "unwritable folder"]) ("world failure %s is one line and leaves no files", mode => {
  const f = fixture();
  if (mode === "missing gh") rmSync(f.fake);
  if (mode === "not found") writeFileSync(f.fake, readFileSync(f.fake, "utf8").replace('echo \'{"state":"MERGED"', 'echo \'not found\' >&2; exit 1 ;; # {"state":"MERGED"'));
  if (mode === "signed out" || mode === "no network") writeFileSync(f.fake, `#!/bin/sh\nprintf '%s\\n' '${mode}' >&2\nexit 1\n`);
  if (mode === "not merged") writeFileSync(f.fake, readFileSync(f.fake, "utf8").replace('"state":"MERGED"', '"state":"OPEN"'));
  if (mode === "unwritable folder") { mkdirSync(join(f.repo, ".coffee-bean/benchmarks")); chmodSync(join(f.repo, ".coffee-bean/benchmarks"), 0o555); }
  const result = f.run("harvest", "--pr", "12");
  if (mode === "unwritable folder") chmodSync(join(f.repo, ".coffee-bean/benchmarks"), 0o755);
  expect(result.status).toBe(1); expect(result.stderr.trim().split("\n")).toHaveLength(1); expect(result.stderr).toStartWith("bean bench harvest: "); expect(existsSync(join(f.repo, ".coffee-bean/benchmarks/past-deliveries"))).toBe(false);
});
test("outside-suite guard refuses redirected suite and invalid slugs", () => {
  const f = fixture(), outside = join(f.root, "outside"), benchmarks = join(f.repo, ".coffee-bean/benchmarks"); mkdirSync(outside); mkdirSync(benchmarks); symlinkSync(outside, join(benchmarks, "past-deliveries"));
  expect(f.run("harvest", "--pr", "12").status).toBe(1); expect(readdirSync(outside)).toEqual([]);
  for (const slug of ["../outside", "/tmp/escape", "Bad"]) for (const option of ["--suite", "--slug"]) { expect(f.run("harvest", "--pr", "12", option, slug).status).toBe(2); expect(readdirSync(outside)).toEqual([]); }
});
test("write rollback removes task and temporary file after a manifest update failure", () => {
  const f = fixture(); expect(f.runNode("harvest", "--pr", "12").status).toBe(0);
  const suite = join(f.repo, ".coffee-bean/benchmarks/past-deliveries"), manifest = join(suite, "suite.yaml"), before = readFileSync(manifest, "utf8"), preload = join(f.root, "preload.cjs");
  writeFileSync(preload, `const fs = require('node:fs'); const original = fs.openSync; fs.openSync = function(path, ...args) { if (String(path).includes('.harvest-')) throw new Error('simulated write failure'); return original.call(this, path, ...args); }; require('node:module').syncBuiltinESMExports();`);
  const result = f.runNodeWith({ NODE_OPTIONS: `--require=${preload}` }, "harvest", "--pr", "13"); expect(result.status).toBe(1); expect(result.stderr.trim().split("\n")).toHaveLength(1); expect(readFileSync(manifest, "utf8")).toBe(before); expect(readdirSync(join(suite, "tasks"))).toEqual(["pr-12-fix-four-things.yaml"]); expect(readdirSync(suite).sort()).toEqual(["suite.yaml", "tasks"]);
});
test.each([
  ["flow", "tasks: [one, two]\n"], ["empty flow", "tasks: []\n"], ["null", "tasks:\n"],
  ["mapping", "tasks:\n  - name: one\n"],
])("suite %s tasks form is refused without edits", (_kind, list) => {
  const f = fixture(), dir = join(f.repo, ".coffee-bean/benchmarks/past-deliveries"); mkdirSync(dir, { recursive: true });
  const manifest = join(dir, "suite.yaml"), raw = `name: Past deliveries\nscopeMode: task\n${list}`; writeFileSync(manifest, raw);
  const result = f.run("harvest", "--pr", "12"); expect(result.status).toBe(2); expect(result.stderr).toContain("one entry per line"); expect(readFileSync(manifest, "utf8")).toBe(raw); expect(existsSync(join(dir, "tasks"))).toBe(false);
});
test.each(["bad", "0", "-1", "1.5", "9999999999999999999999999"]) ("bad PR number %s is refused before writing", value => {
  const f = fixture(), result = f.run("harvest", "--pr", value); expect(result.status).toBe(2); expect(result.stderr).toStartWith("bean bench harvest:"); expect(existsSync(join(f.repo, ".coffee-bean/benchmarks"))).toBe(false);
});
test.each(["plain first\nplain second", "  leading space\ntrailing space  ", "tab\tand: colon\n# hash", '"quotes"\n---\nümlaut', "first\r\n\r\nlast"]) ("hand-supplied awkward text round trips: %j", value => {
  const f = fixture(), prompt = join(f.root, "prompt"), criteria = join(f.root, "criteria"); writeFileSync(prompt, value); writeFileSync(criteria, value);
  const result = f.run("harvest", "--pr", "12", "--prompt-file", prompt, "--criteria-file", criteria); expect(result.status).toBe(0);
  const p = join(f.repo, ".coffee-bean/benchmarks/past-deliveries/tasks/pr-12-fix-four-things.yaml"), raw = readFileSync(p, "utf8"), parsed = yaml(canonicalYamlFile(raw, p), p);
  if (value === "plain first\nplain second") { expect(raw).toContain("prompt: |-\n"); expect(raw).toContain("successCriteria: |-\n"); }
  if (value.includes("\r\n")) { expect(raw).toContain('prompt: "'); expect(raw).toContain('successCriteria: "'); }
  expect(parsed.prompt).toBe(value); expect(parsed.successCriteria).toBe(value); expect(f.run("check").status).toBe(0);
});
test.each([
  ["missing merge result", `"oid":"${"b".repeat(40)}"`, '"oid":null'],
  ["invalid merge result", `"oid":"${"b".repeat(40)}"`, '"oid":"abc"'],
  ["invalid first parent", `"sha":"${"a".repeat(40)}"`, '"sha":"abc"'],
  ["missing first parent", `{"sha":"${"a".repeat(40)}"}`, "null"],
])("%s is refused without partial files", (_kind, from, to) => {
  const f = fixture(); writeFileSync(f.fake, readFileSync(f.fake, "utf8").replace(from, to));
  const result = f.run("harvest", "--pr", "12"); expect(result.status).toBe(1); expect(result.stderr.trim().split("\n")).toHaveLength(1); expect(existsSync(join(f.repo, ".coffee-bean/benchmarks"))).toBe(false);
});
test.each(["--prompt-file", "--criteria-file"])("unreadable %s is refused", option => {
  const f = fixture(), result = f.run("harvest", "--pr", "12", option, join(f.root, "missing")); expect(result.status).toBe(1); expect(result.stderr.trim().split("\n")).toHaveLength(1); expect(existsSync(join(f.repo, ".coffee-bean/benchmarks"))).toBe(false);
});
test("explicit prompt file is copied without filtering headings", () => {
  const f = fixture(), file = join(f.root, "brief"), criteria = join(f.root, "criteria");
  writeFileSync(file, "Goal\n\n```md\n## Routes\nkeep this\n```\n\n## Delivery\nremove this\n### Nested\nalso remove\n\n## Feature\nkeep this too"); writeFileSync(criteria, "criteria");
  expect(f.run("harvest", "--pr", "12", "--prompt-file", file, "--criteria-file", criteria).status).toBe(0);
  // Explicit files are copied as given, including delivery-like headings.
  const p = join(f.repo, ".coffee-bean/benchmarks/past-deliveries/tasks/pr-12-fix-four-things.yaml"), parsed = yaml(canonicalYamlFile(readFileSync(p, "utf8"), p), p); expect(parsed.prompt).toBe(readFileSync(file, "utf8"));
});
test("brief extraction preserves fenced headings and removes delivery sections", () => {
  const f = fixture();
  const body = "Goal\n\n```md\n## Routes\nkeep this\n```\n\n## Delivery\nremove this\n### Nested\nalso remove\n\n## Feature\nkeep this too\n\n## Acceptance criteria\n- Done";
  const escaped = JSON.stringify(body).slice(1, -1);
  writeFileSync(f.fake, readFileSync(f.fake, "utf8").replace("Goal: fix it\\n\\n## Acceptance\\n- It works", escaped));
  expect(f.run("harvest", "--pr", "12").status).toBe(0);
  const p = join(f.repo, ".coffee-bean/benchmarks/past-deliveries/tasks/pr-12-fix-four-things.yaml"), task = yaml(canonicalYamlFile(readFileSync(p, "utf8"), p), p);
  expect(task.prompt).toContain("## Routes\nkeep this"); expect(task.prompt).toContain("## Feature\nkeep this too"); expect(task.prompt).not.toContain("remove this"); expect(task.successCriteria).toBe("- Done");
});
const lineCases: [string, string, string][] = ["LF", "CRLF", "mixed", "no final newline"].flatMap(style => ["heading", "bold label", "inline bold label", "bold bullets"].flatMap(form => ["comment", "body"].map((origin): [string, string, string] => [style, form, origin])));
test.each(lineCases)("source bytes survive %s, %s, %s", (style, form, origin) => {
  const f = fixture(), prefix = origin === "comment" ? ["Confirmed brief", ""] : [];
  const criterionLines = form === "heading" ? ["## Acceptance", "first", "second"] : form === "bold label" ? ["**Acceptance:**", "first", "second"] : form === "inline bold label" ? ["**Acceptance:** first", "second"] : ["**Acceptance:**", "- first", "- second"];
  const lines = [...prefix, "Goal: keep this", "More task", "", ...criterionLines];
  const sep = (i: number) => style === "CRLF" ? "\r\n" : style === "mixed" && i % 2 === 0 ? "\r\n" : "\n";
  let source = lines.map((line, i) => line + (i < lines.length - 1 || style !== "no final newline" ? sep(i) : "")).join("");
  setIssue(f, origin === "body" ? source : "No body criteria", origin === "comment" ? [{ id: 1, author_association: "OWNER", body: source }] : []);
  const result = f.run("harvest", "--pr", "12"); expect(result.status).toBe(0); expect(f.run("check").status).toBe(0);
  const p = join(f.repo, ".coffee-bean/benchmarks/past-deliveries/tasks/pr-12-fix-four-things.yaml"), raw = readFileSync(p, "utf8"), task = yaml(canonicalYamlFile(raw, p), p);
  expect(typeof task.prompt).toBe("string"); expect(source).toContain(task.prompt as string);
  const start = source.indexOf(form === "bold bullets" ? "- first" : "first", source.indexOf("Acceptance"));
  const expected = source.slice(start).replace(/(?:\r?\n)+$/, "");
  expect(task.successCriteria).toBe(expected); expect(source).toContain(task.successCriteria as string);
  if (expected.includes("\r\n")) expect(raw).toContain('successCriteria: "');
});
