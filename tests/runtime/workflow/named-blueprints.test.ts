import { test, expect } from "bun:test";
import { machineRuntime } from "@caffeine/core/shared/runtime-selection";
import { effectiveRuntime, parseNamedBlueprints } from "@caffeine/core/workflow/named-blueprints";
import { runtimeTools } from "../fixtures/runtime-tools.ts";
import { triggeredRun } from "@caffeine/core/workflow/trigger";
import { escalate } from "@caffeine/core/routes/pick";
import { advise } from "@caffeine/core/workflow/advisory";
import { chooseBlueprint } from "@caffeine/core/intake-task/repo-config";
import { execFileSync, spawnSync, type SpawnSyncReturns } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const caffeine = process.env.CAFFEINE_TEST_INSTALLED_CLI ?? join(import.meta.dirname, "../../../scripts/caffeine");
const factory = readFileSync(join(import.meta.dirname, "../workers/qa-factory.yaml"), "utf8");

function fixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "caffeine-named-blueprint-")));
  const repo = join(root, "repo"), config = join(repo, ".caffeine"), xdg = join(root, "config");
  const host = join(xdg, "caffeine"), personal = join(host, "blueprints.yaml"), bin = join(root, "bin");
  const task = join(root, "task.json"), brief = join(root, "brief");
  const workerState = join(root, "state");
  mkdirSync(workerState);
  const env: NodeJS.ProcessEnv = { HOME: root, XDG_CONFIG_HOME: xdg, PATH: `${bin}:${process.env.PATH}`, TMPDIR: root,
    CAFFEINE_WORKER_STATE: workerState };
  runtimeTools(bin, ["paseo"]);
  for (const path of [host, config]) mkdirSync(path, { recursive: true });
  for (const role of ["coordinator-long", "build", "plan", "review"]) {
    const dir = join(config, "workers", role);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "worker.md"), role === "coordinator-long" ? "---\nworkerRole: foreman\n---\n" : "---\n---\n");
  }
  const git = (...args: string[]) => execFileSync("git", [
    "-C", repo, "-c", "user.name=Caffeine", "-c", "user.email=test@example.invalid",
    "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", ...args,
  ], { env, encoding: "utf8" }).trim();
  git("init", "-q", "--template=");
  writeFileSync(join(repo, "code.txt"), "before\n");
  writeFileSync(task, '{"requiredChecks":[]}');
  writeFileSync(brief, "Check the greeting");
  const commit = (entries?: Record<string, unknown>, runtime?: string) => {
    const lines = [entries && "  blueprints: " + JSON.stringify(entries), runtime && "  runtime: " + runtime].filter(Boolean);
    writeFileSync(join(config, "factory.yaml"), factory.replace("x-caffeine:\n", "x-caffeine:\n" + lines.map(line => line + "\n").join("")));
    git("add", ".");
    git("commit", "-qm", "Factory fixture", "--allow-empty");
    return git("rev-parse", "HEAD");
  };
  const run = (...args: string[]) => spawnSync(caffeine, args, {
    cwd: repo, env, timeout: 6000, encoding: "utf8",
  });
  const persist = (entries: Record<string, unknown>) =>
    writeFileSync(personal, JSON.stringify({ schemaVersion: 1, blueprints: entries }));
  const preview = (name: string, ...args: string[]) => run("blueprint", "preview", name, "--repo", repo, "--json", ...args);
  const start = (name: string, destination: string, ...args: string[]) => run(
    "blueprint", "run", name, "--repo", repo, "--run", destination, "--brief", brief, "--task", task, "--json", ...args,
  );
  const tool = (name: string, contents: string) => writeFileSync(join(bin, name), "#!/bin/sh\n" + contents, { mode: 0o700 });
  const cleanup = () => rmSync(root, { recursive: true, force: true });
  return { root, repo, host, env, personal, task, brief, git, commit, run, persist, preview, start, tool, cleanup };
}

const delivery = { extends: "delivery" } as const;
test("passPlanToBuilder is opt-in and only applies to delivery", () => {
  const parse = (value: unknown, preset = "delivery") =>
    parseNamedBlueprints({ ship: { extends: preset, passPlanToBuilder: value } }, "blueprints").ship;
  expect(parse(false)).toEqual(delivery);
  expect(parse(true)).toEqual({ ...delivery, passPlanToBuilder: true });
  expect(() => parse("true")).toThrow("passPlanToBuilder");
  expect(() => parse(true, "review")).toThrow("passPlanToBuilder");
});
const claude = { provider: "claude", model: "claude-haiku-5-5", effort: "high" };
const digest = (file: string) => createHash("sha256").update(readFileSync(file)).digest("hex");
function json(result: SpawnSyncReturns<string>, status = 0) {
  expect([result.status, result.status === status ? "" : result.stderr + result.stdout]).toEqual([status, ""]);
  return JSON.parse(result.stdout);
}

const unexpectedMachineCall = () => { throw new Error("Unexpected machine selection"); };

test("machine selection requires a link when installed runtimes are ambiguous", () => {
  const check = (linked: Parameters<typeof machineRuntime>[0], installed: Parameters<typeof machineRuntime>[1]) =>
    effectiveRuntime({ linked: () => machineRuntime(linked, installed) });
  const unlinked = () => undefined;
  expect(() => check(unlinked, () => [])).toThrow(/none of paseo, herdr or orca is installed/);
  expect(check(unlinked, () => ["orca"])).toEqual({ name: "orca", source: "installed" });
  expect(check(() => "herdr", unexpectedMachineCall)).toEqual({ name: "herdr", source: "linked" });
  expect(() => check(unlinked, () => ["paseo", "herdr"]))
    .toThrow("No runtime is selected. Installed: paseo, herdr. Run caffeine runtime link NAME.");
});

