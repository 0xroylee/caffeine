import { createHash } from "node:crypto";
import { chmodSync, closeSync, existsSync, openSync, readSync, renameSync, statSync, writeFileSync } from "node:fs";
import { access, chmod, mkdir, rename, rm } from "node:fs/promises";
import { dirname, extname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Effect } from "effect";
import { transaction } from "@caffeine/core/shared/sqlite";
import { AttachmentReadError, classify, emailImages, extract as extractText, sniffImage, type AttachmentKind, type ImageType } from "./attachment-text.ts";
import type { Send } from "./github.ts";

type Resource = { type: string; fileKey: string; fileName?: string };
type Message = { id: string; rawContentType: string; resources: Resource[]; content: string };
type Row = { root: string; message_id: string; file_key: string; ordinal: number; resource_type: string; kind: AttachmentKind | null; name: string; content_type: string | null; size: number | null; state: string; reason: string | null; path: string | null; part_path: string | null; text: string | null };
type Options = {
  db: DatabaseSync; dir: string;
  download: (messageId: string, fileKey: string, type: "image" | "file", destPath: string) => Promise<{ bytesWritten: number; contentType?: string }>;
  send: Send;
  extract?: typeof extractText;
  move?: typeof rename;
  moveSync?: typeof renameSync;
  limits?: { maxBytes?: number; maxFiles?: number };
};
const safeId = (id: string) => /^[A-Za-z0-9_-]+$/.test(id) ? id : createHash("sha256").update(id).digest("hex");
function safeName(name: string) {
  const cleaned = name.replace(/[^\p{L}\p{N}._-]/gu, "_");
  const ext = extname(cleaned).slice(0, 120);
  const stem = ext ? cleaned.slice(0, -ext.length) : cleaned;
  return (stem.slice(0, 120 - ext.length) + ext) || "attachment";
}

const imageExt: Record<ImageType, string> = { "image/png": ".png", "image/jpeg": ".jpg", "image/gif": ".gif", "image/webp": ".webp" };
function sniffFile(path: string): ImageType | null {
  const fd = openSync(path, "r");
  try {
    const bytes = Buffer.alloc(4100);
    return sniffImage(bytes.subarray(0, readSync(fd, bytes, 0, bytes.length, 0)));
  } finally { closeSync(fd); }
}
function matchesExtension(path: string, type: ImageType) {
  const ext = extname(path).toLowerCase();
  return ext === imageExt[type] || (type === "image/jpeg" && ext === ".jpeg");
}

