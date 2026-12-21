import { afterEach, expect, test } from "bun:test";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { RuntimeAdapter } from "@caffeine/core/jobs/runtime";
import { openJobs, operationSubmitted, readJobs } from "@caffeine/core/jobs/store";
import { createWorkflow, current, saveWorkflow, step } from "@caffeine/core/workflow/engine";
import { loop, tick } from "@caffeine/delivery/heartbeat";

const caffeine = join(import.meta.dirname, "../../../scripts/caffeine");
const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function fixture() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "caffeine-heartbeat-")));
  dirs.push(dir);
  const run = join(dir, "run");
  const jobs = join(dir, "jobs");
  mkdirSync(run);
  const put = (name: string, value: unknown) => writeFileSync(join(dir, name), JSON.stringify(value));
  const get = (name: string) => JSON.parse(readFileSync(join(dir, name), "utf8"));
  put("run/paseo-state.json", { settings: {} });
  put("coordinator", { Status: "idle", PendingPermissions: 0 });
  put("notify", { Status: "idle" });
  put("sent", []);
  writeFileSync(join(dir, "paseo"), `#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
const [action, target] = process.argv.slice(2);
const file = name => path.join(__dirname, name);
const get = name => JSON.parse(fs.readFileSync(file(name), "utf8"));
const put = (name, value) => fs.writeFileSync(file(name), JSON.stringify(value));
const print = value => console.log(JSON.stringify(value));
if (action === "inspect") {
  if (target === "notify" && fs.existsSync(file("kill-before-claim"))) {
    fs.unlinkSync(file("kill-before-claim"));
    process.kill(process.ppid, "SIGKILL");
  }
  const info = { Cwd: __dirname, Provider: "claude", Mode: "auto", ...get(target) };
  if (target === "notify" && fs.existsSync(file("notify-inspects-before-busy"))) {
    const remaining = get("notify-inspects-before-busy");
    if (remaining > 0) put("notify-inspects-before-busy", remaining - 1);
    else {
      fs.unlinkSync(file("notify-inspects-before-busy"));
      info.Status = "running";
    }
  }
  print(info);
} else if (action === "logs") {
  print({ items: fs.existsSync(file("hide-receipts")) ? [] : get("sent") });
} else if (action === "send") {
  if (fs.existsSync(file("kill-after-claim"))) process.kill(process.ppid, "SIGKILL");
  else {
    const sent = get("sent");
    const prompt = fs.readFileSync(process.argv[process.argv.indexOf("--prompt-file") + 1], "utf8");
    sent.push(
      { type: "user_message", text: prompt, messageId: "input-" + sent.length },
      { type: "assistant_message", text: "ack", messageId: "output-" + sent.length },
    );
    put("sent", sent);
    if (fs.existsSync(file("hold-send"))) {
      put("manual-sent", true);
      const flag = new Int32Array(new SharedArrayBuffer(4));
      while (fs.existsSync(file("hold-send"))) Atomics.wait(flag, 0, 0, 10);
    }
    if (fs.existsSync(file("lose-reply"))) process.exit(1);
  }
  print({});
} else process.exit(2);
`, { mode: 0o700 });
  const env = {
    PATH: dir + ":" + process.env.PATH,
    HOME: dir,
    XDG_CONFIG_HOME: dir,
    CAFFEINE_WORKER_STATE: jobs,
  };
  const cli = (...args: string[]) => spawnSync(caffeine, args, { cwd: dir, env, encoding: "utf8" });
  const tickArgs = ["heartbeat", "tick", "--run", run];
  const loopArgs = ["heartbeat", "run", "--run", run, "--every", "1m", "--expires-in", "1m"];
  const register = ["--coordinator", "coordinator", "--notify", "notify"];
  const callTick = (...args: string[]) => cli(...tickArgs, ...args);
  const baseline = () => {
    const result = callTick(...register);
    expect(result.status, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({ status: "idle", waiting: false });
    expect(get("sent")).toEqual([]);
  };
  const prompts = () => get("sent").filter((entry: { type: string }) => entry.type === "user_message");
  return { dir, run, jobs, put, get, env, cli, tickArgs, loopArgs, register, callTick, baseline, prompts };
}

