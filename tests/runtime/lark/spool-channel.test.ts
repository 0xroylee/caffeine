import { test } from "bun:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, realpathSync, renameSync, rmSync, symlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { LarkChannel, createLarkChannel } from "@larksuite/channel";
import { openBridge } from "../../../plugins/lark/src/bridge.ts";
import { createSpoolChannelFactory } from "../../../plugins/lark/src/spool-channel.ts";
import { groupDirectory } from "../../../plugins/lark/src/state-paths.ts";

const scratch = realpathSync(import.meta.dir);
const fixture = (id: string) => ({ header: { event_id: `ev_${id}` }, event: {
  sender: { sender_type: "user", sender_id: { open_id: "ou_fixture_user" } },
  message: { message_id: id, chat_id: "oc_fixture", chat_type: "group", message_type: "text", content: JSON.stringify({ text: "@_user_1 新需求" }), create_time: String(Date.now()), mentions: [{ key: "@_user_1", id: { open_id: "ou_fixture_bot" }, name: "Caffeine" }] },
} });
async function until(check: () => boolean, description = "Timed out waiting for spool") {
  const deadline = Date.now() + 8000;
  while (!check()) { if (Date.now() > deadline) throw new Error(description); await new Promise((resolve) => setTimeout(resolve, 25)); }
}

test("spool listener ingests, deduplicates, recovers and rejects invalid files", async () => {
  const dir = mkdtempSync(join(scratch, ".caffeine-spool-")), spoolDir = join(dir, "spool");
  mkdirSync(join(spoolDir, "processing"), { recursive: true, mode: 0o700 });
  const replies: unknown[] = [];
  const original = LarkChannel.prototype.connect;
  LarkChannel.prototype.connect = async function () {
    const channel = this as any;
    channel.botIdentity = { openId: "ou_fixture_bot" };
    channel.safety.setBotIdentity(channel.botIdentity);
    channel.registerDispatcherHandlers();
  };
  const spool = createSpoolChannelFactory({ dir: spoolDir, onError: () => {} });
  let spoolChannel: LarkChannel | undefined;
  const bridge = openBridge({ appId: "cli_fixture", appSecret: "fixture", chatId: "oc_fixture", stateDir: dir,
    channelFactory: (opts) => { spoolChannel = spool(opts); return spoolChannel; }, onDisposition: spool.ack,
    request: async (req) => {
      if (req.url.includes("tenant_access_token")) return Response.json({ code: 0, tenant_access_token: "fixture" });
      replies.push(await req.json()); return Response.json({ code: 0, data: { message_id: `om_ack_${replies.length}` } });
    },
  });
  spool.bind({ click: bridge.clickCard, lookup: bridge.lookup, readsWithoutRoot: bridge.readsWithoutRoot, discardClaim: bridge.discardClaim, claim: bridge.claimDisposition, wait: bridge.waitDisposition, read: bridge.readDisposition, record: bridge.recordDisposition });
  const put = (folder: string, id: string, data: unknown) => writeFileSync(join(spoolDir, folder, `${id}.json`), typeof data === "string" ? data : JSON.stringify(data));
  put("processing", "om_u11_root", fixture("om_u11_root"));
  put("", "bad", "{");
  put("", "wrong", fixture("different"));
  const rejectedByPolicy = fixture("om_u11_other_chat");
  rejectedByPolicy.event.message.chat_id = "oc_other";
  put("", "om_u11_other_chat", rejectedByPolicy);
  try {
    await bridge.chat.initialize();
    await until(() => !!bridge.lookup("om_u11_root") && !existsSync(join(spoolDir, "processing", "om_u11_root.json")));
    assert.equal(bridge.list().length, 1);
    assert.equal(replies.length, 1);
    assert.equal(spoolChannel?.rawWsClient, undefined);
    const socketReplies: unknown[] = [];
    let socketChannel: any;
    const socketBridge = openBridge({ appId: "cli_fixture", appSecret: "fixture", chatId: "oc_fixture", stateDir: join(dir, "socket"),
      channelFactory: (opts) => { socketChannel = createLarkChannel(opts); return socketChannel; },
      request: async (req) => {
        if (req.url.includes("tenant_access_token")) return Response.json({ code: 0, tenant_access_token: "fixture" });
        socketReplies.push(await req.json()); return Response.json({ code: 0, data: { message_id: "om_ack_1" } });
      },
    });
    try {
      await socketBridge.chat.initialize();
      const event = fixture("om_u11_socket");
      await socketChannel.dispatcher.invoke({ schema: "2.0", header: { ...event.header, event_type: "im.message.receive_v1" }, event: event.event });
      await until(() => socketReplies.length === 1);
      assert.ok(socketBridge.lookup("om_u11_socket"));
      assert.equal(socketBridge.list().length, bridge.list().length);
      assert.deepEqual(socketReplies, replies);
    } finally { await socketBridge.chat.shutdown(); await socketBridge.close(); }
    await until(() => existsSync(join(spoolDir, "rejected", "bad.json")) && existsSync(join(spoolDir, "rejected", "wrong.json")));
    put("", "om_u11_root", fixture("om_u11_root"));
    await until(() => !existsSync(join(spoolDir, "om_u11_root.json")) && !existsSync(join(spoolDir, "processing", "om_u11_root.json")));
    assert.equal(bridge.list().length, 1);
    assert.equal(replies.length, 1);
    await until(() => bridge.readDisposition("om_u11_other_chat")?.state === "skipped");
    bridge.recordDisposition("om_u11_done", "ingested");
    put("processing", "om_u11_done", fixture("om_u11_done"));
    await until(() => !existsSync(join(spoolDir, "processing", "om_u11_done.json")));
    assert.equal(bridge.list().length, 1);
  } finally {
    await bridge.chat.shutdown(); await bridge.close(); LarkChannel.prototype.connect = original;
    rmSync(dir, { recursive: true, force: true });
  }
}, 30000);

