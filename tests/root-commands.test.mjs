import "./state.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const manifest = new URL("../package.json", import.meta.url);
const commands = {
  build: [["build"]],
  "build:minimal": [["build", "--minimal"]],
  test: [["build"], ["test"], ["root-tests"]],
  lint: [["lint"]],
  typecheck: [["typecheck"]],
  check: [["lint"], ["typecheck"], ["build"], ["test"], ["root-tests"], ["check:bundles"]],
};

test("the workspace root owns shared tooling and no production dependencies", () => {
  const pkg = JSON.parse(readFileSync(manifest, "utf8"));
  assert.equal(pkg.private, true);
  assert.deepEqual(pkg.workspaces, ["apps/*", "packages/*", "plugins/*"]);
  for (const tool of ["oxlint", "typescript", "@biomejs/biome"]) assert.ok(pkg.devDependencies[tool]);
  assert.equal(pkg.dependencies, undefined);
  assert.equal(pkg.optionalDependencies, undefined);
  assert.equal(pkg.scripts.build, "bun scripts/build.ts");
  assert.equal(pkg.scripts["test:runtime"], "bun test ./tests/runtime");
});

test("root commands forward arguments, run in order and stop at the first failure", (t) => {
  const cwd = mkdtempSync(join(tmpdir(), "caffeine-root-commands-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  mkdirSync(join(cwd, "tests"));
  const stub = String.raw`
    import { appendFileSync } from "node:fs";
    const args = process.argv.slice(2);
    appendFileSync(process.env.BEAN_TEST_CALLS, JSON.stringify(args) + "\n");
    if (args[0] === process.env.BEAN_TEST_FAIL) process.exitCode = 7;
  `;
  writeFileSync(join(cwd, "record.mjs"), stub);
  const { scripts } = JSON.parse(readFileSync(manifest, "utf8"));
  for (const step of ["build", "lint", "typecheck", "check:bundles", "test:runtime"]) {
    scripts[step] = `bun record.mjs ${step === "test:runtime" ? "test" : step}`;
  }
  writeFileSync(join(cwd, "package.json"), JSON.stringify({ scripts }));
  writeFileSync(join(cwd, "tests/fixture.test.mjs"), stub.replace(
    "process.argv.slice(2)", '["root-tests"]',
  ));
  const calls = join(cwd, "calls.jsonl");
  const env = { ...process.env, BEAN_TEST_CALLS: calls };
  // Let the nested Node test runner discover its own fixture.
  delete env.NODE_TEST_CONTEXT;

  function run(command, fail = "", args = []) {
    writeFileSync(calls, "");
    const result = spawnSync("bun", ["run", command, ...args], {
      cwd,
      encoding: "utf8",
      env: { ...env, BEAN_TEST_FAIL: fail },
      timeout: 10000,
    });
    assert.ifError(result.error);
    if (fail) assert.ok(result.status > 0, command + " should fail at " + fail);
    else assert.equal(result.status, 0, result.stderr);
    return readFileSync(calls, "utf8").trim().split("\n").filter(Boolean).map(JSON.parse);
  }

  for (const flag of ["--core-only", "--minimal"])
    assert.deepEqual(run("build", "", [flag]), [["build", flag]], flag);

  for (const [command, steps] of Object.entries(commands)) {
    assert.deepEqual(run(command), steps, command);
    for (const [index, [step]] of steps.entries())
      assert.deepEqual(run(command, step), steps.slice(0, index + 1), command + " at " + step);
  }
});
