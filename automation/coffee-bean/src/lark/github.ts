import type { IntakeCard } from "./intake-cards.ts";
import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { Data, Effect } from "effect";
import type { createAttachments } from "./attachments.ts";
import { transaction } from "../shared/sqlite.ts";
import { run } from "../shared/process.ts";

export type Tracker = {
  repo: string;
  find: (marker: string) => string | null | Promise<string | null>;
  create: (title: string, body: string) => string | Promise<string>;
  read?: (number: string) => Promise<IssueSnapshot>;
  findComment?: (issueUrl: string, marker: string) => string | null | Promise<string | null>;
  comment?: (issueUrl: string, body: string) => string | Promise<string>;
};
export type IssueSnapshot = { title: string; body: string; open: boolean; labels?: string[] };

export function issueReference(repo: string, value: string) {
  const short = /^#([1-9]\d*)$/.exec(value);
  const full = /^https:\/\/github\.com\/([^/]+\/[^/]+)\/issues\/([1-9]\d*)$/i.exec(value);
  const number = short?.[1] ?? (full?.[1]?.toLowerCase() === repo.toLowerCase() ? full[2] : null);
  return number ? { number, url: "https://github.com/" + repo + "/issues/" + number } : null;
}
export type Receipt = {
  state: string;
  sentAt?: number | null;
  messageId?: string | null;
  [key: string]: unknown;
};
export type Send = (root: string, event: string, text: string, card?: IntakeCard) => Receipt | Promise<Receipt>;
export type Message = {
  id: string;
  author: { userId: string };
  raw: { createTime?: string | number; replyToMessageId?: string };
};
type TaskRow = {
  repo: string;
  title: string;
  request: string;
  accepted: string | null;
  confirmed: number;
  summary_sent: number;
  summary_sent_at: number | null;
  summary_message_id: string | null;
  summary_key: string | null;
  url: string | null;
  claimed: number;
  attachment_section: string | null;
};
type ExistingIssue = { root: string; source_text: string | null };
class GithubError extends Data.TaggedError("GithubError")<{ message: string; cause: unknown }> {}
const failure = (cause: unknown) => new GithubError({ message: (cause as Error).message, cause });