test("heartbeat pins the run runtime and reports status and permission changes once", () => {
  const f = fixture();
  f.baseline();
  expect(f.callTick("--notify", "other").status).toBe(3);
  expect(f.callTick("--runtime", "herdr").status).toBe(3);
  expect(f.callTick().status).toBe(0);
  expect(f.prompts()).toHaveLength(0);
  f.put("coordinator", { Status: "running", PendingPermissions: 0 });
  expect(JSON.parse(f.callTick().stdout)).toEqual({ status: "running", waiting: false });
  expect(f.prompts()).toHaveLength(1);
  f.put("coordinator", { Status: "running", PendingPermissions: 1 });
  expect(JSON.parse(f.callTick().stdout)).toEqual({ status: "running", waiting: true });
  expect(f.callTick().status).toBe(0);
  expect(f.prompts()).toHaveLength(2);
  expect(f.prompts()[1].text).toContain("waiting on a permission prompt");
  expect(readJobs(f.jobs).jobs[0]?.operation?.state).toBe("completed");
});

test("job list and Workers snapshots hide heartbeat receivers and keep ordinary jobs visible", () => {
  const f = fixture();
  f.baseline();
  const { job } = f.get("run/heartbeat.json");
  expect(job).toMatch(/^j-adopt-/);
  expect(readJobs(f.jobs).jobs.map((row) => row.id)).toEqual([job]);

  const empty = f.cli("job", "list", "--json");
  expect(empty.status, empty.stderr).toBe(0);
  expect(JSON.parse(empty.stdout).jobs).toEqual([]);
  const text = f.cli("job", "list");
  expect(text.status, text.stderr).toBe(0);
  expect(text.stdout.trim()).toBe("No local jobs.");

  const store = openJobs(f.jobs);
  let ordinaryId: string;
  try {
    ordinaryId = store.start({
      checkout: f.dir,
      key: "ordinary",
      content: "Ordinary job",
      runtime: { backend: "paseo", enabled: true, host: null, provider: "claude" },
      explicitBackend: "paseo",
      pane: undefined,
    }).id;
  } finally {
    store.close();
  }
  for (const args of [[], ["--checkout", f.dir]]) {
    const list = f.cli("job", "list", "--json", ...args);
    expect(list.status, list.stderr).toBe(0);
    expect(JSON.parse(list.stdout).jobs.map((row: { id: string }) => row.id)).toEqual([ordinaryId]);
  }

  f.put("coordinator", { Status: "running" });
  expect(f.callTick().status).toBe(0);
  expect(f.prompts()).toHaveLength(1);
  expect(f.callTick().status).toBe(0);
  expect(f.prompts()).toHaveLength(1);

  const status = f.cli("job", "status", job, "--json");
  expect(status.status, status.stderr).toBe(0);
  expect(JSON.parse(status.stdout)).toMatchObject({ id: job, operation: { state: "completed", input: "input-0" } });
  expect(readJobs(f.jobs).jobs.map(row => row.id).sort()).toEqual([job, ordinaryId].sort());

  const snapshot = f.cli("board", "--view", "workers", "--snapshot");
  expect(snapshot.status, snapshot.stderr).toBe(0);
  expect(snapshot.stdout).toContain(ordinaryId);
  expect(snapshot.stdout).not.toContain(job);
  expect(snapshot.stdout).not.toContain("receipt input-0");
});

test("registration uses required checks or an explicit runtime and refuses unsupported adapters", () => {
  const f = fixture();
  rmSync(join(f.run, "paseo-state.json"));
  expect(f.callTick(...f.register).stderr).toContain("Pass --runtime");
  for (const runtime of ["herdr", "orca"]) {
    f.put("run/required-checks.json", { runtime });
    const result = f.callTick(...f.register);
    expect(result.status).toBe(3);
    expect(result.stderr).toContain(runtime + " does not support");
  }
  rmSync(join(f.run, "required-checks.json"));
  expect(f.callTick(...f.register, "--runtime", "paseo").status).toBe(0);
  expect(f.callTick().status).toBe(0);
});

