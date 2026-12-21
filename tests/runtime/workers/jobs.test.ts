import { spawnSync } from "node:child_process";
import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  openJobs,
  readJobs,
  operationPrompt,
  operationSubmitted,
} from "@caffeine/core/jobs/store";
import type { Binding, PaseoProfile, Runtime } from "@caffeine/core/jobs/runtime";
import { runtimeTools } from "../fixtures/runtime-tools.ts";
import { nativeFixture } from "./native-harness-fixture.ts";
import { resolveRoutes } from "@caffeine/core/routes/resolve";

const paseo: PaseoProfile = { backend: "paseo", enabled: true, host: null, provider: "pi" };

test("Pi reservations keep the saved host identity and refuse collisions after restart", () => {
  const state = mkdtempSync(join(tmpdir(), "caffeine-reservations-"));
  const common = { enabled: true, model: "model", provider: "pi", tools: [], startTimeoutMs: 1000 };
  const herdr = { ...common, backend: "herdr", configRoot: state, session: "local" } as const;
  const orca = {
    ...common,
    backend: "orca",
    dedicated: true,
    userDataPath: state,
    statusExtension: join(state, "status.ts"),
  } as const;
  let store = openJobs(state);
  const start = (runtime: Runtime, key: string, pane?: string) =>
    store.start({ checkout: state, runtime, key, pane, explicitBackend: undefined, content: "brief" });
  try {
    expect(() => start(herdr, "no-pane")).toThrow(/--pane/);
    expect(() => start(orca, "bad-slot", "w1:p1")).toThrow(/Orca worker slot/);
    expect(() => start(paseo, "no-slots", "slot")).toThrow(/local Pi workers/);
    const pane = start(herdr, "pane", "w1:p1");
    const slot = start(orca, "slot", "build-1");
    store.close();
    store = openJobs(state);
    const db = new DatabaseSync(join(state, "jobs.sqlite"), { readOnly: true });
    try {
      const key = db.prepare("SELECT pane_key FROM jobs WHERE id=?");
      expect(key.get(pane.id)?.pane_key).toBe(JSON.stringify([state, "local", "w1:p1"]));
      expect(key.get(slot.id)?.pane_key).toBe(JSON.stringify(["orca", state, "build-1"]));
    } finally {
      db.close();
    }
    expect(start(paseo, "pane").id).toBe(pane.id);
    expect(start(paseo, "slot").id).toBe(slot.id);
    expect(() => start(herdr, "another", "w1:p1")).toThrow(/reserved/);
    expect(() => start(orca, "another", "build-1")).toThrow(/reserved/);
    expect(store.all()).toHaveLength(2);
  } finally {
    for (const job of store.all()) if (job.socket) rmdirSync(dirname(job.socket));
    store.close();
    rmSync(state, { recursive: true, force: true });
  }
});

test("replayed start and send keys reuse durable claims across controllers and backend defaults", () => {
  const directory = mkdtempSync(join(tmpdir(), "caffeine-claims-"));
  const state = join(directory, "state");
  const first = openJobs(state);
  const second = openJobs(state);
  try {
    const input = {
      checkout: directory,
      key: "task",
      content: "brief",
      runtime: paseo,
      explicitBackend: undefined,
      pane: undefined,
    };
    const one = first.start(input);
    const two = second.start({
      ...input,
      runtime: {
        backend: "herdr",
        enabled: false,
        configRoot: directory,
        session: "job-test",
        provider: "pi",
        model: "model",
        tools: [],
        startTimeoutMs: 1000,
      },
    });
    expect(two.id).toBe(one.id);
    expect(two.runtime.backend).toBe("paseo");
    expect(() => second.start({ ...input, content: "changed" })).toThrow(/different job/);
    expect(first.pinLaunch(one.id)).toBe(true);
    expect(second.pinLaunch(one.id)).toBe(false);

    const binding: Binding = { target: "agent", session: null, generation: null, endpoint: null };
    first.bind(one.id, binding);
    expect(first.pinSubmit(one.id, 1, binding)).toBe(true);
    first.unknownOperation(one.id, 1);
    expect(second.pinSubmit(one.id, 1, binding)).toBe(false);
    const ready = () => {};
    const claim = (store: typeof first, prompt = "continue") =>
      store.claimSend(one.id, "follow", prompt, binding, ready);
    expect(() => claim(second)).toThrow(/still pending/);
    second.receipt(one.id, 1, { input: "native-input", output: "native-output" });

    const later = claim(second);
    expect(later.op.seq).toBe(2);
    expect(later.claimed).toBe(true);
    const replay = claim(first);
    expect(replay.op.seq).toBe(2);
    expect(replay.claimed).toBe(false);
    expect(() => claim(first, "changed")).toThrow(/different prompt/);
    expect(first.pinSubmit(one.id, 2, binding)).toBe(false);
    expect(second.pinSubmit(one.id, 2, binding)).toBe(false);
    expect(readJobs(state).jobs[0]?.operation?.state).toBe("submitting");
  } finally {
    second.close();
    first.close();
    rmSync(directory, { recursive: true });
  }
});

