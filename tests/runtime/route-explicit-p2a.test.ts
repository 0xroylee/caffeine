import { test } from "bun:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { checkRoutes } from "../../packages/core/src/routes/catalog.ts";
import { resolveRoutes } from "../../packages/core/src/routes/resolve.ts";

test("fresh dispatch rejects invalid coordinator effort before claim or launch", () => {
  const dir = mkdtempSync(join(tmpdir(), "explicit-p2a-"));
  try {
    const bin = join(dir, "bin"), calls = join(dir, "calls");
    mkdirSync(bin);
    writeFileSync(join(bin, "paseo"), `#!/bin/sh\necho "$@" >> '${calls}'\n`, { mode: 0o755 });
    for (const [i, args] of [
      ["--run-length", "long", "--model", "claude-opus-5-5", "--effort", "none"],
      ["--run-length", "long", "--effort", "ultra"],
      ["--model", "X", "--effort", "none"],
    ].entries()) {
      const state = join(dir, `state-${i}`);
      const result = spawnSync("node", [resolve(import.meta.dir, "../../skills/intake-task/scripts/dispatch-once.mjs"),
        "--repo", "owner/repo", "--issue", "1", "--revision", "v1", "--route", "test", "--workspace", "w", "--state", state, ...args],
        { encoding: "utf8", env: { ...process.env, PATH: bin + ":" + process.env.PATH, XDG_CONFIG_HOME: join(dir, "config") } });
      assert.equal(result.status, 1, result.stderr);
      assert.match(result.stderr, /effort/i);
      assert.equal(existsSync(state) && readdirSync(state).some((name) => name.endsWith(".json")), false);
      assert.equal(existsSync(calls), false);
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("unpinned dispatch fails closed and pinned dispatch validates coordinator policy", () => {
  const dir = mkdtempSync(join(tmpdir(), "dispatch-pin-policy-"));
  try {
    const host = join(dir, "config", "caffeine");
    mkdirSync(host, { recursive: true });
    writeFileSync(join(host, "routes.json"), "{");
    const pin = join(dir, "pin.json");
    const routes = resolveRoutes();
    const run = (extra: string[], state: string) => spawnSync("node", [
      resolve(import.meta.dir, "../../skills/intake-task/scripts/dispatch-once.mjs"),
      "--repo", "owner/repo", "--issue", "1", "--revision", "v1", "--route", "test",
      "--workspace", "w", "--run-length", "long", "--state", join(dir, state), ...extra,
    ], { encoding: "utf8", env: { ...process.env, XDG_CONFIG_HOME: join(dir, "config") } });
    const unpinned = run([], "unpinned");
    assert.equal(unpinned.status, 1);
    assert.match(unpinned.stderr, /Invalid host routes/);
    for (const [i, override] of [{ effort: "none" }, { mode: "manual" }, { provider: "pi", model: "x" }].entries()) {
      writeFileSync(pin, JSON.stringify({ routes: { ...routes, "coordinator-long": { route: { ...routes["coordinator-long"].route, ...override } } } }));
      const result = run(["--route-pin", pin], `pinned-${i}`);
      assert.equal(result.status, 1);
      assert.match(result.stderr, /coordinator/i);
      assert.equal(readdirSync(join(dir, `pinned-${i}`)).length, 0);
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("explicit coordinator settings win and use the shared policy", () => {
  const id = "coordinator-long";
  const route = resolveRoutes({ host: { [id]: { effort: "low" } }, explicit: { [id]: { model: "custom", effort: "high" } } })[id];
  assert.equal(route.route.model, "custom");
  assert.equal(route.route.effort, "high");
  assert.equal(route.sources.model, "explicit");
  assert.equal(route.sources.effort, "explicit");
  for (const override of [{ effort: "none" }, { effort: "ultra" }, { mode: "manual" }, { provider: "pi", model: "x" }]) {
    assert.throws(() => resolveRoutes({ explicit: { [id]: override } } as any));
  }
});


test("catalog check rejects coordinator none even if catalog lists it", () => {
  const routes = resolveRoutes();
  routes["coordinator-long"].route.effort = "none";
  routes.build.route.effort = "none";
  const result = checkRoutes(routes, (args) => args[1] === "diagnostic" ? { available: true } :
    { models: Object.values(routes).map(({ route }) => ({ id: route.model, thinkingOptionIds: ["none", route.effort] })) });
  assert.equal(result["coordinator-long"], "effort-unsupported");
  assert.equal(result.build, "ok");
  (routes["coordinator-long"].route as { effort: string }).effort = "ultra";
  const ultra = checkRoutes(routes, (args) => args[1] === "diagnostic" ? { available: true } :
    { models: [{ id: routes["coordinator-long"].route.model, thinkingOptionIds: ["ultra"] }] });
  assert.equal(ultra["coordinator-long"], "effort-unsupported");
});
