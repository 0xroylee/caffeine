import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { cpSync, chmodSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync,
  statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath, pathToFileURL } from "node:url";
import { openBridge } from "@caffeine/lark/bridge";
import { createPaseoDelivery } from "@caffeine/messaging/paseo-delivery";

const fixture = fileURLToPath(new URL("./fixture", import.meta.url));
const appId = "old-state-app", appSecret = "old-state-secret", chatId = "old-state-chat";
const requester = "old-state-requester", repo = "fixture/product";
const hash = createHash("sha256").update(JSON.stringify([appId, chatId])).digest("hex");
const prUrl = "https://github.com/fixture/product/pull/17";
const root = mkdtempSync(join(tmpdir(), "caffeine-old-worker-"));
const state = join(root, "lark"), delivery = join(root, "delivery"), home = join(root, "home");
const dbPath = join(state, hash, "receipts.sqlite");
const checkout = join(delivery, "fixture/product/17/checkout");
const issueDir = join(delivery, "fixture/product/17"), bin = join(root, "bin");
const log = join(root, "calls.jsonl");
const expectedReview = `Reviewed-tree: ${"b".repeat(40)}\nVERDICT: PASS`;
type Row = Record<string, string | number | null>;

function files(dir: string): Record<string, { content: string; mode: number }> {
  const result: Record<string, { content: string; mode: number }> = {};
  const visit = (relative: string) => {
    for (const entry of readdirSync(join(dir, relative), { withFileTypes: true })) {
      const path = join(relative, entry.name);
      if (entry.isDirectory()) visit(path);
      else result[path] = { content: readFileSync(join(dir, path), "utf8"),
        mode: statSync(join(dir, path)).mode & 0o777 };
    }
  };
  visit("");
  return result;
}
function restore() {
  mkdirSync(join(state, hash, "board"), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec(readFileSync(join(fixture, "receipts.sql"), "utf8"));
  db.close();
  const snapshot = JSON.parse(readFileSync(join(fixture, "board/local.json"), "utf8")) as {
    schema: Array<{ type: string; sql: string }>;
    tables: Array<{ name: string; rows: Row[] }>;
  };
  const board = new DatabaseSync(join(state, hash, "board/local.db"));
  for (const item of snapshot.schema.filter(item => item.type === "table")) board.exec(item.sql);
  for (const table of snapshot.tables) for (const row of table.rows) {
    const values = Object.values(row);
    board.prepare(`INSERT INTO "${table.name}" VALUES(${values.map(() => "?").join(",")})`)
      .run(...values);
  }
  for (const item of snapshot.schema.filter(item => item.type !== "table")) board.exec(item.sql);
  board.close();
  cpSync(join(fixture, "delivery"), delivery, { recursive: true });
  const setModes = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) setModes(path); else chmodSync(path, 0o600);
    }
  };
  setModes(delivery);
  mkdirSync(checkout, { recursive: true });
}
function fakeCommands() {
  mkdirSync(bin, { recursive: true });
  mkdirSync(home, { recursive: true });
  const source = `#!/usr/bin/env node
const fs = require("node:fs"), path = require("node:path");
const args = process.argv.slice(2), name = path.basename(process.argv[1]);
const checkout = ${JSON.stringify(checkout)}, log = ${JSON.stringify(log)};
fs.appendFileSync(log, JSON.stringify({ name, args }) + "\\n");
let result;
if (name === "git") {
  if (args[0] === "-C" && args[2] === "cat-file") result = "commit";
  else if (args[0] === "-C" && args[2] === "ls-tree") result = "";
  else if (args[0] === "remote") result = "https://github.com/fixture/product.git";
  else if (args[0] === "branch") result = "codex/coffee-bean-issue-17";
  else if (args[1] === "--show-toplevel") result = checkout;
  else throw Error("unexpected git " + args.join(" "));
} else if (name === "paseo") {
  if (args[0] === "workspace" && args[1] === "ls")
    result = [{ workspaceId: "fixture-workspace", cwd: checkout, isolation: "local" }];
  else if (args[0] === "inspect") {
    const id = args[1];
    result = { Id: id, Name: id === "reviewer" ? "job/reviewer/1" :
      id === "builder" ? "job/builder/1" : "job/coordinator/1", Cwd: checkout,
      Provider: "claude", Model: "claude-sonnet-5-5", Thinking: "high", Mode: "auto" };
  } else if (args[0] === "logs" && args[1] === "reviewer")
    result = { agentId: "reviewer", items: [{ type: "assistant_message", text: ${JSON.stringify(expectedReview)} }] };
  else throw Error("unexpected paseo " + args.join(" "));
} else if (name === "gh" && args[0] === "api") {
  const route = args[1];
  if (route.includes("/pulls/")) result = { state: "open", draft: false,
    html_url: ${JSON.stringify(prUrl)}, base: { ref: "main", repo: { full_name: "fixture/product" } },
    head: { ref: "codex/coffee-bean-issue-17", repo: { full_name: "fixture/product" }, sha: "a".repeat(40) } };
  else if (route.includes("/branches/")) result = { commit: { sha: "a".repeat(40), commit: { tree: { sha: "b".repeat(40) } } } };
  else if (route.includes("/compare/")) result = { status: "ahead" };
  else throw Error("unexpected gh " + args.join(" "));
} else throw Error("unexpected command " + name);
console.log(typeof result === "string" ? result : JSON.stringify(result));
`;
  for (const name of ["git", "gh", "paseo"]) writeFileSync(join(bin, name), source, { mode: 0o700 });
  process.env.PATH = bin + delimiter + process.env.PATH;
  process.env.HOME = home;
  delete process.env.PASEO_HOST;
}
function commands(): Array<{ name: string; args: string[] }> {
  return readFileSync(log, "utf8").trim().split("\n").map(line => JSON.parse(line));
}
function addRelease() {
  const tree = "b".repeat(40), sha = "a".repeat(40), baselineCommit = "c".repeat(40);
  for (const [name, value] of Object.entries({
    "release.json": { prUrl, sha, tree, reviewerRunId: "reviewer", implementerRunId: "builder" },
    "receipts.json": [{ required_check: "confirmed-acceptance", baseline_commit: baselineCommit,
      candidate_tree: tree, status: "PASS" }],
  })) writeFileSync(join(issueDir, name), JSON.stringify(value) + "\n", { mode: 0o600 });
  writeFileSync(join(issueDir, "review.txt"), expectedReview + "\n", { mode: 0o600 });
}

