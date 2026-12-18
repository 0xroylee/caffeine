import assert from "node:assert/strict";
import { execFile, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { DatabaseSync } from "node:sqlite";
import { test } from "bun:test";
import stringWidth from "string-width";
import { latestProgress, saveProgress } from "../../../packages/core/src/checkpoints.ts";
import { boardFrame } from "../../../packages/reporting/src/board-layout.ts";
import { emptyBoard, issuePath, loadProgress } from "../../../plugins/lark/src/board-view.ts";

const caffeine = join(import.meta.dirname, "../../../scripts/caffeine");
const issue = "https://github.com/User/Product/issues/7";
const correctness = { scope: "correctness", mode: "required", status: "PASS" };
const cp = { id: "CP1", title: "Validate", state: "passed", round: 1, reviews: [correctness] };
const unit = {
  id: "checkout",
  freshTokens: { used: 420, limit: 1000 },
  checkpoints: [
    cp,
    {
      ...cp,
      id: "CP2",
      title: "Checkout UI",
      state: "reviewing",
      round: 2,
      reviews: [correctness, { scope: "ux", mode: "advisory", status: "INTERRUPTED" }],
    },
  ],
};
const data = {
  schemaVersion: 1,
  revision: 1,
  coordinatorId: "lead",
  title: "Coupons\x1b[2J",
  issue,
  action: null,
  units: [unit],
};
function temp() {
  const path = mkdtempSync(join(tmpdir(), "caffeine-checkpoints-"));
  return { path, [Symbol.dispose]: () => rmSync(path, { recursive: true, force: true }) };
}

test("CLI saves, resumes and shows only complete revisions without Lark", () => {
  using run = temp();
  const cli = (args: string[], input?: string) =>
    spawnSync(caffeine, [...args, "--run", run.path], {
      encoding: "utf8",
      input,
      env: { PATH: process.env.PATH, LARK_APP_ID: "partial" },
    });
  const board = () => cli(["board", "--snapshot"]).stdout;
  assert.match(board(), /No checkpoint progress/);
  assert.deepEqual(readdirSync(run.path), []);
  assert.notEqual(cli(["board", "--scope", "x"]).status, 0);
  const save = () => cli(["checkpoint", "save", "--file", "-"], JSON.stringify(data));
  assert.equal(save().status, 0);
  assert.equal(save().status, 0);
  const dir = join(run.path, "checkpoints");
  assert.deepEqual(readdirSync(dir), ["1.json"]);
  writeFileSync(join(dir, "2.json.tmp"), "{");
  assert.deepEqual(JSON.parse(cli(["checkpoint", "show"]).stdout), data);
  const text = board();
  assert.match(text, /1\/2 passed.*Revision 1/);
  assert.match(text, /User action None/);
  assert.match(text, /420\/1000 \(42%\)/);
  assert.match(text, /CP2 Checkout UI · reviewing · Round 2/);
  assert.match(text, /ux · advisory · INTERRUPTED/);
  assert.equal(text.includes("\x1b"), false);
  assert.doesNotMatch(text, /Blueprint only/);
  const v = emptyBoard();
  loadProgress(v, run.path);
  const frame = boardFrame(v, { file: "test" }, "Checkpoints", 32, 24, 0, false);
  assert.ok(frame.lines.every((s) => stringWidth(s) < 32));
  const blocked = { id: "CP3", title: "Integration", state: "blocked", reason: "Budget exhausted" };
  saveProgress(run.path, {
    ...data,
    revision: 2,
    action: "Choose scope",
    units: [{ ...unit, checkpoints: [...unit.checkpoints, blocked] }],
  });
  assert.match(board(), /1\/3 passed[^]*User action Choose scope[^]*Budget exhausted/);
  assert.notEqual(save().status, 0);
  writeFileSync(join(dir, "3.json"), "{");
  assert.match(board(), /Progress unavailable/);
  assert.doesNotMatch(board(), /passed/);
  assert.notEqual(cli(["checkpoint", "show"]).status, 0);
});

test("independent writers cannot overwrite one another", async () => {
  using run = temp();
  const saves = ["one", "two"].map((title) => {
    const path = join(run.path, title);
    writeFileSync(path, JSON.stringify({ ...data, title }));
    return promisify(execFile)(caffeine, ["checkpoint", "save", "--run", run.path, "--file", path]);
  });
  const results = await Promise.allSettled(saves);
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal(
    latestProgress(run.path)?.data.title,
    results[0]?.status === "fulfilled" ? "one" : "two",
  );
});

test("rejects conflicting identities, lost history and false mandatory passes", () => {
  using run = temp();
  saveProgress(run.path, data);
  const update = { ...data, revision: 2 };
  for (const invalid of [
    { revision: 3 },
    { issue: "other" },
    { coordinatorId: "other" },
    { units: [unit, unit] },
    { units: [{ ...unit, id: "new" }] },
    { units: [{ ...unit, freshTokens: { used: 0, limit: 1000 } }] },
    { units: [{ ...unit, checkpoints: [cp] }] },
  ])
    assert.throws(() => saveProgress(run.path, { ...update, ...invalid }));
  const replace = (changes: object) =>
    saveProgress(run.path, {
      ...update,
      units: [
        { ...unit, checkpoints: [cp, { ...unit.checkpoints[1], state: "passed", ...changes }] },
      ],
    });
  for (const invalid of [
    { round: 1 },
    { id: "CP1" },
    { reviews: [] },
    { reviews: [correctness] },
    { reviews: [correctness, correctness] },
    { reviews: [{ ...correctness, mode: "advisory" }] },
    { reviews: [correctness, { ...correctness, scope: "ux", status: "NEEDS_CHANGES" }] },
    { reviews: [{ ...correctness, status: "INTERRUPTED" }] },
    { state: "blocked" },
  ])
    assert.throws(() => replace(invalid));
  assert.equal(replace({}).revision, 2);
});

test("delivery lookup preserves the configured directory spelling even on case-insensitive hosts", () => {
  using home = temp();
  const dir = join(home.path, "user", "pRoDuct", "7");
  mkdirSync(dir, { recursive: true });
  for (const url of [issue, "https://github.com/user/product/issues/7"]) {
    assert.equal(issuePath(home.path, url)?.dir, dir);
  }
});

test("thread snapshots bind the handoff, issue and coordinator before showing a running job", () => {
  using home = temp();
  const db = new DatabaseSync(join(home.path, "receipts.sqlite"));
  db.exec(`CREATE TABLE threads(root TEXT PRIMARY KEY, board_id TEXT);
    INSERT INTO threads VALUES('thread','board');
    CREATE TABLE implementation_jobs(root TEXT,issue_url TEXT,state TEXT,run_id TEXT,pr_url TEXT,reason TEXT);
    INSERT INTO implementation_jobs VALUES('thread','${issue}','running','lead',NULL,NULL);`);
  db.close();
  const handoffs = join(home.path, "user/product/7/handoffs");
  mkdirSync(handoffs, { recursive: true });
  const snapshot = () =>
    spawnSync(
      caffeine,
      ["board", "--scope", home.path, "--thread", "thread", "--view", "checkpoints", "--snapshot"],
      {
        encoding: "utf8",
        env: { PATH: process.env.PATH, HOME: home.path, CAFFEINE_DELIVERY_STATE: home.path },
      },
    ).stdout;
  for (const [prefix, coordinatorId, url] of [
    ["11111111", "other", issue],
    ["22222222", "lead", issue + "0"],
    ["33333333", "lead", issue],
  ] as const) {
    const run = join(
      home.path,
      ".local/state/paseo-plan-build-review/caffeine-user-product-7-" + prefix,
    );
    mkdirSync(run, { recursive: true });
    saveProgress(run, { ...data, coordinatorId, issue: url });
    const receipt = { runId: "lead", attempt: prefix + "-1111-1111-1111-111111111111" };
    writeFileSync(join(handoffs, "job.receipt.json"), JSON.stringify(receipt));
    const text = snapshot();
    if (prefix === "33333333") assert.match(text, /Saved state  running[^]*Coupons/);
    else {
      assert.match(text, /Progress unavailable/);
      assert.doesNotMatch(text, /Coupons/);
    }
  }
});
