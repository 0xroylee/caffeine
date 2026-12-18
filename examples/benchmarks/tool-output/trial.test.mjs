import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { artifact, cases, schedule } from "./cases.mjs";
import { score, grade, collect } from "./score.mjs";
import { summarize } from "./summary.mjs";
import { tokens, view } from "./views.mjs";

function temporary(t) {
  const dir = mkdtempSync(join(tmpdir(), "caffeine-evidence-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("every task rotates through all three positions once per arm", () => {
  assert.equal(schedule().length, 45);
  for (const name of Object.keys(cases)) {
    const rows = schedule().filter(row => row.task === name);
    for (const arm of "ABC") {
      assert.deepEqual(rows.filter(r => r.arm === arm).map(r => r.round), [1, 2, 3]);
      assert.equal(new Set(rows.flatMap((r, i) => r.arm === arm ? [i % 3] : [])).size, 3);
    }
  }
});

test("all views preserve the original, fallback pages fit, and search retrieves a real hit", async t => {
  for (const task of Object.values(cases)) {
    const dir = temporary(t);
    const log = artifact(task);
    writeFileSync(join(dir, "evidence.log"), log);
    const baseline = await view(dir, "A", task, {});
    const preview = await view(dir, "B", task, {});
    assert.ok(tokens.encode(baseline).length > 2000);
    assert.ok(tokens.encode(preview).length <= 2000);
    assert.match(preview, /omitted/);
    // At most 12 ASCII lines per follow-up. Each token consumes at least one byte.
    assert.ok(Math.max(...log.split("\n").map(s => Buffer.byteLength(s) + 1)) * 12 < 2000);
    const metrics = { searches: 0 };
    const found = await view(dir, "C", task, metrics);
    assert.equal(metrics.searches, 1);
    assert.ok(metrics.indexMs >= 0);
    assert.ok(Object.values(task.key).some(([, line]) => found.includes(task.rows[line])));
    assert.equal(await view(dir, "A", task, {}), baseline);
  }
});

test("a correct overall verdict cannot hide a missed or unsupported blocker", () => {
  const task = cases.tests;
  const checks = { coupon: { status: "PASS", line: 139, reason: "Wrong" },
    stock: { status: "BLOCK", line: 242, reason: "Wrong" } };
  const result = grade(task, { verdict: "BLOCK", checks }, artifact(task));
  assert.deepEqual(result.missed, ["coupon"]);
  assert.deepEqual(result.unsupported, ["stock"]);
  assert.equal(result.wrong, false);
  assert.deepEqual(grade(task, { verdict: "PASS", checks }, "").unverified, ["coupon", "stock"]);
  assert.equal(grade(cases.review, { verdict: "BLOCK", checks: {} }, "").wrong, true);
});

test("failed sessions retain usage without counting streaming updates twice", () => {
  const usage = { input: 42, cacheWrite: 3, cacheRead: 20, output: 6, cost: { total: 0.01 } };
  const stream = [
    { type: "message_update", usage },
    { type: "message_end", message: { role: "assistant", provider: "openai-codex",
        model: "gpt-6.2-sol", thinkingLevel: "low", stopReason: "error", usage } },
    { type: "agent_end", willRetry: true },
    { type: "message_update", usage },
  ].map(e => JSON.stringify(e)).join("\n");
  const result = score({ error: "timeout" }, stream);
  assert.equal(result.qualified, false);
  assert.equal(result.retries, 1);
  assert.equal(result.fresh, 90);
  assert.equal(result.cached, 40);
  assert.equal(result.output, 12);
  assert.equal(result.estimatedUSD, 0.02);
});

test("a late setup retry retains both times and cannot replace a model attempt", t => {
  const dir = temporary(t);
  const metrics = { ...schedule()[2], searches: 0, ms: 30 };
  for (const name of ["03", "retry/03"]) {
    const cwd = join(dir, name);
    mkdirSync(cwd, { recursive: true });
    writeFileSync(join(cwd, "evidence.log"), artifact(cases.tests));
    writeFileSync(join(cwd, "attempt.json"), JSON.stringify({ ...metrics, error: "no index" }));
  }
  const row = collect(dir)[2];
  assert.equal(row.ms, 60);
  assert.equal(row.retries, 1);
  assert.equal(row.qualified, false);
  writeFileSync(join(dir, "03/events.jsonl"), "");
  assert.throws(() => collect(dir), /Invalid retry/);
});

test("matched medians exclude a broken triplet but totals include the failed attempt", t => {
  const dir = temporary(t);
  const missing = collect(dir);
  assert.equal(summarize(missing).C.matched, 0);
  const rows = schedule().map(slot => ({ ...slot, qualified: true, errors: [],
    fresh: 100, cached: 80, output: 20, ms: 10, reads: 1, searches: 0, estimatedUSD: 1 }));
  Object.assign(rows[0], { qualified: false, missed: ["coupon"], estimatedUSD: 2 });
  const { A, B, C } = summarize(rows);
  assert.deepEqual([A.matched, B.matched, C.matched], [14, 14, 14]);
  assert.equal(A.missed, 1);
  assert.equal(A.recordedUSD, 16);
  assert.deepEqual(A.estimatedUSD, [1, 1, 1]);
  assert.throws(() => summarize(rows.slice(1)));
  mkdirSync(join(dir, "01"));
  writeFileSync(join(dir, "01/attempt.json"), '{"arm":"C"}');
  assert.throws(() => collect(dir), /Fixture mismatch/);
});
