import type { ProductClient } from "./product-action.ts";
import type { DatabaseSync } from "node:sqlite";
import { Data, Effect } from "effect";
import { transaction } from "@caffeine/core/shared/sqlite";
import type { Send, createIssueFlow } from "./github.ts";
import type { createAttachments } from "./attachments.ts";
import type { Grill, LarkMessage } from "./grill-flow.ts";
type Issues = ReturnType<typeof createIssueFlow>;
type QuestionRow = { requester: string; kind: string };
class IntakeError extends Data.TaggedError("IntakeError")<{ message: string; cause: unknown }> {}
const failure = (cause: unknown) => new IntakeError({ message: (cause as Error).message, cause });
import { createGrillFlow } from "./grill-flow.ts";
import { isCombinedConfirmation, isIssueConfirmation, isStartDelivery, issueTitle } from "@caffeine/messaging/github";

const isBriefConfirmation = (text: string) => /^(?:confirm brief|確認(?:需求)?)[.。!！]?$/iu.test(text);

const goalQuestion =
  "What should users see when this request is complete? A. “Users can complete…” B. “When this happens, users see…” Mention me in this thread with a concrete example.";
const installOptions = {
  A: "A new user can follow the README to install it",
  B: "A new user can follow the README and verify the installation with one command",
};
const installQuestion = [
  "For this README installation example, what should count as success for a first-time user?",
  "A. " + installOptions.A,
  "B. " + installOptions.B + " (recommended)",
  "Mention me in this thread and reply A or B. This demo uses a mock issue.",
].join("\n");

const demoOptions = {
  A: "Users can complete the main action",
  B: "Users can complete the main action and see a success result",
};
const demoQuestion = [
  "What should count as success for the user in this demo?",
  "A. " + demoOptions.A,
  "B. " + demoOptions.B + " (recommended)",
  "Mention me in this thread and reply A or B. This demo uses a mock issue.",
].join("\n");

