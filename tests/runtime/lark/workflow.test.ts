import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "bun:test";
import { openBridge } from "@caffeine/lark/bridge";
import { createGrill } from "@caffeine/lark/grill-model";
import { reportPeriod } from "@caffeine/lark/progress";

const repo = "fixture/product";
const appId = "cli_workflow";
const chatId = "oc_workflow";
const requester = "ou_requester";
const botId = "ou_caffeine";
const issueUrl = "https://github.com/" + repo + "/issues/7";
const prUrl = "https://github.com/" + repo + "/pull/8";
const manualLink = "GitHub issue: " + issueUrl + "\nBrief confirmed. Preparing to queue delivery.";
const local = (value: string) => Date.parse(value + "+08:00");

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "lark-workflow-"));
  const stateKey = createHash("sha256")
    .update(JSON.stringify([appId, chatId]))
    .digest("hex");
  const receipts = [] as { text: string; root: string; group: string | null; method: string; id: string }[];
  let accept = (text: string, _method: string): Response | undefined | Promise<Response | undefined> => {
    void text;
    return undefined;
  };
  let stamp = 1000;
  let clock = local("2026-12-07T00:00:00");
  async function start(options: Partial<Parameters<typeof openBridge>[0]> = {}) {
    let onMessage: (event: unknown) => void | Promise<void>;
    const pending: Promise<unknown>[] = [];
    const bridge = openBridge({
      appId,
      appSecret: "fixture-secret",
      chatId,
      stateDir: dir,
      now: () => clock,
      ...options,
      channelFactory: () =>
        ({
          on: (name: string, handler: typeof onMessage) => {
            if (name === "message") onMessage = handler;
          },
          connect: async () => {},
          disconnect: async () => {},
          botIdentity: { openId: botId },
        }) as unknown as ReturnType<
          NonNullable<Parameters<typeof openBridge>[0]["channelFactory"]>
        >,
      request: async (request) => {
        const url = new URL(request.url);
        assert.equal(url.origin, "https://open.larksuite.com");
        if (url.pathname.endsWith("/tenant_access_token/internal")) {
          return Response.json({ code: 0, tenant_access_token: "fixture-token" });
        }
        const body = await request.json();
        const text = JSON.parse(body.content).text;
        const group = body.receive_id ?? null;
        if (group) assert.equal(url.searchParams.get("receive_id_type"), "chat_id");
        const editing = request.method === "PUT";
        const id = editing ? url.pathname.split("/").at(-1)! : "om_ack_" + (receipts.length + 1);
        const root = editing ? receipts[Number(id.slice("om_ack_".length)) - 1]!.root : url.pathname.split("/").at(-2)!;
        receipts.push({ text, root, group, method: request.method, id });
        return (
          (await accept(text, request.method)) ??
          Response.json({
            code: 0,
            data: { message_id: id, ...(editing ? {update_time: String(++stamp)} : {create_time: String(++stamp)}) },
          })
        );
      },
    });
    const process = bridge.chat.processMessage.bind(bridge.chat);
    bridge.chat.processMessage = (...args) => {
      const result = process(...args);
      pending.push(result);
      return result;
    };
    await bridge.chat.initialize();
    return {
      ...bridge,
      emit: async (
        messageId: string,
        content: string,
        opts: {
          rootId?: string;
          senderId?: string;
          createTime?: number;
          group?: string;
        } = {},
      ) => {
        await onMessage({
          messageId,
          rootId: opts.rootId,
          senderId: opts.senderId ?? requester,
          content,
          chatId: opts.group ?? chatId,
          chatType: "group",
          rawContentType: "text",
          mentionedBot: true,
          createTime: opts.createTime ?? ++stamp,
          mentions: [],
          resources: [],
        });
        await Promise.all(pending.splice(0));
      },
      close: async () => {
        await bridge.chat.shutdown();
        await bridge.close();
      },
    };
  }
  return {
    dir,
    receipts,
    start,
    setClock: (value: number) => {
      clock = value;
    },
    setSend: (fn: typeof accept) => {
      accept = fn;
    },
    db: () => new DatabaseSync(join(dir, stateKey, "receipts.sqlite")),
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}