test("task, Blueprint, repository and saved pin choices bypass machine selection", () => {
  const linked = unexpectedMachineCall;
  expect(effectiveRuntime({ explicit: "orca", blueprint: "herdr", repo: "paseo", linked }))
    .toEqual({ name: "orca", source: "explicit" });
  expect(effectiveRuntime({ blueprint: "herdr", repo: "paseo", linked }))
    .toEqual({ name: "herdr", source: "blueprint" });
  expect(effectiveRuntime({ repo: "herdr", linked })).toEqual({ name: "herdr", source: "repo" });
  expect(effectiveRuntime({ pin: {}, explicit: "orca", linked })).toEqual({ name: "paseo", source: "pin" });
});

test("named preview uses committed graph and layers task, Blueprint, repository and linked settings", () => {
  const f = fixture();
  try {
    writeFileSync(join(f.host, "host.json"), '{"schemaVersion":1,"runtime":{"default":"orca","decided":true}}');
    const baseline = f.commit({
      "fast-ship": { ...delivery, runtime: "herdr", routes: { build: claude } },
      "repo-ship": delivery,
    }, "paseo");
    f.commit({ "linked-ship": delivery });
    const old = json(f.preview("fast-ship", "--base", baseline));
    expect(old.runtime).toEqual({ name: "herdr", source: "blueprint" });
    expect(old.roles.build.sources.model).toBe("blueprint");
    expect(old.graph.stages.quality.action).toBe("qa");
    expect(old.checks).toEqual(["greeting"]);
    expect(old.publication).toEqual({ plugin: "github-publication" });
    const text = f.run("blueprint", "preview", "fast-ship", "--base", baseline, "--repo", f.repo);
    expect(text.stdout).toContain("Runtime herdr (blueprint)");
    expect(text.stdout).toContain("Publication plugin github-publication");
    expect(json(f.preview("fast-ship", "--base", baseline, "--runtime", "paseo")).runtime).toEqual({ name: "paseo", source: "explicit" });
    writeFileSync(f.task, JSON.stringify({ requiredChecks: ["extra"], runtime: "orca", routes: { build: { effort: "low" } } }));
    const task = json(f.preview("fast-ship", "--base", baseline, "--task", f.task));
    expect(task.runtime).toEqual({ name: "orca", source: "explicit" });
    expect(task.roles.build.sources.effort).toBe("brief");
    expect(task.roles.build.requested.effort).toBe("low");
    expect(task.checks).toEqual(["greeting", "extra"]);
    expect(json(f.preview("repo-ship", "--base", baseline)).runtime).toEqual({ name: "paseo", source: "repo" });
    expect(json(f.preview("linked-ship")).runtime).toEqual({ name: "orca", source: "linked" });
    expect(f.preview("fast-ship").status).toBe(1);
  } finally { f.cleanup(); }
});

test("catalog refuses reserved names, unknown fields and ambiguous names, and isolates personal repair", () => {
  const f = fixture();
  try {
    for (const [entries, reason] of [
      [{ delivery }, /reserved Blueprint name/],
      [{ custom: { ...delivery, publication: "other" } }, /unknown field publication/],
      [{ custom: { ...delivery, typpo: true } }, /unknown field typpo/],
    ] as const) {
      f.commit(entries);
      const result = f.run("blueprint", "list", "--repo", f.repo);
      expect(result.status).toBe(1);
      expect(result.stderr).toMatch(reason);
    }
    f.commit({ ship: { ...delivery, runtime: "herdr" } });
    f.persist({ ship: { ...delivery, runtime: "paseo" } });
    const collision = f.preview("ship");
    expect(collision.status).toBe(1);
    expect(collision.stderr).toMatch(/project:ship or personal:ship/);
    expect(json(f.preview("personal:ship")).runtime.name).toBe("paseo");
    expect(json(f.preview("project:ship")).runtime.name).toBe("herdr");
    expect(json(f.run("blueprint", "list", "--json", "--repo", f.repo)).map((entry: {name: string}) => entry.name))
      .toEqual(["delivery", "review", "triage", "project:ship", "personal:ship"]);
    f.persist({ delivery });
    expect(json(f.run("blueprint", "list", "--json")).personal.reason).toMatch(/reserved Blueprint name/);
    writeFileSync(f.personal, "blueprints: [broken\n");
    const before = digest(f.personal);
    const list = json(f.run("blueprint", "list", "--repo", f.repo, "--json"));
    expect(list.personal).toMatchObject({ status: "needs-repair", path: f.personal });
    expect(list.blueprints.map((entry: {name: string}) => entry.name)).toContain("project:ship");
    expect(f.preview("delivery").status).toBe(0);
    expect(f.preview("ship").status).toBe(0);
    const refused = f.preview("personal:ship");
    expect(refused.status).toBe(1);
    expect(refused.stderr).toContain(f.personal);
    expect(digest(f.personal)).toEqual(before);
  } finally { f.cleanup(); }
});

test("named delivery omits the managed ticket trigger and refuses its preview", () => {
  const f = fixture();
  try {
    f.commit({ ship: delivery });
    f.persist({ "my-delivery": { ...delivery, routes: { build: { provider: "codex", model: "gpt-6.1-astra", effort: "high" } } } });
    const list = (name: string, ...args: string[]) =>
      f.run("blueprint", "list", name, "--repo", f.repo, ...args);
    for (const name of ["project:ship", "my-delivery"]) {
      const text = list(name);
      const entries = json(list(name, "--json"));
      expect(text.status).toBe(0);
      expect(text.stdout).not.toContain("ticket.ready");
      expect(entries[0].triggers).toEqual(["manual", "schedule"]);
      for (const runtime of [[], ["--runtime", "herdr"], ["--runtime", "orca"]]) {
        const preview = f.preview(name, "--trigger", "ticket.ready", ...runtime);
        expect(preview.status).toBe(1);
        expect(preview.stdout).toBe("");
        expect(preview.stderr).toContain("Managed tickets use built-in delivery.");
      }
    }
    expect(list("delivery").stdout).toContain("ticket.ready (managed queue)");
    expect(json(list("delivery", "--json"))[0].triggers).toEqual(["manual", "ticket.ready", "schedule"]);
    expect(json(f.preview("delivery", "--trigger", "ticket.ready")).selection).toEqual({
      name: "delivery", trigger: "ticket.ready",
    });
  } finally { f.cleanup(); }
});

