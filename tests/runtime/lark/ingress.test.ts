import { test } from "bun:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { Readable } from "node:stream";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createLarkChannel } from "@larksuite/channel";
import { openBridge } from "../../../plugins/lark/src/bridge.ts";

test("real SDK ingress accepts thread resources but requires text mentions", async () => {
  const dir = mkdtempSync(join(tmpdir(), "lark-ingress-"));
  const replies: any[] = [], calls: any[] = [], downloads: string[] = [];
  let channel: any;
  const bridge = openBridge({
    appId: "cli_fixture", appSecret: "fixture", chatId: "oc_fixture", stateDir: dir,
    channelFactory: (opts) => {
      channel = createLarkChannel(opts);
      channel.connect = async () => {
        channel.botIdentity = { openId: "ou_fixture_bot" };
        channel.safety.setBotIdentity(channel.botIdentity);
        channel.registerDispatcherHandlers();
      };
      return channel;
    },
    request: async (req) => {
      if (new URL(req.url).pathname.includes("tenant_access_token")) return Response.json({ code: 0, tenant_access_token: "fixture" });
      replies.push(await req.json());
      return Response.json({ code: 0, data: { message_id: `om_ack_${replies.length}`, create_time: String(Date.now()) } });
    },
    download: async (_id, key, _type, dest) => {
      downloads.push(key);
      const data = key === "file_fixture" ? "Subject: Fixture\r\n\r\nSynthetic body" : Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC", "base64");
      writeFileSync(dest, data);
      return { bytesWritten: Buffer.byteLength(data), contentType: key === "file_fixture" ? "message/rfc822" : "image/png" };
    },
    grill: async (input) => {
      calls.push(structuredClone(input));
      return input.answer === null ? { questions: [{ question: "Which?", options: ["A", "B"] }] } : { brief: "Fixture brief" };
    },
  });
  const pending: Promise<unknown>[] = [];
  const process = bridge.chat.processMessage.bind(bridge.chat);
  bridge.chat.processMessage = (...args) => { const p = process(...args); pending.push(p); return p; };
  try {
    await bridge.chat.initialize();
    async function emit(id: string, type: string, content: object, root?: string, mention = false, chat = "oc_fixture") {
      await channel.dispatchToHandlers("im.message.receive_v1", {
        message: { message_id: id, ...(root ? { root_id: root, parent_id: root } : {}), chat_type: "group", chat_id: chat, create_time: String(Date.now()), message_type: type, content: JSON.stringify(content), mentions: mention ? [{ key: "@_user_1", id: { open_id: "ou_fixture_bot" }, name: "Caffeine" }] : [] },
        sender: { sender_id: { open_id: "ou_fixture_user" }, sender_type: "user" },
      });
      await Promise.all(pending.splice(0));
    }
    await emit("om_root", "text", { text: "@_user_1 Request" }, undefined, true);
    assert.ok(bridge.lookup("om_root"));
    const before = replies.length;
    await emit("om_file", "file", { file_key: "file_fixture", file_name: "example.eml" }, "om_root");
    assert.deepEqual(downloads, ["file_fixture"]);
    assert.equal(replies.length, before + 1);
    assert.match(JSON.parse(replies.at(-1).content).text, /example.eml/);
    await emit("om_image", "image", { image_key: "image_fixture" }, "om_root");
    assert.deepEqual(downloads, ["file_fixture", "image_fixture"]);
    const counts = [replies.length, calls.length, downloads.length];
    await emit("om_unmentioned", "text", { text: "ignore this" }, "om_root");
    await emit("om_other", "file", { file_key: "other", file_name: "other.txt" }, "om_root", false, "oc_other");
    assert.deepEqual([replies.length, calls.length, downloads.length], counts);
    await emit("om_answer", "text", { text: "@_user_1 Use it" }, "om_root", true);
    assert.match(calls.at(-1).attachments[0].text, /Synthetic body/);
    assert.ok(calls.at(-1).images[0].startsWith(dir + "/"));
  } finally {
    await bridge.chat.shutdown();
    await bridge.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("review: real SDK download with generic MIME preserves image eligibility", async () => {
  const dir = mkdtempSync(join(tmpdir(), "cb58-image-ingress-"));
  const replies: any[] = [], calls: any[] = [], downloads: string[] = [];
  let channel: any;
  const bridge = openBridge({
    appId: "cli_fixture", appSecret: "fixture", chatId: "oc_fixture", stateDir: dir,
    channelFactory: (opts) => {
      channel = createLarkChannel(opts);
      const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j7iUAAAAASUVORK5CYII=", "base64");
      channel.rawClient.im.v1.messageResource.get = async ({ path, params }: { path: { file_key: string }; params: { type: string } }) => {
        assert.equal(params.type, "image");
        downloads.push(path.file_key);
        const headers = path.file_key === "img_regular" ? { "content-type": "image/png" } : { "content-type": "application/octet-stream" };
        return { headers, getReadableStream: () => Readable.from([png]) };
      };
      channel.connect = async () => {
        channel.botIdentity = { openId: "ou_fixture_bot" };
        channel.safety.setBotIdentity(channel.botIdentity);
        channel.registerDispatcherHandlers();
      };
      return channel;
    },
    request: async (req) => {
      if (new URL(req.url).pathname.includes("tenant_access_token")) return Response.json({ code: 0, tenant_access_token: "fixture" });
      replies.push(await req.json());
      return Response.json({ code: 0, data: { message_id: `om_ack_${replies.length}`, create_time: String(Date.now()) } });
    },
    grill: async (input) => {
      calls.push(structuredClone(input));
      return input.answer === null ? { questions: [{ question: "Which?", options: ["A", "B"] }] } : { brief: "Fixture brief" };
    },
  });
  const pending: Promise<unknown>[] = [];
  const process = bridge.chat.processMessage.bind(bridge.chat);
  bridge.chat.processMessage = (...args) => { const p = process(...args); pending.push(p); return p; };
  try {
    await bridge.chat.initialize();
    async function emit(id: string, type: string, content: object, root?: string, mention = false, chat = "oc_fixture") {
      await channel.dispatchToHandlers("im.message.receive_v1", {
        message: { message_id: id, ...(root ? { root_id: root, parent_id: root } : {}), chat_type: "group", chat_id: chat, create_time: String(Date.now()), message_type: type, content: JSON.stringify(content), mentions: mention ? [{ key: "@_user_1", id: { open_id: "ou_fixture_bot" }, name: "Caffeine" }] : [] },
        sender: { sender_id: { open_id: "ou_fixture_user" }, sender_type: "user" },
      });
      await Promise.all(pending.splice(0));
    }
    for (const scenario of ["regular", "generic"]) {
      const root = "om_root_" + scenario;
      const key = "img_" + scenario;
      await emit(root, "text", { text: "@_user_1 Request" }, undefined, true);
      assert.ok(bridge.lookup(root));
      await emit("om_image_" + scenario, "image", { image_key: key }, root);
      assert.equal(downloads.at(-1), key);
      await emit("om_answer_" + scenario, "text", { text: "@_user_1 Use it" }, root, true);
      assert.equal(calls.at(-1).attachments[0].type, "image", "interview attachment type with " + scenario + " MIME");
      assert.equal(calls.at(-1).images.length, 1);
    }
  } finally {
    await bridge.chat.shutdown();
    await bridge.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
