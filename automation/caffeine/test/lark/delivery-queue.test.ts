import assert from "node:assert/strict";
import { test } from "bun:test";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createDeliveryQueue, WORKER_SKILLS_REQUIRED, type DeliveryResult } from "../../src/lark/delivery-queue.ts";

test("a missing worker skill retries the original assignment after its notice and restart", async () => {
  const db = new DatabaseSync(":memory:");
  const issueUrl = "https://github.com/org/repo/issues/1";
  const checks: unknown[] = [];
  const sent: string[] = [];
  let outcome: DeliveryResult = { state: "blocked", reason: WORKER_SKILLS_REQUIRED, runId: "original" };
  const open = () => createDeliveryQueue({
    db, stateDir: tmpdir(),
    issues: { enabledFor: () => false, row: () => undefined },
    receipt: () => null,
    send: async (_root, _event, text) => {
      sent.push(text);
      return { state: "sent", sentAt: 100 };
    },
    backend: { repo: "org/repo", advance: async job => {
      checks.push(job);
      return outcome;
    } },
  })!;
  let queue = open();
  try {
    db.prepare("INSERT INTO implementation_jobs(root,issue_url,request,accepted) VALUES('skill',?,'request','accepted')")
      .run(issueUrl);
    await queue.reconcile();
    assert.equal(queue.status("skill")?.state, "blocked");
    assert.deepEqual(sent, ["實作暫時受阻：" + WORKER_SKILLS_REQUIRED]);
    await queue.close();
    queue = open();
    queue.resume("skill");
    await queue.reconcile();
    await queue.reconcile();
    assert.equal(checks.length, 2, "an unresolved skill backs off without another notice");
    assert.deepEqual(checks[1], {
      root: "skill", issueUrl, request: "request", accepted: "accepted",
      blueprint: "delivery", expectedRunId: "original",
    });
    assert.equal(sent.length, 1);
    outcome = { state: "running", runId: "original" };
    queue.resume("skill");
    await queue.reconcile();
    assert.equal(queue.status("skill")?.state, "running");
    assert.equal(queue.status("skill")?.runId, "original");
  } finally {
    await queue.close();
    db.close();
  }
});

for (const reason of [
  "Independent reviewer report could not be verified.",
  "Worker identity, workspace or role could not be verified.",
]) test(`review recovery rechecks only pinned jobs and preserves receipts across restart: ${reason}`, async () => {
  const db = new DatabaseSync(":memory:");
  const prUrl = "https://github.com/org/repo/pull/9";
  const sent: string[] = [];
  const checks: unknown[] = [];
  let outcome: DeliveryResult = { state: "blocked", reason, runId: "original" };
  const open = () => createDeliveryQueue({
    db, stateDir: tmpdir(),
    issues: { enabledFor: () => false, row: () => undefined },
    verifyStart: async () => { throw new Error("unexpected kickoff"); },
    receipt: () => null,
    send: async (root, event) => {
      sent.push(root + "/" + event);
      return { state: "sent", sentAt: 100 };
    },
    backend: { repo: "org/repo", advance: async job => {
      checks.push(job);
      return outcome;
    } },
  })!;
  let queue = open();
  try {
    const insert = db.prepare(
      "INSERT INTO implementation_jobs(root,issue_url,request,accepted,state,run_id,reason,notified,verify_start,final_notice) " +
        "VALUES(?,?,'request','accepted','blocked',?,?,1,1,'sent')",
    );
    const issueUrl = "https://github.com/org/repo/issues/1";
    insert.run("blocked", issueUrl, "original", reason);
    insert.run("no-run", issueUrl + "1", null, reason);
    insert.run("other", issueUrl + "2", "other", "Review or required check evidence does not pass.");
    await queue.close();
    queue = open();
    await Promise.all([queue.reconcile(), queue.reconcile()]);
    assert.deepEqual(checks, [{
      root: "blocked", issueUrl, request: "request", accepted: "accepted",
      blueprint: "delivery", expectedRunId: "original", verifyOnly: true,
    }]);
    await queue.reconcile();
    assert.equal(checks.length, 1, "persistent failure must back off");
    for (outcome of [
      { state: "running", runId: "original" },
      { state: "review-ready", runId: "other", prUrl },
      { state: "review-ready", prUrl },
      { state: "review-ready", runId: "original", prUrl: "https://github.com/elsewhere/repo/pull/9" },
    ]) {
      db.exec("UPDATE implementation_jobs SET next_at=0 WHERE root='blocked'");
      await queue.reconcile();
      assert.equal(queue.status("blocked")?.state, "blocked");
      assert.equal(queue.status("blocked")?.finalNotification, "sent");
      assert.deepEqual(sent, []);
    }
    outcome = { state: "review-ready", runId: "original", prUrl };
    db.exec("UPDATE implementation_jobs SET next_at=0 WHERE root='blocked'");
    await queue.reconcile();
    await queue.close();
    queue = open();
    await queue.reconcile();
    assert.equal(queue.status("blocked")?.state, "review-ready");
    assert.equal(queue.status("blocked")?.runId, "original");
    assert.equal(queue.status("blocked")?.prUrl, prUrl);
    assert.deepEqual(sent, ["blocked/implementation-pr-v1"]);
    assert.equal(checks.length, 6);
  } finally {
    await queue.close();
    db.close();
  }
});