test("invalid PR handoffs use the delivery exit code and output channels for named Blueprints", () => {
  const f = fixture();
  try {
    f.commit({ ship: { ...delivery, target: "pr" } });
    f.env.NODE_NO_WARNINGS = "1";
    f.tool("paseo", 'touch "$HOME/dispatched"\nexit 1\n');
    const handoff = join(f.root, "handoff.json");
    writeFileSync(handoff, JSON.stringify({
      repo: "org/example", issueUrl: "https://github.com/org/example/issues/1", base: "main",
      permissions: { commit: true, push: true, publish: true },
    }));
    const run = join(f.root, "reject");
    const invoke = (name: string, options: string[], output: string[]) => f.run(
      "blueprint", "run", name, "--repo", f.repo, "--run", run,
      "--brief", f.brief, "--task", f.task, ...options, ...output,
    );
    for (const options of [
      ["--schedule", "* * * * *", "--pr-handoff", handoff],
      ["--schedule", "0 0 31 2 *", "--pr-handoff", handoff],
      ["--event-id", "event-1", "--pr-handoff", handoff],
      ["--trigger", "ticket.ready", "--event-id", "event-1", "--pr-handoff", handoff],
      ["--pr-handoff", ""],
    ]) {
      for (const output of [["--json"], []]) {
        const builtin = invoke("delivery", options, output);
        const named = invoke("ship", options, output);
        expect(builtin.status).toBe(3);
        expect([named.status, named.stdout, named.stderr]).toEqual([3, builtin.stdout, builtin.stderr]);
        if (output.length) {
          expect(JSON.parse(named.stdout)).toEqual({ error: expect.any(String) });
          expect(named.stderr).toBe("");
        } else {
          expect(named.stdout).toBe("");
          expect(named.stderr.trim()).not.toBe("");
        }
      }
    }
    expect(existsSync(run)).toBe(false);
    expect(existsSync(join(f.root, "dispatched"))).toBe(false);
    expect(readdirSync(f.env.CAFFEINE_WORKER_STATE!)).toEqual([]);
  } finally { f.cleanup(); }
});

test("named delivery refuses PR output and resume retains the saved choices after personal settings change", () => {
  const f = fixture();
  try {
    f.commit({ "pr-ship": { ...delivery, target: "pr" } });
    const refusedPath = join(f.root, "refused");
    const refs = f.git("for-each-ref", "refs/remotes");
    const refused = f.start("pr-ship", refusedPath);
    expect(refused.status).toBe(3);
    expect(refused.stdout + refused.stderr).toMatch(/confirmed PR handoff/);
    expect(existsSync(refusedPath)).toBe(false);
    expect(f.git("for-each-ref", "refs/remotes")).toEqual(refs);
    writeFileSync(f.task, JSON.stringify({ requiredChecks: [], workflowPolicy: { delivery: { target: "local" } } }));
    const localPreview = json(f.preview("pr-ship", "--task", f.task));
    expect(localPreview.target).toBe("local");
    expect(localPreview.warnings.join(" ")).toMatch(/Run refused.*confirmed PR handoff/);
    writeFileSync(f.task, '{"requiredChecks":[]}');

    f.persist({ ship: { ...delivery, runtime: "herdr", routes: { build: claude } } });
    const directory = join(f.root, "run");
    const started = json(f.start("personal:ship", directory, "--runtime", "paseo", "--coordination", "agent"), 2);
    const pin = join(directory, "required-checks.json"), routes = join(directory, "routes.json");
    const original = [digest(pin), digest(routes)];
    expect(JSON.parse(readFileSync(pin, "utf8")).blueprint_selection).toMatchObject({
      name: "ship", origin: "personal", extends: "delivery", sha256: expect.stringMatching(/^[0-9a-f]{64}$/),
    });
    expect(JSON.parse(readFileSync(routes, "utf8")).routes.build.sources.model).toBe("blueprint");
    f.persist({ ship: { ...delivery, runtime: "orca", target: "pr" } });
    expect(f.start("personal:ship", join(f.root, "new-run")).status).toBe(3);
    writeFileSync(f.personal, "(");
    const resumed = json(f.run("delivery", "resume", "--run", directory, "--json"), 2);
    expect(resumed.runtime).toBe("paseo");
    expect(resumed.workflow).toEqual(started.workflow);
    expect([digest(pin), digest(routes)]).toEqual(original);
  } finally { f.cleanup(); }
});

