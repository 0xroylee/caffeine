import { setting } from "@caffeine/core/shared/environment";
import type { ProductClient } from "./product-action.ts";
import { guideView, type Guide } from "./store-guide.ts";
import { optionLine, type Question } from "./intake-cards.ts";
import { pilotAttempts, type StartAttempt } from "./intake-pilot.ts";
import type { createAttachments } from "./attachments.ts";
import type { DatabaseSync } from "node:sqlite";
import { Data, Effect } from "effect";
import { transaction } from "@caffeine/core/shared/sqlite";
import { isIssueConfirmation } from "@caffeine/messaging/github";
import type { Message, Send, createIssueFlow } from "./github.ts";

const retry = "I couldn’t prepare the brief. Your details were saved. Mention me in this thread and reply “retry” or add more details.";
type Decision = { guide?: Guide; questions?: Question[]; brief?: string; runLength?: string; reply?: string };
type Turn = {
  id: string;
  stamp: number;
  answer: string | null;
  decision: string | null;
  failed: number;
  sent_at: number | null;
  receipt: string | null;
};
type Thread = { request: string };
export type LarkMessage = Message & { text: string };
export type Grill = (input: {
  request: string;
  targetRepo?: string;
  existingIssue?: boolean;
  history: Array<{ answer: unknown; decision: unknown }>;
  answer: string | null;
  attachments?: unknown[];
  images?: string[];
}, startAttempt?: StartAttempt) => Decision | Promise<Decision>;
type Issues = ReturnType<typeof createIssueFlow>;
class FlowError extends Data.TaggedError("FlowError")<{ message: string; cause: unknown }> {}
const failure = (cause: unknown) => new FlowError({ message: (cause as Error).message, cause });

function questionsText(questions: Question[]) {
  return [
    ...questions.map((q, i) =>
      [
        i + 1 + ". " + q.question,
        ...q.options.map((_, j) => optionLine(q, j)),
      ].join("\n"),
    ),
    "Mention me in this thread and reply with the question number and choice, or answer in your own words.",
  ].join("\n\n");
}

