// node tests/runtime/old-state/generate-from-baseline.ts <baseline-root>
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath, pathToFileURL } from "node:url";
import { normalize } from "./normalize.ts";

const baseline = process.argv[2];
if (!baseline) throw new Error("Supply the baseline root.");
const baselinePackage = resolve(baseline, "automation/caffeine");
const fixture = fileURLToPath(new URL("./fixture", import.meta.url));
const scratch = mkdtempSync(join(tmpdir(), "caffeine-old-state-"));
const stateDir = join(scratch, "lark");
const deliveryDir = join(scratch, "delivery");
const fakeDir = join(scratch, "fake");
const home = join(scratch, "home");
const appId = "old-state-app";
const appSecret = "old-state-secret";
const chatId = "old-state-chat";
const requester = "old-state-requester";
const repo = "fixture/product";
const digest = (...fields: unknown[]) =>
  createHash("sha256").update(JSON.stringify(fields)).digest("hex");
const dbPath = join(stateDir, digest(appId, chatId), "receipts.sqlite");
const running = {
  root: "old-running",
  issueUrl: "https://github.com/fixture/product/issues/17",
  request: "Deliver the fixture request",
  accepted: "The fixture request works",
};
const ready = {
  root: "old-ready",
  issueUrl: "https://github.com/fixture/product/issues/18",
  request: "Deliver the reviewed request",
  accepted: "The reviewed request works",
};

