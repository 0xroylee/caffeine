import { test } from "bun:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("delivery, reports and saved job reads stay independent of unused modules", async () => {
  const root = join(import.meta.dirname, "../..");
  const publisher = /(?:^|\/)src\/open-reviewed-pr(?:-main)?\.ts$/;
  for (const [entry, excluded] of [
    ["apps/cli/src/delivery-main.ts", publisher],
    ["apps/cli/src/paseo-main.ts", publisher],
    ["packages/messaging/src/delivery-worker-main.ts", publisher],
    [
      "packages/reporting/src/performance-main.ts",
      /(?:^|\/)(?:src\/checkpoints\.ts|node_modules\/effect\/)/,
    ],
    [
      "apps/cli/src/job-main.ts",
      /(?:^|\/)(?:plugins\/[^/]+|packages\/(?:messaging|reporting))\//,
    ],
    ["plugins/lark/src/views.ts", /(?:^|\/)src\/performance\/store\.ts$/],
    [
      "packages/core/src/jobs/store.ts",
      /(?:^|\/)packages\/runtimes\/src\/(?:.+-runtime|pi-harness)\.ts$/,
    ],
  ] as const) {
    const result = await Bun.build({
      root,
      entrypoints: [join(root, entry)],
      target: "node",
      metafile: true,
    });
    assert.ok(result.metafile, result.logs.join("\n"));
    const inputs = Object.keys(result.metafile.inputs);
    assert.ok(
      inputs.some((file) => file.endsWith(entry)),
      entry,
    );
    assert.deepEqual(
      inputs.filter((file) => excluded.test(file)),
      [],
      entry,
    );
  }
});

for (const profile of ["minimal", "core-only"]) {
  test(`${profile} builds without the omitted sources, assets and dependencies`, async () => {
    const minimal = profile === "minimal";
    const root = join(import.meta.dirname, "../..");
    const dir = mkdtempSync(join(tmpdir(), "caffeine-core-"));
    try {
      const excluded = ["packages/messaging"];
      if (minimal) excluded.push("packages/reporting");
      for (const path of [
        "apps",
        "blueprints/presets.json",
        "packages",
        "package.json",
        "scripts/build.ts",
        "runtime/workers/herdr-submit.ts",
        "scorers",
        "skills/intake-task/references/routes.default.json",
      ]) {
        cpSync(join(root, path), join(dir, path), {
          recursive: true,
          filter: (source) =>
            !excluded.some((path) => join(root, path) === source) &&
            !source.endsWith("/node_modules"),
        });
      }
      // Link only the copied workspaces. A link to the real checkout would hide missing sources.
      assert.equal(existsSync(join(dir, "plugins")), false);
      const deps = new Set<string>();
      mkdirSync(join(dir, "node_modules/@caffeine"), { recursive: true });
      for (const folder of ["apps", "packages"]) {
        for (const name of readdirSync(join(dir, folder))) {
          const path = join(dir, folder, name);
          const pkg = JSON.parse(readFileSync(join(path, "package.json"), "utf8"));
          symlinkSync(path, join(dir, "node_modules", pkg.name), "dir");
          for (const dep of Object.keys({ ...pkg.dependencies, ...pkg.optionalDependencies })) {
            if (!dep.startsWith("@caffeine/")) deps.add(dep);
          }
        }
      }
      assert.deepEqual(
        [...deps].sort(),
        minimal ? ["effect", "yaml"] : ["chalk", "effect", "lovely-mermaid", "string-width", "yaml"],
      );
      for (const dep of deps) {
        symlinkSync(join(root, "node_modules", dep), join(dir, "node_modules", dep), "dir");
      }
      const build = ["scripts/build.ts", "--" + profile];
      execFileSync(process.execPath, build, { cwd: dir });
      execFileSync(process.execPath, [...build, "--check"], { cwd: dir });
      const manifest = readFileSync(join(dir, ".node-runtime"), "utf8");
      assert.equal(manifest.split("\n")[1], "profile=" + profile);
      if (minimal) assert.doesNotMatch(manifest, /workflow\/board|performance\//);
      assert.doesNotMatch(manifest, /^runtime\/lark\//m);
      assert.ok(manifest.split("\n").includes("runtime/workers/herdr-submit.ts"));
      assert.equal(existsSync(join(dir, "runtime/lark")), false);
      const tools = join(dir, "bin");
      mkdirSync(tools);
      for (const runtime of ["herdr", "orca"]) {
        writeFileSync(join(tools, runtime), '#!/bin/sh\n[ "$1" = --version ] || exit 1\necho "fixture 1.0"\n', { mode: 0o755 });
      }
      const run = (...args: string[]) =>
        execFileSync("node", args, {
          cwd: dir,
          encoding: "utf8",
          env: { PATH: `${tools}:${process.env.PATH}`, HOME: dir },
        });
      for (const path of [
        "runtime/workers/job.mjs",
        "runtime/workers/delivery.mjs",
        "runtime/workflow/checkpoint.mjs",
        "runtime/workers/runtime.mjs",
        "runtime/score/cli.mjs",
        "runtime/bench/cli.mjs",
        ...(minimal ? [] : ["runtime/workflow/board.mjs", "runtime/performance/cli.mjs"]),
      ]) {
        assert.ok(manifest.split("\n").includes(path), path);
        run(path, "--help");
      }
      assert.deepEqual(JSON.parse(run("runtime/workers/job.mjs", "list", "--json")).jobs, []);
      assert.equal(
        JSON.parse(run("runtime/workers/runtime.mjs", "check", "--json")).runtime,
        "paseo",
      );
      const pi = { enabled: true, provider: "test", model: "pi", tools: ["read", "edit"] };
      const orca = {
        ...pi,
        dedicated: true,
        userDataPath: dir,
        statusExtension: join(dir, "status.ts"),
      };
      mkdirSync(join(dir, ".config/caffeine"), { recursive: true });
      writeFileSync(
        join(dir, ".config/caffeine/workers.yaml"),
        JSON.stringify({ schemaVersion: 1, backends: { herdr: pi, orca } }),
      );
      for (const name of ["paseo", "herdr", "orca"]) {
        const result = run(
          "runtime/workers/runtime.mjs",
          "check",
          "--for",
          "local",
          "--runtime",
          name,
          "--json",
        );
        assert.equal(JSON.parse(result).runtime, name);
      }
      assert.match(run("runtime/bench/cli.mjs", "upgrade", "--help"), /upgrade/);
      assert.match(run("runtime/workflow/blueprint.mjs", "list", "--json"), /ticket.ready/);

      if (minimal) {
        // Adding Slack and the shared worker must not pull in Lark or reporting.
        for (const path of ["plugins/slack", "packages/messaging"]) {
          cpSync(join(root, path), join(dir, path), { recursive: true });
        }
        symlinkSync(
          join(dir, "packages/messaging"),
          join(dir, "node_modules/@caffeine/messaging"),
          "dir",
        );
        const slack = await Bun.build({
          entrypoints: [
            join(dir, "plugins/slack/src/slack-main.ts"),
            join(dir, "packages/messaging/src/delivery-worker-main.ts"),
          ],
          target: "node",
          external: ["chat", "@chat-adapter/slack", "@chat-adapter/state-memory"],
        });
        assert.equal(slack.success, true, slack.logs.join("\n"));
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 15000);
}