test("named route picks preserve strict effort, opt-in downgrade, fast warning and API approval", () => {
  const f = fixture();
  try {
    f.commit({
      strict: { ...delivery, routes: { build: claude } },
      normal: { ...delivery, target: "local", routes: { build: { ...claude, fast: true, effortDowngrade: true } } },
      billed: { ...delivery, routes: { build: { provider: "gemini", model: "api-fixture", effort: "low" } } },
    });
    f.tool("paseo", `if [ "$2" = diagnostic ]; then echo '{"available":true}'; else
      echo '[{"id":"claude-haiku-5-5","thinkingOptionIds":["low"]},{"id":"api-fixture","thinkingOptionIds":["low"]}]'; fi`);
    const pin = (name: string) => {
      const dir = join(f.root, name);
      mkdirSync(dir);
      const path = join(dir, "routes.json");
      const result = f.run("route", "pin", "--repo", f.repo, "--blueprint", name, "--out", path);
      expect(result.status).toBe(0);
      return path;
    };
    const pick = (path: string, ...flags: string[]) => f.run("route", "pick", "--pin", path, "--role", "build", "--json", ...flags);
    const recent = (path: string) => json(f.run("route", "ls", "--pin", path, "--json")).build;
    const strict = pin("strict");
    expect(json(pick(strict), 6).status).toBe("blocked");
    expect(recent(strict).events.map((e: { reason?: string }) => e.reason)).toContain("effort-unsupported");

    const preview = json(f.preview("normal", "--check"));
    expect(preview.roles.build.requested).toMatchObject({ fast: true, effort: "high" });
    expect(preview.roles.build.effective).toMatchObject({ fast: false, effort: "low" });
    expect(preview.warnings).toContain("build: claude does not support fast mode. Using normal speed.");
    const normal = pin("normal");
    expect(json(pick(normal)).roles.build.route.effort).toBe("low");
    expect(recent(normal).events.map((e: { kind: string }) => e.kind)).toEqual(["warning", "downgrade", "selected"]);

    const billed = pin("billed");
    expect(recent(billed).current).toBeNull();
    expect(json(pick(billed), 5).status).toBe("needs-approval");
    expect(recent(billed).current).toBeNull();
    expect(json(pick(billed, "--approve", "0", "--approval", "Use the API fixture")).status).toBe("selected");
    expect(recent(billed).events.map((e: { kind: string }) => e.kind)).toEqual(["needs-approval", "approved", "selected"]);
  } finally { f.cleanup(); }
});

test("named review runs the existing tool-free Claude judge and replays the saved report", () => {
  const f = fixture();
  try {
    f.commit({ audit: { extends: "review", runtime: "herdr" } });
    writeFileSync(join(f.repo, "code.txt"), "after\n");
    const audit = join(f.root, "audit");
    f.tool("claude", `[ "$1" = -p ] && [ "$2" = --model ] && [ "$3" = claude-haiku-5-5 ] && [ "$6" = --tools ] && [ -z "$7" ] || exit 87
      /bin/cat >/dev/null
      echo call >> "$HOME/judge-calls"
      echo '{"result":"Fixture review","usage":{"input_tokens":3,"output_tokens":4}}'`);
    const first = json(f.start("audit", audit, "--model", "claude-haiku-5-5"));
    expect(first.report).toBe("Fixture review");
    expect(first.assignment).toMatchObject({ name: "review", model: "claude-haiku-5-5", blueprint_selection: { name: "audit", origin: "project" } });
    expect(json(f.start("audit", audit, "--model", "claude-haiku-5-5"))).toEqual(first);
    expect(readFileSync(join(f.root, "judge-calls"), "utf8")).toBe("call\n");
  } finally { f.cleanup(); }
});


test("named delivery uses the linked default and named scheduled runs have independent receipts", () => {
  const f = fixture();
  try {
    f.commit({ ship: delivery });
    expect(json(f.preview("ship")).runtime).toEqual({ name: "paseo", source: "installed" });
    const host = join(f.host, "host.json");
    writeFileSync(host, '{"schemaVersion":1,"runtime":{"default":"herdr","decided":true}}');
    const refused = f.start("ship", join(f.root, "disabled"),
      "--checks", join(f.root, "checks.json"), "--implementer-pane", "w1:p1", "--reviewer-pane", "w2:p1");
    expect(json(refused, 3).error).toMatch(/herdr is disabled/);
    writeFileSync(host, '{"schemaVersion":1,"runtime":{"default":"paseo","decided":true}}');
    expect(json(f.start("ship", join(f.root, "linked"), "--coordination", "agent"), 2).runtime).toBe("paseo");

    const options = { repo: f.repo, run: f.root, schedule: "* * * * *" };
    const now = new Date("2026-12-14T10:05:00Z");
    const project = triggeredRun("delivery", { ...options, blueprintId: "project:ship" }, now);
    const personal = triggeredRun("delivery", { ...options, blueprintId: "personal:ship" }, now);
    expect(project?.run).not.toBe(personal?.run);
    expect(project?.run).not.toBe(triggeredRun("delivery", options, now)?.run);
    expect(triggeredRun("delivery", { ...options, blueprintId: "project:ship" }, now)).toEqual(project);
  } finally { f.cleanup(); }
});

function judgeFixture(f: ReturnType<typeof fixture>) {
  f.tool("claude", `/bin/cat >/dev/null
    echo call >> "$HOME/judge-calls"
    echo '{"result":"Pinned judge report","usage":{"input_tokens":3,"output_tokens":4}}'`);
  return () => readFileSync(join(f.root, "judge-calls"), "utf8").trim().split("\n").length;
}

for (const [label, settings] of [
  ["personal catalog", "blueprints.yaml"],
  ["host settings", "host.json"],
  ["Paseo routes", "routes.json"],
]) {
  test(`recovery case: replay a named report after damaged ${label}`, () => {
    const f = fixture();
    try {
      f.commit();
      const triage = settings === "routes.json";
      f.persist({ audit: { extends: triage ? "triage" : "review" } });
      writeFileSync(join(f.repo, "code.txt"), "changed\n");
      const calls = judgeFixture(f);
      const args = ["--model", "claude-haiku-5-5",
        ...(triage ? ["--trigger", "ticket.created", "--event-id", "fixture:17"] : [])];
      const dir = join(f.root, "run");
      if (triage) mkdirSync(dir);
      const first = json(f.start("personal:audit", dir, "--direct", ...args));
      const damaged = join(f.host, settings!);
      writeFileSync(damaged, "{damaged");
      const savedDamage = digest(damaged);
      expect(json(f.start("personal:audit", dir, "--direct", ...args))).toEqual(first);
      expect(digest(damaged)).toBe(savedDamage);
      expect(calls()).toBe(1);
      expect(f.start("personal:audit", dir, "--direct", ...args, "--model", "sonnet").status).toBe(3);
      writeFileSync(f.brief, "Different brief");
      expect(f.start("personal:audit", dir, "--direct", ...args).status).toBe(3);
      writeFileSync(f.brief, "Check the greeting");
      rmSync(join(first.run, "report.json"));
      const interrupted = f.start("personal:audit", dir, "--direct", ...args);
      expect(interrupted.status).toBe(3);
      expect(interrupted.stderr).toContain("No verified report");
      expect(calls()).toBe(1);
    } finally { f.cleanup(); }
  });
}