test("a claimed operation cannot submit using a stale worker generation", () => {
  const directory = mkdtempSync(join(tmpdir(), "caffeine-bindings-"));
  const store = openJobs(directory);
  try {
    const job = store.start({
      checkout: directory,
      key: "task",
      content: "brief",
      runtime: paseo,
      explicitBackend: "paseo",
      pane: undefined,
    });
    const first = {
      target: "pane",
      session: "session",
      generation: "first",
      endpoint: "/private/a.sock",
    };
    const next = { ...first, generation: "next", endpoint: "/private/b.sock" };
    expect(store.pinLaunch(job.id)).toBe(true);
    store.bind(job.id, first);
    expect(store.rebind(job.id, first, next)).toBe(true);
    expect(store.pinSubmit(job.id, 1, first)).toBe(false);
    expect(store.pinSubmit(job.id, 1, next)).toBe(true);
    expect(() => store.rebind(job.id, next, first)).toThrow(/last submitted prompt/);
  } finally {
    store.close();
    rmSync(directory, { recursive: true });
  }
});

test("the read-only job view keeps an unreadable database intact", () => {
  const directory = mkdtempSync(join(tmpdir(), "caffeine-unreadable-"));
  const file = join(directory, "jobs.sqlite");
  const bytes = "not a database";
  writeFileSync(file, bytes, { mode: 0o600 });
  try {
    expect(() => readJobs(directory)).toThrow();
    expect(readFileSync(file, "utf8")).toBe(bytes);
  } finally {
    rmSync(directory, { recursive: true });
  }
});

