import { test } from "bun:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const fixture = join(import.meta.dir, "fixtures", "spool-select.ts");
const scratch = realpathSync(import.meta.dir);
const messageId = "om_u11_select";

async function withFixture(run: (dir: string) => Promise<void>) {
  // The OS temp directory can have a world-writable ancestor.
  const dir = mkdtempSync(join(scratch, ".caffeine-select-"));
  try { await run(dir); }
  finally { rmSync(dir, { recursive: true, force: true }); }
}

function start(dir: string, mode: "spool" | "default" | "trust") {
  const child = Bun.spawn([process.execPath, "--no-env-file", fixture, dir, mode], { stdout: "ignore", stderr: "pipe" });
  return { child, stderr: new Response(child.stderr).text() };
}

function publish(spool: string) {
  const path = join(spool, `${messageId}.json`);
  writeFileSync(`${path}.tmp`, JSON.stringify({ header: { event_id: "ev_u11_select" }, event: {
    sender: { sender_type: "user", sender_id: { open_id: "ou_fixture_user" } },
    message: { message_id: messageId, chat_id: "oc_fixture", chat_type: "group", message_type: "text", content: JSON.stringify({ text: "@_user_1 新需求" }), create_time: String(Date.now()), mentions: [{ key: "@_user_1", id: { open_id: "ou_fixture_bot" }, name: "Caffeine" }] },
  } }));
  renameSync(`${path}.tmp`, path);
}

async function selection(dir: string, { child, stderr }: ReturnType<typeof start>) {
  assert.equal(await child.exited, 0, await stderr);
  return JSON.parse(readFileSync(join(dir, "selection.json"), "utf8"));
}

async function expectRefusal(dir: string, path: string, rule: RegExp) {
  const { child, stderr } = start(dir, "trust");
  const code = await child.exited;
  const report = await stderr;
  assert.equal(code, 2, report);
  assert.match(report, rule);
  assert.ok(report.includes(path), report);
  for (const marker of ["listener-ready", "selection.json", "sdk-connect", "websocket-factory"]) {
    assert.ok(!existsSync(join(dir, marker)), `Unexpected startup marker: ${marker}`);
  }
}

function addAllowAcl(dir: string) {
  const chmod = Bun.spawnSync(["/bin/chmod", "+a", "everyone allow write", dir]);
  assert.equal(chmod.exitCode, 0, new TextDecoder().decode(chmod.stderr));
}

test("CLI selects the spool constructor without calling the WebSocket factory", async () => withFixture(async (dir) => {
  const spool = join(dir, "spool");
  mkdirSync(spool, { mode: 0o700 });
  publish(spool);
  assert.deepEqual(await selection(dir, start(dir, "spool")), { calls: [], intake: true, ws: false });
  const defaultState = join(dir, "default");
  mkdirSync(defaultState, { mode: 0o700 });
  assert.deepEqual(await selection(defaultState, start(defaultState, "default")), { calls: ["websocket"], intake: false, ws: false });
}), 30000);

test("U11b J5 rejects an untrusted spool directory", async () => withFixture(async (dir) => {
  const spool = join(dir, "spool");
  mkdirSync(spool, { mode: 0o700 });
  chmodSync(spool, 0o755);
  await expectRefusal(dir, spool, /permissions/);
}), 15000);

test.skipIf(process.platform !== "darwin")("U11b J5 rejects an allow ACL on the spool", async () => withFixture(async (dir) => {
  const spool = join(dir, "spool");
  mkdirSync(spool, { mode: 0o700 });
  addAllowAcl(spool);
  await expectRefusal(dir, spool, /ACL allows access/);
}), 15000);

test("U11b J5 rejects a group-writable ancestor", async () => withFixture(async (dir) => {
  const ancestor = join(dir, "ancestor"), state = join(ancestor, "state");
  mkdirSync(join(state, "spool"), { recursive: true, mode: 0o700 });
  chmodSync(ancestor, 0o770);
  await expectRefusal(state, ancestor, /permissions/);
}), 15000);

test.skipIf(process.platform !== "darwin")("U11b J5 rejects an allow ACL on an ancestor", async () => withFixture(async (dir) => {
  const ancestor = join(dir, "ancestor"), state = join(ancestor, "state");
  mkdirSync(join(state, "spool"), { recursive: true, mode: 0o700 });
  addAllowAcl(ancestor);
  await expectRefusal(state, ancestor, /ACL allows access/);
}), 15000);

test("U11b J5 locks and scans the resolved spool after its symlink changes", async () => withFixture(async (dir) => {
  const alias = join(dir, "spool"), target = join(dir, "target"), other = join(dir, "other");
  mkdirSync(target, { mode: 0o700 });
  mkdirSync(other, { mode: 0o700 });
  symlinkSync(target, alias);
  const run = start(dir, "spool");
  try {
    const ready = join(dir, "listener-ready");
    while (!existsSync(ready) && run.child.exitCode === null && run.child.signalCode === null) await Bun.sleep(25);
    if (!existsSync(ready)) assert.fail(`Listener exited ${await run.child.exited} before readiness. ${await run.stderr}`);
    const lock = join(target, ".listener.lock");
    assert.equal(readFileSync(lock, "utf8"), String(run.child.pid));
    symlinkSync(other, `${alias}.next`);
    renameSync(`${alias}.next`, alias);
    publish(target);
    assert.deepEqual(await selection(dir, run), { calls: [], intake: true, ws: false });
    assert.ok(!existsSync(lock));
    assert.ok(!existsSync(join(other, "processing")));
  } finally {
    if (run.child.exitCode === null && run.child.signalCode === null) run.child.kill("SIGKILL");
    await run.child.exited;
  }
}), 15000);