test("recovery case: named review replays the PR1 assignment bytes and fresh PR2 receipts", () => {
  const f = fixture();
  try {
    const base = f.commit({ audit: { extends: "review", runtime: "herdr" } });
    writeFileSync(join(f.repo, "code.txt"), "changed\n");
    const calls = judgeFixture(f);
    const model = "claude-haiku-5-5";
    const old = join(f.root, "pr1");
    const rawTask = readFileSync(f.task, "utf8");
    // PR1 hashes six request fields followed by six delivery options.
    const requestHash = createHash("sha256").update(JSON.stringify(
      [null, model, null, rawTask, null, null, null, null, null, null, null, null],
    )).digest("hex");
    const pinned = advise({ name: "review", trigger: "manual", repo: f.repo, base, run: old, brief: f.brief,
      model, requestHash, blueprint: chooseBlueprint(f.repo, base, "project:audit").named!.pin },
    { call: () => ({ text: "PR1 saved report", tokens: { input: 1, output: 1, cacheCreation: 0, cacheRead: 0, total: 2 } }) });
    const bytes = readFileSync(join(old, "assignment.json"), "utf8");
    for (let i = 0; i < 2; i++)
      expect(json(f.start("project:audit", old, "--model", model)).report).toBe(pinned.report);
    expect(readFileSync(join(old, "assignment.json"), "utf8")).toBe(bytes);
    expect(existsSync(join(f.root, "judge-calls"))).toBe(false);
    const fresh = join(f.root, "fresh");
    for (let i = 0; i < 2; i++)
      expect(json(f.start("project:audit", fresh, "--model", model)).report).toBe("Pinned judge report");
    expect(calls()).toBe(1);
  } finally { f.cleanup(); }
});

test("a fresh named direct judge ignores a damaged Paseo routes file", () => {
  const f = fixture();
  try {
    f.commit({ audit: { extends: "review" } });
    writeFileSync(join(f.repo, "code.txt"), "changed\n");
    writeFileSync(join(f.host, "routes.json"), "{damaged");
    const calls = judgeFixture(f);
    const report = json(f.start("project:audit", join(f.root, "direct"), "--model", "claude-haiku-5-5"));
    expect(report.report).toBe("Pinned judge report");
    expect(calls()).toBe(1);
  } finally { f.cleanup(); }
});

test("recovery case: a same-minute named retry survives changes to its preset", () => {
  const f = fixture();
  try {
    f.commit({ audit: { extends: "triage" } });
    f.persist({ audit: { extends: "triage" }, separate: { extends: "triage" } });
    writeFileSync(join(f.repo, "code.txt"), "changed\n");
    const clock = join(f.root, "clock.cjs");
    writeFileSync(clock, `const DateOriginal = Date;
      globalThis.Date = class extends DateOriginal {
        constructor(...args) { super(...(args.length ? args : ["2026-12-14T10:05:00Z"])); }
        static now() { return 1797242700000; }
      };`);
    f.env.NODE_OPTIONS = `--require=${clock}`;
    const calls = judgeFixture(f);
    const root = join(f.root, "scheduled");
    mkdirSync(root);
    const schedule = ["--schedule", "* * * * *", "--model", "claude-haiku-5-5"];
    const first = json(f.start("personal:audit", root, "--direct", ...schedule));
    f.persist({ audit: { extends: "review" }, separate: { extends: "triage" } });
    expect(json(f.start("personal:audit", root, "--direct", ...schedule))).toEqual(first);
    f.persist({ audit: delivery, separate: { extends: "triage" } });
    expect(json(f.start("personal:audit", root, "--direct", ...schedule))).toEqual(first);
    expect(calls()).toBe(1);
    expect(json(f.start("personal:separate", root, "--direct", ...schedule)).run).not.toBe(first.run);
    const project = json(f.start("project:audit", root, "--direct", ...schedule));
    expect(project.run).not.toBe(first.run);
    f.commit({ audit: delivery });
    expect(json(f.start("project:audit", root, "--direct", ...schedule))).toEqual(project);
    expect(calls()).toBe(3);
    expect(readdirSync(root)).toHaveLength(3);
  } finally { f.cleanup(); }
});

test("named route changes cross billing types only after approval in either direction", () => {
  const f = fixture();
  try {
    const api = { provider: "gemini", model: "api-fixture", effort: "low" };
    const subscription = { ...claude, effort: "low" };
    f.commit({
      paid: { ...delivery, routes: { build: { ...api, fallback: [subscription] } } },
      included: { ...delivery, routes: { build: { ...subscription, fallback: [api] } } },
    });
    f.tool("paseo", `if [ "$2" = diagnostic ]; then echo '{"available":true}'; else
      echo '[{"id":"claude-haiku-5-5","thinkingOptionIds":["low"]},{"id":"api-fixture","thinkingOptionIds":["low"]}]'; fi`);
    const transition = (name: string, approvalRequired: boolean) => {
      const dir = join(f.root, name);
      mkdirSync(dir);
      const path = join(dir, "routes.json");
      expect(f.run("route", "pin", "--repo", f.repo, "--blueprint", name, "--out", path).status).toBe(0);
      const pick = (...args: string[]) => f.run("route", "pick", "--pin", path, "--role", "build", "--json", ...args);
      expect(pick().status).toBe(approvalRequired ? 5 : 0);
      if (approvalRequired) expect(pick("--approve", "0", "--approval", "Approve primary API only").status).toBe(0);
      return pick("--failed", "--failed-kind", "provider-error", "--reason", "fixture launch failed").status;
    };
    expect([transition("paid", true), transition("included", false)]).toEqual([5, 5]);
  } finally { f.cleanup(); }
});

