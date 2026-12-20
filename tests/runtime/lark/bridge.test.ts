import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import { test } from "bun:test";
import { openBridge } from "@caffeine/lark/bridge";

async function* bridgeCases() {
  const tmp = mkdtempSync(join(tmpdir(), "lark-board-fixture-"));
  const group = "oc_fixture",
    botId = "ou_fixture_bot",
    app = "cli_fixture";
  // Start with the original schema to exercise upgrades on an existing state directory.
  const stateHash = createHash("sha256")
    .update(JSON.stringify([app, group]))
    .digest("hex");
  mkdirSync(join(tmp, stateHash), { recursive: true });
  const oldDb = new DatabaseSync(join(tmp, stateHash, "receipts.sqlite"));
  oldDb.exec(
    `CREATE TABLE deliveries(id TEXT PRIMARY KEY, body_hash TEXT NOT NULL,
  claimed INTEGER NOT NULL DEFAULT 0, receipt TEXT);
  CREATE TABLE github_intake(root TEXT PRIMARY KEY, repo TEXT NOT NULL,
  title TEXT NOT NULL, request TEXT NOT NULL, accepted TEXT,
  accepted_at INTEGER NOT NULL DEFAULT 0, summary_key TEXT, summary_sent INTEGER NOT NULL DEFAULT 0,
  confirmed INTEGER NOT NULL DEFAULT 0, claimed INTEGER NOT NULL DEFAULT 0, url TEXT);`,
  );
  oldDb.close();
  const remote: any[] = []; // Synthetic Lark Reply API. Never performs a network request.
  let loseReply = false;
  let loseGuidance = false;
  let timestamp = Date.now();
  async function start(github: Partial<Parameters<typeof openBridge>[0]> = {}) {
    const handlers = new Map<string, (message: unknown) => void | Promise<void>>();
    const pending: Promise<unknown>[] = [];
    const bridge = openBridge({
      appId: app,
      appSecret: "fixture-only",
      chatId: group,
      stateDir: tmp,
      ...github,
      channelFactory: (opts) => {
        assert.equal(opts.transport, "websocket");
        assert.equal(opts.domain, "https://open.larksuite.com");
        return {
          on: (k: string, fn: (message: unknown) => void | Promise<void>) => handlers.set(k, fn),
          connect: async () => {},
          disconnect: async () => {},
          botIdentity: { openId: botId },
        } as unknown as ReturnType<NonNullable<Parameters<typeof openBridge>[0]["channelFactory"]>>;
      },
      request: async (req) => {
        const url = new URL(req.url);
        assert.equal(url.origin, "https://open.larksuite.com");
        assert.ok(["POST", "PUT"].includes(req.method));
        const body = await req.json();
        if (url.pathname === "/open-apis/auth/v3/tenant_access_token/internal") {
          assert.deepEqual(body, { app_id: app, app_secret: "fixture-only" });
          return Response.json({ code: 0, tenant_access_token: "fixture-token" });
        }
        assert.equal(req.headers.get("authorization"), "Bearer fixture-token");
        const editing = req.method === "PUT";
        const messageId = editing ? url.pathname.split("/").at(-1)! : "om_fixture_ack_" + (remote.length + 1);
        const original = remote.find((entry) => entry.id === messageId);
        if (editing) {
          assert.ok(original, "can only edit an existing reply");
          assert.equal(url.pathname, "/open-apis/im/v1/messages/" + messageId);
          assert.equal(body.reply_in_thread, undefined);
        }
        remote.push({ path: original?.path ?? url.pathname, id: messageId, method: req.method, body });
        if (loseReply || (loseGuidance && JSON.parse(body.content).text.includes("To request implementation"))) {
          loseReply = false;
          loseGuidance = false;
          throw new Error("connection dropped after remote acceptance");
        }
        return Response.json({
          code: 0,
          data: {
            message_id: messageId,
            ...(editing ? { update_time: String(++timestamp) } : { create_time: String(++timestamp) }),
          },
        });
      },
    });
    const processMessage = bridge.chat.processMessage.bind(bridge.chat);
    bridge.chat.processMessage = (...args) => {
      const p = processMessage(...args);
      pending.push(p);
      return p;
    };
    await bridge.chat.initialize();
    async function emit(
      messageId: string,
      {
        chatId = group,
        mention = true,
        rootId,
        senderId = "ou_fixture_user",
        content = "Prepare a README change",
        createTime = ++timestamp,
        senderType,
        replyToMessageId,
        rawContentType = "text",
        resources = [],
      }: {
        chatId?: string;
        mention?: boolean;
        rootId?: string;
        senderId?: string | undefined;
        content?: string;
        createTime?: number;
        senderType?: string;
        replyToMessageId?: string;
        rawContentType?: string;
        resources?: Array<{ type: string; fileKey: string; fileName?: string }>;
      } = {},
    ) {
      await handlers.get("message")!({
        chatId,
        messageId,
        rootId,
        replyToMessageId,
        senderId,
        content,
        chatType: "group",
        rawContentType,
        mentionedBot: mention,
        createTime,
        senderType,
        mentions: [],
        resources,
      });
      await Promise.all(pending.splice(0));
    }
    return {
      ...bridge,
      emit,
      close: async () => {
        await bridge.chat.shutdown();
        await bridge.close();
      },
    };
  }

  let b!: Awaited<ReturnType<typeof start>>;
  try {
    b = await start();
    async function rootCount() {
      const rows = (await b.team.channel("requests").messages()).messages;
      return new Set(rows.map((m) => m.thread)).size;
    }
    await b.emit("om_plain", { mention: false, content: "ordinary group chat" });
    await b.emit("om_else", { chatId: "oc_other" });
    await b.emit("om_echo", { senderId: botId });
    await b.emit("om_other_bot", { senderId: "ou_other_bot", senderType: "bot" });
    await b.emit("om_orphan", { rootId: "om_unknown" });
    assert.equal(remote.length, 0);
    await b.emit("om_task");
    const first = b.lookup("om_task");
    assert.ok(first);
    assert.equal(remote.length, 1, "a new request gets its question and no generic receipt");
    assert.ok(
      remote.every((r) => JSON.parse(r.body.content).text !== "Request received and saved on Board."),
    );
    const goalQuestion = JSON.parse(remote[0].body.content).text;
    assert.match(goalQuestion, /What should users see/);
    assert.equal(await rootCount(), 1);
    yield 0;
    await b.emit("om_task");
    assert.equal(await rootCount(), 1);
    assert.equal(remote.length, 1, "duplicate request sends no second receipt or question");
    await b.emit("om_follow", {
      rootId: "om_task",
      mention: true,
      content: "Only fix the typo.",
    });
    assert.equal(remote.length, 2, "accepting a follow-up sends a receipt");
    assert.equal(JSON.parse(remote[1].body.content).text, "Details added to the original request.");
    assert.ok(
      remote.every(
        (r) =>
          r.path === "/open-apis/im/v1/messages/om_task/reply" && r.body.reply_in_thread === true,
      ),
    );
    yield 1;
    const thread = await b.team.thread(first);
    assert.ok(JSON.stringify(thread).includes("Only fix the typo."));
    yield 2;
    assert.equal((await b.status("om_task", "reviewed", "Review passed")).state, "sent");
    assert.equal((await b.status("om_task", "reviewed", "Review passed")).state, "sent");
    assert.equal(remote.length, 3);
    assert.equal(remote[2].path, "/open-apis/im/v1/messages/om_task/reply");
    assert.equal(remote[2].body.reply_in_thread, true);
    yield 3;
    loseReply = true;
    assert.equal((await b.status("om_task", "pr-open", "PR ready")).state, "pending");
    await b.close();
    b = await start();
    await b.emit("om_task");
    assert.equal(b.lookup("om_task"), first);
    assert.equal(await rootCount(), 1);
    await b.emit("om_follow", {
      rootId: "om_task",
      mention: true,
      content: "Only fix the typo.",
    });
    yield 4;
    assert.equal((await b.status("om_task", "pr-open", "PR ready")).state, "pending");
    assert.equal(remote.length, 4);
    yield 5;
    const all = (await b.team.channel("requests").messages()).messages;
    assert.equal(all.length, 5);
    assert.deepEqual(
      all.map((m) => m.text).sort(),
      [
        goalQuestion,
        "Only fix the typo.",
        "PR ready",
        "Prepare a README change",
        "Review passed",
      ].sort(),
    );
    await b.emit("om_bot_echo", {
      rootId: "om_task",
      senderId: botId,
      content: "已收到",
    });
    assert.equal(remote.length, 4, "the bot does not acknowledge its own reply");
    await b.emit("om_uncertain", { rootId: "om_task", content: "An extra detail" });
    assert.equal(remote.length, 5);
    await b.close();
    b = await start();
    await b.emit("om_uncertain", { rootId: "om_task", content: "An extra detail" });
    assert.equal(remote.length, 5, "lost acknowledgement does not trigger a duplicate send");
    assert.equal(
      (await b.team.channel("requests").messages()).messages.filter(
        (m) => m.text === "An extra detail",
      ).length,
      1,
    );
    yield 6;
    loseReply = false;
    await b.emit("om_demo", { content: "demo: readme install" });
    const lastText = () => JSON.parse(remote.at(-1).body.content).text;
    const demoReply = (id: string, content: string, senderId?: string) =>
      b.emit(id, { rootId: "om_demo", content, senderId });
    assert.match(lastText(), /count as success for the user/);
    await demoReply("om_early", "確認，只建 Issue");
    assert.match(lastText(), /reply A or B/);
    await demoReply("om_b", "B");
    assert.match(lastText(), /Acceptance:.*success result/);
    await demoReply("om_third", "確認，只建 Issue", "ou_someone_else");
    assert.doesNotMatch(lastText(), /TEST-/);
    await b.close();
    b = await start();
    await demoReply("om_confirm", "確認，只建 Issue");
    assert.match(lastText(), /TEST-1/);
    const beforeReplay = remote.length;
    await demoReply("om_confirm", "確認，只建 Issue");
    assert.equal(remote.length, beforeReplay);
    await demoReply("om_confirm_again", "確認，只建 Issue");
    assert.match(lastText(), /TEST-1/);
    assert.ok(
      remote.filter((r) => r.path.endsWith("/om_demo/reply")).every((r) => r.body.reply_in_thread),
    );
    yield 7;
    await b.close();
    const created: any[] = [];
    let dropCreateResponse = true;
    const tracker = {
      repo: "sample/product",
      find: async (marker: string) => created.find((i) => i.body.includes(marker))?.url,
      async create(title: string, body: string) {
        const url = "https://github.com/sample/product/issues/" + (created.length + 1);
        created.push({ title, body, url });
        if (dropCreateResponse) {
          dropCreateResponse = false;
          throw new Error("Lost GitHub response after creation");
        }
        return url;
      },
    };
    const config = { tracker, githubRequester: "ou_fixture_user" };
    b = await start(config);
    const live = (id: string, content: string, senderId?: string) =>
      b.emit(id, { rootId: "om_live", content, senderId });
    await b.emit("om_live", { content: "Improve installation instructions" });
    assert.match(lastText(), /sample\/product/);
    await live("om_premature", "確認，只建 Issue");
    await live("om_goal", "A newcomer can verify installation in one command.");
    assert.match(lastText(), /one command/);
    await b.close();
    b = await start(config);
    await live("om_premature", "確認，只建 Issue");
    assert.equal(
      created.length,
      0,
      "replaying an early confirmation must not authorize a later summary",
    );
    await b.emit("om_stale", {
      rootId: "om_live",
      content: "確認，只建 Issue",
      createTime: timestamp - 100,
    });
    assert.equal(created.length, 0, "a stale confirmation cannot approve a later summary");
    await live("om_unauthorized", "確認，只建 Issue", "ou_other");
    assert.equal(created.length, 0);
    await live("om_authorized", "確認，只建 Issue");
    assert.equal(created.length, 1);
    assert.match(created[0].body, /one command/);
    assert.match(lastText(), /github\.com\/sample\/product\/issues\/1/);
    const atFirstLink = remote.length;
    await b.close();
    b = await start(config);
    await live("om_authorized", "確認，只建 Issue");
    assert.equal(remote.length, atFirstLink);
    await live("om_repeat_live", "確認，只建 Issue");
    assert.match(lastText(), /github\.com\/sample\/product\/issues\/1/);
    assert.equal(created.length, 1);
    assert.ok(
      remote.filter((r) => r.path.endsWith("/om_live/reply")).every((r) => r.body.reply_in_thread),
    );
    yield 8;
    await b.close();
    b = await start(config);
    await demoReply("om_demo_stays_mock", "確認，只建 Issue");
    assert.match(lastText(), /TEST-1/);
    assert.equal(created.length, 1, "mock confirmations never create real issues");
    assert.equal(b.issueUrl("om_demo"), null);
    assert.equal(b.issueUrl("om_live"), created[0].url);
    assert.equal(b.list().find((row) => row.root === "om_live")!.requester, "ou_fixture_user");
    yield 9;
    await b.close();
    const hash = createHash("sha256")
      .update(JSON.stringify([app, group]))
      .digest("hex");
    const db = new DatabaseSync(join(tmp, hash, "receipts.sqlite"));
    db.prepare("INSERT INTO intake_questions VALUES(?,?,?)").run(
      "om_legacy",
      "install-demo",
      "ou_fixture_user",
    );
    db.prepare("INSERT INTO intake_mock_issues(root,choice) VALUES(?,?)").run("om_legacy", "B");
    db.prepare(
      "INSERT INTO github_intake(root,repo,title,request,accepted,confirmed,url) " +
        "VALUES(?,?,?,?,?,1,?)",
    ).run(
      "om_legacy",
      tracker.repo,
      "Legacy",
      "Legacy request",
      "Legacy acceptance",
      "https://github.com/sample/product/issues/99",
    );
    db.close();
    b = await start(config);
    await b.emit("om_legacy", { content: "demo: readme install" });
    assert.match(lastText(), /success for a first-time user/);
    const legacyReceiptCount = remote.length;
    await b.close();
    b = await start(config);
    await b.emit("om_legacy", { content: "demo: readme install" });
    assert.equal(
      remote.length,
      legacyReceiptCount,
      "legacy question replay keeps the original durable text and key",
    );
    await b.emit("om_legacy_repeat", {
      rootId: "om_legacy",
      content: "確認，只建 Issue",
    });
    assert.match(lastText(), /sample\/product\/issues\/99/);
    assert.equal(created.length, 1, "legacy published demo reuses its existing URL");
    yield 10;
    // The delayed approval was written after the criteria, but before Lark posted the summary.
    await b.emit("om_order", { content: "Ordering regression", createTime: 1 });
    timestamp = 18;
    await b.emit("om_order_goal", {
      rootId: "om_order",
      content: "A useful result",
      createTime: 10,
    });
    await b.close();
    b = await start(config);
    await b.emit("om_order_goal", {
      rootId: "om_order",
      content: "A useful result",
      createTime: 10,
    });
    const countBeforeOrder = created.length;
    await b.emit("om_order_old_confirm", {
      rootId: "om_order",
      content: "確認，只建 Issue",
      createTime: 11,
    });
    assert.equal(
      created.length,
      countBeforeOrder,
      "approval before the posted summary must not create an issue",
    );
    await b.emit("om_order_fresh_confirm", {
      rootId: "om_order",
      content: "確認，只建 Issue",
      createTime: 21,
    });
    assert.equal(
      created.length,
      countBeforeOrder + 1,
      "approval after the original posted summary survives replay",
    );
    yield 11;

    // Upgraded unconfirmed rows without a trustworthy timestamp require a new summary.
    await b.emit("om_upgrade", { content: "Legacy unconfirmed", createTime: 30 });
    await b.emit("om_upgrade_goal", {
      rootId: "om_upgrade",
      content: "Original criteria",
      createTime: 31,
    });
    await b.close();
    const upgradedDb = new DatabaseSync(join(tmp, hash, "receipts.sqlite"));
    upgradedDb
      .prepare("UPDATE github_intake SET summary_sent_at=NULL WHERE root=?")
      .run("om_upgrade");
    upgradedDb.close();
    b = await start(config);
    const countBeforeUpgrade = created.length;
    await b.emit("om_upgrade_confirm", {
      rootId: "om_upgrade",
      content: "確認，只建 Issue",
      createTime: 99,
    });
    assert.equal(created.length, countBeforeUpgrade);
    assert.match(lastText(), /acceptance criteria again/);
    await b.emit("om_upgrade_new_goal", {
      rootId: "om_upgrade",
      content: "Fresh criteria",
      createTime: 100,
    });
    await b.emit("om_upgrade_new_confirm", {
      rootId: "om_upgrade",
      content: "確認，只建 Issue",
      createTime: 200,
    });
    assert.equal(created.length, countBeforeUpgrade + 1);
    yield 12;
    // A confirmation quoting an obsolete summary cannot approve its replacement.
    await b.emit("om_parent", { content: "Export a report" });
    await b.emit("om_parent_csv", { rootId: "om_parent", content: "Export CSV" });
    const oldSummaryId = "om_fixture_ack_" + remote.length;
    await b.emit("om_parent_json", { rootId: "om_parent", content: "Export JSON" });
    const newSummaryId = "om_fixture_ack_" + remote.length;
    await b.close();
    b = await start(config);
    const countBeforeParent = created.length;
    await b.emit("om_parent_stale", {
      rootId: "om_parent",
      content: "確認，只建 Issue",
      replyToMessageId: oldSummaryId,
    });
    assert.equal(
      created.length,
      countBeforeParent,
      "quoting the old summary must not authorize the new brief",
    );
    assert.match(lastText(), /references an older brief/);
    await b.emit("om_parent_unknown", {
      rootId: "om_parent",
      content: "確認，只建 Issue",
      replyToMessageId: "om_unknown",
    });
    assert.equal(
      created.length,
      countBeforeParent,
      "unknown quoted messages must not authorize the brief",
    );
    await b.emit("om_parent_valid", {
      rootId: "om_parent",
      content: "確認，只建 Issue",
      replyToMessageId: newSummaryId,
    });
    assert.equal(created.length, countBeforeParent + 1);
    assert.match(created.at(-1).body, /Export JSON/);
    await b.close();
    b = await start(config);
    await b.emit("om_parent_valid", {
      rootId: "om_parent",
      content: "確認，只建 Issue",
      replyToMessageId: newSummaryId,
    });
    assert.equal(
      created.length,
      countBeforeParent + 1,
      "replaying the valid confirmation never creates a duplicate",
    );
    yield 13;
    // The delivery trigger must originate from the confirmed requester's own thread.
    await b.close();
    let deliveryCalls = 0;
    let failCombinedRead = false;
    const deliveryConfig = {
      ...config,
      tracker: { ...tracker, async read(number: string) {
        if (failCombinedRead) { failCombinedRead = false; throw new Error("interrupted before queue"); }
        const issue = created.find((item) => item.url.endsWith("/" + number));
        if (!issue) throw new Error("missing fixture issue");
        return { title: issue.title, body: issue.body, open: true };
      } },
      deliveryStateDir: join(tmp, "delivery"),
      deliveryBackend: {
        repo: tracker.repo,
        async advance(job: { root: string; blueprint: string }) {
          deliveryCalls++;
          assert.equal(job.blueprint, "delivery");
          assert.ok(["om_delivery", "om_recovery_sent", "om_combined", "om_combined_recover"].includes(job.root));
          return {
            state: "review-ready",
            runId: "fixture-run",
            prUrl: `https://github.com/${tracker.repo}/pull/7`,
          };
        },
      },
    };
    b = await start(deliveryConfig);
    assert.throws(() => b.startDelivery("om_parent"), /previously authorized/);
    await b.emit("om_delivery", { content: "Implement a feature" });
    await b.emit("om_delivery_early", {
      rootId: "om_delivery",
      content: "開始實作",
    });
    const createdBeforeCombined = created.length;
    await b.emit("om_delivery_combined_early", {
      rootId: "om_delivery",
      content: "確認並開始",
    });
    await b.emit("om_delivery_combined_early", {
      rootId: "om_delivery",
      content: "確認並開始",
    });
    assert.equal(created.length, createdBeforeCombined);
    assert.equal(deliveryCalls, 0);
    await b.emit("om_delivery_goal", {
      rootId: "om_delivery",
      content: "The feature works",
    });
    await b.emit("om_delivery_confirm", {
      rootId: "om_delivery",
      content: "確認，只建 Issue",
    });
    assert.equal(deliveryCalls, 0);
    await b.emit("om_delivery_no_escalation", { rootId: "om_delivery", content: "確認並開始" });
    assert.equal(deliveryCalls, 0, "an issue-only approval cannot acquire delivery authority");
    assert.ok(remote.filter((r) => r.path.endsWith("/om_delivery/reply"))
      .every((r) => JSON.parse(r.body.content).text !== "Details added to the original request."));
    assert.ok(remote.some((r) => r.path.endsWith("/om_delivery/reply") && JSON.parse(r.body.content).text.includes("To request implementation")));
    await b.emit("om_delivery_early", {
      rootId: "om_delivery",
      content: "開始實作",
    });
    await b.emit("om_delivery_wrong", {
      rootId: "om_delivery",
      senderId: "ou_stranger",
      content: "開始實作",
    });
    await b.emit("om_delivery_otherchat", {
      rootId: "om_delivery",
      chatId: "oc_other",
      content: "開始實作",
    });
    await b.emit("om_delivery_ambiguous", {
      rootId: "om_delivery",
      content: "開始實作嗎",
    });
    assert.equal(deliveryCalls, 0);
    await b.emit("om_delivery_go", { rootId: "om_delivery", content: "開始實作" });
    await b.reconcile();
    assert.equal(deliveryCalls, 1);
    assert.equal(b.deliveryStatus("om_delivery")!.state, "review-ready");
    await b.close();
    const notifications = remote.filter((r) =>
      r.path.endsWith("/om_delivery/reply") && JSON.parse(r.body.content).text.includes("/issues/"),
    );
    assert.deepEqual(notifications.map((r) => r.method), ["POST", "PUT", "PUT"]);
    assert.equal(new Set(notifications.map((r) => r.id)).size, 1);
    assert.ok(JSON.parse(notifications.at(-1)!.body.content).text.endsWith("/pull/7"));
    assert.ok(
      remote.some(
        (r) =>
          r.path.endsWith("/om_delivery/reply") &&
          JSON.parse(r.body.content).text.includes("/pull/7"),
      ),
    );
    b = await start(deliveryConfig);
    await b.emit("om_delivery_go", { rootId: "om_delivery", content: "開始實作" });
    await b.reconcile();
    assert.equal(deliveryCalls, 1);
    yield 14;
    // Reproduce a crash after the bridge claim and before the queue row is saved.
    await b.emit("om_recovery", { content: "Implement another feature" });
    await b.emit("om_recovery_goal", {
      rootId: "om_recovery",
      content: "The second feature works",
    });
    loseGuidance = true;
    await b.emit("om_recovery_confirm", { rootId: "om_recovery", content: "確認，只建 Issue" });
    await b.close();
    const recoveryDb = new DatabaseSync(join(tmp, hash, "receipts.sqlite"));
    assert.equal(
      recoveryDb.prepare("DELETE FROM implementation_guidance WHERE root=?").run("om_recovery")
        .changes,
      1,
    );
    recoveryDb.close();
    b = await start(deliveryConfig);
    const recoveryReplies = () => remote.filter((r) => r.path.endsWith("/om_recovery/reply"));
    const guidanceReplies = () =>
      recoveryReplies().filter((r) => JSON.parse(r.body.content).text.includes("To request implementation"));
    const pendingReplies = () =>
      recoveryReplies().filter((r) => JSON.parse(r.body.content).text.includes("start invitation could not be verified"));
    assert.equal(b.deliveryStatus("om_recovery")?.state, "guidance-pending");
    const recoveryCalls = deliveryCalls;
    await b.emit("om_recovery_go", { rootId: "om_recovery", content: "開始實作" });
    assert.equal(pendingReplies().length, 1);
    assert.equal(guidanceReplies().length, 1);
    assert.equal(deliveryCalls, recoveryCalls);
    assert.throws(() => b.startDelivery("om_recovery"), /previously authorized/);
    const recoveryCount = remote.length;
    await b.close();
    b = await start(deliveryConfig);
    await b.emit("om_recovery_go", { rootId: "om_recovery", content: "開始實作" });
    assert.equal(remote.length, recoveryCount);
    await b.emit("om_recovery_again", { rootId: "om_recovery", content: "開始實作" });
    assert.equal(pendingReplies().length, 1);
    assert.equal(guidanceReplies().length, 1);
    assert.equal(deliveryCalls, recoveryCalls);
    assert.equal(b.deliveryStatus("om_recovery")!.state, "guidance-pending");
    yield 15;
    // A saved bridge receipt with its timestamp restores normal ordering after a crash.
    await b.emit("om_recovery_sent", { content: "Implement a third feature" });
    await b.emit("om_recovery_sent_goal", {
      rootId: "om_recovery_sent",
      content: "The third feature works",
    });
    await b.emit("om_recovery_sent_confirm", {
      rootId: "om_recovery_sent",
      content: "確認，只建 Issue",
    });
    const sentGuidanceTime = timestamp;
    await b.close();
    const sentRecoveryDb = new DatabaseSync(join(tmp, hash, "receipts.sqlite"));
    assert.equal(
      sentRecoveryDb
        .prepare("DELETE FROM implementation_guidance WHERE root=?")
        .run("om_recovery_sent").changes,
      1,
    );
    sentRecoveryDb.close();
    b = await start(deliveryConfig);
    const sentRecoveryGuidance = () =>
      remote.filter(
        (r) =>
          r.path.endsWith("/om_recovery_sent/reply") &&
          JSON.parse(r.body.content).text.includes("To request implementation"),
      );
    const callsBeforeSentRecovery = deliveryCalls;
    await b.emit("om_recovery_sent_stale", {
      rootId: "om_recovery_sent",
      content: "開始實作",
      createTime: sentGuidanceTime,
    });
    assert.equal(deliveryCalls, callsBeforeSentRecovery);
    assert.throws(() => b.startDelivery("om_recovery_sent"), /previously authorized/);
    await b.emit("om_recovery_sent_fresh", {
      rootId: "om_recovery_sent",
      content: "開始實作",
      createTime: sentGuidanceTime + 1,
    });
    await b.reconcile();
    assert.equal(deliveryCalls, callsBeforeSentRecovery + 1);
    assert.equal(sentRecoveryGuidance().length, 1);
    await b.close();
    b = await start(deliveryConfig);
    await b.emit("om_recovery_sent_fresh", {
      rootId: "om_recovery_sent",
      content: "開始實作",
      createTime: sentGuidanceTime + 1,
    });
    await b.reconcile();
    assert.equal(deliveryCalls, callsBeforeSentRecovery + 1);
    assert.equal(sentRecoveryGuidance().length, 1);

    // A live-shaped command approves the presented brief and launches once, without guidance.
    const pilotRequest = "Make setup easier. In docs/install.md, show how to verify the installed CLI.";
    await b.emit("om_combined", { content: pilotRequest });
    await b.emit("om_combined_early", { rootId: "om_combined", content: "確認並開始" });
    await b.emit("om_combined_goal", { rootId: "om_combined", content: "A newcomer can complete setup" });
    assert.match(lastText(), /confirm and start/);
    await b.emit("om_combined_early", { rootId: "om_combined", content: "確認並開始" });
    await b.emit("om_combined_wrong", { rootId: "om_combined", content: "確認並開始", senderId: "stranger" });
    const beforeCombined = deliveryCalls;
    const beforeIssues = created.length;
    await b.emit("om_combined_approved", { rootId: "om_combined", content: "確認並開始" });
    await b.reconcile();
    assert.equal(created.length, beforeIssues + 1);
    assert.equal(created.at(-1)!.title, "Make setup easier");
    assert.ok(created.at(-1)!.body.includes(pilotRequest));
    assert.equal(deliveryCalls, beforeCombined + 1);
    assert.equal(b.deliveryStatus("om_combined")?.state, "review-ready");
    assert.ok(remote.filter((r) => r.path.endsWith("/om_combined/reply"))
      .every((r) => !JSON.parse(r.body.content).text.includes("To request implementation")));
    await b.close();
    const progressWrites = remote.filter((r) =>
      r.path.endsWith("/om_combined/reply") && JSON.parse(r.body.content).text.includes("/issues/"),
    );
    assert.deepEqual(progressWrites.map((r) => r.method), ["POST", "PUT"]);
    assert.equal(progressWrites[0].id, progressWrites[1].id);
    assert.ok(JSON.parse(progressWrites[1].body.content).text.endsWith("/pull/7"));
    b = await start(deliveryConfig);
    await b.emit("om_combined_approved", { rootId: "om_combined", content: "確認並開始" });
    await b.reconcile();
    assert.equal(created.length, beforeIssues + 1);
    assert.equal(deliveryCalls, beforeCombined + 1);

    await b.emit("om_combined_uncertain", { content: "A second setup change" });
    await b.emit("om_combined_uncertain_goal", { rootId: "om_combined_uncertain", content: "The setup succeeds" });
    const beforeUncertainIssues = created.length;
    loseReply = true;
    await b.emit("om_combined_uncertain_approve", { rootId: "om_combined_uncertain", content: "確認並開始" });
    assert.equal(created.length, beforeUncertainIssues + 1);
    assert.equal(deliveryCalls, beforeCombined + 1);
    await b.close();
    b = await start(deliveryConfig);
    await b.reconcile();
    await b.emit("om_combined_uncertain_approve", { rootId: "om_combined_uncertain", content: "確認並開始" });
    assert.equal(created.length, beforeUncertainIssues + 1);
    assert.equal(deliveryCalls, beforeCombined + 1, "an ambiguous link receipt cannot launch");

    await b.emit("om_combined_recover", { content: "Recover setup change" });
    await b.emit("om_combined_recover_goal", { rootId: "om_combined_recover", content: "Setup finishes" });
    failCombinedRead = true;
    const beforeRecoveryIssues = created.length;
    await assert.rejects(b.emit("om_combined_recover_approve", { rootId: "om_combined_recover", content: "確認並開始" }), /interrupted before queue/);
    assert.equal(created.length, beforeRecoveryIssues + 1);
    assert.equal(deliveryCalls, beforeCombined + 1);
    await b.close();
    b = await start(deliveryConfig);
    await b.reconcile();
    assert.equal(created.length, beforeRecoveryIssues + 1);
    assert.equal(deliveryCalls, beforeCombined + 2);
    await b.reconcile();
    assert.equal(deliveryCalls, beforeCombined + 2);

    await b.emit("om_before_grill", { content: "Write a setup guide" });
    await b.close();

    // Clear requests can go straight to a brief. A policy decision needs choices,
    // an answer from the requester, and approval of the latest visible brief.
    const clearRequest = "In README.md replace 'intall' with 'install'. Only change that word.";
    const clearBrief = "README.md says 'install' and the rest of the file is unchanged.";
    const refundRequest = "Let customers request refunds.";
    const refundQuestions = {
      questions: [
        { question: "Which orders qualify?", options: ["Unshipped orders", "All orders"] },
        { question: "Which amount is refundable?", options: ["Full order", "Selected items"] },
        {
          question: "What happens after the deadline?",
          options: ["Show a reason", "Offer store credit"],
        },
      ],
    };
    const refundAnswer = "1A, 2A, 3A. The deadline is 7 days.";
    const firstBrief =
      "Within 7 days, refund an unshipped order in full. After that, show a reason.";
    const revision = "Change the deadline to 30 days.";
    const finalBrief = firstBrief.replace("7 days", "30 days");
    const teamRequest = "Show the support schedule in the app.";
    const teamQuestion = {
      questions: [
        { question: "Which time zone should customers see?", options: ["Their local time", "UTC"] },
      ],
    };
    const teamAnswer = "Use UTC.";
    const teamBrief = "Customers see the support schedule in UTC.";
    const decisions = new Map<string, any>([
      [clearRequest, { brief: clearBrief, runLength: "short" }],
      [refundRequest, refundQuestions],
      [refundAnswer, { brief: firstBrief }],
      [revision, { brief: finalBrief }],
      [teamRequest, teamQuestion],
      [teamAnswer, { brief: teamBrief }],
    ]);
    const grillCalls: any[] = [];
    let failRevision = true;
    const withGrill = {
      ...deliveryConfig,
      async grill(input: any) {
        grillCalls.push(structuredClone(input));
        const text = input.answer ?? input.request;
        if (text === revision && failRevision) {
          failRevision = false;
          throw new Error("fixture model unavailable");
        }
        assert.ok(decisions.has(text), `Unexpected decision request: ${text}`);
        return decisions.get(text);
      },
    };
    const reply = (rootId: string, id: string, content: string, options = {}) =>
      b.emit(id, { rootId, content, ...options });
    const confirm = "確認，只建 Issue";
    const initialIssues = created.length;
    const initialDispatches = deliveryCalls;
    b = await start(withGrill);

    await reply(
      "om_before_grill",
      "om_existing_answer",
      "One install command appears in the guide.",
    );
    assert.match(lastText(), /One install command/);
    await demoReply("om_demo_with_grill", "確認，只建 Issue");
    assert.match(lastText(), /TEST-1/);
    assert.equal(
      grillCalls.length,
      0,
      "enabling grilling leaves in-progress legacy and demo threads intact",
    );

    await b.emit("om_grill_clear", { content: clearRequest });
    assert.ok(
      lastText().includes(clearBrief),
      "a clear request immediately shows its acceptance brief",
    );
    assert.equal(created.length, initialIssues);
    assert.equal(grillCalls.length, 1);
    assert.equal(grillCalls[0].answer, null);
    assert.equal(grillCalls[0].targetRepo, deliveryConfig.tracker.repo);
    await reply("om_grill_clear", "om_clear_ok", confirm);
    await reply("om_grill_clear", "om_clear_ok_again", confirm);
    assert.equal(created.length, initialIssues + 1);
    assert.ok(created.at(-1).body.includes(clearRequest));
    assert.ok(created.at(-1).body.includes(clearBrief + "\n\nRun length: short"));
    assert.equal(deliveryCalls, initialDispatches);
    yield 16;

    await b.emit("om_grill_refund", { content: refundRequest });
    for (const { question, options } of refundQuestions.questions) {
      for (const value of [question, ...options]) assert.ok(lastText().includes(value));
    }
    const callsAfterQuestions = grillCalls.length;
    const repliesAfterQuestions = remote.length;
    await b.close();
    b = await start(withGrill);
    await b.emit("om_grill_refund", { content: refundRequest });
    assert.equal(
      remote.length,
      repliesAfterQuestions,
      "a replay after restart sends no second question set",
    );
    assert.equal(
      grillCalls.length,
      callsAfterQuestions,
      "a replay after restart never asks the model twice",
    );
    await reply("om_grill_refund", "om_refund_early", confirm);
    await reply("om_grill_refund", "om_refund_other_sender", refundAnswer, {
      senderId: "ou_teammate",
    });
    assert.equal(grillCalls.length, callsAfterQuestions);
    assert.equal(created.length, initialIssues + 1);
    await reply("om_grill_refund", "om_refund_answer", refundAnswer);
    assert.ok(lastText().includes(firstBrief));
    assert.equal(grillCalls.at(-1).request, refundRequest);
    assert.equal(grillCalls.at(-1).answer, refundAnswer);
    assert.deepEqual(grillCalls.at(-1).history, [{ answer: null, decision: refundQuestions }]);
    const oldBriefMessage = "om_fixture_ack_" + remote.length;

    await reply("om_grill_refund", "om_refund_revision", revision);
    assert.match(lastText(), /retry|try again|reply again/);
    await reply("om_grill_refund", "om_failed_revision_approval", confirm, {
      replyToMessageId: oldBriefMessage,
    });
    assert.equal(
      created.length,
      initialIssues + 1,
      "a model failure during a revision invalidates the old brief",
    );
    await b.close();
    b = await start(withGrill);
    await reply("om_grill_refund", "om_refund_retry", revision);
    assert.ok(lastText().includes(finalBrief));
    assert.ok(grillCalls.at(-1).history.some((turn: any) => turn.answer === refundAnswer));
    const currentBriefMessage = "om_fixture_ack_" + remote.length;
    const afterRevision = { replies: remote.length, calls: grillCalls.length };
    await b.close();
    b = await start(withGrill);
    await reply("om_grill_refund", "om_refund_retry", revision);
    assert.equal(remote.length, afterRevision.replies);
    assert.equal(grillCalls.length, afterRevision.calls);
    await reply("om_grill_refund", "om_refund_early", confirm);
    await reply("om_grill_refund", "om_refund_old_quote", confirm, {
      replyToMessageId: oldBriefMessage,
    });
    assert.equal(
      created.length,
      initialIssues + 1,
      "early or obsolete approvals cannot file the revised brief",
    );
    await reply("om_grill_refund", "om_refund_current", confirm, {
      replyToMessageId: currentBriefMessage,
    });
    assert.equal(created.length, initialIssues + 2);
    assert.ok(created.at(-1).body.includes(finalBrief));
    assert.ok(!created.at(-1).body.includes(firstBrief));
    yield 17;

    const member = { senderId: "ou_teammate" };
    await b.emit("om_grill_team", { ...member, content: teamRequest });
    assert.equal(grillCalls.at(-1).targetRepo, undefined);
    assert.ok(lastText().includes(teamQuestion.questions[0]!.question));
    const callsBeforeOwnerReply = grillCalls.length;
    await reply("om_grill_team", "om_team_answer_from_owner", teamAnswer);
    assert.equal(
      grillCalls.length,
      callsBeforeOwnerReply,
      "the configured filer cannot answer for a teammate",
    );
    await reply("om_grill_team", "om_team_answer", teamAnswer, member);
    assert.ok(lastText().includes(teamBrief));
    assert.match(lastText(), /confirm brief/);
    await reply("om_grill_team", "om_team_confirm", "確認需求", member);
    assert.match(lastText(), /Brief confirmed/);
    await reply("om_grill_team", "om_team_file", confirm, member);
    await reply("om_grill_team", "om_team_start", "開始實作", member);
    await reply("om_grill_team", "om_owner_file", confirm);
    await reply("om_grill_team", "om_owner_start", "開始實作");
    await b.reconcile();
    assert.equal(b.issueUrl("om_grill_team"), null);
    assert.equal(created.length, initialIssues + 2);
    assert.equal(deliveryCalls, initialDispatches);
    yield 18;

    // A requester can send a correction while the model is preparing the first
    // brief. Both messages must reach intake through the real Chat SDK.
    await b.close();
    const modelStarted = Promise.withResolvers();
    const releaseModel = Promise.withResolvers();
    const overlappingAnswers: string[] = [];
    b = await start({
      ...deliveryConfig,
      async grill({ answer }: { answer: string | null }) {
        if (answer === null) return refundQuestions;
        overlappingAnswers.push(answer);
        if (answer === refundAnswer) {
          modelStarted.resolve();
          await releaseModel.promise;
          return { brief: firstBrief };
        }
        assert.equal(answer, revision);
        return { brief: finalBrief };
      },
    });
    const overlapRoot = "om_grill_overlap";
    await b.emit(overlapRoot, { content: refundRequest });
    const firstAnswer = reply(overlapRoot, "om_overlap_first", refundAnswer);
    await modelStarted.promise;
    const correction = reply(overlapRoot, "om_overlap_revision", revision);
    const bothAnswers = Promise.allSettled([firstAnswer, correction]);
    // Let the adapter route the second message while the first still owns the thread.
    await new Promise(setImmediate);
    releaseModel.resolve();
    const results = await bothAnswers;
    assert.deepEqual(
      overlappingAnswers,
      [refundAnswer, revision],
      "a busy thread must retain the next requester correction",
    );
    for (const result of results) assert.equal(result.status, "fulfilled");
    const overlapTexts = remote
      .filter((r) => r.path.endsWith("/" + overlapRoot + "/reply"))
      .map((r) => JSON.parse(r.body.content).text);
    assert.ok(overlapTexts.some((text) => text.includes(finalBrief)));
    assert.ok(
      !overlapTexts.includes("Details added to the original request."),
      "an answer that gets its own reply is not preceded by the generic receipt",
    );
    const summaryId = (brief: string) => {
      const index = remote.findIndex(
        (r) =>
          r.path.endsWith("/" + overlapRoot + "/reply") &&
          JSON.parse(r.body.content).text.includes(brief),
      );
      assert.ok(index >= 0, "the original thread must receive the brief");
      return "om_fixture_ack_" + (index + 1);
    };
    const issuesBeforeOverlap = created.length;
    await reply(overlapRoot, "om_overlap_old_approval", confirm, {
      replyToMessageId: summaryId(firstBrief),
    });
    assert.equal(
      created.length,
      issuesBeforeOverlap,
      "the first brief cannot be filed after a newer answer",
    );
    await reply(overlapRoot, "om_overlap_current_approval", confirm, {
      replyToMessageId: summaryId(finalBrief),
    });
    assert.equal(created.length, issuesBeforeOverlap + 1);
    assert.ok(created.at(-1).body.includes(finalBrief));
    assert.ok(!created.at(-1).body.includes(firstBrief));
    yield 19;
    await b.close();
    const postCalls: any[] = [];
    b = await start({
      ...deliveryConfig,
      async grill(input: any) {
        postCalls.push(structuredClone(input));
        return input.answer === null ? teamQuestion : { brief: "Saved answer" };
      },
    });
    const answer = "First line\nSecond line";
    await b.emit("om_text_compare", { content: teamRequest });
    const textStart = remote.length;
    await b.emit("om_text_answer", { rootId: "om_text_compare", content: answer });
    const textReplies = remote.slice(textStart).map((r) => JSON.parse(r.body.content).text);
    const textInput = postCalls.at(-1);
    await b.emit("om_post_compare", { content: teamRequest, rawContentType: "post" });
    assert.ok(b.lookup("om_post_compare"));
    const postStart = remote.length;
    await b.emit("om_post_answer", { rootId: "om_post_compare", content: answer, rawContentType: "post" });
    assert.deepEqual(remote.slice(postStart).map((r) => JSON.parse(r.body.content).text), textReplies);
    assert.deepEqual(postCalls.at(-1), textInput);
    assert.ok(JSON.stringify(await b.team.thread(b.lookup("om_post_compare")!)).includes("First line\\nSecond line"));
    await b.emit("om_post_image", { rootId: "om_post_compare", content: 'Look ![image](secret_key) <file key="file_key" name="example.txt"/> <file key="other"/>', rawContentType: "post" });
    assert.equal(postCalls.at(-1).answer, "Look [Image] [Attachment: example.txt] [Attachment]");
    assert.ok(JSON.stringify(await b.team.thread(b.lookup("om_post_compare")!)).includes("[Attachment: example.txt]"));
    const beforeFile = { calls: postCalls.length, replies: remote.length };
    await b.emit("om_file_ignored", { rootId: "om_post_compare", content: "file", rawContentType: "file" });
    assert.deepEqual({ calls: postCalls.length, replies: remote.length }, beforeFile);
    yield 20;
    await b.close();
    let downloads = 0;
    const attachmentCalls: any[] = [];
    const email = "From: alice@example.com\r\nTo: bob@example.com\r\nDate: Tue, 01 Dec 2026 00:00:00 +0000\r\nSubject: Fixture\r\n\r\nSynthetic body";
    const attachmentConfig = {
      ...deliveryConfig,
      async download(_id: string, key: string, _type: "file" | "image", dest: string) {
        downloads++;
        if (key === "bad") throw new Error("download failed");
        const data = key === "img" ? Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC", "base64") : email;
        writeFileSync(dest, data);
        return { bytesWritten: Buffer.byteLength(data), contentType: key === "img" ? "image/png" : "message/rfc822" };
      },
      async grill(input: any) { attachmentCalls.push(structuredClone(input)); return input.answer === null ? teamQuestion : { brief: "Attachment brief" }; },
    };
    b = await start(attachmentConfig);
    await b.emit("om_attachment_root", { content: "Attachment request" });
    const fileEvent = { rootId: "om_attachment_root", rawContentType: "file", content: '<file key="mail" name="mail.eml"/>', resources: [{ type: "file", fileKey: "mail", fileName: "mail.eml" }] };
    const callsBeforeFile = attachmentCalls.length;
    const repliesBeforeFile = remote.length;
    await b.emit("om_attachment_file", fileEvent);
    await b.emit("om_attachment_file", fileEvent);
    assert.equal(downloads, 1);
    assert.equal(attachmentCalls.length, callsBeforeFile);
    assert.equal(remote.length, repliesBeforeFile + 1);
    assert.equal(lastText(), "Attachment received: mail.eml. I’ll refer to it in my next reply.");
    await b.close();
    b = await start(attachmentConfig);
    await b.emit("om_attachment_answer", { rootId: "om_attachment_root", content: "Use this email" });
    const extracted = attachmentCalls.at(-1).attachments[0].text;
    for (const value of ["From: alice@example.com", "To: bob@example.com", "Date: 2026-12-01", "Subject: Fixture", "Synthetic body"]) assert.ok(extracted.includes(value));
    assert.equal(downloads, 1);
    const beforeIgnored = remote.length;
    await b.emit("om_attachment_other", { ...fileEvent, senderId: "ou_other" });
    await b.emit("om_root_file", { rawContentType: "file", content: fileEvent.content, resources: fileEvent.resources });
    assert.equal(downloads, 1); assert.equal(remote.length, beforeIgnored);
    await b.emit("om_bad_file", { rootId: "om_attachment_root", rawContentType: "file", content: '<file key="bad" name="bad.txt"/>', resources: [{ type: "file", fileKey: "bad", fileName: "bad.txt" }] });
    assert.equal(lastText(), "Could not read attachment bad.txt (Download failed).");
    const afterFailure = remote.length;
    await b.emit("om_bad_file", { rootId: "om_attachment_root", rawContentType: "file", content: '<file key="bad" name="bad.txt"/>', resources: [{ type: "file", fileKey: "bad", fileName: "bad.txt" }] });
    assert.equal(remote.length, afterFailure); assert.equal(downloads, 2);
    await b.emit("om_answer_after_bad", { rootId: "om_attachment_root", content: "Continue" });
    assert.equal(attachmentCalls.at(-1).attachments.length, 1);
    await b.emit("om_image_root", { content: "Image request ![image](img)", rawContentType: "post", resources: [{ type: "image", fileKey: "img" }] });
    const imageInput = attachmentCalls.at(-1);
    assert.equal(imageInput.attachments[0].status, "image");
    assert.ok(imageInput.images[0].startsWith(tmp + "/"));
    assert.ok(imageInput.images[0].includes("/attachments/"));
    const firstBadRoot = remote.length;
    await b.emit("om_bad_image_root", { content: "Broken ![image](bad)", rawContentType: "post", resources: [{ type: "image", fileKey: "bad", fileName: "broken.png" }] });
    const failureReplies = remote.slice(firstBadRoot).map((r) => JSON.parse(r.body.content).text).filter((text: string) => text === "Could not read attachment broken.png (Download failed).");
    assert.equal(failureReplies.length, 1);
    assert.equal(attachmentCalls.at(-1).images, undefined);
    const issueBeforeAttachment = created.length;
    await b.emit("om_attachment_confirm", { rootId: "om_attachment_root", content: "確認，只建 Issue" });
    assert.equal(created.length, issueBeforeAttachment + 1);
    assert.ok(created.at(-1).body.includes("Synthetic body"));
    assert.ok(created.at(-1).body.includes("/attachments/"));
    // Reopen before an ordinary answer with each recoverable state.
    for (const state of ["downloaded", "pending"] as const) {
      const root = `om_restart_${state}`, file = `om_restart_file_${state}`;
      await b.emit(root, { content: "Restart request" });
      await b.emit(file, { rootId: root, rawContentType: "file", content: '<file key="mail" name="mail.eml"/>', resources: [{ type: "file", fileKey: "mail", fileName: "mail.eml" }] });
      await b.close();
      const stateDb = new DatabaseSync(join(tmp, stateHash, "receipts.sqlite"));
      const row = stateDb.prepare("SELECT path FROM lark_attachments WHERE message_id=?").get(file) as { path: string };
      if (state === "pending") rmSync(row.path);
      stateDb.prepare("UPDATE lark_attachments SET state=?,text=NULL,kind=NULL WHERE message_id=?").run(state, file);
      stateDb.close();
      const beforeDownload: number = downloads;
      b = await start(attachmentConfig);
      await b.emit(`om_restart_answer_${state}`, { rootId: root, content: "Use this email" });
      assert.match(attachmentCalls.at(-1).attachments[0].text, /Synthetic body/);
      assert.equal(downloads - beforeDownload, state === "pending" ? 1 : 0);
    }
    yield 21;
    // A greeting is answered directly: no generic receipt, no summary, and nothing that a confirmation can file.
    await b.close();
    const greeting = "你好！我是需求助手，可以幫你整理 OSU 的需求。";
    b = await start({
      ...deliveryConfig,
      async grill({ answer }: { answer: string | null }) {
        return answer === null ? { reply: greeting } : { reply: "目前還沒有要整理的需求。" };
      },
    });
    const greetRoot = "om_greeting";
    const greetStart = remote.length;
    const greetTexts = () =>
      remote
        .slice(greetStart)
        .filter((r) => r.path.endsWith("/" + greetRoot + "/reply"))
        .map((r) => JSON.parse(r.body.content).text);
    await b.emit(greetRoot, { content: "你好" });
    assert.deepEqual(greetTexts(), [greeting], "a greeting gets only the model's reply");
    const filedBeforeGreeting = created.length;
    await reply(greetRoot, "om_greeting_confirm", confirm);
    assert.equal(created.length, filedBeforeGreeting, "a plain reply leaves no summary to file");
    assert.ok(!greetTexts().some((text) => text.startsWith("Brief")));
    yield 22;
  } finally {
    if (b) {
      try {
        await b.close();
      } catch {
        // The test may already have closed the bridge.
      }
    }
    rmSync(tmp, { recursive: true, force: true });
  }
}

