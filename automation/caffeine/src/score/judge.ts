import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export type Tokens = { input: number; output: number; cacheCreation: number; cacheRead: number; total: number };
export class JudgeModelUnsupported extends Error {}
export interface Judge { call(prompt: string, model: string): { text: string; tokens: Tokens } }
export class Claude implements Judge {
  private timeout: number;
  constructor(timeout = 300_000) { this.timeout = timeout; }
  call(prompt: string, model: string) {
    const dir = mkdtempSync(join(tmpdir(), "caffeine-score-"));
    try {
      const result = spawnSync("claude", ["-p", "--model", model, "--output-format", "json", "--tools", "", "--no-session-persistence", "--disable-slash-commands", "--strict-mcp-config", "--setting-sources", ""], { cwd: dir, input: prompt, encoding: "utf8", timeout: this.timeout, maxBuffer: 16 * 1024 * 1024 });
      let data: any;
      try { data = JSON.parse(result.stdout); } catch { /* A failed command may not produce JSON. */ }
      if (!result.error && (result.stderr.includes("unrecognized_model") || (data?.is_error === true && data.api_error_status === 404 && typeof data.result === "string" && /\bmodel\b/i.test(data.result)))) throw new JudgeModelUnsupported(model);
      if (result.error || result.status !== 0) throw new Error((result.error?.message || result.stderr || "claude failed").trim().replace(/[\r\n]+/g, " "));
      if (!data) throw new Error("judge returned invalid JSON");
      if (data.is_error) throw new Error(`judge failed: ${typeof data.result === "string" ? data.result.replace(/[\r\n]+/g, " ") : "unknown error"}`);
      if (typeof data.result !== "string") throw new Error("judge returned invalid output");
      const usage = data.usage ?? {};
      const input = Number(usage.input_tokens ?? 0), output = Number(usage.output_tokens ?? 0), cacheCreation = Number(usage.cache_creation_input_tokens ?? 0), cacheRead = Number(usage.cache_read_input_tokens ?? 0);
      return { text: data.result, tokens: { input, output, cacheCreation, cacheRead, total: input + output + cacheCreation + cacheRead } };
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }
}
export function answer(text: string, labels: string[]) {
  const lines = text.trimEnd().split(/\r?\n/);
  const matches = lines.filter(line => line.startsWith("LABEL:"));
  if (matches.length !== 1 || lines.length < 2 || !lines.at(-2)!.startsWith("LABEL:") || !lines.at(-1)!.startsWith("REASON:")) return undefined;
  const label = matches[0]!.slice(6).trim(), reason = lines.at(-1)!.slice(7).trim();
  return labels.includes(label) && reason ? { label, reason: reason.slice(0, 2000) } : undefined;
}
