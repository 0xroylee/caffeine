import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { spawnSync } from "node:child_process";
import { board } from "@vercel/board";
import { local } from "@vercel/board/backend-local";
import { test } from "bun:test";
import { readBoard, stage } from "@caffeine/lark/board-view";

test("terminal joins only the selected Board thread, delivery and issue workspace", async () => {
  const scope = mkdtempSync(join(tmpdir(), "caffeine-terminal-"));
  const backend = local({ dir: join(scope, "board") });
  const team = board({ backend });
  const db = new DatabaseSync(join(scope, "receipts.sqlite"));
  try {
    const root = await team.post("requests", { text: "First request", noSync: true });
    const other = await team.post("requests", { text: "Unrelated conversation", noSync: true });
    await team.reply(root.id, { text: "Confirmed\x1b[2J", noSync: true });
    // A viewer can attach while the Board writer is running, including before delivery is enabled.
    db.exec("CREATE TABLE threads(root TEXT PRIMARY KEY, board_id TEXT)");
    const thread = db.prepare("INSERT INTO threads VALUES(?,?)");
    thread.run("om_first", root.id);
    thread.run("om_other", other.id);
    let view = readBoard(scope, "om_first");
    assert.equal(stage(view.selected!), "intake");
    assert.equal(view.threads.length, 2);
    assert.equal(view.selected?.title, "First request");
    assert.deepEqual(
      view.events.map((e) => e.text),
      ["First request", "Confirmed\x1b[2J"],
    );
    assert.deepEqual(view.notices, []);
    assert.deepEqual(view.workers, []);

    db.exec(`CREATE TABLE implementation_jobs(root TEXT,issue_url TEXT, state TEXT, run_id TEXT, pr_url TEXT,reason TEXT);
      CREATE TABLE issue_activity(id INTEGER PRIMARY KEY, occurred_at INTEGER,kind TEXT,issue_url TEXT);
      CREATE TABLE grill_board_confirmations(root TEXT,event TEXT,turn_id TEXT);
      CREATE TABLE grill_turns(root TEXT,id TEXT,stamp INTEGER);
      INSERT INTO grill_turns VALUES('om_other','turn-2',2);
      INSERT INTO grill_board_confirmations VALUES('om_other','confirm','turn-2');`);
    assert.equal(stage(readBoard(scope, "om_other").selected!), "brief saved on Board");
    db.exec("INSERT INTO grill_turns VALUES('om_other','turn-3',3)");
    assert.equal(stage(readBoard(scope, "om_other").selected!), "intake");
    const issue = "https://github.com/User/Product/issues/7";
    const pr = "https://github.com/user/product/pull/11";
    db.prepare("INSERT INTO implementation_jobs VALUES(?,?,'running','lead',NULL,NULL)").run(
      "om_first",
      issue,
    );
    db.prepare("INSERT INTO issue_activity VALUES(1,1000,'started',?)").run(issue);
    const delivery = join(scope, "delivery");
    const issueDir = join(delivery, "user", "product", "7");
    const checkout = join(issueDir, "checkout");
    const agents = join(scope, "agents");
    const dir = join(agents, "issue-checkout");
    mkdirSync(checkout, { recursive: true });
    mkdirSync(dir, { recursive: true });
    for (const [id, cwd, workspaceId] of [
      ["lead", checkout, "ws"],
      ["reviewer", checkout, "ws"],
      ["wrong-workspace", checkout, "elsewhere"],
      ["wrong-checkout", scope, "ws"],
    ])
      writeFileSync(
        join(dir, id + ".json"),
        JSON.stringify({ id, title: id, cwd, workspaceId, provider: "pi", lastStatus: "idle" }),
      );
    const release = join(issueDir, "release.json");
    const ids = { implementerRunId: "lead", reviewerRunId: "reviewer" };
    writeFileSync(release, JSON.stringify({ ...ids, prUrl: pr }));
    view = readBoard(scope, "om_first", delivery, agents);
    assert.equal(view.events[0]?.text, "started");
    assert.deepEqual(view.workers, [{ role: "Coordinator", id: "lead" }]);
    assert.deepEqual(
      view.agents,
      ["lead", "reviewer"].map((id) => ({ id, title: id, provider: "pi", status: "idle" })),
    );
    db.prepare("UPDATE implementation_jobs SET state='review-ready',pr_url=?").run(pr);
    view = readBoard(scope, "om_first", delivery, agents);
    assert.deepEqual(view.workers, [
      { role: "Coordinator", id: "lead" },
      { role: "Implementer", id: "lead" },
      { role: "Reviewer", id: "reviewer" },
    ]);
    const tree = "b".repeat(40);
    const planFile = join(issueDir, "review-plan.json");
    writeFileSync(release, JSON.stringify({ prUrl: pr, tree, implementerRunId: "lead" }));
    writeFileSync(
      planFile,
      JSON.stringify({
        tree,
        baseline_commit: "a".repeat(40),
        checkpoint: "final",
        round: 2,
        implementerRunId: "lead",
        assignments: [
          {
            reviewerRunId: "reviewer",
            attempt: "a2",
            mode: "required",
            scopes: [{ id: "correctness", focus: "all" }],
          },
          {
            reviewerRunId: "optional",
            attempt: "b2",
            mode: "advisory",
            scopes: [{ id: "ux", focus: "form" }],
          },
        ],
      }),
    );
    writeFileSync(
      join(issueDir, "review.txt"),
      JSON.stringify({
        a2: `Review-assignment: final 2 reviewer required\nReview-attempt: a2\nReview-scopes: correctness\nReviewed-tree: ${tree}\nVERDICT: PASS`,
      }),
    );
    assert.deepEqual(readBoard(scope, "om_first", delivery, agents).workers.slice(2), [
      { role: "Reviewer", id: "reviewer", details: "final · required · correctness · PASS" },
      { role: "Reviewer", id: "optional", details: "final · advisory · ux · missing" },
    ]);
    const snapshot = spawnSync("node", [
      join(import.meta.dirname, "../../../runtime/lark/board.mjs"), "--scope", scope,
      "--thread", "om_first", "--view", "workers", "--snapshot",
    ], {encoding: "utf8", env: { PATH: process.env.PATH, CAFFEINE_DELIVERY_STATE: delivery, PASEO_HOME: scope }});
    assert.equal(snapshot.status, 0, snapshot.stderr);
    assert.match(snapshot.stdout, /Lark delivery/);
    const jobs = spawnSync("node", [
      join(import.meta.dirname, "../../../runtime/workers/job.mjs"), "list", "--scope", scope, "--json",
    ], { encoding: "utf8", env: { PATH: process.env.PATH, XDG_STATE_HOME: scope } });
    assert.equal(jobs.status, 0, jobs.stderr);
    assert.deepEqual(JSON.parse(jobs.stdout).managed, [
      { id: "lark:User/Product#7", owner: "paseo", target: "lead", status: "review-ready", actions: ["reply in Lark"], issue },
    ]);
    assert.match(snapshot.stdout, /reviewer · final · required · correctness · PASS/);
    assert.match(snapshot.stdout, /optional · final · advisory · ux · missing/);
    rmSync(planFile);
    writeFileSync(release, JSON.stringify({ ...ids, prUrl: "other" }));
    view = readBoard(scope, "om_first", delivery, agents);
    assert.deepEqual(view.workers, [{ role: "Coordinator", id: "lead" }]);
    assert.match(view.notices.join(" "), /do not match/);

    writeFileSync(release, JSON.stringify({ ...ids, prUrl: pr }));
    for (const [bin, entry] of [
      ["bun", import.meta.resolveSync("@caffeine/lark/board-main")],
      ["bun", join(import.meta.dirname, "../../../runtime/lark/board.mjs")],
      ["node", join(import.meta.dirname, "../../../runtime/lark/board.mjs")],
    ] as const) {
      const run = (...args: string[]) =>
        spawnSync(bin, [entry, "--scope", scope, ...args], {
          encoding: "utf8",
          env: { PATH: process.env.PATH, CAFFEINE_DELIVERY_STATE: delivery, PASEO_HOME: scope },
        });
      const result = run("--thread", "om_first", "--snapshot");
      assert.equal(result.status, 0, result.stderr);
      assert.match(result.stdout, /Saved state  review-ready/);
      assert.match(result.stdout, /start delivery/);
      assert.match(result.stdout, /independent reviewer/i);
      assert.match(result.stdout, /Board +Confirmed/);
      assert.doesNotMatch(result.stdout, /Unrelated conversation/);
      assert.equal(result.stdout.includes("\x1b"), false);
      const workers = run("--thread", "om_first", "--view", "workers", "--snapshot");
      assert.equal(workers.status, 0, workers.stderr);
      assert.match(workers.stdout, /Thread  om_first/);
      assert.match(workers.stdout, /Reviewer +reviewer/);
      assert.match(workers.stdout, /reviewer +pi +idle/);
      assert.doesNotMatch(workers.stdout, /^\[(Blueprint|Activity|Threads|Skills)\]$/m);
      const workerRows = result.stdout.split("\n[Workers]\n")[1]!.split("\n[Skills]\n")[0]!.trimEnd();
      assert.equal(workers.stdout.split("\n[Workers]\n")[1]!.trimEnd(), workerRows);
      const threads = run("--thread", "om_first", "--view", "threads");
      assert.equal(threads.status, 0, threads.stderr);
      assert.match(threads.stdout, /^\[Threads\]$/m);
      assert.doesNotMatch(threads.stdout, /Unrelated conversation/);
      const invalid = run("--view", "missing");
      assert.notEqual(invalid.status, 0);
      assert.match(invalid.stderr, /workers/);
      const missing = join(scope, "missing");
      assert.notEqual(
        spawnSync(bin, [join(import.meta.dirname, "../../../runtime/lark/board.mjs"), "--scope", missing])
          .status,
        0,
      );
      assert.equal(existsSync(missing), false);
    }
  } finally {
    db.close();
    await backend.close();
    rmSync(scope, { recursive: true, force: true });
  }
});