try {
  mkdirSync(fakeDir, { recursive: true });
  mkdirSync(home, { recursive: true });
  const { openBridge } = await import(pathToFileURL(join(baselinePackage, "lark/bridge.mjs")).href);
  let loseReply = false;
  let sent = 0;
  const tracker = {
    repo,
    find: () => null,
    create: () => {
      throw new Error("Unexpected GitHub creation");
    },
  };
  const backend = {
    repo,
    advance: () => {
      throw new Error("Unexpected Paseo advance");
    },
  };
  const bridge = openBridge({
    appId,
    appSecret,
    chatId,
    stateDir,
    tracker,
    githubRequester: requester,
    deliveryStateDir: deliveryDir,
    deliveryBackend: backend,
    request: async (request: Request) => {
      if (new URL(request.url).pathname.includes("tenant_access_token")) {
        return Response.json({ code: 0, tenant_access_token: "fixture-token" });
      }
      if (loseReply) throw new Error("Lost fixture response");
      return Response.json({
        code: 0,
        data: { message_id: `old-receipt-${++sent}`, create_time: "1700000000000" },
      });
    },
  });
  const boardIds = new Map<string, string>();
  for (const job of [running, ready]) {
    const board = await bridge.team.post("requests", {
      id: `board-${job.root}`,
      text: job.request,
      noSync: true,
    });
    const db = new DatabaseSync(dbPath);
    db.prepare("INSERT INTO threads VALUES(?,?)").run(job.root, board.id);
    db.close();
    boardIds.set(job.root, board.id);
    await bridge.ask(job.root, requester, "github", job.request);
  }
  const duplicate = await bridge.team.reply(boardIds.get(running.root), {
    id: digest("message", appId, chatId, "old-duplicate-command"),
    text: "開始實作",
    noSync: true,
  });
  await bridge.acknowledge(running.root, duplicate.id);
  await bridge.status(running.root, "fixture-progress", "Saved progress");
  await bridge.status(
    running.root,
    "implementation-start-v1",
    "已開始實作，完成審查後會在這裡貼出 PR",
  );
  loseReply = true;
  assert.equal(
    (await bridge.status(running.root, "fixture-pending", "Pending status")).state,
    "pending",
  );
  loseReply = false;
  const prUrl = "https://github.com/fixture/product/pull/18";
  await bridge.status(
    ready.root,
    "implementation-pr-v1",
    "實作與驗證已完成，PR 已準備好供審查：" + prUrl,
  );
  await bridge.close();

  const bin = join(scratch, "bin");
  const issueDir = join(deliveryDir, "fixture", "product", "17");
  const checkout = join(issueDir, "checkout");
  mkdirSync(bin);
  const fake = `#!/usr/bin/env node
const fs = require("node:fs"), path = require("node:path");
const args = process.argv.slice(2), name = path.basename(process.argv[1]);
const home = ${JSON.stringify(home)}, checkout = ${JSON.stringify(checkout)};
const value = flag => args[args.indexOf(flag) + 1];
let result;
if (name === "gh") {
  if (args[0] === "api") result = { default_branch: "main" };
  else { fs.mkdirSync(checkout, { recursive: true }); fs.writeFileSync(home + "/branch", "main"); result = ""; }
} else if (name === "git") {
  if (args[0] === "-C" && args[2] === "cat-file") result = "commit";
  else if (args[0] === "-C" && args[2] === "ls-tree") result = "";
  else if (args[0] === "remote") result = "https://github.com/fixture/product.git";
  else if (args[0] === "branch") result = fs.readFileSync(home + "/branch", "utf8");
  else if (args[0] === "status") result = "";
  else if (args[0] === "switch") { fs.writeFileSync(home + "/branch", args[2]); result = ""; }
  else if (args[1] === "--show-toplevel") result = checkout;
  else result = "c".repeat(40);
} else if (name === "paseo") {
  if (args[0] === "workspace" && args[1] === "ls")
    result = fs.existsSync(home + "/workspace") ? [{ workspaceId: "fixture-workspace", cwd: checkout, isolation: "local" }] : [];
  else if (args[0] === "workspace" && args[1] === "create") {
    fs.writeFileSync(home + "/workspace", "1"); result = { workspaceId: "fixture-workspace" };
  } else if (args[0] === "ls") result = [];
  else if (args[0] === "run") {
    const attempt = value("--title").split("/")[1], model = value("--model"), effort = value("--thinking");
    fs.mkdirSync(home + "/.paseo/agents/p", { recursive: true });
    fs.mkdirSync(home + "/.claude/projects/p", { recursive: true });
    fs.writeFileSync(home + "/.paseo/agents/p/fixture-agent.json", JSON.stringify({ runtimeInfo: { sessionId: "session-1" } }));
    fs.writeFileSync(home + "/.claude/projects/p/session-1.jsonl", [
      { type: "api-request", id: "request", params: { output_config: { effort } } },
      { type: "assistant", requestRef: "request", message: { model, content: [{ type: "text", text: "READY COORD1-" + attempt }] } },
    ].map(row => JSON.stringify(row)).join("\\n"));
    fs.writeFileSync(home + "/attempt", attempt);
    fs.writeFileSync(home + "/model", model);
    result = { agentId: "fixture-agent" };
  } else if (args[0] === "inspect") result = {
    Cwd: checkout, Provider: "claude", Model: fs.readFileSync(home + "/model", "utf8"), Thinking: "high", Mode: "auto"
  };
  else if (args[0] === "send") {
    fs.writeFileSync(home + "/message", fs.readFileSync(value("--prompt-file"), "utf8"));
    result = { agentId: "fixture-agent", status: "sent" };
  } else if (args[0] === "logs") {
    const items = [{ type: "assistant_message", text: "READY COORD1-" + fs.readFileSync(home + "/attempt", "utf8") }];
    if (fs.existsSync(home + "/message")) items.push({ type: "user_message", messageId: "fixture-message", text: fs.readFileSync(home + "/message", "utf8") });
    result = { agentId: "fixture-agent", items };
  } else throw new Error("Unexpected paseo command: " + args.join(" "));
} else throw new Error("Unexpected command: " + name);
console.log(typeof result === "string" ? result : JSON.stringify(result));
`;
  for (const name of ["gh", "git", "paseo"]) {
    writeFileSync(join(bin, name), fake, { mode: 0o700 });
  }
  const savedPath = process.env.PATH;
  const savedHome = process.env.HOME;
  process.env.PATH = bin + delimiter + savedPath;
  process.env.HOME = home;
  let runId: string;
  try {
    const { createPaseoDelivery } = await import(
      pathToFileURL(join(baselinePackage, "lark/paseo-delivery.mjs")).href
    );
    const result = await createPaseoDelivery({ repo, stateDir: deliveryDir }).advance(running);
    assert.equal(result.state, "running", JSON.stringify(result));
    assert.equal(result.runId, "fixture-agent");
    runId = result.runId;
    assert.ok(existsSync(join(issueDir, "handoffs")));
    assert.ok(existsSync(join(home, "message")), "baseline worker sent initial assignment");
  } finally {
    if (savedPath === undefined) delete process.env.PATH; else process.env.PATH = savedPath;
    if (savedHome === undefined) delete process.env.HOME; else process.env.HOME = savedHome;
  }
  // The test reconstructs the checkout directory and uses isolated git fakes.
  rmSync(checkout, { recursive: true, force: true });
  const published = join(deliveryDir, "fixture", "product", "18");
  mkdirSync(published, { recursive: true, mode: 0o700 });
  const tree = "b".repeat(40);
  const baselineCommit = "c".repeat(40);
  const evidence = {
    "release.json": {
      prUrl,
      sha: "a".repeat(40),
      tree,
      reviewerRunId: "fixture-reviewer",
      implementerRunId: "fixture-builder",
    },
    "required-checks.json": {
      baseline_commit: baselineCommit,
      required_checks: ["confirmed-acceptance"],
    },
    "receipts.json": [
      {
        required_check: "confirmed-acceptance",
        baseline_commit: baselineCommit,
        candidate_tree: tree,
        status: "PASS",
      },
    ],
  };
  for (const [name, value] of Object.entries(evidence)) {
    writeFileSync(join(published, name), JSON.stringify(value) + "\n", { mode: 0o600 });
  }
  writeFileSync(join(published, "review.txt"), `Reviewed-tree: ${tree}\nVERDICT: PASS\n`, {
    mode: 0o600,
  });

  const db = new DatabaseSync(dbPath);
  for (const job of [running, ready]) {
    db.prepare("UPDATE github_intake SET accepted=?,confirmed=1,url=? WHERE root=?").run(
      job.accepted,
      job.issueUrl,
      job.root,
    );
    db.prepare("INSERT INTO implementation_guidance(root,sent_at,state) VALUES(?,?,?)").run(
      job.root,
      1700000000000,
      "sent",
    );
  }
  db.prepare("INSERT INTO implementation_events VALUES(?)").run("old-duplicate-command");
  db.prepare(
    "INSERT INTO implementation_jobs(root,issue_url,request,accepted,state,run_id,next_at) " +
      "VALUES(?,?,?,?,?,?,?)",
  ).run(running.root, running.issueUrl, running.request, running.accepted, "running", runId, 0);
  db.prepare(
    "INSERT INTO implementation_jobs(root,issue_url,request,accepted,state,run_id,pr_url) " +
      "VALUES(?,?,?,?,?,?,?)",
  ).run(
    ready.root,
    ready.issueUrl,
    ready.request,
    ready.accepted,
    "review-ready",
    "ready-run",
    prUrl,
  );
  for (const [table, columns] of Object.entries({
    deliveries: ["sent_at"],
    implementation_jobs: ["notified", "start_notice", "final_notice"],
    implementation_guidance: ["state"],
    github_intake: ["summary_sent_at", "summary_message_id"],
  })) {
    for (const column of columns) db.exec(`ALTER TABLE "${table}" DROP COLUMN "${column}"`);
  }
  const quote = (value: unknown): string => {
    if (value === null) return "NULL";
    if (typeof value === "number" || typeof value === "bigint") return String(value);
    if (typeof value === "string") return "'" + value.replaceAll("'", "''") + "'";
    if (value instanceof Uint8Array) return "X'" + Buffer.from(value).toString("hex") + "'";
    throw new Error("Unsupported SQLite value");
  };
  const schema = db
    .prepare(
      "SELECT type,name,sql FROM sqlite_master WHERE sql IS NOT NULL " +
        "AND name NOT LIKE 'sqlite_%' ORDER BY type DESC,name",
    )
    .all() as Array<{ type: string; name: string; sql: string }>;
  const dump = ["PRAGMA foreign_keys=OFF;", "BEGIN TRANSACTION;"];
  for (const entry of schema.filter((entry) => entry.type === "table")) {
    dump.push(entry.sql + ";");
    for (const row of db.prepare(`SELECT * FROM "${entry.name}"`).all()) {
      dump.push(`INSERT INTO "${entry.name}" VALUES(${Object.values(row).map(quote).join(",")});`);
    }
  }
  for (const entry of schema.filter((entry) => entry.type !== "table")) dump.push(entry.sql + ";");
  dump.push("COMMIT;", "");
  db.close();
  rmSync(fixture, { recursive: true, force: true });
  mkdirSync(fixture, { recursive: true });
  writeFileSync(join(fixture, "receipts.sql"), dump.join("\n"));
  const boardDb = new DatabaseSync(join(stateDir, digest(appId, chatId), "board", "local.db"));
  const boardSchema = boardDb
    .prepare(
      "SELECT type,name,sql FROM sqlite_master WHERE sql IS NOT NULL " +
        "AND name NOT LIKE 'sqlite_%' ORDER BY type DESC,name",
    )
    .all() as Array<{ type: string; name: string; sql: string }>;
  const boardTables = boardSchema
    .filter((entry) => entry.type === "table")
    .map((entry) => ({
      name: entry.name,
      rows: boardDb.prepare(`SELECT * FROM "${entry.name}"`).all(),
    }));
  boardDb.close();
  mkdirSync(join(fixture, "board"));
  writeFileSync(
    join(fixture, "board", "local.json"),
    JSON.stringify(
      {
        schema: boardSchema,
        tables: boardTables,
      },
      null,
      2,
    ) + "\n",
  );
  cpSync(deliveryDir, join(fixture, "delivery"), { recursive: true });
  const comparisonState = join(scratch, "comparison-state");
  const comparisonDelivery = join(scratch, "comparison-delivery");
  cpSync(stateDir, comparisonState, { recursive: true });
  cpSync(deliveryDir, comparisonDelivery, { recursive: true });
  const noBunPath = (process.env.PATH ?? "")
    .split(delimiter)
    .filter((part) => part && !existsSync(join(part, "bun")))
    .join(delimiter);
  const outputs: Record<string, { stdout: string; exitCode: number | null }> = {};
  for (const args of [["list"], ["status", running.root], ["status", ready.root]]) {
    const result = spawnSync(process.execPath, [join(baselinePackage, "lark/cli.mjs"), ...args], {
      encoding: "utf8",
      env: {
        ...process.env,
        HOME: home,
        PATH: noBunPath,
        LARK_APP_ID: appId,
        LARK_APP_SECRET: appSecret,
        CAFFEINE_LARK_CHAT_ID: chatId,
        CAFFEINE_LARK_STATE: comparisonState,
        CAFFEINE_DELIVERY_STATE: comparisonDelivery,
        CAFFEINE_GITHUB_REPO: repo,
        CAFFEINE_GITHUB_REQUESTER: requester,
      },
    });
    assert.equal(result.status, 0, result.stderr);
    outputs[args.join(" ")] = {
      stdout: normalize(result.stdout, baselinePackage, scratch),
      exitCode: result.status,
    };
  }
  writeFileSync(join(fixture, "node-output.json"), JSON.stringify(outputs, null, 2) + "\n");
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
