import type { DatabaseSync } from "node:sqlite";
import { Data, Effect, Fiber } from "effect";
import type { Send } from "./github.ts";

type Job = {
  root: string;
  issue_url: string;
  request: string;
  accepted: string;
  state: string;
  run_id: string | null;
  pr_url: string | null;
  reason: string | null;
  notified: number;
  attempts: number;
  next_at: number;
  start_notice: string | null;
  final_notice: string | null;
};
type Guide = { sent_at: number | null; state: string };
type Issue = {
  repo: string;
  confirmed: number;
  accepted: string | null;
  request: string;
  url: string | null;
};
export type DeliveryResult = {
  state: string;
  runId?: string | null;
  prUrl?: string | null;
  reason?: string | null;
};
export type DeliveryBackend = {
  repo: string;
  advance: (job: {
    root: string;
    issueUrl: string;
    request: string;
    accepted: string;
    expectedRunId?: string;
  }) => DeliveryResult | Promise<DeliveryResult>;
};
type QueueInput = {
  db: DatabaseSync;
  issues: { row: (root: string) => Issue | undefined; enabledFor: (user: string) => boolean };
  requester?: string | undefined;
  send: Send;
  receipt: (root: string, event: string) => string | null;
  stateDir?: string | undefined;
  backend: DeliveryBackend;
};
type Incoming = {
  id: string;
  text: string;
  author: { userId: string };
  raw: { createTime?: string | number };
};
type QueueStatus = {
  state: string;
  issueUrl: string | null;
  runId?: string | null;
  prUrl?: string | null;
  reason?: string | null;
  startNotification?: string | null;
  finalNotification?: string | null;
  guidanceNotification?: string;
};
class QueueError extends Data.TaggedError("QueueError")<{ message: string; cause: unknown }> {}
class IneligibleKickoff extends Error {}
const failure = (cause: unknown) => new QueueError({ message: (cause as Error).message, cause });

import { isAbsolute } from "node:path";
import { createHash } from "node:crypto";

const WORKSPACE_AMBIGUITY = "Expected exactly one local Paseo workspace for the isolated checkout.";
const GUIDANCE_EVENT = "implementation-guidance-v1";
const GUIDANCE_TEXT = "如需我實作、驗證並建立 PR，請在此討論串回「開始實作」。";

