import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { ChatTransport } from "./contracts.ts";

// Match the exact former wording when an upgrade interrupts a notification.
export function previousDeliveryNotice(event: string, text: string) {
  if (event === "implementation-guidance-v1" &&
      text === "To request implementation, verification, and a PR, reply “start delivery” in this thread.")
    return "如需我實作、驗證並建立 PR，請在此討論串回「開始實作」。";
  if (event === "implementation-start-v1" &&
      text === "Delivery has started. The PR link will appear here after review.")
    return "已開始實作，完成審查後會在這裡貼出 PR";
  const ready = "Implementation and verification are complete. PR ready for review: ";
  if (event === "implementation-pr-v1" && text.startsWith(ready))
    return "實作與驗證已完成，PR 已準備好供審查：" + text.slice(ready.length);
  const blocked = "Delivery blocked: ";
  if (event.startsWith("implementation-blocked-") && text.startsWith(blocked))
    return "實作暫時受阻：" + text.slice(blocked.length);
}

// A ticket is the first progress reply. Only edit messages with a confirmed bot receipt.
// Keep the individual event receipts for recovery, including implementation-pr-v1.
export function deliveryReplies(db: DatabaseSync) {
  db.exec(`CREATE TABLE IF NOT EXISTS delivery_replies(
    root TEXT PRIMARY KEY, message_id TEXT NOT NULL, ticket TEXT NOT NULL, phase INTEGER NOT NULL)`);
  const lookup = db.prepare("SELECT * FROM delivery_replies WHERE root=?");
  const remember = db.prepare(`INSERT INTO delivery_replies VALUES (?,?,?,?)
    ON CONFLICT(root) DO UPDATE SET message_id=excluded.message_id,ticket=excluded.ticket,
    phase=excluded.phase WHERE excluded.phase>=delivery_replies.phase OR delivery_replies.phase=1`);
  return (root: string, event: string, text: string) => {
    let phase: number;
    if (event.startsWith("ticket-filed-") || event.startsWith("github-link-")) phase = 0;
    else if (
      event === "implementation-guidance-v1" ||
      event.startsWith("implementation-held-") ||
      event.startsWith("kickoff-stale-") ||
      event.startsWith("kickoff-github-") ||
      event.startsWith("retry-held-") ||
      event.startsWith("ticket-changed-") ||
      event.startsWith("reconcile-error-") ||
      event === "ticket-pending" ||
      event === "github-pending" ||
      event === "linear-link-pending" ||
      event === "duplicate-linear-delivery" ||
      event === "duplicate-delivery"
    )
      phase = 1;
    else if (event === "implementation-start-v1") phase = 2;
    else if (event === "implementation-pr-v1" || event.startsWith("implementation-blocked-"))
      phase = 3;
    else if (event.startsWith("operation-error-")) phase = 1;
    else return undefined;
    const prior = lookup.get(root) as
      | { message_id: string; ticket: string; phase: number }
      | undefined;
    if (event.startsWith("operation-error-") && (!prior || prior.phase >= 2)) return undefined;
    const ticket = phase === 0 ? text.split("\n", 1)[0]! : (prior?.ticket ?? "");
    const lines = phase && ticket ? [ticket] : [];
    if (
      phase >= 2 &&
      ticket &&
      db.prepare("SELECT 1 FROM sqlite_master WHERE name='implementation_jobs'").get()
    ) {
      const issue = db
        .prepare("SELECT issue_url FROM implementation_jobs WHERE root=?")
        .get(root)?.issue_url;
      if (typeof issue === "string" && !ticket.includes(issue)) lines.push(issue);
    }
    lines.push(text);
    return {
      target: prior?.message_id || undefined,
      retire: () => db.prepare(
        "UPDATE delivery_replies SET message_id='' WHERE root=? AND message_id=?",
      ).run(root, prior?.message_id ?? ""),
      // A revised ticket may replace a hold. A late retry may never replace a run.
      obsolete: !!prior && prior.phase >= 2 && prior.phase > phase,
      text: lines.join("\n"),
      save: (id: string) => remember.run(root, id, ticket, phase),
    };
  };
}