test("a configured GitHub brief needs one confirmation and keeps the repo out of Board interviews", async () => {
  const f = fixture();
  const settings = join(f.dir, "interview.json");
  writeFileSync(settings, "{}");
  const inputs: string[] = [];
  const grill = createGrill(settings, async ({ instructions }) => {
    inputs.push(instructions);
    return JSON.stringify({ brief: "Add a Lark example to the handbook and check its links." });
  }, { githubRepo: repo });
  let title = "", body = "", starts = 0, creates = 0;
  const bot = await f.start({
    grill,
    githubRequester: requester,
    tracker: {
      repo,
      read: async () => ({ title, body, open: true }),
      find: () => null,
      create: (t, b) => {
        creates++;
        title = t;
        body = b;
        return issueUrl;
      },
    },
    deliveryStateDir: f.dir,
    deliveryBackend: {
      repo,
      advance: () => {
        starts++;
        return { state: "running", runId: "handbook" };
      },
    },
  });
  try {
    const request = "Add a Lark example to the delivery handbook. Check the Markdown links.";
    const rootId = "om_handbook";
    await bot.emit(rootId, request);
    assert.equal(inputs.length, 1);
    assert.ok(inputs[0]!.includes(repo), "The configured repository must reach the interview without a feature map");
    assert.match(f.receipts.at(-1)!.text, /confirm and start/);
    assert.deepEqual([creates, starts], [0, 0]);
    await bot.emit("om_approve", "確認並開始", { rootId });
    await bot.reconcile();
    assert.deepEqual([inputs.length, creates, starts], [1, 1, 1]);
    await bot.emit("om_board", request, { senderId: "teammate" });
    assert.equal(inputs.length, 2);
    assert.ok(!inputs[1]!.includes(repo));
    assert.doesNotMatch(f.receipts.at(-1)!.text, /confirm and start/);
  } finally {
    await bot.close();
    f.cleanup();
  }
});

for (const mode of ["filed", "linked"]) {
  test(`${mode} manual retry rechecks the issue before a first run and recovers after restoration`, async () => {
    const f = fixture();
    let title = "Existing", body = "Original", attempts = 0, starts = 0;
    const options: Partial<Parameters<typeof openBridge>[0]> = {
      githubRequester: requester,
      tracker: { repo, read: async () => ({ title, body, open: true }),
        find: () => null, create: (t, b) => { assert.equal(mode, "filed"); title = t; body = b; return issueUrl; } },
      grill: () => ({ brief: "Original request works" }),
      deliveryStateDir: f.dir,
      deliveryBackend: { repo, advance: () => {
        attempts++;
        if (attempts === 1) throw new Error("interrupted before run id");
        starts++;
        return { state: "running", runId: "run" };
      } },
    };
    let bot = await f.start(options);
    try {
      await bot.emit("om_retry_issue", mode === "filed" ? "Fix dashboard" : "釐清 #7");
      if (mode === "filed")
        await bot.emit("om_retry_file", "確認，只建 Issue", { rootId: "om_retry_issue" });
      const original = body;
      await bot.emit("om_retry_start", "開始實作", { rootId: "om_retry_issue" });
      await bot.reconcile();
      await bot.close();
      assert.equal(attempts, 1);
      body = "Changed after the failed start";
      bot = await f.start(options);
      bot.startDelivery("om_retry_issue");
      await bot.reconcile();
      assert.equal(attempts, 1, "changed issue must hold the queued retry");
      assert.equal(starts, 0);
      body = original;
      bot.startDelivery("om_retry_issue");
      await bot.reconcile();
      assert.equal(attempts, 2);
      assert.equal(starts, 1);
      await bot.reconcile();
      assert.equal(starts, 1);
    } finally { await bot.close(); f.cleanup(); }
  });
}

