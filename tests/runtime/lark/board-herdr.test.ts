import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "bun:test";

test("Workers reads only uniquely bound Herdr Pi panes on request", () => {
  const scope = mkdtempSync(join(tmpdir(), "herdr-board-"));
  const db = new DatabaseSync(join(scope, "receipts.sqlite"));
  try {
    db.exec(`CREATE TABLE threads(root,board_id);
      INSERT INTO threads VALUES('thread','message');
      CREATE TABLE implementation_jobs(root,issue_url,state,run_id,pr_url,reason);
      INSERT INTO implementation_jobs VALUES('thread','https://github.com/test/app/issues/4','running','lead',NULL,NULL)`);
    const checkout = join(scope, "test/app/4/checkout");
    const records = join(scope, "agents", "project");
    mkdirSync(records, { recursive: true });
    const record = {
      id: "lead",
      cwd: checkout,
      workspaceId: "ws",
      provider: "pi",
      lastStatus: "idle",
      runtimeInfo: { provider: "pi", sessionId: "native" },
      persistence: { provider: "pi", sessionId: "native", nativeHandle: "/example/session.jsonl" },
    };
    const save = (id: string, value: unknown) =>
      writeFileSync(join(records, id + ".json"), JSON.stringify(value));
    save("lead", record);
    const hit = {
      agent: "pi",
      cwd: checkout,
      pane_id: "w1234567:p98765",
      agent_status: "working",
      agent_session: {
        agent: "pi",
        source: "herdr:pi",
        kind: "path",
        value: record.persistence.nativeHandle,
      },
    };
    const response = join(scope, "response");
    const reply = (agents: unknown[]) =>
      writeFileSync(response, JSON.stringify({ result: { agents } }));
    reply([
      hit,
      {
        ...hit,
        pane_id: "foreign-handle",
        agent_session: { ...hit.agent_session, value: "/other" },
      },
      { ...hit, pane_id: "foreign-checkout", cwd: scope },
      { ...hit, pane_id: "unbound", agent_session: null },
      {
        ...hit,
        pane_id: "unverified-source",
        agent_session: { ...hit.agent_session, source: "custom" },
      },
    ]);
    const calls = join(scope, "calls");
    writeFileSync(
      join(scope, "herdr"),
      '#!/bin/sh\n[ "$*" = "agent list" ] || exit 66\necho call >> "$CALLS"\n/bin/cat "$RESPONSE"\n',
      { mode: 0o755 },
    );
    const snapshot = (runtime: string, entry: string, view: string, ...flags: string[]) => {
      const res = spawnSync(
        runtime,
        [
          entry,
          "--scope",
          scope,
          "--thread",
          "thread",
          "--snapshot",
          "--view",
          view,
          ...flags,
        ],
        {
          encoding: "utf8",
          env: {
            PATH: scope,
            PASEO_HOME: scope,
            CAFFEINE_DELIVERY_STATE: scope,
            RESPONSE: response,
            CALLS: calls,
          },
        },
      );
      assert.equal(res.status, 0, res.stderr);
      return res.stdout;
    };
    const run = (view: string, ...flags: string[]) =>
      snapshot(process.execPath, import.meta.resolveSync("@caffeine/lark/board-main"), view, ...flags);
    const plain = run("workers");
    assert.doesNotMatch(plain, /Herdr|example\/session/);
    run("activity", "--herdr");
    assert.equal(existsSync(calls), false);
    const enriched = run("workers", "--herdr");
    assert.match(enriched, /Coordinator +w1234567:p98765 +working/);
    assert.doesNotMatch(
      enriched,
      /foreign-handle|foreign-checkout|unbound|unverified-source|example\/session/,
    );
    assert.equal(readFileSync(calls, "utf8"), "call\n");
    const node = Bun.which("node");
    assert.ok(node);
    assert.equal(snapshot(node, join(import.meta.dirname, "../../../runtime/lark/board.mjs"), "workers", "--herdr"), enriched);
    const duplicate = join(scope, "agents", "second-copy");
    mkdirSync(duplicate);
    const alternate = { ...record.persistence, nativeHandle: "/other" };
    writeFileSync(
      join(duplicate, "lead.json"),
      JSON.stringify({ ...record, persistence: alternate }),
    );
    reply([
      hit,
      { ...hit, pane_id: "second-pane", agent_session: { ...hit.agent_session, value: "/other" } },
    ]);
    const ambiguous = run("workers", "--herdr");
    assert.doesNotMatch(ambiguous, /w1234567:p98765|second-pane/);
    assert.match(ambiguous, /Coordinator +lead/);
    assert.equal(run("workers"), plain);
    rmSync(duplicate, { recursive: true });
    reply([hit, { ...hit, pane_id: "duplicate" }]);
    assert.match(run("workers", "--herdr"), /No unique open Herdr pane/);
    reply([hit]);
    save("old", { ...record, id: "old" });
    assert.match(run("workers", "--herdr"), /No uniquely bound Pi session/);
    // A second copy cannot erase the historical worker's claim on the lead's path.
    for (const directory of ["aaa-copy", "zzz-copy"]) {
      const sibling = join(scope, "agents", directory);
      mkdirSync(sibling);
      const copy = (id: string, handle: string) =>
        writeFileSync(
          join(sibling, id + ".json"),
          JSON.stringify({
            ...record,
            id,
            persistence: { ...record.persistence, nativeHandle: handle },
          }),
        );
      copy("old", "/previous");
      const held = run("workers", "--herdr");
      assert.match(held, /No uniquely bound Pi session/);
      assert.doesNotMatch(held, /w1234567:p98765/);
      // A conflicting second handle may also be present only in the sibling copy.
      save("old", {
        ...record,
        id: "old",
        persistence: { ...record.persistence, nativeHandle: "/previous" },
      });
      copy("old", record.persistence.nativeHandle);
      assert.doesNotMatch(run("workers", "--herdr"), /w1234567:p98765/);
      copy("old", "/previous");
      assert.match(run("workers", "--herdr"), /Coordinator +w1234567:p98765 +working/);
      copy("sibling-only", record.persistence.nativeHandle);
      assert.doesNotMatch(run("workers", "--herdr"), /w1234567:p98765/);
      writeFileSync(
        join(sibling, "sibling-only.json"),
        JSON.stringify({
          ...record,
          id: "sibling-only",
          workspaceId: "unrelated",
        }),
      );
      assert.match(run("workers", "--herdr"), /Coordinator +w1234567:p98765 +working/);
      rmSync(sibling, { recursive: true });
      save("old", { ...record, id: "old" });
    }
    save("old", {
      ...record,
      id: "old",
      runtimeInfo: { ...record.runtimeInfo, sessionId: "stale" },
    });
    assert.doesNotMatch(run("workers", "--herdr"), /w1234567:p98765/);
    save("old", {
      ...record,
      id: "old",
      persistence: { ...record.persistence, nativeHandle: "/previous" },
    });
    save("lead", { ...record, runtimeInfo: { ...record.runtimeInfo, sessionId: "stale" } });
    assert.doesNotMatch(run("workers", "--herdr"), /w1234567:p98765/);
    save("lead", record);
    writeFileSync(join(records, "unreadable.json"), "{");
    const plainIncomplete = run("workers");
    assert.match(plainIncomplete, /Paseo run evidence unavailable/);
    const incomplete = run("workers", "--herdr");
    assert.match(incomplete, /Paseo run evidence unavailable/);
    assert.doesNotMatch(incomplete, /w1234567:p98765/);
    assert.match(incomplete, /Coordinator +lead/);
    assert.equal(
      incomplete.split("Issue workspace")[1],
      plainIncomplete.split("Issue workspace")[1],
    );
    rmSync(join(records, "unreadable.json"));
    mkdirSync(duplicate);
    writeFileSync(join(duplicate, "old.json"), "{");
    const uncertain = run("workers", "--herdr");
    assert.doesNotMatch(uncertain, /w1234567:p98765/);
    assert.match(uncertain, /pi +idle +old/);
    rmSync(duplicate, { recursive: true });
    writeFileSync(response, "not JSON");
    assert.match(run("workers", "--herdr"), /Herdr unavailable/);
    rmSync(join(scope, "herdr"));
    const offline = run("workers", "--herdr");
    assert.match(offline, /Herdr unavailable/);
    assert.match(offline, /Coordinator +lead/);
    assert.match(offline, /Saved state  running/);
  } finally {
    db.close();
    rmSync(scope, { recursive: true, force: true });
  }
}, 30000);