test("new processes recover claims and compare the same event", async () => {
  const { spawn } = Bun;
  const root = mkdtempSync(join(scratch, ".caffeine-spool-process-"));
  const id = "om_u11_process";
  const fixturePath = join(import.meta.dir, "fixtures", "spool-process.ts");
  const setup = (name: string) => {
    const dir = join(root, name), spool = join(dir, "spool");
    mkdirSync(join(spool, "processing"), { recursive: true, mode: 0o700 });
    const data = fixture(id);
    writeFileSync(join(dir, "event.json"), JSON.stringify(data));
    writeFileSync(join(spool, `${id}.json`), JSON.stringify(data));
    return dir;
  };
  const child = (dir: string, mode: string) => spawn([process.execPath, fixturePath, dir, mode, id], { stdout: "ignore", stderr: "pipe" });
  const finish = async (process: ReturnType<typeof child>) => {
    const status = await process.exited;
    const stderr = await new Response(process.stderr).text();
    assert.equal(status, 0, stderr);
  };
  const read = (dir: string, name: string) => JSON.parse(require("node:fs").readFileSync(join(dir, name), "utf8"));
  try {
    const crash = setup("crash");
    const first = child(crash, "block");
    try { await until(() => existsSync(join(crash, "blocked")) && existsSync(join(crash, "spool", "processing", `${id}.json`))); }
    finally { first.kill("SIGKILL"); await first.exited; }
    await finish(child(crash, "spool"));
    const recovered = read(crash, "result-spool.json");
    assert.equal(recovered.threads.length, 1);
    assert.equal(recovered.rows.filter((row: { re: string | null }) => row.re === null).length, 1);
    const fs = require("node:fs");
    assert.equal(fs.readFileSync(join(crash, "replies"), "utf8").trim().split("\n").length, 1);
    const socket = setup("socket");
    await finish(child(socket, "socket"));
    const direct = read(socket, "result-socket.json");
    assert.equal(direct.rows.filter((row: { re: string | null }) => row.re === null).length, 1);
    assert.equal(direct.rows[0].text, recovered.rows[0].text);
    assert.deepEqual(JSON.parse(fs.readFileSync(join(socket, "replies"), "utf8")), JSON.parse(fs.readFileSync(join(crash, "replies"), "utf8")));
    // Recreate a claim after the committed disposition and restart again.
    const dispatches = fs.readFileSync(join(crash, "dispatches"), "utf8");
    assert.equal(dispatches.trim().split("\n").length, 2);
    fs.copyFileSync(join(crash, "event.json"), join(crash, "spool", "processing", `${id}.json`));
    await finish(child(crash, "spool"));
    assert.equal(fs.readFileSync(join(crash, "dispatches"), "utf8"), dispatches);
    assert.equal(read(crash, "result-spool.json").threads.length, 1);
    assert.equal(fs.readFileSync(join(crash, "replies"), "utf8").trim().split("\n").length, 1);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60000);

test("failed ingest is retained once and rejected after a second process fails", async () => {
  const dir = mkdtempSync(join(scratch, ".caffeine-spool-fail-"));
  const id = "om_u11_failure", spool = join(dir, "spool");
  mkdirSync(spool, { recursive: true, mode: 0o700 });
  const data = fixture(id);
  writeFileSync(join(dir, "event.json"), JSON.stringify(data));
  writeFileSync(join(spool, `${id}.json`), JSON.stringify(data));
  const good = fixture("om_u11_good");
  good.event.message.create_time = String(Number(data.event.message.create_time) + 1);
  writeFileSync(join(spool, "om_u11_good.json"), JSON.stringify(good));
  const run = async (mode = "fail") => {
    const child = Bun.spawn([process.execPath, join(import.meta.dir, "fixtures", "spool-process.ts"), dir, mode, id], { stdout: "ignore", stderr: "pipe" });
    const status = await child.exited;
    assert.equal(status, 0, await new Response(child.stderr).text());
    return JSON.parse(require("node:fs").readFileSync(join(dir, `result-${mode}.json`), "utf8"));
  };
  try {
    const first = await run("fail-first");
    assert.equal(first.disposition.attempts, 1);
    assert.ok(first.threads.some((thread: { root: string }) => thread.root === "om_u11_good"));
    assert.ok(existsSync(join(spool, "processing", `${id}.json`)));
    assert.ok(!existsSync(join(spool, "processing", "om_u11_good.json")));
    assert.equal((await run()).disposition.attempts, 2);
    assert.ok(existsSync(join(spool, "rejected", `${id}.json`)));
    const attempts = require("node:fs").readFileSync(join(dir, "attempts"), "utf8");
    assert.equal(attempts.trim().split("\n").length, 3);
    const dispatches = require("node:fs").readFileSync(join(dir, "dispatches"), "utf8");
    assert.equal(dispatches.trim().split("\n").length, 3);
    await run("check");
    assert.equal(require("node:fs").readFileSync(join(dir, "attempts"), "utf8"), attempts);
    assert.equal(require("node:fs").readFileSync(join(dir, "dispatches"), "utf8"), dispatches);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}, 60000);


test("reader retries after a scan error", async () => {
  const dir = mkdtempSync(join(scratch, ".caffeine-spool-scan-"));
  const spool = join(dir, "spool"), id = "om_u11_scan";
  mkdirSync(join(spool, "processing"), { recursive: true, mode: 0o700 });
  const event = fixture(id);
  writeFileSync(join(dir, "event.json"), JSON.stringify(event));
  const child = Bun.spawn([process.execPath, join(import.meta.dir, "fixtures", "spool-process.ts"), dir, "scan", id], { stdout: "ignore", stderr: "pipe" });
  try {
    await until(() => existsSync(join(dir, "ready")));
    renameSync(join(spool, "processing"), join(dir, "held-processing"));
    writeFileSync(join(spool, "processing"), "obstruction");
    await Bun.sleep(1500);
    rmSync(join(spool, "processing"));
    renameSync(join(dir, "held-processing"), join(spool, "processing"));
    writeFileSync(join(spool, `${id}.json`), JSON.stringify(event));
    const status = await child.exited;
    const stderr = await new Response(child.stderr).text();
    assert.equal(status, 0, stderr);
    assert.match(stderr, /Spool reader scan failed; retrying/);
    const result = JSON.parse(readFileSync(join(dir, "result-scan.json"), "utf8"));
    assert.equal(result.disposition.state, "ingested");
    assert.equal(result.threads.length, 1);
  } finally {
    child.kill();
    await child.exited;
    rmSync(dir, { recursive: true, force: true });
  }
}, 30000);

function journeyMessage(id: string, text: string, root?: string, timestamp = Date.now()) {
  const base = fixture(id);
  return {
    ...base,
    event: {
      ...base.event,
      message: {
        ...base.event.message,
        root_id: root,
        content: JSON.stringify({ text: `@_user_1 ${text}` }),
        create_time: String(timestamp),
      },
    },
  };
}

async function withSpoolJourney(run: (journey: ReturnType<typeof spoolJourney>) => Promise<void>) {
  const journey = spoolJourney();
  try { await run(journey); }
  finally { await journey.dispose(); }
}

function spoolJourney() {
  const dir = mkdtempSync(join(scratch, ".caffeine-spool-correction-"));
  const spoolDir = join(dir, "spool");
  mkdirSync(join(spoolDir, "processing"), { recursive: true, mode: 0o700 });
  const databasePath = join(groupDirectory(dir, "cli_fixture", "oc_fixture"), "receipts.sqlite");
  const path = (id: string, folder = "") => join(spoolDir, folder, `${id}.json`);
  const publish = (id: string, event: unknown, folder = "") => {
    const target = path(id, folder);
    const temporary = join(dirname(target), ".publish.tmp");
    writeFileSync(temporary, JSON.stringify(event));
    renameSync(temporary, target);
  };
  const query = (sql: string, ...params: string[]) => {
    const db = new DatabaseSync(databasePath, { readOnly: true });
    try {
      db.exec("PRAGMA busy_timeout=2000");
      return db.prepare(sql).all(...params);
    }
    finally { db.close(); }
  };
  const disposition = (id: string) => query("SELECT state, attempts FROM spool_dispositions WHERE message_id=?", id)[0];
  const missing = (id: string) => !existsSync(path(id)) && !existsSync(path(id, "processing"));
  const ingested = async (id: string) => until(
    () => missing(id) && disposition(id)?.state === "ingested",
    `No committed ingest for ${id}`,
  );
  const lines = (file: string) => existsSync(join(dir, file)) ? readFileSync(join(dir, file), "utf8").trim().split("\n") : [];
  const children: ReturnType<typeof startChild>[] = [];
  function startChild(mode: string, interruptedId?: string) {
    const args = [dir, mode, ...(interruptedId ? [interruptedId] : [])];
    const child = Bun.spawn([process.execPath, "--no-env-file", join(import.meta.dir, "fixtures", "spool-correction-process.ts"), ...args], {
      stdout: "ignore", stderr: "pipe",
    });
    return { child, stderr: new Response(child.stderr).text() };
  }
  async function start(mode = "normal", interruptedId?: string) {
    const ready = join(dir, "ready");
    rmSync(ready, { force: true });
    const worker = startChild(mode, interruptedId);
    children.push(worker);
    await until(() => existsSync(ready), `Spool worker did not start in ${mode} mode`);
    return worker;
  }
  async function stop({ child, stderr }: Awaited<ReturnType<typeof start>>) {
    child.kill("SIGTERM");
    const status = await child.exited;
    assert.equal(status, 0, await stderr);
    return JSON.parse(readFileSync(join(dir, "board.json"), "utf8")) as { text: string; re: string | null }[];
  }
  async function dispose() {
    for (const { child } of children) {
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
      await child.exited;
    }
    rmSync(dir, { recursive: true, force: true });
  }
  return { dir, path, publish, query, disposition, missing, ingested, lines, start, stop, dispose };
}

test("U11 F1 a reply waits before dispatch until its root is durable", async () => withSpoolJourney(async (j) => {
  const lateRoot = "om_late_root", lateReply = "om_late_reply";
  const otherRoot = "om_other_root", otherReply = "om_other_reply";
  const time = Date.now(), supplement = "Late root supplement";
  const root = journeyMessage(lateRoot, "New request for the late root");
  const reply = journeyMessage(lateReply, supplement, lateRoot, time);
  j.publish(lateReply, reply);
  j.publish(otherRoot, fixture(otherRoot));
  j.publish(otherReply, journeyMessage(otherReply, "Unrelated supplement", otherRoot, time + 1));
  const worker = await j.start();
  await j.ingested(otherReply);
  assert.deepEqual({
    waiting: existsSync(j.path(lateReply, "processing")),
    disposition: j.disposition(lateReply)?.state,
    dispatched: j.lines("dispatches").includes(lateReply),
  }, { waiting: true, disposition: null, dispatched: false });

  j.publish(lateRoot, root);
  await j.ingested(lateRoot);
  await j.ingested(lateReply);
  j.publish(lateReply, reply);
  await j.ingested(lateReply);
  assert.deepEqual(j.lines("dispatches"), [otherRoot, otherReply, lateRoot, lateReply]);
  assert.equal(j.disposition(lateReply)?.attempts, 0);
  assert.equal(j.query("SELECT root FROM threads WHERE root=?", lateRoot).length, 1);
  const board = await j.stop(worker);
  assert.equal(board.filter(({ text, re }) => text === supplement && re).length, 1);
}), 25000);

test("U11 F2 a rejected or interrupted kickoff stays terminal", async () => withSpoolJourney(async (j) => {
  const root = "om_delivery_root", rejected = "om_delivery_rejected", authorized = "om_delivery_authorized";
  const first = await j.start("kickoff-closed", rejected);
  const deliver = async (id: string, text: string, parent?: string) => {
    j.publish(id, journeyMessage(id, text, parent));
    await j.ingested(id);
  };
  const jobs = () => j.query("SELECT root FROM implementation_jobs");
  const claimed = (id: string) => j.query("SELECT id FROM implementation_events WHERE id=?", id).length === 1;
  await deliver(root, "新需求: add a row to the report");
  await deliver("om_delivery_criteria", "Shows a new row", root);
  await deliver("om_delivery_issue", "確認，只建 Issue", root);
  assert.ok(existsSync(join(j.dir, "issue.json")));

  // Crash after the command has been rejected but before the spool can record the result.
  j.publish(rejected, journeyMessage(rejected, "開始實作", root));
  await until(() => existsSync(join(j.dir, "interrupted-ack")), "Closed issue command did not reach a terminal decision");
  assert.ok(claimed(rejected));
  assert.ok(!j.disposition(rejected) || j.disposition(rejected)?.state === null);
  assert.equal(jobs().length, 0);
  first.child.kill("SIGKILL");
  await first.child.exited;

  const second = await j.start("kickoff-hold");
  await j.ingested(rejected);
  assert.equal(jobs().length, 0);
  assert.deepEqual(j.lines("verifications"), ["kickoff-closed"]);
  const command = journeyMessage(authorized, "開始實作", root);
  j.publish(authorized, command);
  await until(() => j.lines("verifications").includes("kickoff-hold"), "Kickoff did not reach verification");
  assert.ok(claimed(authorized));
  assert.ok(existsSync(j.path(authorized, "processing")));
  assert.ok(!j.disposition(authorized) || j.disposition(authorized)?.state === null);
  assert.equal(jobs().length, 0);
  second.child.kill("SIGKILL");
  await second.child.exited;

  const third = await j.start("kickoff-resume");
  await j.ingested(authorized);
  assert.equal(jobs().length, 0, "An interrupted kickoff must not acquire authority on replay");
  assert.deepEqual(j.lines("verifications"), ["kickoff-closed", "kickoff-hold"]);
  j.publish(authorized, command);
  await j.ingested(authorized);
  assert.equal(j.lines("dispatches").filter((id) => id === authorized).length, 2);
  assert.equal(jobs().length, 0);
  await j.stop(third);
}), 40000);

for (const kind of ["symlink", "oversized", "FIFO", "envelope"] as const) {
  test(`U11 F3 rejects ${kind} entries and ingests their valid neighbor`, async () => withSpoolJourney(async (j) => {
    const good = "om_z_valid", bad = "om_a_invalid";
    const time = Date.now(), invalid = journeyMessage(bad, "Synthetic invalid spool input", undefined, time);
    const invalidIds = [bad];
    let outside: string | undefined, blocked: string | undefined;
    if (kind === "symlink") {
      outside = join(j.dir, "outside.json");
      writeFileSync(outside, JSON.stringify(invalid));
      symlinkSync(outside, j.path(bad));
    } else if (kind === "oversized") {
      // Keep the JSON and schema valid while making the file one byte larger than 1 MiB.
      const json = JSON.stringify(invalid);
      writeFileSync(j.path(bad, "processing"), json + " ".repeat(1024 * 1024 + 1 - Buffer.byteLength(json)));
    } else if (kind === "FIFO") {
      assert.equal(Bun.spawnSync(["mkfifo", j.path(bad)]).exitCode, 0);
      blocked = "om_b_quarantine_blocked";
      mkdirSync(j.path(blocked, "rejected"), { recursive: true, mode: 0o700 });
      writeFileSync(j.path(blocked), "{");
    } else {
      j.publish(bad, { ...invalid, encrypt: "fixture ciphertext" });
      const extra = "om_b_extra";
      const event = journeyMessage(extra, "Extra header", undefined, time);
      j.publish(extra, { ...event, header: { ...event.header, token: "fixture token" } }, "processing");
      const wrongIdType = "om_c_wrong_id_type";
      const typed = journeyMessage(wrongIdType, "Sender ID with the wrong type", undefined, time);
      j.publish(wrongIdType, { ...typed, event: { ...typed.event, sender: {
        ...typed.event.sender, sender_id: { ...typed.event.sender.sender_id, user_id: 7 },
      } } });
      const extraTop = "om_d_extra_top";
      j.publish(extraTop, { ...journeyMessage(extraTop, "Extra top-level key", undefined, time), schema: "2.0" });
      invalidIds.push(extra, wrongIdType, extraTop);
    }
    j.publish(good, journeyMessage(good, "Valid neighbor", undefined, time + 1));
    const worker = await j.start();
    await until(() => j.missing(good) && j.disposition(good)?.state === "ingested", `Valid neighbor stalled behind ${kind}`);
    assert.deepEqual(j.lines("dispatches"), [good]);
    for (const id of invalidIds) {
      assert.ok(existsSync(j.path(id, "rejected")), `${id} should be quarantined`);
      assert.equal(j.disposition(id), undefined);
    }
    if (outside) assert.equal(readFileSync(outside, "utf8"), JSON.stringify(invalid));
    const board = await j.stop(worker);
    if (blocked) {
      assert.ok(existsSync(j.path(blocked, "processing")));
      assert.equal(j.disposition(blocked), undefined);
      assert.match(await worker.stderr, /Spool file could not be quarantined: "om_b_quarantine_blocked\.json"/);
    }
    assert.equal(board.filter(({ text }) => text === "Valid neighbor").length, 1);
  }), 25000);
}

test("U11 F4 a model failure never writes its request text to stderr", async () => withSpoolJourney(async (j) => {
  const id = "om_privacy_root", marker = "fixture-private-request-marker";
  j.publish(id, journeyMessage(id, `New request ${marker}`));
  const worker = await j.start("privacy");
  await j.ingested(id);
  assert.equal(j.query("SELECT failed FROM grill_turns WHERE root=? AND id=?", id, id)[0]?.failed, 1);
  await j.stop(worker);
  const stderr = await worker.stderr;
  assert.ok(!stderr.includes(marker), "Model stderr exposed the request marker");
  assert.match(stderr, /Grill turn failed.*om_privacy_root/);
}), 20000);

test("U11b J7 rejects invalid JSON in text content", async () => withSpoolJourney(async (j) => {
  const bad = "om_invalid_content", good = "om_valid_neighbor";
  const event = journeyMessage(bad, "invalid");
  event.event.message.content = "{";
  j.publish(bad, event);
  j.publish(good, journeyMessage(good, "Valid neighbor"));
  const worker = await j.start();
  await j.ingested(good);
  await until(() => existsSync(j.path(bad, "rejected")), "Invalid content was not quarantined");
  assert.equal(j.disposition(bad), undefined);
  assert.ok(!j.lines("dispatches").includes(bad));
  await j.stop(worker);
}), 20000);


test("U11b J2 mentioned command works without a Board root", async () => withSpoolJourney(async (j) => {
  const id = "om_orphan_command", event = journeyMessage(id, "工作清單", "om_missing_root");
  j.publish(id, event);
  const worker = await j.start();
  await j.ingested(id);
  assert.equal(j.lines("replies").length, 1);
  assert.equal(j.lines("dispatches").filter((entry) => entry === id).length, 1);
  j.publish(id, event);
  await j.ingested(id);
  assert.equal(j.lines("replies").length, 1);
  assert.equal(j.lines("dispatches").filter((entry) => entry === id).length, 1);
  await j.stop(worker);
}), 20000);

test("U11b J2 a mentioned rich-text command works without a Board root", async () => withSpoolJourney(async (j) => {
  const root = "om_missing_post_root";
  const command = "om_post_command", ordinary = "om_post_reply", unmentioned = "om_post_unmentioned";
  const post = (id: string, text: string, mention = true) => {
    const { event, header } = fixture(id);
    return { header, event: { ...event, message: {
      ...event.message,
      root_id: root,
      message_type: "post",
      content: JSON.stringify({ title: "", content: [[
        { tag: "at", user_id: "ou_fixture_bot" }, { tag: "text", text },
      ]] }),
      mentions: mention ? event.message.mentions : [],
    } } };
  };
  const event = post(command, " 工作清單");
  j.publish(command, event);
  j.publish(ordinary, post(ordinary, " Supplement to the request"));
  j.publish(unmentioned, post(unmentioned, " 工作清單", false));
  const worker = await j.start();
  const state = (id: string) => j.query("SELECT state, waiting_for_root FROM spool_dispositions WHERE message_id=?", id)[0];
  await until(() => state(ordinary)?.waiting_for_root === 1 && state(unmentioned)?.waiting_for_root === 1);
  await until(() => state(command)?.waiting_for_root === 1 || state(command)?.state === "ingested");
  assert.equal(state(command)?.state, "ingested", "Mentioned post command did not dispatch without its root");
  await j.ingested(command);
  assert.ok(existsSync(j.path(ordinary, "processing")));
  assert.ok(existsSync(j.path(unmentioned, "processing")));
  assert.deepEqual(j.lines("dispatches"), [command]);
  assert.equal(j.lines("replies").length, 1);
  assert.match(j.lines("replies")[0]!, /目前工作清單/);
  j.publish(command, event);
  await j.ingested(command);
  assert.deepEqual(j.lines("dispatches"), [command]);
  assert.equal(j.lines("replies").length, 1);
  await j.stop(worker);
}), 20000);

test("U11b J3 expires a persisted orphan and ingests a neighbor", async () => withSpoolJourney(async (j) => {
  const id = "om_expiring_orphan", good = "om_expiry_neighbor";
  j.publish(id, journeyMessage(id, "ordinary reply", "om_absent_root"));
  j.publish(good, journeyMessage(good, "Neighbor"));
  const worker = await j.start();
  await j.ingested(good);
  await until(() => j.query("SELECT waiting_for_root FROM spool_dispositions WHERE message_id=?", id)[0]?.waiting_for_root === 1, "Orphan first claim was not persisted");
  await j.stop(worker);
  const db = new DatabaseSync(join(groupDirectory(j.dir, "cli_fixture", "oc_fixture"), "receipts.sqlite"));
  try { db.prepare("UPDATE spool_dispositions SET first_claim_at=? WHERE message_id=?").run(Date.now() - 86400001, id); }
  finally { db.close(); }
  const restarted = await j.start();
  await until(() => existsSync(j.path(id, "rejected")) && j.disposition(id)?.state === "expired", "Orphan did not expire");
  assert.ok(!j.lines("dispatches").includes(id));
  await j.stop(restarted);
  assert.match(await restarted.stderr, /Spool file expired: om_expiring_orphan\.json/);
}), 20000);

test("U11b J6 refuses a second listener and releases the lock", async () => withSpoolJourney(async (j) => {
  const first = await j.start();
  const second = Bun.spawn([process.execPath, "--no-env-file", join(import.meta.dir, "fixtures", "spool-select.ts"), j.dir, "trust"], { stdout: "ignore", stderr: "pipe" });
  const code = await second.exited, stderr = await new Response(second.stderr).text();
  assert.equal(code, 2, stderr);
  assert.match(stderr, /another Caffeine listener holds the spool/);
  assert.ok(!existsSync(join(j.dir, "selection.json")));
  await j.stop(first);
  assert.ok(!existsSync(join(j.dir, "spool", ".listener.lock")));
}), 15000);

test("U11b J6 replaces a stale listener lock", async () => withSpoolJourney(async (j) => {
  writeFileSync(join(j.dir, "spool", ".listener.lock"), "999999999");
  const first = await j.start();
  assert.equal(Number(readFileSync(join(j.dir, "spool", ".listener.lock"), "utf8")), first.child.pid);
  await j.stop(first);
  assert.ok(!existsSync(join(j.dir, "spool", ".listener.lock")));
}), 15000);

test("U11b J1 closed issue interrupted during verification stays terminal after reopening", async () => withSpoolJourney(async (j) => {
  const root = "om_j1_root", id = "om_j1_kickoff";
  const first = await j.start("kickoff-closed-hold");
  const deliver = async (messageId: string, text: string, parent?: string) => {
    j.publish(messageId, journeyMessage(messageId, text, parent));
    await j.ingested(messageId);
  };
  await deliver(root, "新需求: add a row to the report");
  await deliver("om_j1_criteria", "Shows a new row", root);
  await deliver("om_j1_issue", "確認，只建 Issue", root);
  j.publish(id, journeyMessage(id, "開始實作", root));
  await until(() => existsSync(join(j.dir, "closed-observed")), "Closed verification did not start");
  assert.deepEqual(JSON.parse(readFileSync(join(j.dir, "closed-observed"), "utf8")), { open: false });
  assert.equal(j.query("SELECT id FROM implementation_events WHERE id=?", id).length, 1);
  first.child.kill("SIGKILL");
  await first.child.exited;
  const second = await j.start("kickoff-resume");
  await j.ingested(id);
  assert.equal(j.query("SELECT root FROM implementation_jobs").length, 0);
  assert.deepEqual(j.lines("verifications"), ["kickoff-closed-hold"]);
  await j.stop(second);
}), 40000);

test("U11b J4 atomic republication before rename uses claimed inode", async () => {
  const dir = mkdtempSync(join(scratch, ".caffeine-race-")), spool = join(dir, "spool"), id = "om_j4_race";
  mkdirSync(spool, { mode: 0o700 });
  writeFileSync(join(spool, `${id}.json`), JSON.stringify(fixture(id)));
  const child = Bun.spawn([process.execPath, "--no-env-file", join(import.meta.dir, "fixtures", "spool-race-process.ts"), dir, id], { stdout: "ignore", stderr: "pipe" });
  try {
    const code = await child.exited, stderr = await new Response(child.stderr).text();
    assert.equal(code, 0, stderr);
    assert.ok(existsSync(join(dir, "republished")), "Interleave did not execute");
    const result = JSON.parse(readFileSync(join(dir, "result.json"), "utf8"));
    assert.equal(result.disposition?.state, "ingested");
    assert.equal(result.threads.length, 1);
    assert.equal(readFileSync(join(dir, "dispatches"), "utf8").trim().split("\n").length, 1);
    assert.equal(readFileSync(join(dir, "replies"), "utf8").trim().split("\n").length, 1);
    assert.ok(!existsSync(join(spool, "rejected", `${id}.json`)));
  } finally { child.kill(); rmSync(dir, { recursive: true, force: true }); }
}, 15000);

test("U11b keeps migrated kickoff rows terminal and inserts by id", async () => withSpoolJourney(async (j) => {
  const root = "om_legacy_root", legacy = "om_legacy_command", fresh = "om_fresh_command";
  const databasePath = join(groupDirectory(j.dir, "cli_fixture", "oc_fixture"), "receipts.sqlite");
  mkdirSync(dirname(databasePath), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(databasePath);
  try {
    db.exec("CREATE TABLE implementation_events(id TEXT PRIMARY KEY, pending_root TEXT)");
    db.prepare("INSERT INTO implementation_events(id,pending_root) VALUES(?,?)").run(legacy, root);
  } finally { db.close(); }
  const worker = await j.start("kickoff-resume");
  const deliver = async (id: string, text: string, parent?: string) => {
    j.publish(id, journeyMessage(id, text, parent)); await j.ingested(id);
  };
  await deliver(root, "新需求: add a row to the report");
  await deliver("om_legacy_criteria", "Shows a new row", root);
  await deliver("om_legacy_issue", "確認，只建 Issue", root);
  await deliver(legacy, "開始實作", root);
  assert.equal(j.query("SELECT root FROM implementation_jobs").length, 0);
  await deliver(fresh, "開始實作", root);
  assert.equal(j.query("SELECT root FROM implementation_jobs").length, 1);
  assert.equal(j.query("SELECT pending_root FROM implementation_events WHERE id=?", fresh)[0]?.pending_root, null);
  assert.equal(j.lines("verifications").length, 1);
  await j.stop(worker);
}), 30000);

test("U11b J3 an expired reply stays expired if its root arrives", async () => withSpoolJourney(async (j) => {
  const id = "om_j3_late_reply", root = "om_j3_late_root";
  j.publish(id, journeyMessage(id, "Expired supplement", root));
  const first = await j.start();
  await until(() => j.query("SELECT waiting_for_root FROM spool_dispositions WHERE message_id=?", id)[0]?.waiting_for_root === 1);
  await j.stop(first);
  const db = new DatabaseSync(join(groupDirectory(j.dir, "cli_fixture", "oc_fixture"), "receipts.sqlite"));
  try { db.prepare("UPDATE spool_dispositions SET first_claim_at=? WHERE message_id=?").run(Date.now() - 86400001, id); }
  finally { db.close(); }
  j.publish(root, journeyMessage(root, "Late root"));
  const second = await j.start();
  await j.ingested(root);
  await until(() => j.disposition(id)?.state === "expired" && existsSync(j.path(id, "rejected")));
  const board = await j.stop(second);
  assert.ok(!j.lines("dispatches").includes(id));
  assert.ok(!board.some(({ text }) => text === "Expired supplement"));
}), 20000);

test("U11b J3 records claim time before rename and survives a crash", async () => withSpoolJourney(async (j) => {
  const id = "om_j3_crash_claim";
  j.publish(id, journeyMessage(id, "waiting", "om_missing_root"));
  const child = Bun.spawn([process.execPath, "--no-env-file", join(import.meta.dir, "fixtures", "spool-race-process.ts"), j.dir, id, "hold"], { stdout: "ignore", stderr: "pipe" });
  try {
    await until(() => existsSync(join(j.dir, "republished")), "Claim did not reach rename");
    const before = j.query("SELECT first_claim_at FROM spool_dispositions WHERE message_id=?", id)[0]?.first_claim_at;
    assert.equal(typeof before, "number");
    child.kill("SIGKILL");
    await child.exited;
    const resumed = await j.start();
    await until(() => j.query("SELECT waiting_for_root FROM spool_dispositions WHERE message_id=?", id)[0]?.waiting_for_root === 1 && existsSync(j.path(id, "processing")));
    assert.equal(j.query("SELECT first_claim_at FROM spool_dispositions WHERE message_id=?", id)[0]?.first_claim_at, before);
    await j.stop(resumed);
  } finally { child.kill("SIGKILL"); await child.exited; }
}), 20000);

test("U11b migrates reviewed-head spool dispositions without changing terminal rows", async () => withSpoolJourney(async (j) => {
  const databasePath = join(groupDirectory(j.dir, "cli_fixture", "oc_fixture"), "receipts.sqlite");
  mkdirSync(dirname(databasePath), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(databasePath);
  try {
    db.exec("CREATE TABLE spool_dispositions(message_id TEXT PRIMARY KEY, state TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, at INTEGER NOT NULL)");
    db.exec("INSERT INTO spool_dispositions VALUES('old_failed','failed',1,123),('old_ingested','ingested',0,124)");
  } finally { db.close(); }
  const worker = await j.start();
  assert.equal(j.disposition("old_failed")?.state, "failed");
  assert.equal(j.disposition("old_failed")?.attempts, 1);
  assert.equal(j.disposition("old_ingested")?.state, "ingested");
  const id = "om_migration_wait";
  j.publish(id, journeyMessage(id, "wait", "om_migration_missing"));
  await until(() => j.query("SELECT waiting_for_root FROM spool_dispositions WHERE message_id=?", id)[0]?.waiting_for_root === 1);
  assert.equal(j.disposition(id)?.state, null);
  assert.equal(typeof j.query("SELECT first_claim_at FROM spool_dispositions WHERE message_id=?", id)[0]?.first_claim_at, "number");
  await j.stop(worker);
}), 20000);


function cardEvent(id: string, receipt: string, operator = "ou_fixture_user", chat = "oc_fixture") {
  return { header: { event_id: id, event_type: "card.action.trigger", create_time: String(Date.now()) },
    event: { host: "im_message", operator: { open_id: operator }, action: { tag: "button", value: { actionId: "coffee.intake", index: 0 } },
      context: { open_message_id: receipt, open_chat_id: chat } } };
}

test("CARDS J1 a spooled new request gets an interactive card and survives restart", async () => withSpoolJourney(async (j) => {
  const root = "om_cards_j1";
  const worker = await j.start("cards");
  j.publish(root, journeyMessage(root, "新增商品或功能"));
  await j.ingested(root);
  const replies = j.lines("replies").map(line => JSON.parse(line));
  assert.equal(replies.length, 1);
  assert.equal(replies[0].msg_type, "interactive");
  const content = JSON.parse(replies[0].content);
  const firstButton = content.body.elements.find((element: { tag: string }) => element.tag === "column_set").columns[0].elements[0];
  assert.equal(firstButton.text.content, "新增商品");
  assert.deepEqual(firstButton.behaviors[0].value, { actionId: "coffee.intake", index: 0 });
  await j.stop(worker);
  const restarted = await j.start("cards");
  assert.equal(j.query("SELECT state FROM intake_cards WHERE root=?", root)[0]?.state, "open");
  await j.stop(restarted);
}), 25000);

test("CARDS J2 spooled card clicks answer as the requester only", async () => withSpoolJourney(async (j) => {
  const root = "om_cards_j2";
  const worker = await j.start("cards");
  j.publish(root, journeyMessage(root, "新增商品或功能"));
  await j.ingested(root);
  j.publish("card_ev_a", cardEvent("ev_a", "om_fixture_ack_1"));
  await j.ingested("card_ev_a");
  await until(() => j.lines("replies").length === 2, "Second turn reply missing");
  j.publish("card_ev_a", cardEvent("ev_a", "om_fixture_ack_1"));
  await j.ingested("card_ev_a");
  assert.equal(j.lines("replies").length, 2);
  const skip = async (id: string, event: unknown) => {
    j.publish(id, event);
    await until(() => j.missing(id) && j.disposition(id)?.state === "skipped", `No skipped disposition for ${id}`);
    assert.equal(j.lines("replies").length, 2);
  };
  await skip("card_ev_stale", cardEvent("ev_stale", "om_fixture_ack_1"));
  await skip("card_ev_other", cardEvent("ev_other", "om_fixture_ack_2", "ou_other"));
  await skip("card_ev_chat", cardEvent("ev_chat", "om_fixture_ack_2", "ou_fixture_user", "oc_other"));
  const invalid = [
    ["card_ev_token", { ...cardEvent("ev_token", "om_fixture_ack_2"), token: "secret" }],
    ["card_ev_name", cardEvent("ev_mismatch", "om_fixture_ack_2")],
    ["card_ev_tag", (() => { const e = cardEvent("ev_tag", "om_fixture_ack_2"); e.event.action.tag = "select_static"; return e; })()],
    ["card_ev_index", (() => { const e = cardEvent("ev_index", "om_fixture_ack_2"); return { ...e, event: { ...e.event, action: { ...e.event.action, value: { ...e.event.action.value, index: "0" } } } }; })()],
    ["card_ev_type", (() => { const e = cardEvent("ev_type", "om_fixture_ack_2"); e.header.event_type = "other"; return e; })()],
  ] as const;
  for (const [id, event] of invalid) j.publish(id, event);
  j.publish("card_ev_valid", cardEvent("ev_valid", "om_fixture_ack_2"));
  await j.ingested("card_ev_valid");
  for (const [id] of invalid) await until(() => existsSync(j.path(id, "rejected")), `${id} was not rejected`);
  const board = await j.stop(worker);
  assert.ok(board.some(row => row.re && row.text.includes("新增商品")));
}), 35000);


test("CARDS J3 a spooled click closes its card once", async () => withSpoolJourney(async (j) => {
  const worker = await j.start("cards");
  j.publish("om_card_root", fixture("om_card_root"));
  await j.ingested("om_card_root");
  j.publish("card_ev_a", cardEvent("ev_a", "om_fixture_ack_1"));
  await j.ingested("card_ev_a");
  await until(() => j.lines("patches").length === 1, "Card was not patched");
  const patch = JSON.parse(j.lines("patches")[0]!);
  assert.ok(patch.url.endsWith("/messages/om_fixture_ack_1"));
  assert.ok(!patch.body.content.includes('"button"'));
  assert.ok(patch.body.content.includes("✅ 已選：新增商品"));
  j.publish("card_ev_a", cardEvent("ev_a", "om_fixture_ack_1"));
  await j.ingested("card_ev_a");
  j.publish("card_ev_other", cardEvent("ev_other", "om_fixture_ack_2", "ou_other"));
  await until(() => j.missing("card_ev_other"));
  assert.equal(j.lines("patches").length, 1);
  await j.stop(worker);
}), 25000);
