import { test } from "bun:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LarkChannel, createLarkChannel } from "@larksuite/channel";
import { openBridge } from "../../src/lark/bridge.ts";
import { createSpoolChannelFactory } from "../../src/lark/spool-channel.ts";

const fixture = (id: string) => ({ header: { event_id: `ev_${id}` }, event: {
  sender: { sender_type: "user", sender_id: { open_id: "ou_fixture_user" } },
  message: { message_id: id, chat_id: "oc_fixture", chat_type: "group", message_type: "text", content: JSON.stringify({ text: "@_user_1 新需求" }), create_time: String(Date.now()), mentions: [{ key: "@_user_1", id: { open_id: "ou_fixture_bot" }, name: "CoffeeBean" }] },
} });
async function until(check: () => boolean) {
  const deadline = Date.now() + 8000;
  while (!check()) { if (Date.now() > deadline) throw new Error("Timed out waiting for spool"); await new Promise((resolve) => setTimeout(resolve, 25)); }
}

test("spool listener ingests, deduplicates, recovers and rejects invalid files", async () => {
  const dir = mkdtempSync(join(tmpdir(), "bean-spool-")), spoolDir = join(dir, "spool");
  mkdirSync(join(spoolDir, "processing"), { recursive: true });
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
  spool.bind({ read: bridge.readDisposition, record: bridge.recordDisposition });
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
  const root = mkdtempSync(join(tmpdir(), "bean-spool-process-"));
  const id = "om_u11_process";
  const fixturePath = join(import.meta.dir, "fixtures", "spool-process.ts");
  const setup = (name: string) => {
    const dir = join(root, name), spool = join(dir, "spool");
    mkdirSync(join(spool, "processing"), { recursive: true });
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
  const dir = mkdtempSync(join(tmpdir(), "bean-spool-fail-"));
  const id = "om_u11_failure", spool = join(dir, "spool");
  mkdirSync(spool, { recursive: true });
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
  const dir = mkdtempSync(join(tmpdir(), "bean-spool-scan-"));
  const spool = join(dir, "spool"), id = "om_u11_scan";
  mkdirSync(spool, { recursive: true });
  const event = fixture(id);
  writeFileSync(join(dir, "event.json"), JSON.stringify(event));
  writeFileSync(join(spool, `${id}.json`), JSON.stringify(event));
  writeFileSync(join(spool, "processing"), "obstruction");
  const child = Bun.spawn([process.execPath, join(import.meta.dir, "fixtures", "spool-process.ts"), dir, "spool", id], { stdout: "ignore", stderr: "pipe" });
  try {
    await Bun.sleep(1500);
    rmSync(join(spool, "processing"));
    const status = await child.exited;
    const stderr = await new Response(child.stderr).text();
    assert.equal(status, 0, stderr);
    assert.match(stderr, /Spool reader scan failed; retrying/);
    const result = JSON.parse(require("node:fs").readFileSync(join(dir, "result-spool.json"), "utf8"));
    assert.equal(result.disposition.state, "ingested");
    assert.equal(result.threads.length, 1);
  } finally {
    child.kill();
    await child.exited;
    rmSync(dir, { recursive: true, force: true });
  }
}, 30000);
