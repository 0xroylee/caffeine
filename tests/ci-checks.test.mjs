import "./state.mjs";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { globSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";
import { selectChecks } from "../scripts/ci-checks.mjs";

const workflow = (name) =>
  parse(readFileSync(new URL(`../.github/workflows/${name}.yml`, import.meta.url), "utf8"));
const { jobs } = workflow("ci");
const changed = (...paths) => selectChecks(paths.map((path) => "M\0" + path + "\0").join(""));

test("main only accepts the repository's own develop branch before starting CI", () => {
  // The main-only check must never be reported by a feature PR to develop.
  assert.equal(jobs.changes.name, "${{ github.base_ref == 'main' && 'develop-to-main' || 'changes' }}");
  const gate = jobs.changes.steps[0];
  assert.equal(gate.if, "github.base_ref == 'main'");
  assert.equal(gate.env.HEAD_REPOSITORY_ID, "${{ github.event.pull_request.head.repo.id }}");
  const run = (head, repoId) => spawnSync("bash", ["-ec", gate.run], {
    env: { GITHUB_HEAD_REF: head, HEAD_REPOSITORY_ID: repoId, GITHUB_REPOSITORY_ID: "123" },
    encoding: "utf8",
  });
  assert.equal(run("develop", "123").status, 0);
  for (const [head, repoId] of [["feature", "123"], ["Develop", "123"], ["develop", "456"], ["develop", ""]]) {
    const result = run(head, repoId);
    assert.notEqual(result.status, 0);
    assert.match(result.stdout, /target develop/);
  }
});

test("the contributor guides in PR #203 and existing docs paths only need README checks", () => {
  const guides = [
    "packages/core",
    "packages/delivery",
    "packages/messaging",
    "packages/plugin-contract",
    "packages/publication",
    "packages/reporting",
    "packages/runtimes",
    "plugins/lark",
    "plugins/slack",
  ].flatMap((dir) => [dir + "/AGENTS.md", dir + "/CLAUDE.md"]);
  const pr = changed(
    "AGENTS.md",
    "CONTRIBUTING.md",
    "apps/cli/AGENTS.md",
    "apps/cli/README.md",
    ...guides,
    "runtime/lark/README.md",
  );
  assert.equal(pr.mode, "docs");
  assert.deepEqual(pr.jobs, []);
  assert.equal(
    changed("README.md", "CLAUDE.md", "examples/a.js", "docs/sub/guide.md").mode,
    "docs",
  );
});

test("README test edits run with the docs checks and preserve other files' requirements", () => {
  const readmeTest = "tests/readme.test.mjs";
  const pr = changed("README.md", "docs/feature-map.md", "docs/runtime-adapter-plan.md", readmeTest);
  assert.equal(pr.mode, "docs");
  assert.deepEqual(pr.jobs, []);
  assert.equal(changed(readmeTest).mode, "docs");
  assert.equal(selectChecks("A\0" + readmeTest + "\0").mode, "docs");
  assert.equal(selectChecks("D\0" + readmeTest + "\0").mode, "source");
  assert.equal(changed(readmeTest, "tests/runtime/workflow/cli.test.ts").mode, "tests");
  assert.equal(changed(readmeTest, "packages/reporting/src/board-layout.ts").mode, "source");
  assert.equal(changed(readmeTest, "tests/ci-checks.test.mjs").mode, "source");
  assert.equal(changed(readmeTest, "scripts/ci-checks.mjs").mode, "source");
  const step = jobs.changes.steps.find(({ run }) => run === "node --test " + readmeTest);
  assert.equal(step.if, "steps.paths.outputs.mode != 'full'");
});

test("new and modified runtime tests run together on one Ubuntu runner", () => {
  const result = selectChecks(
    "A\0tests/runtime/new.test.ts\0M\0tests/runtime/workflow/cli.test.ts\0",
  );
  assert.equal(result.mode, "tests");
  assert.deepEqual(result.jobs, [{ suite: "focused" }]);
  assert.deepEqual(result.tests, [
    "./tests/runtime/new.test.ts",
    "./tests/runtime/workflow/cli.test.ts",
  ]);
});

test("tour changes use README checks while released artwork still checks archive sizes", () => {
  const tour = changed(
    "brand/demo/motion.js",
    "brand/demo/story.js",
    "brand/demo/voice.mp3",
    "brand/scripts/tour-voice/README.md",
    "brand/scripts/tour-voice/generate.py",
  );
  assert.equal(tour.mode, "docs");
  assert.deepEqual(tour.jobs, []);
  assert.deepEqual(changed("brand/logo/lockup.svg").jobs, [{ suite: "parity" }]);
});

test("local factory settings select their schema check and include changed tests", () => {
  const plan = changed(
    ".caffeine/factory.yaml",
    ".caffeine/workers/review/worker.md",
    "tests/runtime/shared.test.ts",
  );
  assert.equal(plan.mode, "tests");
  assert.deepEqual(plan.jobs, [{ suite: "focused" }]);
  assert.deepEqual(plan.tests, [
    "./tests/runtime/factory-spec-schema.test.ts",
    "./tests/runtime/shared.test.ts",
  ]);
});

test("skill prose and packaging get release checks without the full runtime job", () => {
  for (const path of ["scripts/package-runtime.sh", "scripts/npm/pack.mjs", "scripts/release/smoke.sh"]) {
    const plan = changed("README.md", path);
    assert.equal(plan.mode, "source");
    assert.deepEqual(plan.jobs, [{ suite: "parity" }]);
    assert.deepEqual(plan.tests, []);
  }
  const skills = changed("skills/deliver-task/references/kickoff.md", "skills/intake-task/SKILL.md");
  assert.deepEqual(skills.jobs, [{ suite: "parity" }]);
  assert.ok(skills.tests.includes("./tests/runtime/skill-scope.test.ts"));
  assert.ok(skills.tests.includes("./tests/runtime/lark/grill-model.test.ts"));
  assert.ok(skills.tests.includes("./tests/runtime/workers/runtime-selection.test.ts"));
});

test("Lark PRs include the listener, saved state, and consumers alongside changed tests", () => {
  const listener = changed(
    "plugins/lark/src/bridge.ts",
    "runtime/lark/blueprint.yaml",
    "tests/runtime/lark/bridge.test.ts",
    "tests/runtime/shared.test.ts",
    "plugins/slack/src/slack.ts",
  );
  assert.equal(listener.mode, "source");
  assert.deepEqual(listener.jobs, [{ suite: "parity" }]);
  for (const test of [
    "lark",
    "old-state",
    "route-listener-p2b.test.ts",
    "routes-correction.test.ts",
    "shared.test.ts",
    "plugins/slack.test.ts",
    "plugin-contract.test.ts",
    "build-profiles.test.ts",
  ]) {
    assert.ok(listener.tests.includes("./tests/runtime/" + test), test);
  }
  assert.ok(!listener.tests.includes("./tests/runtime/lark/bridge.test.ts"));
  assert.ok(!listener.tests.some((path) => path.includes("native-release")));
  const selected = jobs.test.steps.find((step) => step.env?.TESTS);
  assert.match(selected.if, /matrix.suite == 'parity' && needs.changes.outputs.tests != ''/);
});

test("Slack and reporting include their consumers and combine with changed tests", () => {
  const slack = "plugins/slack/src/slack.ts";
  const reporting = "packages/reporting/src/board-layout.ts";
  const listener = changed(slack);
  assert.equal(listener.mode, "source");
  assert.ok(listener.tests.includes("./tests/runtime/plugins/outbound.test.ts"));
  assert.ok(!listener.tests.includes("./tests/runtime/workflow/cli.test.ts"));
  const board = changed(reporting);
  assert.equal(board.mode, "source");
  assert.ok(!board.tests.includes("./tests/runtime/plugins/slack.test.ts"));
  const mixed = changed(
    "README.md",
    slack,
    reporting,
    "tests/runtime/plugins/slack.test.ts",
    "tests/runtime/shared.test.ts",
  );
  assert.equal(mixed.mode, "source");
  assert.equal(mixed.jobs.length, 1);
  assert.equal(new Set(mixed.tests).size, mixed.tests.length);
  for (const path of [
    "plugins/slack",
    "plugin-contract",
    "lark/board-graph",
    "lark/board-layout",
    "workers/delivery",
    "workflow/cli",
    "workflow/engine",
    "shared",
  ]) {
    assert.ok(mixed.tests.includes("./tests/runtime/" + path + ".test.ts"), path);
  }
});

test("shared and unknown paths add smoke tests without dropping focused coverage on develop", () => {
  for (const path of [
    "packages/core/src/index.ts",
    "plugins/lark/package.json",
    "apps/cli/src/job-main.ts",
    "plugins/slack/package.json",
    "bun.lock",
    ".github/workflows/ci.yml",
    "scripts/build.ts",
    "skills/intake-task/scripts/new.mjs",
    "skills/intake-task/references/routes.default.json",
    ".caffeine/unknown.yml",
    "tests/runtime/fixtures/example.test.ts",
    "tests/runtime/lark/fixtures/helper.ts",
    "tests/runtime/odd\nname.test.ts",
    "unknown",
  ]) {
    const plan = changed("docs/guide.md", path, "plugins/slack/src/slack.ts");
    assert.equal(plan.mode, "source", path);
    assert.deepEqual(plan.jobs, [{ suite: "parity" }]);
    assert.ok(plan.tests.includes("./tests/runtime/shared.test.ts"));
    assert.ok(plan.tests.includes("./tests/runtime/plugins/slack.test.ts"));
    assert.ok(plan.tests.every((test) => !/\s/.test(test)));
  }
  for (const diff of [
    "",
    "D\0tests/runtime/old.test.ts\0",
    "D\0plugins/lark/src/bridge.ts\0",
    "D\0skills/intake-task/SKILL.md\0",
    "M\0plugins/lark/src/bridge.ts\0M\0scripts/build.ts\0",
    "D\0tests/runtime/old.test.ts\0A\0tests/runtime/new.test.ts\0",
    "D\0packages/core/src/main.ts\0A\0docs/main.md\0",
    "T\0README.md\0",
  ]) {
    const plan = selectChecks(diff);
    assert.deepEqual(plan.jobs, [{ suite: "parity" }], diff);
    assert.ok(!plan.tests.includes("./tests/runtime/old.test.ts"));
  }
  assert.throws(() => selectChecks("M\0README.md"), /incomplete/i);
  assert.throws(() => selectChecks("M\0"), /incomplete/i);
});

test("the same mixed PR runs selected tests on develop and the full suite on main", (t) => {
  const cwd = mkdtempSync(join(tmpdir(), "ci-branches-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const script = fileURLToPath(new URL("../scripts/ci-checks.mjs", import.meta.url));
  const run = (base) => {
    const output = join(cwd, base);
    execFileSync(process.execPath, [script], {
      cwd,
      stdio: "pipe",
      env: {
        PATH: process.env.PATH,
        GITHUB_EVENT_NAME: "pull_request",
        GITHUB_BASE_REF: base,
        GITHUB_OUTPUT: output,
      },
    });
    return readFileSync(output, "utf8");
  };
  const git = (...args) => execFileSync("git", args, { cwd, stdio: "pipe" });
  const commit = (message) =>
    git("-c", "user.name=fixture", "-c", "user.email=test@example.org", "commit", "--no-gpg-sign", "-m", message);
  git("init", "-q");
  writeFileSync(join(cwd, "README.md"), "Base");
  git("add", "README.md");
  commit("base");
  assert.throws(() => run("develop"), /HEAD\^1/);
  for (const path of [
    ".github/workflows/ci.yml",
    "plugins/lark/src/bridge.ts",
    "packages/messaging/src/flow.ts",
    "tests/runtime/old-state/worker-resume.ts",
    "tests/runtime/shared.test.ts",
    "scripts/build.ts",
  ]) {
    mkdirSync(join(cwd, dirname(path)), { recursive: true });
    writeFileSync(join(cwd, path), "fixture");
  }
  git("add", ".");
  commit("mixed PR");
  const develop = run("develop");
  assert.match(develop, /^mode=source$/m);
  assert.doesNotMatch(develop, /"suite":"runtime"/);
  assert.match(develop, /tests\/runtime\/lark\b/);
  assert.match(develop, /tests\/runtime\/plugins\b/);
  assert.match(develop, /tests\/runtime\/build-profiles.test.ts/);
  assert.match(run("main"), /^mode=full$/m);
  writeFileSync(join(cwd, "README.md"), "Updated");
  git("add", "README.md");
  commit("docs only");
  assert.match(run("develop"), /^mode=docs$/m);
  assert.match(run("main"), /^mode=full$/m);
  const runtime = jobs.test.steps.filter((step) => step.if === "matrix.suite == 'runtime'");
  assert.deepEqual(runtime.map((step) => step.run), ["bun run test:runtime"]);
  assert.ok(jobs.test.steps.some((step) => step.if === "matrix.suite == 'parity'" && step.run === "bun run parity"));
});

test("main pushes and PRs without a known base select the complete matrix", (t) => {
  const cwd = mkdtempSync(join(tmpdir(), "ci-checks-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const script = fileURLToPath(new URL("../scripts/ci-checks.mjs", import.meta.url));
  for (const event of ["push", "pull_request"]) {
    const output = join(cwd, event);
    const summary = output + ".md";
    execFileSync(process.execPath, [script], {
      cwd,
      stdio: "pipe",
      env: {
        PATH: process.env.PATH,
        GITHUB_EVENT_NAME: event,
        GITHUB_OUTPUT: output,
        GITHUB_STEP_SUMMARY: summary,
      },
    });
    const lines = readFileSync(output, "utf8").split("\n");
    assert.ok(lines.includes("mode=full"));
    const matrix = JSON.parse(lines.find((line) => line.startsWith("jobs=")).slice(5));
    assert.deepEqual(matrix, [{ suite: "runtime" }, { suite: "parity" }]);
    assert.equal(jobs.test["runs-on"], "ubuntu-latest");
    assert.match(readFileSync(summary, "utf8"), event === "push" ? /main/ : /base/);
  }
});

test("only a manual release preview requires macOS and Linux installation checks", () => {
  const isolation = workflow("core-isolation").jobs["core-only"];
  for (const job of [jobs.test, isolation]) {
    for (const { run = "" } of job.steps) {
      assert.doesNotMatch(run, /tests\/install-skills\.test\.mjs|node --test tests\/\*\.test\.mjs/);
      for (const line of run
        .split("\n")
        .filter((line) => line.includes("scripts/release/smoke.sh"))) {
        assert.match(line, /--size-only/);
      }
    }
  }
  const tools = jobs.test.steps.find(({ name }) => name === "Test repository tools");
  const [, pattern] = tools.run.match(/^node --test '([^']+)'$/);
  assert.deepEqual(
    globSync(pattern).sort(),
    globSync("tests/*.test.mjs")
      .filter((path) => path !== "tests/install-skills.test.mjs")
      .sort(),
  );

  const release = workflow("release-preview");
  assert.deepEqual(Object.keys(release.on), ["workflow_dispatch"]);
  const { preview } = release.jobs;
  const mac = release.jobs[preview.needs];
  assert.equal(mac["runs-on"], "macos-latest");
  assert.ok(mac.steps.some(({ run }) => run === "node --test tests/*.test.mjs"));
  assert.ok(mac.steps.some(({ run }) => run?.includes("spool-channel-select.test.ts")));
  const installer = preview.steps.findIndex(({ run }) =>
    run?.includes("tests/install-skills.test.mjs"),
  );
  const build = preview.steps.findIndex(({ run }) => run === "node scripts/release/preview.mjs");
  const upload = preview.steps.findIndex(({ uses }) =>
    uses?.startsWith("actions/upload-artifact@"),
  );
  assert.ok(installer >= 0 && installer < build && build < upload);
  assert.match(preview.steps[installer].run, /minimal core-only full/);
});

test("the required job accepts only the selected combination of successful and skipped jobs", () => {
  const gate = jobs.required.steps.at(-1).run;
  assert.equal(jobs.required.if, "always()");
  for (const [MODE, TEST, ISOLATION] of [
    ["docs", "skipped", "skipped"],
    ["tests", "success", "skipped"],
    ["source", "success", "success"],
    ["full", "success", "success"],
  ]) {
    const check = (override) =>
      spawnSync("bash", ["-ec", gate], {
        env: { MODE, TEST, ISOLATION, CHANGES: "success", ...override },
      }).status;
    assert.equal(check({}), 0, MODE);
    for (const field of ["CHANGES", "TEST", "ISOLATION"]) {
      assert.notEqual(check({ [field]: "failure" }), 0);
      assert.notEqual(check({ [field]: "cancelled" }), 0);
    }
    assert.notEqual(check({ TEST: TEST === "success" ? "skipped" : "success" }), 0);
    assert.notEqual(check({ ISOLATION: ISOLATION === "success" ? "skipped" : "success" }), 0);
    assert.notEqual(check({ MODE: "" }), 0);
  }
});

test("the focused step propagates a failing selected test without running unrelated tests", (t) => {
  const cwd = mkdtempSync(join(tmpdir(), "ci-focused-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const step = jobs.test.steps.find((step) => step.env?.TESTS);
  writeFileSync(
    join(cwd, "pass.test.ts"),
    'import {test} from "bun:test"; test("pass", () => {});',
  );
  writeFileSync(
    join(cwd, "fail.test.ts"),
    'import {test} from "bun:test"; test("fail", () => {throw Error("intentional failure")});',
  );
  const run = (TESTS) =>
    spawnSync("bash", ["-ec", step.run], {
      cwd,
      env: { PATH: process.env.PATH, TESTS },
      encoding: "utf8",
    });
  assert.equal(run("./pass.test.ts").status, 0);
  const failed = run("./pass.test.ts ./fail.test.ts");
  assert.notEqual(failed.status, 0);
  assert.match(failed.stderr, /intentional failure/);
  assert.notEqual(run("").status, 0);
});