test("checked preview reports usable fallbacks, blocks unusable routes and writes no journal", () => {
  const f = fixture();
  try {
    f.commit({
      fallback: { ...delivery, routes: { build: { ...claude, model: "missing", fallback: [{ ...claude, effort: "low", fast: true }] } } },
      strict: { ...delivery, routes: { build: claude, plan: { ...claude, effort: "low", fast: true } } },
      paid: { ...delivery, routes: { build: { provider: "gemini", model: "api-fixture", effort: "low" } } },
    });
    f.tool("paseo", `if [ "$2" = diagnostic ]; then echo '{"available":true}'; else
      echo '[{"id":"claude-haiku-5-5","thinkingOptionIds":["low"]},{"id":"api-fixture","thinkingOptionIds":["low"]}]'; fi`);
    const before = readdirSync(f.root).sort();
    const fallback = json(f.preview("fallback", "--check"));
    const strict = json(f.preview("strict", "--check"));
    const paid = json(f.preview("paid", "--check"));
    expect(strict.roles.plan).toMatchObject({ requested: { fast: true }, effective: { fast: false } });
    expect(strict.warnings).toContain("plan: claude does not support fast mode. Using normal speed.");
    expect({
      fallback: fallback.roles.build,
      strict: strict.roles.build,
      paid: paid.roles.build,
      warnings: fallback.warnings,
    }).toMatchObject({
      fallback: { requested: { model: "missing" }, effective: { model: claude.model, effort: "low", fast: false }, candidate: 1 },
      strict: { status: "blocked", effective: null },
      paid: { status: "needs-approval", effective: null },
      warnings: ["build: claude does not support fast mode. Using normal speed."],
    });
    expect(readdirSync(f.root).sort()).toEqual(before);
  } finally { f.cleanup(); }
});

for (const caller of ["pick", "escalate"] as const) {
  test(`recovery case: ${caller} requires separate approval for two API candidates`, () => {
    const f = fixture();
    try {
      const first = { provider: "gemini", model: "api-one", effort: "low" };
      const second = { ...first, model: "api-two" };
      f.commit({ paid: { ...delivery, routes: { build: { ...first, fallback: [second] } } } });
      const catalog = [
        { id: first.model, thinkingOptionIds: ["low"] },
        { id: second.model, thinkingOptionIds: ["low"] },
      ];
      f.tool("paseo", `if [ "$2" = diagnostic ]; then echo '{"available":true}'; else echo '${JSON.stringify(catalog)}'; fi`);
      const path = join(f.root, "routes.json");
      expect(f.run("route", "pin", "--repo", f.repo, "--blueprint", "paid", "--out", path).status).toBe(0);
      const legacyDir = join(f.root, "legacy-route");
      mkdirSync(legacyDir);
      const legacy = JSON.parse(readFileSync(path, "utf8"));
      for (const route of Object.values(legacy.routes) as { billingBaseline?: string; namedBlueprint?: true }[]) {
        delete route.billingBaseline;
        delete route.namedBlueprint;
      }
      delete legacy.blueprint_selection;
      const legacyPath = join(legacyDir, "routes.json");
      writeFileSync(legacyPath, JSON.stringify(legacy));
      const pick = (...args: string[]) => f.run("route", "pick", "--pin", path, "--role", "build", "--json", ...args);
      expect(pick().status).toBe(5);
      expect(json(pick("--approve", "0", "--approval", "Approve API one only")).roles.build.route.model).toBe("api-one");
      const next = caller === "pick"
        ? json(pick("--failed", "--failed-kind", "provider-error", "--reason", "fixture failure"), 5)
        : escalate(path, JSON.parse(readFileSync(path, "utf8")).routes, "build", "correction:1", "Fixture correction",
          args => args[1] === "diagnostic" ? { available: true } : catalog);
      expect(next).toMatchObject({ status: "needs-approval", roles: { build: { candidate: 1, route: { model: "api-two" } } } });
      expect(json(pick("--approve", "1", "--approval", "Approve API two only")).roles.build.route.model).toBe("api-two");
      const events = json(f.run("route", "ls", "--pin", path, "--json")).build.events;
      expect(events.filter((event: { kind: string }) => event.kind === "approved"))
        .toMatchObject([{ candidate: 0 }, { candidate: 1 }]);
      expect(f.run("route", "pick", "--pin", legacyPath, "--role", "build", "--json").status).toBe(5);
    } finally { f.cleanup(); }
  });
}

