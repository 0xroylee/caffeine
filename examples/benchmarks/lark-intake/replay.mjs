import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createGrill } from "../../../automation/coffee-bean/src/lark/grill-model.ts";
import { createGrillFlow } from "../../../automation/coffee-bean/src/lark/grill-flow.ts";
import { gradeBudgetAmount } from "./budget-amount.mjs";

const fixture = JSON.parse(readFileSync(new URL("./cases.json", import.meta.url), "utf8"));
const name = process.argv[2];
if (!Object.hasOwn(fixture.messages, name ?? "")) {
  console.error("Choose one interview: " + Object.keys(fixture.messages).join(", "));
  process.exit(2);
}

const messages = fixture.messages[name];
const configured = name === "handbook" || name === "filing_conflict";
const repo = configured ? "0xroylee/coffee-bean-factory" : "fixture/warehouse-fixture";
const root = "synthetic-thread";
const dir = mkdtempSync(join(tmpdir(), "lark-interview-"));
let db;
try {
  const config = JSON.parse(readFileSync(new URL("../../../automation/coffee-bean/lark/grill.example.json", import.meta.url), "utf8"));
  if (name === "csv") {
    const checkout = join(dir, "warehouse-fixture");
    mkdirSync(join(checkout, "docs"), { recursive: true });
    copyFileSync(new URL("./warehouse-map.md", import.meta.url), join(checkout, "docs/feature-map.md"));
    const git = (...args) => execFileSync("git", ["-c", "core.hooksPath=/dev/null", ...args], { cwd: checkout, encoding: "utf8" }).trim();
    git("init", "-q", "--template=");
    git("remote", "add", "origin", "https://github.com/" + repo + ".git");
    git("add", "docs/feature-map.md");
    git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgSign=false", "commit", "-qm", "Pin fixture map");
    config.featureMap = {
      checkout, revision: git("rev-parse", "HEAD"),
      aliases: { "stock.single-import": ["stock import --help"], "stock.bulk-import": ["bulk import", "批次匯入"] },
    };
  }

  const settings = join(dir, "settings.json");
  writeFileSync(settings, JSON.stringify(config));
  let decisions = 0;
  function open() {
    db = new DatabaseSync(join(dir, "receipts.sqlite"));
    const interview = createGrill(settings, undefined, { githubRepo: repo });
    const send = async () => ({ state: "sent", sentAt: 1, messageId: "fixture" });
    const issues = { row: () => ({ repo, confirmed: false }), existing: () => false, invalidateSummary() {}, summarize: send };
    const attachments = name === "correction" ? { forModel: () => ({ attachments: [fixture.correctionAttachment], images: [] }) } : undefined;
    return createGrillFlow(db, send, issues, async input => {
      decisions++;
      return interview(input);
    }, attachments);
  }

  let flow = open();
  flow.begin(root, messages[0]);
  const kind = name === "csv" || configured ? "github" : "board";
  for (const [index, text] of messages.entries()) {
    const message = { id: "m" + index, text, raw: { createTime: index + 1 } };
    const answer = index ? text : null;
    const start = performance.now();
    await flow.turn(root, kind, message, answer);
    const saved = db.prepare("SELECT decision, failed FROM grill_turns WHERE root=? AND id=?").get(root, message.id);
    assert.ok(saved?.decision && !saved.failed, "Model turn failed");
    const decision = JSON.parse(saved.decision);
    const amountCheck = gradeBudgetAmount(name, decision);
    console.log(JSON.stringify({ turn: index + 1, ms: Math.round(performance.now() - start), decision, amountCheck }));
    if (name === "handbook") {
      assert.ok(decision.brief, "A clear request in the configured repository should reach a brief on the first turn");
    }
    if (name === "filing_conflict") {
      assert.ok(decision.reply || decision.questions, "A conflicting filing request needs clarification");
    }
    if (amountCheck && amountCheck.verdict !== "pass") {
      process.exitCode = amountCheck.verdict === "fail" ? 1 : 2;
    }
    if (name === "correction" && index === 1) {
      const before = decisions;
      db.close();
      flow = open();
      await flow.turn(root, kind, message, answer);
      assert.equal(decisions, before, "Redelivery repeated the interview");
    }
  }
} finally {
  db?.close();
  rmSync(dir, { recursive: true, force: true });
}
