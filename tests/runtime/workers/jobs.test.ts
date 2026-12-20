import { spawnSync } from "node:child_process";
import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  openJobs,
  readJobs,
  operationPrompt,
  operationSubmitted,
} from "@caffeine/core/jobs/store";
import type { Binding, Runtime } from "@caffeine/core/jobs/runtime";
import { runtimeTools } from "../fixtures/runtime-tools.ts";
import { nativeFixture } from "./native-harness-fixture.ts";

const paseo: Runtime = { backend: "paseo", enabled: true, host: null, provider: "pi" };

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
    const resumed = start("pending");
    expect(resumed.status, resumed.stdout + resumed.stderr).toBe(0);
    expect(JSON.parse(resumed.stdout)).toMatchObject({ id: pending, owner: "paseo", operation: { state: "completed" } });
    expect(JSON.parse(start("pending").stdout)).toEqual(JSON.parse(resumed.stdout));
    expect(readJobs(f.env.CAFFEINE_WORKER_STATE).jobs.map(row => row.id).sort())
      .toEqual([pending, JSON.parse(completed.stdout).id].sort());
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
