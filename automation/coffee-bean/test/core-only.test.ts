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
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("delivery, reports and saved job reads stay independent of unused modules", async () => {
  const root = join(import.meta.dirname, "..");
  const publisher = /(?:^|\/)src\/intake-task\/open-reviewed-pr(?:-main)?\.ts$/;
  for (const [entry, excluded] of [
    ["src/workers/delivery-main.ts", publisher],
    ["src/workflow/paseo-main.ts", publisher],
    ["src/plugins/delivery-worker-main.ts", publisher],
    [
      "src/reporting/performance-main.ts",
      /(?:^|\/)(?:src\/checkpoints\.ts|node_modules\/effect\/)/,
    ],
    ["src/cli/job-main.ts", /(?:^|\/)src\/(?:lark|plugins|reporting)\//],
    ["src/lark/views.ts", /(?:^|\/)src\/performance\/store\.ts$/],
    ["src/workers/store.ts", /(?:^|\/)src\/workers\/(?:.+-runtime|pi-harness)\.ts$/],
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
    const root = join(import.meta.dirname, "..");
    const dir = mkdtempSync(join(tmpdir(), "bean-core-"));
    try {
      const excluded = ["lark", "plugins", ...(minimal ? ["reporting"] : [])].map((name) =>
        join(root, "src", name),
      );
      for (const path of [
        "src",
        "package.json",
        "scripts/build.ts",
        "workers/herdr-submit.ts",
        "scorers",
        "skills/intake-task/references/routes.default.json",
      ]) {
        cpSync(join(root, path), join(dir, path), {
          recursive: true,
          filter: (source) => !excluded.includes(source),
        });
      }
      // Use installed production dependencies only. The test never contacts a registry.
      const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
      assert.deepEqual(Object.keys(pkg.dependencies).sort(), ["effect", "yaml"]);
      const deps = minimal
        ? pkg.dependencies
        : { ...pkg.dependencies, ...pkg.optionalDependencies };
      for (const name of Object.keys(deps)) {
        const dest = join(dir, "node_modules", name);
        mkdirSync(join(dest, ".."), { recursive: true });
        symlinkSync(join(root, "node_modules", name), dest, "dir");
      }
      const build = ["scripts/build.ts", "--" + profile];
      execFileSync(process.execPath, build, { cwd: dir });
      execFileSync(process.execPath, [...build, "--check"], { cwd: dir });
      const manifest = readFileSync(join(dir, ".node-runtime"), "utf8");
      assert.equal(manifest.split("\n")[1], "profile=" + profile);
      if (minimal) assert.doesNotMatch(manifest, /workflow\/board|performance\//);
      assert.doesNotMatch(manifest, /^lark\//m);
      assert.ok(manifest.split("\n").includes("workers/herdr-submit.ts"));
      assert.equal(existsSync(join(dir, "lark")), false);
      const run = (...args: string[]) =>
        execFileSync("node", args, {
          cwd: dir,
          encoding: "utf8",
          env: { PATH: process.env.PATH, HOME: dir },
        });
      for (const path of [
        "workers/job.mjs",
        "workers/delivery.mjs",
        "workflow/checkpoint.mjs",
        "workers/runtime.mjs",
        "score/cli.mjs",
        "bench/cli.mjs",
        ...(minimal ? [] : ["workflow/board.mjs", "performance/cli.mjs"]),
      ]) {
        assert.ok(manifest.split("\n").includes(path), path);
        run(path, "--help");
      }
      assert.deepEqual(JSON.parse(run("workers/job.mjs", "list", "--json")).jobs, []);
      assert.equal(JSON.parse(run("workers/runtime.mjs", "check", "--json")).runtime, "paseo");
      const pi = { enabled: true, provider: "test", model: "pi", tools: ["read", "edit"] };
      const orca = {
        ...pi,
        dedicated: true,
        userDataPath: dir,
        statusExtension: join(dir, "status.ts"),
      };
      mkdirSync(join(dir, ".config/coffee-bean"), { recursive: true });
      writeFileSync(
        join(dir, ".config/coffee-bean/workers.yaml"),
        JSON.stringify({ schemaVersion: 1, backends: { herdr: pi, orca } }),
      );
      for (const name of ["paseo", "herdr", "orca"]) {
        const result = run(
          "workers/runtime.mjs",
          "check",
          "--for",
          "local",
          "--runtime",
          name,
          "--json",
        );
        assert.equal(JSON.parse(result).runtime, name);
      }
      assert.match(run("bench/cli.mjs", "upgrade", "--help"), /upgrade/);
      assert.match(run("workflow/blueprint.mjs", "list", "--json"), /ticket.ready/);

      if (minimal) {
        // Adding Slack and the shared worker must not pull in Lark or reporting.
        cpSync(join(root, "src/plugins"), join(dir, "src/plugins"), { recursive: true });
        const slack = await Bun.build({
          entrypoints: ["slack-main.ts", "delivery-worker-main.ts"].map((name) =>
            join(dir, "src/plugins", name),
          ),
          target: "node",
          packages: "external",
        });
        assert.equal(slack.success, true, slack.logs.join("\n"));
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 15000);
}