test("a recovered review rechecks an unsent PR and holds an ambiguous receipt", async () => {
  const db = new DatabaseSync(":memory:");
  const events: string[] = [];
  const calls: unknown[] = [];
  let receipt: string | null = null;
  const queue = createDeliveryQueue({
    db, stateDir: tmpdir(), issues: { enabledFor: () => false, row: () => undefined },
    receipt: (_root, event) => event === "implementation-pr-v1" ? receipt : null,
    send: async (_root, event) => {
      events.push(event);
      if (events.length === 1) return { state: "pending", retryAt: 1 };
      receipt = "pending";
      throw new Error("lost response");
    },
    backend: { repo: "org/repo", advance: async job => {
      calls.push(job.verifyOnly);
      if (calls.length === 2) return { state: "running" };
      return { state: "review-ready", runId: "pinned", prUrl: "https://github.com/org/repo/pull/9" };
    } },
  })!;
  try {
    db.exec(`INSERT INTO implementation_jobs(root,issue_url,request,accepted,state,run_id,reason)
      VALUES('r','https://github.com/org/repo/issues/1','q','a','blocked','pinned',
      'Independent reviewer report could not be verified.')`);
    for (let i = 0; i < 4; i++) {
      db.exec("UPDATE implementation_jobs SET next_at=0");
      await queue.reconcile();
      assert.equal(queue.status("r")?.state, "review-ready");
    }
    assert.deepEqual(calls, [true, true, true]);
    assert.deepEqual(events, ["implementation-pr-v1", "implementation-pr-v1"]);
    assert.equal(queue.status("r")?.finalNotification, "pending");
    receipt = "sent";
    await queue.reconcile();
    assert.equal(queue.status("r")?.finalNotification, "sent");
  } finally {
    await queue.close();
    db.close();
  }
});

test("combined queued authorization survives restart and requires its original verifier before launch and retry", async () => {
  const db = new DatabaseSync(":memory:");
  const dir = mkdtempSync(join(tmpdir(), "combined-queue-"));
  db.exec("CREATE TABLE intake_questions(root TEXT PRIMARY KEY,kind TEXT,requester TEXT); INSERT INTO intake_questions VALUES('root','github','owner')");
  let unchanged = true, starts = 0, attempts = 0, pluginChecks = 0;
  const issues = { enabledFor: (user: string) => user === "owner", row: () => ({ repo: "org/repo", confirmed: 1, accepted: "accept", request: "request", url: "https://github.com/org/repo/issues/1" }) };
  const backend = { repo: "org/repo", advance: async () => {
    attempts++;
    if (attempts === 1) throw new Error("interrupted before effect");
    starts++;
    return { state: "running", runId: "run-1" };
  } };
  const base = { db, issues, requester: "owner", send: async () => ({ state: "sent", sentAt: 100, messageId: "notice" }), receipt: () => null, stateDir: dir, backend };
  const lark = () => createDeliveryQueue({ ...base, verifyStartKind: "lark-combined", verifyStart: async () => { if (!unchanged) throw new Error("issue changed"); } })!;
  try {
    let queue = lark();
    queue.enqueue("root", "lark-combined");
    await queue.close();
    const plugin = createDeliveryQueue({ ...base, verifyStart: async () => { pluginChecks++; } })!;
    await plugin.reconcile("root");
    assert.equal(attempts, 0);
    assert.equal(pluginChecks, 0);
    await plugin.close();
    db.exec("UPDATE implementation_jobs SET next_at=0");
    unchanged = false;
    queue = lark();
    await queue.reconcile();
    assert.equal(attempts, 0);
    unchanged = true;
    db.exec("UPDATE implementation_jobs SET next_at=0");
    await queue.reconcile();
    assert.equal(attempts, 1);
    assert.equal(starts, 0);
    await queue.close();
    db.exec("UPDATE implementation_jobs SET next_at=0");
    queue = lark();
    await queue.reconcile();
    assert.equal(attempts, 2);
    assert.equal(starts, 1);
    assert.equal(queue.status("root")?.runId, "run-1");
    await queue.close();
    db.exec("DELETE FROM implementation_jobs");
    const pluginAgain = createDeliveryQueue({ ...base, verifyStart: async () => {} })!;
    pluginAgain.enqueue("root");
    await pluginAgain.close();
    queue = lark();
    await queue.reconcile("root");
    assert.equal(attempts, 2, "a Lark listener cannot launch a queued plugin job");
    await queue.close();
  } finally { db.close(); rmSync(dir, { recursive: true, force: true }); }
});

