import { test } from "bun:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  cpSync,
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
import { join, resolve } from "node:path";

test("switching profiles in place removes stale commands and preserves saved checkpoints", () => {
  const root = resolve(import.meta.dir, "../..");
  const dir = mkdtempSync(join(tmpdir(), "caffeine profiles "));
  const pkg = dir;
  const caffeine = join(dir, "scripts/caffeine");
  const state = join(dir, "state");
  const env = {
    PATH: process.env.PATH,
    HOME: dir,
    XDG_STATE_HOME: state,
    CAFFEINE_WORKER_STATE: state,
  };
  try {
    cpSync(join(root, "scripts/caffeine"), caffeine);
    for (const path of [
      "apps",
      "packages",
      "plugins",
      "package.json",
      "scripts/build.ts",
      "runtime/workers/herdr-submit.ts",
      "runtime/lark/blueprint.yaml",
      "scorers",
      "skills/intake-task/references",
    ]) {
      cpSync(join(root, path), join(pkg, path), { recursive: true });
    }
    mkdirSync(join(pkg, "node_modules/@caffeine"), { recursive: true });
    for (const name of readdirSync(join(pkg, "packages"))) {
      symlinkSync(join(pkg, "packages", name), join(pkg, "node_modules/@caffeine", name), "dir");
    }
    for (const name of ["effect", "yaml", "chalk", "string-width", "lovely-mermaid", "postal-mime"]) {
      symlinkSync(join(root, "node_modules", name), join(pkg, "node_modules", name), "dir");
    }
    const build = (...flags: string[]) =>
      execFileSync(process.execPath, ["scripts/build.ts", ...flags], { cwd: pkg });
    const cli = (...args: string[]) =>
      execFileSync(caffeine, args, { cwd: dir, env, encoding: "utf8" });
    const available = () => {
      assert.match(cli("board", "--help"), /caffeine board/);
      assert.match(cli("performance", "--help"), /caffeine performance/);
      assert.ok(existsSync(join(pkg, "runtime/lark/slack.mjs")));
    };
    build();
    available();
    const inventory = () =>
      readFileSync(join(pkg, ".node-runtime"), "utf8").trim().split("\n").slice(2);
    const files = inventory();
    const chunks = () =>
      inventory()
        .filter((path) => path.startsWith("runtime/chunks/"))
        .sort();
    const fullChunks = chunks();
    assert.ok(fullChunks.length);
    const chunk = join(pkg, fullChunks[0]!);
    const rejected = (reason: string) => {
      const result = spawnSync(process.execPath, ["scripts/build.ts", "--check"], {
        cwd: pkg,
        encoding: "utf8",
      });
      assert.notEqual(result.status, 0);
      assert.ok(result.stderr.includes(reason), result.stderr);
    };
    rmSync(chunk);
    rejected(fullChunks[0]!);
    assert.equal(existsSync(chunk), false);
    writeFileSync(chunk, "damaged");
    rejected(fullChunks[0]!);
    build();
    build("--check");
    assert.deepEqual(inventory(), files);
    const asset = join(pkg, "runtime/workers/herdr-submit.ts");
    const original = readFileSync(asset);
    writeFileSync(asset, Buffer.alloc(1024 * 1024));
    rejected("full runtime is");
    writeFileSync(asset, original);
    // Both the board and the performance CLI import this reader. Its shared
    // code must count towards the CLI budget even when the entry stays tiny.
    const report = join(pkg, "packages/reporting/src/report.ts");
    const reader = readFileSync(report, "utf8");
    writeFileSync(report, reader + '\nconsole.log("' + "x".repeat(25 * 1024) + '");\n');
    rejected("Performance CLI is");
    writeFileSync(report, reader);
    build("--check");
    const run = join(dir, "run");
    mkdirSync(run);
    const progress = {
      schemaVersion: 1,
      revision: 1,
      coordinatorId: "lead",
      title: "Fixture",
      action: null,
      units: [
        {
          id: "test",
          checkpoints: [
            {
              id: "CP1",
              title: "Check",
              state: "passed",
              round: 1,
              reviews: [{ scope: "correctness", mode: "required", status: "PASS" }],
            },
          ],
        },
      ],
    };
    execFileSync(caffeine, ["checkpoint", "save", "--run", run, "--file", "-"], {
      env,
      input: JSON.stringify(progress),
    });
    build("--minimal");
    build("--minimal", "--check");
    const minimalChunks = chunks();
    assert.ok(fullChunks.some((path) => !minimalChunks.includes(path)));
    assert.deepEqual(
      readdirSync(join(pkg, "runtime/chunks")).sort(),
      minimalChunks.map((path) => path.slice("runtime/chunks/".length)),
    );
    const optional = files.filter((p) =>
      /^runtime\/(lark\/|workflow\/board|performance\/)/.test(p),
    );
    for (const file of optional) {
      const path = join(pkg, file);
      assert.equal(existsSync(path), false, file);
      // A leftover file outside the manifest must never execute.
      writeFileSync(path, 'throw new Error("stale bundle")');
    }
    const missing = (args: string[], advice: RegExp) => {
      const result = spawnSync(caffeine, args, { cwd: dir, env, encoding: "utf8" });
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, advice);
      assert.doesNotMatch(result.stderr, /stale bundle/);
    };
    missing(["board", "--run", run], /caffeine checkpoint show --run DIR/);
    missing(["performance", "report"], /Restore reporting/);
    missing(["plugin", "slack", "listen"], /full runtime/);
    missing(["plugin", "lark", "listen"], /full runtime/);
    missing(["job", "list", "--scope", state], /optional Lark plugin/);
    assert.equal(existsSync(state), false);
    assert.deepEqual(JSON.parse(cli("checkpoint", "show", "--run", run)), progress);
    build();
    build("--check");
    available();
    assert.deepEqual(inventory(), files);
    assert.match(cli("board", "--snapshot", "--run", run), /Fixture/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 20000);
