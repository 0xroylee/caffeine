import { test } from "bun:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

test("Node listener dependencies and overrides match the package", () => {
  const root = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8"));
  const larkPath = new URL("../../lark/package.json", import.meta.url);
  const lark = JSON.parse(readFileSync(larkPath, "utf8"));
  for (const [name, version] of Object.entries(lark.dependencies)) {
    assert.equal(root.devDependencies[name], version, name);
    assert.equal(root.dependencies[name], undefined, name);
  }
  assert.deepEqual(lark.overrides, root.overrides);
});