const names = [
  "only a mention in the test group starts a Board thread",
  "saved requests and follow-ups get a single in-thread receipt",
  "follow-up stays on original Board thread",
  "status targets the source Lark message, in-thread, once",
  "redelivery after bridge restart reuses the durable Board thread",
  "lost outbound receipt stays pending across restart with no second send",
  "an ambiguous acknowledgement stays pending after restart without a duplicate reply " +
    "or Board message",
  "the requester receives the intake question, chooses B and confirms the same simulated " +
    "issue across restart and repeated confirmation",
  "live tracker files the confirmed brief once, recovers a lost create response, " +
    "and returns the same URL after restart",
  "mock requests remain mock and saved issue URLs and requesters are readable",
  "legacy demo question and already published URL remain compatible",
  "approval is ordered against the actual Lark summary timestamp across restart",
  "unconfirmed legacy summaries without a timestamp require a fresh summary",
  "quoted approvals must target the latest summary across restart and replay",
  "only the original requester can start delivery in its confirmed thread; replay survives restart",
  "claimed guidance recovers as pending on the first fresh command across restart",
  "a clear task needs no extra question and two explicit filing confirmations create one issue",
  "three refund questions retain their choices and answers across restart; " +
    "only the latest brief can be filed",
  "a teammate clarifies and confirms a Board brief; neither sender can file or dispatch " +
    "from that thread",
  "a revision sent while the model is busy supersedes the first brief and only the latest " +
    "approval files it",
  "rich text follows the text path and replaces resource tokens",
  "attachments enter interviews once and survive restart",
  "a greeting gets a direct reply with no receipt and nothing to file",
];
for (const [index, name] of names.entries()) {
  test(
    name,
    async () => {
      const cases = bridgeCases();
      try {
        for (let current = 0; current <= index; current++) {
          const step = await cases.next();
          assert.equal(step.done, false);
          assert.equal(step.value, current);
        }
      } finally {
        await cases.return(undefined);
      }
    },
    30000,
  );
}


