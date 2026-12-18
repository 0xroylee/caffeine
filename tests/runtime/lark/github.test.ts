import { expect, test } from "bun:test";
import { DatabaseSync } from "node:sqlite";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { githubTracker } from "../../../packages/messaging/src/github.ts";
import { createIssueFlow } from "../../../plugins/lark/src/github.ts";

test("GitHub tracker uses a private temporary body and cleans it up", async () => {
  const dir = mkdtempSync(join(tmpdir(), "caffeine-github-"));
  const previousPath = process.env.PATH;
  try {
    const record = join(dir, "record.json");
    writeFileSync(join(dir, "gh"), `#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2);
if (args[0] === "api") { console.log("https://github.com/demo/product/issues/17"); }
else {
  const file = args[args.indexOf("--body-file") + 1];
  fs.writeFileSync(${JSON.stringify(record)}, JSON.stringify({ file, body: fs.readFileSync(file, "utf8"), mode: fs.statSync(file).mode & 0o777 }));
  console.log("https://github.com/demo/product/issues/17");
}
`, { mode: 0o700 });
    process.env.PATH = dir + delimiter + (previousPath ?? "");
    const tracker = githubTracker("demo/product");
    expect(await tracker.find("marker")).toBe("https://github.com/demo/product/issues/17");
    expect(await tracker.create("Title", "Body")).toBe("https://github.com/demo/product/issues/17");
    const observed = JSON.parse(readFileSync(record, "utf8"));
    expect(observed.body).toBe("Body");
    expect(observed.mode).toBe(0o600);
    expect(existsSync(observed.file)).toBe(false);
  } finally {
    if (previousPath === undefined) delete process.env.PATH;
    else process.env.PATH = previousPath;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("confirmed GitHub issue is reused on repeated confirmation", async () => {
  const db = new DatabaseSync(":memory:");
  try {
    let creates = 0;
    const tracker = { repo: "demo/product", find: async () => null,
      create: async () => { creates++; return "https://github.com/demo/product/issues/17"; } };
    const send = async () => ({ state: "sent", sentAt: 100, messageId: "summary" });
    const flow = createIssueFlow(db, send, tracker, "user", "namespace");
    flow.begin("root", "Title", "Request");
    await flow.summarize("root", { id: "summary-event", author: { userId: "user" }, raw: { createTime: 10 } }, "Acceptance");
    const message = { id: "confirm", author: { userId: "user" }, raw: { createTime: 101 } };
    expect((await flow.answer("root", message, "確認，只建 Issue"))?.url).toBe("https://github.com/demo/product/issues/17");
    await flow.answer("root", message, "確認，只建 Issue");
    expect(creates).toBe(1);
  } finally { db.close(); }
});

test("lost create response reconciles the existing claim without creating twice", async () => {
  const db = new DatabaseSync(":memory:");
  try {
    let creates = 0;
    let visible = false;
    const events: string[] = [];
    const tracker = { repo: "demo/product",
      find: async () => visible ? "https://github.com/demo/product/issues/17" : null,
      create: async () => { creates++; throw new Error("lost response"); } };
    const send = async (_root: string, event: string) => {
      events.push(event);
      return { state: "sent", sentAt: 100, messageId: "summary" };
    };
    const flow = createIssueFlow(db, send, tracker, "user", "namespace");
    flow.begin("root", "Title", "Request");
    const msg = { id: "confirm", author: { userId: "user" }, raw: { createTime: 101 } };
    await flow.answer("root", msg, "確認，只建 Issue");
    expect(creates).toBe(0);
    await flow.summarize("root", { ...msg, id: "summary-event", raw: { createTime: 10 } }, "Accept");
    await expect(flow.answer("root", { ...msg, id: "second" }, "確認，只建 Issue"))
      .rejects.toThrow("lost response");
    expect(events).toContain("github-unverified-second");
    visible = true;
    const recovered = await flow.answer("root", { ...msg, id: "third" }, "確認，只建 Issue");
    expect(recovered?.url).toBe("https://github.com/demo/product/issues/17");
    expect(creates).toBe(1);
  } finally { db.close(); }
});

test("combined approval requires the offered current summary and recovers the same filing", async () => {
  const db = new DatabaseSync(":memory:");
  try {
    let creates = 0, url: string | null = null, failLink = true;
    const tracker = { repo: "demo/product", find: async () => url, create: async () => { creates++; return url = "https://github.com/demo/product/issues/1"; } };
    const send = async (_root: string, event: string) => {
      if (event === "github-link-valid" && failLink) { failLink = false; throw new Error("interrupted before link"); }
      return { state: "sent", sentAt: 100, messageId: event };
    };
    const open = (enabled: boolean) => createIssueFlow(db, send, tracker, "user", "namespace", undefined, Date.now, enabled);
    const msg = (id: string, time: number, parent?: string) => ({ id, author: { userId: "user" }, raw: { createTime: time, ...(parent ? { replyToMessageId: parent } : {}) } });
    let flow = open(false);
    flow.begin("root", "Title", "Request");
    await flow.summarize("root", msg("old", 10), "Old acceptance");
    flow = open(true);
    await flow.answer("root", msg("old-command", 101), "confirm and start");
    expect(creates).toBe(0);
    await flow.summarize("root", msg("new", 20), "New acceptance");
    await flow.answer("root", msg("old-command", 102), "confirm and start");
    await flow.answer("root", msg("wrong-parent", 102, "github-summary-old"), "確認並開始");
    expect(creates).toBe(0);
    await expect(flow.answer("root", msg("valid", 102, "github-summary-new"), "確認並開始")).rejects.toThrow("interrupted before link");
    expect(creates).toBe(1);
    flow = open(true);
    const recovered = await flow.answer("root", msg("valid", 102, "github-summary-new"), "確認並開始");
    expect(recovered?.url).toBe(url);
    expect(creates).toBe(1);
    await flow.answer("root", msg("another", 103), "確認並開始");
    expect(creates).toBe(1);
  } finally { db.close(); }
});

test("withdrawal survives an in-flight summary receipt and replacement, while lost replies recover", async () => {
  const db = new DatabaseSync(":memory:");
  try {
    let creates = 0, pending = true;
    const gate = Promise.withResolvers<void>();
    const tracker = { repo: "demo/product", find: async () => null,
      create: async () => { creates++; return "https://github.com/demo/product/issues/1"; } };
    const send = async (_root: string, event: string) => {
      if (event === "github-summary-inflight") await gate.promise;
      if (event === "github-summary-recover" && pending) { pending = false; return { state: "pending" }; }
      return { state: "sent", sentAt: 100, messageId: event };
    };
    const open = () => createIssueFlow(db, send, tracker, "user", "namespace", undefined, Date.now, true);
    const msg = (id: string, time: number) => ({ id, author: { userId: "user" }, raw: { createTime: time } });
    let flow = open();
    flow.begin("root", "Title", "Request");
    const inFlight = flow.summarize("root", msg("inflight", 10), "Old brief");
    flow.invalidateSummary("root");
    gate.resolve();
    await inFlight;
    expect(flow.row("root")?.summary_sent).toBe(0);
    flow = open();
    await flow.summarize("root", msg("inflight", 10), "Old brief");
    await flow.answer("root", msg("old-approval", 101), "確認，只建 Issue");
    expect(creates).toBe(0);
    await flow.summarize("root", msg("recover", 20), "New brief");
    expect(flow.row("root")?.summary_sent).toBe(0);
    flow = open();
    await flow.summarize("root", msg("recover", 20), "New brief");
    expect(flow.row("root")?.summary_sent).toBe(1);
    await flow.summarize("root", msg("inflight", 10), "Old brief");
    expect(flow.row("root")?.accepted).toBe("New brief");
    await flow.answer("root", msg("new-approval", 101), "確認並開始");
    expect(creates).toBe(1);
  } finally { db.close(); }
});

test("replacing a linked issue snapshot cannot revive the old summary event", async () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec("CREATE TABLE grill_turns(root TEXT); CREATE TABLE grill_threads(root TEXT,request TEXT)");
    const tracker = { repo: "demo/product", find: () => null, create: () => "https://github.com/demo/product/issues/1" };
    const flow = createIssueFlow(db, async (_root, event) => ({ state: "sent", sentAt: 100, messageId: event }), tracker, "user", "namespace", undefined, Date.now, true);
    const msg = (id: string, time: number) => ({ id, author: { userId: "user" }, raw: { createTime: time } });
    const url = "https://github.com/demo/product/issues/1";
    flow.claimExisting("root", url);
    flow.setSnapshot("root", url, { title: "Title", body: "Original", open: true });
    await flow.summarize("root", msg("original", 10), "Original brief");
    flow.setSnapshot("root", url, { title: "Title", body: "Replaced", open: true });
    await flow.summarize("root", msg("original", 10), "Original brief");
    expect(flow.confirmExisting("root", msg("early", 101))).toBe(false);
    await flow.summarize("root", msg("replacement", 20), "Replacement brief");
    expect(flow.confirmExisting("root", msg("fresh", 101))).toBe(true);
  } finally { db.close(); }
});

test("GitHub comment API uses validated URL, marker and private body file", async () => {
  const dir = mkdtempSync(join(tmpdir(), "caffeine-github-comments-"));
  const previousPath = process.env.PATH;
  try {
    const record = join(dir, "record.json");
    writeFileSync(join(dir, "gh"), `#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2);
const post = args.includes("POST");
const entry = { args };
if (post) { const file = args[args.indexOf("-F") + 1].slice(6); entry.body = fs.readFileSync(file, "utf8"); entry.mode = fs.statSync(file).mode & 511; entry.file = file; }
fs.appendFileSync(${JSON.stringify(record)}, JSON.stringify(entry) + "\\n");
console.log("https://github.com/demo/product/issues/17#issuecomment-123");
`, { mode: 0o700 });
    process.env.PATH = dir + delimiter + (previousPath ?? "");
    const tracker = githubTracker("demo/product");
    const url = "https://github.com/demo/product/issues/17";
    expect(await tracker.findComment!(url, 'marker "x"')).toBe(url + "#issuecomment-123");
    expect(await tracker.comment!(url, "Body")).toBe(url + "#issuecomment-123");
    const [find, post] = readFileSync(record, "utf8").trim().split("\n").map((line) => JSON.parse(line));
    expect(find.args.slice(0, 5)).toEqual(["api", "--hostname", "github.com", "--paginate", "repos/demo/product/issues/17/comments"]);
    expect(find.args.at(-1)).toContain('contains("marker \\"x\\"")');
    expect(post.args.slice(0, 6)).toEqual(["api", "--hostname", "github.com", "-X", "POST", "repos/demo/product/issues/17/comments"]);
    expect(post.body).toBe("Body"); expect(post.mode).toBe(0o600); expect(existsSync(post.file)).toBe(false);
    expect(() => tracker.findComment!(url + "?bad", "marker")).toThrow();
  } finally {
    if (previousPath === undefined) delete process.env.PATH; else process.env.PATH = previousPath;
    rmSync(dir, { recursive: true, force: true });
  }
});
