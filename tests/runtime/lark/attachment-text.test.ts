import { test, expect, afterAll } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { AttachmentReadError, classify, extract, sniffImage } from "@caffeine/lark/attachment-text";

const dir = mkdtempSync(join(tmpdir(), "caffeine-attachment-text-"));
const file = (name: string, data: string | Uint8Array) => {
  const path = join(dir, name);
  writeFileSync(path, data);
  return path;
};
afterAll(() => rmSync(dir, { recursive: true, force: true }));

test("classify extension before MIME and fall back to MIME", () => {
  for (const [name, mime, expected] of [
    ["MAIL.EML", "image/png", "eml"], ["a.TXT", "", "text"], ["a.md", "", "text"],
    ["a.csv", "", "text"], ["a.PDF", "", "pdf"], ["a.JPG", "", "image"],
    ["a.jpeg", "", "image"], ["a.png", "", "image"], ["a.gif", "", "image"], ["a.webp", "", "image"],
    ["unknown", "message/rfc822", "eml"], ["unknown", "text/markdown; charset=utf-8", "text"],
    ["unknown", "text/plain", "text"], ["unknown", "text/csv", "text"],
    ["unknown", "application/pdf", "pdf"], ["unknown", "image/jpeg", "image"],
    ["unknown", "image/png", "image"], ["unknown", "image/gif", "image"],
    ["unknown", "image/webp", "image"], ["x.zip", "application/zip", "binary"],
  ] as const) expect(classify(name, mime)).toBe(expected);
});

test("extract multipart email, decoded headers, plain text and attachment names", async () => {
  const mail = [
    "From: Alice <alice@example.com>", "To: Bob <bob@example.com>", "Cc: carol@example.com",
    "Date: Tue, 01 Dec 2026 00:00:00 +0000", "Subject: =?UTF-8?B?5pel5pys6Kqe?=",
    'MIME-Version: 1.0', 'Content-Type: multipart/mixed; boundary="outer"', '',
    '--outer', 'Content-Type: multipart/alternative; boundary="inner"', '',
    '--inner', 'Content-Type: text/plain; charset=utf-8', 'Content-Transfer-Encoding: quoted-printable', '', 'Hello=20world',
    '--inner', 'Content-Type: text/html; charset=utf-8', '', '<p>Alternative</p>', '--inner--',
    '--outer', 'Content-Type: application/pdf; name="report.pdf"', 'Content-Disposition: attachment; filename="report.pdf"',
    'Content-Transfer-Encoding: base64', '', 'cGRm', '--outer--', '',
  ].join('\r\n');
  const result = await extract(file("mail.eml", mail), "eml");
  for (const value of ["From: Alice <alice@example.com>", "To: Bob <bob@example.com>", "Cc: carol@example.com", "Date: 2026-12-01", "Subject: 日本語", "Attachments in this email: report.pdf", "Hello world"]) expect(result).toContain(value);
  expect(result).not.toContain("Alternative");
});

test("extract Japanese email and HTML-only email", async () => {
  const japanese = 'Subject: Japanese\r\nContent-Type: text/plain; charset=iso-2022-jp\r\nContent-Transfer-Encoding: base64\r\n\r\nGyRCRnxLXDhsGyhC';
  expect(await extract(file("jp.eml", japanese), "eml")).toContain("日本語");
  const html = 'Subject: HTML\r\nContent-Type: text/html; charset=utf-8\r\n\r\n<style>hidden</style><p>Hello &amp; <b>world</b></p><script>bad()</script>';
  const result = await extract(file("html.eml", html), "eml");
  expect(result).toContain("Hello & world");
  expect(result).not.toContain("hidden");
  expect(result).not.toContain("bad()");
  await expect(extract(file("empty.eml", ""), "eml")).rejects.toBeInstanceOf(AttachmentReadError);
});

test("extract BOM-aware text and reject invalid encoding", async () => {
  for (const [name, bytes] of [
    ["utf8", Buffer.from("Hello 日本")], ["bom", Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from("Hello 日本")])],
    ["le", Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from("Hello 日本", "utf16le")])],
    ["be", Buffer.from([0xfe, 0xff, 0x00, 0x48, 0x00, 0x69])],
  ] as const) expect(await extract(file(name, bytes), "text")).toBe(name === "be" ? "Hi" : "Hello 日本");
  expect(await extract(file("empty", ""), "text")).toBe("");
  await expect(extract(file("invalid", Buffer.from([0xff])), "text")).rejects.toMatchObject({ reason: "Unrecognized text encoding" });
});

test("PDF runner success, empty output and failure", async () => {
  expect(await extract("unused", "pdf", { pdfToText: async () => "PDF text" })).toBe("PDF text");
  await expect(extract("unused", "pdf", { pdfToText: async () => "  \n" })).rejects.toMatchObject({ reason: "The PDF has no extractable text" });
  await expect(extract("unused", "pdf", { pdfToText: async () => { throw new Error("missing"); } })).rejects.toMatchObject({ reason: "The PDF text extraction tool is unavailable" });
});

const hasPdfToText = spawnSync("pdftotext", ["-v"], { stdio: "ignore" }).error == null;
test.skipIf(!hasPdfToText)("extract a generated one-page PDF with pdftotext", async () => {
  const stream = "BT /F1 18 Tf 72 720 Td (Synthetic PDF phrase) Tj ET";
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>", `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`,
  ];
  let pdf = "%PDF-1.4\n";
  const offsets = [0];
  for (const [i, obj] of objects.entries()) { offsets.push(Buffer.byteLength(pdf)); pdf += `${i + 1} 0 obj\n${obj}\nendobj\n`; }
  const xref = Buffer.byteLength(pdf);
  pdf += `xref\n0 ${offsets.length}\n0000000000 65535 f \n` + offsets.slice(1).map((n) => `${String(n).padStart(10, "0")} 00000 n \n`).join("");
  pdf += `trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  expect(await extract(file("fixture.pdf", pdf), "pdf")).toContain("Synthetic PDF phrase");
});

test("sniffs supported image formats and rejects truncated headers", () => {
  expect(sniffImage(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC", "base64"))).toBe("image/png");
  expect(sniffImage(Buffer.from("/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAABAAEDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwDi6KKK+ZP3E//Z", "base64"))).toBe("image/jpeg");
  expect(sniffImage(Buffer.from("R0lGODdhAQABAIEAAP8AAAAAAAAAAAAAACwAAAAAAQABAAAIBAABBAQAOw==", "base64"))).toBe("image/gif");
  expect(sniffImage(Buffer.from("UklGRjwAAABXRUJQVlA4IDAAAADQAQCdASoBAAEAAUAmJaACdLoB+AADsAD+8ut//NgVzXPv9//S4P0uD9Lg/9KQAAA=", "base64"))).toBe("image/webp");
  for (const hex of ["89504e470d0a1a0a", "ffd8fff7", "4749463839", "5249464600000000574542"]) expect(sniffImage(Buffer.from(hex, "hex"))).toBeNull();
});
