import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { isAbsolute, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { nativeFixture } from "./native-harness-fixture.ts";
import { openJobs } from "@caffeine/core/jobs/store";

const hosts = ["herdr", "orca"] as const;
const roles = ["planner", "builder", "fixer", "required reviewer", "optional reviewer"] as const;
const endings = ["completed", "launch READY", "managed READY", "accepted prompt"] as const;
type Host = typeof hosts[number];
type Role = typeof roles[number];
type Ending = typeof endings[number];
type Fixture = ReturnType<typeof nativeFixture>;
const slots = {
  planner: { herdr: "w1:p4", orca: "plan", kind: "plan" },
  builder: { herdr: "w1:p1", orca: "build", kind: "build" },
  fixer: { herdr: "w1:p5", orca: "fix", kind: "build" },
  "required reviewer": { herdr: "w1:p2", orca: "review", kind: "review" },
  "optional reviewer": { herdr: "w1:p6", orca: "", kind: "review" },
} as const;
const claude = { provider: "claude", model: "claude-fixture", effort: "low" };
const codex = { provider: "codex", model: "codex-fixture", effort: "low" };

function configure(f: Fixture, notes?: "advisory" | "required", pi = false) {
  if (notes && !f.trusted.repos["org/native"].slots.herdr.reviewers.includes("w1:p6")) {
    f.trusted.repos["org/native"].slots.herdr.reviewers.push("w1:p6");
    writeFileSync(join(f.host, "host.json"), JSON.stringify(f.trusted));
  }
  writeFileSync(f.task, JSON.stringify({
    requiredChecks: ["unit"],
    ...(notes ? { reviewScopes: [{ id: "notes", mode: notes }] } : {}),
    routes: { plan: claude, build: codex, "build-mechanical": claude,
      review: pi ? { provider: "pi", model: "openai-codex/fixture", effort: "low" } : claude },
  }));
}

function startArgs(f: Fixture, host: Host, run: string, budget: string, reviewers: string[] = []) {
  return ["blueprint", "run", "delivery", "--repo", f.repo, "--task", f.task,
    "--brief", f.brief, "--runtime", host, "--run", join(f.root, run),
    "--max-attempts", budget, "--wait-ms", "12000", "--json", ...reviewers.flatMap(pane => ["--reviewer-pane", pane])];
}
function start(f: Fixture, host: Host, run: string, budget = "1", reviewers: string[] = []) {
  return f.run(...startArgs(f, host, run, budget, reviewers));
}

function expectStatus(result: Pick<ReturnType<Fixture["run"]>, "status" | "stdout" | "stderr">, status: number) {
  expect([result.status, result.status === status ? "" : result.stdout + result.stderr]).toEqual([status, ""]);
}

function deliver(f: Fixture, host: Host, role: Role, run: string, status: number) {
  if (role === "fixer") {
    writeFileSync(join(f.home, "reject-native-review"), "once");
    expectStatus(start(f, host, run, "2"), 1);
    expectStatus(f.run("delivery", "correct", "--run", join(f.root, run), "--brief", f.brief,
      "--wait-ms", "12000", "--json"), status);
  } else {
    expectStatus(start(f, host, run), status);
  }
}

function slot(f: Fixture, run: string, pane: string) {
  const db = new DatabaseSync(join(f.env.CAFFEINE_WORKER_STATE, "jobs.sqlite"), { readOnly: true });
  try {
    return db.prepare(`SELECT j.id, j.launch, j.session_file, j.pane_key IS NOT NULL AS held, o.seq, o.state, o.input
      FROM jobs j JOIN operations o ON o.job_id=j.id
      WHERE json_extract(j.runtime, '$.delivery.run')=? AND j.pane=?
        AND o.seq=(SELECT MAX(seq) FROM operations WHERE job_id=j.id)`)
      .get(join(f.root, run), pane);
  } finally { db.close(); }
}

const cases: { host: Host; role: Role; ending: Ending }[] =
  hosts.flatMap(host => roles.flatMap(role => endings.map(ending => ({ host, role, ending }))));

for (const { host, role, ending } of cases) {
  const title = `recovery case: native release table ${host} / ${role} / ${ending}`;
  if (role === "optional reviewer") {
    test.skip(title + " (native-managed delivery skips optional reviewers)", () => {});
    continue;
  }
  test(title, () => {
    const f = nativeFixture();
    try {
      const target = slots[role];
      const pane = target[host];
      const kind = ending === "launch READY" ? "launch-ready"
        : ending === "managed READY" ? "managed-ready" : target.kind;
      configure(f);
      if (ending !== "completed")
        writeFileSync(join(f.home, "interrupt-native-slot"), JSON.stringify({ pane, kind }));
      deliver(f, host, role, "first", ending === "completed" ? 0 : 2);
      expect(f.calls().some(call => call.pane === pane && call.kind === (ending === "completed" ? target.kind : kind) &&
        call.interrupted === (ending !== "completed"))).toBe(true);
      const first = slot(f, "first", pane);
      expect(first?.id).toBeString();
      writeFileSync(join(f.repo, "code.txt"), "original\n");
      configure(f);
      deliver(f, host, role, "next", 0);
      expect(slot(f, "first", pane)).toMatchObject({ id: first?.id, held: 0,
        state: ending === "completed" ? "completed" : "refused" });
      expect(slot(f, "first", pane)?.input).toBeString();
      expect(slot(f, "next", pane)?.id).not.toBe(first?.id);
      expect(slot(f, "next", pane)?.id).toBeString();
    } finally { f.close(); }
  }, 30000);
}

test("native release table keeps a completed persistent Pi worker reserved", () => {
  const f = nativeFixture();
  const pane = slots["required reviewer"].herdr;
  try {
    configure(f, undefined, true);
    expectStatus(start(f, "herdr", "first"), 0);
    expect(slot(f, "first", pane)).toMatchObject({ held: 1, state: "completed" });
    writeFileSync(join(f.repo, "code.txt"), "original\n");
    const blocked = start(f, "herdr", "blocked");
    expectStatus(blocked, 3);
    expect(blocked.stdout).toContain("Worker pane or slot is reserved by another job");
    expect(slot(f, "first", pane)?.held).toBe(1);
  } finally { f.close(); }
}, 20000);

test("recovery case: native release table closes a terminal rejection with no budget to correct", () => {
  const f = nativeFixture();
  try {
    configure(f);
    writeFileSync(join(f.home, "reject-native-review"), "once");
    expectStatus(start(f, "herdr", "first"), 1);
    expectStatus(f.run("delivery", "correct", "--run", join(f.root, "first"), "--brief", f.brief, "--json"), 3);
    expect(slot(f, "first", slots["required reviewer"].herdr)).toMatchObject({ held: 0, state: "completed" });
    writeFileSync(join(f.repo, "code.txt"), "original\n");
    expectStatus(start(f, "herdr", "next"), 0);
  } finally { f.close(); }
}, 20000);


function heldPanes(f: Fixture, run: string) {
  const db = new DatabaseSync(join(f.env.CAFFEINE_WORKER_STATE, "jobs.sqlite"), { readOnly: true });
  try {
    return db.prepare("SELECT pane FROM jobs WHERE json_extract(runtime, '$.delivery.run')=? AND pane_key IS NOT NULL ORDER BY pane")
      .all(join(f.root, run)).map(row => row.pane);
  } finally { db.close(); }
}

function installReceiptFault(f: Fixture, pane: string) {
  const hook = join(f.root, "receipt-fault.cjs");
  writeFileSync(hook, `
const fs = require("node:fs"), path = require("node:path");
const original = fs.readFileSync;
fs.readFileSync = function(file, ...args) {
  if (typeof file === "string" && file.endsWith(".release.json")) {
    const db = new (require("node:sqlite").DatabaseSync)(path.join(process.env.CAFFEINE_WORKER_STATE,"jobs.sqlite"), {readOnly:true});
    const row = db.prepare("SELECT pane FROM jobs WHERE session_file=?").get(file.slice(0,-13));
    db.close();
    if (row?.pane === ${JSON.stringify(pane)}) throw Object.assign(new Error("EACCES release receipt " + file), {code:"EACCES"});
  }
  return original.call(this, file, ...args);
};
require("node:module").syncBuiltinESMExports();
`);
  Object.assign(f.env, { NODE_OPTIONS: "--require=" + hook });
}

test("recovery case: unreadable pane inventory holds just that job after PASS", () => {
  const f = nativeFixture(), pane = slots["required reviewer"].herdr;
  const fault = join(f.home, "unreadable-pane-after-close");
  try {
    configure(f, "advisory");
    writeFileSync(fault, pane);
    const first = start(f, "herdr", "first");
    expectStatus(first, 0);
    expect(JSON.parse(first.stdout).verdict).toBe("PASS");
    expect(first.stderr).toContain("Native slot cleanup deferred");
    expect(heldPanes(f, "first")).toEqual([pane]);
    unlinkSync(fault);
    writeFileSync(join(f.repo, "code.txt"), "original\n");
    expectStatus(start(f, "herdr", "next"), 0);
    expect(heldPanes(f, "first")).toEqual([]);
  } finally { f.close(); }
}, 20000);


const skipReason = "Native Claude Code and Codex delivery reserves its slots for required reviewers.";
function writeFlag(f: Fixture, name: string) {
  const flag = join(f.home, name), temp = flag + ".tmp-" + process.pid;
  writeFileSync(temp, "yes");
  renameSync(temp, flag);
}
const jobsFile = (f: Fixture) => join(f.env.CAFFEINE_WORKER_STATE, "jobs.sqlite");

function controller(f: Fixture, run: string) {
  const hash = createHash("sha256").update(join(f.root, run)).digest("hex");
  return new DatabaseSync(join(f.env.CAFFEINE_WORKER_STATE, "delivery-" + hash + ".sqlite"), { timeout: 1000 });
}

function persisted(f: Fixture, run: string) {
  const db = controller(f, run);
  try { return JSON.parse(String(db.prepare("SELECT data FROM delivery").get()?.data)); }
  finally { db.close(); }
}

function resume(f: Fixture, run: string, wait = "12000") {
  return f.run("delivery", "resume", "--run", join(f.root, run), "--wait-ms", wait, "--json");
}

function runAsync(f: Fixture, args: string[]) {
  const child = spawn(join(import.meta.dirname, "../../../scripts/caffeine"), args, {
    cwd: f.repo, env: f.env, timeout: 60000, killSignal: "SIGKILL",
  });
  let stdout = "", stderr = "";
  child.stdout.on("data", chunk => { stdout += chunk; });
  child.stderr.on("data", chunk => { stderr += chunk; });
  const done = new Promise<{ status: number | null; stdout: string; stderr: string }>((resolve, reject) => {
    child.once("error", reject);
    child.once("close", status => resolve({ status, stdout, stderr }));
  });
  return { child, done };
}

async function awaitFlag(f: Fixture, name: string, timeout = 6000) {
  const path = join(f.home, name), deadline = Date.now() + timeout;
  while (!existsSync(path) && Date.now() < deadline) await delay(20);
  expect(existsSync(path)).toBe(true);
  return readFileSync(path, "utf8");
}

async function awaitDirectoryFlag(f: Fixture, name: string, timeout: number) {
  const directory = await awaitFlag(f, name, timeout);
  if (!isAbsolute(directory) || !statSync(directory, { throwIfNoEntry: false })?.isDirectory()) {
    throw new Error(`Expected an existing absolute directory in ${name}, got ${JSON.stringify(directory)}`);
  }
  return directory;
}

function hook(f: Fixture, body: string) {
  const file = join(f.root, "controller-fault.cjs");
  writeFileSync(file, `
const fs = require("node:fs"), path = require("node:path"), cp = require("node:child_process"), sqlite = require("node:sqlite");
const home = process.env.HOME, state = process.env.CAFFEINE_WORKER_STATE;
const writeMarker = fs.writeFileSync, publishMarker = fs.renameSync;
const mark = (name, value = "yes") => {
  const flag = path.join(home,name), temp = flag + ".tmp-" + process.pid;
  writeMarker(temp,value);
  publishMarker(temp,flag);
};
const seen = name => fs.existsSync(path.join(home,name));
function pause(flag, ms = 24000) {
  const ending = Date.now() + ms, waiter = new Int32Array(new SharedArrayBuffer(4));
  while (!seen(flag) && Date.now() < ending) Atomics.wait(waiter,0,0,20);
  if (!seen(flag)) throw new Error("Fixture timed out waiting for " + flag);
}
function isIntent(file, pane, phase) {
  if (typeof file !== "string" || !/\\/intent\\.json\\.[a-f0-9-]+$/.test(file)) return false;
  const turn = path.basename(path.dirname(file));
  if (phase === "launch" ? turn !== "ready" : !/^[a-f0-9]{64}$/.test(turn)) return false;
  const id = path.basename(path.dirname(path.dirname(file))).slice(0,-6);
  const db = new sqlite.DatabaseSync(path.join(state,"jobs.sqlite"), {readOnly:true,timeout:1000});
  try { return db.prepare("SELECT pane FROM jobs WHERE id=?").get(id)?.pane === pane; }
  finally { db.close(); }
}
const exec = sqlite.DatabaseSync.prototype.exec;
${body}
require("node:module").syncBuiltinESMExports();
`);
  Object.assign(f.env, { NODE_OPTIONS: "--require=" + file });
}

function unhook(f: Fixture) { Reflect.deleteProperty(f.env, "NODE_OPTIONS"); }
const reviewPane = slots["required reviewer"].herdr;
const advisoryPane = slots["optional reviewer"].herdr;
const callsAt = (f: Fixture, pane: string = reviewPane) => f.calls().filter(call => call.pane === pane).map(call => call.kind);
const intentDir = (f: Fixture, id: string) => join(f.env.CAFFEINE_WORKER_STATE, id + "-turns");
function intents(f: Fixture, id: string) {
  const root = intentDir(f, id);
  if (!existsSync(root)) return [];
  return readdirSync(root).filter(turn => existsSync(join(root, turn, "intent.json"))).sort();
}

test("recovery case: S1 native Herdr skips advisory work with a spare pane", () => {
  const f = nativeFixture();
  try {
    configure(f, "advisory");
    expectStatus(start(f, "herdr", "first"), 0);
    expect(slot(f, "first", advisoryPane)).toBeUndefined();
    const { plan } = persisted(f, "first");
    expect(plan.skipped.notes).toBe(skipReason);
    expect(plan.assignments.map((a: { mode: string }) => a.mode)).toEqual(["required"]);
  } finally { f.close(); }
}, 22000);

function legacyArgs(f: Fixture, host: Host) {
  const raw = readFileSync(f.env.CAFFEINE_WORKER_CONFIG, "utf8").trim().split("\n");
  const selected = raw.find(line => line.includes(host + ": "))!.replace("enabled: true", "enabled: true, provider: openai-codex, model: fixture");
  writeFileSync(f.env.CAFFEINE_WORKER_CONFIG, [...raw.slice(0, 2), selected, ""].join("\n"));
  writeFileSync(f.task, JSON.stringify({ requiredChecks: ["unit"], reviewScopes: [{ id: "notes", mode: "advisory" }] }));
  return ["delivery", "start", "--repo", f.repo, "--task", f.task, "--brief", f.brief, "--run", join(f.root, "legacy"),
    "--runtime", host, "--checks", f.checks, "--wait-ms", "0", "--json",
    ...(host === "herdr" ? ["--implementer-pane", "w1:p1", "--reviewer-pane", reviewPane, "--reviewer-pane", advisoryPane] : [])];
}

test("recovery case: S2 default and saved legacy Herdr Pi keep their advisory reviewer", () => {
  const f = nativeFixture();
  try {
    writeFlag(f, "pi-build");
    expectStatus(f.run(...legacyArgs(f, "herdr")), 2);
    expect(persisted(f, "legacy").nativeProfiles).toBeUndefined();
    expectStatus(resume(f, "legacy"), 0);
    const saved = persisted(f, "legacy");
    expect(saved.nativeProfiles).toBeUndefined();
    expect(saved.advisoryReviewer.job).toBe(slot(f, "legacy", advisoryPane)?.id as string);
    expect(saved.plan.assignments.map((a: { mode: string }) => a.mode)).toEqual(["required", "advisory"]);
    expect(f.calls().some(call => call.name === "pi" && call.prompt.includes(":reviewer:1"))).toBe(true);
  } finally { f.close(); }
}, 22000);

test("recovery case: legacy Orca Pi inventory refusal resets the same launch before retry", () => {
  const f = nativeFixture();
  try {
    const args = legacyArgs(f, "orca");
    writeFlag(f, "fail-orca-inventory");
    expectStatus(f.run(...args), 3);
    const saved = persisted(f, "legacy");
    expect(saved.nativeProfiles).toBeUndefined();
    const pane = "review-" + saved.id;
    const job = slot(f, "legacy", pane);
    expect(job).toMatchObject({ launch: "new", state: "ready" });
    expectStatus(resume(f, "legacy", "0"), 2);
    expect(slot(f, "legacy", pane)).toMatchObject({ id: job?.id, launch: "bound", state: "completed" });
  } finally { f.close(); }
}, 22000);

for (const phase of ["launch", "managed"] as const) {
  for (const short of [true, false]) {
    test(`recovery case: R1 ${phase} writer contention ${short ? "clears within the invocation" : "exceeds the retry bound"}`, async () => {
      const f = nativeFixture();
      let client: ReturnType<typeof runAsync> | undefined;
      let lock: DatabaseSync | undefined;
      try {
        configure(f);
        hook(f, `
const write = fs.writeFileSync;
fs.writeFileSync = function(file, ...args) {
  if (!seen("preparing") && isIntent(file, ${JSON.stringify(reviewPane)}, ${JSON.stringify(phase)})) {
    mark("preparing");
    pause("admit");
  }
  return write.call(this,file,...args);
};
sqlite.DatabaseSync.prototype.exec = function(sql) {
  try { return exec.call(this,sql); }
  catch(error) {
    if (sql === "BEGIN IMMEDIATE" && error.errcode === 5 && seen("preparing")) mark("busy");
    throw error;
  }
};
`);
        client = runAsync(f, startArgs(f, "herdr", "first", "3"));
        unhook(f);
        await awaitFlag(f, "preparing");
        lock = new DatabaseSync(jobsFile(f));
        lock.exec("BEGIN IMMEDIATE");
        writeFlag(f, "admit");
        await awaitFlag(f, "busy", 19000);
        const row = slot(f, "first", reviewPane);
        expect(row).toMatchObject({ launch: phase === "launch" ? "new" : "bound", state: "ready" });
        expect(intents(f, String(row?.id))).toEqual(phase === "launch" ? [] : ["ready"]);
        if (!short) {
          expectStatus(await client.done, 3);
          expect(callsAt(f)).toEqual(phase === "launch" ? [] : ["launch-ready"]);
        }
        lock.close();
        lock = undefined;
        expectStatus(short ? await client.done : resume(f, "first"), 0);
        expect(callsAt(f)).toEqual(["launch-ready", "managed-ready", "review"]);
      } finally {
        lock?.close();
        writeFlag(f, "admit");
        client?.child.kill();
        await client?.done;
        f.close();
      }
    }, 45000);

    test(`recovery case: R2 ${phase} read-only intent directory ${short ? "repairs within the invocation" : "remains pending"}`, async () => {
      const f = nativeFixture();
      try {
        configure(f);
        hook(f, `
const write = fs.writeFileSync;
fs.writeFileSync = function(file, ...args) {
  if (seen("sealed") || !isIntent(file,${JSON.stringify(reviewPane)},${JSON.stringify(phase)}))
    return write.call(this,file,...args);
  const dir = path.dirname(file);
  mark("sealed",dir);
  fs.chmodSync(dir,0o500);
  try { return write.call(this,file,...args); }
  finally { if (${short}) fs.chmodSync(dir,0o700); }
};
`);
        const first = start(f, "herdr", "first", "3");
        unhook(f);
        if (!short) {
          expectStatus(first, 3);
          const row = slot(f, "first", reviewPane);
          expect(row).toMatchObject({ launch: phase === "launch" ? "new" : "bound", state: "ready" });
          expect(intents(f, String(row?.id))).toEqual(phase === "launch" ? [] : ["ready"]);
          expect(callsAt(f)).toEqual(phase === "launch" ? [] : ["launch-ready"]);
          chmodSync(readFileSync(join(f.home, "sealed"), "utf8"), 0o700);
        }
        expectStatus(short ? first : resume(f, "first"), 0);
        expect(callsAt(f)).toEqual(["launch-ready", "managed-ready", "review"]);
      } finally {
        if (existsSync(join(f.home, "sealed"))) chmodSync(readFileSync(join(f.home, "sealed"), "utf8"), 0o700);
        f.close();
      }
    }, 25000);
  }
}

for (const [id, scenario] of [["R3", "foreign"], ["R4", "stale"]] as const) {
  test(`recovery case: ${id} final Herdr readiness rejects ${scenario} inventory`, () => {
    const f = nativeFixture();
    try {
      configure(f);
      hook(f, `
const write = fs.writeFileSync, command = cp.execFileSync;
let preparing = false;
fs.writeFileSync = function(file, ...args) {
  if (isIntent(file,${JSON.stringify(reviewPane)},"launch")) preparing = true;
  return write.call(this,file,...args);
};
cp.execFileSync = function(file,args,...options) {
  if (preparing && file === "herdr" && (${scenario === "foreign"} ? args.includes("get") : args.includes("list"))) {
    preparing = false;
    const pauseBuffer = new Int32Array(new SharedArrayBuffer(4));
    Atomics.wait(pauseBuffer,0,0,${scenario === "foreign" ? 2200 : 1650});
    if (${scenario === "foreign"}) mark("foreign-herdr-pane",${JSON.stringify(reviewPane)});
  }
  return command.call(this,file,args,...options);
};
`);
      expectStatus(start(f, "herdr", "first", "3"), 3);
      expect(callsAt(f)).toEqual([]);
      const row = slot(f, "first", reviewPane);
      expect(row).toMatchObject({ launch: "new", state: "ready" });
      expect(readFileSync(join(intentDir(f, String(row?.id)), "ready", "aborted-before-spawn"), "utf8")).toBe("aborted-before-spawn\n");
      unhook(f);
      if (scenario === "foreign") unlinkSync(join(f.home, "foreign-herdr-pane"));
      expectStatus(resume(f, "first"), 0);
      expect(callsAt(f)).toEqual(["launch-ready", "managed-ready", "review"]);
    } finally { f.close(); }
  }, 25000);
}

function pauseHost(f: Fixture, host: Host) {
  hook(f, `
const command = cp.execFileSync;
cp.execFileSync = function(file,args,...options) {
  if (!seen("host-paused") && (${host === "herdr"}
    ? file === "herdr" && args.includes("run") && args.includes(${JSON.stringify(reviewPane)})
    : file === "orca" && args[1] === "create" && args.some(a => a.startsWith("Caffeine native review ")))) {
    mark("host-paused");
    pause("continue-host");
  }
  return command.call(this,file,args,...options);
};
`);
}

for (const host of hosts) {
  test(`recovery case: R5 slow ${host} submission leaves the jobs writer free and peer delivery can commit`, async () => {
    const f = nativeFixture();
    let client: ReturnType<typeof runAsync> | undefined;
    try {
      configure(f);
      writeFlag(f, "omit-plan-success");
      pauseHost(f, host);
      client = runAsync(f, startArgs(f, host, "first", "3"));
      unhook(f);
      await awaitFlag(f, "host-paused");
      const db = new DatabaseSync(jobsFile(f), { timeout: 200 });
      try {
        db.exec("BEGIN IMMEDIATE");
        db.exec("ROLLBACK");
      } finally { db.close(); }
      expectStatus(start(f, host === "herdr" ? "orca" : "herdr", "peer", "3"), 2);
      expect(persisted(f, "peer").result.verdict).toBe("INSUFFICIENT_EVIDENCE");
      writeFlag(f, "continue-host");
      expectStatus(await client.done, 2);
    } finally {
      writeFlag(f, "continue-host");
      await client?.done;
      f.close();
    }
  }, 30000);
}

test("recovery case: R6 required send holds its own controller lease until resume can continue", async () => {
  const f = nativeFixture();
  let client: ReturnType<typeof runAsync> | undefined;
  try {
    configure(f);
    pauseHost(f, "herdr");
    client = runAsync(f, startArgs(f, "herdr", "first", "3"));
    unhook(f);
    await awaitFlag(f, "host-paused");
    const peer = resume(f, "first", "0");
    expectStatus(peer, 3);
    expect(peer.stdout).toContain("database is locked");
    expect(persisted(f, "first")).toMatchObject({ phase: "preflight" });
    expect(persisted(f, "first").result).toBeUndefined();
    writeFlag(f, "continue-host");
    expectStatus(await client.done, 0);
    expect(callsAt(f)).toEqual(["launch-ready", "managed-ready", "review"]);
  } finally {
    writeFlag(f, "continue-host");
    await client?.done;
    f.close();
  }
}, 26000);

for (const verdict of ["PASS", "INSUFFICIENT_EVIDENCE"] as const) {
  const code = verdict === "PASS" ? 0 : 2;
  test(`recovery case: R7 controller between iterations rereads committed ${verdict}`, async () => {
    const f = nativeFixture(), run = join(f.root, "first");
    let client: ReturnType<typeof runAsync> | undefined;
    try {
      configure(f, "advisory");
      if (code) writeFlag(f, "omit-plan-success");
      hook(f, `
sqlite.DatabaseSync.prototype.exec = function(sql) {
  const result = exec.call(this,sql);
  if (sql === "COMMIT" && !seen("iteration-paused")) {
    let saved;
    try { saved = JSON.parse(this.prepare("SELECT data FROM delivery").get().data); } catch {}
    if (saved?.phase === "preflight") {
      mark("iteration-paused");
      pause("continue-iteration");
    }
  }
  return result;
};
`);
      client = runAsync(f, startArgs(f, "herdr", "first", "3"));
      unhook(f);
      await awaitFlag(f, "iteration-paused");
      expectStatus(resume(f, "first"), code);
      expect(persisted(f, "first").result.verdict).toBe(verdict);
      const calls = f.calls();
      writeFlag(f, "continue-iteration");
      const first = await client.done;
      expectStatus(first, code);
      expect(JSON.parse(first.stdout).verdict).toBe(verdict);
      expect(f.calls()).toEqual(calls);
      expect(slot(f, "first", advisoryPane)).toBeUndefined();
      expect(JSON.parse(f.run("delivery", "status", "--run", run, "--json").stdout).verdict).toBe(verdict);
    } finally {
      writeFlag(f, "continue-iteration");
      await client?.done;
      f.close();
    }
  }, 28000);

  test(`recovery case: R8 marker writer contention preserves ${verdict} and resume releases slots`, async () => {
    const f = nativeFixture(), run = join(f.root, "first");
    let client: ReturnType<typeof runAsync> | undefined;
    let lock: DatabaseSync | undefined;
    try {
      configure(f, "advisory");
      if (code) writeFlag(f, "omit-plan-success");
      hook(f, `
const prepare = sqlite.DatabaseSync.prototype.prepare;
sqlite.DatabaseSync.prototype.prepare = function(sql) {
  const stmt = prepare.call(this,sql);
  if (sql !== "UPDATE delivery SET data=?") return stmt;
  const run = stmt.run;
  stmt.run = function(data) {
    const result = run.call(this,data);
    if (JSON.parse(data).result && !seen("verdict-staged")) {
      mark("verdict-staged");
      pause("commit-verdict");
    }
    return result;
  };
  return stmt;
};
`);
      client = runAsync(f, startArgs(f, "herdr", "first", "3"));
      unhook(f);
      await awaitFlag(f, "verdict-staged");
      lock = new DatabaseSync(jobsFile(f));
      lock.exec("BEGIN IMMEDIATE");
      writeFlag(f, "commit-verdict");
      await delay(19900);
      lock.close();
      lock = undefined;
      const first = await client.done;
      expectStatus(first, code);
      expect(JSON.parse(first.stdout).verdict).toBe(verdict);
      expect(first.stderr).toContain("Native slot cleanup deferred");
      expect(slot(f, "first", advisoryPane)).toBeUndefined();
      expectStatus(resume(f, "first"), code);
      const db = new DatabaseSync(jobsFile(f), { readOnly: true });
      try { expect(db.prepare("SELECT run FROM native_delivery_ends").all()).toEqual([{ run }]); }
      finally { db.close(); }
      expect(heldPanes(f, "first")).toEqual([]);
    } finally {
      lock?.close();
      writeFlag(f, "commit-verdict");
      await client?.done;
      f.close();
    }
  }, 40000);
}

for (const when of ["before", "after"] as const) {
  test(`recovery case: R9 death ${when} admission commit preserves send certainty`, async () => {
    const f = nativeFixture();
    try {
      configure(f);
      hook(f, `
const link = fs.linkSync;
let linked = false;
fs.linkSync = function(source, target) {
  const result = link.call(this,source,target);
  if (isIntent(source,${JSON.stringify(reviewPane)},"launch")) {
    linked = true;
    if (${when === "before"}) process.kill(process.pid,"SIGKILL");
  }
  return result;
};
sqlite.DatabaseSync.prototype.exec = function(sql) {
  const result = exec.call(this,sql);
  if (linked && sql === "COMMIT") process.kill(process.pid,"SIGKILL");
  return result;
};
`);
      const first = runAsync(f, startArgs(f, "herdr", "first", "3"));
      unhook(f);
      expect((await first.done).status).toBeNull();
      const row = slot(f, "first", reviewPane);
      expect(row).toMatchObject({ launch: when === "before" ? "new" : "attempted", held: 1 });
      expect(intents(f, String(row?.id))).toEqual(["ready"]);
      expect(callsAt(f)).toEqual([]);
      expectStatus(resume(f, "first", when === "before" ? "12000" : "0"), when === "before" ? 0 : 2);
      expect(callsAt(f)).toEqual(when === "before" ? ["launch-ready", "managed-ready", "review"] : []);
      expect(slot(f, "first", reviewPane)).toMatchObject({ id: row?.id, held: when === "before" ? 0 : 1 });
    } finally { f.close(); }
  }, 26000);
}

test("recovery case: R10 hung required pane action holds its claim while a peer commits", async () => {
  const f = nativeFixture();
  let client: ReturnType<typeof runAsync> | undefined;
  try {
    configure(f);
    writeFlag(f, "omit-plan-success");
    const script = join(f.root, "bin", "herdr");
    writeFileSync(script, readFileSync(script, "utf8").replace("traceAdmission(pane);", `
      if (pane === "${reviewPane}" && fs.existsSync(path.join(home,"calls.jsonl")) &&
          fs.readFileSync(path.join(home,"calls.jsonl"),"utf8").includes('"kind":"launch-ready"')) {
        process.on("SIGTERM", () => {});
        fs.writeFileSync(path.join(home,"hung"),"yes");
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,39000);
        process.exit(1);
      }
      traceAdmission(pane);
    `));
    const args = startArgs(f, "herdr", "first", "3");
    args[args.indexOf("--wait-ms") + 1] = "0";
    client = runAsync(f, args);
    await awaitFlag(f, "hung");
    expectStatus(start(f, "orca", "peer", "3"), 2);
    expect(persisted(f, "peer").result.verdict).toBe("INSUFFICIENT_EVIDENCE");
    expectStatus(await client.done, 2);
    expect(slot(f, "first", reviewPane)).toMatchObject({ held: 1, state: "submitting" });
    expectStatus(resume(f, "first", "0"), 2);
    expect(callsAt(f)).toEqual(["launch-ready"]);
  } finally { await client?.done; f.close(); }
}, 70000);

for (const host of hosts) {
  test(`recovery case: native release table ${host} / required reviewer / unreadable receipt`, () => {
    const f = nativeFixture(), pane = slots["required reviewer"][host], run = join(f.root, "first");
    let receipt: string | undefined;
    try {
      configure(f);
      installReceiptFault(f, pane);
      const first = start(f, host, "first");
      expectStatus(first, 0);
      expect(JSON.parse(first.stdout).verdict).toBe("PASS");
      expect(first.stderr).toContain("EACCES release receipt");
      expect(heldPanes(f, "first")).toEqual([pane]);
      expectStatus(f.run("delivery", "status", "--run", run, "--json"), 0);
      unhook(f);
      receipt = String(slot(f, "first", pane)?.session_file) + ".release.json";
      chmodSync(receipt, 0);
      const held = resume(f, "first");
      expectStatus(held, 0);
      expect(JSON.parse(held.stdout).verdict).toBe("PASS");
      expect(held.stderr).toContain("Native slot cleanup deferred");
      expect(heldPanes(f, "first")).toEqual([pane]);
      chmodSync(receipt, 0o600);
      expectStatus(resume(f, "first"), 0);
      expect(heldPanes(f, "first")).toEqual([]);
      writeFileSync(join(f.repo, "code.txt"), "original\n");
      expectStatus(start(f, host, "next"), 0);
    } finally {
      if (receipt && existsSync(receipt)) chmodSync(receipt, 0o600);
      f.close();
    }
  }, 25000);
}

test("recovery case: closer killed between delivery and marker commits preserves PASS", async () => {
  const f = nativeFixture(), run = join(f.root, "first");
  try {
    configure(f);
    hook(f, `
sqlite.DatabaseSync.prototype.exec = function(sql) {
  const result = exec.call(this,sql);
  if (sql === "COMMIT") {
    let saved;
    try { saved = JSON.parse(this.prepare("SELECT data FROM delivery").get().data); } catch {}
    if (saved?.result?.verdict === "PASS") process.kill(process.pid,"SIGKILL");
  }
  return result;
};
`);
    const first = runAsync(f, startArgs(f, "herdr", "first", "3"));
    unhook(f);
    expect((await first.done).status).toBeNull();
    expect(persisted(f, "first").result.verdict).toBe("PASS");
    const db = new DatabaseSync(jobsFile(f), { readOnly: true });
    try { expect(db.prepare("SELECT run FROM native_delivery_ends").all()).toEqual([]); }
    finally { db.close(); }
    const calls = f.calls();
    expectStatus(resume(f, "first"), 0);
    expect(f.calls()).toEqual(calls);
    expect(heldPanes(f, "first")).toEqual([]);
    expectStatus(f.run("delivery", "status", "--run", run, "--json"), 0);
  } finally { f.close(); }
}, 22000);

const markerName = "aborted-before-spawn";
function abortedTurns(f: Fixture, id: string) {
  return intents(f, id).filter(turn => existsSync(join(intentDir(f, id), turn, markerName)));
}

for (const phase of ["launch", "managed"] as const) {
  for (const wait of ["writer", "reader"] as const) for (const foreign of [true, false]) {
    test(`recovery case: final ${phase} readiness after ${wait} wait with ${foreign ? "foreign occupant" : "empty pane"}`, async () => {
      const f = nativeFixture();
      let client: ReturnType<typeof runAsync> | undefined, lock: DatabaseSync | undefined;
      try {
        configure(f);
        hook(f, `
const write = fs.writeFileSync;
let prepared = false, fired = false;
fs.writeFileSync = function(file,...args) {
  if (!fired && isIntent(file,${JSON.stringify(reviewPane)},${JSON.stringify(phase)})) prepared = true;
  return write.call(this,file,...args);
};
sqlite.DatabaseSync.prototype.exec = function(sql) {
  if (prepared && !fired && sql === "BEGIN IMMEDIATE") {
    fired = true;
    mark("admission-wait");
    pause("begin-lock");
    if (${wait === "reader"}) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,1030);
    mark("enter");
  }
  if (sql === "COMMIT" && seen("enter") && !seen("commit-wait")) mark("commit-wait");
  return exec.call(this,sql);
};
`);
        client = runAsync(f, startArgs(f, "herdr", "first", "3"));
        unhook(f);
        await awaitFlag(f, "admission-wait");
        lock = new DatabaseSync(jobsFile(f));
        lock.exec(wait === "reader" ? "BEGIN" : "BEGIN IMMEDIATE");
        if (wait === "reader") lock.prepare("SELECT id FROM jobs").all();
        writeFlag(f, "begin-lock");
        await awaitFlag(f, wait === "reader" ? "commit-wait" : "enter");
        if (foreign) writeFileSync(join(f.home, "foreign-herdr-pane"), reviewPane);
        await delay(400);
        lock.close();
        lock = undefined;
        const result = await client.done;
        expectStatus(result, foreign ? 3 : 0);
        if (foreign) {
          expect(callsAt(f)).toEqual(phase === "launch" ? [] : ["launch-ready"]);
          const row = slot(f, "first", reviewPane);
          expect(row).toMatchObject({ launch: phase === "launch" ? "new" : "bound", state: "ready" });
          expect(abortedTurns(f, String(row?.id))).toHaveLength(1);
          unlinkSync(join(f.home, "foreign-herdr-pane"));
          expectStatus(resume(f, "first"), 0);
          expect(abortedTurns(f, String(row?.id))).toEqual([]);
        }
        expect(callsAt(f)).toEqual(["launch-ready", "managed-ready", "review"]);
      } finally {
        lock?.close();
        writeFlag(f, "begin-lock");
        client?.child.kill();
        await client?.done;
        f.close();
      }
    }, 26000);
  }

  for (const closed of [false, true]) test(`recovery case: S3 ${phase} abort proof survives a crash for ${closed ? "release" : "resume"}`, async () => {
    const f = nativeFixture();
    try {
      configure(f);
      hook(f, `
const write = fs.writeFileSync, link = fs.linkSync;
let armed = false;
fs.writeFileSync = function(file,...args) {
  if (isIntent(file,${JSON.stringify(reviewPane)},${JSON.stringify(phase)})) armed = true;
  return write.call(this,file,...args);
};
fs.linkSync = function(source,target) {
  const result = link.call(this,source,target);
  if (armed && target.endsWith("/intent.json")) mark("foreign-herdr-pane",${JSON.stringify(reviewPane)});
  if (armed && target.endsWith("/aborted-before-spawn")) process.kill(process.pid,"SIGKILL");
  return result;
};
`);
      const client = runAsync(f, startArgs(f, "herdr", "first", "3"));
      unhook(f);
      expect((await client.done).status).toBeNull();
      const row = slot(f, "first", reviewPane);
      expect(row).toMatchObject({ launch: phase === "launch" ? "attempted" : "bound",
        state: phase === "launch" ? "ready" : "submitting", input: null });
      expect(abortedTurns(f, String(row?.id))).toHaveLength(1);
      expect(callsAt(f)).toEqual(phase === "launch" ? [] : ["launch-ready"]);
      unlinkSync(join(f.home, "foreign-herdr-pane"));
      if (closed) {
        const store = openJobs(f.env.CAFFEINE_WORKER_STATE);
        try {
          store.endNativeDelivery(f.repo, join(f.root, "first"), persisted(f, "first").id);
          expect(store.headlessReleaseProof(String(row?.id), true)).toMatchObject(
            phase === "launch" ? { unsent: true } : { launchOnly: true },
          );
        } finally { store.close(); }
        expectStatus(start(f, "herdr", "next", "3"), 0);
      } else expectStatus(resume(f, "first"), 0);
      expect(slot(f, "first", reviewPane)).toMatchObject({ id: row?.id, held: 0 });
      expect(callsAt(f)).toEqual(closed && phase === "managed"
        ? ["launch-ready", "launch-ready", "managed-ready", "review"]
        : ["launch-ready", "managed-ready", "review"]);
    } finally { f.close(); }
  }, 23000);
}

type Drift = { host: Host; phase: "build" | "review" | "launch-ready"; first?: true; resume?: true; stable?: true };
const driftCases: Drift[] = [
  ...hosts.flatMap(host => [
    { host, phase: "build" as const },
    { host, phase: "build" as const, resume: true as const },
    { host, phase: "build" as const, stable: true as const },
  ]),
  { host: "herdr", phase: "build", first: true },
  { host: "herdr", phase: "build", first: true, stable: true },
  { host: "herdr", phase: "review" },
  { host: "herdr", phase: "review", stable: true },
  { host: "herdr", phase: "launch-ready" },
  { host: "herdr", phase: "launch-ready", stable: true },
];

for (const { host, phase, first, resume: restart, stable } of driftCases) {
  test(`recovery case: ${host} ${first ? "first" : "interrupted"} ${phase} deferral checks ${stable ? "stable tree" : "drift"} ${restart ? "on resume" : "during retry"}`, async () => {
    const f = nativeFixture();
    let client: ReturnType<typeof runAsync> | undefined, dir: string | undefined;
    try {
      configure(f);
      const pane = slots[phase === "build" ? "builder" : "required reviewer"][host];
      if (!first) writeFileSync(join(f.home, "interrupt-native-slot"), JSON.stringify({ pane, kind: phase }));
      hook(f, `
const write = fs.writeFileSync;
fs.writeFileSync = function(file,data,...args) {
  if (!seen("permission-denied") && (${phase === "launch-ready"}
    ? typeof file === "string" && /\\/ready-2\\/intent\\.json\\./.test(file)
    : isIntent(file,${JSON.stringify(pane)},"managed") && String(data).includes(${JSON.stringify(phase === "review" ? "Review-assignment:" : "Implement only")})) &&
    (${!!first} || (seen("calls.jsonl") && fs.readFileSync(path.join(home,"calls.jsonl"),"utf8").includes(${JSON.stringify('"kind":"' + phase + '"')})))) {
    const dir = path.dirname(file);
    fs.chmodSync(dir,0o500);
    try { return write.call(this,file,data,...args); }
    catch(error) {
      mark("permission-denied",dir);
      if (!${!!restart}) pause("permission-repaired");
      throw error;
    }
  }
  return write.call(this,file,data,...args);
};
`);
      client = runAsync(f, startArgs(f, host, "first", "5"));
      unhook(f);
      dir = await awaitDirectoryFlag(f, "permission-denied", 15000);
      const count = () => f.calls().filter(call => call.pane === pane && call.kind === phase).length;
      expect(count()).toBe(first ? 0 : 1);
      if (restart) expectStatus(await client.done, 3);
      if (!stable) writeFileSync(join(f.repo, "code.txt"), "customer edit\n");
      chmodSync(dir, 0o700);
      dir = undefined;
      writeFlag(f, "permission-repaired");
      const result = restart ? resume(f, "first") : await client.done;
      expectStatus(result, stable ? 0 : 3);
      if (!stable) {
        expect(result.stdout).toContain("Candidate changed after freeze");
        expect(readFileSync(join(f.repo, "code.txt"), "utf8")).toBe("customer edit\n");
      }
      expect(count()).toBe((first ? 0 : 1) + Number(!!stable));
    } finally {
      if (dir) chmodSync(dir, 0o700);
      writeFlag(f, "permission-repaired");
      client?.child.kill();
      await client?.done;
      f.close();
    }
  }, 33000);
}

for (const phase of ["launch", "managed", "build", "review"] as const) {
  for (const foreign of [true, false]) {
    test(`recovery case: dispatch ordering Herdr ${phase} script preparation with ${foreign ? "foreign occupant" : "empty pane"}`, async () => {
      const f = nativeFixture();
      let client: ReturnType<typeof runAsync> | undefined;
      try {
        configure(f);
        const pane = phase === "build" ? slots.builder.herdr : reviewPane;
        const match = phase === "build" ? "Implement only" : phase === "review" ? "Review-assignment:" : "";
        hook(f, `
const write = fs.writeFileSync;
let target = false;
fs.writeFileSync = function(file,data,...args) {
  if (isIntent(file,${JSON.stringify(pane)},${JSON.stringify(phase)}) &&
      String(data).includes(${JSON.stringify(match)})) target = true;
  if (target && String(file).endsWith("/run.sh") && !seen("preparing-script")) {
    mark("preparing-script",String(file));
    pause("allow-script");
  }
  return write.call(this,file,data,...args);
};
`);
        client = runAsync(f, startArgs(f, "herdr", "first", "3"));
        await awaitFlag(f, "preparing-script", 15000);
        const kind = phase === "launch" ? "launch-ready" : phase === "managed" ? "managed-ready" : phase;
        const callsBefore = callsAt(f, pane);
        expect(callsBefore).not.toContain(kind);
        if (foreign) writeFileSync(join(f.home, "foreign-herdr-pane"), pane);
        writeFlag(f, "allow-script");
        const result = await client.done;
        expectStatus(result, foreign ? 3 : 0);
        if (foreign) {
          expect(callsAt(f, pane)).toEqual(callsBefore);
          const row = slot(f, "first", pane);
          expect(row).toMatchObject({ launch: phase === "launch" ? "new" : "bound", state: "ready" });
          expect(abortedTurns(f, String(row?.id))).toHaveLength(1);
          unlinkSync(join(f.home, "foreign-herdr-pane"));
          unhook(f);
          expectStatus(resume(f, "first"), 0);
        }
        expect(callsAt(f, pane).filter(call => call === kind)).toHaveLength(1);
      } finally {
        writeFlag(f, "allow-script");
        client?.child.kill();
        await client?.done;
        f.close();
      }
    }, 33000);
  }
}

for (const fault of ["unsafe TMPDIR", "safe TMPDIR", "launch EACCES", "managed EACCES"] as const) {
  test(`recovery case: dispatch ordering Herdr prepares before pinning / ${fault}`, async () => {
    const f = nativeFixture();
    try {
      configure(f);
      const launch = fault !== "managed EACCES";
      if (fault.endsWith("TMPDIR")) {
        const tmp = join(f.root, fault === "unsafe TMPDIR" ? "space dir" : "safe-dir");
        mkdirSync(tmp);
        Object.assign(f.env, { TMPDIR: tmp });
      } else {
        hook(f, `
const write = fs.writeFileSync;
let target = false;
fs.writeFileSync = function(file,data,...args) {
  if (isIntent(file,${JSON.stringify(reviewPane)},${JSON.stringify(launch ? "launch" : "managed")})) target = true;
  if (target && String(file).endsWith("/run.sh")) {
    const dir = path.dirname(file);
    fs.chmodSync(dir,0o500);
    try { return write.call(this,file,data,...args); }
    catch (error) { mark("script-error",error.code); throw error; }
    finally { fs.chmodSync(dir,0o700); }
  }
  return write.call(this,file,data,...args);
};
`);
      }
      const args = startArgs(f, "herdr", "first", "3");
      if (fault !== "safe TMPDIR") args[args.indexOf("--wait-ms") + 1] = "0";
      const result = await runAsync(f, args).done;
      if (fault === "safe TMPDIR") {
        expectStatus(result, 0);
      } else {
        expectStatus(result, 3);
        if (fault.endsWith("EACCES")) expect(readFileSync(join(f.home, "script-error"), "utf8")).toBe("EACCES");
        expect(callsAt(f)).toEqual(launch ? [] : ["launch-ready"]);
        const row = slot(f, "first", reviewPane);
        expect(row).toMatchObject({ launch: launch ? "new" : "bound", state: "ready", input: null });
        expect(intents(f, String(row?.id))).toEqual(launch ? [] : ["ready"]);
        expect(abortedTurns(f, String(row?.id))).toEqual([]);
      }
      unhook(f);
      Reflect.deleteProperty(f.env, "TMPDIR");
      expectStatus(resume(f, "first"), 0);
      expect(callsAt(f)).toEqual(["launch-ready", "managed-ready", "review"]);
    } finally { f.close(); }
  }, 30000);
}

type LookupCase = { host: Host; role: Role; restart?: true; stable?: true; first?: true; launch?: true };
const lookupCases: LookupCase[] = [
  ...hosts.flatMap(host => [
    { host, role: "builder" as const },
    { host, role: "builder" as const, restart: true as const },
    { host, role: "builder" as const, stable: true as const },
    { host, role: "fixer" as const, first: true as const },
    { host, role: "required reviewer" as const },
  ]),
  { host: "herdr", role: "builder", first: true },
  { host: "herdr", role: "planner" },
  { host: "herdr", role: "required reviewer", launch: true },
];

for (const { host, role, restart, stable, first, launch } of lookupCases) {
  test(`recovery case: dispatch ordering ${host} ${role} ${launch ? "launch retry" : first ? "first turn" : "retry"} after lookup / ${stable ? "stable" : "drift"}${restart ? " on resume" : ""}`, async () => {
    const f = nativeFixture();
    let client: ReturnType<typeof runAsync> | undefined;
    try {
      configure(f);
      const { kind: promptKind, [host]: pane } = slots[role];
      const kind = launch ? "launch-ready" : promptKind;
      const match = kind === "plan" ? "Plan the confirmed task" : kind === "review" ? "Review-assignment:" : "Implement only";
      if (role === "fixer") {
        writeFileSync(join(f.home, "reject-native-review"), "once");
        expectStatus(start(f, host, "first", "5"), 1);
      }
      if (!first) writeFileSync(join(f.home, "interrupt-native-slot"), JSON.stringify({ pane, kind }));
      hook(f, `
const write = fs.writeFileSync, send = cp.execFileSync;
const fault = () => Object.assign(new Error("EACCES: fixture intent preparation denied"),{code:"EACCES"});
let target;
fs.writeFileSync = function(file,data,...args) {
  if ((${!!launch} ? typeof file === "string" && /\\/ready-2\\/intent\\.json\\./.test(file)
    : isIntent(file,${JSON.stringify(pane)},"managed") && String(data).includes(${JSON.stringify(match)})) &&
    (${!!first} || (seen("calls.jsonl") && fs.readFileSync(path.join(home,"calls.jsonl"),"utf8").includes('"interrupted":true')))) {
    if (!seen("intent-denied") || (${!!restart} && !seen("retry-after-repair"))) {
      mark("intent-denied");
      throw fault();
    }
    target = path.join(path.dirname(file),"intent.json");
  }
  return write.call(this,file,data,...args);
};
cp.execFileSync = function(cmd,args,...options) {
  const lookup = cmd === ${JSON.stringify(host)} && (${host === "herdr"} ? args.includes("get") : args[1] === "list");
  if (target && lookup && fs.existsSync(target) && !seen("in-final-lookup")) {
    mark("in-final-lookup",path.dirname(target));
    pause("finish-lookup");
  }
  return send.call(this,cmd,args,...options);
};
`);
      const args = role === "fixer"
        ? ["delivery", "correct", "--run", join(f.root, "first"), "--brief", f.brief, "--wait-ms", "12000", "--json"]
        : startArgs(f, host, "first", "5");
      if (restart) {
        expectStatus(await runAsync(f, args).done, 3);
        writeFlag(f, "retry-after-repair");
        client = runAsync(f, ["delivery", "resume", "--run", join(f.root, "first"), "--wait-ms", "12000", "--json"]);
      } else client = runAsync(f, args);
      const dir = await awaitDirectoryFlag(f, "in-final-lookup", 16000);
      expect(existsSync(join(f.home, "intent-denied"))).toBe(true);
      expect(existsSync(join(dir, "started"))).toBe(false);
      const count = () => callsAt(f, pane).filter(call => call === kind).length;
      expect(count()).toBe(first ? 0 : 1);
      if (!stable) writeFileSync(join(f.repo, "code.txt"), "customer edit\n");
      writeFlag(f, "finish-lookup");
      const result = await client.done;
      expectStatus(result, stable ? 0 : 3);
      if (!stable) {
        expect(result.stdout).toContain("Candidate changed after freeze");
        expect(readFileSync(join(f.repo, "code.txt"), "utf8")).toBe("customer edit\n");
        expect(readFileSync(join(dir, "aborted-before-spawn"), "utf8")).toBe("aborted-before-spawn\n");
        expect(existsSync(join(dir, "started"))).toBe(false);
      }
      expect(count()).toBe((first ? 0 : 1) + Number(!!stable));
    } finally {
      writeFlag(f, "finish-lookup");
      client?.child.kill();
      await client?.done;
      f.close();
    }
  }, 55000);
}
