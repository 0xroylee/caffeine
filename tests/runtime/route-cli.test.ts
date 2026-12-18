import { test } from "bun:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { billingFor, resolveRoutes } from "../../packages/core/src/routes/resolve.ts";
import { checkRoutes } from "../../packages/core/src/routes/catalog.ts";
const cli = resolve(import.meta.dir, "../../skills/intake-task/scripts/routes.mjs");
test("CLI layers, pins, and validates routes", () => {
  const dir = mkdtempSync(join(tmpdir(), "routes-test-"));
  try {
    const repo = join(dir, "repo"),
      config = join(repo, ".caffeine"),
      host = join(dir, "host", "caffeine"),
      pin = join(dir, "routes.json"),
      task = join(dir, "task.json");
    mkdirSync(config, { recursive: true });
    mkdirSync(host, { recursive: true });
    const git = (...args: string[]) =>
      execFileSync(
        "git",
        [
          "-C",
          repo,
          "-c",
          "user.name=Test",
          "-c",
          "user.email=test@example.invalid",
          "-c",
          "commit.gpgsign=false",
          "-c",
          "core.hooksPath=/dev/null",
          ...args,
        ],
        { encoding: "utf8" },
      ).trim();
    git("init", "-q", "--template=");
    const commit = (value: any) => {
      writeFileSync(join(config, "factory.yaml"), 'schemaVersion: "0.1"\nname: fixture\nrepositories: []\nworkerDefaults: {model: auto}\n');
      const workers = join(config, "workers");
      rmSync(workers, {recursive: true, force: true});
      const routes = value.routes ?? {};
      for (const role of new Set(["coordinator-long", ...Object.keys(routes)])) {
        const dir = join(workers, role); mkdirSync(dir, {recursive: true});
        const item = routes[role] ?? {};
        const harness = Object.fromEntries(Object.entries({type: item.provider, model: item.model, reasoningLevel: item.effort}).filter(([,v]) => v !== undefined));
        const front = {...(role === "coordinator-long" ? {workerRole: "foreman"} : {}), ...(Object.keys(harness).length ? {harness} : {})};
        writeFileSync(join(dir, "worker.md"), `---\n${JSON.stringify(front)}\n---\n`);
      }
      git("add", "-A");
      git("commit", "-qm", "test", "--allow-empty");
      return git("rev-parse", "HEAD");
    };
    const run = (...args: string[]) =>
      spawnSync("node", [cli, ...args], {
        encoding: "utf8",
        env: { ...process.env, XDG_CONFIG_HOME: join(dir, "host") },
      });
    let base = commit({
      schemaVersion: 2,
      routes: {
        build: { provider: "opencode", model: "opencode-go/deepseek-v4-pro", effort: "high" },
      },
    });
    writeFileSync(
      join(host, "routes.json"),
      JSON.stringify({ schemaVersion: 1, roles: { review: { effort: "xhigh" } } }),
    );
    let res = run("ls", "--repo", repo, "--base", base, "--json");
    assert.equal(res.status, 0, res.stderr);
    const table = JSON.parse(res.stdout);
    assert.deepEqual(table.build.route, {
      provider: "opencode",
      model: "opencode-go/deepseek-v4-pro",
      effort: "high",
    });
    assert.deepEqual(table.build.sources, { provider: "repo", model: "repo", effort: "repo" });
    assert.equal(table.review.route.model, "openai-codex/gpt-6.2-sol");
    assert.equal(table.review.sources.effort, "host");
    assert.equal(table.review.route.effort, "xhigh");
    const geminiBase = commit({ routes: { build: { provider: "gemini", model: "g-1" } } });
    const gemini = run("ls", "--repo", repo, "--base", geminiBase, "--json");
    assert.equal(gemini.status, 0, gemini.stderr);
    const geminiBuild = JSON.parse(gemini.stdout).build;
    assert.equal(geminiBuild.route.provider, "gemini");
    assert.equal(geminiBuild.route.model, "g-1");
    assert.equal(geminiBuild.sources.provider, "repo");
    assert.equal(geminiBuild.sources.model, "repo");
    const modelOnlyBase = commit({ routes: { build: { model: "alternate" } } });
    const modelOnly = run("ls", "--repo", repo, "--base", modelOnlyBase, "--json");
    assert.equal(modelOnly.status, 0, modelOnly.stderr);
    const partial = JSON.parse(modelOnly.stdout).build;
    assert.equal(partial.route.model, "alternate");
    assert.equal(partial.route.provider, resolveRoutes().build.route.provider);
    assert.equal(partial.sources.model, "repo");
    assert.equal(partial.sources.provider, "default");
    writeFileSync(task, JSON.stringify({ requiredChecks: [], routes: { build: { model: "task-only" } } }));
    assert.equal(run("ls", "--repo", repo, "--base", modelOnlyBase, "--task", task).status, 1);
    writeFileSync(join(host, "routes.json"), JSON.stringify({schemaVersion: 1, roles: {build: {model: "host-only"}}}));
    assert.equal(run("ls", "--repo", repo, "--base", modelOnlyBase).status, 1);
    writeFileSync(join(host, "routes.json"), JSON.stringify({ schemaVersion: 1, roles: { review: { effort: "xhigh" } } }));
    const bin = join(dir, "bin");
    mkdirSync(bin);
    writeFileSync(
      join(bin, "paseo"),
      `#!/bin/sh
if [ "$2" = diagnostic ]; then echo '{"available":true}'; else echo '[{"id":"opencode-go/deepseek-v4-pro","thinkingOptionIds":[],"thinkingOptions":"none"}]' ; fi
`,
      { mode: 0o700 },
    );
    const checked = spawnSync(
      "node",
      [cli, "ls", "--repo", repo, "--base", base, "--json", "--check"],
      {
        encoding: "utf8",
        env: {
          ...process.env,
          XDG_CONFIG_HOME: join(dir, "host"),
          PATH: bin + ":" + process.env.PATH,
        },
      },
    );
    assert.equal(checked.status, 3);
    assert.equal(JSON.parse(checked.stdout).build.status, "effort-unsupported");
    writeFileSync(
      task,
      JSON.stringify({ requiredChecks: [], routes: { review: { effort: "none" } } }),
    );
    res = run("pin", "--repo", repo, "--base", base, "--task", task, "--out", pin);
    assert.equal(res.status, 0, res.stderr);
    const snapshot = JSON.parse(res.stdout);
    assert.equal(snapshot.routes.review.sources.effort, "brief");
    assert.equal(snapshot.host_file.path, join(host, "routes.json"));
    assert.match(snapshot.host_file.sha256, /^[0-9a-f]{64}$/);
    assert.equal(
      run("pin", "--repo", repo, "--base", base, "--task", task, "--out", pin).status,
      0,
    );
    writeFileSync(
      join(host, "routes.json"),
      JSON.stringify({ schemaVersion: 1, roles: { review: { effort: "low" } } }),
    );
    assert.equal(JSON.parse(run("ls", "--pin", pin, "--json").stdout).review.route.effort, "none");
    const conflict = run("pin", "--repo", repo, "--base", base, "--task", task, "--out", pin);
    assert.equal(conflict.status, 1);
    assert.match(conflict.stderr, /different run configuration is already pinned/);
    base = commit({ schemaVersion: 2, routes: { build: { provider: "codex" } } });
    res = run("ls", "--repo", repo, "--base", base);
    assert.equal(res.status, 1);
    assert.match(res.stderr, /set harness.type and harness.model together/);
    const badPin = join(dir, "bad-routes.json");
    assert.equal(run("pin", "--repo", repo, "--base", base, "--out", badPin).status, 1);
    assert.equal(existsSync(badPin), false);
    base = commit({
      schemaVersion: 2,
      routes: { "coordinator-long": { provider: "opencode", model: "x" } },
    });
    res = run("ls", "--repo", repo, "--base", base);
    assert.equal(res.status, 1);
    assert.match(res.stderr, /coordinator stays on Claude/);
    base = commit({ schemaVersion: 2, routes: {} });
    writeFileSync(join(host, "routes.json"), "{");
    res = run("ls", "--repo", repo, "--base", base);
    assert.equal(res.status, 1);
    assert.match(res.stderr, /routes.json/);
    const legacyPin = join(dir, "legacy-v1.json");
    const { settings_tree: _tree, ...legacy } = snapshot;
    writeFileSync(legacyPin, JSON.stringify({ ...legacy, schemaVersion: 1, config_blob: "e".repeat(40) }));
    const legacyView = run("ls", "--pin", legacyPin, "--repo", join(dir, "missing"), "--json");
    assert.equal(legacyView.status, 0, legacyView.stderr);
    assert.equal(JSON.parse(legacyView.stdout).review.route.effort, "none");
    const pinnedAfterCorruption = run("ls", "--pin", pin, "--json");
    assert.equal(pinnedAfterCorruption.status, 0, pinnedAfterCorruption.stderr);
    assert.equal(JSON.parse(pinnedAfterCorruption.stdout).review.route.effort, "none");
    writeFileSync(
      join(host, "routes.json"),
      JSON.stringify({
        schemaVersion: 1,
        roles: { "coordinator-long": { provider: "opencode", model: "bad" } },
      }),
    );
    res = run("ls", "--repo", repo, "--base", base);
    assert.equal(res.status, 1);
    assert.match(res.stderr, /routes.json.*coordinator stays on Claude/);
    writeFileSync(join(host, "routes.json"), JSON.stringify({ schemaVersion: 1, roles: { grill: { effort: "low" } } }));
    res = run("ls", "--repo", repo, "--base", base);
    assert.equal(res.status, 1);
    assert.ok(res.stderr.includes(join(host, "routes.json")));
    assert.match(res.stderr, /grill is not a host setting/);
    rmSync(join(host, "routes.json"));
    writeFileSync(task, JSON.stringify({ requiredChecks: [], routes: { grill: { effort: "low" } } }));
    res = run("ls", "--repo", repo, "--base", base, "--task", task);
    assert.equal(res.status, 1);
    base = commit({ schemaVersion: 2, routes: { grill: { effort: "low" } } });
    res = run("ls", "--repo", repo, "--base", base);
    assert.equal(res.status, 1);
    base = commit({ schemaVersion: 2, routes: {} });
    res = run("ls", "--repo", repo, "--base", base, "--json");
    assert.equal(res.status, 0, res.stderr);
    assert.deepEqual(JSON.parse(res.stdout), resolveRoutes());
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
test("catalog identifies missing providers and unsupported effort through the adapter", () => {
  const routes = resolveRoutes({
    repo: {
      routes: {
        build: { provider: "opencode", model: "glm", effort: "high" },
        review: { provider: "unknown", model: "x" },
      },
    },
  });
  const result = checkRoutes(routes, (args) => {
    if (args[2] === "unknown") throw new Error("missing");
    if (args[1] === "diagnostic") return { available: true };
    return { models: [{ id: "glm", thinkingOptions: [] }] };
  });
  assert.equal(result.build, "effort-unsupported");
  assert.equal(result.review, "provider-unavailable");
});
test("Astra alternatives use subscription routes and preserve explicit speed and effort", () => {
  const defaults = JSON.parse(
    readFileSync(
      resolve(import.meta.dir, "../../skills/intake-task/references/routes.default.json"),
      "utf8",
    ),
  );
  const planner = defaults.roles["plan-specialist"].alternatives[0].route;
  const [review, complex] = defaults.roles.review.alternatives;
  const debug = defaults.roles.build.alternatives.find(
    (entry: { route: { provider: string } }) => entry.route.provider === "codex",
  )?.route;
  const pi = { provider: "pi", model: "openai-codex/gpt-6.3-astra", effort: "high" } as const;
  assert.deepEqual(planner, pi);
  assert.deepEqual(review.route, pi);
  assert.equal(complex.effort, "xhigh");
  assert.equal(complex.route, undefined);
  assert.deepEqual(debug, {
    provider: "codex",
    model: "gpt-6.3-astra",
    effort: "high" as const,
    mode: "auto-review",
    fast: false,
  });
  const routes = resolveRoutes({
    repo: { routes: { review: review.route } },
    brief: {
      routes: { "plan-specialist": planner, build: debug, review: { effort: complex.effort } },
    },
  });
  assert.deepEqual(routes["plan-specialist"].route, pi);
  assert.deepEqual(routes.review.route, { ...pi, effort: "xhigh" });
  assert.deepEqual(routes.build.route, debug);
  assert.equal(billingFor(routes.review.route), "subscription");
  assert.equal(billingFor(routes.build.route), "subscription");
});

test("dispatch pins host coordinator effort across host changes", () => {
  const dir = mkdtempSync(join(tmpdir(), "route-dispatch-"));
  try {
    const bin = join(dir, "bin"),
      host = join(dir, "config", "caffeine"),
      state = join(dir, "state");
    mkdirSync(bin);
    mkdirSync(host, { recursive: true });
    const fixture = resolve(import.meta.dir, "fixtures/dispatch-paseo.ts");
    writeFileSync(join(bin, "paseo"), `#!/bin/sh\nexec node "${fixture}" "$@"\n`, { mode: 0o700 });
    const hostFile = join(host, "routes.json");
    const set = (effort: string) =>
      writeFileSync(
        hostFile,
        JSON.stringify({ schemaVersion: 1, roles: { "coordinator-long": { effort } } }),
      );
    const args = [
      resolve(import.meta.dir, "../../skills/intake-task/scripts/dispatch-once.mjs"),
      "--repo",
      "fixture/product",
      "--issue",
      "17",
      "--revision",
      "v1",
      "--route",
      "implementation-to-pr",
      "--workspace",
      "fixture-workspace",
      "--run-length",
      "long",
      "--state",
      state,
    ];
    const run = () =>
      spawnSync("node", args, {
        encoding: "utf8",
        env: {
          ...process.env,
          XDG_CONFIG_HOME: join(dir, "config"),
          MOCK_DISPATCH_DIR: dir,
          MOCK_OUTCOME: "normal",
          PATH: bin + ":" + process.env.PATH,
        },
      });
    set("medium");
    let result = run();
    assert.equal(result.status, 0, result.stderr);
    const first = JSON.parse(result.stdout);
    const claimFile = readdirSync(state).find((name) => /^[0-9a-f]{64}\.json$/.test(name))!;
    assert.equal(JSON.parse(readFileSync(join(state, claimFile), "utf8")).effort, "medium");
    set("low");
    result = run();
    assert.equal(result.status, 0, result.stderr);
    assert.equal(JSON.parse(result.stdout).runId, first.runId);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("brief effort wins over repo and host without disturbing other fields", () => {
  const review = resolveRoutes({
    host: { review: { effort: "low" } },
    repo: { routes: { review: { effort: "medium" } } },
    brief: { routes: { review: { effort: "xhigh" } } },
  }).review;
  assert.equal(review.route.effort, "xhigh");
  assert.equal(review.sources.effort, "brief");
  assert.equal(review.sources.model, "default");
});