for (const outcome of ["rate-limit", "unknown"] as const) {
  test(`linked manual kickoff ${outcome} does not allow fresh commands to bypass its first link`, async () => {
    const f = fixture();
    const now = Date.now();
    f.setClock(now);
    let armed = false, attempts = 0, starts = 0;
    f.setSend((text, method) => {
      if (!armed || method !== "POST" || text !== manualLink) return;
      attempts++;
      if (attempts === 1) {
        if (outcome === "unknown") throw new Error("response lost after acceptance");
        return new Response("", { status: 429, headers: { "Retry-After": "2" } });
      }
    });
    const options: Partial<Parameters<typeof openBridge>[0]> = {
      githubRequester: requester,
      tracker: { repo, read: async () => ({ title: "Existing", body: "Original", open: true }),
        find: () => null, create: () => { throw new Error("must not create"); } },
      grill: () => ({ brief: "Original request works" }),
      deliveryStateDir: f.dir,
      deliveryBackend: { repo, advance: () => { starts++; return { state: "running", runId: "run" }; } },
    };
    let bot = await f.start(options);
    try {
      await bot.emit("om_link_pending", "釐清 #7");
      armed = true;
      await bot.emit("om_link_first", "開始實作", { rootId: "om_link_pending" });
      assert.equal(attempts, 1);
      assert.equal(starts, 0);
      const digest = (text: string) => createHash("sha256").update(JSON.stringify([text])).digest("hex");
      const priorLink = "GitHub Issue：" + issueUrl + "\n已確認需求，準備排入實作佇列。";
      const db = f.db();
      try {
        const seeded = db.prepare("UPDATE deliveries SET body_hash=? WHERE body_hash=?")
          .run(digest(priorLink), digest(manualLink));
        assert.equal(seeded.changes, 1);
      } finally {
        db.close();
      }
      await bot.close();
      bot = await f.start(options);
      f.setClock(now + 1999);
      await bot.emit("om_link_fresh", "開始實作", { rootId: "om_link_pending" });
      await bot.reconcile();
      assert.equal(attempts, 1, "a fresh command must not bypass a pending link");
      assert.equal(starts, 0);
      f.setClock(now + 2000);
      await bot.close();
      bot = await f.start(options);
      await bot.reconcile();
      if (outcome === "rate-limit") {
        assert.equal(attempts, 2, "a definitively rejected link should retry after its deadline");
        assert.equal(starts, 1);
        await bot.reconcile();
        assert.equal(attempts, 2);
        assert.equal(starts, 1);
      } else {
        await bot.emit("om_link_fresh_again", "開始實作", { rootId: "om_link_pending" });
        await bot.reconcile();
        assert.equal(attempts, 1, "an uncertain link must not be sent again");
        assert.equal(starts, 0);
      }
    } finally { await bot.close(); f.cleanup(); }
  });
}

test("linked manual kickoff automatically retries its rejected issue link after restart and deadline", async () => {
  const f = fixture();
  const now = Date.now();
  f.setClock(now);
  let armed = false, attempts = 0, starts = 0;
  f.setSend((text, method) => {
    if (!armed || method !== "POST" || text !== manualLink) return;
    attempts++;
    if (attempts === 1) return new Response("", { status: 429, headers: { "Retry-After": "2" } });
  });
  const options: Partial<Parameters<typeof openBridge>[0]> = {
    githubRequester: requester,
    tracker: { repo, read: async () => ({ title: "Existing", body: "Original", open: true }),
      find: () => null, create: () => { throw new Error("must not create"); } },
    grill: () => ({ brief: "Original request works" }),
    deliveryStateDir: f.dir,
    deliveryBackend: { repo, advance: () => { starts++; return { state: "running", runId: "run" }; } },
  };
  let bot = await f.start(options);
  try {
    await bot.emit("om_auto_link", "釐清 #7");
    armed = true;
    await bot.emit("om_auto_start", "開始實作", { rootId: "om_auto_link" });
    assert.equal(attempts, 1);
    await bot.close();
    bot = await f.start(options);
    f.setClock(now + 1999);
    await bot.reconcile();
    assert.equal(attempts, 1);
    assert.equal(starts, 0);
    await bot.close();
    bot = await f.start(options);
    f.setClock(now + 2000);
    await bot.reconcile();
    assert.equal(attempts, 2, "reconcile should retry the same link after Retry-After");
    assert.equal(starts, 1);
    await bot.reconcile();
    assert.equal(attempts, 2);
    assert.equal(starts, 1);
  } finally { await bot.close(); f.cleanup(); }
});

for (const changed of [false, true]) {
  test(`linked issue keeps one progress reply across restart (changed during send: ${changed})`, async () => {
    const f = fixture();
    let body = "Original";
    let ready = false;
    let advances = 0;
    const anchorEntered = Promise.withResolvers<void>();
    const releaseAnchor = Promise.withResolvers<void>();
    f.setSend(async (text) => {
      if (text.includes("Preparing to queue delivery")) {
        anchorEntered.resolve();
        await releaseAnchor.promise;
      }
      return undefined;
    });
    const options: Partial<Parameters<typeof openBridge>[0]> = {
      githubRequester: requester,
      tracker: { repo, read: async () => ({ title: "Existing", body, open: true }),
        find: () => null, create: () => { throw new Error("must not create"); } },
      grill: () => ({ brief: "Original request works" }),
      deliveryStateDir: f.dir,
      deliveryBackend: { repo, advance: () => { advances++; return ready
        ? { state: "review-ready", runId: "run", prUrl }
        : { state: "running", runId: "run" }; } },
    };
    let bot = await f.start(options);
    try {
      await bot.emit("om_linked_progress", "釐清 #7");
      const before = f.receipts.length;
      const start = bot.emit("om_linked_start", "開始實作", { rootId: "om_linked_progress" });
      await anchorEntered.promise;
      await bot.reconcile();
      assert.equal(advances, 0, "a concurrent reconciliation cannot overtake the anchor");
      if (changed) body = "Updated while sending";
      releaseAnchor.resolve();
      await start;
      await bot.reconcile();
      if (changed) {
        assert.equal(advances, 0);
        assert.ok(f.receipts.slice(before).some((r) => r.method === "PUT" && r.text.includes("issue changed")));
        return;
      }
      await bot.close();
      const running = f.receipts.slice(before);
      const first = running.find((r) => r.method === "POST");
      assert.ok(first && first.text.includes(issueUrl));
      assert.equal(running.filter((r) => r.method === "POST").length, 1);
      assert.ok(running.some((r) => r.method === "PUT" && r.id === first.id && r.text.includes(issueUrl)), JSON.stringify(running));
      ready = true;
      bot = await f.start(options);
      bot.startDelivery("om_linked_progress");
      await bot.reconcile();
      const final = f.receipts.slice(before).at(-1)!;
      assert.equal(final.method, "PUT");
      assert.equal(final.id, first.id);
      assert.ok(final.text.includes(issueUrl) && final.text.includes(prUrl));
      assert.equal(f.receipts.slice(before).filter((r) => r.method === "POST").length, 1);
    } finally { releaseAnchor.resolve(); await bot.close(); f.cleanup(); }
  });
}