for (const session of ["coordinator", "notify"]) {
  test(`heartbeat keeps using the adopted ${session} after an effort change`, () => {
    const f = fixture();
    f.put(session, { Status: "idle", Thinking: "high" });
    f.baseline();
    f.put(session, { Status: "idle", Thinking: "medium" });
    f.put("coordinator", { ...f.get("coordinator"), Status: "running", PendingPermissions: 1 });
    const result = f.callTick();
    expect(result.status, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({ status: "running", waiting: true });
    expect(f.callTick().status).toBe(0);
    expect(f.prompts()).toHaveLength(1);
    expect(f.prompts()[0].text).toContain("waiting on a permission prompt");
  });
}

test("a busy notify session receives the latest pending change when it becomes idle", () => {
  const f = fixture();
  f.baseline();
  f.put("notify", { Status: "running" });
  f.put("coordinator", { Status: "running" });
  expect(f.callTick().status).toBe(0);
  expect(f.prompts()).toHaveLength(0);
  f.put("coordinator", { Status: "idle", PendingPermissions: ["permission-id"] });
  expect(f.callTick().status).toBe(0);
  f.put("notify", { Status: "idle" });
  expect(f.callTick().status).toBe(0);
  expect(f.callTick().status).toBe(0);
  expect(f.prompts()).toHaveLength(1);
  expect(f.prompts()[0].text).toContain("status is idle");
  expect(f.prompts()[0].text).toContain("waiting on a permission prompt");
});

for (const newerChange of [false, true]) {
  test(`a busy send preflight is retried with the ${newerChange ? "newer" : "same"} change`, () => {
    const f = fixture();
    f.baseline();
    f.put("coordinator", { Status: "running" });
    f.put("notify-inspects-before-busy", 1);
    expect(f.callTick().status).toBe(0);
    expect(readJobs(f.jobs).jobs[0]?.operation).toMatchObject({
      state: "refused", input: null, failure: "Paseo worker is busy.",
    });
    expect(f.prompts()).toHaveLength(0);
    if (newerChange) f.put("coordinator", { Status: "running", PendingPermissions: 1 });
    expect(f.callTick().status).toBe(0);
    expect(f.callTick().status).toBe(0);
    expect(f.prompts()).toHaveLength(1);
    expect(f.prompts()[0].text).toContain(newerChange ? "waiting on a permission prompt" : "no permission prompt is pending");
  });
}

test("an unknown send outcome blocks subsequent prompts until the original receipt is visible", () => {
  const f = fixture();
  f.baseline();
  f.put("coordinator", { Status: "running" });
  f.put("lose-reply", true);
  f.put("hide-receipts", true);
  expect(f.callTick().status).toBe(0);
  expect(readJobs(f.jobs).jobs[0]?.operation?.state).toBe("submitting");
  expect(f.prompts()).toHaveLength(1);
  expect(f.callTick().status).toBe(0);
  f.put("coordinator", { Status: "running", PendingPermissions: 1 });
  expect(f.callTick().status).toBe(0);
  expect(f.callTick().status).toBe(0);
  expect(f.prompts()).toHaveLength(1);
  rmSync(join(f.dir, "hide-receipts"));
  rmSync(join(f.dir, "lose-reply"));
  expect(f.callTick().status).toBe(0);
  expect(f.callTick().status).toBe(0);
  expect(f.prompts()).toHaveLength(2);
  expect(f.prompts()[1].text).toContain("waiting on a permission prompt");
});

for (const interruption of ["kill-before-claim", "kill-after-claim", "lose-reply"]) {
  test(`heartbeat recovers ${interruption} using the original operation claim`, () => {
    const f = fixture();
    f.baseline();
    f.put("coordinator", { Status: "running" });
    f.put(interruption, true);
    const interrupted = f.callTick();
    expect(interrupted.signal).toBe(interruption === "lose-reply" ? null : "SIGKILL");
    const { job } = f.get("run/heartbeat.json");
    const { pending } = f.get("run/heartbeat-state.json");
    expect(operationSubmitted(f.jobs, job, pending.key)).toBe(interruption !== "kill-before-claim");
    rmSync(join(f.dir, interruption), { force: true });
    expect(f.callTick().status).toBe(0);
    expect(f.prompts()).toHaveLength(interruption === "kill-after-claim" ? 0 : 1);
    f.put("coordinator", { Status: "idle" });
    expect(f.callTick().status).toBe(0);
    expect(f.prompts()).toHaveLength(interruption === "kill-after-claim" ? 0 : 2);
  });
}

async function until(predicate: () => boolean) {
  for (let i = 0; i < 200; i++) {
    if (predicate()) return;
    await delay(10);
  }
  throw new Error("Timed out waiting for the child process.");
}

test("a second loop exits immediately and a dead loop releases the lock", async () => {
  const f = fixture();
  const child = spawn(caffeine, [...f.loopArgs, ...f.register], { cwd: f.dir, env: f.env });
  const exit = new Promise(resolve => child.once("exit", resolve));
  try {
    await until(() => existsSync(join(f.run, "heartbeat-state.json")));
    const second = f.cli(...f.loopArgs);
    expect(second.status, second.stderr).toBe(0);
    expect(JSON.parse(second.stdout)).toEqual({ status: "already-running" });
  } finally {
    child.kill("SIGKILL");
    await exit;
  }
  expect(f.cli(...f.loopArgs, "--expires-in", "1s").stdout).toContain('"status":"idle"');
});

test("job send and heartbeat serialize different keys on the same bound job", async () => {
  const f = fixture();
  f.baseline();
  const { job } = f.get("run/heartbeat.json");
  f.put("hold-send", true);
  const child = spawn(caffeine, ["job", "send", job, "--key", "manual", "Manual prompt"], { cwd: f.dir, env: f.env });
  const exit = new Promise(resolve => child.once("exit", resolve));
  try {
    await until(() => existsSync(join(f.dir, "manual-sent")));
    // Keep the manual turn pending until after the tick attempts its claim.
    f.put("notify", { Status: "running" });
    f.put("coordinator", { Status: "running" });
    expect(f.callTick().status).toBe(0);
    expect(f.callTick().status).toBe(0);
  } finally {
    f.put("notify", { Status: "idle" });
    rmSync(join(f.dir, "hold-send"));
    expect(await exit).toBe(0);
  }
  expect(f.callTick().status).toBe(0);
  expect(f.callTick().status).toBe(0);
  expect(f.prompts()).toHaveLength(2);
  expect(f.prompts()[0].text).toContain("Manual prompt");
  expect(f.prompts()[1].text).toContain("Heartbeat");
});

function finish(run: string) {
  let flow = createWorkflow({ runtime: "paseo", target: "local", checkpoints: ["CP1"], requiredChecks: [] });
  for (let i = 0; i < 10 && flow.stage !== "end"; i++) {
    flow = step(flow, "pass", current(flow).action === "plan" ? undefined : "a".repeat(40));
  }
  expect(flow.stage).toBe("end");
  saveWorkflow(run, flow);
}

test("loop skips missed times, stops at expiry, and observes only through its injected adapter", async () => {
  const f = fixture();
  f.baseline();
  let now = 0;
  const times: number[] = [];
  const sleeps: number[] = [];
  const unused = () => { throw new Error("Unexpected runtime action."); };
  const adapter: RuntimeAdapter = {
    launch: unused, find: unused, adopt: unused, submit: unused, receipt: unused,
    async observe(_job, binding) {
      expect(binding.target).toBe("coordinator");
      times.push(now);
      now += 125_000;
      return { status: "idle", send: true, at: "unused" };
    },
  };
  const deps = {
    async adapter(runtime: string) {
      expect(runtime).toBe("paseo");
      return adapter;
    },
    now: () => now,
    async sleep(ms: number) { sleeps.push(ms); now += ms; },
    send: unused,
  };
  const options = { every: 60_000, expiresIn: 320_000, report: (value: unknown) => expect(value).toEqual({ status: "idle", waiting: false }) };
  await tick(f.run, {}, deps);
  now = 0;
  times.length = 0;
  await loop(f.run, options, deps);
  expect(times).toEqual([0, 185_000]);
  expect(sleeps).toEqual([60_000, 10_000]);
  now = 0;
  times.length = 0;
  await loop(f.run, options, { ...deps, async sleep() { finish(f.run); } });
  expect(times).toEqual([0]);
  await loop(f.run, options, { ...deps, adapter: unused });
});

test("heartbeat validates duration limits at the CLI before touching the run", () => {
  const f = fixture();
  for (const [flag, value] of [["every", "0m"], ["every", "61m"], ["every", "30s"], ["expires-in", "25h"]] as const) {
    const result = f.cli(...f.loopArgs, "--" + flag, value);
    expect(result.status).toBe(3);
    expect(result.stderr).toContain("--" + flag);
  }
  expect(existsSync(join(f.run, "heartbeat.json"))).toBe(false);
  finish(f.run);
  for (const interval of ["1m", "60m"]) {
    expect(f.cli(...f.loopArgs, "--every", interval, "--expires-in", "24h").status).toBe(0);
  }
});

test("heartbeat state survives stdout sent to /dev/null, closed, or a pipe without readers", () => {
  const f = fixture();
  f.baseline();
  for (const [index, redirect] of [">/dev/null", ">&-", "| true"].entries()) {
    f.put("coordinator", { Status: "status-" + index });
    const result = spawnSync("bash", ["-o", "pipefail", "-c", '"$@" ' + redirect, "--", caffeine, ...f.tickArgs], {
      cwd: f.dir, env: f.env, encoding: "utf8",
    });
    expect(result.status, result.stderr).toBe(0);
    expect(f.get("run/heartbeat-state.json").last.status).toBe("status-" + index);
  }
  expect(f.prompts()).toHaveLength(3);
});
