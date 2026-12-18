import { spawnSync } from "node:child_process";
import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  openJobs,
  readJobs,
  operationPrompt,
  operationSubmitted,
} from "../../src/workers/store.ts";
import type { Binding, Runtime } from "../../src/workers/runtime.ts";

const paseo: Runtime = { backend: "paseo", enabled: true, host: null, provider: "pi" };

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
          join(import.meta.dirname, "../../workers/job.mjs"),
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