test("disabled manual kickoff remains rejected across restart for linked and filed issues", async () => {
  const f = fixture();
  let starts = 0;
  const filed: Array<{ title: string; body: string; url: string }> = [];
  const tracker = {
    repo,
    read: async (number: string) => number === "7"
      ? { title: "Existing", body: "Original", open: true }
      : { ...filed[0]!, open: true },
    find: (marker: string) => filed.find((item) => item.body.includes(marker))?.url ?? null,
    create: (title: string, body: string) => {
      const url = `https://github.com/${repo}/issues/8`;
      filed.push({ title, body, url });
      return url;
    },
  };
  const common: Partial<Parameters<typeof openBridge>[0]> = {
    githubRequester: requester, tracker,
    grill: ({ request }) => ({ brief: "Complete: " + request }),
  };
  const enabled = { ...common, deliveryStateDir: f.dir, deliveryBackend: {
    repo, advance: () => { starts++; return { state: "running", runId: "run" }; },
  } };
  let bot = await f.start(enabled);
  try {
    await bot.emit("om_linked", "釐清 #7");
    await bot.emit("om_filed", "Build a feature");
    await bot.emit("om_file_approval", "確認，只建 Issue", { rootId: "om_filed" });
    assert.equal(filed.length, 1);
    await bot.close();
    bot = await f.start(common);
    await bot.emit("om_disabled_linked", "開始實作", { rootId: "om_linked", createTime: 5000 });
    await bot.emit("om_disabled_filed", "開始實作", { rootId: "om_filed", createTime: 5001 });
    assert.equal(starts, 0);
    await bot.close();
    bot = await f.start(enabled);
    await bot.emit("om_disabled_linked", "開始實作", { rootId: "om_linked", createTime: 5000 });
    await bot.emit("om_disabled_filed", "開始實作", { rootId: "om_filed", createTime: 5001 });
    await bot.reconcile();
    assert.equal(starts, 0, "replayed disabled commands must never start delivery");
    await bot.emit("om_fresh_linked", "開始實作", { rootId: "om_linked", createTime: 5002 });
    await bot.emit("om_fresh_filed", "開始實作", { rootId: "om_filed", createTime: 5003 });
    await bot.reconcile();
    assert.equal(starts, 2);
  } finally { await bot.close(); f.cleanup(); }
});

test("a disabled start-by-number stays an intake request after replay", async () => {
  const f = fixture();
  let starts = 0;
  const common: Partial<Parameters<typeof openBridge>[0]> = {
    githubRequester: requester,
    tracker: { repo, read: async () => ({ title: "Existing", body: "Original", open: true }),
      find: () => null, create: () => { throw new Error("must not create"); } },
    grill: () => ({ brief: "Complete original request" }),
  };
  const enabled = { ...common, deliveryStateDir: f.dir, deliveryBackend: {
    repo, advance: () => { starts++; return { state: "running", runId: "run" }; },
  } };
  let bot = await f.start(common);
  try {
    await bot.emit("om_by_number", "start delivery #7", { createTime: 2000 });
    const db = f.db();
    assert.ok(db.prepare("SELECT id FROM implementation_events WHERE id=?").get("om_by_number"));
    db.close();
    await bot.close();
    bot = await f.start(enabled);
    await bot.emit("om_by_number", "開始實作 #7", { createTime: 2000 });
    await bot.reconcile();
    assert.equal(starts, 0);
    await bot.emit("om_fresh_start", "start delivery", { rootId: "om_by_number", createTime: 3000 });
    await bot.reconcile();
    assert.equal(starts, 1);
  } finally { await bot.close(); f.cleanup(); }
});

