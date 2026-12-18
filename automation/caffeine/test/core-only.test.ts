import { test } from "bun:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("core commands build and run without plugin source, group assets or listener SDKs", () => {
  const root = join(import.meta.dirname, "..");
  const dir = mkdtempSync(join(tmpdir(), "caffeine-core-"));
  try {
    for (const path of [
      "src",
      "scripts/build.ts",
      "workers/herdr-submit.ts",
      "scorers",
      "skills/intake-task/references/routes.default.json",
    ]) {
      cpSync(join(root, path), join(dir, path), {
        recursive: true,
        filter: (source) => source !== join(root, "src/lark"),
      });
    }
    // Use installed production dependencies only. The test never contacts a registry.
    const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
    for (const name of Object.keys(pkg.dependencies)) {
      const dest = join(dir, "node_modules", name);
      mkdirSync(join(dest, ".."), { recursive: true });
      symlinkSync(join(root, "node_modules", name), dest, "dir");
    }
    assert.equal(existsSync(join(dir, "src/lark")), false);
    execFileSync(process.execPath, ["scripts/build.ts", "--core-only"], { cwd: dir });
    const manifest = readFileSync(join(dir, ".node-runtime"), "utf8");
    assert.doesNotMatch(manifest, /^lark\//m);
    assert.ok(manifest.split("\n").includes("workers/herdr-submit.ts"));
    assert.equal(existsSync(join(dir, "lark")), false);
    for (const path of [
      "workers/job.mjs",
      "workers/delivery.mjs",
      "workflow/checkpoint.mjs",
      "workflow/board.mjs",
    ]) {
      assert.ok(manifest.split("\n").includes(path), path);
      execFileSync("node", [path, "--help"], {
        cwd: dir,
        env: { PATH: process.env.PATH, HOME: dir },
      });
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
