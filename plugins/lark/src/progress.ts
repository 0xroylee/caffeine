import type { DatabaseSync } from "node:sqlite";
import { issueReference } from "@caffeine/messaging/github";

export type Cadence = "daily" | "weekly";
const day = 24 * 60 * 60 * 1000;
const hongKongOffset = 8 * 60 * 60 * 1000;
const morning = 9 * 60 * 60 * 1000;
const dateLabel = (stamp: number) => new Date(stamp + hongKongOffset).toISOString().slice(0, 10);

export function reportPeriod(cadence: Cadence, now: number, scheduled = false) {
  const today = Math.floor((now + hongKongOffset) / day) * day - hongKongOffset;
  const weekly = cadence === "weekly";
  const weekday = new Date(today + hongKongOffset).getUTCDay();
  const span = weekly ? 7 * day : day;
  const boundary = weekly ? today - ((weekday + 6) % 7) * day : today;
  const time = morning + (weekly ? 5 * 60 * 1000 : 0);
  const end = scheduled && now < boundary + time ? boundary - span : boundary;
  return { start: end - span, end, due: end + time };
}

const eventNames = {
  filed: "建立 Issue",
  linked: "接收既有 Issue",
  started: "開始實作",
  blocked: "遇到阻礙",
  "review-ready": "PR 已就緒",
};
const states: Record<string, string> = {
  clarifying: "待釐清或確認",
  ready: "待開始實作",
  queued: "已排隊",
  running: "實作中",
  blocked: "受阻",
  "review-ready": "PR 已就緒",
};
type Issue = { url: string; summary_sent: number; confirmed: number };
type Job = { state: string; pr_url: string | null; reason: string | null };
type Activity = { kind: string; issue_url: string; pr_url: string | null };