test("ambiguous reply bodies remain claimed without a receipt or retry", async () => {
  const dir = mkdtempSync(join(tmpdir(), "lark-ambiguous-"));
  const appId = "fixture-app";
  const chatId = "fixture-chat";
  let sends = 0;
  let body = "null";
  const bridge = openBridge({
    appId,
    appSecret: "fixture-secret",
    chatId,
    stateDir: dir,
    request: async (request) => {
      if (request.url.includes("tenant_access_token")) {
        return Response.json({ code: 0, tenant_access_token: "fixture-token" });
      }
      sends++;
      return new Response(body, { status: 200 });
    },
  });
  try {
    const root = await bridge.team.post("requests", { id: "root", text: "request", noSync: true });
    const hash = createHash("sha256").update(JSON.stringify([appId, chatId])).digest("hex");
    const db = new DatabaseSync(join(dir, hash, "receipts.sqlite"));
    try {
      db.prepare("INSERT INTO threads VALUES (?, ?)").run("ROOT", root.id);
      for (const [index, response] of ["null", "{}", "not json", '{"code":0}'].entries()) {
        body = response;
        const event = `event-${index}`;
        assert.deepEqual(await bridge.status("ROOT", event, "text"), { state: "pending" });
        const id = createHash("sha256")
          .update(JSON.stringify(["status", appId, chatId, "ROOT", event]))
          .digest("hex");
        const row = db.prepare("SELECT claimed, receipt FROM deliveries WHERE id=?").get(id);
        assert.equal(row?.claimed, 1);
        assert.equal(row?.receipt, null);
        assert.deepEqual(await bridge.status("ROOT", event, "text"), { state: "pending" });
        assert.equal(sends, index + 1);
      }
    } finally {
      db.close();
    }
  } finally {
    await bridge.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