try {
  restore();
  fakeCommands();
  const initial = files(delivery);
  const prior = new DatabaseSync(dbPath);
  for (const [table, columns] of Object.entries({ deliveries: ["sent_at"],
    implementation_jobs: ["notified", "start_notice", "final_notice"],
    implementation_guidance: ["state"], github_intake: ["summary_sent_at", "summary_message_id"] })) {
    const existing = prior.prepare(`PRAGMA table_info("${table}")`).all().map(row => row.name);
    for (const column of columns) assert.ok(!existing.includes(column), `${table}.${column}`);
  }
  const receipts = prior.prepare("SELECT id,body_hash,claimed,receipt FROM deliveries ORDER BY id").all();
  assert.equal(receipts.filter(row => row.claimed === 1 && row.receipt === null).length, 1);
  const oldJobs = prior.prepare("SELECT root,state,run_id,pr_url FROM implementation_jobs ORDER BY root").all();
  const savedRun = oldJobs.find(row => row.root === "old-running")?.run_id;
  assert.equal(savedRun, "fixture-agent");
  const priorQueries = ["SELECT root,board_id FROM threads ORDER BY root",
    "SELECT root,kind,requester FROM intake_questions ORDER BY root",
    "SELECT root,repo,title,request,accepted,confirmed,url FROM github_intake ORDER BY root",
    "SELECT id FROM implementation_events ORDER BY id",
    "SELECT root,sent_at FROM implementation_guidance ORDER BY root"];
  const preserved = priorQueries.map(query => prior.prepare(query).all());
  prior.close();
  const backendFactory = process.argv.includes("--baseline")
    ? (await import(pathToFileURL(join(process.env.CAFFEINE_BASELINE!,
        "automation/caffeine/lark/paseo-delivery.mjs")).href)).createPaseoDelivery
    : createPaseoDelivery;
  const backend = { repo, ...backendFactory({ repo, stateDir: delivery }) };
  const notices: string[] = [];
  const handlers = new Map<string, (message: unknown) => void | Promise<void>>();
  const pending: Promise<unknown>[] = [];
  const open = async () => {
    const bridge = openBridge({ appId, appSecret, chatId, stateDir: state,
      deliveryStateDir: delivery, githubRequester: requester,
      tracker: { repo, find: () => null, create: () => { throw Error("unexpected create"); } },
      deliveryBackend: backend,
      channelFactory: () => ({
        on: (name: string, handler: (message: unknown) => void | Promise<void>) => handlers.set(name, handler),
        connect: async () => {}, disconnect: async () => {}, botIdentity: { openId: "old-state-bot" },
      }) as unknown as ReturnType<NonNullable<Parameters<typeof openBridge>[0]["channelFactory"]>>,
      request: async (request) => {
        if (request.url.includes("tenant_access_token")) return Response.json({ code: 0, tenant_access_token: "token" });
        const body = await request.json();
        notices.push(JSON.parse(body.content).text);
        return Response.json({ code: 0, data: { message_id: "new-final", create_time: "1700000000002" } });
      },
    });
    const processMessage = bridge.chat.processMessage.bind(bridge.chat);
    bridge.chat.processMessage = (...args) => {
      const promise = processMessage(...args);
      pending.push(promise);
      return promise;
    };
    await bridge.chat.initialize();
    return bridge;
  };
  let bridge = await open();
  try {
    const migrated = new DatabaseSync(dbPath);
    for (const [table, columns] of Object.entries({ deliveries: ["sent_at"],
      implementation_jobs: ["notified", "start_notice", "final_notice"],
      implementation_guidance: ["state"], github_intake: ["summary_sent_at", "summary_message_id"] })) {
      const actual = migrated.prepare(`PRAGMA table_info("${table}")`).all().map(row => row.name);
      for (const column of columns) assert.ok(actual.includes(column));
    }
    migrated.close();
    const saved = await bridge.status("old-running", "fixture-progress", "Saved progress");
    assert.equal(saved.state, "sent");
    assert.equal(saved.messageId, "old-receipt-4");
    assert.equal((await bridge.status("old-running", "fixture-pending", "Pending status")).state, "pending");
    await bridge.reconcile();
    assert.equal(bridge.deliveryStatus("old-running")?.state, "running");
    assert.equal(bridge.deliveryStatus("old-running")?.runId, savedRun);
    assert.equal(notices.length, 0);
    addRelease();
    bridge.startDelivery("old-running");
    await bridge.reconcile();
    assert.equal(bridge.deliveryStatus("old-running")?.state, "review-ready",
      JSON.stringify(bridge.deliveryStatus("old-running")));
    assert.equal(bridge.deliveryStatus("old-running")?.prUrl, prUrl);
    assert.equal(bridge.deliveryStatus("old-running")?.runId, savedRun);
    assert.deepEqual(notices, ["Implementation and verification are complete. PR ready for review: " + prUrl]);
    const callsBeforeRestart = commands();
    await bridge.chat.shutdown();
    await bridge.close();
    bridge = await open();
    await handlers.get("message")!({ chatId, messageId: "old-duplicate-command", rootId: "old-running",
      senderId: requester, content: "開始實作", chatType: "group", rawContentType: "text",
      mentionedBot: false, createTime: 1700000000001, mentions: [], resources: [] });
    await Promise.all(pending.splice(0));
    await bridge.reconcile();
    await bridge.reconcile();
    assert.equal(notices.length, 1);
    assert.deepEqual(commands(), callsBeforeRestart);
    assert.equal(bridge.deliveryStatus("old-running")?.state, "review-ready");
    assert.equal(bridge.deliveryStatus("old-ready")?.finalNotification, "sent");
  } finally {
    await bridge.chat.shutdown();
    await bridge.close();
  }
  const after = files(delivery);
  for (const [name, value] of Object.entries(initial)) assert.deepEqual(after[name], value, name);
  const added = Object.keys(after).filter(name => !(name in initial)).sort();
  assert.deepEqual(added, ["fixture/product/17/receipts.json", "fixture/product/17/release.json",
    "fixture/product/17/review.txt"]);
  const calls = commands();
  const paseo = calls.filter(call => call.name === "paseo").map(call => call.args);
  assert.ok(paseo.some(args => args[0] === "workspace" && args[1] === "ls"));
  assert.ok(paseo.some(args => args[0] === "inspect" && args[1] === "fixture-agent"));
  assert.ok(paseo.some(args => args[0] === "inspect" && args[1] === "reviewer"));
  assert.ok(paseo.some(args => args[0] === "logs" && args[1] === "reviewer"));
  assert.ok(paseo.every(args => args[0] !== "run" && args[0] !== "send" &&
    !(args[0] === "workspace" && args[1] === "create")));
  assert.ok(calls.some(call => call.name === "gh" && call.args[1]?.includes("/pulls/17")));
  const db = new DatabaseSync(dbPath);
  const currentReceipts = db.prepare("SELECT id,body_hash,claimed,receipt FROM deliveries ORDER BY id").all();
  for (const row of receipts) assert.deepEqual(currentReceipts.find(current => current.id === row.id), row);
  assert.equal(currentReceipts.length, receipts.length + 1);
  for (const [index, query] of priorQueries.entries()) assert.deepEqual(db.prepare(query).all(), preserved[index]);
  db.close();
  console.log(JSON.stringify({ paseo, added, files: after }));
} finally {
  rmSync(root, { recursive: true, force: true });
}