export function createProgress(db: DatabaseSync, repo: string) {
  const jobsExist = Boolean(
    db
      .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='implementation_jobs'")
      .get(),
  );
  db.exec(`
    CREATE TABLE IF NOT EXISTS issue_activity (
      id INTEGER PRIMARY KEY, occurred_at INTEGER NOT NULL DEFAULT (unixepoch('subsec') * 1000),
      kind TEXT NOT NULL, issue_url TEXT NOT NULL, pr_url TEXT
    );
    CREATE INDEX IF NOT EXISTS issue_activity_period ON issue_activity(occurred_at);
    CREATE TABLE IF NOT EXISTS report_schedule (enabled_at INTEGER NOT NULL);
    CREATE TRIGGER IF NOT EXISTS record_issue_url AFTER INSERT ON github_intake
    WHEN NEW.url IS NOT NULL BEGIN
      INSERT INTO issue_activity(kind,issue_url) VALUES (
        CASE WHEN EXISTS(SELECT 1 FROM github_existing_issues WHERE root=NEW.root)
             THEN 'linked' ELSE 'filed' END,NEW.url
      );
    END;
    CREATE TRIGGER IF NOT EXISTS record_filed_issue AFTER UPDATE OF url ON github_intake
    WHEN OLD.url IS NULL AND NEW.url IS NOT NULL BEGIN
      INSERT INTO issue_activity(kind,issue_url) VALUES ('filed',NEW.url);
    END;
  `);
  if (jobsExist)
    db.exec(`
    CREATE TRIGGER IF NOT EXISTS record_delivery_progress
    AFTER UPDATE OF state,run_id ON implementation_jobs BEGIN
      INSERT INTO issue_activity(kind,issue_url)
      SELECT 'started',NEW.issue_url WHERE OLD.run_id IS NULL AND NEW.run_id IS NOT NULL;
      INSERT INTO issue_activity(kind,issue_url,pr_url)
      SELECT NEW.state,NEW.issue_url,NEW.pr_url
      WHERE NEW.state IN ('blocked','review-ready') AND OLD.state<>NEW.state;
    END;
  `);
  const jobByUrl = jobsExist
    ? db.prepare(
        "SELECT state, pr_url, reason FROM implementation_jobs WHERE issue_url=? COLLATE NOCASE ORDER BY rowid LIMIT 1",
      )
    : undefined;
  const issueByUrl = db.prepare(
    "SELECT * FROM github_intake WHERE url=? COLLATE NOCASE ORDER BY rowid LIMIT 1",
  );
  const issueByRoot = db.prepare("SELECT url FROM github_intake WHERE root=?");

  function issueLink(raw: string) {
    return typeof raw === "string" && raw.startsWith("https://") ? issueReference(repo, raw) : null;
  }
  function prLink(raw: string | null) {
    if (typeof raw !== "string") return null;
    const match = /^https:\/\/github\.com\/([^/]+\/[^/]+)\/pull\/([1-9]\d*)$/i.exec(raw);
    return match?.[1]?.toLowerCase() === repo.toLowerCase() ? raw : null;
  }
  function describe(url: string, issue: Issue | undefined, job: Job | undefined) {
    const readableIntake =
      !issue || ([0, 1].includes(issue.confirmed) && [0, 1].includes(issue.summary_sent));
    const state = job
      ? job.state
      : issue?.confirmed === 1 || issue?.summary_sent === 1
        ? "ready"
        : "clarifying";
    const pr = prLink(job?.pr_url ?? null);
    const reason = job?.reason;
    const needsReview =
      (!job && !readableIntake) ||
      !Object.hasOwn(states, state) ||
      (state === "review-ready" && !pr) ||
      (state === "blocked" && (typeof reason !== "string" || !reason.trim()));
    const details = [
      url + " · " + (needsReview ? "需檢查 (Needs review)" : states[state]),
      ...(pr ? [pr] : []),
      ...(state === "blocked" && typeof reason === "string" && !needsReview
        ? [
            reason
              .replace(/[\s\p{Cc}]+/gu, " ")
              .trim()
              .slice(0, 160),
          ]
        : []),
    ].join(" · ");
    return { state, needsReview, details };
  }
  function status(root: string, reference?: string) {
    const ref =
      reference === undefined
        ? issueLink(issueByRoot.get(root)?.url as string)
        : issueReference(repo, reference);
    if (!ref)
      return reference === undefined
        ? "請在已連結 Issue 的討論串查詢，或回「進度 #123」。"
        : "請提供設定的 GitHub repo 中的 Issue 編號或連結。";
    const job = jobByUrl?.get(ref.url) as Job | undefined;
    const issue = issueByUrl.get(ref.url) as Issue | undefined;
    return job || issue ? describe(ref.url, issue, job).details : ref.url + " · 尚未追蹤";
  }
  function list() {
    const urls = new Map<string, string>();
    const jobs = jobsExist
      ? db.prepare("SELECT issue_url AS url FROM implementation_jobs ORDER BY rowid").all()
      : [];
    for (const { url } of [
      ...jobs,
      ...db.prepare("SELECT url FROM github_intake WHERE url IS NOT NULL ORDER BY rowid").all(),
    ]) {
      const ref = issueLink(url as string);
      if (ref) urls.set(ref.number, ref.url);
    }
    const items = Array.from(urls.values(), (url) =>
      describe(
        url,
        issueByUrl.get(url) as Issue | undefined,
        jobByUrl?.get(url) as Job | undefined,
      ),
    ).filter((item) => item.state !== "review-ready" || item.needsReview);
    return [
      "目前工作清單（" + items.length + "）",
      ...(items.length ? items.slice(0, 20).map((item) => item.details) : ["目前沒有待處理項目。"]),
      ...(items.length > 20
        ? ["另有 " + (items.length - 20) + " 項。可用「進度 #123」查詢。"]
        : []),
    ].join("\n");
  }
  function report(cadence: Cadence, period: ReturnType<typeof reportPeriod>) {
    const events = db
      .prepare(
        "SELECT kind,issue_url,pr_url FROM issue_activity WHERE occurred_at>=? AND occurred_at<? ORDER BY id",
      )
      .all(period.start, period.end) as Activity[];
    const groups = Object.entries(eventNames).map(([kind, label]) => {
      const items = new Map<string, string>();
      for (const event of events) {
        if (event.kind !== kind) continue;
        const ref = issueLink(event.issue_url);
        if (!ref) continue;
        const pr = prLink(event.pr_url);
        items.set(ref.number, pr ? ref.url + " · " + pr : ref.url);
      }
      return [
        label + "（" + items.size + "）",
        ...[...items.values()].slice(0, 10),
        ...(items.size > 10 ? ["另有 " + (items.size - 10) + " 項。"] : []),
      ].join("\n");
    });
    const dates =
      cadence === "daily"
        ? dateLabel(period.start)
        : dateLabel(period.start) + " 至 " + dateLabel(period.end - 1);
    return [
      (cadence === "daily" ? "日報 " : "週報 ") + dates + "（香港時間）",
      ...groups,
      list(),
    ].join("\n\n");
  }
  function enableSchedule(now: number) {
    db.prepare(
      "INSERT INTO report_schedule SELECT ? WHERE NOT EXISTS (SELECT 1 FROM report_schedule)",
    ).run(now);
    return db.prepare("SELECT enabled_at FROM report_schedule").get()!.enabled_at as number;
  }
  return { status, list, report, enableSchedule };
}
