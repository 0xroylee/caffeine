import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "bun:test";
import { nativeFixture } from "./native-harness-fixture.ts";
import { runtimeTools } from "../fixtures/runtime-tools.ts";
import { checkAcceptance } from "@caffeine/core/intake-task/checkpoint-review";
import { readPrHandoff } from "@caffeine/delivery/host-publication";
import { createPaseoDelivery } from "@caffeine/messaging/paseo-delivery";

const caffeine = join(import.meta.dirname, "../../../scripts/caffeine");

const runtimeCli = join(import.meta.dirname, "../../../runtime/workers/runtime.mjs");

test("runtime list shows coordinator support for the matching adapter", () => {
  const home = mkdtempSync(join(tmpdir(), "caffeine-runtime-capabilities-"));
  try {
    runtimeTools(home, ["paseo", "herdr", "orca"]);
    const result = spawnSync(caffeine, ["runtime", "list", "--json"], {
      env: { HOME: home, XDG_CONFIG_HOME: home, PATH: home + ":" + process.env.PATH },
      encoding: "utf8",
    });
    assert.equal(result.status, 0, result.stderr);
    const { runtimes } = JSON.parse(result.stdout);
    assert.deepEqual(runtimes.filter((item: { operations: string[] }) =>
      item.operations.includes("coordinator"),
    ).map((item: { runtime: string }) => item.runtime), ["paseo"]);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
test("host PR handoff directs fork pull requests to Paseo", () => {
  const checkout = mkdtempSync(join(tmpdir(), "caffeine-fork-handoff-"));
  try {
    const git = (...args: string[]) => execFileSync("/usr/bin/git", args, { cwd: checkout });
    git("init", "-q", "--template=");
    git("remote", "add", "origin", "https://github.com/dev/native.git");
    const handoff = join(checkout, "handoff.json");
    const target = { repo: "org/native", issueUrl: "https://github.com/org/native/issues/42", base: "main" };
    writeFileSync(handoff, JSON.stringify({ ...target, permissions: { commit: true, push: true, publish: true } }));
    assert.throws(() => readPrHandoff(handoff, checkout, false), {
      message: "The PR handoff repository does not match the checkout's push remote. Controller delivery requires a same-repository PR. Use a managed Paseo coordinator for a fork.",
    });
    git("remote", "set-url", "origin", "https://github.com/org/native.git");
    assert.deepEqual(readPrHandoff(handoff, checkout, false), target);
  } finally {
    rmSync(checkout, { recursive: true, force: true });
  }
});

test("one delivery command switches from Paseo to Orca with trusted host checks", () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "caffeine-runtime-switch-")));
  const repo = join(home, "project"), state = join(home, "state");
  const config = join(home, "workers.yaml"), task = join(home, "task.json");
  const tools = join(home, "bin");
  runtimeTools(tools, ["paseo", "orca"]);
  const path = `${tools}:${process.env.PATH}`;
  const brief = join(home, "brief"), checks = join(home, "checks.json");
  const commands = { test: ["node", "--test"] };
  const orca = {
    enabled: true, dedicated: true, userDataPath: home, statusExtension: join(home, "status.ts"),
    provider: "test", model: "fixture", tools: ["read", "edit"], thinking: "minimal",
  };
  const configure = (checksFile?: string, thinking = "minimal") =>
    writeFileSync(config, JSON.stringify({schemaVersion: 1, backends: {orca: {...orca, checksFile, thinking}}}));
  const start = (name: string, ...args: string[]) => {
    const result = spawnSync(caffeine, ["blueprint", "run", "delivery", "--repo", repo,
      "--task", task, "--brief", brief, "--run", join(home, name), "--json", ...args], {
      cwd: repo, encoding: "utf8", env: { HOME: home, XDG_CONFIG_HOME: join(home, "config"), PATH: path,
        CAFFEINE_WORKER_CONFIG: config, CAFFEINE_WORKER_STATE: state },
    });
    return JSON.parse(result.stdout);
  };
  try {
    mkdirSync(repo);
    writeFileSync(brief, "Fix retry delay");
    writeFileSync(checks, JSON.stringify(commands));
    writeFileSync(join(repo, "untrusted.json"), JSON.stringify(commands));
    const git = (...args: string[]) => execFileSync("git", args, {cwd: repo});
    git("init", "-q");
    git("add", ".");
    git("-c", "user.name=test", "-c", "user.email=test@example.org", "-c", "commit.gpgsign=false", "commit", "-qm", "fixture");
    configure(checks);
    const request = {runtime: "paseo", requiredChecks: ["test"]};
    writeFileSync(task, JSON.stringify(request));
    assert.equal(start("paseo", "--coordination", "agent").runtime, "paseo");
    const link = spawnSync(caffeine, ["runtime", "link", "orca"], {
      cwd: repo, env: { HOME: home, XDG_CONFIG_HOME: join(home, "config"), PATH: path }, encoding: "utf8",
    });
    assert.equal(link.status, 0, link.stderr);
    writeFileSync(task, JSON.stringify({requiredChecks: request.requiredChecks}));
    // The isolated process has no ORCA_USER_DATA_PATH. Stop before any terminal launch.
    for (const name of ["one", "two"]) {
      assert.match(start(name).error, /ORCA_USER_DATA_PATH/);
    }
    const slots = new Set<string>();
    for (const path of readdirSync(state).filter((file) => /^delivery-.*\.sqlite$/.test(file))) {
      const db = new DatabaseSync(join(state, path), { readOnly: true });
      try {
        const record = JSON.parse(String(db.prepare("SELECT data FROM delivery").get()!.data));
        assert.equal(record.settings.coordination, "controller");
        assert.equal(record.workflow.coordination, "controller");
        assert.equal(record.profile.thinking, "minimal");
        assert.deepEqual(record.checks, commands);
        slots.add(record.panes.implementer);
        slots.add(record.panes.reviewer);
      } finally { db.close(); }
    }
    assert.equal(slots.size, 4);
    assert.match(start("partial", "--implementer-pane", "build").error, /distinct/);
    assert.match(start("duplicate", "--implementer-pane", "x", "--reviewer-pane", "x").error, /distinct/);
    writeFileSync(checks, JSON.stringify({other: ["node", "--test"]}));
    assert.match(start("mismatch").error, /required check/);
    writeFileSync(checks, JSON.stringify(commands));
    configure();
    assert.match(start("missing").error, /checksFile/);
    configure("checks.json");
    assert.match(start("relative").error, /absolute/);
    const alias = join(home, "alias");
    symlinkSync(join(repo, "untrusted.json"), alias);
    configure(alias);
    assert.match(start("inside").error, /outside the checkout/);
    assert.match(start("override", "--checks", checks, "--implementer-pane", "a", "--reviewer-pane", "b").error, /ORCA_USER_DATA_PATH/);
    configure(checks, "unknown");
    assert.match(start("invalid").error, /thinking/);
    for (const name of ["partial", "duplicate", "mismatch", "missing", "relative", "inside", "invalid"])
      assert.equal(existsSync(join(home, name)), false);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test("fresh local and PR capability checks follow task, repo and linked runtime precedence while old pins retain Paseo", () => {
  const home = mkdtempSync(join(tmpdir(), "caffeine-runtime-precedence-"));
  try {
    const repo = join(home, "project"), settings = join(repo, ".caffeine");
    const task = join(home, "task.json"), pin = join(home, "pin.json"), workers = join(home, "workers.yaml");
    mkdirSync(settings, { recursive: true });
    const factory = `schemaVersion: "0.1"
name: fixture
repositories: []
workerDefaults: {model: auto}
`;
    const tools = join(home, "bin");
    runtimeTools(tools, ["paseo"]);
    const git = (...args: string[]) => execFileSync("git", ["-C", repo, ...args], {
      env: { HOME: home, PATH: process.env.PATH }, stdio: "pipe",
    });
    git("init", "-q", "--template=");
    const commit = (runtime?: string, target?: "local" | "pr") => {
      const policy = target ? { workflowPolicy: { delivery: { target } } } : {};
      const extension = { ...(runtime ? { runtime } : {}), ...policy };
      writeFileSync(join(settings, "factory.yaml"), factory + `x-caffeine: ${JSON.stringify(extension)}\n`);
      for (const role of ["coordinator-long", "build", "plan", "review"]) {
        const dir = join(settings, "workers", role);
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, "worker.md"), role === "coordinator-long" ? "---\nworkerRole: foreman\n---\n" : "---\n---\n");
      }
      git("add", ".");
      git("-c", "user.name=test", "-c", "user.email=test@example.org", "-c", "commit.gpgsign=false", "commit", "-qm", "fixture");
    };
    const run = (...args: string[]) => {
      const result = spawnSync(caffeine, ["runtime", ...args, "--json"], {
        cwd: repo, encoding: "utf8",
        env: { HOME: home, XDG_CONFIG_HOME: join(home, "config"), PATH: `${tools}:${process.env.PATH}`, CAFFEINE_WORKER_CONFIG: workers },
      });
      return { status: result.status, output: JSON.parse(result.stdout) };
    };
    const local = (...args: string[]) => run("check", "--for", "local", "--repo", ".", ...args);
    commit();
    const baseline = git("rev-parse", "HEAD").toString("utf8").trim();
    const previousPin = '{"required_checks":[]}\n';
    writeFileSync(pin, previousPin);
    assert.equal(run("check", "--repo", ".").output.runtime, "paseo");
    runtimeTools(tools, ["paseo", "herdr", "orca"]);
    assert.equal(run("link", "herdr").status, 0);
    writeFileSync(workers, "schemaVersion: 1\n");
    const disabled = local();
    assert.equal(disabled.status, 3, disabled.output.error);
    assert.match(disabled.output.error, /herdr is disabled/);
    writeFileSync(workers, JSON.stringify({schemaVersion: 1, backends: {
      herdr: { enabled: true, provider: "test", model: "fixture", tools: ["read", "edit"] },
      orca: { enabled: true, dedicated: true, userDataPath: home, statusExtension: join(home, "status.ts"), provider: "test", model: "fixture", tools: ["read", "edit"] },
    }}));
    assert.equal(local().output.runtime, "herdr");
    assert.equal(run("check", "--for", "local").output.runtime, "herdr");
    assert.equal(run("check").output.runtime, "herdr");
    assert.equal(run("check", "--repo", ".").output.runtime, "herdr");
    assert.equal(run("check", "--runtime", "paseo").output.runtime, "paseo");
    const guide = readFileSync(join(import.meta.dirname, "../../../skills/deliver-task/references/runtime.md"), "utf8");
    assert.ok(guide.includes('caffeine runtime check --repo "$product_repo" --base "$baseline_sha" --task "$task_settings"'));
    for (const policy of [{}, { workflowPolicy: { delivery: { target: "pr" } } }]) {
      writeFileSync(task, JSON.stringify({ requiredChecks: [], ...policy }));
      const check = run("check", "--repo", repo, "--base", baseline, "--task", task);
      assert.equal(check.status, 0, check.output.error);
      assert.equal(check.output.runtime, "herdr");
    }
    writeFileSync(task, '{"runtime":"paseo","requiredChecks":[]}');
    assert.equal(local("--task", task).output.runtime, "paseo");
    commit("orca");
    assert.equal(local().output.runtime, "orca");
    assert.equal(run("check", "--repo", repo).output.runtime, "orca");
    assert.equal(run("check", "--repo", repo, "--task", task).output.runtime, "paseo");
    assert.equal(local("--task", task).output.runtime, "paseo");
    for (const target of ["pr", "local"] as const) {
      commit("orca", target);
      const check = run("check", "--for", "delivery", "--repo", repo);
      assert.equal(check.status, target === "local" ? 3 : 0, check.output.error);
      if (target === "local") {
        assert.match(check.output.error, /local-only delivery target/);
        assert.equal(local().output.runtime, "orca");
      }
    }
    assert.equal(run("link", "orca").status, 0);
    assert.equal(run("check", "--pin", pin).output.runtime, "paseo");
    assert.equal(readFileSync(pin, "utf8"), previousPin);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test("runtime checks reflect local configuration without starting jobs or touching a host", () => {
  const root = mkdtempSync(join(tmpdir(), "caffeine-runtimes-"));
  const home = join(root, "home");
  try {
    mkdirSync(home);
    const config = join(home, "workers.yaml");
    const tools = join(root, "bin");
    runtimeTools(tools, ["paseo"]);
    const run = (...args: string[]) =>
      spawnSync(caffeine, ["runtime", "check", "--json", ...args], {
        encoding: "utf8",
        env: { HOME: home, XDG_CONFIG_HOME: join(home, "config"), PATH: `${tools}:${process.env.PATH}`, CAFFEINE_WORKER_CONFIG: config },
      });
    assert.deepEqual(JSON.parse(run().stdout), {
      runtime: "paseo",
      purpose: "delivery",
      compatible: true,
    });
    for (const name of ["herdr", "orca"]) {
      const result = run("--runtime", name);
      assert.equal(result.status, 0);
      assert.deepEqual(JSON.parse(result.stdout), { runtime: name, purpose: "delivery", compatible: true });
    }
    for (const name of ["missing", "constructor", ""]) {
      const result = run("--runtime", name);
      assert.equal(result.status, 3);
      assert.equal(JSON.parse(result.stdout).compatible, false);
    }
    writeFileSync(config, "schemaVersion: 1\n");
    assert.equal(run("--for", "job", "--runtime", "herdr").status, 3);
    assert.equal(run("--for", "job", "--runtime", "orca").status, 3);
    writeFileSync(
      config,
      `schemaVersion: 1
defaultBackend: herdr
backends:
  herdr: { enabled: true, provider: test, model: fixture }
`,
    );
    assert.equal(JSON.parse(run("--for", "job").stdout).runtime, "herdr");
    assert.equal(JSON.parse(run("--for", "job", "--runtime", "paseo").stdout).runtime, "paseo");
    assert.equal(JSON.parse(run().stdout).runtime, "paseo");
    assert.deepEqual(readdirSync(home), ["workers.yaml"]);
    const pin = join(home, "settings.json");
    writeFileSync(pin, JSON.stringify({ required_checks: [] }));
    assert.equal(JSON.parse(run("--pin", pin).stdout).runtime, "paseo");
    assert.notEqual(run("--pin", pin, "--runtime", "paseo").status, 0);
    writeFileSync(pin, JSON.stringify({ runtime: "herdr", routes: {} }));
    assert.equal(run("--pin", pin).status, 3);
    assert.equal(run("--for", "local", "--pin", pin).status, 3);
    writeFileSync(
      config,
      "schemaVersion: 1\nbackends:\n  herdr: {enabled: true, provider: test, model: fixture, tools: [read, edit]}\n",
    );
    assert.equal(run("--for", "local", "--pin", pin).status, 0);
    assert.equal(run("--for", "local", "--runtime", "orca").status, 3);
    assert.equal(run("--pin", pin).status, 3);
    assert.notEqual(spawnSync(caffeine, ["route", "ls", "--pin", pin]).status, 0);
    writeFileSync(config, `schemaVersion: 1\nbackends:\n  orca: {enabled: true, dedicated: true, userDataPath: ${home}, statusExtension: ${home}/status.ts, provider: test, model: fixture, tools: [read, edit]}\n`);
    runtimeTools(tools, ["paseo", "orca"]);
    assert.equal(JSON.parse(run("--for", "local", "--runtime", "orca").stdout).runtime, "orca");
    assert.equal(JSON.parse(run("--for", "job", "--runtime", "orca").stdout).runtime, "orca");
    assert.equal(run("--runtime", "orca").status, 0);
    writeFileSync(pin, "{}");
    assert.notEqual(run("--pin", pin).status, 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("runtime check detects only working binaries and preserves explicit and saved choices", () => {
  const home = mkdtempSync(join(tmpdir(), "caffeine-machine-runtime-"));
  const tools = join(home, "bin");
  const env = { HOME: home, XDG_CONFIG_HOME: join(home, "config"), PATH: tools };
  const run = (...args: string[]) => {
    const result = spawnSync(process.execPath, [runtimeCli, ...args, "--json"], { env, encoding: "utf8" });
    return { status: result.status, output: JSON.parse(result.stdout) };
  };
  try {
    mkdirSync(tools);
    assert.deepEqual(run("check"), { status: 3, output: {
      compatible: false, error: "No runtime is selected and none of paseo, herdr or orca is installed.",
    } });
    runtimeTools(tools, ["paseo"]);
    for (const purpose of ["delivery", "job"]) {
      assert.deepEqual(run("check", "--for", purpose), {
        status: 0, output: { runtime: "paseo", purpose, compatible: true },
      });
    }

    runtimeTools(tools, ["paseo", "herdr"]);
    for (const purpose of ["delivery", "job"]) {
      assert.deepEqual(run("check", "--for", purpose), { status: 3, output: {
        compatible: false, error: "No runtime is selected. Installed: paseo, herdr. Run caffeine runtime link NAME.",
      } });
    }
    assert.deepEqual(run("check", "--runtime", "orca"), {
      status: 0, output: { runtime: "orca", purpose: "delivery", compatible: true },
    });
    const pin = join(home, "pin.json");
    writeFileSync(pin, '{"required_checks":[]}');
    assert.deepEqual(run("check", "--pin", pin), {
      status: 0, output: { runtime: "paseo", purpose: "delivery", compatible: true },
    });

    const brief = join(home, "brief");
    writeFileSync(brief, "Check machine selection");
    const repo = join(home, "repo");
    mkdirSync(repo);
    const git = (...args: string[]) => execFileSync("git", [
      "-C", repo, "-c", "user.name=Fixture", "-c", "user.email=test@example.invalid",
      "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", ...args,
    ], { env: { ...env, PATH: process.env.PATH } });
    git("init", "-q", "--template=");
    git("commit", "-qm", "fixture", "--allow-empty");
    const directory = join(home, "run");
    const task = join(home, "task.json");
    writeFileSync(task, '{"requiredChecks":["unit"]}');
    const blueprint = spawnSync(caffeine, [
      "blueprint", "run", "delivery", "--repo", repo, "--brief", brief, "--task", task, "--run", directory, "--json",
    ], { env: { ...env, PATH: `${tools}:${process.env.PATH}` }, encoding: "utf8" });
    assert.equal(blueprint.status, 3, blueprint.stdout + blueprint.stderr);
    assert.match(JSON.parse(blueprint.stdout).error, /Installed: paseo, herdr/);
    assert.equal(existsSync(directory), false);

    assert.equal(run("link", "herdr").status, 0);
    assert.deepEqual(run("check"), {
      status: 0, output: { runtime: "herdr", purpose: "delivery", compatible: true },
    });
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test("unusual machine configuration paths produce a JSON result without a stack trace", () => {
  const root = mkdtempSync(join(tmpdir(), "caffeine-runtime-paths-"));
  const tools = join(root, "bin");
  try {
    runtimeTools(tools, ["paseo"]);
    mkdirSync(join(root, "target", "child"), { recursive: true });
    symlinkSync(join(root, "target", "child"), join(root, "alias"), "dir");
    for (const paths of [
      { XDG_CONFIG_HOME: "relative", HOME: root },
      { XDG_CONFIG_HOME: join(root, "alias") + "/..", HOME: root },
      { XDG_CONFIG_HOME: join(root, "missing"), HOME: root },
      { XDG_CONFIG_HOME: join(root, "missing") },
      { HOME: "relative" },
      { HOME: join(root, "alias") + "/.." },
      { HOME: join(root, "missing") },
    ]) {
      const result = spawnSync(process.execPath, [runtimeCli, "check", "--json"], {
        cwd: root, env: { ...paths, PATH: tools }, encoding: "utf8",
      });
      assert.ok(result.status === 0 || result.status === 3, result.stderr);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout.trim().split("\n").length, 1);
      assert.equal(JSON.parse(result.stdout).compatible, result.status === 0);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("Lark blocks unsupported or ambiguous delivery choices before provisioning", async () => {
  const home = mkdtempSync(join(tmpdir(), "runtime-lark-"));
  try {
    const stateDir = join(home, "delivery");
    const worker = createPaseoDelivery({ repo: "owner/repo", stateDir });
    for (const choice of ["herdr", "orca", "unknown", "paseo\nDelivery runtime: herdr"]) {
      const result = await worker.advance({
        root: "thread",
        issueUrl: "https://github.com/owner/repo/issues/7",
        request: "Build",
        accepted: "Build\nDelivery runtime: " + choice,
      });
      assert.equal(result.state, "blocked");
      assert.match(result.reason, /runtime|Herdr|Orca/i);
      assert.equal(existsSync(stateDir), false);
    }
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("a passing report cannot authorize an incompatible delivery pin", () => {
  const tree = "a".repeat(40);
  const required = { baseline_commit: "b".repeat(40), required_checks: [] };
  const input = { tree, review: "Reviewed-tree: " + tree + "\nVERDICT: PASS", receipts: [] };
  assert.equal(checkAcceptance({ ...input, required }).verdict, "PASS");
  for (const runtime of ["herdr", "orca", "unsupported"]) {
    assert.equal(
      checkAcceptance({ ...input, required: { ...required, runtime } }).verdict,
      "INSUFFICIENT_EVIDENCE",
    );
  }
});

for (const [preference, reason] of [
  ["herdr", /Herdr/],
  ["panther", /Unknown runtime/],
] as const) {
  test(`a committed ${preference} factory runtime blocks Lark before taking a coordinator claim`, async () => {
    const stateDir = mkdtempSync(join(tmpdir(), "caffeine-runtime-factory-"));
    try {
      const dir = join(stateDir, "owner/repo/7");
      const checkout = join(dir, "checkout");
      const factory = join(checkout, ".caffeine");
      mkdirSync(join(factory, "workers/coordinator-long"), { recursive: true });
      writeFileSync(
        join(factory, "factory.yaml"),
        `schemaVersion: "0.1"
name: fixture
repositories: []
workerDefaults: {model: auto}
x-caffeine: {runtime: ${preference}}
`,
      );
      writeFileSync(
        join(factory, "workers/coordinator-long/worker.md"),
        "---\nworkerRole: foreman\n---\n",
      );
      const git = (...args: string[]) =>
        execFileSync("git", [
          "-C",
          checkout,
          "-c",
          "user.name=Test",
          "-c",
          "user.email=test@example.invalid",
          "-c",
          "commit.gpgSign=false",
          "-c",
          "core.hooksPath=/dev/null",
          ...args,
        ]);
      git("init", "--quiet", "-b", "codex/caffeine-issue-7");
      git("remote", "add", "origin", "https://github.com/owner/repo.git");
      git("add", ".");
      git("commit", "-qm", "fixture");
      git("update-ref", "refs/remotes/origin/main", "HEAD");
      const worker = createPaseoDelivery({ repo: "owner/repo", stateDir, base: "main" });
      const result = await worker.advance({
        root: "r",
        issueUrl: "https://github.com/owner/repo/issues/7",
        request: "r",
        accepted: "confirmed",
      });
      assert.equal(result.state, "blocked");
      assert.match(result.reason, reason);
      for (const file of ["handoffs", "settings.json", "routes.json"])
        assert.equal(existsSync(join(dir, file)), false);
    } finally {
      rmSync(stateDir, { recursive: true, force: true });
    }
  });
}

test("simulated local strategy refusals leave no run directory or worker launch", () => {
  const f = nativeFixture();
  try {
    rmSync(join(f.host, "host.json"));
    for (const [runtime, strategy, message] of [
      ["herdr", ["--coordination", "agent"], /Agent coordination requires Paseo/],
      ["orca", ["--coordination", "agent"], /Agent coordination requires Paseo/],
      ["paseo", [], /requires --checks FILE.*--coordination agent/],
    ] as const) {
      writeFileSync(f.task, JSON.stringify({ runtime, requiredChecks: ["unit"] }));
      const run = join(f.root, runtime);
      const result = f.run("delivery", "start", "--run", run, "--repo", f.repo,
        "--brief", f.brief, "--task", f.task, "--json", ...strategy);
      assert.equal(result.status, 3, result.stdout + result.stderr);
      assert.match(JSON.parse(result.stdout).error, message);
      assert.equal(existsSync(run), false);
    }
    assert.equal(existsSync(join(f.home, "paseo-launches")), false);
    assert.deepEqual(f.calls(), []);
  } finally { f.close(); }
});