test("queue preserves restart, claim and notification safety", async () => {
const dir = mkdtempSync(join(tmpdir(), "delivery-queue-test-"));
const file = join(dir, "queue.sqlite");
let db = new DatabaseSync(file);
let lastQueue: NonNullable<ReturnType<typeof createDeliveryQueue>> | undefined;
try {
db.exec(
  `CREATE TABLE intake_questions(root TEXT PRIMARY KEY, kind TEXT, requester TEXT);
  INSERT INTO intake_questions VALUES('root','github','owner');`,
);
let issue: { repo: string; confirmed: number; accepted: string; request: string; url: string | null } = {
  repo: "org/repo",
  confirmed: 0,
  accepted: "works",
  request: "build it",
  url: null,
};
const issues = {
  row: (root: string) => {
    const separateIssue = /^root([2368])$/.exec(root);
    return separateIssue
      ? { ...issue, url: "https://github.com/org/repo/issues/10" + separateIssue[1] }
      : issue;
  },
  enabledFor: (id: string) => id === "owner",
};
const messages: Array<{ root: string; event: string; text: string }> = [];
const receipts = new Map<string, { state: string; sentAt?: number }>();
let calls = 0;
let failStart = true;
let failFinal = true;
let outcome: DeliveryResult = { state: "running", runId: "run-1" };
const backend = {
  repo: "org/repo",
  async advance(job: { root: string; expectedRunId?: string; blueprint: string }) {
    calls++;
    assert.equal(job.blueprint, "delivery");
    if (job.root === "root8") assert.equal(job.expectedRunId, "run-8");
    if (["pending-block", "pre-notice"].includes(job.root)) {
      const runId = job.root + "-run";
      assert.equal(job.expectedRunId, runId);
      return { state: "review-ready", runId, prUrl: "https://github.com/org/repo/pull/9" };
    }
    assert.ok(["root", "root2", "root3", "root6", "root8"].includes(job.root));
    return outcome;
  },
};
async function send(root: string, event: string, text: string) {
  if (event === "implementation-start-v1" && failStart) {
    failStart = false;
    throw new Error("auth failed before sending");
  }
  if (event === "implementation-pr-v1" && failFinal) {
    failFinal = false;
    throw new Error("auth failed before sending");
  }
  const key = root + ":" + event;
  if (!receipts.has(key)) {
    messages.push({ root, event, text });
    receipts.set(
      key,
      ((event === "implementation-pr-v1" && root === "root") ||
          (event === "implementation-guidance-v1" && root === "root4"))
        ? { state: "pending" }
        : { state: "sent", sentAt: 100 },
    );
  }
  return receipts.get(key)!;
}
const open = () => {
  const result = createDeliveryQueue({
    db,
    issues,
    requester: "owner",
    send,
    receipt: (root, event) => receipts.get(root + ":" + event)?.state ?? null,
    stateDir: dir,
    backend,
  })!;
  lastQueue = result;
  return result;
};
let queue = open();
const msg = (id: string, user = "owner", text = "開始實作", time: string | number = 101) => ({
  id,
  author: { userId: user },
  text,
  raw: { createTime: time },
});
assert.equal(await queue.fromMessage("root", msg("early")), true);
assert.throws(() => queue.resume("root"), /previously authorized/);
issue = {
  ...issue,
  confirmed: 1,
  url: "https://github.com/org/repo/issues/42",
};
await queue.guidance("root");
assert.equal(await queue.fromMessage("root", msg("early")), true);
assert.equal(await queue.fromMessage("root", msg("other", "stranger")), true);
assert.equal(
  await queue.fromMessage("root", msg("ambiguous", "owner", "開始實作嗎")),
  false,
);
assert.equal(
  await queue.fromMessage("root", msg("before", "owner", "開始實作", 100)),
  true,
);
for (const value of ["bad", Infinity, -1, 0]) {
  await queue.fromMessage(
    "root",
    msg("invalid-" + value, "owner", "開始實作", value),
  );
  assert.equal(queue.status("root"), null);
}
assert.equal(await queue.fromMessage("root", msg("unverified"), async () => false), true);
assert.equal(await queue.fromMessage("root", msg("unverified"), async () => true), true);
assert.equal(queue.status("root"), null);
assert.equal(await queue.fromMessage("root", msg("valid"), async () => true), true);
assert.equal(await queue.fromMessage("root", msg("valid")), true);
assert.equal(await queue.fromMessage("root", msg("duplicate")), true);
await queue.reconcile();
assert.equal(calls, 1);
assert.equal(queue.status("root")!.runId, "run-1");
assert.equal(queue.status("root")!.startNotification, null);
await queue.close();
db.close();
db = new DatabaseSync(file);
queue = open();
db.prepare("UPDATE implementation_jobs SET next_at=0").run();
await queue.reconcile();
assert.equal(queue.status("root")!.startNotification, "sent");
assert.equal(
  messages.filter((m) => m.event === "implementation-start-v1").length,
  1,
);
await queue.close();
db.close();
db = new DatabaseSync(file);
queue = open();
db.prepare("UPDATE implementation_jobs SET next_at=0").run();
outcome = {
  state: "review-ready",
  runId: "run-1",
  prUrl: "https://github.com/org/repo/pull/7",
};
await queue.reconcile();
assert.equal(queue.status("root")!.finalNotification, null);
await queue.close();
db.close();
db = new DatabaseSync(file);
queue = open();
db.prepare("UPDATE implementation_jobs SET next_at=0").run();
await queue.reconcile();
assert.equal(queue.status("root")!.finalNotification, "pending");
assert.equal(queue.status("root")!.prUrl, "https://github.com/org/repo/pull/7");
assert.equal(
  messages.filter((m) => m.event === "implementation-pr-v1").length,
  1,
);
db.prepare("UPDATE implementation_jobs SET next_at=0").run();
await queue.reconcile();
assert.equal(
  messages.filter((m) => m.event === "implementation-pr-v1").length,
  1,
);
assert.equal(messages.at(-1)!.root, "root");
await queue.close();
db.close();
db = new DatabaseSync(file);
queue = open();
await queue.reconcile();
assert.equal(queue.status("root")!.finalNotification, "pending");
// A crash after the Lark claim but before updating the queue must reuse the
// receipt without rechecking or sending a second message.
db.prepare(
  "UPDATE implementation_jobs SET notified=0,final_notice=NULL,next_at=0 WHERE root='root'",
).run();
const callsBeforeReceiptRecovery = calls;
await queue.reconcile();
assert.equal(calls, callsBeforeReceiptRecovery);
assert.equal(queue.status("root")!.finalNotification, "pending");
assert.equal(
  messages.filter((m) => m.event === "implementation-pr-v1").length,
  1,
);
assert.equal(
  messages.filter((m) => m.event === "implementation-start-v1").length,
  1,
);
db.prepare("INSERT INTO intake_questions VALUES('root2','github','owner')")
  .run();
// A previously filed issue without guidance consumes the first command and
// asks for a fresh deliberate command instead of silently dropping it.
await queue.fromMessage("root2", msg("old-filed-command"));
assert.equal(queue.status("root2"), null);
await queue.fromMessage("root2", msg("old-filed-command"));
assert.equal(queue.status("root2"), null);
await queue.fromMessage("root2", msg("fresh-filed-command"));
await queue.reconcile();
assert.equal(queue.status("root2")!.finalNotification, "sent");
assert.equal(queue.status("root2")!.startNotification, null);
assert.equal(
  messages.filter((m) =>
    m.root === "root2" && m.event === "implementation-start-v1"
  ).length,
  0,
);
await queue.close();
db.close();
db = new DatabaseSync(file);
queue = open();
await queue.reconcile();
assert.equal(queue.status("root2")!.finalNotification, "sent");
assert.equal(
  messages.filter((m) =>
    m.root === "root2" && m.event === "implementation-pr-v1"
  ).length,
  1,
);
db.prepare("UPDATE intake_questions SET kind='install-demo' WHERE root='root'")
  .run();
assert.equal(queue.resume("root")!.issue_url, issue.url);
// Before the first PR reply is claimed, a restart must revalidate the PR.
db.prepare("INSERT INTO intake_questions VALUES('root3','github','owner')")
  .run();
await queue.guidance("root3");
await queue.fromMessage("root3", msg("closed-pr-command"));
failFinal = true;
await queue.reconcile();
assert.equal(queue.status("root3")!.state, "review-ready");
assert.equal(queue.status("root3")!.finalNotification, null);
await queue.close();
db.close();
db = new DatabaseSync(file);
queue = open();
db.prepare("UPDATE implementation_jobs SET next_at=0 WHERE root='root3'").run();
outcome = { state: "blocked", reason: "The PR is closed." };
await queue.reconcile();
assert.equal(queue.status("root3")!.state, "blocked");
assert.equal(
  messages.filter((m) =>
    m.root === "root3" && m.event === "implementation-pr-v1"
  ).length,
  0,
);
db.prepare("INSERT INTO intake_questions VALUES('root4','github','owner')")
  .run();
const callsBeforePending = calls;
await queue.fromMessage("root4", msg("pending-first"));
assert.equal(queue.status("root4")!.state, "guidance-pending");
assert.equal(queue.status("root4")!.guidanceNotification, "pending");
await queue.fromMessage("root4", msg("pending-second"));
assert.equal(
  messages.filter((m) =>
    m.root === "root4" && m.event === "implementation-guidance-pending-v1"
  ).length,
  1,
);
await queue.close();
db.close();
db = new DatabaseSync(file);
queue = open();
await queue.fromMessage("root4", msg("pending-second"));
await queue.fromMessage("root4", msg("pending-third"));
await queue.reconcile();
assert.equal(queue.status("root4")!.state, "guidance-pending");
assert.equal(calls, callsBeforePending);
assert.throws(() => queue.resume("root4"), /previously authorized/);
assert.equal(
  messages.filter((m) =>
    m.root === "root4" && m.event === "implementation-guidance-v1"
  ).length,
  1,
);
assert.equal(
  messages.filter((m) =>
    m.root === "root4" && m.event === "implementation-guidance-pending-v1"
  ).length,
  1,
);
// A claimed guidance send can outlive the derived guidance row across a crash.
for (const root of ["root5", "root6", "root7"]) {
  db.prepare("INSERT INTO intake_questions VALUES(?,'github','owner')").run(root);
  messages.push({ root, event: "implementation-guidance-v1", text: "already accepted" });
}
receipts.set("root5:implementation-guidance-v1", { state: "pending" });
receipts.set("root6:implementation-guidance-v1", { state: "sent", sentAt: 100 });
receipts.set("root7:implementation-guidance-v1", { state: "sent" });
await queue.close();
db.close();
db = new DatabaseSync(file);
queue = open();
const beforeRecoveryCalls = calls;
assert.equal(queue.status("root5")?.state, "guidance-pending");
assert.equal(db.prepare("SELECT count(*) AS n FROM implementation_guidance WHERE root='root5'").get()!.n, 0);
await queue.fromMessage("root5", msg("recovery-wrong", "stranger"));
await queue.fromMessage("root5", msg("recovery-invalid", "owner", "開始實作", 0));
assert.equal(db.prepare("SELECT count(*) AS n FROM implementation_guidance WHERE root='root5'").get()!.n, 0);
await queue.fromMessage("root5", msg("recovery-first"));
assert.equal(messages.filter((m) => m.root === "root5" && m.event === "implementation-guidance-pending-v1").length, 1);
assert.throws(() => queue.resume("root5"), /previously authorized/);
await queue.close();
db.close();
db = new DatabaseSync(file);
queue = open();
await queue.fromMessage("root5", msg("recovery-first"));
await queue.fromMessage("root5", msg("recovery-again"));
assert.equal(queue.status("root5")!.state, "guidance-pending");
assert.equal(messages.filter((m) => m.root === "root5" && m.event === "implementation-guidance-pending-v1").length, 1);
assert.equal(messages.filter((m) => m.root === "root5" && m.event === "implementation-guidance-v1").length, 1);
assert.equal(calls, beforeRecoveryCalls);
await queue.fromMessage("root6", msg("sent-too-early", "owner", "開始實作", 100));
assert.throws(() => queue.resume("root6"), /previously authorized/);
await queue.fromMessage("root6", msg("sent-fresh"));
assert.equal(queue.resume("root6")!.state, "queued");
assert.equal(messages.filter((m) => m.root === "root6" && m.event === "implementation-guidance-v1").length, 1);
await queue.fromMessage("root7", msg("sent-no-time"));
assert.equal(queue.status("root7")!.state, "guidance-pending");
assert.throws(() => queue.resume("root7"), /previously authorized/);
assert.equal(messages.filter((m) => m.root === "root7" && m.event === "implementation-guidance-pending-v1").length, 1);
// A sent legacy workspace ambiguity notice must not strand its authorized run.
db.prepare("INSERT INTO intake_questions VALUES('root8','github','owner')")
  .run();
await queue.guidance("root8");
await queue.fromMessage("root8", msg("workspace-authorized"));
const workspaceReason =
  "Expected exactly one local Paseo workspace for the isolated checkout.";
db.prepare(
  "UPDATE implementation_jobs SET state='blocked',run_id='run-8',reason=?,notified=1,start_notice='sent',final_notice='sent' WHERE root='root8'",
).run(workspaceReason);
messages.push({
  root: "root8",
  event: "implementation-start-v1",
  text: "already sent",
});
messages.push({ root: "root8", event: "legacy-blocked", text: "already sent" });
// Only this workspace error with a stored run may recover.
for (
  const [root, reason, runId, finalNotice] of [
    ["terminal", "Review attempts exhausted.", "terminal-run", "sent"],
    ["no-run", workspaceReason, null, "sent"],
    ["pending-block", workspaceReason, "pending-block-run", "pending"],
    ["pre-notice", workspaceReason, "pre-notice-run", null],
  ] as const
) {
  db.prepare(
    "INSERT INTO implementation_jobs(root,issue_url,request,accepted,state,run_id,reason,notified,start_notice,final_notice) VALUES(?,?,?,?,?,?,?,?,?,?)",
  )
    .run(
      root,
      issue.url,
      issue.request,
      issue.accepted,
      "blocked",
      runId,
      reason,
      root === "pre-notice" ? 0 : 1,
      "sent",
      finalNotice,
    );
}
const blockedEvent = "implementation-blocked-" + createHash("sha256")
  .update(workspaceReason).digest("hex").slice(0, 16);
for (const root of ["pending-block", "pre-notice"]) {
  messages.push({ root, event: "implementation-start-v1", text: "already sent" });
  receipts.set(root + ":implementation-start-v1", { state: "sent", sentAt: 100 });
}
messages.push({ root: "pending-block", event: blockedEvent, text: "pending" });
receipts.set("pending-block:" + blockedEvent, { state: "pending" });
await queue.close();
db.close();
db = new DatabaseSync(file);
queue = open();
for (const root of ["terminal", "no-run"]) {
  assert.equal(queue.status(root)!.state, "blocked");
}
for (const root of ["pending-block", "pre-notice"]) {
  assert.equal(queue.status(root)!.state, "running");
}
db.prepare("UPDATE implementation_jobs SET next_at=? WHERE root IN ('pending-block','pre-notice')").run(Date.now() + 60000);
assert.equal(queue.status("root8")!.issueUrl, issues.row("root8").url);
assert.equal(queue.status("root8")!.startNotification, "sent");
outcome = { state: "running", runId: "different-run" };
await queue.reconcile();
assert.equal(queue.status("root8")!.runId, "run-8");
assert.equal(queue.status("root8")!.state, "running");
db.prepare("UPDATE implementation_jobs SET next_at=0 WHERE root='root8'").run();
outcome = {
  state: "review-ready",
  runId: "run-8",
  prUrl: "https://github.com/org/repo/pull/8",
};
await queue.reconcile();
assert.equal(queue.status("root8")!.state, "review-ready");
assert.equal(queue.status("root8")!.runId, "run-8");
assert.equal(queue.status("root8")!.finalNotification, "sent");
assert.equal(
  messages.filter((m) =>
    m.root === "root8" && m.event === "implementation-start-v1"
  ).length,
  1,
);
assert.equal(
  messages.filter((m) => m.root === "root8" && m.event === "legacy-blocked")
    .length,
  1,
);
assert.equal(
  messages.filter((m) =>
    m.root === "root8" && m.event === "implementation-pr-v1"
  ).length,
  1,
);
await queue.reconcile();
assert.equal(
  messages.filter((m) =>
    m.root === "root8" && m.event === "implementation-pr-v1"
  ).length,
  1,
);
db.prepare("UPDATE implementation_jobs SET next_at=0 WHERE root IN ('pending-block','pre-notice')").run();
await queue.reconcile();
await queue.close();
db.close();
db = new DatabaseSync(file);
queue = open();
await queue.reconcile();
for (const root of ["pending-block", "pre-notice"]) {
  assert.equal(queue.status(root)!.state, "review-ready");
  assert.equal(queue.status(root)!.runId, root + "-run");
  assert.equal(queue.status(root)!.finalNotification, "sent");
  assert.equal(messages.filter((m) => m.root === root && m.event === "implementation-start-v1").length, 1);
  assert.equal(messages.filter((m) => m.root === root && m.event === blockedEvent).length, root === "pending-block" ? 1 : 0);
  assert.equal(messages.filter((m) => m.root === root && m.event === "implementation-pr-v1").length, 1);
}
await queue.close();
db.close();
} finally {
  await lastQueue?.close();
  try { db.close(); } catch { /* The final checkpoint already closed it. */ }
  rmSync(dir, { recursive: true, force: true });
}
});

