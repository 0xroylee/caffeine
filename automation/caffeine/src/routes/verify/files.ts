import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
export function filesUnder(root: string): string[] {
  try {
    return readdirSync(root, { withFileTypes: true }).flatMap((d) => {
      const path = join(root, d.name);
      return d.isDirectory() ? filesUnder(path) : d.isFile() ? [path] : [];
    });
  } catch {
    return [];
  }
}
// Only an incomplete, unterminated final record can be an in-progress append.
export function rows(path: string): any[] {
  const text = readFileSync(path, "utf8");
  const lines = text.split("\n");
  const result: any[] = [];
  for (const [i, line] of lines.entries()) {
    if (!line.trim()) continue;
    try {
      result.push(JSON.parse(line));
    } catch {
      if (i === lines.length - 1 && !text.endsWith("\n")) break;
      throw new Error(`Invalid JSON in ${path} at line ${i + 1}`);
    }
  }
  return result;
}
// Rotated daemon logs may contain fragments at either boundary or inside the file.
export function logRows(path: string): any[] {
  return readFileSync(path, "utf8")
    .split("\n")
    .flatMap((line) => {
      try {
        const value: unknown = JSON.parse(line);
        return value !== null && typeof value === "object" && !Array.isArray(value) ? [value] : [];
      } catch {
        return [];
      }
    });
}