test("recovery case: a shipped six-field claim replays only its built-in assignment", () => {
  const f = fixture();
  try {
    const base = f.commit();
    // Exact property order and payload used by 48e1f7a when triage has no diff.
    const brief = readFileSync(f.brief, "utf8").trim();
    const assignment = {
      name: "triage", trigger: "manual", repo: f.repo, base, model: "sonnet",
      inputHash: createHash("sha256").update(JSON.stringify({ brief })).digest("hex"),
    };
    const run = join(f.root, "already-done");
    mkdirSync(run);
    writeFileSync(join(run, "assignment.json"), JSON.stringify(assignment));
    const saved = { assignment, report: "Legacy report", tokens: { input: 0, output: 0, total: 0, cacheRead: 0, cacheCreation: 0 } };
    writeFileSync(join(run, "report.json"), JSON.stringify(saved) + "\n");
    for (const file of [f.personal, join(f.host, "host.json"), join(f.host, "routes.json")])
      writeFileSync(file, "{damaged");
    judgeFixture(f);
    const builtIn = (name: string, model: string) => f.run(
      "blueprint", "run", name, "--repo", f.repo, "--run", run, "--brief", f.brief, "--model", model, "--json",
    );
    expect(json(builtIn("triage", "sonnet"))).toEqual({ ...saved, run });
    expect(builtIn("triage", "opus").status).toBe(3);
    writeFileSync(join(f.repo, "code.txt"), "after\n");
    expect(builtIn("review", "sonnet").status).toBe(3);
    writeFileSync(f.brief, "Different request");
    expect(builtIn("triage", "sonnet").status).toBe(3);
    writeFileSync(f.brief, brief);
    expect(f.start("invalid:scope", run, "--model", "sonnet").status).toBe(3);
    f.commit();
    expect(builtIn("triage", "sonnet").status).toBe(3);
    expect(existsSync(join(f.root, "judge-calls"))).toBe(false);
  } finally { f.cleanup(); }
});

test("named advisory preview and execution agree on an inherited judge provider", () => {
  const f = fixture();
  try {
    f.commit({ audit: { extends: "triage" } });
    writeFileSync(join(f.host, "routes.json"), JSON.stringify({
      schemaVersion: 1, roles: { review: { provider: "claude", model: "haiku" } },
    }));
    writeFileSync(f.task, JSON.stringify({ requiredChecks: [], models: { review: { model: "sonnet" } } }));
    const calls = judgeFixture(f);
    const preview = json(f.preview("audit", "--task", f.task, "--direct"));
    const run = json(f.start("audit", join(f.root, "inherited"), "--direct"));
    expect(preview.roles.review.effective).toMatchObject({ provider: "claude", model: run.assignment.model });
    expect(run.assignment.model).toBe("sonnet");
    writeFileSync(f.task, JSON.stringify({ requiredChecks: [], models: { review: { model: "opus" } } }));
    expect(f.start("audit", join(f.root, "inherited"), "--direct").status).toBe(3);
    expect(calls()).toBe(1);
  } finally { f.cleanup(); }
});

test("named advisory preview and execution skip damaged routes with a self-contained judge choice", () => {
  const f = fixture();
  try {
    f.commit({ audit: { extends: "triage" } });
    writeFileSync(join(f.host, "routes.json"), "{damaged");
    writeFileSync(f.task, JSON.stringify({
      requiredChecks: [], routes: { review: { provider: "claude", model: "sonnet" } },
    }));
    const calls = judgeFixture(f);
    const preview = json(f.preview("audit", "--task", f.task, "--direct"));
    const run = json(f.start("audit", join(f.root, "paired"), "--direct"));
    expect(preview.roles.review.effective).toMatchObject({ provider: "claude", model: run.assignment.model });
    const explicit = json(f.preview("audit", "--task", f.task, "--model", "opus"));
    expect(explicit.roles.review.effective.model).toBe(json(f.start("audit", join(f.root, "explicit"), "--model", "opus")).assignment.model);
    expect(calls()).toBe(2);
  } finally { f.cleanup(); }
});


test("recovery case: built-in triage cannot satisfy named review or delivery", () => {
  const f = fixture();
  try {
    f.commit();
    f.persist({ reviewer: { extends: "review" }, ship: { ...delivery, target: "pr" } });
    const calls = judgeFixture(f);
    const run = join(f.root, "shared-run");
    const launch = () => f.run(
      "blueprint", "run", "triage", "--repo", f.repo, "--run", run, "--brief", f.brief, "--model", "sonnet", "--json",
    );
    const original = json(launch());
    const statuses = ["personal:reviewer", "personal:ship", "invalid:scope"].map(
      name => f.start(name, run, "--model", "sonnet").status,
    );
    expect(calls()).toBe(1);
    expect(readdirSync(run).sort()).toEqual(["assignment.json", "report.json"]);
    expect(json(launch())).toEqual(original);
    expect(statuses).toEqual([3, 3, 3]);
  } finally { f.cleanup(); }
});

test("named review, triage and delivery previews share linked runtime precedence", () => {
  const f = fixture();
  try {
    const names = { inspect: { extends: "review" }, assess: { extends: "triage" }, ship: delivery };
    f.commit(names);
    writeFileSync(join(f.host, "host.json"), '{"schemaVersion":1,"runtime":{"default":"orca","decided":true}}');
    expect(Object.keys(names).map(name => json(f.preview(name)).runtime)).toEqual(
      Object.keys(names).map(() => ({ name: "orca", source: "linked" })),
    );
    const calls = judgeFixture(f);
    writeFileSync(join(f.repo, "code.txt"), "after\n");
    for (const name of ["inspect", "assess"])
      expect(json(f.start(name, join(f.root, name), "--model", "sonnet")).assignment.model).toBe("sonnet");
    expect(calls()).toBe(2);
    f.commit(Object.fromEntries(Object.entries(names).map(([name, entry]) => [name, { ...entry, runtime: "herdr" }])));
    writeFileSync(f.task, '{"runtime":"paseo","requiredChecks":[]}');
    for (const name of Object.keys(names)) {
      expect(json(f.preview(name)).runtime).toEqual({ name: "herdr", source: "blueprint" });
      expect(json(f.preview(name, "--runtime", "paseo")).runtime).toEqual({ name: "paseo", source: "explicit" });
      expect(json(f.preview(name, "--task", f.task)).runtime).toEqual({ name: "paseo", source: "explicit" });
    }
  } finally { f.cleanup(); }
});

