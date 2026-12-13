import { execFileSync, spawn } from "node:child_process";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";

const require = createRequire(import.meta.url);
const { getEncoding } = require("js-tiktoken");
export const tokens = getEncoding("o200k_base");
const server = join(dirname(require.resolve("context-mode")), "../cli.mjs");

export function bounded(text) {
  const ids = tokens.encode(text);
  if (ids.length <= 2000) return text;
  const head = tokens.decode(ids.slice(0, 992)).split("\n").slice(0, -1);
  const tail = tokens.decode(ids.slice(-992)).split("\n").slice(1);
  return [...head, "[omitted: use evidence.log]", ...tail].join("\n");
}

// One short-lived MCP session per run. Keep the store out of the user's projects.
async function retrieve(cwd, text, queries, metrics) {
  const child = spawn(process.execPath, [server, "server", "--agent", "codex"], {
    cwd, env: { ...process.env, CONTEXT_MODE_DATA_DIR: join(cwd, "index") },
    timeout: 30000, stdio: ["pipe", "pipe", "inherit"],
  });
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  let id = 0;
  function send(payload) {
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...payload }) + "\n");
  }
  async function request(method, params) {
    send({ id: ++id, method, params });
    for (;;) {
      const { done, value } = await lines.next();
      if (done) throw Error("context-mode exited before replying");
      const msg = JSON.parse(value);
      if (msg.id !== id) continue;
      if (msg.error || msg.result.isError) throw Error(JSON.stringify(msg.error ?? msg.result.content));
      return msg.result;
    }
  }
  try {
    await request("initialize", { protocolVersion: "2025-06-18", capabilities: {},
      clientInfo: { name: "coffee-bean-trial", version: "1" } });
    send({ method: "notifications/initialized" });
    const start = performance.now();
    const source = "evidence.log";
    await request("tools/call", { name: "ctx_index", arguments: { source, content: text } });
    metrics.indexMs = Math.round(performance.now() - start);
    metrics.searches++;
    const result = await request("tools/call", { name: "ctx_search", arguments: { source, queries } });
    return result.content.map(part => part.text).join("\n");
  } finally {
    child.stdin.end();
  }
}

export async function view(cwd, arm, task, metrics) {
  const text = execFileSync("rtk", ["read", "-l", "minimal", "evidence.log"], { cwd, encoding: "utf8" });
  if (arm === "A") return text;
  if (arm === "B") return bounded(text);
  if (arm === "C") return retrieve(cwd, text, task.terms, metrics);
  throw Error("Unknown arm");
}