test("a Lark requester clarifies and starts one existing issue after rechecking its current brief", async () => {
  const f = fixture();
  let body = "Original requirement";
  let open = true;
  let ready = false;
  let starts = 0;
  let reads = 0;
  const options: Partial<Parameters<typeof openBridge>[0]> = {
    githubRequester: requester,
    tracker: {
      repo,
      read: async (number) => {
        assert.equal(number, "7");
        reads++;
        return { title: "Issue title", body, open };
      },
      find: () => {
        throw new Error("Existing issue must skip the create flow");
      },
      create: () => {
        throw new Error("Existing issue must skip the create flow");
      },
    },
    grill: ({ request, answer }) =>
      request.includes("Original") && !answer
        ? { questions: [{ question: "Which result is expected?", options: ["A row", "A card"] }] }
        : { brief: request + "\nAcceptance: " + (answer ?? "Shows the new result") },
    deliveryStateDir: f.dir,
    deliveryBackend: {
      repo,
      advance: (job) => {
        assert.equal(job.issueUrl, issueUrl);
        assert.equal(job.root, "om_original");
        assert.match(job.accepted, /Changed requirement/);
        if (!job.expectedRunId) starts++;
        return ready
          ? { state: "review-ready", runId: "the-run", prUrl }
          : { state: "running", runId: "the-run" };
      },
    },
  };
  let bot = await f.start(options);
  try {
    await bot.emit("om_unauthorized", "開始實作 #7", { senderId: "other" });
    await bot.emit("om_other_group", "開始實作 #7", { group: "oc_other" });
    await bot.emit("om_invalid", "開始實作 https://github.com/another/repo/issues/7");
    assert.equal(reads, 0);
    assert.equal(bot.list().length, 0);

    await bot.emit("om_original", "clarify " + issueUrl);
    assert.match(f.receipts.at(-1)!.text, /Which result is expected/);
    await bot.emit("om_progress_before", "status #7", { senderId: "other" });
    assert.match(f.receipts.at(-1)!.text, /Awaiting clarification/);
    await bot.emit("om_answer", "A card", { rootId: "om_original" });
    assert.match(f.receipts.at(-1)!.text, /Acceptance: A card/);
    await bot.emit("om_save", "confirm brief", { rootId: "om_original" });
    assert.match(f.receipts.at(-1)!.text, /Brief saved/);
    assert.equal(bot.deliveryStatus("om_original"), null);

    await bot.emit("om_guest_start", "開始實作", { rootId: "om_original", senderId: "other" });
    assert.equal(starts, 0);
    open = false;
    await bot.emit("om_closed", "開始實作", { rootId: "om_original" });
    assert.match(f.receipts.at(-1)!.text, /is closed/);
    assert.equal(starts, 0);
    open = true;
    body = "Changed requirement";
    await bot.emit("om_stale", "開始實作", { rootId: "om_original" });
    assert.match(f.receipts.at(-1)!.text, /Changed requirement/);
    assert.equal(starts, 0);

    await bot.close();
    bot = await f.start(options);
    await bot.emit("om_stale", "開始實作", { rootId: "om_original" });
    assert.equal(starts, 0, "replayed approval cannot start the refreshed brief");
    await Promise.all([
      bot.emit("om_start", "開始實作", { rootId: "om_original" }),
      bot.emit("om_duplicate", "開始實作 #7"),
    ]);
    await bot.reconcile();
    assert.equal(starts, 1);
    assert.equal(bot.deliveryStatus("om_original")?.state, "running");
    assert.equal(bot.list().length, 1);
    await bot.emit("om_queue", "work list", { senderId: "other" });
    assert.match(f.receipts.at(-1)!.text, /In progress/);
    await bot.emit("om_new_link", "進度 #7", { senderId: "other" });
    const readsAfterStart = reads;
    ready = true;
    const db = f.db();
    try {
      bot.startDelivery("om_original");
      await bot.reconcile();
      await bot.reconcile();
      assert.equal(bot.deliveryStatus("om_original")?.state, "review-ready");
      await bot.emit("om_progress_thread", "進度", { rootId: "om_original", senderId: "other" });
      assert.match(f.receipts.at(-1)!.text, /PR ready/);
      assert.ok(f.receipts.at(-1)!.text.includes(prUrl));
      assert.equal(
        f.receipts.filter(
          ({ text, root }) => root === "om_original" && text.includes("Implementation and verification are complete"),
        ).length,
        1,
      );
      assert.equal(reads, readsAfterStart, "read commands use the saved state");
      assert.equal(f.receipts.filter(({ root }) => root === "om_new_link").length, 1);
      assert.deepEqual(
        db
          .prepare("SELECT kind FROM issue_activity ORDER BY id")
          .all()
          .map((event) => event.kind),
        ["linked", "started", "review-ready"],
      );
      db.exec("UPDATE implementation_jobs SET attempts=9007199254740992");
      await bot.emit("om_large_attempts", "進度 #7", { senderId: "other" });
      assert.match(f.receipts.at(-1)!.text, /PR ready/);
      assert.ok(f.receipts.at(-1)!.text.includes(prUrl));
      db.exec("UPDATE implementation_jobs SET state='invalid-local-value'");
      await bot.emit("om_unreadable", "進度 #7", { senderId: "other" });
      assert.match(f.receipts.at(-1)!.text, /Needs review/);
      assert.ok(f.receipts.at(-1)!.text.includes(issueUrl));
      assert.doesNotMatch(f.receipts.at(-1)!.text, /invalid-local-value/);
    } finally {
      db.close();
    }
  } finally {
    await bot.close();
    f.cleanup();
  }
});

