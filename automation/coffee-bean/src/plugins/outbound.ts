import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { ChatTransport } from "./contracts.ts";

// Slack's pinned WebClient emits this code only for an HTTP 429 with Retry-After.
const rateLimitCode = "slack_webapi_rate_limited_error";
const maxRateLimitRetries = 2;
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
): ChatTransport & {
  receipt(root: string, event: string): string | null;
  retryDue(dispatch?: DispatchRetry): Promise<void>;
} {
  db.exec(
    "CREATE TABLE IF NOT EXISTS plugin_outbound(root TEXT NOT NULL,event TEXT NOT NULL,hash TEXT NOT NULL,claimed INTEGER NOT NULL DEFAULT 0, message_id TEXT,sent_at INTEGER, PRIMARY KEY(root,event))",
  );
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
    db.prepare("INSERT OR IGNORE INTO plugin_outbound(root,event,hash) VALUES(?,?,?)").run(
      root,
      event,
      hash,
    );
    let r = read(root, event)!;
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
        const result = await post(root, text);
        if (result.id && Number.isSafeInteger(result.timestamp) && result.timestamp > 0)
          db.prepare(
            "UPDATE plugin_outbound SET message_id=?,sent_at=?,retry_at=0,body=NULL WHERE root=? AND event=?",
          ).run(result.id, result.timestamp, root, event);
        else
          db.prepare(
            "UPDATE plugin_outbound SET body=NULL WHERE root=? AND event=? AND claimed=1",
          ).run(root, event);
      } catch (error) {
        const e = error as { code?: unknown; retryAfter?: unknown } | null;
        // Only the SDK's HTTP 429 error proves that this particular post was rejected.
        let scheduled = false;
        if (
          e?.code === rateLimitCode &&
          typeof e.retryAfter === "number" &&
          Number.isSafeInteger(e.retryAfter) &&
          e.retryAfter > 0 &&
          e.retryAfter <= 86_400
        ) {
          const retryAt = now() + e.retryAfter * 1000;
          if (Number.isSafeInteger(retryAt) && r.rate_retries < maxRateLimitRetries)
            scheduled = Boolean(
              db
                .prepare(
                  "UPDATE plugin_outbound SET claimed=0,retry_at=?,rate_retries=rate_retries+1,body=? WHERE root=? AND event=? AND claimed=1 AND message_id IS NULL",
                )
                .run(retryAt, text, root, event).changes,
            );
        }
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
        const retry = async () => {
          await send(item.root, item.event, item.body);
        };
        if (dispatch && !(await dispatch(item.root, item.event, retry))) {
          // A newer summary superseded this definitely-rejected post.
          db.prepare(
            "UPDATE plugin_outbound SET claimed=1,body=NULL WHERE root=? AND event=? AND claimed=0 AND rate_retries>0",
          ).run(item.root, item.event);
        } else if (!dispatch) await retry();
      }
    },
  };
}
