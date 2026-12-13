// The only tool in a trial session. No shell, arbitrary paths, or access to the key.
import { readFileSync } from "node:fs";
import { Type } from "@earendil-works/pi-ai";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export default function (pi: ExtensionAPI) {
  const lines = readFileSync("evidence.log", "utf8").trimEnd().split("\n");
  pi.registerTool({
    name: "evidence",
    label: "Read evidence.log",
    description: "Read the original log. Give a 1-based line to see surrounding lines, or a case-insensitive literal to see up to 12 matches. Start at line to page through matches.",
    parameters: Type.Object({
      line: Type.Optional(Type.Integer({ minimum: 1 })),
      literal: Type.Optional(Type.String({ minLength: 1 })),
    }),
    async execute(_id, { line = 1, literal }) {
      const rows = literal
        ? lines.slice(line - 1).filter(s => s.toLowerCase().includes(literal.toLowerCase())).slice(0, 12)
        : lines.slice(Math.max(0, line - 6), line + 6);
      return { content: [{ type: "text", text: rows.join("\n") || "No matching lines" }], details: {} };
    },
  });
}