test("Hong Kong reporting periods use half-open days and Monday weeks", () => {
  const monday = local("2026-12-07T00:00:00");
  assert.deepEqual(reportPeriod("daily", monday), {
    start: local("2026-12-06T00:00:00"),
    end: monday,
    due: local("2026-12-07T09:00:00"),
  });
  assert.deepEqual(reportPeriod("weekly", monday), {
    start: local("2026-11-30T00:00:00"),
    end: monday,
    due: local("2026-12-07T09:05:00"),
  });
  assert.equal(
    reportPeriod("daily", local("2026-12-07T08:59:59"), true).end,
    local("2026-12-06T00:00:00"),
  );
  assert.equal(reportPeriod("daily", local("2026-12-07T09:00:00"), true).end, monday);
  assert.equal(
    reportPeriod("weekly", local("2026-12-07T09:04:59"), true).end,
    local("2026-11-30T00:00:00"),
  );
  assert.equal(reportPeriod("weekly", local("2026-12-07T09:05:00"), true).end, monday);
});

test("a fresh kickoff restores a reserved issue's original thread after interrupted setup", async () => {
  const f = fixture();
  const options = {
    githubRequester: requester,
    tracker: {
      repo,
      read: async () => ({ title: "Saved issue", body: "Requirement", open: true }),
      find: () => null,
      create: () => issueUrl,
    },
  };
  let bot = await f.start(options);
  try {
    const db = f.db();
    db.prepare("INSERT INTO github_existing_issues(root,url,source_text) VALUES(?,?,?)").run(
      "om_interrupted",
      issueUrl,
      "釐清 #7",
    );
    db.close();
    await bot.close();
    bot = await f.start(options);
    await bot.emit("om_new_attempt", "開始實作 #7");
    assert.deepEqual(
      bot.list().map((thread) => thread.root),
      ["om_interrupted"],
    );
    assert.ok(
      f.receipts.some(
        ({ root, text }) => root === "om_interrupted" && text.includes("Saved issue"),
      ),
    );
    await bot.emit("om_acceptance", "Shows the expected result", { rootId: "om_interrupted" });
    await bot.emit("om_confirm", "確認需求", { rootId: "om_interrupted" });
    assert.match(f.receipts.at(-1)!.text, /Brief saved/);
  } finally {
    await bot.close();
    f.cleanup();
  }
});

test("a changed bot-filed issue gets a fresh fixed question when the interview is disabled", async () => {
  const f = fixture();
  let title = "";
  let body = "";
  let created = 0;
  let started = 0;
  const bot = await f.start({
    githubRequester: requester,
    tracker: {
      repo,
      read: async () => ({ title, body, open: true }),
      find: () => null,
      create: (newTitle, newBody) => {
        title = newTitle;
        body = newBody;
        created++;
        return issueUrl;
      },
    },
    deliveryStateDir: f.dir,
    deliveryBackend: {
      repo,
      advance: ({ accepted }) => {
        assert.equal(accepted, "Shows a replacement row");
        started++;
        return { state: "review-ready", runId: "confirmed-run", prUrl };
      },
    },
  });
  try {
    await bot.emit("om_new_issue", "Add a row to the report");
    await bot.emit("om_original_acceptance", "Shows a new row", { rootId: "om_new_issue" });
    await bot.emit("om_file", "確認，只建 Issue", { rootId: "om_new_issue" });
    assert.equal(created, 1);
    body = "Use a replacement row instead";
    await bot.emit("om_stale_filed", "開始實作", { rootId: "om_new_issue" });
    assert.match(f.receipts.at(-1)!.text, /Clarifying GitHub issue/);
    assert.equal(started, 0);
    await bot.emit("om_replacement", "Shows a replacement row", { rootId: "om_new_issue" });
    await bot.emit("om_fresh_filed", "開始實作", { rootId: "om_new_issue" });
    await bot.reconcile();
    assert.equal(started, 1);
    assert.equal(created, 1);
    assert.equal(bot.deliveryStatus("om_new_issue")?.prUrl, prUrl);
  } finally {
    await bot.close();
    f.cleanup();
  }
});

