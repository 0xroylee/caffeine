import { globSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

// Both builds use the same Bun version. Earlier manifests only had a revision and paths.
function snapshot(root) {
  const [, ...entries] = readFileSync(join(root, ".node-runtime"), "utf8").trimEnd().split("\n");
  const bytes = new Map();
  let total = 0;
  const seen = new Set();
  for (const file of entries) {
    if (file.startsWith("profile=")) continue;
    const stat = statSync(join(root, file));
    const identity = `${stat.dev}:${stat.ino}`;
    if (seen.has(identity)) continue;
    seen.add(identity);
    const size = stat.size;
    // Chunk hashes change when an import changes. Compare their combined size.
    const key = file.replace(/^runtime\//, "").replace(/\/caffeine-[a-z0-9]{8}\.mjs$/, "/caffeine-*.mjs");
    bytes.set(key, (bytes.get(key) ?? 0) + size);
    total += size;
  }
  bytes.set("Total", total);
  const dependencies = new Map();
  for (const file of globSync(["package.json", "{apps,packages,plugins}/*/package.json"], { cwd: root })) {
    const pkg = JSON.parse(readFileSync(join(root, file), "utf8"));
    for (const group of ["dependencies", "optionalDependencies", "devDependencies"]) {
      for (const [name, version] of Object.entries(pkg[group] ?? {})) {
        if (!version.startsWith("workspace:")) dependencies.set(name, `${group} ${version}`);
      }
    }
  }
  return { bytes, dependencies };
}

const base = snapshot(process.argv[2]);
const current = snapshot(join(import.meta.dirname, ".."));
console.log("## Full runtime size\n\n| File | Base bytes | PR bytes | Change |\n| --- | ---: | ---: | ---: |");
for (const file of new Set([...base.bytes.keys(), ...current.bytes.keys()])) {
  const before = base.bytes.get(file) ?? 0;
  const after = current.bytes.get(file) ?? 0;
  if (before === after && file !== "Total") continue;
  console.log(`| \`${file}\` | ${before} | ${after} | ${after > before ? "+" : ""}${after - before} |`);
}

console.log("\n## Direct dependency changes\n");
const changes = [];
for (const name of new Set([...base.dependencies.keys(), ...current.dependencies.keys()])) {
  const before = base.dependencies.get(name);
  const after = current.dependencies.get(name);
  if (before !== after) changes.push(`- \`${name}\` from ${before ?? "absent"} to ${after ?? "absent"}`);
}
console.log(changes.join("\n") || "None.");