export function createIntake(db: DatabaseSync, send: Send, issues: Issues, grill?: Grill, attachments?: ReturnType<typeof createAttachments>, products?: ProductClient) {
  db.exec(
    `CREATE TABLE IF NOT EXISTS intake_questions (
    root TEXT PRIMARY KEY, kind TEXT NOT NULL, requester TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS intake_answers (
    root TEXT NOT NULL, message_id TEXT NOT NULL, choice TEXT NOT NULL, ` +
      `PRIMARY KEY(root,message_id));
    CREATE TABLE IF NOT EXISTS intake_mock_issues (
    id INTEGER PRIMARY KEY, root TEXT NOT NULL UNIQUE, choice TEXT NOT NULL);`,
  );
  const question = (root: string) =>
    db.prepare("SELECT * FROM intake_questions WHERE root=?").get(root) as QuestionRow | undefined;

  const conversation = createGrillFlow(db, send, issues, grill, attachments, products);

  const operation = <A>(f: () => A | Promise<A>) =>
    Effect.tryPromise({ try: async () => f(), catch: failure });
  const execute = async <A>(program: Effect.Effect<A, IntakeError>) => {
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
  function askProgram(
    root: string,
    requester: string,
    kind = "goal",
    request?: string,
    msg?: LarkMessage,
  ) {
    return Effect.gen(function* () {
      if (!requester || !["goal", "install-demo", "demo", "github"].includes(kind))
        throw new Error("Invalid intake question");
      let saved: QuestionRow | undefined;
      yield* transaction(
        db,
        Effect.sync(() => {
          const fresh = db
            .prepare("INSERT OR IGNORE INTO intake_questions VALUES(?,?,?)")
            .run(root, kind, requester).changes;
          saved = question(root);
          if (fresh && grill && msg && ["github", "goal"].includes(kind)) {
            conversation.begin(root, request!);
          }
          if (
            saved!.requester === requester &&
            saved!.kind === "github" &&
            issues.enabledFor(requester)
          ) {
            const title = issueTitle(request!);
            issues.begin(root, title, request!);
          }
        }),
      ).pipe(Effect.mapError((error) => failure(error.cause)));
      if (saved!.requester !== requester) return;
      if (saved!.kind === "github" && !issues.enabledFor(requester)) return;
      if (conversation.owns(root)) {
        if (msg) return yield* operation(() => conversation.turn(root, saved!.kind, msg, null));
        return;
      }
      if (saved!.kind === "github") {
        return yield* operation(() =>
          send(
            root,
            issues.existing(root) && msg
              ? "intake-linked-question-" + msg.id
              : "intake-question-v1",
            (issues.existing(root)
              ? "Clarifying GitHub issue: " +
                issues.row(root)!.url +
                "\n" +
                issues.row(root)!.title +
                "\n"
              : "After you confirm, I’ll file a GitHub issue in " + issues.row(root)!.repo + ". ") +
              goalQuestion,
          ),
        );
      }
      return yield* operation(() =>
        send(
          root,
          "intake-question-v1",
          saved!.kind === "install-demo"
            ? installQuestion
            : saved!.kind === "demo"
              ? demoQuestion
              : goalQuestion,
        ),
      );
    });
  }

  function answerProgram(root: string, msg: LarkMessage) {
    return Effect.gen(function* () {
      const saved = question(root);
      if (!saved || msg.author.userId !== saved!.requester) return;
      const text = msg.text.trim().normalize("NFKC");
      if (conversation.owns(root)) {
        if (conversation.guiding(root) &&
            (isStartDelivery(text) || isCombinedConfirmation(text) || isBriefConfirmation(text) || isIssueConfirmation(text))) {
          return yield* operation(() => send(root, "guide-only-" + msg.id,
            "This is store guidance. You can mention me here with more details or say “I want to change the software.”"));
        }
        if (saved!.kind === "github") {
          if (!issues.enabledFor(saved!.requester)) return;
          if (isIssueConfirmation(text) || isCombinedConfirmation(text))
            return yield* operation(() => issues.answer(root, msg, text));
          if (issues.row(root)?.confirmed && !issues.existing(root)) return;
        }
        if (isStartDelivery(text)) return;
        if (isBriefConfirmation(text) || isIssueConfirmation(text)) {
          return yield* operation(() => conversation.confirm(root, saved!.kind, msg));
        }
        return yield* operation(() => conversation.turn(root, saved!.kind, msg, text));
      }
      const choice = /^(?:(?:choose\s+|選\s*))?([ab])[.。!！]?$/i.exec(text)?.[1]!.toUpperCase();
      if (!["install-demo", "demo"].includes(saved!.kind)) {
        if (!choice) {
          if (saved!.kind === "github")
            return yield* operation(() => issues.answer(root, msg, text));
          return;
        }
        const followup =
          choice === "A"
            ? "What should users be able to do, and what should they see afterward?"
            : "When does this happen, and what should users see?";
        return yield* operation(() => send(root, "intake-detail-" + msg.id, followup));
      }
      const issue = () =>
        db.prepare("SELECT id FROM intake_mock_issues WHERE root=?").get(root) as
          | { id: number }
          | undefined;
      if (
        issues.row(root)?.confirmed &&
        issues.row(root)?.url &&
        issues.enabledFor(msg.author.userId)
      ) {
        return yield* operation(() => issues.answer(root, msg, text));
      }
      if (choice && !issue()) {
        db.prepare("INSERT OR IGNORE INTO intake_answers VALUES(?,?,?)").run(root, msg.id, choice);
        const summary =
          saved!.kind === "install-demo"
            ? "Demo request: Update the README installation instructions. Acceptance: " +
              installOptions[choice as "A" | "B"]
            : "Demo request: Improve the user workflow. Acceptance: " + demoOptions[choice as "A" | "B"];
        return yield* operation(() =>
          send(
            root,
            "intake-summary-" + msg.id,
            summary + ". If this is correct, mention me here and reply “issue only”. To change it, reply A or B.",
          ),
        );
      }
      if (!isIssueConfirmation(text)) return;
      const latest = db
        .prepare("SELECT choice FROM intake_answers WHERE root=? ORDER BY rowid DESC LIMIT 1")
        .get(root) as { choice: string } | undefined;
      if (!latest) {
        return yield* operation(() =>
          send(
            root,
            "intake-no-choice-" + msg.id,
            "Mention me in this thread and reply A or B so I can summarize the acceptance criteria.",
          ),
        );
      }
      db.prepare("INSERT OR IGNORE INTO intake_mock_issues(root,choice) VALUES(?,?)").run(
        root,
        latest.choice,
      );
      return yield* operation(() =>
        send(
          root,
          "intake-confirm-" + msg.id,
          "Mock issue TEST-" + issue()!.id + " created for this local demo.",
        ),
      );
    });
  }
  return {
    guiding: conversation.guiding,
    recorded: (root: string) => Boolean(question(root)),
    ask: (root: string, requester: string, kind = "goal", request?: string, msg?: LarkMessage) =>
      execute(askProgram(root, requester, kind, request, msg)),
    answer: (root: string, msg: LarkMessage) => execute(answerProgram(root, msg)),
  };
}
