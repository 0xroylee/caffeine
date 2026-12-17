import test from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { piArgs } from "./pi.mjs";
import { score } from "./score.mjs";

test("Pi arguments preserve the route and flags for both models", () => {
  for (const model of ["gpt-6.2-sol", "gpt-6-luna"]) {
    assert.deepEqual(piArgs(model), ["-p", "--mode", "json", "--provider", "openai-codex", "--model", model,
      "--thinking", "low", "--no-session", "--no-builtin-tools", "--no-mcp", "--no-extensions",
      "--no-context-files", "--no-skills", "--no-prompt-templates", "--offline",
      "-e", join(import.meta.dirname, "evidence.ts")]);
  }
  assert.throws(() => piArgs("other"), /Unsupported model/);
});

test("scores the expected route and a supplied task using only recorded events", () => {
  const task = { key: { check: ["PASS", 1] }, rows: { 1: "evidence" } };
  const answer = { verdict: "PASS", checks: { check: { status: "PASS", line: 1, reason: "observed" } } };
  const message = { role: "assistant", provider: "openai-codex", model: "gpt-6-luna", thinkingLevel: "low",
    stopReason: "stop", content: [{ type: "text", text: JSON.stringify(answer) }],
    usage: { input: 1, cacheWrite: 0, cacheRead: 0, output: 1, cost: { total: 0 } } };
  const log = m => [
    { type: "message_end", message: { role: "system", toolsAdded: [{ name: "evidence" }] } },
    { type: "message_end", message: { role: "user", content: [{ text: "1: evidence" }] } },
    { type: "message_end", message: m },
  ].map(JSON.stringify).join("\n");
  assert.equal(score({ task: "custom" }, log(message), "gpt-6-luna", task).qualified, true);
  assert.ok(score({ task: "custom" }, log(message), "gpt-6.2-sol", task).errors.includes("Unexpected route"));
  for (const change of [{ provider: "other" }, { thinkingLevel: "high" }]) {
    assert.ok(score({ task: "custom" }, log({ ...message, ...change }), "gpt-6-luna", task).errors.includes("Unexpected route"));
  }
  assert.ok(score({ task: "custom" }, log({ ...message, usage: undefined }), "gpt-6-luna", task).errors.includes("Missing usage"));
});
