import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const runner = fileURLToPath(new URL("./yaml-corpus-runner.ts", import.meta.url));
for (const runtime of ["bun", "node"]) {
  test(`yaml/yaml-test-suite da267a5c4782e7361e82889e76c0dc7df0e1e870 invalid corpus on ${runtime}`, () => {
    const result = spawnSync(runtime, [runner], { encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /84 files, 94 invalid entries refused/);
  });
}