test("report schedules catch up once, retry a rejection, and hold a lost receipt across restart", async () => {
  const f = fixture();
  const options = {
    reportsEnabled: true,
    tracker: { repo, find: () => null, create: () => issueUrl },
  };
  let bot = await f.start(options);
  try {
    await bot.postDueReports();
    assert.equal(f.receipts.length, 0);
    await bot.emit("om_on_demand", "週報", { senderId: "other" });
    assert.match(f.receipts.at(-1)!.text, /Weekly report 2026-11-30 to 2026-12-06/);
    assert.match(f.receipts.at(-1)!.text, /Started delivery \(0\)/);
    const db = f.db();
    try {
      const add = db.prepare(
        "INSERT INTO issue_activity(occurred_at,kind,issue_url,pr_url) VALUES(?,?,?,?)",
      );
      add.run(local("2026-11-29T23:59:59"), "filed", issueUrl, null);
      add.run(local("2026-11-30T00:00:00"), "linked", issueUrl, null);
      add.run(local("2026-12-06T23:59:59"), "started", issueUrl, null);
      add.run(local("2026-12-07T00:00:00"), "review-ready", issueUrl, prUrl);
      await bot.emit("om_boundary", "週報", { senderId: "other" });
      const text = f.receipts.at(-1)!.text;
      assert.match(text, /Filed issue \(0\)/);
      assert.match(text, /Linked existing issue \(1\)/);
      assert.match(text, /Started delivery \(1\)/);
      assert.match(text, /PR ready \(0\)/);
      assert.ok(text.includes(issueUrl));
      assert.ok(!text.includes(prUrl));
    } finally {
      db.close();
    }
    assert.equal(bot.list().length, 0);
    await bot.close();
    f.setClock(local("2026-12-15T09:05:00"));
    const rejections = [
      new Response("", { status: 429 }),
      Response.json({ code: 230020 }, { status: 400 }),
    ];
    f.setSend((text) => {
      if (text.startsWith("Weekly report")) throw new Error("fixture lost receipt after remote acceptance");
      return rejections.shift();
    });
    bot = await f.start(options);
    await bot.postDueReports();
    const reportPosts = () => f.receipts.filter(({ group }) => group === chatId);
    assert.equal(reportPosts().length, 2);
    assert.ok(reportPosts().some(({ text }) => text.startsWith("Daily report 2026-12-14")));
    assert.ok(reportPosts().some(({ text }) => text.startsWith("Weekly report 2026-12-07 to 2026-12-13")));
    await bot.close();
    bot = await f.start(options);
    await bot.postDueReports();
    await bot.postDueReports();
    await bot.postDueReports();
    assert.equal(reportPosts().filter(({ text }) => text.startsWith("Weekly report")).length, 1);
    assert.equal(reportPosts().filter(({ text }) => text.startsWith("Daily report")).length, 3);
  } finally {
    await bot.close();
    f.cleanup();
  }
});


test("Lark only posts a replacement after a definite edit rejection", async () => {
  for (const failure of ["rejected", "unknown", "mismatched-id"]) {
    const f = fixture();
    const settings = { deliveryStateDir: f.dir, deliveryBackend: {
      repo, advance: async () => { throw new Error("no backend work in this fixture"); },
    }};
    let bot = await f.start(settings);
    try {
      await bot.emit("om_progress", "Report progress");
      const first = await bot.status("om_progress", "implementation-start-v1", "Started");
      const count = f.receipts.length;
      let edits = 0;
      f.setSend(() => {
        if (++edits > 1) return;
        if (failure === "unknown") throw new Error("lost response");
        if (failure === "mismatched-id")
          return Response.json({ code: 0, data: {message_id:"other",update_time:"1234"} });
        return Response.json({ code: 230001 }, { status: 400 });
      });
      const result = await bot.status("om_progress", "implementation-pr-v1", "Complete " + prUrl);
      assert.equal(result.state, failure === "rejected" ? "sent" : "pending");
      if (failure === "rejected") assert.notEqual(first.messageId, result.messageId);
      await bot.close();
      bot = await f.start(settings);
      const replay = await bot.status("om_progress", "implementation-pr-v1", "Complete " + prUrl);
      assert.equal(replay.state, result.state);
      assert.equal(f.receipts.length - count, failure === "rejected" ? 2 : 1);
    } finally {
      await bot.close();
      f.cleanup();
    }
  }
});

