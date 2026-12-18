import { test } from "bun:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

test("Node listener dependencies and overrides match the transport plugins", () => {
  const root = JSON.parse(readFileSync(new URL("../../../package.json", import.meta.url), "utf8"));
  const larkPath = new URL("../../../runtime/lark/package.json", import.meta.url);
  const lark = JSON.parse(readFileSync(larkPath, "utf8"));
  const plugins = ["lark", "slack"].map((name) =>
    JSON.parse(
      readFileSync(new URL(`../../../plugins/${name}/package.json`, import.meta.url), "utf8"),
    ),
  );
  for (const [name, version] of Object.entries(lark.dependencies)) {
    const versions = plugins.map((plugin) => plugin.devDependencies[name]).filter(Boolean);
    assert.deepEqual([...new Set(versions)], [version], name);
    assert.equal(root.devDependencies[name], undefined, name);
  }
  assert.deepEqual(lark.overrides, root.overrides);
});
