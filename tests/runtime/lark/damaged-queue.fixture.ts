import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { createDeliveryQueue } from "@caffeine/messaging/delivery-queue";

const db = new DatabaseSync(":memory:");
const calls: string[] = [];
const notices: string[] = [];
const verifications: string[] = [];
const open = () => createDeliveryQueue({
  db, stateDir: process.cwd(),
  issues: { enabledFor: () => true, row: () => undefined },
  verifyStart: async root => { verifications.push(root); },
  receipt: () => "sent",
  send: async (root) => { notices.push(root); return { state: "sent" }; },
  backend: { repo: "org/repo", advance: async (job) => {
    calls.push(job.root);
    return { state: "running" };
  } },
})!;
const faults = [
  ["request", "X'BAD0'"], ["accepted", "CAST(X'BAD0' AS TEXT)"],
  ["verify_start", "X'BAD0'"], ["verify_kind", "X'BAD0'"],
  ["notified", "X'BAD0'"], ["publication_repair", "2"],
  ["attempts", "-1"], ["next_at", "X'BAD0'"], ["run_id", "X'BAD0'"],
  ["reason", "CAST(X'BAD0' AS TEXT)"], ["final_notice", "X'BAD0'"],
  ["start_notice", "'unknown'"],
  ["large-attempts", "9007199254740992", "attempts"],
  ["large-guard", "9223372036854775807", "verify_start"],
  ["large-deadline", "9223372036854775807", "next_at"],
  ["large-notified", "9223372036854775807", "notified"],
  ["large-repair", "9223372036854775807", "publication_repair"],
] as const;
const issueFor = (i: number) => "https://github.com/org/repo/issues/" + (10 + i);
let queue = open();
try {
  db.exec("CREATE TABLE plugin_threads(root TEXT)");
  for (const [i, [root, value, column = root]] of faults.entries()) {
    db.prepare(`INSERT INTO implementation_jobs(root,issue_url,request,accepted,verify_start,start_notice)
      VALUES(?,?,'request','acceptance',0,'pending')`).run(root, issueFor(i));
    db.prepare("INSERT INTO plugin_threads VALUES(?)").run(root);
    db.exec(`UPDATE implementation_jobs SET ${column}=${value} WHERE root='${root}'`);
  }
  db.exec(`INSERT INTO implementation_jobs(root,issue_url,request,accepted,verify_start)
    VALUES('healthy','https://github.com/org/repo/issues/2','request','acceptance',1)`);
  db.exec(`INSERT INTO implementation_jobs(root,issue_url,request,accepted,state,run_id,pr_url,notified,final_notice)
    VALUES('completed','https://github.com/org/repo/issues/3','request','acceptance','review-ready','saved',
      'https://github.com/org/repo/pull/3',1,'old-notice'),
    ('damaged-receipt','https://github.com/org/repo/issues/4','request','acceptance','review-ready','damaged',
      'https://github.com/org/repo/pull/4',1,X'BAD0')`);
  const snapshotColumns = db.prepare("PRAGMA table_info(implementation_jobs)").all().flatMap(({ name }) =>
    [`typeof(${name}) AS type_${name}`, `hex(${name}) AS bytes_${name}`]).join(", ");
  const damaged = () => db.prepare(`SELECT ${snapshotColumns} FROM implementation_jobs WHERE root<>'healthy' ORDER BY root`).all();
  const before = damaged();
  await queue.close();
  queue = open();
  for (const [i, [root]] of faults.entries()) {
    assert.equal(queue.status(root)?.state, "needs-attention");
    assert.equal(queue.forIssue(issueFor(i))?.root, root);
    queue.resume(root);
    assert.equal(queue.retryRejectedNotice(root, "implementation-pr-v1"), false);
  }
  assert.equal(queue.status("damaged-receipt")?.state, "needs-attention");
  assert.equal(queue.status("completed")?.finalNotification, "old-notice");
  queue.resume("completed");
  assert.equal(queue.retryRejectedNotice("completed", "implementation-pr-v1"), false);
  await queue.reconcile();
  assert.deepEqual(damaged(), before);
  assert.deepEqual(calls, ["healthy"]);
  assert.deepEqual(verifications, ["healthy"]);
  assert.deepEqual(notices, []);
} finally {
  await queue.close();
  db.close();
}
