import type { Plugin, PluginManifest } from "@caffeine/plugin-contract";
import { confirmProduct, uncertain, type ProductClient } from "./product-action.ts";
import { createCards, type Click, type IntakeCard } from "./intake-cards.ts";
import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { Clock, Duration, Effect, Exit, Fiber, Schedule, Scope } from "effect";
import { openDatabase } from "@caffeine/core/shared/sqlite";
import { larkRequest } from "./http.ts";
import type { Grill } from "./grill-flow.ts";
import type { SpoolAck, SpoolDisposition } from "./spool-channel.ts";
import { board } from "@vercel/board";
import { local } from "@vercel/board/backend-local";
import { Chat } from "chat";
import { createMemoryState } from "@chat-adapter/state-memory";
import { createLarkAdapter } from "@larksuite/vercel-chat-adapter";
import { createLarkChannel, type CardActionEvent } from "@larksuite/channel";
import { createAttachments } from "./attachments.ts";
import { createIntake } from "./intake.ts";
import { createIssueFlow, previousIssueLink } from "./github.ts";
import { isCombinedConfirmation, isStartDelivery, issueReference, type Tracker } from "@caffeine/messaging/github";
import { createDeliveryQueue } from "@caffeine/messaging/delivery-queue";
import { createDeliveryBackend } from "@caffeine/messaging/host-delivery";
import { createProgress, reportPeriod } from "./progress.ts";
import { groupDirectory } from "./state-paths.ts";
import { createPluginFlow } from "@caffeine/messaging/flow";
import { deliveryReplies, previousDeliveryNotice, rateLimitRetryAt } from "@caffeine/messaging/outbound";
import type { ChatTransport, DeliveryBackend, PluginSettings, TicketTracker } from "@caffeine/messaging/contracts";

type BridgeOptions = {
  appId?: string | undefined;
  appSecret?: string | undefined;
  chatId?: string | undefined;
  stateDir?: string | undefined;
  request?: ((request: Request) => Promise<Response>) | undefined;
  channelFactory?:
    | NonNullable<Parameters<typeof createLarkAdapter>[0]>["channelFactory"]
    | undefined;
  onDisposition?: ((messageId: string, disposition: SpoolAck) => void) | undefined;
  tracker?: Tracker | undefined;
  githubRequester?: string | undefined;
  grill?: Grill | undefined;
  cards?: boolean;
  products?: ProductClient | undefined;
  download?: Parameters<typeof createAttachments>[0]["download"] | undefined;
  deliveryStateDir?: string | undefined;
  deliveryBase?: string | undefined;
  deliveryBackend?: DeliveryBackend | undefined;
  reportsEnabled?: boolean | undefined;
  now?: (() => number) | undefined;
  plugin?: { settings: PluginSettings; tracker: TicketTracker } | undefined;
};

type Incoming = {
  id: string;
  text: string;
  author: { userId: string; isMe: boolean };
  raw: {
    chatType: string;
    rawContentType: string;
    resources?: Array<{ type: string; fileKey: string; fileName?: string }> | undefined;
    content?: string | undefined;
    senderIsBot?: boolean | undefined;
    senderType?: string | undefined;
    mentionedBot?: boolean | undefined;
    createTime?: string | number;
    replyToMessageId?: string;
  };
};
type DeliveryRow = {
  body_hash: string;
  retry_at: number;
  rate_retries: number;
  claimed: number;
  receipt: string | null;
  sent_at: number | null;
  body: string | null;
};

const digest = (...fields: unknown[]) =>
  createHash("sha256").update(JSON.stringify(fields)).digest("hex");
// Lark rejected these sends for parameters, group access, bot availability, or rate limits.
const rejectedGroupSends = new Set([230001, 230002, 230006, 230013, 230020, 230035]);

function classifyReadCommand(text: string) {
  if (/^(?:work list|工作清單)$/iu.test(text)) return { kind: "list" as const };
  if (/^(?:daily report|日報)$/iu.test(text)) return { kind: "report" as const, cadence: "daily" as const };
  if (/^(?:weekly report|週報)$/iu.test(text)) return { kind: "report" as const, cadence: "weekly" as const };
  const query = /^(?:status|進度)(?:\s+(.+))?$/iu.exec(text);
  return query ? { kind: "status" as const, query: query[1] } : undefined;
}

type ReadCommandInput = Pick<Incoming["raw"], "rawContentType" | "mentionedBot"> & { content: string };

export function readCommandInput({ content, rawContentType, mentionedBot }: ReadCommandInput) {
  const text = rawContentType === "post" ? content
    .replace(/!\[image\]\([^)]*\)/g, "[Image]")
    .replace(/<file\s+key="[^"]*"(?:\s+name="([^"]*)")?\s*\/>/g, (_match, name: string | undefined) =>
      name ? `[Attachment: ${name}]` : "[Attachment]",
    ) : content;
  const command = mentionedBot && (rawContentType === "text" || rawContentType === "post")
    ? classifyReadCommand(text.trim().normalize("NFKC")) : undefined;
  return { text, command };
}

export const larkManifest = {
  id: "lark",
  version: "1.0.0",
  apiVersion: 1,
  capabilities: ["messaging"],
} as const satisfies PluginManifest;

export function createLarkPlugin(send: ChatTransport["send"]) {
  return {
    manifest: larkManifest,
    implementations: { messaging: { send } },
  } satisfies Plugin<typeof larkManifest>;
}

