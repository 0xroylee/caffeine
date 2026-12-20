import { test, expect, afterAll } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync, existsSync, readFileSync, mkdirSync, renameSync, chmodSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createAttachments } from "@caffeine/lark/attachments";

const dir = mkdtempSync(join(tmpdir(), "caffeine-attachments-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
function fixture(limits: { maxBytes?: number; maxFiles?: number } = {}) {
  const db = new DatabaseSync(":memory:");
  const contents = new Map<string, { data: Uint8Array; mime?: string }>();
  const sent = new Map<string, string>();
  let downloads = 0;
  const options = { db, dir: join(dir, crypto.randomUUID()), limits,
    async download(_id: string, key: string, _type: "image" | "file", dest: string) {
      downloads++;
      const content = contents.get(key);
      if (!content) throw new Error("fixture failure");
      writeFileSync(dest, content.data);
      return { bytesWritten: content.data.length, ...(content.mime ? { contentType: content.mime } : {}) };
    },
    async send(_root: string, event: string, text: string) {
      if (sent.has(event)) expect(sent.get(event)).toBe(text);
      sent.set(event, text);
      return { state: "sent" as const };
    },
  };
  const store = createAttachments(options);
  const record = (id: string, name: string, data?: string | Uint8Array, type = "file", mime?: string) => {
    if (data !== undefined) contents.set(id, { data: typeof data === "string" ? Buffer.from(data) : data, ...(mime ? { mime } : {}) });
    return store.record("root", { id, rawContentType: type, resources: [{ type, fileKey: id, fileName: name }], content: "" });
  };
  return { db, store, options, record, sent, downloads: () => downloads };
}

test("extracts email and text, records images and binary", async () => {
  const f = fixture();
  f.record("mail", "a.eml", "Subject: Hi\r\n\r\nBody");
  f.record("text", "a.txt", "Text");
  f.record("image", "a.png", Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC", "base64"), "image", "image/png");
  f.record("zip", "a.zip", "zip");
  await f.store.settle("root");
  expect(f.store.rows("root").map((r) => r.state)).toEqual(["ready", "ready", "ready", "ready"]);
  const model = await f.store.forModel("root");
  expect(model.attachments.map((a) => a.status)).toEqual(["readable", "readable", "image", "binary"]);
  expect(model.images).toEqual([f.store.rows("root")[2]!.path!]);
  expect(f.store.render("root").texts.map((a) => a.text)).toEqual([expect.stringContaining("Body"), "Text"]);
  expect(f.store.render("root").index[3]!.status).toBe("Binary (not uploaded)");
  f.db.close();
});

test("size and count boundaries, duplicates and failures", async () => {
  const f = fixture({ maxBytes: 1000, maxFiles: 2 });
  f.record("one", "one.txt", "a".repeat(1000));
  f.record("two", "two.txt", "a".repeat(1001));
  f.record("three", "three.txt", "ignored");
  f.record("two", "two.txt", "a".repeat(1001));
  await f.store.settle("root"); await f.store.settle("root");
  expect(f.store.rows("root").map((r) => r.state)).toEqual(["ready", "too_large", "over_count"]);
  expect(f.downloads()).toBe(2); expect(f.sent.size).toBe(2);
  expect(existsSync(join(f.options.dir, "attachments/root/two/2-two.txt.part"))).toBe(false);
  f.db.close();
  const g = fixture();
  g.record("missing", "missing.txt"); g.record("bad", "bad.txt", Buffer.from([0xff]));
  await g.store.settle("root"); await g.store.settle("root");
  expect(g.store.rows("root").map((r) => r.reason)).toEqual(["Download failed", "Unrecognized text encoding"]);
  expect(g.sent.size).toBe(2); expect(g.downloads()).toBe(2);
  expect(existsSync(g.store.rows("root")[1]!.path!)).toBe(true);
  g.db.close();
});

test("restart retries stale part and extracts downloaded rows without download", async () => {
  const f = fixture();
  f.record("pending", "pending.txt", "new"); f.record("saved", "saved.txt", "unused");
  const folder = join(f.options.dir, "attachments/root/pending");
  const { mkdirSync } = await import("node:fs"); mkdirSync(folder, { recursive: true });
  const part = join(folder, "1-pending.txt.part"); writeFileSync(part, "stale");
  const saved = join(f.options.dir, "saved.txt"); writeFileSync(saved, "already downloaded");
  f.db.prepare("UPDATE lark_attachments SET state='downloaded',path=?,size=18 WHERE message_id='saved'").run(saved);
  const reopened = createAttachments(f.options); await reopened.settle("root");
  expect(f.downloads()).toBe(1); expect(existsSync(part)).toBe(false);
  expect(readFileSync(reopened.rows("root")[0]!.path!, "utf8")).toBe("new");
  expect(reopened.rows("root")[1]!.text).toBe("already downloaded");
  f.db.close();
});

test("model caps each text and total while render retains full text", async () => {
  const f = fixture();
  for (let i = 0; i < 4; i++) f.record(`t${i}`, `${i}.txt`, "x".repeat(50_000));
  await f.store.settle("root");
  const a = (await f.store.forModel("root")).attachments;
  expect(a.map((x) => x.text?.length)).toEqual([40_000, 40_000, 40_000, 0]);
  expect(a.every((x) => x.truncated)).toBe(true);
  expect(f.store.render("root").texts.every((x) => x.text.length === 50_000)).toBe(true);
  f.db.close();
});

test("recovers completed downloads around the final move", async () => {
  const f = fixture();
  f.record("final", "final.txt", "unused");
  f.record("part", "part.txt", "unused");
  f.record("missing", "missing.txt", "downloaded again");
  const { mkdirSync } = await import("node:fs");
  const folder = join(f.options.dir, "recovery"); mkdirSync(folder, { recursive: true });
  const final = join(folder, "final.txt"), partFinal = join(folder, "part.txt"), missing = join(folder, "missing.txt");
  writeFileSync(final, "saved final"); writeFileSync(partFinal + ".part", "saved part");
  for (const [id, path] of [["final", final], ["part", partFinal], ["missing", missing]])
    f.db.prepare("UPDATE lark_attachments SET state='downloaded',path=?,part_path=?,size=10 WHERE message_id=?").run(path!, path! + ".part", id!);
  await f.store.settle("root");
  expect(f.downloads()).toBe(1);
  expect(f.store.rows("root").map((r) => r.text)).toEqual(["saved final", "saved part", "downloaded again"]);
  expect(existsSync(partFinal + ".part")).toBe(false);
  f.db.close();
});

test("adopts a final file after rename before receipt", async () => {
  const f = fixture(); f.record("adopt", "file.txt", "unused");
  const folder = join(f.options.dir, "attachments/root/adopt"); mkdirSync(folder, { recursive: true });
  const path = join(folder, "1-file.txt"); writeFileSync(path, "saved bytes");
  await f.store.settle("root");
  expect(f.downloads()).toBe(0);
  expect(f.store.rows("root")[0]).toMatchObject({ state: "ready", size: 11, content_type: null, text: "saved bytes", path });
  f.db.close();
});

test("commit receipt is synchronous with the rename", async () => {
  const f = fixture(); f.record("commit", "file.txt", "saved", "file", "text/plain");
  let observed: string | undefined;
  const store = createAttachments({ ...f.options, moveSync(from, to) {
    expect(f.store.rows("root")[0]).toMatchObject({ state: "pending", size: 5, content_type: "text/plain" });
    renameSync(from, to);
    queueMicrotask(() => { observed = f.store.rows("root")[0]?.state; });
  } });
  await store.settle("root");
  expect(observed).toBe("downloaded");
  f.db.close();
});

test("completed SDK bytes before receipt get at most one fresh download under option A", async () => {
  const f = fixture(); f.record("probe", "fixture.txt", "Synthetic text");
  const folder = join(f.options.dir, "attachments/root/probe"); mkdirSync(folder, { recursive: true });
  // A completed part is indistinguishable from an interrupted transfer before the commit.
  writeFileSync(join(folder, "1-fixture.txt.part"), "Synthetic text");
  await createAttachments(f.options).settle("root");
  expect(f.downloads()).toBe(1);
  expect(f.store.rows("root")[0]).toMatchObject({ state: "ready", text: "Synthetic text" });
  expect(existsSync(join(folder, "1-fixture.txt"))).toBe(true);
  f.db.close();
});

test("image bytes govern resource and file classification across MIME types", async () => {
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC", "base64");
  const jpeg = Buffer.from("/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAABAAEDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwDi6KKK+ZP3E//Z", "base64");
  for (const type of ["image", "file"]) for (const mime of ["image/png", "application/octet-stream", undefined]) {
    const f = fixture(); f.record("matrix", "photo", png, type, mime);
    await f.store.settle("root");
    expect(f.store.rows("root")[0]).toMatchObject({ state: "ready", kind: "image", content_type: "image/png", name: "photo.png" });
    expect((await f.store.forModel("root")).images).toHaveLength(1);
    f.db.close();
  }
  const f = fixture();
  f.record("wrong", "photo.png", jpeg, "file", "image/png");
  f.record("badfile", "bad.png", "not an image", "file", "image/png");
  f.record("badimage", "image-3", "not an image", "image", "image/png");
  f.record("conflict", "conflict.txt", "not an image", "file", "image/png");
  await f.store.settle("root"); await f.store.settle("root");
  expect(f.store.rows("root")[0]).toMatchObject({ kind: "image", content_type: "image/jpeg", name: "photo.png.jpg" });
  expect(f.store.rows("root")[1]).toMatchObject({ state: "ready", kind: "binary" });
  expect(f.store.rows("root")[2]).toMatchObject({ state: "failed", reason: "Unrecognized image format" });
  expect(f.store.rows("root")[3]).toMatchObject({ state: "ready", kind: "binary" });
  expect(f.sent.size).toBe(1); expect((await f.store.forModel("root")).images).toHaveLength(1);
  f.db.close();
});

test("recovers extension rename before receipt without another download", async () => {
  const f = fixture(); f.record("photo", "image-1", "unused", "image");
  const folder = join(f.options.dir, "attachments/root/photo"); mkdirSync(folder, { recursive: true });
  const path = join(folder, "1-image-1");
  writeFileSync(path + ".png", Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC", "base64"));
  f.db.prepare("UPDATE lark_attachments SET state='downloaded',path=?,size=8 WHERE message_id='photo'").run(path);
  await f.store.settle("root");
  expect(f.downloads()).toBe(0);
  expect(f.store.rows("root")[0]).toMatchObject({ state: "ready", path: path + ".png", name: "image-1.png", content_type: "image/png" });
  f.db.close();
});

 test("adopts stored MIME and restores private mode on restart", async () => {
  for (const [id, mime, body, kind] of [["mail", "message/rfc822", "Subject: Hello\r\n\r\nMail body", "eml"], ["csv", "text/csv", "a,b\n1,2", "text"]] as const) {
    const f = fixture(); f.record(id, id, "unused");
    const folder = join(f.options.dir, "attachments/root", id); mkdirSync(folder, { recursive: true });
    const path = join(folder, `1-${id}`); writeFileSync(path, body); chmodSync(path, 0o644);
    f.db.prepare("UPDATE lark_attachments SET size=?,content_type=? WHERE message_id=?").run(Buffer.byteLength(body), mime, id);
    await f.store.settle("root");
    expect(f.downloads()).toBe(0);
    expect(f.store.rows("root")[0]).toMatchObject({ state: "ready", kind, content_type: mime, size: Buffer.byteLength(body), text: expect.stringContaining(id === "mail" ? "Mail body" : "1,2") });
    expect(statSync(path).mode & 0o777).toBe(0o600);
    f.db.close();
  }
});

test("restores private mode for a downloaded row", async () => {
  const f = fixture(); f.record("savedmode", "file.txt", "unused");
  const path = join(f.options.dir, "saved.txt"); mkdirSync(f.options.dir, { recursive: true });
  writeFileSync(path, "saved"); chmodSync(path, 0o644);
  f.db.prepare("UPDATE lark_attachments SET state='downloaded',path=?,size=5 WHERE message_id='savedmode'").run(path);
  await f.store.settle("root");
  expect(f.store.rows("root")[0]).toMatchObject({ state: "ready", text: "saved" });
  expect(statSync(path).mode & 0o777).toBe(0o600);
  expect(f.downloads()).toBe(0); f.db.close();
});

test("rejects unsupported image headers for resources and files", async () => {
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC", "base64");
  const wrongLength = Buffer.from(png); wrongLength.writeUInt32BE(12, 8);
  const animated = Buffer.concat([png.subarray(0, 33), Buffer.from("000000086163544c000000010000000000000000", "hex"), png.subarray(33)]);
  const invalid = [png.subarray(0, 8), wrongLength, animated, Buffer.from("ffd8fff7", "hex"), Buffer.from("4749463839", "hex"), Buffer.from("5249464600000000574542", "hex")];
  for (const [i, bytes] of invalid.entries()) {
    const f = fixture(); f.record(`image${i}`, "photo", bytes, "image"); f.record(`file${i}`, "photo.png", bytes);
    await f.store.settle("root"); await f.store.settle("root");
    expect(f.store.rows("root")[0]).toMatchObject({ state: "failed", reason: "Unrecognized image format" });
    expect(f.store.rows("root")[1]).toMatchObject({ state: "ready", kind: "binary" });
    expect(f.sent.size).toBe(1); expect((await f.store.forModel("root")).images).toEqual([]);
    expect(f.store.render("root").index[0]!.status).toContain("Needs review"); f.db.close();
  }
});

test("valid image formats reach the model", async () => {
  const f = fixture();
  f.record("PNG", "png", Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC", "base64"), "image");
  f.record("JPEG", "jpeg", Buffer.from("/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAABAAEDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwDi6KKK+ZP3E//Z", "base64"), "image");
  f.record("GIF", "gif", Buffer.from("R0lGODdhAQABAIEAAP8AAAAAAAAAAAAAACwAAAAAAQABAAAIBAABBAQAOw==", "base64"), "image");
  f.record("WEBP", "webp", Buffer.from("UklGRjwAAABXRUJQVlA4IDAAAADQAQCdASoBAAEAAUAmJaACdLoB+AADsAD+8ut//NgVzXPv9//S4P0uD9Lg/9KQAAA=", "base64"), "image");
  await f.store.settle("root");
  expect(f.store.rows("root").every((row) => row.state === "ready" && row.kind === "image")).toBe(true);
  expect((await f.store.forModel("root")).images).toHaveLength(4); f.db.close();
});
