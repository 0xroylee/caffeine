import { test } from "bun:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

test("listener reaches credential guard with malformed host routes", () => {
  const dir = mkdtempSync(join(tmpdir(), "listener-p2b-"));
  try {
    const host = join(dir, "caffeine");
    mkdirSync(host);
    const policy = join(dir, "grill.json");
    writeFileSync(policy, "{}");
    const env: NodeJS.ProcessEnv = { ...process.env, XDG_CONFIG_HOME: dir, CAFFEINE_LARK_GRILL_CONFIG: policy };
    delete env.LARK_APP_ID;
    delete env.LARK_APP_SECRET;
    delete env.CAFFEINE_LARK_CHAT_ID;
    const run = () => spawnSync("node", [resolve(import.meta.dir, "../../runtime/lark/cli.mjs"), "listen"], { encoding: "utf8", env });
    writeFileSync(join(host, "routes.json"), JSON.stringify({ schemaVersion: 1, roles: {} }));
    const valid = run();
    writeFileSync(join(host, "routes.json"), "{");
    const malformed = run();
    assert.equal(valid.status, 1);
    assert.equal(malformed.status, 1);
    assert.match(valid.stderr, /Missing Lark pilot settings/);
    assert.match(malformed.stderr, /Missing Lark pilot settings/);
    assert.doesNotMatch(malformed.stderr, /Invalid host routes/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
