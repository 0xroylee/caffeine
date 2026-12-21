import { createHash } from "node:crypto";
import { test, expect } from "bun:test";
import { runtimeTools } from "../fixtures/runtime-tools.ts";
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { checkAcceptance } from "@caffeine/core/intake-task/checkpoint-review";
import { freeze } from "@caffeine/delivery/delivery-git";
import { validatePaseoPublication } from "@caffeine/delivery/paseo";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "../../..");
const caffeine = process.env.CAFFEINE_TEST_INSTALLED_CLI ?? join(root, "scripts/caffeine");
const intake = join(root, "skills/intake-task/scripts");

test("workflow advance and its Paseo alias apply the same decision", () => {
  const scratch = mkdtempSync(join(tmpdir(), "caffeine-workflow-alias-"));
  try {
    const results = [[], ["paseo"]].map((alias, index) => {
      const dir = join(scratch, String(index));
      mkdirSync(dir);
      const settings = join(dir, "settings.json"), ids = join(dir, "ids.json"), decision = join(dir, "decision.json");
      writeFileSync(settings, JSON.stringify({ baseline_commit: "a".repeat(40), required_checks: [] }));
      writeFileSync(ids, JSON.stringify(["CP1"]));
      const run = join(dir, "run");
      const invoke = (command: string, ...args: string[]) => execFileSync(
        caffeine, ["workflow", ...alias, command, "--run", run, "--settings", settings, ...args],
        { encoding: "utf8" },
      );
      const flow = JSON.parse(invoke("init", "--checkpoints", ids));
      writeFileSync(decision, JSON.stringify({ stage: flow.stage, checkpoint: "CP1", round: 1, outcome: "pass" }));
      return invoke("advance", "--decision", decision);
    });
    expect(results[0]).toEqual(results[1]);
    expect(spawnSync(caffeine, ["workflow", "unknown"]).status).toBe(2);
    const invalidAlias = spawnSync(caffeine, ["workflow", "paseo", "unknown"], { encoding: "utf8" });
    expect(invalidAlias.status).toBe(1);
    expect(invalidAlias.stderr).toBe(
      "Usage: caffeine workflow paseo <init|current|advance|escalate> --run DIR --settings FILE [--checkpoints FILE | --decision FILE | --tree TREE --reason TEXT]\n",
    );
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

test("ticket-ready preview uses managed validation and confirmed acceptance", () => {
  const scratch = mkdtempSync(join(tmpdir(), "caffeine-preview-trigger-"));
  try {
    const repo = join(scratch, "project"),
      factory = join(repo, ".caffeine");
    for (const role of ["coordinator-long", "build", "plan", "review"]) {
      const path = join(factory, "workers", role);
      mkdirSync(path, { recursive: true });
      writeFileSync(
        join(path, "worker.md"),
        `---\n${role === "coordinator-long" ? "workerRole: foreman\n" : ""}---\n`,
      );
    }
    const config = join(factory, "factory.yaml");
    const fixture = readFileSync(join(import.meta.dirname, "../workers/qa-factory.yaml"), "utf8");
    const git = (...args: string[]) =>
      execFileSync(
        "git",
        [
          "-C",
          repo,
          "-c",
          "user.name=Caffeine",
          "-c",
          "user.email=caffeine@example.invalid",
          "-c",
          "commit.gpgsign=false",
          "-c",
          "core.hooksPath=/dev/null",
          ...args,
        ],
        { encoding: "utf8" },
      );
    const commit = (content: string) => {
      writeFileSync(config, content);
      git("add", ".caffeine");
      git("commit", "-qm", "preview fixture");
    };
    git("init", "--quiet", "--template=");
    const task = join(scratch, "task.json");
    writeFileSync(task, JSON.stringify({ runtime: "paseo", requiredChecks: [] }));
    const tools = join(scratch, "bin");
    runtimeTools(tools, ["paseo"]);
    const env = { ...process.env, HOME: scratch, XDG_CONFIG_HOME: join(scratch, "config"),
      PATH: `${tools}:${process.env.PATH}` };
    const preview = (trigger: string, withTask: boolean) =>
      spawnSync(
        caffeine,
        [
          "blueprint",
          "preview",
          "delivery",
          "--repo",
          repo,
          "--trigger",
          trigger,
          ...(withTask ? ["--task", task] : []),
          "--json",
        ],
        { cwd: repo, env, encoding: "utf8" },
      );
    commit(
      fixture.replace(
        "  requiredChecks: [greeting]",
        "  requiredChecks: [greeting]\n  workflowPolicy: {delivery: {target: local}}",
      ),
    );
    for (const withTask of [false, true]) {
      expect(preview("manual", withTask).status).toBe(0);
      const rejected = preview("ticket.ready", withTask);
      expect(rejected.status).not.toBe(0);
      expect(rejected.stderr).toMatch(/local-only/);
      expect(preview("ticket.ready", withTask).stderr).toBe(rejected.stderr);
    }
    commit(fixture.replace("check: greeting", "check: confirmed-acceptance"));
    for (const withTask of [false, true]) {
      const local = preview("manual", withTask);
      expect(local.status).not.toBe(0);
      expect(local.stderr).toMatch(/confirmed-acceptance/);
      const ready = preview("ticket.ready", withTask);
      expect(ready.status).toBe(0);
      expect(JSON.parse(ready.stdout).stages.quality.check).toBe("confirmed-acceptance");
      expect(preview("ticket.ready", withTask).stdout).toBe(ready.stdout);
    }
    for (const invalid of [
      { requiredChecks: ["confirmed-acceptance", "confirmed-acceptance"] },
      { requiredChecks: ["other"] },
      { requiredChecks: [], workflowPolicy: { delivery: { target: "pr" } } },
      { runtime: "paseo" },
      { requiredChecks: [], runtime: "unknown" },
      { requiredChecks: [], reviewScopes: "invalid" },
    ]) {
      writeFileSync(task, JSON.stringify(invalid));
      const result = preview("ticket.ready", true);
      expect(result.status).not.toBe(0);
      expect(preview("ticket.ready", true).stderr).toBe(result.stderr);
    }
    writeFileSync(
      task,
      JSON.stringify({
        runtime: "paseo",
        reviewScopes: [],
        requiredChecks: ["confirmed-acceptance"],
      }),
    );
    expect(preview("ticket.ready", true).status).toBe(0);
    expect(preview("ticket.ready", false).status).toBe(0);
    expect(git("status", "--porcelain")).toBe("");
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

for (const target of ["pr", "local"] as const)
  test(
    "Paseo " + target + " follows the same committed QA blueprint as Herdr across restarts",
    () => exercise(target),
    30000,
  );

function exercise(target: "pr" | "local") {
  const scratch = mkdtempSync(join(tmpdir(), "paseo-blueprint-"));
  try {
    const repo = join(scratch, "project"),
      factory = join(repo, ".caffeine"),
      run = join(scratch, "run");
    const pin = join(target === "local" ? run : scratch, "required-checks.json"),
      task = join(scratch, "task.json");
    function json(path: string, value: unknown) {
      writeFileSync(path, JSON.stringify(value));
      return path;
    }
    for (const role of ["coordinator-long", "build", "plan", "review"]) {
      const path = join(factory, "workers", role);
      mkdirSync(path, { recursive: true });
      writeFileSync(
        join(path, "worker.md"),
        "---\n" + (role === "coordinator-long" ? "workerRole: foreman\n" : "") + "---\n",
      );
    }
    const factoryFile = join(factory, "factory.yaml");
    copyFileSync(join(import.meta.dirname, "../workers/qa-factory.yaml"), factoryFile);
    const git = (...args: string[]) =>
      execFileSync(
        "git",
        [
          "-C",
          repo,
          "-c",
          "user.name=Caffeine",
          "-c",
          "user.email=caffeine@example.invalid",
          "-c",
          "commit.gpgsign=false",
          "-c",
          "core.hooksPath=/dev/null",
          ...args,
        ],
        { encoding: "utf8" },
      ).trim();
    git("init", "--quiet", "--template=");
    git("add", ".caffeine");
    git("commit", "-qm", "Project baseline");
    const baseline = git("rev-parse", "HEAD");
    json(task, { runtime: "paseo", requiredChecks: [] });
    const local = target === "local";
    const tools = join(scratch, "bin");
    runtimeTools(tools, ["paseo"]);
    const env = { ...process.env, HOME: scratch, XDG_CONFIG_HOME: join(scratch, "config"),
      PATH: `${tools}:${process.env.PATH}` };
    const host = join(env.XDG_CONFIG_HOME, "caffeine", "host.json");
    const delivery = (cmd: string, args: string[] = [], expected = 2) => {
      const out = spawnSync(caffeine, ["delivery", cmd, "--run", run, "--json", ...args], {
        cwd: repo, env,
        encoding: "utf8",
      });
      expect([out.status, out.status === expected ? "" : out.stdout]).toEqual([expected, ""]);
      return JSON.parse(out.stdout);
    };
    const invoke = (...args: string[]) =>
      JSON.parse(
        execFileSync(caffeine, args, {
          cwd: repo, env,
          encoding: "utf8",
          stdio: ["ignore", "pipe", "pipe"],
        }),
      );
    const preview = invoke("blueprint", "preview", "--repo", repo, "--task", task, "--json");
    if (local) {
      const rawPreview = (...args: string[]) =>
        spawnSync(caffeine, ["blueprint", "preview", ...args, "--repo", repo], {
          cwd: repo, env,
          encoding: "utf8",
        });
      const implicit = rawPreview("--task", task, "--json");
      expect(implicit.stdout).toBe(JSON.stringify(preview, null, 2) + "\n");
      expect(preview).not.toHaveProperty("selection");
      const scheduled = rawPreview("--schedule", "* * * * *", "--json");
      expect(scheduled.status).toBe(0);
      expect(JSON.parse(scheduled.stdout)).toEqual({
        ...preview,
        selection: { name: "delivery", trigger: "schedule" },
        schedule: { expression: "* * * * *", timezone: "UTC", due: true },
      });
      const later = `${(new Date().getUTCMinutes() + 2) % 60} * * * *`;
      const plain = rawPreview("review", "--schedule", later);
      expect(plain.status).toBe(0);
      expect(plain.stdout).toContain(`${later} · UTC · not due now`);
      const advisory = rawPreview("review", "--schedule", "* * * * *", "--json");
      expect(JSON.parse(advisory.stdout)).toEqual({
        selection: { name: "review", trigger: "schedule" },
        base: baseline,
        description: "Review a diff against a brief without changing files",
        schedule: { expression: "* * * * *", timezone: "UTC", due: true },
      });
      const event = rawPreview(
        "triage",
        "--trigger",
        "ticket.created",
        "--event-id",
        "private-id",
        "--json",
      );
      expect(event.status).toBe(0);
      expect(event.stdout).not.toContain("private-id");
      expect(JSON.parse(event.stdout)).toEqual({
        selection: { name: "triage", trigger: "ticket.created" },
        base: baseline,
        description: "Investigate a ticket and recommend a next step",
      });
      const bare = rawPreview("triage", "--trigger", "ticket.created", "--json");
      expect(bare.stdout).toBe(event.stdout);
      expect(bare.stdout).toBe(
        JSON.stringify({
          selection: { name: "triage", trigger: "ticket.created" },
          base: baseline,
          description: "Investigate a ticket and recommend a next step",
        }) + "\n",
      );
      for (const args of [
        ["--schedule", "invalid"],
        ["--schedule", "* * * * *", "--trigger", "manual"],
        ["--schedule", "* * * * *", "--event-id", "private-id"],
        ["--event-id", "private-id"],
      ]) {
        const rejected = rawPreview(...args);
        expect(rejected.status).not.toBe(0);
        expect(rejected.stdout + rejected.stderr).not.toContain("private-id");
      }
      expect(invoke("blueprint", "list", "--json")).toContainEqual(
        expect.objectContaining({
          name: "delivery",
          triggers: ["manual", "ticket.ready", "schedule"],
        }),
      );
      const list = execFileSync(caffeine, ["blueprint", "list"], { encoding: "utf8" });
      for (const name of ["delivery", "review", "triage"]) expect(list).toContain(name);
      expect(list).toContain("ticket.ready (managed queue)");
      for (const trigger of ["manual", "ticket.ready"]) {
        expect(
          invoke(
            "blueprint",
            "preview",
            "delivery",
            "--repo",
            repo,
            "--trigger",
            trigger,
            "--json",
          ),
        ).toEqual({ ...preview, selection: { name: "delivery", trigger } });
      }
      for (const args of [["bad"], ["delivery", "--trigger", "bad"]])
        expect(() => invoke("blueprint", "preview", ...args, "--repo", repo, "--json")).toThrow();
    }
    if (!local)
      execFileSync("node", [
        join(intake, "repo-config.mjs"),
        "--repo",
        repo,
        "--base",
        baseline,
        "--task",
        task,
        "--out",
        pin,
      ]);
    const workflow = (command: string, ...extra: string[]) => [
      "workflow",
      "paseo",
      command,
      "--run",
      run,
      "--settings",
      pin,
      ...extra,
    ];
    const goals = ["first greeting", "integrated greeting"];
    const start = [
      "--repo",
      repo,
      "--task",
      task,
      "--brief",
      join(scratch, "brief"),
      "--checkpoints",
      json(join(scratch, "goals.json"), goals),
    ];
    if (local) {
      writeFileSync(join(scratch, "brief"), "Update greeting");
      const prTask = {
        runtime: "paseo",
        requiredChecks: [],
        workflowPolicy: { delivery: { target: "pr" } },
      };
      json(task, prTask);
      expect(delivery("start", start, 3).error).toMatch(/target|local/i);
      expect(
        spawnSync(caffeine, ["runtime", "check", "--for", "local", "--repo", repo, "--task", task], { env })
          .status,
      ).not.toBe(0);
      json(task, { ...prTask, workflowPolicy: { delivery: { target: "local" } } });
      expect(delivery("start", [...start, "--implementer-pane", "w1:p1"], 3).error).toContain(
        "pane assignments",
      );
    }
    const named = (...names: string[]) =>
      spawnSync(caffeine, ["blueprint", "run", ...names, "--run", run, "--json", "--coordination", "agent", ...start], {
        cwd: repo, env,
        encoding: "utf8",
      });
    if (local) {
      expect(named("unknown").status).toBe(3);
      expect(named().status).toBe(3);
      const managed = named("delivery", "--trigger", "ticket.ready", "--event-id", "github:1");
      expect(managed.status).toBe(3);
      expect(JSON.parse(managed.stdout).error).toContain("queue");
      expect(named("delivery", "--trigger", "manual", "--schedule", "* * * * *").status).toBe(3);
      expect(named("delivery", "--trigger", "schedule").status).toBe(3);
      expect(delivery("start", [...start, "--trigger", "manual"], 3).error).toContain("Usage");
    }
    let flow = local
      ? JSON.parse(named("delivery", "--trigger", "manual").stdout).workflow
      : invoke(
          ...workflow("init", "--checkpoints", json(join(scratch, "ids.json"), ["CP1", "CP2"])),
        );
    expect(flow.blueprint).toEqual(preview);
    expect(flow.target).toBe(target);
    if (local) {
      const initialState = readFileSync(join(run, "paseo-state.json"), "utf8");
      expect(named("delivery").status).toBe(3);
      expect(readFileSync(join(run, "paseo-state.json"), "utf8")).toBe(initialState);
      expect(flow.policy.recovery.maxAttempts).toBe(20);
      expect(delivery("status")).toMatchObject({
        runtime: "paseo",
        target: "local",
        coordination: "agent",
        checkpoint: "CP1",
        stage: "plan",
        round: 1,
      });
      const originalPin = readFileSync(pin, "utf8");
      const originalRoutes = readFileSync(join(run, "routes.json"), "utf8");
      expect(spawnSync(caffeine, ["runtime", "link", "orca"], { env }).status).toBe(0);
      json(task, { runtime: "herdr", requiredChecks: [] });
      const resumed = delivery("resume");
      expect(resumed.runtime).toBe("paseo");
      expect(readFileSync(pin, "utf8")).toBe(originalPin);
      expect(readFileSync(join(run, "routes.json"), "utf8")).toBe(originalRoutes);
      const journalPath = join(run, "paseo-state.json");
      const journal = JSON.parse(initialState);
      const savedPin = JSON.parse(originalPin);
      expect(savedPin.coordination).toBe("agent");
      json(pin, { ...savedPin, coordination: "controller" });
      expect(delivery("status", [], 3).error).toMatch(/coordination/);
      expect(delivery("resume", [], 3).error).toMatch(/coordination/);
      delete savedPin.coordination;
      delete journal.settings.coordination;
      json(pin, savedPin);
      json(journalPath, journal);
      const legacyBytes = readFileSync(pin, "utf8");
      const legacyJournal = readFileSync(journalPath, "utf8");
      const { coordination: _coordination, ...expected } = resumed;
      expect(delivery("resume")).toEqual(expected);
      expect(delivery("status")).not.toHaveProperty("coordination");
      expect(readFileSync(pin, "utf8")).toBe(legacyBytes);
      expect(readFileSync(journalPath, "utf8")).toBe(legacyJournal);


      // Corrupt the host settings after one run starts. A new explicitly pinned
      // run still starts, while the same request without a choice is refused.
      writeFileSync(host, "{damaged");
      const hash = () => createHash("sha256").update(readFileSync(host)).digest("hex");
      const damaged = hash();
      expect(delivery("resume").runtime).toBe("paseo");
      const newStart = (name: string) => spawnSync(caffeine, [
        "delivery", "start", "--json", "--coordination", "agent", "--run", join(scratch, name), ...start,
      ], { cwd: repo, env, encoding: "utf8" });
      json(task, { runtime: "paseo", requiredChecks: [] });
      const explicit = newStart("explicit");
      expect(explicit.status).toBe(2);
      expect(JSON.parse(explicit.stdout).runtime).toBe("paseo");
      json(task, { requiredChecks: [] });
      const implicit = newStart("implicit");
      expect(implicit.status).toBe(3);
      expect(JSON.parse(implicit.stdout).error).toContain(host);
      expect(hash()).toBe(damaged);
      expect(resumed.goal).toBe(goals[0]);
      expect(resumed.coordinator.requiresWorkerIdentity).toBe(true);
      expect(JSON.parse(readFileSync(resumed.routes, "utf8")).runtime).toBe("paseo");
      expect(spawnSync(caffeine, ["runtime", "check", "--pin", resumed.routes], { env }).status).toBe(3);
      expect(invoke("route", "ls", "--pin", resumed.routes, "--json")).toBeDefined();
      const saved = readFileSync(resumed.routes, "utf8");
      writeFileSync(resumed.routes, "{}");
      expect(delivery("resume", [], 3).error).toMatch(/route pin/);
      writeFileSync(resumed.routes, saved);
      expect(spawnSync(caffeine, ["runtime", "check", "--pin", pin], { env }).status).toBe(3);
      expect(spawnSync(caffeine, ["runtime", "check", "--for", "local", "--pin", pin], { env }).status).toBe(0);
    }
    const send = (outcome: string, extra: Record<string, unknown> = {}) => {
      const decision = {
        stage: flow.stage,
        round: flow.round,
        checkpoint: flow.checkpoints[flow.index],
        outcome,
        ...extra,
      };
      flow = invoke(
        ...workflow("advance", "--decision", json(join(scratch, "decision.json"), decision)),
      );
    };
    send("pass");
    if (local) {
      expect(() => send("pass", { workerRunId: "builder" })).toThrow();
      writeFileSync(join(repo, "hello.txt"), "wrong");
      send("pass", { workerRunId: "builder" });
      send("pass", { tree: flow.tree, receipts: [] });
      send("fail", {
        tree: flow.tree,
        receipts: [
          {
            required_check: "greeting",
            baseline_commit: baseline,
            candidate_tree: flow.tree,
            status: "FAIL",
          },
        ],
      });
      expect(delivery("resume", [], 1)).toMatchObject({
        verdict: "NEEDS_CHANGES",
        stage: "repair",
        round: 1,
        recovery: { remaining: 19 },
      });
    }
    for (const checkpoint of ["CP1", "CP2"]) {
      expect(flow.stage).toBe(local && checkpoint === "CP1" ? "repair" : "implement");
      writeFileSync(join(repo, "hello.txt"), checkpoint === "CP1" ? "hello\n" : "hello!\n");
      if (!local) git("add", "hello.txt");
      const tree = local ? freeze({ repo, baseline, run }) : git("write-tree");
      if (local) {
        expect(delivery("status", [], flow.stage === "repair" ? 1 : 2).checkpoint).toBe(checkpoint);
        expect(() => send("pass", { tree })).toThrow();
      }
      send("pass", local ? { workerRunId: "builder" } : { tree });
      expect(flow.tree).toBe(tree);
      send("pass", { tree, receipts: [] });
      expect(invoke(...workflow("current")).stage.check).toBe("greeting");
      if (local) expect(delivery("status").checks).toEqual(["greeting"]);
      const receipt = {
        required_check: "greeting",
        baseline_commit: baseline,
        candidate_tree: tree,
        status: "PASS",
      };
      const bad = json(join(scratch, "stale.json"), {
        stage: flow.stage,
        checkpoint,
        round: 1,
        outcome: "pass",
        tree,
        receipts: [{ ...receipt, candidate_tree: "0".repeat(40) }],
      });
      expect(
        spawnSync(caffeine, workflow("advance", "--decision", bad), { cwd: repo }).status,
      ).not.toBe(0);
      expect(readFileSync(join(repo, "hello.txt"), "utf8").startsWith("hello")).toBe(true);
      const receipts = [receipt];
      send("pass", { tree, receipts });
      const attempt = "review-" + checkpoint;
      const reviewPlan = {
        checkpoint,
        round: 1,
        baseline_commit: baseline,
        tree,
        implementerRunId: "builder",
        assignments: [
          {
            reviewerRunId: "reader",
            mode: "required" as const,
            attempt,
            scopes: [
              { id: "correctness", focus: "Acceptance" },
              { id: "formatting", focus: "Check whitespace" },
            ],
          },
        ],
      };
      const report = [
        "Review-assignment: " + checkpoint + " 1 reader required",
        "Review-attempt: " + attempt,
        "Review-scopes: correctness,formatting",
        "Reviewed-tree: " + tree,
        "VERDICT: PASS",
      ].join("\n");
      if (local) {
        expect(() =>
          send("pass", {
            tree,
            receipts,
            reviewPlan: { ...reviewPlan, implementerRunId: "other" },
            review: JSON.stringify({ [attempt]: report }),
          }),
        ).toThrow();
      }
      if (local && checkpoint === "CP2") {
        send("missing", { tree, receipts, reviewPlan, review: "{}" });
        expect(delivery("resume")).toMatchObject({
          verdict: "INSUFFICIENT_EVIDENCE",
          tree,
          round: 1,
          checkpoint,
        });
        const required = JSON.parse(readFileSync(pin, "utf8"));
        expect(
          checkAcceptance({
            tree,
            receipts,
            reviewPlan,
            review: JSON.stringify({ [attempt]: report }),
            required,
          }).verdict,
        ).toBe("INSUFFICIENT_EVIDENCE");
      }
      send("pass", { tree, receipts, reviewPlan, review: JSON.stringify({ [attempt]: report }) });
      if (checkpoint === "CP2") {
        expect(flow.stage).toBe("complete");
        send("pass", { tree });
      }
    }
    expect(flow.stage).toBe("end");
    expect(flow.history.filter((x: { stage: string }) => x.stage === "quality")).toHaveLength(
      local ? 3 : 2,
    );
    expect(invoke(...workflow("current")).flow).toEqual(flow);
    const board = execFileSync(caffeine, ["board", "--run", run, "--view", "blueprint", "--snapshot"], {
      encoding: "utf8",
    });
    expect(board).toContain("Greeting QA");
    expect(board).toContain("Completed");
    if (local) {
      expect(board).toContain("paseo → local");
      writeFileSync(join(run, "workflow.json"), "{}");
      expect(delivery("status", [], 0)).toMatchObject({
        stage: "end",
        checkpoint: "CP2",
        verdict: "PASS",
      });
      expect(readFileSync(join(run, "workflow.json"), "utf8")).toBe("{}");
      expect(() => validatePaseoPublication(pin, flow.tree)).toThrow(/local/i);
      expect(git("status", "--porcelain")).toBe("?? hello.txt");
      writeFileSync(join(repo, "hello.txt"), "changed");
      expect(delivery("status", [], 3).error).toContain("changed after freeze");
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}
