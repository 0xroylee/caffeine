import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, relative } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { samplesFile } from "@caffeine/core/performance/store";

const runners = ["node", "bun"] as const;
type Runner = (typeof runners)[number];

const repo = join(import.meta.dir, "../..");
const collect = import.meta.resolve("@caffeine/core/performance/collect");
const record = `import { recordDelivery } from ${JSON.stringify(collect)};
recordDelivery({ identity: "test-state", runtime: "paseo", category: "run", status: "passed", retries: 0 });`;

test("the test runner and inherited children use temporary state", () => {
  const state = process.env.XDG_STATE_HOME!;
  expect(basename(state)).toStartWith("caffeine-test-state-");
  expect(relative(tmpdir(), state)).toBe(basename(state));
  expect(samplesFile()).toBe(join(state, "caffeine", "performance", "samples.sqlite"));

  const child = spawnSync("node", ["-p", "process.env.XDG_STATE_HOME"], { encoding: "utf8" });
  expect(child.status).toBe(0);
  expect(child.stdout.trim()).toBe(state);
});

function imports(runner: Runner) {
  return runner === "bun"
    ? 'import { test, afterAll as after } from "bun:test";'
    : `import ${JSON.stringify(join(repo, "tests/state.mjs"))};\nimport { test, after } from "node:test";`;
}

function runFixture(
  runner: Runner,
  home: string,
  state: string | undefined,
  source: string,
  flags: string[] = [],
) {
  const file = join(home, "guard.test.mjs");
  writeFileSync(file, `${imports(runner)}\n${source}`);
  return spawnSync(runner, [runner === "bun" ? "test" : "--test", ...flags, file], {
    cwd: repo,
    env: { ...process.env, HOME: home, XDG_STATE_HOME: state, CAFFEINE_PERFORMANCE: "on" },
    encoding: "utf8",
    timeout: 10_000,
  });
}

function expectGuardFailure(result: ReturnType<typeof runFixture>, store: string) {
  const output = result.stdout + result.stderr;
  expect(existsSync(store), output).toBe(true);
  expect(result.status, output).toBe(1);
  const diagnostic = `Test changed the host performance store: ${store}`;
  expect(output.split(diagnostic), output).toHaveLength(2);
}

