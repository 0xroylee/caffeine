import type { DatabaseSync } from "node:sqlite";
import { Data, Effect, Fiber } from "effect";
import type { DeliveryBackend, Receipt } from "./contracts.ts";
import { runSpawn } from "@caffeine/core/shared/process";
import { packageRoot } from "@caffeine/core/shared/paths";
import { selectDelivery } from "@caffeine/core/workflow/presets";

type Job = {
  root: string;
  issue_url: string;
  request: string;
  accepted: string;
  state: string;
  run_id: string | null;
  pr_url: string | null;
  reason: string | null;
  publication_repair: number;
  notified: number;
  verify_start: number;
  verify_kind: string | null;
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
type QueueInput = {
  db: DatabaseSync;
  issues: { row: (root: string) => Issue | undefined; enabledFor: (user: string) => boolean };
  requester?: string | undefined;
  send: (root: string, event: string, text: string) => Receipt | Promise<Receipt>;
  receipt: (root: string, event: string) => string | null;
  stateDir?: string | undefined;
  backend: DeliveryBackend;
  verifyStart?: (root: string) => Promise<void>;
  verifyStartKind?: "plugin" | "lark-combined";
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
const failure = (cause: unknown) => new QueueError({ message: (cause as Error).message, cause });

import { isAbsolute, resolve } from "node:path";
import { createHash } from "node:crypto";

const WORKSPACE_AMBIGUITY = "Expected exactly one local Paseo workspace for the isolated checkout.";
export const REVIEW_UNVERIFIED = "Independent reviewer report could not be verified.";
export const WORKER_UNVERIFIED = "Worker identity, workspace or role could not be verified.";
const GUIDANCE_EVENT = "implementation-guidance-v1";
const GUIDANCE_TEXT = "如需我實作、驗證並建立 PR，請在此討論串回「開始實作」。";

const publisher = resolve(packageRoot(import.meta.url), "skills/intake-task/scripts/open-reviewed-pr.mjs");

function verifyPublicationUrl(repo: string, prUrl: string, plugin?: string) {
  return runSpawn(process.execPath, [
    publisher, "--verify", "--repo", repo, "--pr-url", prUrl,
    ...(plugin ? ["--publication-plugin", plugin] : []),
  ], {
    env: Object.fromEntries(["HOME", "PATH", "TMPDIR", "XDG_CONFIG_HOME", "XDG_STATE_HOME"]
      .filter(key => process.env[key]).map(key => [key, process.env[key]])),
    timeout: 60_000,
  }).pipe(
    Effect.mapError(error => failure(error.cause ?? error)),
    Effect.flatMap(({ stdout }) => Effect.try({
      try: () => {
        const result = JSON.parse(stdout);
        if (result.status === "verified") return { status: "verified" } as const;
        if (result.status === "blocked" && typeof result.reason === "string" && result.reason)
          return { status: "blocked", reason: result.reason, repairable: result.repairable === true } as const;
        throw new Error("Invalid publication verification result.");
      },
      catch: failure,
    })),
  );
}

// The delivery backend is responsible for reconciling its own durable external work.
export function createDeliveryQueue({
  db,
  issues,
  requester,
  send,
  receipt,
  stateDir,
  backend,
  verifyStart,
  verifyStartKind = "plugin",
}: QueueInput) {
  if (!stateDir) return null;
  if (!isAbsolute(stateDir)) {
    throw new Error("CAFFEINE_DELIVERY_STATE must be an absolute path.");
  }
  db.exec(
    `CREATE TABLE IF NOT EXISTS implementation_jobs (
    root TEXT PRIMARY KEY, issue_url TEXT NOT NULL, request TEXT NOT NULL, accepted TEXT NOT NULL,
    state TEXT NOT NULL DEFAULT 'queued', run_id TEXT, pr_url TEXT, reason TEXT,
    publication_repair INTEGER NOT NULL DEFAULT 0, ` +
      `notified INTEGER NOT NULL DEFAULT 0,
    attempts INTEGER NOT NULL DEFAULT 0, next_at INTEGER NOT NULL DEFAULT 0);
    CREATE INDEX IF NOT EXISTS implementation_jobs_by_issue ON implementation_jobs(issue_url COLLATE NOCASE);
    CREATE TABLE IF NOT EXISTS implementation_events (id TEXT PRIMARY KEY);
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
  if (!columns.some((c) => c.name === "publication_repair")) {
    db.exec("ALTER TABLE implementation_jobs ADD COLUMN publication_repair INTEGER NOT NULL DEFAULT 0");
  }
  // Listener settings can change while a job is queued. Retain the original guard on disk.
  if (!columns.some((c) => c.name === "verify_start")) {
    db.exec("ALTER TABLE implementation_jobs ADD COLUMN verify_start INTEGER NOT NULL DEFAULT 0");
  }
  if (!columns.some((c) => c.name === "verify_kind")) {
    db.exec("ALTER TABLE implementation_jobs ADD COLUMN verify_kind TEXT");
  }
  if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='plugin_threads'").get()) {
    db.exec(
      "UPDATE implementation_jobs SET verify_start=1 WHERE verify_start=0 AND root IN " +
        "(SELECT root FROM plugin_threads)",
    );
  }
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
      throw new Error("No confirmed GitHub brief for the allowlisted requester.");
    }
    let url;
    try {
      url = new URL(task.url);
    } catch {
      throw new Error("Invalid GitHub issue URL.");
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
      throw new Error("Invalid GitHub issue URL.");
    }
    return task;
  }
  function enqueue(root: string, verificationKind?: "lark-combined" | "lark-filed") {
    const task = eligible(root);
    const guard = verificationKind ?? (verifyStart && verifyStartKind === "plugin" ? "plugin" : null);
    db.prepare(
      `INSERT OR IGNORE INTO implementation_jobs(root,issue_url,request,accepted,verify_start,verify_kind)
       SELECT ?,?,?,?,?,? WHERE NOT EXISTS (
         SELECT 1 FROM implementation_jobs WHERE issue_url=? COLLATE NOCASE
       )`,
    ).run(root, task.url, task.request, task.accepted, Number(!!guard), guard, task.url);
    return forIssue(task.url!);
  }
  function resume(root: string) {
    const job = row(root);
    if (!job) {
      throw new Error("No previously authorized delivery for this root.");
    }
    if (!job.notified || job.publication_repair) {
      db.prepare("UPDATE implementation_jobs SET next_at=0 WHERE root=?").run(root);
    }
    return row(root);
  }
  const blockedEvent = (reason: string) =>
    "implementation-blocked-" + createHash("sha256").update(reason).digest("hex").slice(0, 16);
  function finalEvent({ state, reason, publication_repair }: Pick<Job, "state" | "reason" | "publication_repair">) {
    if (publication_repair) return null;
    return state === "review-ready" ? "implementation-pr-v1"
      : state === "blocked" && reason ? blockedEvent(reason) : null;
  }
  // A due 429 retry belongs to the same per-root worker as all other status
  // transitions. A concurrent kickoff can also call reconcile on this root.
  function retryRejectedNotice(root: string, event: string) {
    const job = row(root);
    if (!job || job.final_notice === "sent" || finalEvent(job) !== event) return false;
    if (job.notified) db.prepare(
      "UPDATE implementation_jobs SET notified=0,next_at=0 WHERE root=?",
    ).run(root);
    return true;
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
  function recordGuidance(root: string, receipt: Receipt) {
    const timestamp = Number(receipt.sentAt);
    const confirmed = receipt.state === "sent" && Number.isFinite(timestamp) && timestamp > 0;
    if (!["sent", "pending"].includes(receipt.state)) {
      throw new Error("Invalid guidance receipt.");
    }
    // A racing reader can see a claimed send as pending. A later proven receipt wins.
    db.prepare(
      "INSERT INTO implementation_guidance(root,sent_at,state) VALUES(?,?,?) " +
        "ON CONFLICT(root) DO UPDATE SET sent_at=excluded.sent_at,state=excluded.state " +
        "WHERE implementation_guidance.state='retry' OR " +
        "(implementation_guidance.state='pending' AND excluded.state IN ('sent','retry'))",
    ).run(root, confirmed ? timestamp : null, confirmed ? "sent" : receipt.retryAt ? "retry" : "pending");
  }
  function loadGuide(root: string) {
    return Effect.gen(function* () {
      const getGuide = () =>
        db.prepare("SELECT sent_at,state FROM implementation_guidance WHERE root=?").get(root) as
          | Guide
          | undefined;
      let guide = getGuide();
      const saved = guide?.state === "sent" ? null : receipt(root, GUIDANCE_EVENT);
      if ((!guide && saved) || saved === "sent") {
        recordGuidance(root, yield* operation(() => send(root, GUIDANCE_EVENT, GUIDANCE_TEXT)));
        guide = getGuide();
      }
      return guide;
    });
  }
  function claimKickoff(id: string) {
    const claimed = Boolean(db.prepare("INSERT OR IGNORE INTO implementation_events(id) VALUES(?)").run(id).changes);
    if (!claimed) console.error(`Kickoff already handled: ${id}`);
    return claimed;
  }
  function fromMessageProgram(root: string, msg: Incoming, verify?: () => Promise<boolean>) {
    return Effect.gen(function* () {
      if (msg.text.trim().normalize("NFKC") !== "開始實作") return false;
      // Record rejected and early events too, so a replay cannot acquire authority later.
      if (!claimKickoff(msg.id)) return true;
      const timestamp = Number(msg.raw.createTime);
      if (msg.author.userId !== requester || !Number.isFinite(timestamp) || timestamp <= 0)
        return true;
      const guide = yield* loadGuide(root);
      if (!guide || guide.state === "retry") {
        // Even a successful invitation retry requires a later, deliberate command.
        if (!active.has(root)) yield* guidanceProgram(root);
        return true;
      }
      if (guide.state === "pending") {
        yield* operation(() =>
          send(
            root,
            "implementation-guidance-pending-v1",
            "先前的實作指引訊息發送狀態待核對，目前尚未開始實作。請聯絡主機管理者人工核對 Lark 訊息紀錄；核對前不會啟動工作。",
          ),
        );
        return true;
      }
      if (timestamp <= guide.sent_at!) return true;
      if (verify && !(yield* operation(verify))) return true;
      try {
        enqueue(root, verifyStart && verifyStartKind === "lark-combined" ? "lark-filed" : undefined);
      } catch {
        /* A reserved command cannot change the brief. */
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
      : guide?.state === "retry" || guide?.state === "pending" || (!guide && receipt(root, GUIDANCE_EVENT) === "pending")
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
      // Leave a rejected edit eligible on the next poll without delaying the actual run.
      if (receipt.retryAt) return;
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
      if (typeof receipt.retryAt === "number" && Number.isSafeInteger(receipt.retryAt)) {
        db.prepare("UPDATE implementation_jobs SET next_at=?,final_notice='pending' WHERE root=?")
          .run(receipt.retryAt, root);
        return;
      }
      db.prepare("UPDATE implementation_jobs SET notified=1,final_notice=? WHERE root=?").run(
        receipt.state,
        root,
      );
    });
  }
  function defer(job: Job, publication?: { runId: string; prUrl: string; reason: string }) {
    const attempts = job.attempts + 1;
    const nextAt = Date.now() + Math.min(300000, 1000 * 2 ** Math.min(attempts, 8));
    if (publication) {
      db.prepare(
        "UPDATE implementation_jobs SET state='blocked',publication_repair=1,reason=?," +
          "run_id=COALESCE(run_id,?),pr_url=COALESCE(pr_url,?),attempts=?,next_at=? WHERE root=?",
      ).run(publication.reason, publication.runId, publication.prUrl, attempts, nextAt, job.root);
    } else {
      db.prepare("UPDATE implementation_jobs SET attempts=?,next_at=? WHERE root=?").run(attempts, nextAt, job.root);
    }
  }
  function advanceProgram(root: string, freshResult = false, freshStart = false): Effect.Effect<void> {
    const core = Effect.gen(function* () {
      const job = row(root);
      if (!job || closed) return;
      const publicationRecheck = job.state === "blocked" && !!job.publication_repair && !!job.run_id?.trim();
      const reviewRecheck = !freshResult && !publicationRecheck && job.state === "blocked" && !!job.run_id?.trim() &&
        (job.reason === REVIEW_UNVERIFIED || job.reason === WORKER_UNVERIFIED);
      const recheck = reviewRecheck || publicationRecheck;
      const verifyOnly = recheck || (job.state === "review-ready" && !!job.run_id);
      if (job.state === "review-ready" && !freshResult) {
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
      if (job.state === "blocked" && !recheck) {
        if (job.notified || job.publication_repair) return;
        yield* finalNotice(root, blockedEvent(job.reason!), "實作暫時受阻：" + job.reason);
        return;
      }
      if (job.state === "running" && job.run_id && !job.start_notice) {
        yield* startNotice(root);
      }
      // A queued row can outlive the approval that created it. A pinned run only needs recovery.
      if (job.verify_start && !job.run_id && job.state !== "review-ready") {
        const listener = job.verify_kind === "lark-filed" ? "lark-combined" : job.verify_kind ?? "plugin";
        if (listener !== verifyStartKind)
          throw new Error("Restore the original listener to verify this queued start.");
        if (!verifyStart) throw new Error("Restore the plugin listener to verify this queued start.");
        if (!freshStart || job.verify_kind === "lark-combined") yield* operation(() => verifyStart(root));
      }
      const result = yield* operation(() =>
        backend.advance({
          root,
          issueUrl: job.issue_url,
          request: job.request,
          accepted: job.accepted,
          blueprint: selectDelivery("delivery", "ticket.ready"),
          ...(job.run_id ? { expectedRunId: job.run_id } : {}),
          ...(verifyOnly ? { verifyOnly: true } : {}),
        }),
      );
      if (!result || !["running", "review-ready", "blocked"].includes(result.state))
        throw new Error("Invalid delivery result.");
      if (result.runId != null && (typeof result.runId !== "string" || !result.runId.trim()))
        throw new Error("Invalid run ID.");
      if (job.run_id && result.runId != null && result.runId !== job.run_id) {
        throw new Error("Delivery backend returned a different run ID.");
      }
      if ((verifyOnly && result.state === "running") ||
        (reviewRecheck && result.state === "blocked" && result.reason === job.reason && !result.publicationRepair)) {
        // Missing activity cannot turn a verification retry into a new start.
        defer(job);
        if (reviewRecheck && !job.notified) yield* advanceProgram(root, true);
        return;
      }
      if (result.state === "blocked" && result.publicationRepair === true) {
        if (!result.runId || typeof result.prUrl !== "string" || !result.prUrl ||
            typeof result.reason !== "string" || !result.reason)
          throw new Error("Publication repair requires the pinned run, receipt and reason.");
        defer(job, { runId: result.runId, prUrl: result.prUrl, reason: result.reason });
        return;
      }
      if (result.state === "review-ready") {
        if (verifyOnly && result.runId !== job.run_id)
          throw new Error("Verified PR is missing the pinned run ID.");
        if (typeof result.prUrl !== "string") throw new Error("Invalid verified PR URL.");
        if (publicationRecheck && job.pr_url !== result.prUrl)
          throw new Error("Verified PR differs from the saved publication receipt.");
        const verified = yield* verifyPublicationUrl(backend.repo, result.prUrl, result.publicationPlugin);
        if (verified.status === "blocked") {
          if (!verified.repairable || !result.runId) throw new Error(verified.reason);
          defer(job, { runId: result.runId, prUrl: result.prUrl, reason: verified.reason });
          return;
        }
      }
      if (result.state === "blocked" && (!result.reason || typeof result.reason !== "string"))
        throw new Error("Missing blocked reason.");
      db.prepare(
        "UPDATE implementation_jobs SET state=?,run_id=COALESCE(?,run_id),pr_url=?," +
          "reason=?,publication_repair=0,attempts=0,next_at=?,notified=0,final_notice=NULL WHERE root=?",
      ).run(
        result.state,
        result.runId ?? null,
        result.prUrl ?? null,
        result.reason ?? null,
        Date.now() + 5000,
        root,
      );
      if (result.state !== "running") {
        yield* advanceProgram(root, true);
      } else if (result.runId && !row(root)!.start_notice) {
        yield* startNotice(root);
      }
    });
    return core.pipe(
      Effect.catchDefect((cause) => Effect.fail(failure(cause))),
      Effect.catch((error) =>
        Effect.sync(() => {
          const job = row(root);
          if (job) defer(job);
          console.error("Delivery reconciliation failed for", root, error.message);
        }),
      ),
    );
  }
  function reconcile(freshRoot?: string) {
    return execute(
      Effect.gen(function* () {
        if (closed) return;
        // A transport may finish a deferred edit between polls, even across a restart.
        const notices = db.prepare(
          "SELECT root,state,reason,publication_repair,start_notice,final_notice FROM implementation_jobs " +
            "WHERE start_notice='pending' OR (notified=1 AND final_notice='pending')",
        ).all() as Pick<Job, "root" | "state" | "reason" | "publication_repair" | "start_notice" | "final_notice">[];
        for (const { root, state, reason, publication_repair, start_notice, final_notice } of notices) {
          if (start_notice === "pending" && receipt(root, "implementation-start-v1") === "sent")
            db.prepare("UPDATE implementation_jobs SET start_notice='sent' WHERE root=?").run(root);
          if (final_notice !== "pending") continue;
          const event = finalEvent({ state, reason, publication_repair });
          if (event && receipt(root, event) === "sent")
            db.prepare("UPDATE implementation_jobs SET final_notice='sent',notified=1 WHERE root=?").run(root);
        }
        const jobs = db
          .prepare(
            "SELECT root FROM implementation_jobs WHERE next_at<=? AND (notified=0 OR " +
              "(state='blocked' AND (publication_repair=1 OR reason IN (?,?)) AND length(trim(run_id, char(9,10,13,32)))>0)) " +
              "ORDER BY next_at LIMIT 16",
          )
          .all(Date.now(), REVIEW_UNVERIFIED, WORKER_UNVERIFIED) as Array<{ root: string; guide?: number }>;
        // The transport owns the retry deadline and count. Unknown sends stay pending.
        const invitations = db.prepare(
          "SELECT root FROM implementation_guidance WHERE state='retry' " +
            "AND root NOT IN (SELECT root FROM implementation_jobs)",
        ).all() as Array<{ root: string }>;
        for (const { root } of invitations) jobs.push({ root, guide: 1 });
        const pending: Array<Fiber.Fiber<void, never>> = [];
        for (const { root, guide } of jobs) {
          let fiber = active.get(root);
          if (!fiber) {
            const program = guide
              ? guidanceProgram(root).pipe(Effect.catch((error) =>
                  Effect.sync(() => console.error("Delivery invitation retry failed for", root, error.message)),
                ))
              : advanceProgram(root, false, root === freshRoot);
            fiber = yield* Effect.forkDetach(
              program.pipe(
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
    enqueue,
    forIssue,
    claimKickoff,
    retryRejectedNotice,
    resume,
    fromMessage: (root: string, msg: Incoming, verify?: () => Promise<boolean>) =>
      execute(fromMessageProgram(root, msg, verify)),
    guidance: (root: string) => execute(guidanceProgram(root)),
    reconcile,
    status,
    close,
  };
}
