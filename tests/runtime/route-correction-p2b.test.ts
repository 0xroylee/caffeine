import { test } from "bun:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { resolveRoutes } from "../../packages/core/src/routes/resolve.ts";

const scripts = resolve(import.meta.dir, "../../skills/intake-task/scripts");
const message = /coordinator does not support a fast setting/;

test("coordinator fast is rejected in every layer while build fast remains valid", () => {
  for (const id of ["coordinator-short", "coordinator-long"] as const) {
    for (const fast of [true, false]) {
      for (const layer of ["host", "repo", "brief", "explicit"] as const) {
        const roles = { [id]: { fast } };
        const input = layer === "host" || layer === "explicit" ? { [layer]: roles } : { [layer]: { routes: roles } };
        assert.throws(() => resolveRoutes(input), message);
      }
    }
  }
  assert.equal(resolveRoutes({ host: { build: { fast: true } } }).build.route.fast, true);
});

test("task route schema declares both provider model dependencies", () => {
  const schema = JSON.parse(readFileSync(resolve(import.meta.dir, "../../skills/intake-task/references/task-settings.schema.json"), "utf8"));
  assert.deepEqual(schema.properties.routes.properties.build.dependentRequired, { provider: ["model"], model: ["provider"] });
});

for (const pinShape of ["phase2", "phase4"]) test(`managed ${pinShape} pin survives host change and coordinator fast fails before launch`, () => {
  const dir = mkdtempSync(join(tmpdir(), "managed-route-"));
  try {
    const repo = join(dir, "repo"), host = join(dir, "config", "caffeine"), bin = join(dir, "bin");
    mkdirSync(repo); mkdirSync(host, { recursive: true }); mkdirSync(bin);
    const git = (...args: string[]) => execFileSync("git", ["-C", repo, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", ...args], { encoding: "utf8" }).trim();
    git("init", "-q", "--template="); git("commit", "-qm", "fixture", "--allow-empty");
    const base = git("rev-parse", "HEAD"), task = join(dir, "task.json"), pin = join(dir, "routes.json"), hostFile = join(host, "routes.json");
    writeFileSync(task, JSON.stringify({ requiredChecks: [] }));
    writeFileSync(join(bin, "paseo"), `#!/bin/sh\nexec node "${resolve(import.meta.dir, "fixtures/dispatch-paseo.ts")}" "$@"\n`, { mode: 0o700 });
    const env = { ...process.env, XDG_CONFIG_HOME: join(dir, "config"), PATH: bin + ":" + process.env.PATH, MOCK_DISPATCH_DIR: dir, MOCK_OUTCOME: "normal" };
    const route = (...args: string[]) => spawnSync("node", [join(scripts, "routes.mjs"), ...args], { encoding: "utf8", env });
    const dispatch = (state: string, ...args: string[]) => spawnSync("node", [join(scripts, "dispatch-once.mjs"), "--repo", "owner/repo", "--issue", "1", "--revision", state, "--route", "test", "--workspace", "w", "--run-length", "long", "--state", join(dir, state), ...args], { encoding: "utf8", env });
    writeFileSync(hostFile, JSON.stringify({ schemaVersion: 1, roles: { "coordinator-long": { fast: true } } }));
    let result = route("ls", "--repo", repo, "--base", base);
    assert.equal(result.status, 1); assert.match(result.stderr, message);
    result = dispatch("fast-host"); assert.equal(result.status, 1); assert.match(result.stderr, message);
    assert.equal(readdirSync(join(dir, "fast-host")).length, 0); assert.equal(existsSync(join(dir, "launches")), false);
    const forged = resolveRoutes(); forged["coordinator-short"].route.fast = true;
    writeFileSync(pin, JSON.stringify({ routes: forged }));
    result = dispatch("fast-pin", "--route-pin", pin); assert.equal(result.status, 1); assert.match(result.stderr, message);
    assert.equal(readdirSync(join(dir, "fast-pin")).length, 0); assert.equal(existsSync(join(dir, "launches")), false);
    rmSync(pin);
    writeFileSync(hostFile, JSON.stringify({ schemaVersion: 1, roles: { "coordinator-long": { effort: "medium" } } }));
    result = route("pin", "--repo", repo, "--base", base, "--task", task, "--out", pin);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(route("pin", "--repo", repo, "--base", base, "--task", task, "--out", pin).status, 0);
    if (pinShape === "phase2") {
      const old = JSON.parse(readFileSync(pin, "utf8"));
      for (const role of Object.values(old.routes) as any[]) { delete role.candidates; delete role.effortDowngrade; }
      writeFileSync(pin, JSON.stringify(old));
    }
    assert.equal(Array.isArray(JSON.parse(readFileSync(pin, "utf8")).routes["coordinator-long"].candidates), pinShape === "phase4");
    writeFileSync(hostFile, "{");
    result = dispatch("managed", "--route-pin", pin); assert.equal(result.status, 0, result.stderr);
    const agent = readdirSync(dir).find((name) => name.endsWith(".agent"))!;
    assert.equal(JSON.parse(readFileSync(join(dir, agent), "utf8")).effort, "medium");
    assert.equal(readFileSync(join(dir, "launches"), "utf8").trim().split("\n").length, 1);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
