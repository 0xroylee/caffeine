import { expect, test } from "bun:test";
import { DatabaseSync } from "node:sqlite";
import { createIntake } from "@caffeine/lark/intake";
import { createIssueFlow } from "@caffeine/lark/github";
import type { LarkMessage } from "@caffeine/lark/grill-flow";

function message(id: string, text: string, time: number, user = "owner", parent?: string): LarkMessage {
  return { id, text, author: { userId: user }, raw: { createTime: time,
    ...(parent === undefined ? {} : { replyToMessageId: parent }) } };
}
function fixture() {
  const db = new DatabaseSync(":memory:");
  const sent: Array<{ root: string; event: string; text: string; messageId: string }> = [];
  const send = async (root: string, event: string, text: string) => {
    const messageId = "sent-" + (sent.length + 1);
    sent.push({ root, event, text, messageId });
    return { state: "sent", sentAt: 100 + sent.length, messageId };
  };
  let creates = 0;
  const tracker = { repo: "demo/product", find: async () => null,
    create: async () => { creates++; return "https://github.com/demo/product/issues/17"; } };
  const issues = createIssueFlow(db, send, tracker, "owner", "fixture");
  return { db, sent, send, issues, creates: () => creates };
}

test("demo choices require confirmation and create one mock issue", async () => {
  const f = fixture();
  try {
    const intake = createIntake(f.db, f.send, f.issues);
    await intake.ask("root", "owner", "install-demo", "request");
    expect(f.sent.at(-1)?.text).toContain("A new user can follow the README");
    await intake.answer("root", message("wrong", "B", 200, "other"));
    expect(f.sent).toHaveLength(1);
    await intake.answer("root", message("choice", "選 B", 200));
    expect(f.sent.at(-1)?.text).toContain("verify the installation with one command");
    await intake.answer("root", message("confirmation", "確認，只建 Issue", 201));
    await intake.answer("root", message("confirmation-again", "確認，只建 Issue", 202));
    expect(f.sent.at(-1)?.text).toContain("Mock issue TEST-1 created");
    expect(f.db.prepare("SELECT count(*) AS count FROM intake_mock_issues").get()?.count).toBe(1);
    expect(f.creates()).toBe(0);
  } finally { f.db.close(); }
});

test("grill revision failure invalidates the earlier approval and preserves retry history", async () => {
  const f = fixture();
  try {
    const calls: Array<{ answer: string | null; history: Array<{answer: unknown; decision: unknown}> }> = [];
    let fail = true;
    const grill = async (input: { answer: string | null; history: Array<{answer: unknown; decision: unknown}> }) => {
      calls.push(input);
      if (input.answer === null) return { questions: [{ question: "Which scope?", options: ["A", "B"] }] };
      if (input.answer === "revision" && fail) { fail = false; throw new Error("unavailable"); }
      return { brief: input.answer === "revision" ? "Revised brief" : "First brief" };
    };
    const intake = createIntake(f.db, f.send, f.issues, grill);
    await intake.ask("root", "owner", "github", "Refund request", message("root", "Refund request", 10));
    expect(f.sent.at(-1)?.text).toContain("Which scope?");
    await intake.answer("root", message("answer", "chosen", 20));
    expect(f.sent.at(-1)?.text).toContain("First brief");
    const old = f.sent.at(-1)!.messageId;
    await intake.answer("root", message("revision-failed", "revision", 30));
    expect(f.sent.at(-1)?.text).toContain("retry");
    await intake.answer("root", message("old-approval", "確認，只建 Issue", 300, "owner", old));
    expect(f.creates()).toBe(0);
    await intake.answer("root", message("revision-retry", "revision", 40));
    expect(f.sent.at(-1)?.text).toContain("Revised brief");
    expect(calls.at(-1)?.history.some(turn => turn.answer === "chosen")).toBe(true);
    const current = f.sent.at(-1)!.messageId;
    await intake.answer("root", message("confirm", "確認，只建 Issue", 400, "owner", current));
    await intake.answer("root", message("confirm-again", "確認，只建 Issue", 401));
    expect(f.creates()).toBe(1);
  } finally { f.db.close(); }
});

test("Board-only grill requires a current summary and the original requester", async () => {
  const f = fixture();
  try {
    const grill = async () => ({ brief: "Customers see the schedule in UTC." });
    const intake = createIntake(f.db, f.send, f.issues, grill);
    await intake.ask("root", "teammate", "goal", "Schedule", message("root", "Schedule", 10, "teammate"));
    const summary = f.sent.at(-1)!.messageId;
    await intake.answer("root", message("owner", "確認需求", 200, "owner", summary));
    expect(f.sent).toHaveLength(1);
    await intake.answer("root", message("early", "確認需求", 50, "teammate", summary));
    expect(f.sent.at(-1)?.text).toContain("Answer the questions first");
    await intake.answer("root", message("valid", "確認需求", 200, "teammate", summary));
    expect(f.sent.at(-1)?.text).toContain("Brief confirmed");
    await intake.answer("root", message("issue", "確認，只建 Issue", 201, "teammate"));
    expect(f.sent.at(-1)?.text).toContain("stays on Board");
    expect(f.creates()).toBe(0);
  } finally { f.db.close(); }
});

test("failed setup rolls back the question and grill thread together", async () => {
  const f = fixture();
  try {
    const issues = { ...f.issues, begin: () => { throw new Error("fixture failure"); } };
    const grill = async () => ({ brief: "ready" });
    const intake = createIntake(f.db, f.send, issues, grill);
    await expect(intake.ask("root", "owner", "github", "request", message("root", "request", 10)))
      .rejects.toThrow("fixture failure");
    expect(f.db.prepare("SELECT count(*) AS count FROM intake_questions").get()?.count).toBe(0);
    expect(f.db.prepare("SELECT count(*) AS count FROM grill_threads").get()?.count).toBe(0);
  } finally { f.db.close(); }
});

test("synchronous injected model, send and tracker callbacks remain supported", async () => {
  const db = new DatabaseSync(":memory:");
  try {
    const send = () => ({ state: "sent", sentAt: 100, messageId: "summary" });
    const tracker = { repo: "demo/product", find: () => null,
      create: () => "https://github.com/demo/product/issues/17" };
    const issues = createIssueFlow(db, send, tracker, "owner", "fixture");
    const intake = createIntake(db, send, issues, () => ({ brief: "Acceptance" }));
    await intake.ask("root", "owner", "github", "Request", message("root", "Request", 10));
    const result = await intake.answer("root", message("confirm", "確認，只建 Issue", 200));
    expect(result?.url).toBe("https://github.com/demo/product/issues/17");
  } finally { db.close(); }
});