test("Bun and Node fail when an escaped child records to launch-time state", () => {
  const temp = mkdtempSync(join(tmpdir(), "caffeine-test-guard-"));
  try {
    for (const runner of runners) {
      const home = mkdtempSync(join(temp, runner + "-"));
      const state = join(home, "state");
      const clean = runFixture(
        runner,
        home,
        state,
        `
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { basename, dirname, resolve } from "node:path";
test("clean", () => {
  const state = process.env.XDG_STATE_HOME;
  assert.notEqual(state, ${JSON.stringify(state)});
  assert.equal(dirname(state), resolve(tmpdir()));
  assert.match(basename(state), /^caffeine-test-state-/);
  assert.equal(execFileSync("node", ["-p", "process.env.XDG_STATE_HOME"], { encoding: "utf8" }).trim(), state);
});
`,
      );
      expect(clean.status, clean.stdout + clean.stderr).toBe(0);

      const escaped = runFixture(
        runner,
        home,
        state,
        `
import { execFileSync } from "node:child_process";
test("escape", () => {
  execFileSync(${JSON.stringify(process.execPath)},
    ["-e", ${JSON.stringify(record)}], {
      env: { ...process.env, XDG_STATE_HOME: ${JSON.stringify(state)} },
    });
});
`,
      );
      expectGuardFailure(escaped, join(state, "caffeine", "performance", "samples.sqlite"));
    }
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}, 30_000);

test("the guard catches a host write in file teardown", () => {
  const temp = mkdtempSync(join(tmpdir(), "caffeine-test-teardown-"));
  try {
    for (const [runner, flags] of [
      ["node", []],
      ["bun", []],
      ["bun", ["--parallel=2"]],
    ] as const) {
      const home = mkdtempSync(join(temp, runner + "-"));
      const result = runFixture(
        runner,
        home,
        undefined,
        `
import { execFile } from "node:child_process";
import { promisify } from "node:util";
test("clean body", () => {});
after(async () => {
  delete process.env.XDG_STATE_HOME;
  await promisify(execFile)(${JSON.stringify(process.execPath)}, ["-e", ${JSON.stringify(record)}]);
});
`,
        [...flags],
      );
      expectGuardFailure(
        result,
        join(home, ".local", "state", "caffeine", "performance", "samples.sqlite"),
      );
    }
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}, 35_000);

test("the guard catches a host write in a synchronous exit listener", () => {
  const temp = mkdtempSync(join(tmpdir(), "caffeine-test-exit-"));
  try {
    for (const runner of runners) {
      const home = mkdtempSync(join(temp, runner + "-"));
      // Bun's native test runner can skip emitting exit, while node:test emits it under both.
      const source = (reset: boolean) => `
import { test as exitTest } from "node:test";
import { execFileSync } from "node:child_process";
import { writeSync } from "node:fs";
exitTest("clean body", () => {});
process.once("exit", () => {
  ${reset ? "delete process.env.XDG_STATE_HOME;" : ""}
  execFileSync(${JSON.stringify(process.execPath)}, ["-e", ${JSON.stringify(record)}]);
  writeSync(2, "exit hook completed\\n");
});
`;
      const clean = runFixture(runner, home, undefined, source(false));
      const store = join(home, ".local", "state", "caffeine", "performance", "samples.sqlite");
      expect(clean.status, clean.stdout + clean.stderr).toBe(0);
      expect(clean.stdout + clean.stderr).toContain("exit hook completed");
      expect(existsSync(store)).toBe(false);
      expectGuardFailure(runFixture(runner, home, undefined, source(true)), store);
    }
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}, 25_000);

test("odd or inaccessible host store paths leave clean runs working", () => {
  const home = mkdtempSync(join(tmpdir(), "caffeine-test-host-paths-"));
  try {
    const state = join(home, "state");
    const active = join(state, "caffeine");
    const legacy = join(state, "coffee-bean");
    for (const dir of [active, legacy]) mkdirSync(join(dir, "performance"), { recursive: true });
    const check = (launchState: string) => {
      for (const runner of runners) {
        const result = runFixture(runner, home, launchState, 'test("clean", () => {});');
        expect(result.status, result.stdout + result.stderr).toBe(0);
      }
    };
    if (process.getuid?.() === 0) {
      console.info("Skipping chmod 000 cases because root can still traverse those directories.");
    } else {
      for (const dir of [legacy, active]) {
        chmodSync(dir, 0o000);
        try {
          check(state);
        } finally {
          chmodSync(dir, 0o700);
        }
      }
    }
    const blocked = join(home, "file-parent");
    writeFileSync(blocked, "");
    check(blocked);
    const loop = join(home, "loop");
    symlinkSync(loop, loop);
    check(loop);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}, 60_000);

test("every root Node test imports the shared state setup first", () => {
  const dir = join(repo, "tests");
  for (const file of readdirSync(dir).filter((name) => name.endsWith(".test.mjs"))) {
    expect(readFileSync(join(dir, file), "utf8").split("\n", 1)[0], file).toBe(
      'import "./state.mjs";',
    );
  }
});

test("delivery collection outside the test runner still writes one real sample", () => {
  const home = mkdtempSync(join(tmpdir(), "caffeine-test-delivery-"));
  try {
    const child = spawnSync(process.execPath, ["-e", record], {
      cwd: repo,
      env: { PATH: process.env.PATH, HOME: home },
      encoding: "utf8",
    });
    expect(child.status, child.stdout + child.stderr).toBe(0);
    const file = join(home, ".local", "state", "caffeine", "performance", "samples.sqlite");
    using db = new DatabaseSync(file, { readOnly: true });
    const rows = db.prepare("SELECT data FROM samples").all();
    expect(rows).toHaveLength(1);
    expect(JSON.parse(String(rows[0]?.data))).toMatchObject({
      source: "delivery",
      runtime: "paseo",
    });
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
