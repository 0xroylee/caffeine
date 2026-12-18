import { test } from "bun:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync,
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { normalize } from "./normalize.ts";

const fixture = fileURLToPath(new URL("./fixture", import.meta.url));
const packageRoot = fileURLToPath(new URL("../../..", import.meta.url));
const baseline = process.env.CAFFEINE_BASELINE
  ? join(process.env.CAFFEINE_BASELINE, "automation/caffeine")
  : undefined;
const appId = "old-state-app";
const appSecret = "old-state-secret";
const chatId = "old-state-chat";
const requester = "old-state-requester";
const hash = createHash("sha256")
  .update(JSON.stringify([appId, chatId]))
  .digest("hex");
type BoardSnapshot = {
  schema: Array<{ type: string; name: string; sql: string }>;
  tables: Array<{ name: string; rows: Array<Record<string, string | number | null>> }>;
};

function restore(root: string) {
  const state = join(root, "lark");
  const delivery = join(root, "delivery");
  const account = join(state, hash);
  mkdirSync(join(account, "board"), { recursive: true });
  const dbPath = join(account, "receipts.sqlite");
  const receipts = new DatabaseSync(dbPath);
  receipts.exec(readFileSync(join(fixture, "receipts.sql"), "utf8"));
  receipts.close();
  const snapshot: BoardSnapshot = JSON.parse(
    readFileSync(join(fixture, "board/local.json"), "utf8"),
  );
  const board = new DatabaseSync(join(account, "board/local.db"));
  for (const entry of snapshot.schema.filter((entry) => entry.type === "table"))
    board.exec(entry.sql);
  for (const table of snapshot.tables) {
    for (const row of table.rows) {
      const values = Object.values(row);
      board
        .prepare(`INSERT INTO "${table.name}" VALUES(${values.map(() => "?").join(",")})`)
        .run(...values);
    }
  }
  for (const entry of snapshot.schema.filter((entry) => entry.type !== "table"))
    board.exec(entry.sql);
  board.close();
  cpSync(join(fixture, "delivery"), delivery, { recursive: true });
  // The baseline clone fake produces an empty checkout; git commands are faked on resume.
  mkdirSync(join(delivery, "fixture/product/17/checkout"), { recursive: true });
  const restoreModes = (directory: string) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) restoreModes(path);
      else chmodSync(path, 0o600);
    }
  };
  restoreModes(delivery);
  return { state, delivery, dbPath };
}

test("old state resumes through Bun and Node delivery workers", () => {
  const helper = fileURLToPath(new URL("./worker-resume.ts", import.meta.url));
  const results = [];
  for (const runtime of [process.execPath, "node"]) {
    const child = spawnSync(runtime, [helper], { encoding: "utf8", env: process.env });
    assert.equal(child.status, 0, child.stderr);
    const result = JSON.parse(child.stdout.trim());
    console.log(`${runtime}: paseo commands ${JSON.stringify(result.paseo)}`);
    console.log(`${runtime}: additive files ${JSON.stringify(result.added)}`);
    results.push(result.files);
  }
  assert.deepEqual(results[0], results[1]);
  if (baseline) {
    const child = spawnSync("node", [helper, "--baseline"], {
      encoding: "utf8", env: process.env,
    });
    assert.equal(child.status, 0, child.stderr);
    const result = JSON.parse(child.stdout.trim());
    console.log(`baseline: paseo commands ${JSON.stringify(result.paseo)}`);
    assert.deepEqual(result.files, results[0]);
  }
}, 60000);

test("Node list and status match baseline against restored old state", () => {
  const root = mkdtempSync(join(tmpdir(), "caffeine-old-cli-"));
  try {
    const current = restore(join(root, "current"));
    const original = baseline ? restore(join(root, "original")) : undefined;
    const expected: Record<string, { stdout: string; exitCode: number }> = JSON.parse(
      readFileSync(join(fixture, "node-output.json"), "utf8"),
    );
    const path = (process.env.PATH ?? "")
      .split(delimiter)
      .filter((directory) => directory && !existsSync(join(directory, "bun")))
      .join(delimiter);
    const run = (base: string, state: typeof current, args: string[]) =>
      spawnSync("node", [join(base, base === baseline ? "lark/cli.mjs" : "runtime/lark/cli.mjs"), ...args], {
        encoding: "utf8",
        env: {
          ...process.env,
          HOME: root,
          PATH: path,
          LARK_APP_ID: appId,
          LARK_APP_SECRET: appSecret,
          CAFFEINE_LARK_CHAT_ID: chatId,
          CAFFEINE_LARK_STATE: state.state,
          CAFFEINE_DELIVERY_STATE: state.delivery,
          CAFFEINE_GITHUB_REPO: "fixture/product",
          CAFFEINE_GITHUB_REQUESTER: requester,
        },
      });
    for (const args of [["list"], ["status", "old-running"], ["status", "old-ready"]]) {
      const candidate = run(packageRoot, current, args);
      const recorded = expected[args.join(" ")];
      assert.ok(recorded);
      assert.equal(candidate.status, recorded.exitCode, candidate.stderr);
      assert.equal(normalize(candidate.stdout, packageRoot, root), recorded.stdout);
      if (baseline && original) {
        const reference = run(baseline, original, args);
        assert.equal(candidate.status, reference.status, candidate.stderr);
        assert.equal(
          normalize(candidate.stdout, packageRoot, root),
          normalize(reference.stdout, baseline, root),
        );
      }
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 30000);