for (const primary of ["api", "subscription"] as const)
test(`recovery case: named ${primary} primary protects API selection and restoration`, () => {
  const f = fixture();
  try {
    const first = { provider: "pi", model: "vendor/model", effort: "low" };
    const second = { ...first, model: "vendor/second" };
    const candidates = primary === "api" ? [first, second] : [{ ...claude, effort: "low" }, first, second];
    const configured = { ...candidates[0], fallback: candidates.slice(1) };
    f.commit({ paid: { ...delivery, routes: { build: configured, review: configured } } });
    const path = join(f.root, "routes.json");
    const journal = join(f.root, "route-events.jsonl");
    expect(f.run("route", "pin", "--repo", f.repo, "--blueprint", "paid", "--out", path).status).toBe(0);
    const { routes } = JSON.parse(readFileSync(path, "utf8"));
    expect(Object.values(routes).every(role => (role as { namedBlueprint?: true }).namedBlueprint)).toBe(true);
    const candidate = primary === "api" ? 0 : 1;
    const route = routes.build.candidates[candidate].route;
    const fallback = routes.build.candidates[candidate + 1].route;
    const save = (rows: object[]) => writeFileSync(journal, rows.map(
      (row, index) => JSON.stringify({ seq: index + 1, at: "fixture", ...row }),
    ).join("\n") + "\n");
    const pick = (...args: string[]) => f.run("route", "pick", "--pin", path, "--role", "build", "--json", ...args);
    const current = () => json(f.run("route", "ls", "--pin", path, "--json")).build.current;
    const verify = (role: string) => f.run("route", "verify", "--pin", path, "--role", role, "--agent", "agent", "--token", "abc");
    const catalog = [first, second].map(candidate => ({ id: candidate.model, thinkingOptionIds: ["low"] }));
    f.tool("paseo", `if [ "$2" = diagnostic ]; then echo '{"available":true}'; else echo '${JSON.stringify(catalog)}'; fi`);
    mkdirSync(join(f.root, ".paseo/agents/a"), { recursive: true });
    writeFileSync(join(f.root, ".paseo/agents/a/agent.json"), JSON.stringify({
      runtimeInfo: { provider: "pi", sessionId: "session-1" },
    }));
    mkdirSync(join(f.root, ".pi/agent/sessions/cwd"), { recursive: true });
    writeFileSync(join(f.root, ".pi/agent/sessions/cwd/file_session-1.jsonl"), [
      { type: "model_change", provider: "vendor", modelId: "model" },
      { type: "thinking_level_change", thinkingLevel: "low" },
      { type: "message", message: {
        role: "assistant", provider: "vendor", model: "model", thinkingLevel: "low",
        content: [{ type: "text", text: "READY abc" }],
      } },
    ].map(value => JSON.stringify(value)).join("\n") + "\n");
    expect(current()).toEqual(primary === "api" ? null : routes.build.route);
    const selected = { kind: "selected", role: "build", candidate, route };
    const ineffective = { ...selected, kind: "ineffective", reason: "Earlier correction" };
    const pending = { kind: "needs-approval", role: "build", candidate: candidate + 1, route: fallback };
    const approval = { ...selected, kind: "approved", approval: "Budget confirmed" };
    const prior = primary === "api" ? [] : [
      { ...selected, candidate: 0, route: routes.build.route },
      { ...selected, kind: "failed", candidate: 0, route: routes.build.route, reason: "Provider error" },
      { ...selected, kind: "needs-approval" },
    ];
    const pickRow = (events: object[]) => ({ op: "pick", events: [...prior, ...events] });
    const results: Record<string, unknown> = {};
    save([pickRow([selected])]);
    results.unapprovedCurrent = current();
    results.unapprovedPick = pick().status;
    results.unapprovedVerify = verify("build").status;
    const cached = {
      ...pickRow([selected]), attempt: "fixture-attempt",
      output: { status: "selected", roles: { build: { status: "selected", candidate, route } } },
    };
    save([{ ...cached, request: { role: "build" } }]);
    results.unapprovedPickReplay = pick("--attempt", cached.attempt).status;
    const request = { escalation: true, role: "build", reason: "Retry correction" };
    const retryEscalation = () => escalate(path, routes, "build", cached.attempt, request.reason, () => {
      throw new Error("Unexpected catalog call");
    });
    for (const [name, evidence] of [["missing", []], ["wrong-index", [{ ...approval, candidate: candidate + 1 }]]] as const) {
      save([{ ...cached, ...pickRow([...evidence, selected]), request }]);
      try {
        results[name] = retryEscalation().status;
      } catch (error) {
        results[name] = (error as Error).message;
      }
    }
    save([{ ...cached, ...pickRow([approval, selected]), request }]);
    expect(retryEscalation().roles.build?.candidate).toBe(candidate);
    for (const response of ["decline", "lapse"]) {
      save([pickRow([selected, ineffective, pending,
        ...(response === "lapse" ? [{ ...pending, kind: "approval-lapsed", reason: "Unavailable" }] : []),
      ])]);
      results[response] = pick(...(response === "decline" ? ["--decline"] : [])).status;
    }
    const reviewRows = (approvals: object[]) => [
      { op: "pick", events: [...prior, ...approvals, selected].map(event => ({ ...event, role: "review" })) },
      { op: "verify", events: [{ kind: "verified", role: "review", agentId: "agent", route, result: "match" }] },
    ];
    save(reviewRows([]));
    results.unapprovedReviewerRetry = verify("review").status;
    expect(results).toEqual({
      unapprovedCurrent: null, unapprovedPick: 6, unapprovedVerify: 2, unapprovedPickReplay: 1,
      missing: "The previous selection requires recorded approval.",
      "wrong-index": "The previous selection requires recorded approval.",
      decline: 6, lapse: 6, unapprovedReviewerRetry: 2,
    });

    save([pickRow([approval, selected, ineffective, pending])]);
    expect(json(pick("--decline")).roles.build.route).toEqual(route);
    expect(verify("build").status).toBe(0);
    save(reviewRows([approval]));
    expect(verify("review").status).toBe(0);
  } finally { f.cleanup(); }
});