export function createGrillFlow(db: DatabaseSync, send: Send, issues: Issues, grill?: Grill, attachments?: ReturnType<typeof createAttachments>, products?: ProductClient) {
  db.exec(`CREATE TABLE IF NOT EXISTS grill_threads(root TEXT PRIMARY KEY, request TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS grill_turns(
      root TEXT NOT NULL, id TEXT NOT NULL, stamp INTEGER NOT NULL, answer TEXT,
      decision TEXT, failed INTEGER NOT NULL DEFAULT 0, sent_at INTEGER, receipt TEXT,
      PRIMARY KEY(root,id));
    CREATE INDEX IF NOT EXISTS grill_turn_order ON grill_turns(root,stamp,id);
    CREATE TABLE IF NOT EXISTS grill_board_confirmations(
      root TEXT NOT NULL, event TEXT NOT NULL, turn_id TEXT, PRIMARY KEY(root,event));`);
  const thread = (root: string) =>
    db.prepare("SELECT * FROM grill_threads WHERE root=?").get(root) as Thread | undefined;
  const latest = (root: string) =>
    db
      .prepare("SELECT * FROM grill_turns WHERE root=? ORDER BY stamp DESC,id DESC LIMIT 1")
      .get(root) as Turn | undefined;
  const operation = <A>(f: () => A | Promise<A>) =>
    Effect.tryPromise({ try: async () => f(), catch: failure });
  const execute = async <A>(program: Effect.Effect<A, FlowError>) => {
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
  function begin(root: string, request: string) {
    db.prepare("INSERT INTO grill_threads(root,request) VALUES(?,?)").run(root, request);
  }
  function turnProgram(root: string, kind: string, msg: LarkMessage, answer: string | null) {
    return Effect.gen(function* () {
      const id = msg.id;
      const stamp = Number(msg.raw.createTime);
      if (!Number.isSafeInteger(stamp) || stamp <= 0) return;
      if (kind === "github" && issues.row(root)?.confirmed && !issues.existing(root)) return;
      const last = latest(root);
      if (last && (stamp < last.stamp || (stamp === last.stamp && id < last.id))) return;
      let saved = db.prepare("SELECT * FROM grill_turns WHERE root=? AND id=?").get(root, id) as
        | Turn
        | undefined;
      if (saved && saved.id !== last?.id) return;
      if (!saved) {
        // Invalidate the old approval before the model call, including across a crash.
        yield* transaction(
          db,
          Effect.sync(() => {
            if (kind === "github") issues.invalidateSummary(root);
            db.prepare("INSERT INTO grill_turns(root,id,stamp,answer) VALUES(?,?,?,?)").run(
              root,
              id,
              stamp,
              answer,
            );
          }),
        ).pipe(Effect.mapError((error) => failure(error.cause)));
        saved = latest(root);
      }
      const event = "grill-" + id;
      if (saved!.failed) return yield* operation(() => send(root, event + "-retry", retry));
      let decision = JSON.parse(saved!.decision as string) as Decision | null;
      if (!decision) {
        const startAttempt = setting("LARK_INTAKE_PILOT") === "1" ? pilotAttempts(db, root, id) : undefined;
        const history = db
          .prepare(
            "SELECT answer,decision FROM grill_turns WHERE root=? AND id<>? ORDER BY stamp,id",
          )
          .all(root, id)
          .map((prior) => ({
            answer: prior.answer,
            decision: JSON.parse(prior.decision as string),
          }));
        const model = attachments ? yield* operation(() => attachments.forModel(root)) : undefined;
        const targetRepo = kind === "github" ? issues.row(root)?.repo : undefined;
        const attempt = yield* operation(() =>
          grill!({ request: thread(root)!.request, history, answer: saved!.answer,
            ...(kind === "github" && issues.existing(root) ? {existingIssue:true} : {}),
            ...(targetRepo ? { targetRepo } : {}),
            ...(model?.attachments.length ? { attachments: model.attachments } : {}),
            ...(model?.images.length ? { images: model.images } : {}) }, startAttempt),
        ).pipe(
          Effect.match({
            onFailure: () => ({ ok: false as const }),
            onSuccess: (value) => ({ ok: true as const, value }),
          }),
        );
        if (!attempt.ok) {
          console.error("Grill turn failed", root, id);
          db.prepare("UPDATE grill_turns SET failed=1 WHERE root=? AND id=?").run(root, id);
          return yield* operation(() => send(root, event + "-retry", retry));
        }
        decision = attempt.value;
        const guide = decision.guide;
        if (products && guide?.intent === "product") {
          if (guide.draft) {
            const draft = guide.draft;
            delete guide.draft;
            const preview = yield* operation(() =>
              products.preview({ root, openId: msg.author.userId }, draft),
            );
            if (typeof preview === "string") guide.note = preview;
            else guide.proposal = preview;
          } else if (!guide.checklist) {
            guide.collectForCreation = true;
          }
        }
        // Persist the exact wording before Lark claims its deterministic outbound key.
        db.prepare("UPDATE grill_turns SET decision=? WHERE root=? AND id=?").run(
          JSON.stringify(decision),
          root,
          id,
        );
      }
      if (decision.guide) {
        const guide = decision.guide;
        const view = guideView(guide);
        const text = [view.heading, ...view.lines, view.link?.url,
          guide.intent === "product" && guide.proposal
            ? "Use the button to confirm. If it’s missing, mention me to refresh the preview."
            : "Mention me in the thread with more details, or reply “" + view.actions.join("” or “") + "”."].filter(Boolean).join("\n");
        return yield* operation(() => send(root, event, text, {kind:"guide",turn:id,guide}));
      }
      // A plain reply answers a message that is not a request; it leaves no summary to confirm.
      if (decision.reply) return yield* operation(() => send(root, event, decision!.reply!));
      if (decision.questions)
        return yield* operation(() => {
          const questions = decision!.questions!;
          return send(root, event, questionsText(questions), questions.length === 1
            ? { kind: "question", turn: id, question: questions[0]! } : undefined);
        });
      if (kind === "github") {
        const brief = decision.runLength
          ? decision.brief + "\n\nRun length: " + decision.runLength
          : decision.brief;
        return yield* operation(() => issues.summarize(root, msg, brief!));
      }
      const receipt = yield* operation(() =>
        send(
          root,
          event,
          [
            "Brief",
            decision!.brief,
            "Mention me in this thread and reply “confirm brief” to save this on Board, or tell me what to change. This request stays on Board.",
          ].join("\n"),
          { kind: "board", turn: id, brief: decision!.brief! },
        ),
      );
      if (receipt.state === "sent") {
        db.prepare("UPDATE grill_turns SET sent_at=?,receipt=? WHERE root=? AND id=?").run(
          receipt.sentAt!,
          receipt.messageId!,
          root,
          id,
        );
      }
    });
  }
  function confirmProgram(root: string, kind: string, msg: LarkMessage) {
    return Effect.gen(function* () {
      if (kind === "github")
        return yield* operation(() =>
          send(
            root,
            "grill-instructions-" + msg.id,
            "Review the latest brief, then mention me and reply “issue only” to file a GitHub issue.",
          ),
        );
      if (isIssueConfirmation(msg.text.trim().normalize("NFKC")))
        return yield* operation(() =>
          send(
            root,
            "grill-board-only-" + msg.id,
            "This request stays on Board. Review the latest brief, then reply “confirm brief”.",
          ),
        );
      const last = latest(root);
      const parent = msg.raw.replyToMessageId;
      const valid =
        last?.receipt &&
        last.sent_at! > 0 &&
        Number(msg.raw.createTime) > last.sent_at! &&
        (!parent || parent === root || parent === last.receipt);
      db.prepare(
        "INSERT OR IGNORE INTO grill_board_confirmations(root,event,turn_id) VALUES(?,?,?)",
      ).run(root, msg.id, valid ? last!.id : null);
      const confirmation = db
        .prepare("SELECT turn_id FROM grill_board_confirmations WHERE root=? AND event=?")
        .get(root, msg.id) as { turn_id: string | null };
      return yield* operation(() =>
        send(
          root,
          "grill-confirm-" + msg.id,
          confirmation.turn_id
            ? "Brief confirmed and saved on Board."
            : "Answer the questions first. When the latest brief arrives, reply “confirm brief” in the original thread.",
        ),
      );
    });
  }
  return {
    begin,
    owns: (root: string) => Boolean(thread(root)),
    guiding: (root: string) => Boolean(JSON.parse(latest(root)?.decision ?? "null")?.guide),
    turn: (root: string, kind: string, msg: LarkMessage, answer: string | null) =>
      execute(turnProgram(root, kind, msg, answer)),
    confirm: (root: string, kind: string, msg: LarkMessage) =>
      execute(confirmProgram(root, kind, msg)),
  };
}