test("concurrent reconciliation shares one advance and close awaits it", async () => {
  const db = new DatabaseSync(":memory:");
  const gate = Promise.withResolvers<void>();
  const started = Promise.withResolvers<void>();
  let queue: NonNullable<ReturnType<typeof createDeliveryQueue>> | undefined;
  try {
    db.exec("CREATE TABLE intake_questions(root TEXT PRIMARY KEY, kind TEXT, requester TEXT)");
    db.prepare("INSERT INTO intake_questions VALUES(?,?,?)").run("root", "github", "owner");
    let calls = 0;
    const issues = {
      row: () => ({ repo: "org/repo", confirmed: 1, accepted: "accept", request: "request",
        url: "https://github.com/org/repo/issues/1" }),
      enabledFor: (user: string) => user === "owner",
    };
    queue = createDeliveryQueue({
      db, issues, requester: "owner", stateDir: tmpdir(),
      send: async () => ({ state: "sent", sentAt: 100 }), receipt: () => null,
      backend: { repo: "org/repo", advance: async () => {
        calls++;
        started.resolve();
        await gate.promise;
        return { state: "running", runId: "run" };
      } },
    })!;
    await queue.guidance("root");
    await queue.fromMessage("root", { id: "event", text: "開始實作", author: { userId: "owner" },
      raw: { createTime: 101 } });
    const first = queue.reconcile();
    const second = queue.reconcile();
    await started.promise;
    let closed = false;
    const closing = queue.close().then(() => { closed = true; });
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(calls, 1);
    assert.equal(closed, false);
    gate.resolve();
    await Promise.all([first, second, closing]);
    assert.equal(closed, true);
    assert.equal(queue.status("root")?.runId, "run");
  } finally {
    gate.resolve();
    await queue?.close();
    db.close();
  }
});

test("reconcile starts work before an immediate close", async () => {
  const db = new DatabaseSync(":memory:");
  try {
    let calls = 0;
    const queue = createDeliveryQueue({
      db, issues: { row: () => undefined, enabledFor: () => true },
      requester: "owner", stateDir: tmpdir(), receipt: () => null,
      send: async () => ({ state: "sent" }),
      backend: { repo: "org/repo", advance: async () => { calls++; return { state: "running" }; } },
    })!;
    db.prepare("INSERT INTO implementation_jobs(root,issue_url,request,accepted) VALUES(?,?,?,?)")
      .run("root", "url", "request", "accept");
    const pending = queue.reconcile();
    assert.equal(calls, 1);
    await queue.close();
    await pending;
    assert.equal(calls, 1);
  } finally { db.close(); }
});
