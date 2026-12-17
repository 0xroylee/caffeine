import { join } from "node:path";

export function piArgs(model) {
  if (!["gpt-6.2-sol", "gpt-6-luna"].includes(model)) throw Error("Unsupported model: " + model);
  return ["-p", "--mode", "json", "--provider", "openai-codex", "--model", model,
    "--thinking", "low", "--no-session", "--no-builtin-tools", "--no-mcp", "--no-extensions",
    "--no-context-files", "--no-skills", "--no-prompt-templates", "--offline",
    "-e", join(import.meta.dirname, "evidence.ts")];
}