export function createAttachments({ db, dir, download, send, extract = extractText, move = rename, moveSync = renameSync, limits = {} }: Options) {
  const maxBytes = limits.maxBytes ?? 25 * 1024 * 1024, maxFiles = limits.maxFiles ?? 20;
  db.exec(`CREATE TABLE IF NOT EXISTS lark_attachments(root TEXT NOT NULL, message_id TEXT NOT NULL, file_key TEXT NOT NULL, ordinal INTEGER NOT NULL, resource_type TEXT NOT NULL, kind TEXT, name TEXT NOT NULL, content_type TEXT, size INTEGER, state TEXT NOT NULL, reason TEXT, path TEXT, text TEXT, PRIMARY KEY(message_id,file_key));
    CREATE INDEX IF NOT EXISTS lark_attachments_root_ordinal ON lark_attachments(root, ordinal)`);
  if (!db.prepare("PRAGMA table_info(lark_attachments)").all().some((column) => column.name === "part_path")) db.exec("ALTER TABLE lark_attachments ADD COLUMN part_path TEXT");
  const rows = (root: string) => db.prepare("SELECT * FROM lark_attachments WHERE root=? ORDER BY ordinal").all(root) as Row[];
  function record(root: string, message: Message): Row[] {
    let resources = message.resources.filter((r) => ["image", "file", "audio", "video"].includes(r.type));
    if (message.rawContentType !== "post") {
      if (!["file", "image", "audio", "video"].includes(message.rawContentType)) return [];
      resources = resources.slice(0, 1);
      if (!resources.length) {
        const file = /<file\s+key="([^"]+)"(?:\s+name="([^"]*)")?\s*\/>/.exec(message.content);
        const image = /!\[image\]\(([^)]+)\)/.exec(message.content);
        const key = file?.[1] ?? image?.[1];
        if (key) resources = [{ type: message.rawContentType, fileKey: key, ...(file?.[2] ? { fileName: file[2] } : {}) }];
      }
    }
    Effect.runSync(transaction(db, Effect.sync(() => {
      for (const resource of resources) {
        if (db.prepare("SELECT 1 FROM lark_attachments WHERE message_id=? AND file_key=?").get(message.id, resource.fileKey)) continue;
        const ordinal = Number((db.prepare("SELECT COALESCE(MAX(ordinal),0)+1 AS n FROM lark_attachments WHERE root=?").get(root) as { n: number }).n);
        db.prepare("INSERT OR IGNORE INTO lark_attachments(root,message_id,file_key,ordinal,resource_type,name,state) VALUES(?,?,?,?,?,?,?)")
          .run(root, message.id, resource.fileKey, ordinal, resource.type, resource.fileName || `image-${ordinal}`, ordinal > maxFiles ? "over_count" : "pending");
      }
    })));
    return rows(root).filter((row) => row.message_id === message.id);
  }
  // Images inside an .eml become rows of their own beside the email, so the model sees
  // them and the issue index lists them. The email's row turns ready in the same step.
  async function emailParts(row: Row, text: string | null) {
    let parts: Awaited<ReturnType<typeof emailImages>> = [];
    try { parts = await emailImages(row.path!); } catch (error) { console.error("Email image extraction failed", error); }
    Effect.runSync(transaction(db, Effect.sync(() => {
      parts.forEach((part, i) => {
        const key = `${row.file_key}#image-${i + 1}`;
        if (db.prepare("SELECT 1 FROM lark_attachments WHERE message_id=? AND file_key=?").get(row.message_id, key)) return;
        const ordinal = Number((db.prepare("SELECT COALESCE(MAX(ordinal),0)+1 AS n FROM lark_attachments WHERE root=?").get(row.root) as { n: number }).n);
        const type = sniffImage(part.content);
        let partName = part.name?.trim() || `image-${i + 1}`;
        if (type && !matchesExtension(partName, type)) partName += imageExt[type];
        const name = `${row.name} › ${partName}`;
        const size = part.content.byteLength;
        const state = ordinal > maxFiles ? "over_count" : size > maxBytes ? "too_large" : "ready";
        let path: string | null = null;
        if (state === "ready") {
          path = join(dirname(row.path!), `${ordinal}-${safeName(partName)}`);
          writeFileSync(path, part.content, { mode: 0o600 });
          chmodSync(path, 0o600);
        }
        db.prepare("INSERT INTO lark_attachments(root,message_id,file_key,ordinal,resource_type,kind,name,content_type,size,state,path) VALUES(?,?,?,?,?,?,?,?,?,?,?)")
          .run(row.root, row.message_id, key, ordinal, "file", state === "ready" ? type ? "image" : "binary" : null, name, type, size, state, path);
      });
      db.prepare("UPDATE lark_attachments SET state='ready',kind='eml',text=? WHERE message_id=? AND file_key=?").run(text, row.message_id, row.file_key);
    })));
  }
  async function settle(root: string): Promise<void> {
    // Rows added while settling (images inside an email) are settled in the same pass.
    for (let i = 0, original = rows(root)[0]; original; original = rows(root)[++i]) {
      let row = original;
      try {
        if (row.state === "downloaded" && row.path) {
          const exists = async (path: string) => access(path).then(() => true, (error: NodeJS.ErrnoException) => { if (error.code === "ENOENT") return false; throw error; });
          if (!(await exists(row.path))) {
            const recovered = Object.entries(imageExt).find(([type, ext]) => {
              const candidate = row.path! + ext;
              return existsSync(candidate) && sniffFile(candidate) === type;
            });
            if (recovered) {
              const ext = recovered[1];
              db.prepare("UPDATE lark_attachments SET path=?,name=? WHERE message_id=? AND file_key=?").run(row.path + ext, row.name + ext, row.message_id, row.file_key);
              row = { ...row, path: row.path + ext, name: row.name + ext };
            } else {
              const part = row.part_path ?? `${row.path}.part`;
              if (await exists(part)) await move(part, row.path);
              else {
                db.prepare("UPDATE lark_attachments SET state='pending' WHERE message_id=? AND file_key=?").run(row.message_id, row.file_key);
                row = { ...row, state: "pending" };
              }
            }
          }
        }
        if (row.state === "pending") {
          const folder = join(resolve(dir), "attachments", safeId(root), safeId(row.message_id));
          const path = join(folder, `${row.ordinal}-${safeName(row.name)}`);
          const part = `${path}.part`;
          try {
            await mkdir(folder, { recursive: true, mode: 0o700 });
            if (existsSync(path)) {
              db.prepare("UPDATE lark_attachments SET state='downloaded',size=?,path=?,part_path=NULL WHERE message_id=? AND file_key=?").run(row.size ?? statSync(path).size, path, row.message_id, row.file_key);
            } else {
              await rm(part, { force: true });
              const result = await download(row.message_id, row.file_key, row.resource_type === "image" ? "image" : "file", part);
              if (result.bytesWritten > maxBytes) {
                await rm(part, { force: true });
                db.prepare("UPDATE lark_attachments SET state='too_large',size=?,content_type=? WHERE message_id=? AND file_key=?").run(result.bytesWritten, result.contentType ?? null, row.message_id, row.file_key);
              } else {
                db.prepare("UPDATE lark_attachments SET size=?,content_type=? WHERE message_id=? AND file_key=?").run(result.bytesWritten, result.contentType ?? null, row.message_id, row.file_key);
                moveSync(part, path);
                db.prepare("UPDATE lark_attachments SET state='downloaded',path=?,part_path=NULL WHERE message_id=? AND file_key=?").run(path, row.message_id, row.file_key);
              }
            }
          } catch {
            await rm(part, { force: true }).catch(() => {});
            db.prepare("UPDATE lark_attachments SET state='failed',reason='Download failed' WHERE message_id=? AND file_key=?").run(row.message_id, row.file_key);
          }
          row = rows(root).find((r) => r.message_id === row.message_id && r.file_key === row.file_key)!;
        }
        if (row.state === "downloaded") {
          let kind: AttachmentKind | null = null;
          try { await chmod(row.path!, 0o600); } catch (error) { console.error("Attachment chmod failed", error); }
          try {
            const declared = classify(row.name, row.content_type ?? undefined);
            const mime = row.content_type?.split(";")[0]?.trim().toLowerCase() ?? "";
            const generic = ["", "application/octet-stream", "binary/octet-stream"].includes(mime);
            const image = row.resource_type === "image" || generic || declared === "image" || mime.startsWith("image/") ? sniffFile(row.path!) : null;
            if (row.resource_type === "image" && !image) throw new AttachmentReadError("Unrecognized image format");
            kind = ["audio", "video"].includes(row.resource_type) ? "binary" : image ? "image" : (declared === "image" || mime.startsWith("image/")) ? "binary" : declared;
            if (kind === "image" && image) {
              if (!matchesExtension(row.path!, image)) {
                const ext = imageExt[image], path = row.path! + ext, name = row.name + ext;
                moveSync(row.path!, path);
                db.prepare("UPDATE lark_attachments SET path=?,name=?,content_type=? WHERE message_id=? AND file_key=?").run(path, name, image, row.message_id, row.file_key);
                row = { ...row, path, name, content_type: image };
                try { await chmod(path, 0o600); } catch (error) { console.error("Attachment chmod failed", error); }
              } else {
                db.prepare("UPDATE lark_attachments SET content_type=? WHERE message_id=? AND file_key=?").run(image, row.message_id, row.file_key);
              }
            }
            const text = kind === "eml" || kind === "text" || kind === "pdf" ? await extract(row.path!, kind) : null;
            if (kind === "eml") await emailParts(row, text);
            else db.prepare("UPDATE lark_attachments SET state='ready',kind=?,text=? WHERE message_id=? AND file_key=?").run(kind, text, row.message_id, row.file_key);
          } catch (error) {
            const reason = error instanceof AttachmentReadError ? error.reason : "Content could not be read";
            db.prepare("UPDATE lark_attachments SET state='failed',kind=?,reason=? WHERE message_id=? AND file_key=?").run(kind, reason, row.message_id, row.file_key);
          }
          row = rows(root).find((r) => r.message_id === row.message_id && r.file_key === row.file_key)!;
        }
        const message = row.state === "failed" ? `Could not read attachment ${row.name} (${row.reason}).` : row.state === "too_large" ? `Attachment ${row.name} exceeds 25 MB and was not processed.` : row.state === "over_count" ? `Attachment ${row.name} exceeds the 20-file limit for this request and was not processed.` : null;
        if (message) await send(root, `attachment-${row.state}-${row.message_id}-${row.file_key}`, message);
      } catch (error) { console.error("Attachment settlement failed", error); }
    }
  }
  async function forModel(root: string) {
    await settle(root);
    let remaining = 120_000;
    const images: string[] = [];
    const attachments: Array<{ name: string; type: AttachmentKind; size: number | null; status: "readable" | "image" | "binary"; text?: string; truncated?: boolean }> = rows(root).filter((row) => row.state === "ready").map((row) => {
      const status = row.kind === "image" ? "image" as const : row.kind === "binary" ? "binary" as const : "readable" as const;
      if (status === "image" && row.path) images.push(resolve(row.path));
      if (row.text === null) return { name: row.name, type: row.kind!, size: row.size, status };
      const text = row.text.slice(0, Math.min(40_000, remaining));
      remaining -= text.length;
      return { name: row.name, type: row.kind!, size: row.size, status, text, ...(text.length < row.text.length ? { truncated: true } : {}) };
    });
    return { attachments, images };
  }
  function render(root: string) {
    const all = rows(root);
    const index = all.map((row) => ({ name: row.name, type: row.kind ?? row.content_type ?? row.resource_type, size: row.size, path: row.path,
      status: row.state === "ready" ? row.kind === "image" ? "Image (not uploaded)" : row.kind === "binary" ? "Binary (not uploaded)" : "Readable" : row.state === "too_large" ? `${row.name} is too large; not processed` : row.state === "over_count" ? `${row.name} exceeds the 20-file limit; not processed` : `Needs review: ${row.reason ?? "Content could not be read"}` }));
    const texts = all.filter((row) => row.state === "ready" && row.text !== null).map((row) => ({ name: row.name, text: row.text! }));
    return { index, texts };
  }
  return { record, settle, forModel, render, rows };
}
