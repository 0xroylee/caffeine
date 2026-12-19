import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { builtinModules } from "node:module";
import {
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, relative, resolve } from "node:path";

const root = resolve(import.meta.dir, "..");
const core = [
  ["apps/cli/src/checkpoint-main.ts", "runtime/workflow/checkpoint.mjs"],
  ["apps/cli/src/blueprint-main.ts", "runtime/workflow/blueprint.mjs"],
  ["apps/cli/src/paseo-main.ts", "runtime/workflow/paseo.mjs"],
  ["apps/cli/src/job-main.ts", "runtime/workers/job.mjs"],
  ["apps/cli/src/delivery-main.ts", "runtime/workers/delivery.mjs"],
  ["apps/cli/src/runtime-main.ts", "runtime/workers/runtime.mjs"],
  ["packages/core/src/bench/initial-delivery.ts", "runtime/bench/initial-delivery.mjs"],
  ["apps/cli/src/bench-main.ts", "runtime/bench/cli.mjs"],
  ["apps/cli/src/score-main.ts", "runtime/score/cli.mjs"],
] as const;
const skillDir = "skills/intake-task/scripts";
const runtimeChunks = "runtime/chunks";
const minify = { syntax: true, whitespace: true, identifiers: true, keepNames: true };
const intake = [
  ...["repo-config", "open-reviewed-pr", "skill-scope", "dispatch-once"].map(
    (name) => [`apps/cli/src/${name}-main.ts`, `${skillDir}/${name}.mjs`] as const,
  ),
  ...["coordinator-route", "initial-delivery"].map(
    (name) => [`packages/core/src/intake-task/${name}.ts`, `${skillDir}/${name}.mjs`] as const,
  ),
  ["apps/cli/src/routes-main.ts", `${skillDir}/routes.mjs`],
] as const;
const reporting = [
  ["packages/reporting/src/board-main.ts", "runtime/workflow/board.mjs"],
  ["packages/reporting/src/performance-main.ts", "runtime/performance/cli.mjs"],
] as const;
const messaging = [
  ["plugins/lark/src/views.ts", "runtime/lark/views.mjs"],
  ["plugins/lark/src/cli-main.ts", "runtime/lark/cli.mjs"],
  ["plugins/slack/src/slack-main.ts", "runtime/lark/slack.mjs"],
  ["plugins/lark/src/board-main.ts", "runtime/lark/board.mjs"],
  ["apps/cli/src/checkpoint-main.ts", "runtime/lark/checkpoint.mjs"],
  ["packages/messaging/src/delivery-worker-main.ts", "runtime/lark/delivery-worker.mjs"],
] as const;

const check = process.argv.includes("--check");
const minimal = process.argv.includes("--minimal");
const coreOnly = process.argv.includes("--core-only");
if (minimal && coreOnly) throw new Error("Choose either --minimal or --core-only.");
const profile = minimal ? "minimal" : coreOnly ? "core-only" : "full";
const commands = [...core, ...(minimal ? [] : reporting), ...(profile === "full" ? messaging : [])];
const outputs = [...commands, ...intake];
const omitted = [...(minimal ? reporting : []), ...(profile === "full" ? [] : messaging)];
const manifest = resolve(root, ".node-runtime");
const stale: string[] = [];
// Pi loads this extension from the installed worker directory at runtime.
const assets = ["runtime/workers/herdr-submit.ts"];
for (const asset of assets)
  if (!existsSync(resolve(root, asset))) throw new Error(`Missing worker asset: ${asset}`);