// The delivery backend is responsible for reconciling its own durable external work.
export function createDeliveryQueue({
  db,
  issues,
  requester,
  send,
  receipt,
  stateDir,
  backend,
}: QueueInput) {
  if (!stateDir) return null;
  if (!isAbsolute(stateDir)) {
    throw new Error("COFFEE_DELIVERY_STATE must be an absolute path.");
  }
  db.exec(
    `CREATE TABLE IF NOT EXISTS implementation_jobs (
    root TEXT PRIMARY KEY, issue_url TEXT NOT NULL, request TEXT NOT NULL, accepted TEXT NOT NULL,
    state TEXT NOT NULL DEFAULT 'queued', run_id TEXT, pr_url TEXT, reason TEXT, ` +
      `notified INTEGER NOT NULL DEFAULT 0,
    attempts INTEGER NOT NULL DEFAULT 0, next_at INTEGER NOT NULL DEFAULT 0);
    CREATE INDEX IF NOT EXISTS implementation_jobs_by_issue ON implementation_jobs(issue_url COLLATE NOCASE);
    CREATE TABLE IF NOT EXISTS implementation_events (id TEXT PRIMARY KEY, pending_root TEXT);
    CREATE TABLE IF NOT EXISTS implementation_guidance (root TEXT PRIMARY KEY, sent_at INTEGER);`,
  );
  if (
    !db
      .prepare("PRAGMA table_info(implementation_jobs)")
      .all()
      .some((c) => c.name === "notified")
  ) {
    db.exec("ALTER TABLE implementation_jobs ADD COLUMN notified INTEGER NOT NULL DEFAULT 0");
  }
  const columns = db.prepare("PRAGMA table_info(implementation_jobs)").all();
  if (!columns.some((c) => c.name === "start_notice")) {
    db.exec("ALTER TABLE implementation_jobs ADD COLUMN start_notice TEXT");
  }
  if (!columns.some((c) => c.name === "final_notice")) {
    db.exec(
      "ALTER TABLE implementation_jobs ADD COLUMN final_notice TEXT; " +
        "UPDATE implementation_jobs SET final_notice='pending' WHERE notified=1",
    );
  }
  if (
    !db
      .prepare("PRAGMA table_info(implementation_guidance)")
      .all()
      .some((c) => c.name === "state")
  ) {
    db.exec("ALTER TABLE implementation_guidance ADD COLUMN state TEXT NOT NULL DEFAULT 'sent'");
  }
  if (!db.prepare("PRAGMA table_info(implementation_events)").all().some((c) => c.name === "pending_root")) {
    // Legacy IDs include rejected commands. Only an explicit pending root can authorize a replay.
    db.exec("ALTER TABLE implementation_events ADD COLUMN pending_root TEXT");
  }
  // Recover this workspace error whether its blocked notice was sent or not.
  // The old notice has its own receipt; preserve the authorized run and start receipt.
  db.prepare(
    `UPDATE implementation_jobs
    SET state='running', reason=NULL, notified=0, final_notice=NULL, next_at=0
    WHERE state='blocked' AND reason=? AND run_id IS NOT NULL AND trim(run_id)<>''`,
  ).run(WORKSPACE_AMBIGUITY);
  const row = (root: string) =>
    db.prepare("SELECT * FROM implementation_jobs WHERE root=?").get(root) as Job | undefined;
  function forIssue(url: string) {
    return db
      .prepare(
        "SELECT * FROM implementation_jobs WHERE issue_url=? COLLATE NOCASE ORDER BY rowid LIMIT 1",
      )
      .get(url) as Job | undefined;
  }
  const active = new Map<string, Fiber.Fiber<void, never>>();
  let closed = false;
  const operation = <A>(f: () => A | Promise<A>) =>
    Effect.tryPromise({ try: async () => f(), catch: failure });
  const execute = async <A>(program: Effect.Effect<A, QueueError>): Promise<A> => {
    const result = await Effect.runPromise(
      program.pipe(
        Effect.catchDefect((cause) => Effect.fail(failure(cause))),
        Effect.match({
          onFailure: (error) => ({ ok: false as const, error }),
          onSuccess: (value) => ({ ok: true as const, value }),
        }),
      ),
    );
    if (!result.ok) throw result.error.cause;
    return result.value;
  };
  function eligible(root: string) {
    const question = db.prepare("SELECT * FROM intake_questions WHERE root=?").get(root) as
      | { kind: string; requester: string }
      | undefined;
    const task = issues.row(root);
    if (
      !question ||
      !["github", "install-demo", "demo"].includes(question.kind) ||
      question.requester !== requester ||
      !issues.enabledFor(requester!) ||
      !task?.confirmed ||
      !task.accepted ||
      !task.url ||
      task.repo !== backend.repo
    ) {
      throw new IneligibleKickoff("No confirmed GitHub brief for the allowlisted requester.");
    }
    let url;
    try {
      url = new URL(task.url);
    } catch {
      throw new IneligibleKickoff("Invalid GitHub issue URL.");
    }
    if (
      url.origin !== "https://github.com" ||
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      !new RegExp(
        "^/" + task.repo.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "/issues/[1-9]\\d*$",
        "i",
      ).test(url.pathname)
    ) {
      throw new IneligibleKickoff("Invalid GitHub issue URL.");
    }
    return task;
  }
  function enqueue(root: string) {
    const task = eligible(root);
    db.prepare(
      `INSERT OR IGNORE INTO implementation_jobs(root,issue_url,request,accepted)
       SELECT ?,?,?,? WHERE NOT EXISTS (
         SELECT 1 FROM implementation_jobs WHERE issue_url=? COLLATE NOCASE
       )`,
    ).run(root, task.url, task.request, task.accepted, task.url);
    return forIssue(task.url!);
  }
  function resume(root: string) {
    const job = row(root);
    if (!job) {
      throw new Error("No previously authorized delivery for this root.");
    }
    if (!job.notified) {
      db.prepare("UPDATE implementation_jobs SET next_at=0 WHERE root=?").run(root);
    }
    return row(root);
  }
  function guidanceProgram(root: string) {
    return Effect.gen(function* () {
      try {
        eligible(root);
      } catch {
        return;
      }
      recordGuidance(root, yield* operation(() => send(root, GUIDANCE_EVENT, GUIDANCE_TEXT)));
    });
  }
  function recordGuidance(root: string, receipt: { state: string; sentAt?: number | null }) {
    const timestamp = Number(receipt.sentAt);
    const confirmed = receipt.state === "sent" && Number.isFinite(timestamp) && timestamp > 0;
    if (!["sent", "pending"].includes(receipt.state)) {
      throw new Error("Invalid guidance receipt.");
    }
    db.prepare(
      "INSERT OR IGNORE INTO implementation_guidance(root,sent_at,state) VALUES(?,?,?)",
    ).run(root, confirmed ? timestamp : null, confirmed ? "sent" : "pending");
  }
  function loadGuide(root: string) {
    return Effect.gen(function* () {
      const getGuide = () =>
        db.prepare("SELECT sent_at,state FROM implementation_guidance WHERE root=?").get(root) as
          | Guide
          | undefined;
      let guide = getGuide();
      if (!guide && receipt(root, GUIDANCE_EVENT)) {
        recordGuidance(root, yield* operation(() => send(root, GUIDANCE_EVENT, GUIDANCE_TEXT)));
        guide = getGuide();
      }
      return guide;
    });
  }
  function kickoffClaim(id: string) {
    return db.prepare("SELECT pending_root FROM implementation_events WHERE id=?").get(id) as
      | { pending_root: string | null }
      | undefined;
  }
  function claimKickoff(root: string, id: string) {
    db.prepare("INSERT OR IGNORE INTO implementation_events(id,pending_root) VALUES(?,?)").run(id, root);
    return kickoffClaim(id)?.pending_root === root;
  }
  function finishKickoff(root: string, id: string) {
    db.prepare(`INSERT INTO implementation_events(id) VALUES(?)
      ON CONFLICT(id) DO UPDATE SET pending_root=NULL WHERE pending_root=?`).run(id, root);
  }
  function enqueueKickoff(root: string, id: string) {
    db.exec("BEGIN IMMEDIATE");
    try {
      let job;
      if (kickoffClaim(id)?.pending_root === root) {
        job = enqueue(root);
        if (!job) throw new Error("Kickoff did not create a delivery job.");
        finishKickoff(root, id);
      }
      db.exec("COMMIT");
      return job;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
  type VerifyKickoff = (reject: () => void) => Promise<boolean>;
  function fromMessageProgram(root: string, msg: Incoming, verify?: VerifyKickoff) {
    return Effect.gen(function* () {
      if (msg.text.trim().normalize("NFKC") !== "開始實作") return false;
      const claim = kickoffClaim(msg.id);
      if (claim && claim.pending_root !== root) return true;
      const reject = () => finishKickoff(root, msg.id);
      const timestamp = Number(msg.raw.createTime);
      // Record rejected and early events before sending any guidance about them.
      if (msg.author.userId !== requester || !Number.isFinite(timestamp) || timestamp <= 0) {
        reject();
        return true;
      }
      const guide = yield* loadGuide(root);
      if (!guide) {
        reject();
        // For older filed issues, ask for a fresh deliberate command after guidance.
        yield* guidanceProgram(root);
        return true;
      }
      if (guide.state === "pending") {
        reject();
        yield* operation(() =>
          send(
            root,
            "implementation-guidance-pending-v1",
            "先前的實作指引訊息發送狀態待核對，目前尚未開始實作。請聯絡主機管理者人工核對 Lark 訊息紀錄；核對前不會啟動工作。",
          ),
        );
        return true;
      }
      if (timestamp <= guide.sent_at!) {
        reject();
        return true;
      }
      if (!claimKickoff(root, msg.id)) return true;
      if (verify && !(yield* operation(() => verify(reject)))) {
        reject();
        return true;
      }
      try {
        enqueueKickoff(root, msg.id);
      } catch (error) {
        if (!(error instanceof IneligibleKickoff)) throw error;
        // An unconfirmed or ineligible brief needs a fresh kickoff after it is corrected.
        reject();
      }
      return true;
    });
  }
  function status(root: string): QueueStatus | null {
    const job = row(root);
    const guide = job
      ? null
      : (db.prepare("SELECT state FROM implementation_guidance WHERE root=?").get(root) as
          | { state: string }
          | undefined);
    return job
      ? {
          state: job.state,
          issueUrl: job.issue_url,
          runId: job.run_id,
          prUrl: job.pr_url,
          reason: job.reason,
          startNotification: job.start_notice,
          finalNotification: job.final_notice,
        }
      : guide?.state === "pending" || (!guide && receipt(root, GUIDANCE_EVENT) === "pending")
        ? {
            state: "guidance-pending",
            issueUrl: issues.row(root)?.url ?? null,
            guidanceNotification: "pending",
          }
        : null;
  }
  function startNotice(root: string) {
    return Effect.gen(function* () {
      const receipt = yield* operation(() =>
        send(root, "implementation-start-v1", "已開始實作，完成審查後會在這裡貼出 PR"),
      );
      if (!["sent", "pending"].includes(receipt?.state)) {
        throw new Error("Invalid notification receipt.");
      }
      db.prepare("UPDATE implementation_jobs SET start_notice=? WHERE root=?").run(
        receipt.state,
        root,
      );
    });
  }
  function finalNotice(root: string, event: string, text: string) {
    return Effect.gen(function* () {
      const receipt = yield* operation(() => send(root, event, text));
      if (!["sent", "pending"].includes(receipt?.state)) {
        throw new Error("Invalid notification receipt.");
      }
      db.prepare("UPDATE implementation_jobs SET notified=1,final_notice=? WHERE root=?").run(
        receipt.state,
        root,
      );
    });
  }
  function advanceProgram(root: string, verified = false): Effect.Effect<void> {
    const core = Effect.gen(function* () {
      let job = row(root);
      if (!job || closed) return;
      if (job.state === "review-ready" && !verified) {
        // A previous send may have landed before our queue row was updated.
        const existing = receipt(root, "implementation-pr-v1");
        if (existing) {
          db.prepare("UPDATE implementation_jobs SET notified=1,final_notice=? WHERE root=?").run(
            existing,
            root,
          );
          return;
        }
        // A definitely-unsent message needs fresh PR and reviewed-head evidence.
      } else if (job.state === "review-ready") {
        yield* finalNotice(
          root,
          "implementation-pr-v1",
          "實作與驗證已完成，PR 已準備好供審查：" + job.pr_url,
        );
        return;
      }
      if (job.state === "blocked") {
        const key = createHash("sha256").update(job.reason!).digest("hex").slice(0, 16);
        yield* finalNotice(root, "implementation-blocked-" + key, "實作暫時受阻：" + job.reason);
        return;
      }
      if (job.state === "running" && job.run_id && !job.start_notice) {
        yield* startNotice(root);
      }
      const result = yield* operation(() =>
        backend.advance({
          root,
          issueUrl: job.issue_url,
          request: job.request,
          accepted: job.accepted,
          ...(job.run_id ? { expectedRunId: job.run_id } : {}),
        }),
      );
      if (!result || !["running", "review-ready", "blocked"].includes(result.state))
        throw new Error("Invalid delivery result.");
      if (result.runId != null && (typeof result.runId !== "string" || !result.runId.trim()))
        throw new Error("Invalid run ID.");
      if (job.run_id && result.runId != null && result.runId !== job.run_id) {
        throw new Error("Delivery backend returned a different run ID.");
      }
      if (result.state === "review-ready") {
        let url;
        try {
          url = new URL(result.prUrl!);
        } catch {
          throw new Error("Invalid verified PR URL.");
        }
        const path = "/" + backend.repo + "/pull/";
        if (
          url.origin !== "https://github.com" ||
          url.username ||
          url.password ||
          url.search ||
          url.hash ||
          !url.pathname.toLowerCase().startsWith(path.toLowerCase()) ||
          !/^[1-9]\d*$/.test(url.pathname.slice(path.length))
        )
          throw new Error("Invalid verified PR URL.");
      }
      if (result.state === "blocked" && (!result.reason || typeof result.reason !== "string"))
        throw new Error("Missing blocked reason.");
      db.prepare(
        "UPDATE implementation_jobs SET state=?,run_id=COALESCE(?,run_id),pr_url=?," +
          "reason=?,attempts=0,next_at=? WHERE root=?",
      ).run(
        result.state,
        result.runId ?? null,
        result.prUrl ?? null,
        result.reason ?? null,
        Date.now() + 5000,
        root,
      );
      if (result.state !== "running") {
        yield* advanceProgram(root, result.state === "review-ready");
      } else if (result.runId && !row(root)!.start_notice) {
        yield* startNotice(root);
      }
    });
    return core.pipe(
      Effect.catchDefect((cause) => Effect.fail(failure(cause))),
      Effect.catch((error) =>
        Effect.sync(() => {
          const job = row(root);
          const attempts = job!.attempts + 1;
          db.prepare("UPDATE implementation_jobs SET attempts=?,next_at=? WHERE root=?").run(
            attempts,
            Date.now() + Math.min(300000, 1000 * 2 ** Math.min(attempts, 8)),
            root,
          );
          console.error("Delivery reconciliation failed for", root, error.message);
        }),
      ),
    );
  }
  function reconcile() {
    return execute(
      Effect.gen(function* () {
        if (closed) return;
        const jobs = db
          .prepare(
            "SELECT root FROM implementation_jobs WHERE notified=0 AND next_at<=? " +
              "ORDER BY next_at LIMIT 16",
          )
          .all(Date.now()) as Array<{ root: string }>;
        const pending: Array<Fiber.Fiber<void, never>> = [];
        for (const { root } of jobs) {
          let fiber = active.get(root);
          if (!fiber) {
            fiber = yield* Effect.forkDetach(
              advanceProgram(root).pipe(
                Effect.ensuring(
                  Effect.sync(() => {
                    active.delete(root);
                  }),
                ),
              ),
              { startImmediately: true },
            );
            active.set(root, fiber);
            if (fiber.pollUnsafe()) active.delete(root);
          }
          pending.push(fiber);
        }
        yield* Effect.all(
          pending.map((fiber) => Fiber.join(fiber)),
          { concurrency: "unbounded" },
        );
      }),
    );
  }
  function close() {
    closed = true;
    return execute(Fiber.awaitAll(active.values()).pipe(Effect.asVoid));
  }
  return {
    enqueueKickoff,
    forIssue,
    claimKickoff,
    finishKickoff,
    resume,
    fromMessage: (root: string, msg: Incoming, verify?: VerifyKickoff) =>
      execute(fromMessageProgram(root, msg, verify)),
    guidance: (root: string) => execute(guidanceProgram(root)),
    reconcile,
    status,
    close,
  };
}
