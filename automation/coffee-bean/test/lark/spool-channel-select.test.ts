import { test } from "bun:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("CLI selects the spool constructor without calling the WebSocket factory", async () => {
  const dir = mkdtempSync(join(tmpdir(), "bean-select-"));
  const run = async (mode: string) => {
    const state = join(dir, mode);
    mkdirSync(join(state, "spool"), { recursive: true });
    if (mode === "spool") writeFileSync(join(state, "spool", "om_u11_select.json"), JSON.stringify({ header: { event_id: "ev_u11_select" }, event: {
      sender: { sender_type: "user", sender_id: { open_id: "ou_fixture_user" } },
      message: { message_id: "om_u11_select", chat_id: "oc_fixture", chat_type: "group", message_type: "text", content: JSON.stringify({ text: "@_user_1 新需求" }), create_time: String(Date.now()), mentions: [{ key: "@_user_1", id: { open_id: "ou_fixture_bot" }, name: "CoffeeBean" }] },
    } }));
    const child = Bun.spawn([process.execPath, join(import.meta.dir, "fixtures", "spool-select.ts"), state, mode], { stdout: "ignore", stderr: "pipe" });
    const code = await child.exited;
    assert.equal(code, 0, await new Response(child.stderr).text());
    return JSON.parse(readFileSync(join(state, "selection.json"), "utf8"));
  };
  try {
    assert.deepEqual(await run("spool"), { calls: [], intake: true, ws: false });
    assert.deepEqual(await run("default"), { calls: ["websocket"], intake: false, ws: false });
  } finally { rmSync(dir, { recursive: true, force: true }); }
}, 30000);
