export function normalize(text: string, packageRoot: string, temporaryRoot: string) {
  return text.split(temporaryRoot).join("<TMP>").split(packageRoot).join("<ROOT>")
    .replace(/\(node:\d+\)/g, "(node:<PID>)")
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, "<UUID>");
}
