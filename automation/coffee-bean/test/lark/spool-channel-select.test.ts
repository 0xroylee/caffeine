import { test } from "bun:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, chmodSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("CLI selects the spool constructor without calling the WebSocket factory", async () => {
  const dir = mkdtempSync(join(tmpdir(), "bean-select-"));
  const run = async (mode: string) => {
    const state = join(dir, mode);
    mkdirSync(join(state, "spool"), { recursive: true, mode: 0o700 });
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


test("U11b J5 rejects an untrusted spool directory", async () => {
  const dir = mkdtempSync(join(tmpdir(), "bean-trust-")), spool = join(dir, "spool");
  mkdirSync(spool, { mode: 0o700 });
  chmodSync(spool, 0o755);
  const child = Bun.spawn([process.execPath, "--no-env-file", join(import.meta.dir, "fixtures", "spool-select.ts"), dir, "trust"], { stdout: "ignore", stderr: "pipe" });
  try {
    const code = await child.exited, stderr = await new Response(child.stderr).text();
    assert.equal(code, 2, stderr);
    assert.match(stderr, /spool.*(mode|permission)/i);
    assert.ok(!existsSync(join(dir, "selection.json")));
  } finally { child.kill(); rmSync(dir, { recursive: true, force: true }); }
}, 15000);

test.skipIf(process.platform !== "darwin")("U11b J5 rejects an allow ACL", async () => {
  const dir = mkdtempSync(join(tmpdir(), "bean-trust-acl-")), spool = join(dir, "spool");
  mkdirSync(spool, { mode: 0o700 });
  const chmod = Bun.spawnSync(["/bin/chmod", "+a", "everyone allow write", spool]);
  assert.equal(chmod.exitCode, 0, new TextDecoder().decode(chmod.stderr));
  const child = Bun.spawn([process.execPath, "--no-env-file", join(import.meta.dir, "fixtures", "spool-select.ts"), dir, "trust"], { stdout: "ignore", stderr: "pipe" });
  try {
    const code = await child.exited, stderr = await new Response(child.stderr).text();
    assert.equal(code, 2, stderr);
    assert.match(stderr, /spool.*ACL/i);
    assert.ok(!existsSync(join(dir, "selection.json")));
  } finally { child.kill(); rmSync(dir, { recursive: true, force: true }); }
}, 15000);
