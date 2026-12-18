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
import { isCombinedConfirmation, isIssueConfirmation, issueTitle } from "@caffeine/messaging/github";

const goalQuestion =
  "你希望使用者看到什麼結果，才算這項需求完成？可以選一種方式回答：A.「使用者能完成……」 B.「遇到……時，使用者會看到……」。請在這個討論串 @我，補上具體例子。";
const installOptions = {
  A: "新手能照 README 完成安裝",
  B: "新手能照 README 完成安裝，並用一個指令驗證成功",
};
const installQuestion = [
  "用剛才的 README 安裝例子測試收件流程。對第一次安裝 skill-mono 的人來說，怎樣才算成功？",
  "A. " + installOptions.A,
  "B. " + installOptions.B + "（建議）",
  "請在這個討論串 @我，回 A 或 B。這輪使用模擬 Issue。",
].join("\n");

const demoOptions = {
  A: "使用者能完成主要操作",
  B: "使用者能完成主要操作，並看到成功結果",
};
const demoQuestion = [
  "用這個範例測試收件流程。對使用者來說，怎樣才算成功？",
  "A. " + demoOptions.A,
  "B. " + demoOptions.B + "（建議）",
  "請在這個討論串 @我，回 A 或 B。這輪使用模擬 Issue。",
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
              ? "正在釐清 GitHub Issue：" +
                issues.row(root)!.url +
                "\n" +
                issues.row(root)!.title +
                "\n"
              : "收到確認後，我會在 " + issues.row(root)!.repo + " 開一張 GitHub Issue。") +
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
            (text === "開始實作" || isCombinedConfirmation(text) || /^確認(?:需求)?[。!！]?$/u.test(text) || isIssueConfirmation(text))) {
          return yield* operation(() => send(root, "guide-only-" + msg.id,
            "目前是操作協助，沒有變更後台資料。可在這裡 @我 補充，或說「其實想改功能」。"));
        }
        if (saved!.kind === "github") {
          if (!issues.enabledFor(saved!.requester)) return;
          if (isIssueConfirmation(text) || isCombinedConfirmation(text))
            return yield* operation(() => issues.answer(root, msg, text));
          if (issues.row(root)?.confirmed && !issues.existing(root)) return;
        }
        if (text === "開始實作") return;
        if (/^確認(?:需求)?[。!！]?$/u.test(text) || isIssueConfirmation(text)) {
          return yield* operation(() => conversation.confirm(root, saved!.kind, msg));
        }
        return yield* operation(() => conversation.turn(root, saved!.kind, msg, text));
      }
      const choice = /^(?:選\s*)?([ab])[.。!！]?$/i.exec(text)?.[1]!.toUpperCase();
      if (!["install-demo", "demo"].includes(saved!.kind)) {
        if (!choice) {
          if (saved!.kind === "github")
            return yield* operation(() => issues.answer(root, msg, text));
          return;
        }
        const followup =
          choice === "A"
            ? "使用者要完成哪個操作？完成後能看到什麼？"
            : "在什麼情況下會發生？你預期使用者看到什麼？";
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
            ? "測試需求：更新 skill-mono 的 README 安裝說明。驗收條件：" +
              installOptions[choice as "A" | "B"]
            : "測試需求：改善使用者操作流程。驗收條件：" + demoOptions[choice as "A" | "B"];
        return yield* operation(() =>
          send(
            root,
            "intake-summary-" + msg.id,
            summary + "。如果正確，請在這裡 @我 回「確認，只建 Issue」；要修改可回 A 或 B。",
          ),
        );
      }
      if (!/^確認\s*[,，、]?\s*只建\s*issue[.。!！]?$/iu.test(text)) return;
      const latest = db
        .prepare("SELECT choice FROM intake_answers WHERE root=? ORDER BY rowid DESC LIMIT 1")
        .get(root) as { choice: string } | undefined;
      if (!latest) {
        return yield* operation(() =>
          send(
            root,
            "intake-no-choice-" + msg.id,
            "請先在這個討論串 @我 回 A 或 B，我會整理驗收條件給你確認。",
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
          "模擬 Issue TEST-" + issue()!.id + " 已建好。這次只做本機測試。",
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