export function githubTracker(
  repo: string,
  { timeout = 60000 }: { timeout?: number } = {},
): Tracker {
  if (!/^[a-z\d][a-z\d-]*\/[a-z\d_.-]+$/i.test(repo)) {
    throw new Error("Expected GitHub owner/repo");
  }
  const gh = (args: string[]) => {
    const env: NodeJS.ProcessEnv = {
      GH_HOST: "github.com",
      GH_PROMPT_DISABLED: "1",
      GH_NO_UPDATE_NOTIFIER: "1",
    };
    for (const key of [
      "HOME",
      "PATH",
      "GH_CONFIG_DIR",
      "GH_TOKEN",
      "GITHUB_TOKEN",
      "XDG_CONFIG_HOME",
      "TMPDIR",
    ]) {
      if (process.env[key]) env[key] = process.env[key];
    }
    return run("gh", args, { env, timeout, maxBuffer: 4 * 1024 * 1024 }).pipe(
      Effect.map((value) => value.stdout.trim()),
      Effect.mapError((error) => {
        const code = (error.cause as { code?: string | number } | undefined)?.code ?? "unknown";
        return failure(new Error("GitHub CLI failed (" + code + ")."));
      }),
    );
  };
  function issueUrl(value: string) {
    const url = new URL(value);
    const parts = url.pathname.slice(1).split("/");
    if (
      url.origin !== "https://github.com" ||
      parts.length !== 4 ||
      parts.slice(0, 2).join("/").toLowerCase() !== repo.toLowerCase() ||
      parts[2] !== "issues" ||
      !/^[1-9]\d*$/.test(parts[3] ?? "")
    ) {
      throw new Error("Unexpected GitHub issue URL.");
    }
    return url.origin + url.pathname;
  }
  async function execute<A>(program: Effect.Effect<A, GithubError>): Promise<A> {
    const result = await Effect.runPromise(
      program.pipe(
        Effect.match({
          onFailure: (error) => ({ ok: false as const, error }),
          onSuccess: (value) => ({ ok: true as const, value }),
        }),
      ),
    );
    if (!result.ok) throw result.error.cause;
    return result.value;
  }
  function commentUrl(value: string, issue: string) {
    const url = new URL(value);
    if (url.origin + url.pathname !== issue || url.search || !/^#issuecomment-[0-9]+$/.test(url.hash)) throw new Error("Unexpected GitHub comment URL.");
    return url.href;
  }
  function commentTarget(value: string) {
    const issue = issueUrl(value);
    if (value !== issue) throw new Error("Unexpected GitHub issue URL.");
    return { issue, endpoint: `repos/${repo}/issues/${issue.split("/").at(-1)}/comments` };
  }
  return {
    repo,
    findComment(url, marker) {
      const { issue, endpoint } = commentTarget(url);
      const query = '.[] | select((.body // "") | contains(' + JSON.stringify(marker) + ')) | .html_url';
      return execute(Effect.gen(function* () {
        const output = yield* gh(["api", "--hostname", "github.com", "--paginate", endpoint, "--jq", query]);
        const urls = output ? output.split(/\r?\n/) : [];
        if (urls.length > 1) return yield* Effect.fail(failure(new Error("Multiple GitHub comments match this attachment.")));
        if (!urls.length) return null;
        return yield* Effect.try({ try: () => commentUrl(urls[0]!, issue), catch: failure });
      }));
    },
    comment(url, body) {
      const { issue, endpoint } = commentTarget(url);
      return execute(Effect.scoped(Effect.gen(function* () {
        const dir = yield* Effect.acquireRelease(Effect.tryPromise({ try: () => mkdtemp(join(tmpdir(), "coffee-bean-comment-")), catch: failure }), (path) => Effect.promise(() => rm(path, { recursive: true, force: true })));
        const file = join(dir, "body.md");
        yield* Effect.tryPromise({ try: () => writeFile(file, body, { mode: 0o600 }), catch: failure });
        const output = yield* gh(["api", "--hostname", "github.com", "-X", "POST", endpoint, "-F", "body=@" + file, "--jq", ".html_url"]);
        return yield* Effect.try({ try: () => commentUrl(output, issue), catch: failure });
      })));
    },
    read(number) {
      if (!/^[1-9]\d*$/.test(number)) throw new Error("Invalid GitHub issue number.");
      return execute(
        Effect.gen(function* () {
          const output = yield* gh([
            "api",
            "--hostname",
            "github.com",
            "repos/" + repo + "/issues/" + number,
          ]);
          const issue = JSON.parse(output);
          if (
            issue.pull_request ||
            issueUrl(issue.html_url).split("/").at(-1) !== number ||
            typeof issue.title !== "string" ||
            (issue.body != null && typeof issue.body !== "string") ||
            !["open", "closed"].includes(issue.state)
          )
            throw new Error("Invalid GitHub issue response.");
          if (issue.labels !== undefined && (!Array.isArray(issue.labels) || issue.labels.some((x: unknown) => !x || typeof x !== "object" || typeof (x as { name?: unknown }).name !== "string"))) throw new Error("Invalid GitHub issue labels.");
          return { title: issue.title, body: issue.body ?? "", open: issue.state === "open", ...(issue.labels === undefined ? {} : { labels: issue.labels.map((x: { name: string }) => x.name) }) };
        }),
      );
    },
    find(marker) {
      const query =
        '.[] | select(.pull_request == null and ((.body // "") | contains(' +
        JSON.stringify(marker) +
        "))) | .html_url";
      return execute(
        Effect.gen(function* () {
          const output = yield* gh([
            "api",
            "--hostname",
            "github.com",
            "--paginate",
            "repos/" + repo + "/issues?state=all&per_page=100",
            "--jq",
            query,
          ]);
          const urls = output ? output.split(/\r?\n/) : [];
          if (urls.length > 1)
            return yield* Effect.fail(
              failure(new Error("Multiple GitHub issues match this request.")),
            );
          if (!urls.length) return null;
          return yield* Effect.try({ try: () => issueUrl(urls[0]!), catch: failure });
        }),
      );
    },
    create(title, body) {
      return execute(
        Effect.scoped(
          Effect.gen(function* () {
            const dir = yield* Effect.acquireRelease(
              Effect.tryPromise({
                try: () => mkdtemp(join(tmpdir(), "coffee-bean-issue-")),
                catch: failure,
              }),
              (path) => Effect.promise(() => rm(path, { recursive: true, force: true })),
            );
            const file = join(dir, "body.md");
            yield* Effect.tryPromise({
              try: () => writeFile(file, body, { mode: 0o600 }),
              catch: failure,
            });
            const output = yield* gh([
              "issue",
              "create",
              "--repo",
              "github.com/" + repo,
              "--title",
              title,
              "--body-file",
              file,
            ]);
            return yield* Effect.try({ try: () => issueUrl(output), catch: failure });
          }),
        ),
      );
    },
  };
}

const attachmentMarker = (namespace: string, root: string, part: number) =>
  `<!-- coffee-bean-attachment ${createHash("sha256").update(JSON.stringify([namespace, root, part])).digest("hex")} -->`;
// oxlint-disable-next-line no-control-regex -- control characters in a file name are replaced
const escapeName = (name: string) => name.replace(/[\x00-\x1f\x7f<>]/g, "_").replace(/[\\`*_{}[\]()#+.!|~-]/g, "\\$&");
function fenceFor(text: string) {
  const longest = (text.match(/`+/g) ?? []).reduce((max, run) => Math.max(max, run.length), 0);
  return "`".repeat(Math.max(3, longest + 1));
}
function fenced(name: string, text: string, suffix = "", fence = fenceFor(text)) {
  return `### ${escapeName(name)}${suffix}\n\n${fence}\n${text}\n${fence}`;
}
function safeSlice(text: string, limit: number) {
  let end = Math.min(limit, text.length);
  if (end < text.length && /[\uD800-\uDBFF]/.test(text[end - 1]!) && /[\uDC00-\uDFFF]/.test(text[end]!)) end--;
  return text.slice(0, end);
}

