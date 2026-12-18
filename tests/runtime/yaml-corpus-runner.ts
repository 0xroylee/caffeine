import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";
import { canonicalYamlFile, yaml } from "../../packages/core/src/intake-task/factory-settings.ts";

const dir = join(dirname(fileURLToPath(import.meta.url)), "fixtures/yaml-test-suite/da267a5/src");
const files = readdirSync(dir).filter(name => name.endsWith(".yaml")).sort();
assert.equal(files.length, 84);
let count = 0;
let accepted = 0;
let compared = 0;
for (const file of files) {
  const entries = parse(readFileSync(join(dir, file), "utf8")) as { name?: string; fail?: boolean; yaml?: string; json?: string }[];
  let name = "";
  for (const entry of entries) {
    name = entry.name ?? name;
    if (entry.fail !== true && (typeof entry.yaml !== "string")) continue;
    assert.equal(typeof entry.yaml, "string", `${file} ${name} missing YAML`);
    let input = entry.yaml!.replace(/␣/g, " ").replace(/—*»/g, "\t").replace(/↵/g, "").replace(/←/g, "\r").replace(/⇔/g, "\uFEFF");
    input = input.replace(/∎\n?$/, "");
    const path = `yaml-test-suite/${file}`;
    if (entry.fail === true) {
      assert.throws(() => yaml(canonicalYamlFile(input, path), path), `${file} ${name} was accepted`);
      count++;
    } else {
      let value: unknown;
      try { value = yaml(canonicalYamlFile(input, path), path); } catch { continue; }
      accepted++;
      if (typeof entry.json !== "string") continue;
      let expected: unknown;
      try { expected = JSON.parse(entry.json); } catch { continue; }
      assert.deepEqual(value, expected, `${file} ${name} decoded value`);
      compared++;
    }
  }
}
assert.equal(count, 94);
assert.equal(accepted, 8);
assert.equal(compared, 8);
console.log(`${files.length} files, ${count} invalid entries refused, ${accepted} valid entries accepted, ${compared} decoded values compared`);