test("a disabled backend cannot strand a new operation after refusing a send", () => {
  const directory = mkdtempSync(join(tmpdir(), "caffeine-disabled-"));
  const state = join(directory, "state");
  const config = join(directory, "workers.yaml");
  const store = openJobs(state);
  try {
    const job = store.start({
      checkout: directory,
      key: "first",
      content: "initial brief",
      runtime: paseo,
      explicitBackend: undefined,
      pane: undefined,
    });
    const binding = { target: "test", session: null, generation: null, endpoint: null };
    store.pinLaunch(job.id);
    store.bind(job.id, binding);
    store.pinSubmit(job.id, 1, binding);
    store.receipt(job.id, 1, { input: "first-in", output: "first-out" });
    const { op: follow } = store.claimSend(
      job.id,
      "completed",
      "first follow-up",
      binding,
      () => {},
    );
    expect(operationSubmitted(state, job.id, "not-dispatched")).toBe(false);
    expect(operationPrompt(state, job.id, "completed")).toBe("first follow-up");
    expect(operationPrompt(state, job.id, "")).toBe("initial brief");
    expect(operationPrompt(state, job.id, "not-dispatched")).toBeUndefined();
    expect(operationSubmitted(state, job.id, "completed")).toBe(true);
    store.receipt(job.id, follow.seq, { input: "in", output: "out" });
    expect(operationSubmitted(state, job.id, "completed")).toBe(true);
    const send = (key: string, text: string) =>
      spawnSync(
        process.execPath,
        [
          join(import.meta.dirname, "../../../runtime/workers/job.mjs"),
          "send",
          job.id,
          "--key",
          key,
          text,
          "--json",
        ],
        {
          env: {
            HOME: directory,
            PATH: directory,
            CAFFEINE_WORKER_STATE: state,
            CAFFEINE_WORKER_CONFIG: config,
          },
          encoding: "utf8",
        },
      );
    writeFileSync(config, "schemaVersion: 1\nbackends: {paseo: {enabled: false}}\n");
    const result = send("blocked", "follow up");
    expect(result.status).toBe(3);
    expect(JSON.parse(result.stdout).error).toContain("disabled");
    expect(store.latest(job.id)?.state).toBe("completed");
    const replay = send("completed", "first follow-up");
    expect(replay.status).toBe(0);
    expect(JSON.parse(replay.stdout).operation.output).toBe("out");
    expect(send("completed", "different content").status).toBe(3);
    // The empty PATH also simulates an unavailable worker after re-enabling.
    writeFileSync(config, "schemaVersion: 1\n");
    const offline = send("offline", "try again");
    expect(offline.status).toBe(3);
    expect(JSON.parse(offline.stdout).error).toContain("unavailable");
    expect(store.latest(job.id)?.seq).toBe(follow.seq);
    // A late refusal after insertion must roll the transaction back as well.
    expect(() =>
      store.claimSend(job.id, "late", "late refusal", binding, () => {
        expect(store.latest(job.id)?.state).toBe("ready");
        throw new Error("disabled during reservation");
      }),
    ).toThrow(/disabled during reservation/);
    expect(store.latest(job.id)?.seq).toBe(follow.seq);
    const stale = { ...binding, target: "other" };
    expect(() => store.claimSend(job.id, "stale", "stale worker", stale, () => {})).toThrow(
      /binding changed/,
    );
    expect(store.latest(job.id)?.seq).toBe(follow.seq);
    const next = store.claimSend(job.id, "different", "new request", binding, () => {});
    expect(next.op.seq).toBe(follow.seq + 1);
    expect(next.claimed).toBe(true);
  } finally {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test("job start with no worker default follows the linked runtime", () => {
  const home = mkdtempSync(join(tmpdir(), "caffeine-job-linked-"));
  const state = join(home, "jobs");
  try {
    const config = join(home, "caffeine");
    mkdirSync(config);
    writeFileSync(join(config, "host.json"), '{"schemaVersion":1,"runtime":{"default":"herdr","decided":true}}');
    const workers = join(config, "workers.yaml");
    const brief = join(home, "brief");
    writeFileSync(brief, "Check standalone backend choice");
    writeFileSync(workers, `schemaVersion: 1
backends:
  paseo: { enabled: true }
  herdr: { enabled: false }
`);
    const tools = join(home, "bin");
    runtimeTools(tools, ["paseo"]);
    const result = spawnSync(process.execPath, [
      join(import.meta.dirname, "../../../runtime/workers/job.mjs"),
      "start", "--key", "linked-default", "--brief", brief, "--checkout", home, "--json",
    ], {
      env: { HOME: home, PATH: tools, XDG_CONFIG_HOME: home,
        CAFFEINE_WORKER_CONFIG: workers, CAFFEINE_WORKER_STATE: state },
      encoding: "utf8", timeout: 5000,
    });
    expect(result.status).toBe(3);
    const output = JSON.parse(result.stdout);
    expect(output.error).toMatch(/herdr.*disabled/i);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test("a replayed start key reuses the saved runtime when the machine default cannot be resolved", () => {
  const f = nativeFixture();
  try {
    const start = (key: string, ...args: string[]) => f.run("job", "start", "--checkout", f.repo,
      "--key", key, "--brief", f.brief, "--json", ...args);
    const completed = start("completed", "--backend", "paseo");
    expect(completed.status, completed.stdout + completed.stderr).toBe(0);

    const store = openJobs(f.env.CAFFEINE_WORKER_STATE);
    let pending: string;
    try {
      const job = store.start({ checkout: f.repo, key: "pending", content: readFileSync(f.brief, "utf8"),
        runtime: { ...paseo, provider: "claude" }, explicitBackend: "paseo", pane: undefined });
      pending = job.id;
    } finally { store.close(); }

    const fresh = start("fresh");
    expect(fresh.status, fresh.stdout + fresh.stderr).toBe(3);
    expect(JSON.parse(fresh.stdout).error).toMatch(/Installed: .*herdr, orca/);
    const replay = start("completed");
    expect(replay.status, replay.stdout + replay.stderr).toBe(0);
    expect(JSON.parse(replay.stdout)).toEqual(JSON.parse(completed.stdout));
    expect(JSON.parse(replay.stdout)).not.toHaveProperty("route");
    const resumed = start("pending");
    expect(resumed.status, resumed.stdout + resumed.stderr).toBe(0);
    expect(JSON.parse(resumed.stdout)).toMatchObject({ id: pending, owner: "paseo", operation: { state: "completed" } });
    expect(JSON.parse(start("pending").stdout)).toEqual(JSON.parse(resumed.stdout));
    expect(readJobs(f.env.CAFFEINE_WORKER_STATE).jobs.map(row => row.id).sort())
      .toEqual([pending, JSON.parse(completed.stdout).id].sort());
  } finally { f.close(); }
});

test.each([false, true])("a pinned Codex role binds by label and keeps one launch (lost reply %s)", lostReply => {
  const f = nativeFixture();
  try {
    const route = { provider: "codex", model: "gpt-6.2-sol", effort: "medium" } as const;
    const pin = join(f.root, "routes.json");
    writeFileSync(pin, JSON.stringify({ runtime: "paseo", routes: resolveRoutes({ explicit: { build: { ...route, fast: false } } }) }));
    writeFileSync(join(f.home, "paseo-catalog.json"), JSON.stringify([{ id: route.model, thinkingOptionIds: [route.effort] }]));
    if (lostReply) writeFileSync(join(f.home, "paseo-lose-launch-reply"), "");
    const start = () => f.run("job", "start", "--role", "build", "--routes", pin,
      "--key", "k".repeat(200), "--brief", f.brief, "--json");
    const first = start();
    expect(first.status, first.stdout + first.stderr).toBe(0);
    const job = JSON.parse(first.stdout);
    const status = f.run("job", "status", job.id, "--json");
    expect(status.status, status.stdout + status.stderr).toBe(0);
    expect(JSON.parse(status.stdout)).toMatchObject({
      target: "paseo-1", operation: { state: "completed" },
      route: { role: "build", ...route, mode: "auto-review" },
    });
    expect(f.run("job", "status", job.id).stdout).toContain("route build · codex gpt-6.2-sol · medium · auto-review");
    expect(JSON.parse(readFileSync(join(f.home, "paseo.json"), "utf8")).labels)
      .toEqual(["caffeine.job=" + job.id, "caffeine.role=build"]);
    expect(readFileSync(join(f.home, "paseo-lookups"), "utf8")).toContain('"--label","caffeine.job=' + job.id + '"');
    const replay = start();
    expect(replay.status, replay.stdout + replay.stderr).toBe(0);
    expect(JSON.parse(replay.stdout).id).toBe(job.id);
    expect(readFileSync(join(f.home, "paseo-launches"), "utf8")).toBe("launch\n");
  } finally { f.close(); }
});

test.each([false, true])("a Paseo agent starts and sends to a checkout under HOME once (lost reply %s)", lostReply => {
  const f = nativeFixture();
  try {
    const checkout = join(f.home, "project");
    mkdirSync(checkout);
    Object.assign(f.env, { PASEO_AGENT_ID: "invoker", PASEO_WORKSPACE_ID: "workspace" });
    writeFileSync(join(f.home, "paseo-tilde-cwd"), "");
    writeFileSync(join(f.home, "paseo-agent-sender"), "");
    if (lostReply) writeFileSync(join(f.home, "paseo-lose-launch-reply"), "");
    const build = { provider: "codex", model: "gpt-6.2-sol", effort: "medium", fast: false } as const;
    const pin = join(f.root, "routes.json");
    writeFileSync(pin, JSON.stringify({ runtime: "paseo", routes: resolveRoutes({ explicit: { build } }) }));
    writeFileSync(join(f.home, "paseo-catalog.json"), JSON.stringify([{ id: build.model, thinkingOptionIds: [build.effort] }]));

    const hold = "Reply HOLDING.";
    const prompt = "Implement the confirmed change.";
    writeFileSync(f.brief, hold);
    const invoke = (...args: string[]) => {
      const result = f.run("job", ...args, "--json");
      expect(result.status, result.stdout + result.stderr).toBe(0);
      return JSON.parse(result.stdout);
    };
    const start = () => invoke("start", "--role", "build", "--routes", pin, "--checkout", checkout,
      "--key", "start-build", "--brief", f.brief);
    const job = start();
    expect(job).toMatchObject({ target: "paseo-1", operation: { seq: 1, state: "completed" } });
    expect(start().id).toBe(job.id);
    const send = () => invoke("send", job.id, "--key", "assign-build", prompt);
    expect(send()).toMatchObject({ operation: { seq: 2, state: "completed" } });
    expect(send()).toMatchObject({ operation: { seq: 2, state: "completed" } });
    expect(invoke("status", job.id)).toMatchObject({ target: "paseo-1", operation: { seq: 2, state: "completed" } });

    const state = JSON.parse(readFileSync(join(f.home, "paseo.json"), "utf8"));
    expect(state.items.filter((item: { name?: string }) => item.name === "agent_message")
      .map((item: { agentMessage: { text: string } }) => item.agentMessage.text.split("\n\n")[1])).toEqual([hold, prompt]);
    expect(readFileSync(join(f.home, "paseo-launches"), "utf8")).toBe("launch\n");
  } finally { f.close(); }
});

test.each([[false, false], [false, true], [true, false]])(
  "a Paseo agent starts and sends in the job checkout (same checkout %s, lost launch reply %s)",
  (sameCheckout, lostReply) => {
    const f = nativeFixture();
    try {
      const checkout = f.home;
      const caller = sameCheckout ? checkout : join(f.home, "caller");
      if (!sameCheckout) mkdirSync(caller);
      Object.assign(f.env, {
        PASEO_AGENT_ID: "invoker", PASEO_WORKSPACE_ID: "workspace", PASEO_AGENT_CWD: caller,
      });
      writeFileSync(join(f.home, "paseo-agent-sender"), "");
      writeFileSync(join(f.home, "paseo-tilde-cwd"), "");
      if (lostReply) writeFileSync(join(f.home, "paseo-lose-launch-reply"), "");
      const build = { provider: "codex", model: "gpt-6.2-sol", effort: "medium", fast: false } as const;
      const pin = join(f.root, "routes.json");
      writeFileSync(pin, JSON.stringify({ runtime: "paseo", routes: resolveRoutes({ explicit: { build } }) }));
      writeFileSync(join(f.home, "paseo-catalog.json"), JSON.stringify([{ id: build.model, thinkingOptionIds: [build.effort] }]));

      const hold = "Reply HOLDING.";
      const prompt = "Implement the confirmed change.";
      writeFileSync(f.brief, hold);
      const invoke = (...args: string[]) => {
        const result = f.run("job", ...args, "--json");
        expect(result.status, result.stdout + result.stderr).toBe(0);
        return JSON.parse(result.stdout);
      };
      const start = () => invoke("start", "--role", "build", "--routes", pin, "--checkout", checkout,
        "--key", "start-build", "--brief", f.brief);
      const started = start();
      expect(started).toMatchObject({ target: "paseo-1", operation: { seq: 1, state: "completed" } });
      const send = () => invoke("send", started.id, "--key", "assign-build", prompt);
      expect(start()).toMatchObject({ id: started.id, target: started.target, operation: started.operation });
      const sent = send();
      expect(sent).toMatchObject({ id: started.id, target: started.target, operation: { seq: 2, state: "completed" } });
      expect(send()).toMatchObject({ id: sent.id, target: sent.target, operation: sent.operation });
      expect(invoke("status", started.id)).toMatchObject({ id: sent.id, target: sent.target, operation: sent.operation });

      const argv = JSON.parse(readFileSync(join(f.home, "paseo-run-args"), "utf8"));
      const cwdIndex = argv.indexOf("--cwd");
      expect(argv.slice(cwdIndex, cwdIndex + 2)).toEqual(["--cwd", checkout]);
      if (sameCheckout) expect(argv).not.toContain("--new-workspace");
      else expect(argv.slice(cwdIndex + 2, cwdIndex + 4)).toEqual(["--new-workspace", "local"]);
      expect(readFileSync(join(f.home, "paseo-launches"), "utf8")).toBe("launch\n");
      const state = JSON.parse(readFileSync(join(f.home, "paseo.json"), "utf8"));
      expect(state.cwd).toBe(checkout);
      expect(state.labels.includes("caffeine.local-workspace=" + started.id)).toBe(!sameCheckout);
      expect(state.items.filter((item: { name?: string }) => item.name === "agent_message")
        .map((item: { agentMessage: { text: string } }) => item.agentMessage.text.split("\n\n")[1])).toEqual([hold, prompt]);
    } finally { f.close(); }
  },
);

function workspaceCleanupFixture(role?: "build") {
  const f = nativeFixture();
  try {
    const host = "127.0.0.1:6767";
    writeFileSync(f.env.CAFFEINE_WORKER_CONFIG, 'schemaVersion: 1\nbackends:\n  paseo: {enabled: true, host: "' + host + '"}\n');
    Object.assign(f.env, { PASEO_AGENT_ID: "invoker", PASEO_AGENT_CWD: f.home });
    writeFileSync(join(f.home, "paseo-lose-launch-reply"), "");
    const start = () => f.run("job", "start", "--key", "cleanup", "--brief", f.brief, "--json");
    const initial = openJobs(f.env.CAFFEINE_WORKER_STATE);
    const { id } = initial.start({ checkout: f.repo, key: "cleanup", content: readFileSync(f.brief, "utf8"),
      runtime: { ...paseo, host, provider: "claude", ...(role ? { role } : {}) }, explicitBackend: "paseo", pane: undefined });
    initial.close();
    const check = () => f.run("job", "status", id, "--workspace-cleanup", "--json");
    const refuse = (reason?: string) => {
      const result = check();
      expect(result.status, [reason, result.stdout, result.stderr].join("\n")).toBe(3);
      expect(JSON.parse(result.stdout)).toEqual({ error: "No verified Paseo workspace cleanup is available for this finished job." });
    };
    refuse();
    const bound = start();
    expect(bound.status, bound.stdout + bound.stderr).toBe(0);
    expect(JSON.parse(bound.stdout)).toMatchObject({ id, target: "paseo-1", operation: { state: "completed" } });
    expect(JSON.parse(start().stdout)).toMatchObject({ id, target: "paseo-1", operation: JSON.parse(bound.stdout).operation });
    refuse();
    const agentsFile = join(f.home, "paseo-agents.json");
    const agents = JSON.parse(readFileSync(agentsFile, "utf8"));
    const agent = { ...agents["paseo-1"], archivedAt: "2026-12-21T01:00:00Z" };
    const workspace = { workspaceId: agent.workspaceId, cwd: f.repo, isolation: "local", archivedAt: null };
    const labels = { "caffeine.local-workspace": id, ...(role ? { "caffeine.job": id, "caffeine.role": role } : {}) };
    const terminal = { id: "terminal-1", workspaceId: agent.workspaceId, cwd: f.repo, name: "shell" };
    const terminalsFile = join(f.home, "paseo-terminals.json");
    writeFileSync(terminalsFile, JSON.stringify([{ ...terminal, workspaceId: "wks_0000000000000002", cwd: f.home }]));
    const publish = (worker = agent, rows: unknown = [workspace], extra = {}) => {
      writeFileSync(agentsFile, JSON.stringify({ "paseo-1": worker, ...extra }));
      writeFileSync(join(f.home, "paseo-workspaces.json"), JSON.stringify(rows));
    };
    publish();
    return { f, host, id, check, refuse, agent, workspace, labels, terminal, terminalsFile, publish };
  } catch (error) {
    f.close();
    throw error;
  }
}

test("workspace cleanup requires consistent archived agent evidence", () => {
  const { f, host, id, check, refuse, agent, workspace, labels, publish } = workspaceCleanupFixture("build");
  try {
    const command = "paseo workspace archive " + agent.workspaceId + " --host '" + host + "'";
    const result = check();
    expect(result.status, result.stdout + result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({ archiveCommand: command });
    expect(f.run("job", "status", id, "--workspace-cleanup").stdout.trim()).toBe(command);
    const cases = [
      [{ ...agent, labels: [] }, [workspace], {}],
      [{ ...agent, filteredLabels: {} }, [workspace], {}],
      [{ ...agent, fullLabels: {} }, [workspace], {}],
      [{ ...agent, filteredLabels: { ...labels, "caffeine.job": "other-job" } }, [workspace], {}],
      [{ ...agent, fullLabels: { ...labels, "caffeine.role": "review" } }, [workspace], {}],
      [{ ...agent, archivedAt: null }, [workspace], {}],
      [{ ...agent, archivedAt: 1 }, [workspace], {}],
      [{ ...agent, archivedAt: "2026-02-31T01:00:00Z" }, [workspace], {}],
      [{ ...agent, status: "running" }, [workspace], {}],
      [{ ...agent, inspectOverrides: { Archived: false, ArchivedAt: null, Status: "running" } }, [workspace], {}],
      [{ ...agent, inspectOverrides: { ArchivedAt: "2026-12-22T01:00:00Z" } }, [workspace], {}],
      [{ ...agent, inspectId: "other" }, [workspace], {}],
      [{ ...agent, cwd: f.home }, [workspace], {}],
      [{ ...agent, workspaceId: "workspace;bad" }, [workspace], {}],
      [{ ...agent, workspaceId: "moved" }, [{ ...workspace, workspaceId: "moved" }], {}],
      [agent, [workspace], { background: { ...agent, labels: [], id: "background", archivedAt: null } }],
      [agent, [workspace], { other: { ...agent, id: "other" } }],
    ] as const;
    for (const [worker, rows, extra] of cases) {
      publish(worker, rows, extra);
      refuse(JSON.stringify({ worker, rows, extra }));
    }
    expect(readFileSync(join(f.home, "paseo-launches"), "utf8")).toBe("launch\n");
    expect(readFileSync(join(f.home, "paseo-sends"), "utf8").trim().split("\n")).toHaveLength(1);
    const lookups = readFileSync(join(f.home, "paseo-lookups"), "utf8").trim().split("\n").map(line => JSON.parse(line));
    expect(lookups).toContainEqual(["ls", "--global", "--all", "--label", "caffeine.local-workspace=" + id, "--host", host, "--json"]);
    expect(lookups).toContainEqual(["terminal", "ls", "--all", "--host", host, "--json"]);
  } finally { f.close(); }
});

test("workspace cleanup checks an ordinary launch's labels in both agent inventories", () => {
  const { f, host, id, check, refuse, agent, workspace, labels, publish } = workspaceCleanupFixture();
  try {
    expect(agent.labels).toEqual(["caffeine.local-workspace=" + id]);
    const unrelatedLabel = { "paseo.parent-agent-id": "invoker" };
    const worker = { ...agent, filteredLabels: { ...labels, ...unrelatedLabel }, fullLabels: { ...labels, ...unrelatedLabel } };
    const other = { ...agent, id: "other", cwd: f.home, workspaceId: "wks_0000000000000002", labels: [] };
    publish(worker, [workspace], { other: { ...other, fullLabels: { "caffeine.job": "other-job" } } });
    expect(JSON.parse(check().stdout)).toEqual({ archiveCommand: "paseo workspace archive " + workspace.workspaceId + " --host '" + host + "'" });
    for (const listing of ["filteredLabels", "fullLabels"] as const) {
      for (const extra of [{ "caffeine.job": "other-job" }, { "caffeine.job": id }, { "caffeine.role": "build" }]) {
        publish({ ...worker, [listing]: { ...worker[listing], ...extra } });
        refuse(listing + " " + JSON.stringify(extra));
      }
    }
    for (const claim of [labels, { "caffeine.job": id }]) {
      publish(worker, [workspace], { other: { ...other, fullLabels: claim } });
      refuse("another workspace claims " + JSON.stringify(claim));
    }
  } finally { f.close(); }
});

test("workspace cleanup checks physical checkout identity and refuses a replaced target", () => {
  const { f, check, refuse, agent, workspace, publish } = workspaceCleanupFixture();
  try {
    const other = { ...workspace, workspaceId: "wks_0000000000000002" };
    const stale = { ...workspace, workspaceId: "wks_0000000000000003", cwd: join(f.root, "missing") };
    for (const rows of [
      [],
      [null, workspace],
      [{ ...workspace, cwd: f.home }],
      [{ ...workspace, archivedAt: agent.archivedAt }],
      [{ ...workspace, isolation: "worktree" }],
      [workspace, other],
      [workspace, { ...other, archivedAt: "unknown" }],
      [workspace, workspace],
    ]) {
      publish(agent, rows);
      refuse(JSON.stringify(rows));
    }
    publish(agent, [workspace, { ...other, cwd: f.home }, stale]);
    expect(check().status).toBe(0);

    const alias = join(f.root, "alias");
    symlinkSync(f.repo, alias, "dir");
    publish(agent, [workspace, { ...other, cwd: alias }, stale]);
    refuse("second local workspace reaches the same checkout through a symlink");
    publish(agent, [{ ...workspace, cwd: alias }]);
    refuse("bound workspace path differs from the recorded checkout");
    const loop = join(f.root, "loop");
    symlinkSync(loop, loop);
    publish(agent, [workspace, { ...other, cwd: loop }]);
    refuse("unresolvable workspace path");

    publish();
    writeFileSync(join(f.home, "paseo-swap-checkout"), "");
    refuse("checkout replaced during terminal inventory");
    rmSync(f.repo, { recursive: true });
    renameSync(f.repo + "-original", f.repo);
    expect(check().status).toBe(0);

    renameSync(f.repo, f.repo + "-original");
    symlinkSync(f.home, f.repo, "dir");
    refuse("saved checkout was replaced by a symlink to another directory");
  } finally { f.close(); }
});

test("workspace cleanup refuses occupied or unreadable terminal inventory", () => {
  const { f, check, refuse, terminal, terminalsFile } = workspaceCleanupFixture();
  try {
    for (const inventory of [[terminal], [{ id: terminal.id, workspaceId: terminal.workspaceId }], {}, null]) {
      writeFileSync(terminalsFile, JSON.stringify(inventory));
      refuse("terminal inventory " + JSON.stringify(inventory));
    }
    rmSync(terminalsFile);
    refuse("terminal inventory unreadable");
    writeFileSync(terminalsFile, "[]");
    expect(check().status).toBe(0);
  } finally { f.close(); }
});

test("workspace cleanup requires a standalone job and contiguous complete receipts", () => {
  const { f, id, check, refuse, agent, workspace, publish } = workspaceCleanupFixture();
  try {
    const store = openJobs(f.env.CAFFEINE_WORKER_STATE);
    const db = new DatabaseSync(join(f.env.CAFFEINE_WORKER_STATE, "jobs.sqlite"));
    const lookupsFile = join(f.home, "paseo-lookups");
    try {
      const job = store.byId(id);
      const lookupsBefore = readFileSync(lookupsFile, "utf8");
      const setRuntime = db.prepare("UPDATE jobs SET runtime=? WHERE id=?");
      for (const options of [
        { host: "remote.example.org:6767" },
        { host: "localhost:65536" },
        { delivery: { id: "delivery", run: "run", role: "implementer" } },
        { advisory: true },
      ]) {
        setRuntime.run(JSON.stringify({ ...job.runtime, ...options }), id);
        refuse(JSON.stringify(options));
      }
      setRuntime.run(JSON.stringify(job.runtime), id);
      const setBinding = db.prepare("UPDATE jobs SET binding=? WHERE id=?");
      setBinding.run(JSON.stringify({ ...job.binding, workspaceId: "x" }), id);
      publish({ ...agent, workspaceId: "x" }, [{ ...workspace, workspaceId: "x" }]);
      refuse("invalid workspace ID agrees everywhere");
      setBinding.run(JSON.stringify(job.binding), id);
      publish();
      const adopted = store.adopt(job.checkout, job.runtime, job.binding!);
      const { op: adoptedOp } = store.claimSend(adopted.id, "request", "prompt", job.binding!, () => {});
      store.receipt(adopted.id, adoptedOp.seq, { input: "input", output: "output" });
      expect(f.run("job", "status", adopted.id, "--workspace-cleanup").status).toBe(3);
      expect(readFileSync(lookupsFile, "utf8")).toBe(lookupsBefore);
      const { op } = store.claimSend(id, "pending", "Still pending", job.binding!, () => {});
      refuse();
      store.receipt(id, op.seq, { input: "input", output: " \t\n" });
      refuse("whitespace-only receipt");
      db.prepare("UPDATE operations SET output=? WHERE job_id=? AND seq=?").run("output", id, op.seq);
      expect(check().status).toBe(0);
      const setSequence = db.prepare("UPDATE operations SET seq=? WHERE job_id=? AND seq=?");
      setSequence.run(3, id, 1);
      refuse("missing initial operation");
      setSequence.run(1, id, 3);
      setSequence.run(3, id, op.seq);
      refuse("operation sequence has a gap");
      setSequence.run(op.seq, id, 3);
      expect(check().status).toBe(0);
      setRuntime.run(JSON.stringify({ ...job.runtime, host: null }), id);
      expect(JSON.parse(check().stdout)).toEqual({ archiveCommand: "paseo workspace archive " + agent.workspaceId });
      Object.assign(f.env, { PASEO_HOST: "localhost:9999" });
      refuse("inherited host cannot override the default");
    } finally { db.close(); store.close(); }
  } finally { f.close(); }
});

test.each([false, true])("a Pi role binds and submits once without a launch mode (lost reply %s)", lostReply => {
  const f = nativeFixture();
  try {
    const route = { provider: "pi", model: "openai-codex/gpt-6.3-astra", effort: "high" } as const;
    const build = { ...route, fast: false };
    const routeArgs: string[] = [];
    if (lostReply) {
      const pin = join(f.root, "routes.json");
      writeFileSync(pin, JSON.stringify({ runtime: "paseo", routes: resolveRoutes({ explicit: { build } }) }));
      writeFileSync(join(f.home, "paseo-catalog.json"), JSON.stringify([{ id: route.model, thinkingOptionIds: [route.effort] }]));
      writeFileSync(join(f.home, "paseo-lose-launch-reply"), "");
      routeArgs.push("--routes", pin);
    } else {
      writeFileSync(join(f.host, "routes.json"), JSON.stringify({ schemaVersion: 1, roles: { build } }));
    }
    const start = () => f.run("job", "start", "--role", "build", "--key", "pi-build",
      "--brief", f.brief, "--json", ...routeArgs);
    const first = start();
    expect(first.status, first.stdout + first.stderr).toBe(0);
    const job = JSON.parse(first.stdout);
    const status = f.run("job", "status", job.id, "--json");
    expect(status.status, status.stdout + status.stderr).toBe(0);
    expect(JSON.parse(status.stdout)).toMatchObject({ target: "paseo-1", operation: { state: "completed" } });
    expect(JSON.parse(status.stdout).route).toEqual({ role: "build", ...route });
    const replay = start();
    expect(replay.status, replay.stdout + replay.stderr).toBe(0);
    expect(JSON.parse(replay.stdout)).toMatchObject({ id: job.id, operation: { state: "completed" } });
    const state = JSON.parse(readFileSync(join(f.home, "paseo.json"), "utf8"));
    expect(state).not.toHaveProperty("mode");
    expect(state.labels).toEqual(["caffeine.job=" + job.id, "caffeine.role=build"]);
    expect(readFileSync(join(f.home, "paseo-lookups"), "utf8")).toContain('"--label","caffeine.job=' + job.id + '"');
    expect(readFileSync(join(f.home, "paseo-launches"), "utf8")).toBe("launch\n");
    const prompts = state.items.filter((entry: { type: string }) => entry.type === "user_message");
    expect(prompts).toHaveLength(1);
    expect(prompts[0].text).toContain(readFileSync(f.brief, "utf8"));
  } finally { f.close(); }
});

test("job role rejects unsupported flags and starts the resolved host route", () => {
  const f = nativeFixture();
  try {
    const config = join(f.host, "routes.json");
    const route = { provider: "claude", model: "fixture-claude", effort: "none" };
    const save = (override: Record<string, unknown>) =>
      writeFileSync(config, JSON.stringify({ schemaVersion: 1, roles: { build: { ...route, ...override } } }));
    const start = (key: string, ...args: string[]) => f.run("job", "start", "--key", key, "--brief", f.brief, "--json", ...args);
    save({ fast: true });
    for (const [args, message] of [
      [["--role", "grill"], /worker role/],
      [["--role", "build", "--backend", "herdr"], /non-Paseo/],
      [["--role", "build", "--pane", "pane"], /--pane/],
      [["--routes", config], /requires --role/],
      [["--role", "build"], /standard speed/],
    ] as const) {
      const result = start("invalid", ...args);
      expect(result.status, result.stdout + result.stderr).toBe(3);
      expect(JSON.parse(result.stdout).error).toMatch(message);
    }
    save({ mode: "default" });
    expect(JSON.parse(start("invalid", "--role", "build").stdout).error).toContain("concrete mode");
    save({});
    const tooLong = start("k".repeat(201), "--role", "build");
    expect(tooLong.status).toBe(3);
    expect(JSON.parse(tooLong.stdout).error).toContain("200 characters");
    expect(existsSync(join(f.home, "paseo-launches"))).toBe(false);
    const started = start("valid", "--role", "build");
    expect(started.status, started.stdout + started.stderr).toBe(0);
    expect(JSON.parse(started.stdout).route).toEqual({ role: "build", ...route, mode: "auto" });
    expect(JSON.parse(readFileSync(join(f.home, "paseo.json"), "utf8")).thinking).toBeUndefined();
    expect(start("valid", "--role", "plan").status).toBe(3);
  } finally { f.close(); }
});

test.each([
  ["agent-overbuilding-audit", "Inventory tests and instructions", ""],
  ["tla-review", "Inventory TLA-ts models", "\n# Review base: origin/main\n# Review candidate: HEAD\n"],
])("the %s Blueprint previews and reaches a controlled worker as a complete brief", (name, label, inputs) => {
  const fixture = nativeFixture();
  try {
    const shipped = join(import.meta.dirname, "../../../blueprints", name + ".yaml");
    const content = readFileSync(shipped, "utf8") + inputs;
    writeFileSync(fixture.brief, content);
    const preview = fixture.run("board", "--blueprint", fixture.brief, "--view", "blueprint", "--snapshot");
    expect(preview.status, preview.stderr).toBe(0);
    expect(preview.stdout).toContain(label);

    const result = fixture.run("job", "start", "--checkout", fixture.repo, "--backend", "paseo",
      "--key", name + "-001", "--brief", fixture.brief, "--json");
    expect(result.status, result.stdout + result.stderr).toBe(0);
    const transcript = JSON.parse(readFileSync(join(fixture.home, "paseo.json"), "utf8"));
    const prompt = transcript.items.find((item: { type: string }) => item.type === "user_message").text;
    expect(prompt.slice(prompt.indexOf("\n\n") + 2)).toBe(content);
  } finally {
    fixture.close();
  }
});

test("simulated Paseo delivery workers refuse public sends and direct job retries", () => {
  const f = nativeFixture();
  try {
    const store = openJobs(f.env.CAFFEINE_WORKER_STATE);
    let id: string;
    try {
      id = store.start({
        checkout: f.repo, key: "delivery-start", content: readFileSync(f.brief, "utf8").trim(),
        runtime: { ...paseo, role: "build", delivery: { id: "owner", run: f.root, role: "implementer" } },
        explicitBackend: "paseo", pane: undefined,
      }).id;
    } finally { store.close(); }
    const status = f.run("job", "status", id, "--json");
    expect(status.status).toBe(2);
    expect(JSON.parse(status.stdout)).toMatchObject({
      delivery: { id: "owner", role: "implementer" },
      actions: ["status", "caffeine delivery resume"],
    });
    const sent = f.run("job", "send", id, "--key", "outside", "Unowned assignment.", "--json");
    expect(sent.status).toBe(3);
    expect(JSON.parse(sent.stdout).error).toContain("belongs to a delivery");
    for (const args of [[], ["--backend", "paseo"]])
      expect(f.run("job", "start", "--key", "delivery-start", "--brief", f.brief, "--json", ...args).status).toBe(3);
    expect(existsSync(join(f.home, "paseo-launches"))).toBe(false);
  } finally { f.close(); }
});
