import { test, expect, afterAll } from "bun:test";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { createAttachments } from "../../../plugins/lark/src/attachments.ts";
import { createIssueFlow, renderAttachments } from "../../../plugins/lark/src/github.ts";
const dir = mkdtempSync(join(tmpdir(), "caffeine-issue-attachments-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const msg = (id: string, time = 101) => ({ id, author: { userId: "user" }, raw: { createTime: time } });
const send = async () => ({ state: "sent", sentAt: 100, messageId: "summary" });
test("render index, safe fences, overflow and lossless parts", () => {
  const long = "abcdef".repeat(12000);
  const data = { index: [
    { name: "a<@x>.txt", type: "text", size: 10, status: "Readable", path: "/tmp/a" },
    { name: "image.png", type: "image", size: 42, status: "Image (not uploaded)", path: "/tmp/image" },
    { name: "archive.zip", type: "binary", size: 33, status: "Binary (not uploaded)", path: "/tmp/zip" },
    { name: "bad", type: "text", size: null, status: "Needs review (需检查): bad", path: null },
    { name: "big", type: "file", size: 2000, status: "big is too large; not processed", path: null },
    { name: "many", type: "file", size: null, status: "many exceeds the 20-file limit; not processed", path: null },
  ], texts: [{ name: "a<@x>.txt", text: "hello ``` @user" }] };
  const small = renderAttachments(data, "ns", "root", 100);
  expect(small.section).toContain("````\nhello ``` @user\n````");
  for (const entry of data.index) expect(small.section).toContain(entry.status);
  expect(small.section).toContain("10 B"); expect(small.section).toContain("/tmp/image");
  const large = renderAttachments({ ...data, texts: [{ name: "long.txt", text: long }] }, "ns", "root", 100);
  expect(large.section).toContain("Full text of 1 attachments is in the comments below.");
  expect(large.comments.length).toBeGreaterThan(1);
  expect(large.comments.every((v) => v.length <= 60000)).toBe(true);
  const chunks = [...large.comments.join("\n").matchAll(/### long\\.txt \(part \d+\/\d+\)\n\n```\n([\s\S]*?)\n```/g)].map((m) => m[1]).join("");
  expect(chunks).toBe(long);
  for (const [part, body] of large.comments.entries()) expect(body).toContain(createHash("sha256").update(JSON.stringify(["ns", "root", part])).digest("hex"));
});

test("old body unchanged and comment claim recovers without duplicates after restart", async () => {
  const db = new DatabaseSync(join(dir, "issues.sqlite"));
  const data = new Map<string, string>();
  const store = createAttachments({ db, dir, send, async download(_id, key, _type, dest) { const content = data.get(key)!; writeFileSync(dest, content); return { bytesWritten: Buffer.byteLength(content), contentType: "text/plain" }; } });
  let issue: { body: string; url: string } | undefined;
  const comments: Array<{ body: string; url: string }> = [];
  let hide = true;
  const tracker = { repo: "demo/product", find: () => issue?.url ?? null,
    create: (_title: string, body: string) => { issue = { body, url: "https://github.com/demo/product/issues/1" }; return issue.url; },
    findComment: (_url: string, marker: string) => hide ? null : comments.find((c) => c.body.includes(marker))?.url ?? null,
    comment: (url: string, body: string) => { const result = `${url}#issuecomment-${comments.length + 1}`; comments.push({ body, url: result }); throw new Error("lost response"); },
  };
  let flow = createIssueFlow(db, send, tracker, "user", "ns", store);
  flow.begin("root", "Title", "Request");
  data.set("key", "x".repeat(70000));
  store.record("root", { id: "file", rawContentType: "file", resources: [{ type: "file", fileKey: "key", fileName: "big.txt" }], content: "" });
  await flow.summarize("root", msg("summary", 10), "Acceptance");
  await expect(flow.answer("root", msg("confirm"), "確認，只建 Issue")).rejects.toThrow("lost response");
  expect(issue!.body).toContain("Full text of 1 attachments"); expect(comments.length).toBe(1);
  hide = false;
  flow = createIssueFlow(db, send, tracker, "user", "ns", store);
  await flow.answer("root", msg("retry", 102), "確認，只建 Issue");
  await flow.answer("root", msg("again", 103), "確認，只建 Issue");
  expect(comments.length).toBe(2);
  expect(new Set(comments.map((c) => c.url)).size).toBe(2);
  const oldDb = new DatabaseSync(":memory:");
  let oldBody = "";
  const old = createIssueFlow(oldDb, send, { repo: "demo/product", find: () => null, create: (_title, body) => { oldBody = body; return "url"; } }, "user", "ns");
  old.begin("old", "Title", "Request"); await old.summarize("old", msg("s", 10), "Acceptance"); await old.answer("old", msg("c"), "確認，只建 Issue");
  const marker = createHash("sha256").update(JSON.stringify(["ns", "old", "demo/product"])).digest("hex");
  expect(oldBody).toBe(`Request\n\n## Acceptance\n\nAcceptance\n\n<!-- coffee-bean-intake ${marker} -->`);
  oldDb.close(); db.close();
});

test("unclaimed publication rebuilds attachment section after restart", async () => {
  const dbPath = join(dir, "restart.sqlite");
  let db = new DatabaseSync(dbPath);
  let calls = 0;
  const options = (db: DatabaseSync) => ({ db, dir: join(dir, "restart"), send, async download(_id: string, _key: string, _type: "image" | "file", dest: string) { calls++; writeFileSync(dest, "Saved text"); return { bytesWritten: 10, contentType: "text/plain" }; } });
  let store = createAttachments(options(db));
  store.record("root", { id: "file", rawContentType: "file", resources: [{ type: "file", fileKey: "key", fileName: "saved.txt" }], content: "" });
  await store.settle("root");
  let body = "";
  const tracker = { repo: "demo/product", find: () => null, create: (_title: string, value: string) => { body = value; return "https://github.com/demo/product/issues/5"; } };
  let flow = createIssueFlow(db, send, tracker, "user", "ns", store);
  flow.begin("root", "Title", "Request"); await flow.summarize("root", msg("s", 10), "Acceptance");
  db.close(); db = new DatabaseSync(dbPath); store = createAttachments(options(db));
  flow = createIssueFlow(db, send, tracker, "user", "ns", store);
  await flow.answer("root", msg("confirm"), "確認，只建 Issue");
  expect(body).toContain("Saved text"); expect(calls).toBe(1);
  db.close();
});

async function claimedCommentFixture(label: string, claimedAt: number | null) {
  const dbPath = join(dir, `claim-${label}.sqlite`);
  let db = new DatabaseSync(dbPath);
  // Exercise migration of a database created before claimed_at existed.
  db.exec("CREATE TABLE github_attachment_comments(root TEXT NOT NULL, part INTEGER NOT NULL, body TEXT NOT NULL, claimed INTEGER NOT NULL DEFAULT 0, url TEXT, PRIMARY KEY(root,part))");
  let time = 1_000_000;
  const comments: Array<{ body: string; url: string }> = [];
  const tracker = {
    repo: "demo/product", find: () => null, create: () => { throw new Error("issue create must not run"); },
    findComment: (_url: string, marker: string) => comments.find((c) => c.body.includes(marker))?.url ?? null,
    comment: (url: string, body: string) => { const result = `${url}#issuecomment-${comments.length + 1}`; comments.push({ body, url: result }); return result; },
  };
  let flow = createIssueFlow(db, send, tracker, "user", "ns", undefined, () => time);
  flow.begin("root", "Title", "Request");
  await flow.summarize("root", msg("summary", 10), "Acceptance");
  db.prepare("UPDATE github_intake SET confirmed=1,claimed=1,url=? WHERE root=?").run("https://github.com/demo/product/issues/1", "root");
  const marker = createHash("sha256").update(JSON.stringify(["ns", "root", 0])).digest("hex");
  db.prepare("INSERT INTO github_attachment_comments(root,part,body,claimed,claimed_at) VALUES(?,0,?,1,?)").run("root", `text <!-- coffee-bean-attachment ${marker} -->`, claimedAt);
  db.close();
  db = new DatabaseSync(dbPath);
  flow = createIssueFlow(db, send, tracker, "user", "ns", undefined, () => time);
  return { db, flow, comments, advance: (ms: number) => { time += ms; } };
}

test("old pre-POST comment claim recovers once after restart", async () => {
  const f = await claimedCommentFixture("old", 939_000);
  try {
    await f.flow.answer("root", msg("retry"), "確認，只建 Issue");
    expect(f.comments.length).toBe(1);
    expect((f.db.prepare("SELECT url FROM github_attachment_comments WHERE root='root'").get() as { url: string }).url).toBe(f.comments[0]!.url);
    await f.flow.answer("root", msg("again"), "確認，只建 Issue");
    expect(f.comments.length).toBe(1);
  } finally { f.db.close(); }
});

test("recent comment claim waits until the 60-second threshold", async () => {
  const f = await claimedCommentFixture("recent", 990_000);
  try {
    await expect(f.flow.answer("root", msg("retry"), "確認，只建 Issue")).rejects.toThrow("pending reconciliation");
    expect(f.comments.length).toBe(0);
    f.advance(50_000);
    await f.flow.answer("root", msg("later"), "確認，只建 Issue");
    expect(f.comments.length).toBe(1);
  } finally { f.db.close(); }
});

test("legacy claimed comment without timestamp is eligible for retry", async () => {
  const f = await claimedCommentFixture("legacy", null);
  try {
    await f.flow.answer("root", msg("retry"), "確認，只建 Issue");
    await f.flow.answer("root", msg("again"), "確認，只建 Issue");
    expect(f.comments.length).toBe(1);
  } finally { f.db.close(); }
});

test("overflow budgets preserve text and index across boundary inputs", () => {
  const baseLength = 350;
  for (const count of [1, 20, 400]) for (const length of [19_999, 20_000, 59_000, 60_000, 200_000]) for (const shape of ["ticks", "mixed"]) {
    const text = shape === "ticks" ? "`".repeat(length) : ("abc😀`".repeat(Math.ceil(length / 6))).slice(0, length);
    const index = Array.from({ length: count }, (_, i) => ({ name: `fixture${i}${"x".repeat(180)}`, type: "text", size: 1, status: "Readable", path: `/tmp/fixture-${i}` }));
    const data = { index, texts: [{ name: "payload", text }] };
    const rendered = renderAttachments(data, "ns", "root", baseLength);
    expect(renderAttachments(data, "ns", "root", baseLength)).toEqual(rendered);
    expect(baseLength + "## Attachments\n\n".length + rendered.section.length + 2).toBeLessThanOrEqual(60_000);
    for (const [part, comment] of rendered.comments.entries()) {
      expect(comment.length).toBeLessThanOrEqual(60_000);
      const hash = createHash("sha256").update(JSON.stringify(["ns", "root", part])).digest("hex");
      expect(comment.endsWith(`<!-- coffee-bean-attachment ${hash} -->`)).toBe(true);
    }
    const all = [rendered.section, ...rendered.comments].join("\n\n");
    for (const item of index) expect(all).toContain(`- ${item.name} —`);
    const chunks = [...all.matchAll(/### payload(?: \(part \d+\/\d+\))?\n\n(`{3,}|~{3,})\n([\s\S]*?)\n\1(?=\n|$)/g)].map((match) => match[2]).join("");
    expect(chunks).toBe(text);
  }
});

test("long displayed names are shortened without losing host paths", () => {
  const name = "a".repeat(70_000);
  const data = { index: [{ name, type: "file", size: 1, status: `${name} exceeds the 20-file limit; not processed`, path: "/tmp/host-path" }], texts: [] };
  const result = renderAttachments(data, "ns", "root", 100);
  expect(result.section).toContain("Attachment list");
  expect(result.comments.every((comment) => comment.length <= 60_000)).toBe(true);
  expect(result.comments.join("")).toContain("…");
  expect(result.comments.join("")).toContain("host path: `/tmp/host-path`");
});

test("extreme runs of both fence characters still fit and reconstruct", () => {
  const text = "`".repeat(60_000) + "~".repeat(60_000);
  const data = { index: [{ name: "payload", type: "text", size: text.length, status: "Readable", path: "/tmp/payload" }], texts: [{ name: "payload", text }] };
  const result = renderAttachments(data, "ns", "root", 100);
  expect(result.comments.every((comment) => comment.length <= 60_000)).toBe(true);
  const chunks = [...result.comments.join("\n").matchAll(/### payload \(part \d+\/\d+\)\n\n(`{3,})\n([\s\S]*?)\n\1(?=\n|$)/g)].map((m) => m[2]).join("");
  expect(chunks).toBe(text);
});

test("chunk boundaries keep surrogate pairs together", () => {
  const text = "x" + "😀".repeat(40_000);
  const data = { index: [{ name: "payload", type: "text", size: 1, status: "Readable", path: "/tmp/payload" }], texts: [{ name: "payload", text }] };
  const result = renderAttachments(data, "ns", "root", 100);
  const chunks = [...result.comments.join("\n").matchAll(/### payload \(part \d+\/\d+\)\n\n(`{3,})\n([\s\S]*?)\n\1(?=\n|$)/g)].map((m) => m[2]!);
  expect(chunks.join("")).toBe(text);
  for (const chunk of chunks) {
    expect(/^[\uDC00-\uDFFF]/.test(chunk)).toBe(false);
    expect(/[\uD800-\uDBFF]$/.test(chunk)).toBe(false);
  }
});
