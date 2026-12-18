import { test } from "bun:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { resolveRoutes } from "../../packages/core/src/routes/resolve.ts";
const cli = resolve(import.meta.dir, "../../skills/intake-task/scripts/routes.mjs");
test("fallback replacement and billing validation", () => {
  const route = { provider: "claude", model: "a" };
  assert.equal(
    resolveRoutes({
      host: { build: { fallback: [route] } },
      brief: { routes: { build: { fallback: [] } } },
    }).build.candidates?.length,
    1,
  );
  for (const layer of [
    { host: { "coordinator-short": { fallback: [route] } } },
    { brief: { routes: { grill: { fallback: [route] } } } },
    { repo: { routes: { build: { billing: "subscription" } } } },
  ])
    assert.throws(() => resolveRoutes(layer as any));
});
test("catalog failure, legacy pins, downgrade and verify selected route", () => {
  const dir = mkdtempSync(join(tmpdir(), "fallback-more-"));
  try {
    const bin = join(dir, "bin");
    mkdirSync(bin);
    const script = join(bin, "paseo");
    const catalog = (body: string) =>
      writeFileSync(script, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
    const pin = join(dir, "routes.json"),
      log = join(dir, "route-events.jsonl"),
      routes = resolveRoutes();
    const primary = { provider: "codex", model: "primary", effort: "high" } as const,
      fallback = { provider: "claude", model: "fallback", effort: "high" } as const;
    routes.build = { ...routes.build, route: primary };
    writeFileSync(pin, JSON.stringify({ routes }));
    const run = (...args: string[]) =>
      spawnSync("node", [cli, ...args], {
        encoding: "utf8",
        env: {
          ...process.env,
          HOME: dir,
          XDG_CONFIG_HOME: join(dir, "config"),
          XDG_DATA_HOME: join(dir, "data"),
          PATH: `${bin}:${process.env.PATH}`,
        },
      });
    const pick = (...args: string[]) => run("pick", "--pin", pin, "--role", "build", ...args);
    catalog("exit 1");
    assert.equal(pick().status, 2);
    assert.throws(() => readFileSync(log));
    mkdirSync(join(dir, ".paseo/agents/a"), { recursive: true });
    writeFileSync(
      join(dir, ".paseo/agents/a/a.json"),
      JSON.stringify({ runtimeInfo: { provider: "codex", sessionId: "s" } }),
    );
    mkdirSync(join(dir, ".codex/sessions"), { recursive: true });
    writeFileSync(
      join(dir, ".codex/sessions/rollout-s.jsonl"),
      [
        JSON.stringify({
          type: "turn_context",
          payload: { turn_id: "t", model: "primary", effort: "high" },
        }),
        JSON.stringify({
          type: "event_msg",
          payload: { type: "task_complete", turn_id: "t", last_agent_message: "READY x" },
        }),
      ].join("\n") + "\n",
    );
    assert.equal(
      run("verify", "--pin", pin, "--role", "build", "--agent", "a", "--token", "x").status,
      0,
    );
    rmSync(log);
    catalog(
      `if [ "$2" = diagnostic ]; then echo '{"available":true}'; else echo '{"models":[{"id":"primary","thinkingOptionIds":["high"]},{"id":"fallback","thinkingOptionIds":["medium","default"]}]}'; fi`,
    );
    assert.equal(run("ls", "--pin", pin).status, 0);
    assert.equal(pick().status, 0);
    routes.build = {
      ...routes.build,
      candidates: [
        { route: primary, billing: "subscription" },
        { route: fallback, billing: "subscription" },
      ],
    };
    writeFileSync(pin, JSON.stringify({ routes }));
    rmSync(join(dir, ".paseo/agents/a/a.json"));
    assert.equal(
      run("verify", "--pin", pin, "--role", "build", "--agent", "a", "--token", "x").status,
      2,
    );
    assert.equal(
      pick("--failed", "--failed-kind", "provider-error", "--reason", "quota").status,
      6,
    );
    routes.build.effortDowngrade = true;
    writeFileSync(pin, JSON.stringify({ routes }));
    rmSync(log);
    assert.equal(pick().status, 0);
    assert.equal(
      pick("--failed", "--failed-kind", "provider-error", "--reason", "quota").status,
      0,
    );
    assert.ok(readFileSync(log, "utf8").includes('"kind":"downgrade"'));
    mkdirSync(join(dir, ".paseo/agents/a"), { recursive: true });
    writeFileSync(
      join(dir, ".paseo/agents/a/a.json"),
      JSON.stringify({ runtimeInfo: { provider: "claude", sessionId: "s" } }),
    );
    mkdirSync(join(dir, ".claude/projects/x"), { recursive: true });
    writeFileSync(
      join(dir, ".claude/projects/x/s.jsonl"),
      [
        JSON.stringify({
          type: "assistant",
          requestRef: "r",
          message: { model: "fallback", content: [{ type: "text", text: "READY x" }] },
        }),
        JSON.stringify({
          type: "api-request",
          id: "r",
          params: { output_config: { effort: "medium" } },
        }),
      ].join("\n") + "\n",
    );
    assert.equal(
      run("verify", "--pin", pin, "--role", "build", "--agent", "a", "--token", "x").status,
      0,
    );
    writeFileSync(
      join(dir, ".paseo/agents/a/a.json"),
      JSON.stringify({ runtimeInfo: { provider: "codex", sessionId: "s" } }),
    );
    assert.equal(
      run("verify", "--pin", pin, "--role", "build", "--agent", "a", "--token", "x").status,
      4,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
test("every layer rejects billing and non-worker fallback", () => {
  const route = { provider: "claude", model: "x" };
  for (const role of ["coordinator-short", "coordinator-long", "grill"])
    for (const source of ["host", "repo", "brief"]) {
      const roles = { [role]: { fallback: [route] } };
      const layers = source === "host" ? { host: roles } : { [source]: { routes: roles } };
      assert.throws(() => resolveRoutes(layers as any), `${source} ${role}`);
    }
  for (const source of ["host", "repo", "brief"]) {
    const roles = { build: { billing: "subscription" } };
    const layers = source === "host" ? { host: roles } : { [source]: { routes: roles } };
    assert.throws(() => resolveRoutes(layers as any), source);
  }
});
test("unavailable subscription primary selects same-billing fallback", () => {
  const dir = mkdtempSync(join(tmpdir(), "fallback-unavailable-"));
  try {
    const bin = join(dir, "bin"),
      pin = join(dir, "routes.json");
    mkdirSync(bin);
    writeFileSync(
      join(bin, "paseo"),
      `#!/bin/sh\nif [ "$2" = diagnostic ]; then if [ "$3" = codex ]; then echo '{"available":false}'; else echo '{"available":true}'; fi; else echo '{"models":[{"id":"backup","thinkingOptionIds":["high"]}]}'; fi\n`,
      { mode: 0o755 },
    );
    const routes = resolveRoutes(),
      primary = { provider: "codex", model: "primary", effort: "high" } as const,
      backup = { provider: "claude", model: "backup", effort: "high" } as const;
    routes.build = {
      ...routes.build,
      route: primary,
      candidates: [
        { route: primary, billing: "subscription" },
        { route: backup, billing: "subscription" },
      ],
    };
    writeFileSync(pin, JSON.stringify({ routes }));
    const r = spawnSync("node", [cli, "pick", "--pin", pin, "--role", "build", "--json"], {
      encoding: "utf8",
      env: { ...process.env, HOME: dir, PATH: `${bin}:${process.env.PATH}` },
    });
    assert.equal(r.status, 0);
    assert.equal(JSON.parse(r.stdout).roles.build.candidate, 1);
    const events = readFileSync(join(dir, "route-events.jsonl"), "utf8");
    assert.match(events, /provider-unavailable/);
    assert.match(events, /"kind":"selected"/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