function humanSize(size: number | null) {
  if (size == null) return "unknown size";
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KiB`;
  return `${(size / (1024 * 1024)).toFixed(1)} MiB`;
}
export function renderAttachments(data: ReturnType<ReturnType<typeof createAttachments>["render"]>, namespace: string, root: string, baseLength: number) {
  if (!data.index.length) return { section: "", comments: [] as string[] };
  const budget = 60_000;
  const markerLength = attachmentMarker(namespace, root, 0).length;
  const pieceLimit = budget - markerLength - 2;
  const indexLines = data.index.map((item) => {
    const path = item.path ?? "not kept";
    const ticks = "`".repeat(Math.max(1, ...((path.match(/`+/g) ?? []).map((x) => x.length + 1))));
    const line = (name: string) => {
      const status = item.status.startsWith(item.name + " ") ? escapeName(name) + item.status.slice(item.name.length) : item.status;
      return `- ${escapeName(name)} — ${item.type}, ${humanSize(item.size)}, ${status}, host path: ${ticks}${path}${ticks}`;
    };
    if (line(item.name).length <= pieceLimit) return line(item.name);
    let low = 0, high = item.name.length;
    while (low < high) {
      const mid = Math.ceil((low + high) / 2);
      if (line(safeSlice(item.name, mid) + "…").length <= pieceLimit) low = mid; else high = mid - 1;
    }
    return line(safeSlice(item.name, low) + "…");
  });
  const index = indexLines.join("\n");
  const blocks = data.texts.map(({ name, text }) => fenced(name, text));
  const inline = [index, ...blocks].join("\n\n");
  if (baseLength + "## Attachments\n\n".length + inline.length + 2 <= budget) return { section: inline, comments: [] as string[] };
  const textPointer = `Full text of ${data.texts.length} attachments is in the comments below.`;
  const indexInBody = baseLength + "## Attachments\n\n".length + index.length + 2 + textPointer.length + 2 <= budget;
  const section = indexInBody ? `${index}\n\n${textPointer}` : `Attachment list (${data.index.length} files) and full text (${data.texts.length} attachments) are in the comments below.`;
  const pieces: string[] = indexInBody ? [] : indexLines;
  for (const { name, text } of data.texts) {
    const headingName = name.length > 1000 ? safeSlice(name, 999) + "…" : name;
    let fence = fenceFor(text);
    // If backticks alone consume the budget, use a tilde fence; if both runs
    // are enormous, bound each chunk and choose its own safe fence.
    if (2 * fence.length + 2500 >= pieceLimit) {
      const longestTilde = (text.match(/~+/g) ?? []).reduce((max, run) => Math.max(max, run.length), 0);
      fence = "~".repeat(Math.max(3, longestTilde + 1));
    }
    const perChunkFence = 2 * fence.length + 2500 >= pieceLimit;
    const full = perChunkFence ? "" : fenced(headingName, text, "", fence);
    if (full && full.length <= pieceLimit) { pieces.push(full); continue; }
    const digits = String(text.length + 1).length;
    const headingLength = `### ${escapeName(headingName)} (part ${"9".repeat(digits)}/${"9".repeat(digits)})\n\n`.length;
    const chunkSize = perChunkFence ? 10_000 : pieceLimit - headingLength - 2 * fence.length - 2;
    const chunks: string[] = [];
    for (let start = 0; start < text.length;) {
      const chunk = safeSlice(text.slice(start), chunkSize);
      chunks.push(chunk); start += chunk.length;
    }
    for (const [i, chunk] of chunks.entries()) {
      const chunkFence = perChunkFence ? fenceFor(chunk) : fence;
      pieces.push(fenced(headingName, chunk, ` (part ${i + 1}/${chunks.length})`, chunkFence));
    }
  }
  const comments: string[] = [];
  let current = "";
  for (const piece of pieces) {
    const marker = attachmentMarker(namespace, root, comments.length);
    const next = current ? current + "\n\n" + piece : piece;
    if (next.length + 2 + marker.length > budget) {
      if (current) comments.push(current + "\n\n" + marker);
      current = piece;
    } else current = next;
  }
  if (current) comments.push(current + "\n\n" + attachmentMarker(namespace, root, comments.length));
  return { section, comments };
}