// Intake can be copied or symlinked without the rest of Caffeine. Split its
// scripts together so all their dependencies travel with the skill.
function build(group: readonly (readonly [string, string])[], chunkDir: string) {
  // Virtual entry points preserve the public command paths. Bun can then generate
  // relative imports for both top-level commands and deeply nested skill scripts.
  const files: Record<string, string> = {};
  for (const [source, destination] of group) {
    const input = resolve(root, source);
    if (!existsSync(input)) throw new Error(`Missing build source: ${source}`);
    const entry = resolve(root, destination);
    // Bun resolves [dir] against the filesystem even for virtual entry points.
    if (!check) mkdirSync(dirname(entry), { recursive: true });
    files[entry] = `export * from ${JSON.stringify(relative(dirname(entry), input))};`;
  }
  return Bun.build({
    root,
    files,
    entrypoints: Object.keys(files),
    target: "node",
    format: "esm",
    splitting: true,
    metafile: check,
    minify,
    naming: { entry: "[dir]/[name].mjs", chunk: chunkDir + "/caffeine-[hash].mjs" },
    external: [
      "yaml",
      "chat",
      "@chat-adapter/slack",
      "@chat-adapter/state-memory",
      "@larksuite/channel",
      "@larksuite/vercel-chat-adapter",
      "@vercel/board",
      "@vercel/board/*",
      ...builtinModules,
      ...builtinModules.map((name) => `node:${name}`),
    ],
  });
}
// Runtime chunks and copied intake scripts work in separate layouts. Give
// both a local name for the same self-contained YAML chunk.
const yamlEntry = resolve(root, "bundled-yaml.mjs");
// Limit this private bundle to the YAML exports used by the shipped commands.
const yamlBuild = await Bun.build({
  root,
  files: { [yamlEntry]: 'export { CST, Document, Lexer, Parser, Scalar, isAlias, isMap, isPair, isScalar, isSeq, parse, parseDocument, stringify, visit } from "yaml";' },
  entrypoints: [yamlEntry],
  target: "node",
  format: "esm",
  minify,
});
const yamlBytes = await yamlBuild.outputs[0]!.text();
const yamlName = "caffeine-" + createHash("sha256").update(yamlBytes).digest("hex").slice(0, 8) + ".mjs";
const runtimeYaml = `${runtimeChunks}/${yamlName}`;
const skillYaml = `${skillDir}/${yamlName}`;
const result = await build(commands, runtimeChunks);
const skill = await build(intake, skillDir);
const bundles = new Map([[runtimeYaml, yamlBytes], [skillYaml, yamlBytes]]);
for (const [buildResult, shared] of [[result, runtimeYaml], [skill, skillYaml]] as const) {
  for (const output of buildResult.outputs) {
    const destination = relative(root, resolve(root, output.path));
    const yaml = relative(dirname(destination), shared);
    const specifier = yaml.startsWith(".") ? yaml : "./" + yaml;
    const contents = (await output.text()).replace(/\bfrom\s*["']yaml["']/g, `from"${specifier}"`);
    bundles.set(destination, contents);
  }
}
const entries: string[] = outputs.map(([, path]) => path);
const chunks = [runtimeYaml, skillYaml, ...[...bundles.keys()]
  .filter(path => !entries.includes(path) && path !== runtimeYaml && path !== skillYaml).sort()];
for (const [source, destination] of outputs) {
  const contents = bundles.get(destination);
  if (contents === undefined) throw new Error(`Missing build output: ${destination}`);
  bundles.set(
    destination,
    `// Generated by scripts/build.ts from ${source}. Do not edit; run \`bun run build\`.\n${contents}`,
  );
}
if (check) {
  const limitKiB = { minimal: 880, "core-only": 960, full: 1280 }[profile];
  // The manifest carries both YAML paths, but the file is stored once.
  const bytes =
    [...bundles.values()].reduce((n, text) => n + Buffer.byteLength(text), 0) -
    Buffer.byteLength(yamlBytes) +
    assets.reduce((n, path) => n + statSync(resolve(root, path)).size, 0);
  if (bytes > limitKiB * 1024)
    throw new Error(`${profile} runtime is ${bytes} bytes, over ${limitKiB} KiB`);

  // Measure the performance command with each reachable shared chunk counted once.
  if (!minimal) {
    if (!result.metafile) throw new Error("Missing bundle metadata");
    const paths = new Set(["./runtime/performance/cli.mjs"]);
    let size = 0;
    for (const path of paths) {
      if (path === "./" + runtimeYaml) {
        size += Buffer.byteLength(yamlBytes);
        continue;
      }
      const output = result.metafile.outputs[path];
      if (!output) throw new Error(`Missing bundle metadata for ${path}`);
      size += Buffer.byteLength(bundles.get(path.slice(2))!);
      for (const dep of output.imports) {
        if (dep.path.startsWith("./")) paths.add(dep.path);
        else if (dep.path === "yaml") paths.add("./" + runtimeYaml);
      }
    }
    if (size > 24 * 1024) throw new Error(`Performance CLI is ${size} bytes, over 24 KiB`);
  }
}

function sameFile(left: string, right: string) {
  const a = lstatSync(left, { throwIfNoEntry: false });
  const b = lstatSync(right, { throwIfNoEntry: false });
  return a?.isFile() && b?.isFile() && a.dev === b.dev && a.ino === b.ino;
}

// Publish chunks before their importers and retire the previous generation last.
for (const destination of [...chunks, ...entries]) {
  const path = resolve(root, destination);
  const contents = bundles.get(destination)!;
  if (check) {
    if (!existsSync(path) || readFileSync(path, "utf8") !== contents) stale.push(destination);
  } else {
    mkdirSync(dirname(path), { recursive: true });
    if (destination !== skillYaml) writeFileSync(path, contents);
    else {
      const canonical = resolve(root, runtimeYaml);
      if (!sameFile(canonical, path)) {
        const next = path + "." + randomUUID();
        linkSync(canonical, next);
        try { renameSync(next, path); }
        finally { rmSync(next, { force: true }); }
      }
    }
  }
}
if (check && !sameFile(resolve(root, runtimeYaml), resolve(root, skillYaml)))
  stale.push(skillYaml + " (YAML aliases must share one file)");
// Only remove known generated files. A previous full build may share this checkout.
const obsolete = [runtimeChunks, skillDir].flatMap((dir) => {
  const path = resolve(root, dir);
  return (existsSync(path) ? readdirSync(path) : [])
    .filter((name) => /^caffeine-[a-z0-9]{8}\.mjs$/.test(name) || name === "caffeine-yaml-lib.mjs")
    .map((name) => dir + "/" + name)
    .filter((file) => !bundles.has(file));
});
for (const destination of [...omitted.map(([, path]) => path), ...obsolete]) {
  const path = resolve(root, destination);
  if (!check) rmSync(path, { force: true });
  else if (existsSync(path)) stale.push(destination);
}
const inventory = [`profile=${profile}`, ...entries, ...chunks, ...assets];
if (
  check &&
  (!existsSync(manifest) ||
    readFileSync(manifest, "utf8").trimEnd().split("\n").slice(1).join("\n") !==
      inventory.join("\n"))
) {
  stale.push(".node-runtime");
}
if (stale.length) {
  console.error(`Stale bundles:\n${stale.join("\n")}`);
  process.exitCode = 1;
}

if (!check) {
  let revision = "unversioned";
  try {
    if (existsSync(resolve(root, ".git"))) {
      revision = execFileSync("git", ["rev-parse", "HEAD"], {
        cwd: root,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      }).trim();
    }
  } catch {
    // The source archive can also be built outside Git.
  }
  writeFileSync(manifest + ".tmp", [revision, ...inventory].join("\n") + "\n");
  renameSync(manifest + ".tmp", manifest);
}