for (const path of ["edit", "replacement", "invitation", "auto-invitation", "overlap-invitation"]) {
  test(`a rate-limited Lark ${path} recovers across restart and waits for fresh authority`, async () => {
    const f = fixture();
    const rootId = "om_rate";
    const runs: (string | undefined)[] = [];
    let title = "", body = "";
    const attempts: string[] = [];
    const invitation = path.endsWith("invitation");
    const replacement = path === "replacement";
    const start = Date.now();
    f.setClock(start);
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    f.setSend(async (text, method) => {
      if (!text.includes(invitation ? "To request implementation" : prUrl)) return;
      attempts.push(method);
      if (replacement && method === "PUT")
        return Response.json({ code: 230001 }, { status: 400 });
      if (attempts.length === (replacement ? 2 : 1))
        return new Response("", { status: 429, headers: { "Retry-After": "2" } });
      if (path === "overlap-invitation") {
        entered.resolve();
        await release.promise;
      }
    });
    const options: Partial<Parameters<typeof openBridge>[0]> = {
      githubRequester: requester,
      tracker: {
        repo,
        read: async () => ({ title, body, open: true }),
        find: () => null,
        create: (t, b) => { title = t; body = b; return issueUrl; },
      },
      deliveryStateDir: f.dir,
      deliveryBackend: {
        repo,
        advance: ({ expectedRunId }) => {
          runs.push(expectedRunId);
          return { state: "review-ready", runId: "reviewed", prUrl };
        },
      },
    };
    let bot = await f.start(options);
    try {
      await bot.emit(rootId, "Add a row to the report");
      await bot.emit("om_acceptance", "Shows a new row", { rootId });
      await bot.emit("om_start", invitation ? "確認，只建 Issue" : "確認並開始", { rootId });
      await bot.reconcile();
      await bot.close();
      const initial = replacement ? ["PUT", "POST"] : ["PUT"];
      assert.deepEqual(attempts, initial);
      bot = await f.start(options);
      if (invitation) {
        assert.equal(bot.deliveryStatus(rootId)?.state, "guidance-pending");
        f.setClock(start + 1999);
        await bot.emit("om_early_start", "開始實作", { rootId });
        assert.deepEqual(attempts, initial);
        f.setClock(start + 2000);
        if (path === "overlap-invitation") {
          const retry = bot.reconcile();
          await entered.promise;
          try {
            await bot.emit("om_during_retry", "開始實作", { rootId });
          } finally {
            release.resolve();
          }
          await retry;
          await bot.close();
          bot = await f.start(options);
          await bot.emit("om_during_retry", "開始實作", { rootId });
        } else if (path === "auto-invitation") await bot.reconcile();
        else await bot.emit("om_before_guide", "開始實作", { rootId });
        assert.deepEqual(attempts, ["PUT", "PUT"]);
        await bot.emit("om_early_start", "開始實作", { rootId });
        assert.equal(runs.length, 0);
        await bot.emit("om_fresh_start", "開始實作", { rootId });
        await bot.reconcile();
        assert.deepEqual(runs, [undefined]);
      } else {
        assert.equal(bot.deliveryStatus(rootId)?.finalNotification, "pending");
        for (const elapsed of [1999, 2000, 4000]) {
          f.setClock(start + elapsed);
          bot.startDelivery(rootId);
          await bot.reconcile();
          assert.deepEqual(attempts, elapsed < 2000 ? initial : [...initial, replacement ? "POST" : "PUT"]);
        }
        assert.equal(bot.deliveryStatus(rootId)?.finalNotification, "sent");
        assert.equal(runs.filter((run) => !run).length, 1);
        assert.equal(runs.at(-1), "reviewed");
        const db = f.db();
        try {
          const receipt = db.prepare("SELECT message_id FROM delivery_replies WHERE root=?").get(rootId)!;
          const count = db.prepare("SELECT count(*) AS total FROM deliveries WHERE receipt=?").get(receipt.message_id!);
          assert.equal(count!.total, replacement ? 1 : 2);
        } finally { db.close(); }
      }
    } finally {
      await bot.close();
      f.cleanup();
    }
  });
}