export function openBridge({
  appId,
  appSecret,
  chatId,
  stateDir,
  request = fetch,
  channelFactory,
  onDisposition,
  tracker,
  githubRequester,
  grill,
  cards: enableCards,
  products,
  download,
  deliveryStateDir,
  deliveryBase,
  deliveryBackend,
  reportsEnabled,
  now = Date.now,
  plugin,
}: BridgeOptions) {
  if (![appId, appSecret, chatId, stateDir].every((v) => typeof v === "string" && v.trim()))
    throw new Error("Missing Lark pilot settings.");
  const dir = groupDirectory(stateDir!, appId!, chatId!);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const scope = Scope.makeUnsafe();
  try {
    const opened = Effect.runSync(
      openDatabase(join(dir, "receipts.sqlite")).pipe(
        Scope.provide(scope),
        Effect.match({
          onFailure: (error) => ({ ok: false as const, error }),
          onSuccess: (value) => ({ ok: true as const, value }),
        }),
      ),
    );
    if (!opened.ok) throw opened.error.cause;
    const db = opened.value;
    db.exec(
      `PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS threads(root TEXT PRIMARY KEY, board_id TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS reply_receipts(message_id TEXT PRIMARY KEY);
      CREATE TABLE IF NOT EXISTS implementation_events(id TEXT PRIMARY KEY);
      CREATE TABLE IF NOT EXISTS deliveries(id TEXT PRIMARY KEY, body_hash TEXT NOT NULL, ` +
        `claimed INTEGER NOT NULL DEFAULT 0, receipt TEXT);`,
    );
    if (onDisposition) {
      db.exec(`CREATE TABLE IF NOT EXISTS spool_dispositions(
        message_id TEXT PRIMARY KEY, state TEXT, attempts INTEGER NOT NULL DEFAULT 0, at INTEGER NOT NULL,
        first_claim_at INTEGER, waiting_for_root INTEGER NOT NULL DEFAULT 0)`);
      const columns = db.prepare("PRAGMA table_info(spool_dispositions)").all();
      if (columns.find((column) => column.name === "state")?.notnull) {
        const firstClaim = columns.some((column) => column.name === "first_claim_at") ? "first_claim_at" : "NULL";
        db.exec("BEGIN IMMEDIATE");
        try {
          db.exec(`CREATE TABLE spool_dispositions_u11b(
            message_id TEXT PRIMARY KEY, state TEXT, attempts INTEGER NOT NULL DEFAULT 0, at INTEGER NOT NULL,
            first_claim_at INTEGER, waiting_for_root INTEGER NOT NULL DEFAULT 0);
            INSERT INTO spool_dispositions_u11b(message_id,state,attempts,at,first_claim_at)
              SELECT message_id,state,attempts,at,${firstClaim} FROM spool_dispositions;
            DROP TABLE spool_dispositions;
            ALTER TABLE spool_dispositions_u11b RENAME TO spool_dispositions;`);
          db.exec("COMMIT");
        } catch (error) { db.exec("ROLLBACK"); throw error; }
      } else {
        if (!columns.some((column) => column.name === "first_claim_at")) db.exec("ALTER TABLE spool_dispositions ADD COLUMN first_claim_at INTEGER");
        if (!columns.some((column) => column.name === "waiting_for_root")) db.exec("ALTER TABLE spool_dispositions ADD COLUMN waiting_for_root INTEGER NOT NULL DEFAULT 0");
      }
    }
    const readDisposition = (id: string) => db.prepare("SELECT state, attempts, first_claim_at, waiting_for_root FROM spool_dispositions WHERE message_id=?").get(id) as { state: string | null; attempts: number; first_claim_at: number | null; waiting_for_root: number } | undefined;
    const claimDisposition = (id: string) => {
      const stamp = now();
      db.prepare(`INSERT INTO spool_dispositions(message_id,state,attempts,at,first_claim_at) VALUES(?,NULL,0,?,?)
        ON CONFLICT(message_id) DO UPDATE SET first_claim_at=COALESCE(spool_dispositions.first_claim_at, excluded.first_claim_at)
        WHERE spool_dispositions.state IS NULL`).run(id, stamp, stamp);
      return readDisposition(id);
    };
    const waitDisposition = (id: string) => {
      const stamp = now();
      db.prepare(`INSERT INTO spool_dispositions(message_id,state,attempts,at,first_claim_at,waiting_for_root) VALUES(?,NULL,0,?,?,1)
        ON CONFLICT(message_id) DO UPDATE SET first_claim_at=COALESCE(spool_dispositions.first_claim_at, excluded.first_claim_at), waiting_for_root=1`).run(id, stamp, stamp);
      return readDisposition(id);
    };
    const recordDisposition = (id: string, state: SpoolDisposition) => {
      db.prepare(`INSERT INTO spool_dispositions(message_id,state,attempts,at) VALUES(?,?,?,?)
        ON CONFLICT(message_id) DO UPDATE SET state=excluded.state,
        attempts=spool_dispositions.attempts+excluded.attempts, at=excluded.at, waiting_for_root=0`).run(id, state, state === "failed" ? 1 : 0, now());
      return readDisposition(id);
    };
    const discardClaim = (id: string) => { db.prepare("DELETE FROM spool_dispositions WHERE message_id=? AND state IS NULL").run(id); };
    const deliveryColumns = db.prepare("PRAGMA table_info(deliveries)").all();
    if (!deliveryColumns.some((column) => column.name === "sent_at")) {
      db.exec("ALTER TABLE deliveries ADD COLUMN sent_at INTEGER");
    }
    if (!deliveryColumns.some((column) => column.name === "body")) {
      db.exec("ALTER TABLE deliveries ADD COLUMN body TEXT");
    }
    if (!deliveryColumns.some((column) => column.name === "retry_at"))
      db.exec("ALTER TABLE deliveries ADD COLUMN retry_at INTEGER NOT NULL DEFAULT 0");
    if (!deliveryColumns.some((column) => column.name === "rate_retries"))
      db.exec("ALTER TABLE deliveries ADD COLUMN rate_retries INTEGER NOT NULL DEFAULT 0");
    const backend = local({ dir: join(dir, "board") });
    const team = board({ backend });
    const cards = !plugin && enableCards && grill ? createCards(db, chatId!, now) : undefined;
    function handleCardAction(evt: CardActionEvent) {
      // Keep a contended database from exhausting Lark's three-second deadline.
      try {
        db.exec("PRAGMA busy_timeout=200");
        return cards!.accept(evt, scheduleClick);
      } catch {
        console.error("Could not record Lark card action:", evt.messageId);
        return { toast: { type: "error" as const, content: "I couldn’t process this. Mention me in the thread with your answer." } };
      } finally {
        db.exec("PRAGMA busy_timeout=5000");
      }
    }
    function clickCard(evt: CardActionEvent): SpoolAck {
      if (!cards || evt.chatId !== chatId) return "skipped";
      try {
        const result = handleCardAction(evt);
        return result.toast?.type === "success" ? "ingested" : result.toast?.type === "warning" ? "skipped" : "failed";
      } catch { return "failed"; }
    }
    const adapter = createLarkAdapter({
      appId: appId!,
      appSecret: appSecret!,
      domain: "lark",
      userName: "Caffeine",
      channelFactory: (opts) => {
        const channel = (channelFactory ?? createLarkChannel)({
          ...opts, policy: { ...opts.policy, requireMention: false, groupAllowlist: [chatId!] },
        });
        if (cards) {
          // The adapter normally fetches the parent over HTTP before dispatching
          // actions. Bind the native handler before the socket connects instead:
          // our receipt already identifies the root and we can respond immediately.
          const connect = channel.connect.bind(channel);
          channel.connect = async () => {
            channel.on("cardAction", handleCardAction);
            const recovered = cards.pending();
            await connect();
            for (const click of recovered) scheduleClick(click);
          };
        }
        return channel;
      },
    });
    const chat = new Chat({
      userName: "Caffeine",
      // Queue every requester edit in ingest, including those sent while Pi is answering.
      concurrency: "concurrent",
      adapters: { lark: adapter },
      state: createMemoryState(),
      logger: "error",
    });
    const lookup = (root: string) =>
      (
        db.prepare("SELECT board_id FROM threads WHERE root=?").get(root) as
          | { board_id: string }
          | undefined
      )?.board_id;
    const attachments = createAttachments({ db, dir, send: status, download: download ?? (async (messageId, fileKey, type, dest) => {
      const channel = adapter._getChannel();
      if (!channel) throw new Error("Lark channel is not ready.");
      return channel.downloadResourceToFile(messageId, fileKey, type, dest);
    }) });
    const issues = createIssueFlow(db, status, tracker, githubRequester, digest(appId, chatId), attachments, now, Boolean(deliveryStateDir && !plugin && tracker?.read));
    const intake = createIntake(db, status, issues, plugin ? undefined : grill, attachments, cards ? products : undefined);
    const deliveryRepo = tracker?.repo ?? "";
    if (plugin && !tracker) throw new Error("A GitHub delivery tracker is required.");
    const delivery = deliveryStateDir
      ? {
          stateDir: deliveryStateDir,
          backend: deliveryBackend ?? createDeliveryBackend({
            repo: deliveryRepo,
            stateDir: deliveryStateDir,
            base: deliveryBase || undefined,
          }),
        }
      : undefined;
    function statusReceipt(root: string, event: string) {
      const saved = db
        .prepare("SELECT claimed,receipt FROM deliveries WHERE id=?")
        .get(digest("status", appId, chatId, root, event));
      return saved?.claimed ? (saved.receipt ? "sent" : "pending") : null;
    }
    const queue = delivery && !plugin
      ? createDeliveryQueue({
          db,
          issues,
          requester: githubRequester,
          send: status,
          receipt: statusReceipt,
          ...delivery,
          verifyStartKind: "lark-combined",
          ...(tracker?.read ? { verifyStart: verifyLarkStart } : {}),
        })
      : null;
    const pluginFlow = plugin ? createPluginFlow({
      db, settings: plugin.settings, tracker: plugin.tracker, github: tracker!,
      transport: createLarkPlugin(status).implementations.messaging,
      receipt: statusReceipt,
      ...delivery,
    }) : null;
    const progress = createProgress(db, deliveryRepo);
    const replies = deliveryStateDir ? deliveryReplies(db) : undefined;
    let reportTick: Promise<void> | undefined;
    let nextReportCheck = 0;
    function postDueReports() {
      if (!reportsEnabled) return Promise.resolve();
      if (reportTick) return reportTick;
      const stamp = now();
      const enabledAt = progress.enableSchedule(stamp);
      reportTick = Promise.allSettled(
        (["daily", "weekly"] as const).map(async (cadence) => {
          const period = reportPeriod(cadence, stamp, true);
          if (period.due < enabledAt) return;
          const key = digest("report", appId, chatId, cadence, period.end);
          if (db.prepare("SELECT 1 FROM deliveries WHERE id=? AND claimed=1").get(key)) return;
          const receipt = await deliver(null, key, progress.report(cadence, period), false, true);
          if (receipt.state === "pending") {
            console.error(
              "Lark report delivery needs reconciliation:",
              cadence,
              new Date(period.end).toISOString(),
              key,
            );
          }
        }),
      )
        .then((outcomes) => {
          for (const result of outcomes) {
            if (result.status === "rejected")
              console.error("Lark report could not be sent:", result.reason);
          }
        })
        .finally(() => {
          reportTick = undefined;
        });
      return reportTick;
    }
    let timer: Fiber.Fiber<void, never> | undefined;
    function startReconciliation() {
      if ((!queue && !pluginFlow && !reportsEnabled) || timer) return;
      const tick = () => {
        if (queue) void recoverCombined().catch((error) =>
          console.error("Combined delivery recovery failed:", error.message));
        queue?.reconcile().catch((error) => console.error("Delivery tick failed:", error.message));
        pluginFlow?.reconcile().catch((error) => console.error("Plugin reconciliation failed:", error.message));
        const stamp = now();
        if (reportsEnabled && stamp >= nextReportCheck) {
          nextReportCheck = stamp + 30_000;
          void postDueReports();
        }
      };
      const clock = Effect.runSync(Clock.Clock);
      const unrefClock: Clock.Clock = {
        currentTimeMillisUnsafe: () => clock.currentTimeMillisUnsafe(),
        currentTimeMillis: clock.currentTimeMillis,
        currentTimeNanosUnsafe: () => clock.currentTimeNanosUnsafe(),
        currentTimeNanos: clock.currentTimeNanos,
        monotonicTimeNanosUnsafe: () => clock.monotonicTimeNanosUnsafe(),
        monotonicTimeNanos: clock.monotonicTimeNanos,
        sleep: (duration) =>
          Effect.callback<void>((resume) => {
            const handle = setTimeout(() => resume(Effect.void), Duration.toMillis(duration));
            handle.unref();
            return Effect.sync(() => clearTimeout(handle));
          }),
      };
      timer = Effect.runFork(
        Effect.sync(tick).pipe(
          Effect.repeat(Schedule.spaced("5 seconds")),
          Effect.asVoid,
          Effect.provideService(Clock.Clock, unrefClock),
        ),
      );
    }
    const pending = new Map<string, Promise<unknown>>();
    async function ingest(thread: { id: string }, msg: Incoming) {
      const source = adapter.decodeThreadId(thread.id);
      if (
        source.chatId !== chatId ||
        msg.raw.chatType !== "group" ||
        (["text", "post"].includes(msg.raw.rawContentType) && !msg.raw.mentionedBot) ||
        !["text", "post", "file", "image"].includes(msg.raw.rawContentType) ||
        msg.author.isMe ||
        msg.raw.senderIsBot ||
        (plugin && msg.author.userId !== plugin.settings.requester) ||
        (msg.raw.senderType && msg.raw.senderType !== "user") ||
        (!msg.text.trim() && !["file", "image"].includes(msg.raw.rawContentType))
      ) {
        onDisposition?.(msg.id, "skipped");
        return;
      }
      const { text, command } = readCommandInput({
        content: msg.text, rawContentType: msg.raw.rawContentType, mentionedBot: msg.raw.mentionedBot,
      });
      if (msg.raw.rawContentType === "post") msg = { ...msg, text };
      const root = source.rootId;
      // Keep a reply behind its root or preceding revision, including their Lark receipts.
      await enqueue(root, () => saveMessage(root, msg, command), onDisposition && (r => onDisposition(msg.id, r.status === "fulfilled" ? (r.value ?? "ingested") : "failed")));
    }
    function enqueue<T>(root: string, run: () => Promise<T>, settled?: (r: PromiseSettledResult<T>) => void): Promise<T> {
      const previous = pending.get(root) ?? Promise.resolve();
      const next = previous.catch(() => {}).then(run).finally(() => closeCards(root));
      pending.set(root, next);
      if (settled) void next.then(value => settled({ status: "fulfilled", value }), reason => settled({ status: "rejected", reason }));
      return next.finally(() => { if (pending.get(root) === next) pending.delete(root); });
    }
    function scheduleClick(click: Click) {
      void enqueue(click.root, async () => {
        await closeCards(click.root);
        const { root, id, requester, receipt, stamp, card, answer } = click;
        if (!cards!.canResume(click)) {
          cards!.finish(click);
          return;
        }
        const msg: Incoming = {
          id, text: answer, author: { userId: requester, isMe: false },
          raw: { chatType: "group", rawContentType: "text", createTime: stamp, replyToMessageId: receipt },
        };
        await team.reply(lookup(root)!, {
          id: digest("message",appId,chatId,id), text: answer, noSync: true,
        });
        const proposal = card.kind === "guide" && card.guide.intent === "product"
          ? card.guide.proposal : undefined;
        if (proposal) {
          // Only a consumed native callback can cross this boundary. Never parse a chat command.
          const result = await cards!.productResult(id, async () => {
            if (answer !== confirmProduct) return "Mention me in the thread with your changes. The old preview has expired.";
            if (!products) return "Product creation is disabled.";
            return products.confirm({ root, openId: requester }, proposal, receipt).catch(() => uncertain);
          });
          await status(root, "product-" + id, result);
        } else if (click.edit) {
          issues.invalidateSummary(root);
          db.prepare("UPDATE grill_turns SET receipt=NULL,sent_at=NULL WHERE root=? AND id=?").run(root,card.turn);
          await status(root, "edit-" + id, "Mention me in this thread and tell me what to change.");
        } else if (isCombinedConfirmation(answer)) {
          await startCombined(root, msg);
        } else if (card.kind === "github") {
          // The original save button grants no delivery permission.
          db.prepare("INSERT OR IGNORE INTO grill_board_confirmations(root,event,turn_id) VALUES(?,?,?)")
            .run(root,id,card.turn);
          await status(root,"saved-" + id,"Brief saved. To file a GitHub issue, mention me and reply “issue only”.");
        } else if (card.kind === "linked") {
          await handleExistingReply(root,msg,answer);
        } else {
          await intake.answer(root,msg);
        }
        cards!.finish(click);
      }).catch(() => console.error("Lark card processing failed, pending recovery:",click.id));
    }
    const commandReply = (root: string, msg: Incoming, text: string) =>
      deliver(root, digest("command", appId, chatId, root, msg.id), text, false, true);
    function readCommand(root: string, command: ReturnType<typeof classifyReadCommand>) {
      if (command?.kind === "list") return progress.list();
      if (command?.kind === "report") return progress.report(command.cadence, reportPeriod(command.cadence, now()));
      if (command?.kind === "status") return progress.status(root, command.query);
      return undefined;
    }
    const readIssue = async (number: string) => {
      try {
        return await tracker?.read?.(number);
      } catch {
        return undefined;
      }
    };
    async function verifyLarkStart(root: string) {
      const intent = issues.intentFor(root);
      const task = issues.row(root);
      const question = db.prepare("SELECT requester,kind FROM intake_questions WHERE root=?").get(root);
      const job = db.prepare("SELECT issue_url,request,accepted,verify_kind FROM implementation_jobs WHERE root=?").get(root);
      const manual = job?.verify_kind === "lark-filed";
      const requester = manual ? githubRequester : intent?.requester;
      if (!task?.confirmed || !task.accepted || !task.url || !requester || !issues.enabledFor(requester) ||
          question?.requester !== requester || question.kind !== "github" ||
          (job && (job.issue_url !== task.url || job.request !== task.request || job.accepted !== task.accepted)))
        throw new Error("Delivery approval is no longer valid.");
      if (manual) {
        if (!db.prepare("SELECT 1 FROM implementation_guidance WHERE root=? AND state='sent' AND sent_at>0").get(root))
          throw new Error("The manual start invitation is no longer valid.");
      } else {
        const link = intent && db.prepare("SELECT receipt,sent_at FROM deliveries WHERE id=?").get(digest("status", appId, chatId, root, "github-link-" + intent.event));
        if (!intent?.event || task.summary_key !== intent.summary_key || !link?.receipt || !link.sent_at)
          throw new Error("Combined approval or link receipt is no longer valid.");
      }
      const ref = issueReference(deliveryRepo, task.url);
      if (!ref || !tracker?.read) throw new Error("GitHub verification is unavailable.");
      const snapshot = await tracker.read(ref.number);
      if (!snapshot.open || (issues.existing(root)
        ? [snapshot.title, snapshot.body].join("\n\n") !== task.request
        : !issues.matchesFiled(root, snapshot))) {
        await status(root, "implementation-held-" + (intent?.event ?? task.summary_key),
          "Delivery is on hold because the issue changed or closed. Restore the confirmed content and reopen the issue.");
        throw new Error("GitHub issue changed or closed.");
      }
    }
    async function startCombined(root: string, msg: Incoming) {
      const question = db.prepare("SELECT requester,kind FROM intake_questions WHERE root=?").get(root);
      if (!queue || question?.requester !== msg.author.userId || question.kind !== "github" || !issues.enabledFor(msg.author.userId)) {
        // A previously authorized event stays recoverable if this listener is disabled.
        const approved = issues.intentFor(root);
        if (approved?.event !== msg.id) db.prepare("INSERT OR IGNORE INTO github_early_confirmations VALUES(?,?)").run(root, msg.id);
        await commandReply(root, msg, "This message can’t confirm and start delivery. Review the current brief and delivery settings.");
        return;
      }
      const result = await intake.answer(root, msg);
      if (result?.url && result.state === "sent") await enqueueCombined(root, msg.id);
    }
    async function enqueueCombined(root: string, event: string) {
      if (!queue || issues.intentFor(root)?.done) return;
      await verifyLarkStart(root);
      const job = queue.enqueue(root, "lark-combined");
      if (job?.root === root) {
        db.prepare("UPDATE github_combined_intents SET done=1 WHERE root=? AND event=?").run(root, event);
        void queue.reconcile();
      }
    }
    async function recoverCombined() {
      const intents = db.prepare(
        "SELECT root,event FROM github_combined_intents WHERE event IS NOT NULL AND done=0",
      ).all() as Array<{ root: string; event: string }>;
      // An in-flight thread already owns recovery until its current receipt is saved.
      await Promise.all(intents.filter(({ root }) => !pending.has(root)).map(({ root, event }) => enqueue(root, async () => {
        if (issues.intentFor(root)?.done) return;
        const result = await issues.resumeCombined(root, event);
        if (result?.url && result.state === "sent") await enqueueCombined(root, event);
      }).catch((error) => console.error("Combined delivery recovery failed:", error.message))));
    }
    const alreadyTracked = (root: string, msg: Incoming, reference: string) =>
      commandReply(root, msg, progress.status(root, reference) + "\nContinue in the original thread.");
    const preparing = new Map<string, Promise<void>>();

    async function prepareExisting(root: string, msg: Incoming, reference: string) {
      if (!issues.enabledFor(msg.author.userId)) {
        await commandReply(root, msg, "Only the configured requester can clarify or start work on a GitHub issue.");
        return;
      }
      const ref = issueReference(deliveryRepo, reference);
      if (!ref) {
        await commandReply(root, msg, "Provide an issue number or link from the configured GitHub repository.");
        return;
      }
      const previous = preparing.get(ref.url);
      const next = (previous ?? Promise.resolve())
        .catch(() => {})
        .then(async () => {
          const resume = issues.existingClaim(ref.url);
          const prior = queue?.forIssue(ref.url)?.root ?? issues.findRoot(ref.url) ?? resume?.root;
          if (prior && lookup(prior) && intake.recorded(prior)) {
            if (prior !== root) await alreadyTracked(root, msg, reference);
            return;
          }
          const snapshot = await readIssue(ref.number);
          if (!snapshot?.open) {
            await commandReply(
              root,
              msg,
              snapshot
                ? "This GitHub issue is closed: " + ref.url
                : "I couldn’t read this GitHub issue: " + ref.url + ". Check the link and try again.",
            );
            return;
          }
          const claim = resume ?? issues.claimExisting(prior ?? root, ref.url, msg.text);
          const canonical = claim.root;
          issues.setSnapshot(canonical, ref.url, snapshot);
          const id = digest("message", appId, chatId, canonical);
          const saved = await team.post("requests", {
            id,
            text: claim.source_text ?? msg.text,
            noSync: true,
          });
          db.prepare("INSERT OR IGNORE INTO threads VALUES(?,?)").run(canonical, saved.id);
          await acknowledge(canonical, saved.id);
          await intake.ask(
            canonical,
            msg.author.userId,
            "github",
            issues.row(canonical)!.request,
            msg,
          );
          if (canonical !== root) await alreadyTracked(root, msg, reference);
        });
      preparing.set(ref.url, next);
      try {
        await next;
      } finally {
        if (preparing.get(ref.url) === next) preparing.delete(ref.url);
      }
    }

    async function verifyIssue(root: string, msg: Incoming, linked: boolean) {
      const url = issues.row(root)?.url;
      const ref = url && issueReference(deliveryRepo, url);
      if (!ref || !tracker?.read) return !linked;
      const snapshot = await readIssue(ref.number);
      if (!snapshot?.open) {
        await status(
          root,
          "kickoff-github-" + msg.id,
          snapshot
            ? "This GitHub issue is closed: " + ref.url
            : "I couldn’t recheck the GitHub issue. Reply “start delivery” later.",
        );
        return false;
      }
      if (!linked && issues.matchesFiled(root, snapshot)) return true;
      if (!linked && issues.claimExisting(root, ref.url).root !== root) return false;
      if (!issues.setSnapshot(root, ref.url, snapshot)) return true;
      await status(root, "kickoff-stale-" + msg.id, "The GitHub issue changed. Review the updated brief.");
      await intake.ask(root, msg.author.userId, "github", issues.row(root)!.request, msg);
      return false;
    }

    // A refused event must remain refused if the listener later enables delivery.
    const rejectedKickoff = db.prepare("INSERT OR IGNORE INTO implementation_events(id) VALUES(?)");
    async function handleExistingReply(root: string, msg: Incoming, text: string) {
      if (!issues.existing(root)) return false;
      if (!issues.enabledFor(msg.author.userId)) return true;
      const url = issues.row(root)!.url!;
      const kickoff = isStartDelivery(text);
      if (kickoff && queue && !queue.claimKickoff(msg.id)) return true;
      if (queue?.forIssue(url)) {
        if (kickoff) await commandReply(root, msg, progress.status(root));
        return true;
      }
      if (!kickoff && !/^(?:confirm brief|確認需求)$/iu.test(text)) return false;
      if (kickoff && !queue) {
        rejectedKickoff.run(msg.id);
        await commandReply(root, msg, "Delivery is disabled on this host. Reply “confirm brief” to save the brief.");
        return true;
      }
      if (kickoff && !(await verifyIssue(root, msg, true))) return true;
      if (!issues.confirmExisting(root, msg, kickoff)) {
        await commandReply(root, msg, "Review the latest brief, then reply “confirm brief” or “start delivery”.");
        return true;
      }
      if (kickoff) {
        const event = issues.intentFor(root)!.event!;
        const link = await issues.resumeCombined(root, event);
        if (link?.state === "sent" && await verifyIssue(root, msg, true))
          await enqueueCombined(root, event);
      } else {
        await status(
          root,
          "existing-confirm-" + msg.id,
          "Brief saved. Reply “start delivery” when you’re ready.",
        );
      }
      return true;
    }
    function attachmentRequester(root: string, msg: Incoming) {
      if (root === msg.id) return true;
      const row = db.prepare("SELECT requester FROM intake_questions WHERE root=?").get(root) as { requester: string } | undefined;
      return row?.requester === msg.author.userId;
    }
    async function saveMessage(root: string, msg: Incoming, command: ReturnType<typeof classifyReadCommand>): Promise<void | "waiting-for-root"> {
      const type = msg.raw.rawContentType;
      const boardRoot = lookup(root);
      const resourceMessage = { id: msg.id, rawContentType: type, resources: msg.raw.resources ?? [], content: msg.raw.content ?? msg.text };
      if (type === "file" || type === "image") {
        if (root === msg.id) return;
        if (!boardRoot) return "waiting-for-root";
        if (!attachmentRequester(root, msg)) return;
        const recorded = attachments.record(root, resourceMessage);
        await attachments.settle(root);
        for (const item of recorded) {
          const row = attachments.rows(root).find((r) => r.message_id === item.message_id && r.file_key === item.file_key);
          if (row?.state === "ready") await status(root, `attachment-received-${msg.id}-${row.file_key}`, `Attachment received: ${row.name}. I’ll refer to it in my next reply.`);
        }
        return;
      }
      if (type === "post" && msg.raw.resources?.length && root !== msg.id && boardRoot && attachmentRequester(root, msg)) {
        attachments.record(root, resourceMessage);
        await attachments.settle(root);
      }
      const text = msg.text.trim().normalize("NFKC");
      const response = pluginFlow ? undefined : readCommand(root, command);
      if (response !== undefined) {
        await commandReply(root, msg, response);
        return;
      }
      const existing = /^(clarify|釐清|start delivery|開始實作)\s+(.+)$/iu.exec(text);
      if (!pluginFlow && root === msg.id && msg.raw.mentionedBot && existing) {
        if (!queue && isStartDelivery(existing[1]!))
          rejectedKickoff.run(msg.id);
        await prepareExisting(root, msg, existing[2]!);
        return;
      }
      const id = digest("message", appId, chatId, msg.id);
      let saved;
      if (root === msg.id && msg.raw.mentionedBot) {
        saved = await team.post("requests", { id, text: msg.text, noSync: true });
        db.prepare("INSERT OR IGNORE INTO threads VALUES(?,?)").run(root, saved.id);
      } else if (root !== msg.id) {
        if (!boardRoot) return "waiting-for-root";
        saved = await team.reply(boardRoot, {
          id,
          text: msg.text,
          noSync: true,
        });
      }
      if (saved) {
        if (type === "post" && root === msg.id && msg.raw.resources?.length) {
          attachments.record(root, resourceMessage);
          await attachments.settle(root);
        }
        const receive = async () => {
          const receipt = await acknowledge(root, saved!.id);
          if (receipt.state === "pending") {
            console.error("Lark acknowledgement has no delivery receipt for Board message", saved!.id);
          }
        };
        // A message gets the generic receipt only when its handling sent nothing of its own: a question, a
        // reply, a summary, a command result or a status already tells the requester that it arrived.
        // The decision is stored once per message, so a replayed message never adds a receipt that its first
        // handling did not need. A crash before the row is written can at most resend the deduplicated receipt.
        const decided = () => db.prepare("SELECT 1 FROM reply_receipts WHERE message_id=?").get(msg.id);
        const before = outbound.get(root) ?? 0;
        const firstTime = !decided();
        try {
          if (pluginFlow) {
            if (type === "text" || type === "post") await pluginFlow.handle({
              id: msg.id, root, user: msg.author.userId,
              text: root === msg.id && existing ? existing[2]! : msg.text,
              timestamp: Number(msg.raw.createTime), mention: msg.raw.mentionedBot === true,
              ...(msg.raw.replyToMessageId ? { parent: msg.raw.replyToMessageId } : {}),
            });
          } else if (root === msg.id) await request();
          else await reply();
        } finally {
          if (firstTime && !decided()) {
            // A delivery command is not a supplement, even when it is rejected or replayed.
            if ((outbound.get(root) ?? 0) === before && !isStartDelivery(text) &&
                !isCombinedConfirmation(text)) await receive();
            db.prepare("INSERT OR IGNORE INTO reply_receipts VALUES(?)").run(msg.id);
          }
        }
      }
      async function request() {
        const kind =
          msg.text.trim().toLowerCase() === "demo: readme install"
            ? "demo"
            : issues.enabledFor(msg.author.userId)
              ? "github"
              : "goal";
        await intake.ask(root, msg.author.userId, kind, msg.text.trim(), msg);
      }
      async function reply() {
        if (isStartDelivery(text) && intake.guiding(root)) {
          rejectedKickoff.run(msg.id);
          await intake.answer(root, msg);
          return;
        }
        if (isCombinedConfirmation(text)) {
          await startCombined(root, msg);
          return;
        }
        if (await handleExistingReply(root, msg, text)) return;
        if (!queue && isStartDelivery(text)) {
          rejectedKickoff.run(msg.id);
          await commandReply(root, msg, "Delivery is disabled on this host. Reply “confirm brief” to save the brief.");
          return;
        }
        let verifiedStart: string | undefined;
        if (
          queue &&
          (await queue.fromMessage(root, msg, async () => {
            const url = issues.row(root)?.url;
            if (url && queue.forIssue(url)) {
              await commandReply(root, msg, progress.status(root));
              return false;
            }
            if (!(await verifyIssue(root, msg, false))) return false;
            verifiedStart = root;
            return true;
          }))
        )
          void queue.reconcile(verifiedStart);
        else {
          const result = await intake.answer(root, msg);
          if (queue && result?.url && result.state === "sent") {
            await queue.guidance(root);
          }
        }
      }
    }
    chat.onNewMention((thread, message) => ingest(thread, message as unknown as Incoming));
    chat.onNewMessage(/./s, (thread, message) => ingest(thread, message as unknown as Incoming));

    // Outbound attempts per thread root in this process; a thread reply compares it before and after handling.
    const outbound = new Map<string, number>();
    function acknowledge(root: string, boardMessageId: string) {
      const boardRoot = lookup(root);
      if (!boardRoot || !boardMessageId) {
        throw new Error("Unknown Board request or message.");
      }
      const text =
        boardMessageId === boardRoot
          ? "Request received and saved on Board."
          : "Details added to the original request.";
      return deliver(root, digest("received", appId, chatId, root, boardMessageId), text, false);
    }
    async function status(root: string, event: string, text: string, card?: IntakeCard) {
      if (!lookup(root) || !event?.trim() || !text?.trim()) {
        throw new Error("Supply a known root, event key and status text.");
      }
      return deliver(root, digest("status", appId, chatId, root, event), text, true, false, card, event);
    }
    // Tokens are fetched before claiming the external write. An auth failure is safe to retry.
    const tenantToken = () => Effect.gen(function* () {
      const auth = yield* larkRequest(
          request,
          "https://open.larksuite.com/open-apis/auth/v3/tenant_access_token/internal",
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ app_id: appId, app_secret: appSecret }),
          },
          10000,
        ).pipe(Effect.mapError((error) => error.cause));
      const data = yield* Effect.tryPromise({ try: () => auth.json(), catch: (error) => error });
      if (!auth.ok || data.code !== 0 || !data.tenant_access_token) {
        throw new Error("Lark tenant authentication failed.");
      }
      return data.tenant_access_token as string;
    });
    async function closeCards(root: string): Promise<void> {
      try {
        if (!cards) return;
        const pendingCards = cards.toClose(root);
        if (!pendingCards.length) return;
        let token: string | undefined;
        try { token = await Effect.runPromise(tenantToken()); } catch { /* each card is latched below */ }
        for (const card of pendingCards) {
          let result: number | "network" = "network";
          try {
            if (token) {
              const response = await Effect.runPromise(larkRequest(request,
                "https://open.larksuite.com/open-apis/im/v1/messages/" + encodeURIComponent(card.receipt),
                { method: "PATCH", headers: { "Content-Type": "application/json", Authorization: "Bearer " + token }, body: JSON.stringify({ content: JSON.stringify(card.content) }) }, 10000));
              const data = await response.json();
              result = typeof data.code === "number" && (response.ok || data.code !== 0) ? data.code : "network";
            }
          } catch { result = "network"; }
          cards.markClosed(card.id, result === 0 ? "ok" : "failed");
          if (result !== 0) console.warn("Lark card could not be closed:", result, card.receipt);
        }
      } catch { console.error("Lark card closure failed."); }
    }
    async function deliver(
      root: string | null,
      id: string,
      text: string,
      recordOnBoard: boolean,
      freezeText = false,
      card?: IntakeCard,
      event?: string,
    ) {
      if (root) outbound.set(root, (outbound.get(root) ?? 0) + 1);
      const program = Effect.gen(function* () {
        const hash = digest(text);
        const read = () =>
          db
            .prepare("SELECT * FROM deliveries WHERE id=?")
            .get(id) as DeliveryRow;
        function result(row: DeliveryRow, expectedHash = hash) {
          if (!freezeText && row.body_hash !== expectedHash) {
            throw new Error("This event key already has different text.");
          }
          return row.receipt
            ? { state: "sent", messageId: row.receipt, sentAt: row.sent_at }
            : { state: "pending", ...(!row.claimed && row.retry_at ? { retryAt: row.retry_at } : {}) };
        }
        db.prepare("INSERT OR IGNORE INTO deliveries(id,body_hash,body) VALUES(?,?,?)").run(
          id,
          hash,
          freezeText ? text : null,
        );
        let existing = read();
        if (!freezeText && event && existing.body_hash !== hash) {
          const previous = previousDeliveryNotice(event, text) ?? previousIssueLink(event, text);
          if (previous && digest(previous) === existing.body_hash) {
            if (existing.claimed || existing.receipt) return result(existing, existing.body_hash);
            db.prepare(
              "UPDATE deliveries SET body_hash=? WHERE id=? AND body_hash=? AND claimed=0 AND receipt IS NULL",
            ).run(hash, id, existing.body_hash);
            existing = read();
          }
        }
        if ((!freezeText && existing.body_hash !== hash) || existing.claimed || existing.retry_at > now())
          return result(existing);
        const reply = root && event && !card ? replies?.(root, event, text) : undefined;
        // A late retry may not replace the verified PR with an older progress update.
        if (reply?.obsolete) return { state: "pending" };
        const token = yield* tenantToken();
        if (recordOnBoard) {
          yield* Effect.tryPromise({
            try: () => team.reply(lookup(root!)!, { id, text, noSync: true }),
            catch: (error) => error,
          });
        }
        const interactive = root && card && cards ? cards.prepare(id,root,card) : undefined;
        if (!db.prepare("UPDATE deliveries SET claimed=1 WHERE id=? AND claimed=0 AND retry_at<=? AND rate_retries=?").run(id, now(), existing.rate_retries).changes)
          return result(read());
        const post = (payload?: object, target?: string) => larkRequest(
          request,
          "https://open.larksuite.com/open-apis/im/v1/messages" +
            (target ? "/" + encodeURIComponent(target) :
              root ? "/" + encodeURIComponent(root) + "/reply" : "?receive_id_type=chat_id"),
          {
            method: target ? "PUT" : "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: "Bearer " + token,
            },
            body: JSON.stringify({
              msg_type: payload ? "interactive" : "text",
              content: JSON.stringify(payload ?? { text: existing.body ?? reply?.text ?? text }),
              ...(target ? {} : root ? { reply_in_thread: true } : { receive_id: chatId }),
            }),
          },
          15000,
        ).pipe(
          Effect.tap((response) =>
            Effect.sync(() => {
              if (!root && response.status === 429) {
                // Lark rejected the request before accepting a group message.
                db.prepare("UPDATE deliveries SET claimed=0 WHERE id=? AND receipt IS NULL").run(
                  id,
                );
              }
            }),
          ),
          Effect.flatMap((response) =>
            Effect.tryPromise({
              try: async () => ({
                response,
                ack: reply && response.status === 429 ? {} : await response.json(),
              }),
              catch: (error) => error,
            }),
          ),
        );
        const send = Effect.gen(function* () {
          let target = reply?.target;
          let delivered = yield* post(interactive, target);
          // Lark may reject an expired or uneditable message. Never post again on an
          // ambiguous response, timeout or rate limit.
          if (target && delivered.response.status < 500 &&
              ![408, 429].includes(delivered.response.status) &&
              Number.isInteger(delivered.ack?.code) && delivered.ack.code > 0) {
            reply?.retire();
            target = undefined;
            delivered = yield* post();
          }
          if (interactive && delivered.response.status < 500 &&
              Number.isInteger(delivered.ack?.code) && delivered.ack.code > 0) {
            console.warn("Lark rejected card, using text:", delivered.ack.code);
            cards!.fallback(id);
            delivered = yield* post();
          }
          return { ...delivered, target };
        });
        yield* send.pipe(
          Effect.flatMap((delivered) =>
            Effect.sync(() => {
              if (
                delivered.response.ok &&
                delivered.ack.code === 0 &&
                delivered.ack.data?.message_id &&
                (!delivered.target || delivered.ack.data.message_id === delivered.target)
              ) {
                // A start command must follow the invitation edit, not the original post.
                const stamp = Number(delivered.target
                  ? delivered.ack.data.update_time ?? now()
                  : delivered.ack.data.create_time);
                const sentAt = Number.isSafeInteger(stamp) && stamp > 0 ? stamp : null;
                reply?.save(delivered.ack.data.message_id);
                db.prepare("UPDATE deliveries SET receipt=?,sent_at=? WHERE id=?").run(
                  delivered.ack.data.message_id,
                  sentAt,
                  id,
                );
              } else if (reply && delivered.response.status === 429) {
                // Only an explicit rejection can release the claim. Let the queue recheck the run.
                const delay = delivered.response.headers.get("retry-after");
                const retryAt = delay && /^\d+$/.test(delay)
                  ? rateLimitRetryAt(Number(delay), existing.rate_retries, now())
                  : null;
                if (retryAt !== null)
                  db.prepare("UPDATE deliveries SET claimed=0,retry_at=?,rate_retries=rate_retries+1 WHERE id=? AND receipt IS NULL").run(retryAt, id);
              } else if (!root && rejectedGroupSends.has(delivered.ack?.code)) {
                db.prepare("UPDATE deliveries SET claimed=0 WHERE id=? AND receipt IS NULL").run(id);
              }
            }),
          ),
          // Reply may have landed; keep pending until operator reconciles it.
          Effect.catch(() => Effect.void),
          Effect.catchDefect(() => Effect.void),
        );
        const saved = read();
        return saved.claimed || saved.retry_at ? result(saved) : { state: "unsent" };
      });
      const outcome = await Effect.runPromise(
        program.pipe(
          Effect.catchDefect((error) => Effect.fail(error)),
          Effect.match({
            onFailure: (error) => ({ ok: false as const, error }),
            onSuccess: (value) => ({ ok: true as const, value }),
          }),
        ),
      );
      if (!outcome.ok) throw outcome.error;
      return outcome.value;
    }
    return {
      chat,
      clickCard,
      readDisposition,
      recordDisposition,
      claimDisposition,
      waitDisposition,
      discardClaim,
      readsWithoutRoot: (message: ReadCommandInput) =>
        typeof message.content === "string" && readCommandInput(message).command !== undefined,
      adapter,
      team,
      lookup,
      status,
      acknowledge,
      ask: intake.ask,
      issueUrl: (root: string) => pluginFlow?.issueUrl(root) ?? issues.row(root)?.url ?? null,
      deliveryStatus: (root: string) => pluginFlow?.status(root) ?? queue?.status(root) ?? null,
      startDelivery: (root: string) => {
        if (pluginFlow) return pluginFlow.resume(root);
        if (!queue) throw new Error("Delivery is not configured.");
        return queue.resume(root);
      },
      reconcile: async () => {
        if (pluginFlow) return pluginFlow.reconcile();
        if (!queue) throw new Error("Delivery is not configured.");
        await recoverCombined();
        return queue.reconcile();
      },
      postDueReports,
      startReconciliation,
      list: () =>
        db
          .prepare(
            "SELECT threads.root,threads.board_id,intake_questions.requester FROM threads " +
              "LEFT JOIN intake_questions USING(root) ORDER BY threads.rowid",
          )
          .all(),
      async close() {
        if (timer) await Effect.runPromise(Fiber.interrupt(timer));
        await reportTick;
        await Promise.allSettled(pending.values());
        await queue?.close();
        await pluginFlow?.close();
        await backend.close();
        await Effect.runPromise(Scope.close(scope, Exit.void));
      },
    };
  } catch (error) {
    Effect.runSync(Scope.close(scope, Exit.void));
    throw error;
  }
}