export const isIssueConfirmation = (text: string) =>
  /^確認\s*[,，、]?\s*只建\s*issue[.。!！]?$/iu.test(text);

export function createIssueFlow(
  db: DatabaseSync,
  send: Send,
  tracker: Tracker | undefined,
  requester: string | undefined,
  namespace: string,
  attachments?: ReturnType<typeof createAttachments>,
  now: () => number = Date.now,
) {
  db.exec(
    `CREATE TABLE IF NOT EXISTS github_intake (
    root TEXT PRIMARY KEY, repo TEXT NOT NULL, title TEXT NOT NULL, request TEXT NOT NULL,
    accepted TEXT, accepted_at INTEGER NOT NULL DEFAULT 0, summary_key TEXT, ` +
      `summary_sent INTEGER NOT NULL DEFAULT 0,
    confirmed INTEGER NOT NULL DEFAULT 0, claimed INTEGER NOT NULL DEFAULT 0, url TEXT);
    CREATE TABLE IF NOT EXISTS github_existing_issues (
    root TEXT PRIMARY KEY, url TEXT NOT NULL COLLATE NOCASE UNIQUE, source_text TEXT);
    CREATE INDEX IF NOT EXISTS github_intake_by_url ON github_intake(url COLLATE NOCASE);
    CREATE TABLE IF NOT EXISTS github_attachment_comments(root TEXT NOT NULL, part INTEGER NOT NULL, body TEXT NOT NULL, claimed INTEGER NOT NULL DEFAULT 0, url TEXT, PRIMARY KEY(root,part));
    CREATE TABLE IF NOT EXISTS github_early_confirmations (
    root TEXT NOT NULL, message_id TEXT NOT NULL, PRIMARY KEY(root,message_id));`,
  );
  if (
    !db
      .prepare("PRAGMA table_info(github_intake)")
      .all()
      .some((column) => column.name === "summary_sent_at")
  ) {
    db.exec("ALTER TABLE github_intake ADD COLUMN summary_sent_at INTEGER");
  }
  if (
    !db
      .prepare("PRAGMA table_info(github_intake)")
      .all()
      .some((column) => column.name === "summary_message_id")
  ) {
    db.exec("ALTER TABLE github_intake ADD COLUMN summary_message_id TEXT");
  }
  if (!db.prepare("PRAGMA table_info(github_intake)").all().some((column) => column.name === "attachment_section")) db.exec("ALTER TABLE github_intake ADD COLUMN attachment_section TEXT");
  if (!db.prepare("PRAGMA table_info(github_attachment_comments)").all().some((column) => column.name === "claimed_at")) db.exec("ALTER TABLE github_attachment_comments ADD COLUMN claimed_at INTEGER");
  const row = (root: string) =>
    db.prepare("SELECT * FROM github_intake WHERE root=?").get(root) as TaskRow | undefined;
  const existing = (root: string) =>
    Boolean(db.prepare("SELECT 1 FROM github_existing_issues WHERE root=?").get(root));
  function findRoot(url: string) {
    const match = db
      .prepare("SELECT root FROM github_intake WHERE url=? COLLATE NOCASE ORDER BY rowid LIMIT 1")
      .get(url) as { root: string } | undefined;
    return match?.root;
  }
  function existingClaim(url: string) {
    return db.prepare("SELECT root,source_text FROM github_existing_issues WHERE url=?").get(url) as
      | ExistingIssue
      | undefined;
  }
  function claimExisting(root: string, url: string, sourceText: string | null = null) {
    db.prepare(
      "INSERT OR IGNORE INTO github_existing_issues(root,url,source_text) VALUES(?,?,?)",
    ).run(root, url, sourceText);
    return existingClaim(url)!;
  }
  function setSnapshot(root: string, url: string, snapshot: IssueSnapshot) {
    const request = [snapshot.title, snapshot.body].join("\n\n");
    const saved = row(root);
    if (saved?.request === request && saved.title === snapshot.title) return false;
    db.exec("BEGIN");
    try {
      db.prepare(`INSERT INTO github_intake(root,repo,title,request,url) VALUES(?,?,?,?,?)
        ON CONFLICT(root) DO UPDATE SET title=excluded.title,request=excluded.request,accepted=NULL,
        accepted_at=0,summary_key=NULL,summary_sent=0,summary_sent_at=NULL,summary_message_id=NULL,
        confirmed=0`).run(root, tracker!.repo, snapshot.title, request, url);
      db.prepare("DELETE FROM grill_turns WHERE root=?").run(root);
      db.prepare("UPDATE grill_threads SET request=? WHERE root=?").run(request, root);
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
    return true;
  }
  const enabledFor = (user: string) => Boolean(tracker && requester && user === requester);
  function begin(root: string, title: string, request: string) {
    db.prepare("INSERT OR IGNORE INTO github_intake(root,repo,title,request) VALUES(?,?,?,?)").run(
      root,
      tracker!.repo,
      title,
      request,
    );
    if (row(root)!.repo !== tracker!.repo) {
      throw new Error("Target repository has changed.");
    }
  }
  const operation = <A>(f: () => A | Promise<A>) =>
    Effect.tryPromise({ try: async () => f(), catch: failure });
  const execute = async <A>(program: Effect.Effect<A, GithubError>): Promise<A> => {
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
  function issueBody(root: string, task: TaskRow) {
    const hash = createHash("sha256")
      .update(JSON.stringify([namespace, root, task.repo]))
      .digest("hex");
    const marker = "<!-- coffee-bean-intake " + hash + " -->";
    return {
      marker,
      body: [task.request, "", "## Acceptance", "", task.accepted, "", ...(task.attachment_section ? ["## Attachments", "", task.attachment_section, ""] : []), marker].join("\n"),
    };
  }
  function matchesFiled(root: string, snapshot: IssueSnapshot) {
    const task = row(root);
    return Boolean(
      task &&
        snapshot.title === task.title &&
        snapshot.body.trim() === issueBody(root, task).body.trim(),
    );
  }
  function publish(root: string, event: string) {
    return Effect.gen(function* () {
      let task = row(root);
      if (!task?.confirmed || !task.accepted || task.repo !== tracker!.repo) {
        throw new Error("Missing confirmed brief for this repository.");
      }
      if (!task.url && !task.claimed && attachments) {
        yield* operation(() => attachments.settle(root));
        const base = issueBody(root, { ...task, attachment_section: null }).body;
        const rendered = renderAttachments(attachments.render(root), namespace, root, base.length);
        yield* transaction(db, Effect.sync(() => {
          const updated = db.prepare("UPDATE github_intake SET attachment_section=? WHERE root=? AND claimed=0 AND url IS NULL").run(rendered.section, root);
          if (updated.changes) {
            db.prepare("DELETE FROM github_attachment_comments WHERE root=?").run(root);
            for (const [part, body] of rendered.comments.entries()) db.prepare("INSERT INTO github_attachment_comments(root,part,body) VALUES(?,?,?)").run(root, part, body);
          }
        })).pipe(Effect.mapError((error) => failure(error.cause)));
        task = row(root)!;
      }
      const { marker, body } = issueBody(root, task);
      let url = task.url;
      if (!url) {
        url = yield* operation(() => tracker!.find(marker));
        if (!url) {
          const claim = db
            .prepare(
              "UPDATE github_intake SET claimed=1 WHERE root=? AND claimed=0 AND url IS NULL",
            )
            .run(root);
          if (!claim.changes) {
            url = row(root)!.url || (yield* operation(() => tracker!.find(marker)));
            if (!url) return { state: "pending", url: null };
          } else {
            const created = yield* operation(() => tracker!.create(task.title, body)).pipe(
              Effect.match({
                onFailure: (error) => ({ ok: false as const, error }),
                onSuccess: (value) => ({ ok: true as const, value }),
              }),
            );
            if (created.ok) {
              url = created.value;
            } else {
              url = yield* operation(() => tracker!.find(marker));
              if (!url) return yield* Effect.fail(created.error);
            }
          }
        }
        db.prepare("UPDATE github_intake SET url=? WHERE root=?").run(url, root);
      }
      const comments = db.prepare("SELECT part,body,claimed,url FROM github_attachment_comments WHERE root=? ORDER BY part").all(root) as Array<{ part: number; body: string; claimed: number; url: string | null }>;
      if (comments.length && (!tracker!.findComment || !tracker!.comment)) return yield* Effect.fail(failure(new Error("GitHub comment operations unavailable.")));
      for (const comment of comments) {
        if (comment.url) continue;
        const commentMarker = attachmentMarker(namespace, root, comment.part);
        let found = yield* operation(() => tracker!.findComment!(url!, commentMarker));
        if (!found) {
          const time = now();
          const claim = db.prepare("UPDATE github_attachment_comments SET claimed=1,claimed_at=? WHERE root=? AND part=? AND url IS NULL AND (claimed=0 OR claimed_at IS NULL OR claimed_at<=?)").run(time, root, comment.part, time - 60_000);
          if (!claim.changes) return yield* Effect.fail(failure(new Error("GitHub comment is pending reconciliation.")));
          const posted = yield* operation(() => tracker!.comment!(url!, comment.body)).pipe(Effect.match({ onFailure: (error) => ({ ok: false as const, error }), onSuccess: (value) => ({ ok: true as const, value }) }));
          if (posted.ok) found = posted.value;
          else {
            found = yield* operation(() => tracker!.findComment!(url!, commentMarker));
            if (!found) return yield* Effect.fail(posted.error);
          }
        }
        db.prepare("UPDATE github_attachment_comments SET url=? WHERE root=? AND part=?").run(found, root, comment.part);
      }
      const receipt = yield* operation(() =>
        send(root, "github-link-" + event, "GitHub Issue 已建立：" + url),
      );
      return { ...receipt, url };
    }).pipe(Effect.catchDefect((cause) => Effect.fail(failure(cause))));
  }
  function answerProgram(root: string, msg: Message, text: string) {
    return Effect.gen(function* () {
      const task = row(root);
      if (!task || !enabledFor(msg.author.userId) || task.repo !== tracker!.repo) {
        return;
      }
      if (existing(root) && isIssueConfirmation(text)) {
        return yield* operation(() =>
          send(
            root,
            "existing-already-linked-" + msg.id,
            "此討論串已連結 GitHub Issue。請回「確認需求」儲存摘要，或回「開始實作」。",
          ),
        );
      }
      if (isIssueConfirmation(text)) {
        const early = db
          .prepare("SELECT 1 FROM github_early_confirmations WHERE root=? AND message_id=?")
          .get(root, msg.id);
        if (
          early ||
          (!task.confirmed &&
            (!task.summary_sent ||
              !Number.isFinite(Number(msg.raw.createTime)) ||
              !msg.raw.createTime ||
              !task.summary_sent_at ||
              Number(msg.raw.createTime) <= task.summary_sent_at))
        ) {
          db.prepare("INSERT OR IGNORE INTO github_early_confirmations VALUES(?,?)").run(
            root,
            msg.id,
          );
          if (task.summary_sent && !task.summary_sent_at) {
            return yield* operation(() =>
              send(
                root,
                "github-time-missing-" + msg.id,
                "無法核對先前摘要的發送時間。請重新回覆驗收條件；收到新的摘要後，再回「確認，只建 Issue」。",
              ),
            );
          }
          return yield* operation(() =>
            send(
              root,
              "github-missing-" + msg.id,
              "請先告訴我你希望看到什麼結果，再核對我貼出的 GitHub Issue 摘要。",
            ),
          );
        }
        if (!task.confirmed && !task.summary_message_id) {
          db.prepare("INSERT OR IGNORE INTO github_early_confirmations VALUES(?,?)").run(
            root,
            msg.id,
          );
          return yield* operation(() =>
            send(
              root,
              "github-summary-id-missing-" + msg.id,
              "無法核對先前摘要的訊息。請重新回覆驗收條件，收到新的摘要後再確認。",
            ),
          );
        }
        const parent = msg.raw.replyToMessageId;
        if (!task.confirmed && parent && parent !== root && parent !== task.summary_message_id) {
          db.prepare("INSERT OR IGNORE INTO github_early_confirmations VALUES(?,?)").run(
            root,
            msg.id,
          );
          return yield* operation(() =>
            send(
              root,
              "github-wrong-parent-" + msg.id,
              "這則確認引用的不是最新摘要。請直接回覆最新摘要，或在原討論串不引用其他訊息回「確認，只建 Issue」。",
            ),
          );
        }
        db.prepare("UPDATE github_intake SET confirmed=1 WHERE root=?").run(root);
        const publication = yield* publish(root, msg.id).pipe(
          Effect.match({
            onFailure: (error) => ({ ok: false as const, error }),
            onSuccess: (value) => ({ ok: true as const, value }),
          }),
        );
        if (!publication.ok) {
          yield* operation(() =>
            send(
              root,
              "github-unverified-" + msg.id,
              "暫時無法核對 GitHub Issue 連結。再次確認時，我會先查找這筆需求。",
            ),
          );
          return yield* Effect.fail(publication.error);
        }
        const result = publication.value;
        if (result.state === "pending" && !result.url) {
          yield* operation(() =>
            send(
              root,
              "github-pending-" + msg.id,
              "GitHub 開單結果待核對。再次確認會找回同一張 Issue。",
            ),
          );
        }
        return result;
      }
      return yield* summarizeProgram(root, msg, text);
    });
  }
  // Only a requester message reaches the confirmation branch. A generated brief
  // always goes through this presentation step, even if it contains command text.
  function summarizeProgram(root: string, msg: Message, text: string) {
    return Effect.gen(function* () {
      const task = row(root);
      const linked = existing(root);
      if (
        !task ||
        (task.confirmed && !linked) ||
        !enabledFor(msg.author.userId) ||
        task.repo !== tracker!.repo
      )
        return;
      const key = "github-summary-" + msg.id;
      const stamp = Number(msg.raw.createTime);
      if (!Number.isFinite(stamp)) return;
      db.prepare(
        "UPDATE github_intake SET accepted=?,accepted_at=?,summary_key=?,s" +
          "ummary_sent=0,summary_sent_at=NULL,summary_message_id=NULL,confirmed=0 WHERE " +
          "root=? AND (confirmed=0 OR ?) AND (summary_key IS NULL OR accepted_at<? " +
          "OR (accepted_at=? AND summary_key<?))",
      ).run(text, stamp, key, root, Number(linked), stamp, stamp, key);
      if (row(root)!.summary_key !== key) return;
      const receipt = yield* operation(() =>
        send(
          root,
          key,
          linked
            ? "GitHub Issue：" +
                task.url +
                "\n需求摘要：\n" +
                text +
                "\n請在這裡 @我 回「確認需求」儲存摘要，或回「開始實作」。"
            : "準備在 " +
                tracker!.repo +
                " 建立 GitHub Issue。\n需求：" +
                task.request +
                "\n驗收條件：" +
                text +
                "\n如果正確，請在這裡 @我 回「確認，只建 Issue」。要修改就直接回覆新的驗收條件。",
          { kind: linked ? "linked" : "github", turn: msg.id, brief: linked ? task.url + "\n" + text : text },
        ),
      );
      if (receipt.state === "sent") {
        db.prepare(
          "UPDATE github_intake SET summary_sent=1,summary_sent_at=?,summary" +
            "_message_id=? WHERE root=? AND summary_key=? AND confirmed=0",
        ).run(receipt.sentAt!, receipt.messageId!, root, key);
      }
    });
  }
  function invalidateSummary(root: string) {
    db.prepare(
      "UPDATE github_intake SET summary_sent=0,summary_sent_at=NULL," +
        "summary_message_id=NULL,confirmed=0 WHERE root=? AND (confirmed=0 OR ?)",
    ).run(root, Number(existing(root)));
  }
  function confirmExisting(root: string, msg: Message) {
    const task = row(root);
    const parent = msg.raw.replyToMessageId;
    const stamp = Number(msg.raw.createTime);
    if (
      !existing(root) ||
      !task ||
      !enabledFor(msg.author.userId) ||
      !task.accepted ||
      !task.summary_sent_at ||
      !task.summary_message_id ||
      !Number.isSafeInteger(stamp) ||
      stamp <= task.summary_sent_at ||
      (parent && parent !== root && parent !== task.summary_message_id)
    )
      return false;
    db.prepare("UPDATE github_intake SET confirmed=1 WHERE root=?").run(root);
    return true;
  }
  return {
    begin,
    answer: (root: string, msg: Message, text: string) => execute(answerProgram(root, msg, text)),
    summarize: (root: string, msg: Message, text: string) =>
      execute(summarizeProgram(root, msg, text)),
    invalidateSummary,
    row,
    enabledFor,
    existing,
    findRoot,
    existingClaim,
    claimExisting,
    setSnapshot,
    confirmExisting,
    matchesFiled,
  };
}
