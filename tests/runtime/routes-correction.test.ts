import { test } from "bun:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { resolveRoutes } from "../../packages/core/src/routes/resolve.ts";
import { loadHostSnapshot } from "../../packages/core/src/routes/host.ts";
import { createGrill } from "../../plugins/lark/src/grill-model.ts";

const scripts = resolve(import.meta.dir, "../../skills/intake-task/scripts");
test("coordinator rejects unsupported mode and effort in every layer", () => {
  for (const layer of ["host", "repo", "brief"] as const) {
    for (const id of ["coordinator-short", "coordinator-long"] as const) {
      for (const [field, value, message] of [
        ["mode", "plan", /auto mode/],
        ["mode", "manual", /auto mode/],
        ["effort", "none", /effort/],
      ] as const) {
        const roles = { [id]: { [field]: value } };
        const layers = layer === "host" ? { host: roles } : { [layer]: { routes: roles } };
        assert.throws(() => resolveRoutes(layers), message);
      }
    }
  }
  assert.throws(
    () => resolveRoutes({ repo: { models: { coordinator: { effort: "none" } } } }),
    /effort/,
  );
  assert.equal(
    resolveRoutes({ brief: { routes: { "coordinator-long": { mode: "auto", effort: "low" } } } })[
      "coordinator-long"
    ].route.effort,
    "low",
  );
});

test("grill uses defaults and configured model without reading host", async () => {
  const dir = mkdtempSync(join(tmpdir(), "grill-correction-"));
  const saved = { PATH: process.env.PATH, XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME };
  try {
    const config = join(dir, "caffeine"), policy = join(dir, "policy.json"), capture = join(dir, "args.json");
    mkdirSync(config);
    writeFileSync(join(config, "routes.json"), "{");
    writeFileSync(policy, "{}");
    writeFileSync(join(dir, "pi"), `#!/usr/bin/env node\nrequire('fs').writeFileSync(${JSON.stringify(capture)},JSON.stringify(process.argv.slice(2)));console.log(JSON.stringify({brief:'ready'}));\n`, { mode: 0o700 });
    process.env.PATH = dir + ":" + saved.PATH;
    process.env.XDG_CONFIG_HOME = dir;
    const defaults = resolveRoutes().grill.route;
    const grill = createGrill(policy);
    await grill({ request: "hello" });
    let args = JSON.parse(readFileSync(capture, "utf8"));
    assert.equal(args[args.indexOf("--model") + 1], defaults.model);
    assert.equal(args[args.indexOf("--thinking") + 1], defaults.effort);
    writeFileSync(policy, JSON.stringify({ model: "explicit/model" }));
    const explicit = createGrill(policy);
    await explicit({ request: "hello" });
    args = JSON.parse(readFileSync(capture, "utf8"));
    assert.equal(args[args.indexOf("--model") + 1], "explicit/model");
    assert.equal(args[args.indexOf("--thinking") + 1], defaults.effort);
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(dir, { recursive: true, force: true });
  }
});

test("host rejects invalid UTF-8 before pin and hashes original bytes", () => {
  const dir = mkdtempSync(join(tmpdir(), "host-correction-"));
  try {
    const hostdir = join(dir, "config", "caffeine"),
      path = join(hostdir, "routes.json"),
      repo = join(dir, "repo"),
      pin = join(dir, "routes.json");
    mkdirSync(hostdir, { recursive: true });
    mkdirSync(repo);
    const git = (...args: string[]) =>
      execFileSync(
        "git",
        [
          "-C",
          repo,
          "-c",
          "user.name=Fixture",
          "-c",
          "user.email=fixture@example.invalid",
          "-c",
          "commit.gpgsign=false",
          "-c",
          "core.hooksPath=/dev/null",
          ...args,
        ],
        { encoding: "utf8" },
      ).trim();
    git("init", "-q", "--template=");
    git("commit", "-qm", "fixture", "--allow-empty");
    const base = git("rev-parse", "HEAD");
    const run = () =>
      spawnSync(
        "node",
        [join(scripts, "routes.mjs"), "pin", "--repo", repo, "--base", base, "--out", pin],
        { encoding: "utf8", env: { ...process.env, XDG_CONFIG_HOME: join(dir, "config") } },
      );
    writeFileSync(
      path,
      Buffer.concat([
        Buffer.from('{"schemaVersion":1,"roles":{"review":{"mode":"m'),
        Buffer.from([0xff]),
        Buffer.from('"}}}'),
      ]),
    );
    let result = run();
    assert.equal(result.status, 1);
    assert.ok(result.stderr.includes(path));
    assert.equal(existsSync(pin), false);
    writeFileSync(
      path,
      Buffer.concat([
        Buffer.from([0xef, 0xbb, 0xbf]),
        Buffer.from('{"schemaVersion":1,"roles":{"review":{"mode":"雪"}}}\n', "utf8"),
      ]),
    );
    result = run();
    assert.equal(result.status, 0, result.stderr);
    const hash = execFileSync("shasum", ["-a", "256", path], { encoding: "utf8" }).split(" ")[0];
    assert.equal(JSON.parse(result.stdout).host_file.sha256, hash);
    assert.equal(loadHostSnapshot({ XDG_CONFIG_HOME: join(dir, "config") })?.sha256, hash);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("dispatch rejects explicit malformed fields before creating state", () => {
  const dir = mkdtempSync(join(tmpdir(), "dispatch-correction-"));
  try {
    for (const args of [
      ["--run-length", "long", "--model", ""],
      ["--run-length", "long", "--effort", " high"],
      ["--run-length", "long", "--model", "   "],
      ["--run-length", "short", "--model", "ok", "--effort", "high "],
      ["--model", "", "--effort", "high"],
    ]) {
      const state = join(dir, "state");
      const result = spawnSync(
        "node",
        [
          join(scripts, "dispatch-once.mjs"),
          "--repo",
          "owner/repo",
          "--issue",
          "1",
          "--revision",
          "v1",
          "--route",
          "test",
          "--workspace",
          "w",
          "--state",
          state,
          ...args,
        ],
        { encoding: "utf8" },
      );
      assert.equal(result.status, 1);
      assert.match(result.stderr, /Missing or invalid/);
      assert.equal(existsSync(state), false);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
