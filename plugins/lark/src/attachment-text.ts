import { readFile } from "node:fs/promises";
import { extname } from "node:path";
import { Effect } from "effect";
import PostalMime, { type Address } from "postal-mime";
import { run } from "@caffeine/core/shared/process";

export type AttachmentKind = "eml" | "text" | "pdf" | "image" | "binary";

export type ImageType = "image/png" | "image/jpeg" | "image/gif" | "image/webp";
// Mirrors Pi's detectSupportedImageMimeType for the four supported formats.
export function sniffImage(bytes: Uint8Array): ImageType | null {
  const starts = (signature: number[], offset = 0) => signature.every((value, i) => bytes[offset + i] === value);
  const ascii = (text: string, offset = 0) => starts(Array.from(text, (c) => c.charCodeAt(0)), offset);
  const u32 = (offset: number) => ((bytes[offset] ?? 0) * 0x1000000) + ((bytes[offset + 1] ?? 0) << 16) + ((bytes[offset + 2] ?? 0) << 8) + (bytes[offset + 3] ?? 0);
  if (starts([0xff, 0xd8, 0xff])) return bytes[3] === 0xf7 ? null : "image/jpeg";
  if (starts([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) {
    if (bytes.length < 16 || u32(8) !== 13 || !ascii("IHDR", 12)) return null;
    let offset = 8;
    while (offset + 8 <= bytes.length) {
      const length = u32(offset);
      if (ascii("acTL", offset + 4)) return null;
      if (ascii("IDAT", offset + 4)) return "image/png";
      const next = offset + 12 + length;
      if (next <= offset || next > bytes.length) break;
      offset = next;
    }
    return "image/png";
  }
  if (ascii("GIF87a") || ascii("GIF89a")) return "image/gif";
  if (ascii("RIFF") && ascii("WEBP", 8)) return "image/webp";
  return null;
}

export function classify(name: string, contentType?: string): AttachmentKind {
  const ext = extname(name).toLowerCase();
  if (ext === ".eml") return "eml";
  if ([".txt", ".md", ".csv"].includes(ext)) return "text";
  if (ext === ".pdf") return "pdf";
  if ([".png", ".jpg", ".jpeg", ".gif", ".webp"].includes(ext)) return "image";
  const mime = contentType?.split(";")[0]?.trim().toLowerCase();
  if (mime === "message/rfc822") return "eml";
  if (["text/plain", "text/markdown", "text/csv"].includes(mime ?? "")) return "text";
  if (mime === "application/pdf") return "pdf";
  if (["image/png", "image/jpeg", "image/gif", "image/webp"].includes(mime ?? "")) return "image";
  return "binary";
}

export class AttachmentReadError extends Error {
  readonly reason: string;
  constructor(reason: string) {
    super(reason);
    this.reason = reason;
    this.name = "AttachmentReadError";
  }
}

function address(value: Address): string {
  if (value.group) return `${value.name}: ${value.group.map(address).join(", ")}`;
  return value.name ? `${value.name} <${value.address}>` : value.address;
}

function htmlText(html: string): string {
  const entities: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
  return html.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, "")
    .replace(/<\s*br\s*\/?\s*>|<\/(?:p|div|li|h[1-6])\s*>/gi, "\n")
    .replace(/<[^>]*>/g, "")
    .replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi, (match, entity: string) => {
      if (entity[0] !== "#") return entities[entity.toLowerCase()] ?? match;
      const n = entity[1]?.toLowerCase() === "x" ? parseInt(entity.slice(2), 16) : parseInt(entity.slice(1), 10);
      return n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff) ? String.fromCodePoint(n) : match;
    }).trim();
}

// Image parts of an email, inline (cid) or attached, in message order.
export async function emailImages(path: string): Promise<Array<{ name: string | null; content: Uint8Array }>> {
  const mail = await PostalMime.parse(await readFile(path));
  return mail.attachments
    .filter((part) => part.mimeType?.toLowerCase().startsWith("image/"))
    .map((part) => ({
      name: part.filename ?? null,
      content: typeof part.content === "string"
        ? new TextEncoder().encode(part.content)
        : new Uint8Array(part.content),
    }));
}

async function pdfToText(path: string): Promise<string> {
  const { HOME, PATH, TMPDIR, LANG } = process.env;
  const result = await Effect.runPromise(run("pdftotext", ["-layout", "-enc", "UTF-8", path, "-"], {
    env: { HOME, PATH, TMPDIR, LANG }, timeout: 30_000, maxBuffer: 64 * 1024 * 1024,
  }));
  return result.stdout;
}

export async function extract(
  path: string,
  kind: "eml" | "text" | "pdf",
  options: { pdfToText?: (path: string) => Promise<string> } = {},
): Promise<string> {
  if (kind === "pdf") {
    let output: string;
    try { output = await (options.pdfToText ?? pdfToText)(path); }
    catch { throw new AttachmentReadError("The PDF text extraction tool is unavailable"); }
    if (!output.trim()) throw new AttachmentReadError("The PDF has no extractable text");
    return output;
  }
  const bytes = await readFile(path);
  if (kind === "text") {
    try {
      const encoding = bytes[0] === 0xff && bytes[1] === 0xfe ? "utf-16le" :
        bytes[0] === 0xfe && bytes[1] === 0xff ? "utf-16be" : "utf-8";
      return new TextDecoder(encoding, { fatal: true }).decode(bytes);
    } catch { throw new AttachmentReadError("Unrecognized text encoding"); }
  }
  try {
    const mail = await PostalMime.parse(bytes);
    const body = mail.text ?? (mail.html ? htmlText(mail.html) : "");
    if (!mail.headers.length && !body.trim()) throw new Error("Empty email");
    const lines = [
      `From: ${mail.from ? address(mail.from) : ""}`,
      `To: ${(mail.to ?? []).map(address).join(", ")}`,
      ...(mail.cc?.length ? [`Cc: ${mail.cc.map(address).join(", ")}`] : []),
      `Date: ${mail.date ?? ""}`,
      `Subject: ${mail.subject ?? ""}`,
      `Attachments in this email: ${mail.attachments.map((a) => a.filename ?? "(unnamed)").join(", ") || "none"}`,
    ];
    return `${lines.join("\n")}\n\n${body}`;
  } catch { throw new AttachmentReadError("Unable to parse the email format"); }
}