// Slack's pinned WebClient emits this code only for an HTTP 429 with Retry-After.
const rateLimitCode = "slack_webapi_rate_limited_error";
export function rateLimitRetryAt(delay: unknown, attempts: number, now: number) {
  if (
    typeof delay !== "number" ||
    !Number.isSafeInteger(delay) ||
    delay <= 0 ||
    delay > 86_400 ||
    attempts >= 2
  )
    return null;
  const deadline = now + delay * 1000;
  return Number.isSafeInteger(deadline) ? deadline : null;
}
type Outbound = {
  hash: string;
  claimed: number;
  message_id: string | null;
  sent_at: number | null;
  retry_at: number;
  rate_retries: number;
  body: string | null;
};
type DispatchRetry = (root: string, event: string, retry: () => Promise<void>) => Promise<boolean>;
export function durableTransport(
  db: DatabaseSync,
  post: (root: string, text: string) => Promise<{ id: string; timestamp: number }>,
  now: () => number = Date.now,
  // null means the provider definitively rejected this edit. A thrown error may be ambiguous.
  edit?: (root: string, messageId: string, text: string) => Promise<string | null>,
): ChatTransport & {
  receipt(root: string, event: string): string | null;
  retryDue(dispatch?: DispatchRetry): Promise<void>;
} {
  db.exec(
    "CREATE TABLE IF NOT EXISTS plugin_outbound(root TEXT NOT NULL,event TEXT NOT NULL,hash TEXT NOT NULL,claimed INTEGER NOT NULL DEFAULT 0, message_id TEXT,sent_at INTEGER, PRIMARY KEY(root,event))",
  );
  const progress = edit && deliveryReplies(db);
  const columns = db
    .prepare("PRAGMA table_info(plugin_outbound)")
    .all()
    .map((row) => row.name);
  if (!columns.includes("retry_at"))
    db.exec("ALTER TABLE plugin_outbound ADD COLUMN retry_at INTEGER NOT NULL DEFAULT 0");
  if (!columns.includes("rate_retries"))
    db.exec("ALTER TABLE plugin_outbound ADD COLUMN rate_retries INTEGER NOT NULL DEFAULT 0");
  if (!columns.includes("body")) db.exec("ALTER TABLE plugin_outbound ADD COLUMN body TEXT");
  const read = (root: string, event: string) =>
    db.prepare("SELECT * FROM plugin_outbound WHERE root=? AND event=?").get(root, event) as
      | Outbound
      | undefined;
  async function send(root: string, event: string, text: string) {
    const hash = createHash("sha256").update(text).digest("hex");
    // Only a definite rejection can be superseded. Preserve the current retry
    // deadline and any claimed send whose outcome is still unknown.
    if (event === "implementation-pr-v1" || event.startsWith("implementation-blocked-"))
      db.prepare(
        "DELETE FROM plugin_outbound WHERE root=? AND event<>? AND claimed=0 AND rate_retries>0 " +
          "AND message_id IS NULL AND (event='implementation-pr-v1' OR event GLOB 'implementation-blocked-*')",
      ).run(root, event);
    db.prepare("INSERT OR IGNORE INTO plugin_outbound(root,event,hash) VALUES(?,?,?)").run(
      root,
      event,
      hash,
    );
    let r = read(root, event)!;
    if (r.hash !== hash) {
      const previous = previousDeliveryNotice(event, text);
      if (previous && r.hash === createHash("sha256").update(previous).digest("hex")) {
        if (r.claimed || r.message_id) return r.message_id
          ? { state: "sent" as const, messageId: r.message_id, sentAt: r.sent_at }
          : { state: "pending" as const };
        db.prepare(
          "UPDATE plugin_outbound SET hash=?,body=CASE WHEN body IS NOT NULL THEN ? END " +
          "WHERE root=? AND event=? AND hash=? AND claimed=0 AND message_id IS NULL",
        ).run(hash, text, root, event, r.hash);
        r = read(root, event)!;
      }
    }
    if (
      event === "implementation-pr-v1" &&
      r.hash !== hash &&
      !r.claimed &&
      r.rate_retries > 0 &&
      r.body !== null &&
      r.retry_at <= now()
    ) {
      db.prepare(
        "UPDATE plugin_outbound SET hash=?,body=? WHERE root=? AND event=? AND hash=? AND claimed=0 AND rate_retries>0 AND body IS NOT NULL AND retry_at<=?",
      ).run(hash, text, root, event, r.hash, now());
      r = read(root, event)!;
    }
    if (r.hash !== hash) throw new Error("Outbound event already has different text.");
    if (
      !r.claimed &&
      r.retry_at <= now() &&
      db
        .prepare(
          "UPDATE plugin_outbound SET claimed=1 WHERE root=? AND event=? AND claimed=0 AND retry_at<=? AND rate_retries=?",
        )
        .run(root, event, now(), r.rate_retries).changes
    ) {
      try {
        const reply = progress?.(root, event, text);
        if (reply?.obsolete) {
          db.prepare("UPDATE plugin_outbound SET body=NULL WHERE root=? AND event=?").run(
            root,
            event,
          );
          return { state: "pending" };
        }
        const updated = reply?.target && edit ? await edit(root, reply.target, reply.text) : null;
        if (reply?.target && updated === null) reply.retire();
        if (updated !== null && updated !== reply?.target)
          throw new Error("Unexpected Slack update receipt.");
        const result =
          updated === null
            ? await post(root, reply?.text ?? text)
            : { id: updated, timestamp: now() };
        if (result.id && Number.isSafeInteger(result.timestamp) && result.timestamp > 0) {
          reply?.save(result.id);
          db.prepare(
            "UPDATE plugin_outbound SET message_id=?,sent_at=?,retry_at=0,body=NULL WHERE root=? AND event=?",
          ).run(result.id, result.timestamp, root, event);
        } else
          db.prepare(
            "UPDATE plugin_outbound SET body=NULL WHERE root=? AND event=? AND claimed=1",
          ).run(root, event);
      } catch (error) {
        const e = error as { code?: unknown; retryAfter?: unknown } | null;
        // Only the SDK's HTTP 429 error proves that this particular post was rejected.
        const retryAt =
          e?.code === rateLimitCode ? rateLimitRetryAt(e.retryAfter, r.rate_retries, now()) : null;
        const scheduled =
          retryAt !== null &&
          db
            .prepare(
              "UPDATE plugin_outbound SET claimed=0,retry_at=?,rate_retries=rate_retries+1,body=? WHERE root=? AND event=? AND claimed=1 AND message_id IS NULL",
            )
            .run(retryAt, text, root, event).changes;
        // Any ambiguous failure or exhausted retry stays claimed and is never replayed.
        if (!scheduled)
          db.prepare(
            "UPDATE plugin_outbound SET body=NULL WHERE root=? AND event=? AND claimed=1",
          ).run(root, event);
      }
    }
    r = read(root, event)!;
    return r.message_id
      ? { state: "sent", messageId: r.message_id, sentAt: r.sent_at }
      : { state: "pending" };
  }
  return {
    receipt(root, event) {
      const r = read(root, event);
      if (
        event === "implementation-pr-v1" &&
        r &&
        !r.claimed &&
        r.rate_retries > 0 &&
        r.body !== null &&
        r.retry_at <= now()
      )
        return null;
      return !r || (!r.claimed && !r.rate_retries) ? null : r.message_id ? "sent" : "pending";
    },
    send,
    async retryDue(dispatch) {
      const due = db
        .prepare(
          "SELECT root,event,body FROM plugin_outbound WHERE claimed=0 AND rate_retries>0 AND retry_at<=? AND body IS NOT NULL ORDER BY retry_at LIMIT 16",
        )
        .all(now()) as Array<{ root: string; event: string; body: string }>;
      for (const item of due) {
        if (item.event === "implementation-pr-v1" && !dispatch) continue;
        const retry = async () => {
          // Another status can supersede this row while the dispatcher waits.
          if (read(item.root, item.event)?.body !== item.body) return;
          await send(item.root, item.event, item.body);
        };
        if (dispatch && !(await dispatch(item.root, item.event, retry))) {
          if (item.event === "implementation-pr-v1" || item.event.startsWith("implementation-blocked-"))
            db.prepare(
              "DELETE FROM plugin_outbound WHERE root=? AND event=? AND claimed=0 AND rate_retries>0 AND message_id IS NULL",
            ).run(item.root, item.event);
          // A newer summary superseded this definitely-rejected post.
          else
            db.prepare(
              "UPDATE plugin_outbound SET claimed=1,body=NULL WHERE root=? AND event=? AND claimed=0 AND rate_retries>0",
            ).run(item.root, item.event);
        } else if (!dispatch) await retry();
      }
    },
  };
}
