import { test } from "bun:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
import { activatePilot, pilotAttempts } from "../../../plugins/lark/src/intake-pilot.ts";

function fixture() {
  const db = new DatabaseSync(":memory:");
  db.exec(`CREATE TABLE threads(root TEXT PRIMARY KEY,board_id TEXT);
    CREATE TABLE grill_threads(root TEXT PRIMARY KEY,request TEXT);
    CREATE TABLE grill_turns(root TEXT,id TEXT,stamp INTEGER,PRIMARY KEY(root,id));
    CREATE TABLE github_intake(root TEXT PRIMARY KEY,confirmed INTEGER DEFAULT 0);
    CREATE TABLE grill_board_confirmations(root TEXT,event TEXT,turn_id TEXT);`);
  const thread = (root: string) => {
    db.prepare("INSERT INTO threads VALUES(?,?)").run(root, root);
    db.prepare("INSERT INTO grill_threads VALUES(?,?)").run(root, "fixture");
  };
  const turn = (root: string, time: number) => {
    db.prepare("INSERT INTO grill_turns VALUES(?,?,?)").run(root, "m" + time, time);
    return pilotAttempts(db, root, "m" + time);
  };
  return { db, thread, turn };
}
test("first 20 new intake threads keep their cutoff across restarts and stop counting at confirmation", () => {
  const { db, thread, turn } = fixture();
  try {
    thread("old");
    activatePilot(db, 1000);
    turn("old", 1001);
    thread("backlog");
    turn("backlog", 999);
    turn("backlog", 1002);
    for (let i = 0; i < 21; i++) {
      thread("r" + i);
      turn("r" + i, 1100 + i);
    }
    activatePilot(db, 2000);
    turn("r0", 2100);
    assert.equal(db.prepare("select count(*) n from intake_pilot_threads").get()?.n, 20);
    for (const r of ["old", "backlog", "r20"]) assert.equal(pilotAttempts(db, r, "m"), undefined);
    const start = pilotAttempts(db, "r0", "m1100")!;
    start()({ input: 4, output: 3, cacheRead: 256, cacheWrite: 2 });
    start(); // process interruption
    assert.equal(
      db.prepare("select count(*) n from intake_pilot_calls where input is null").get()?.n,
      1,
    );
    db.exec("INSERT INTO grill_board_confirmations VALUES('r0','invalid',NULL)");
    assert.ok(pilotAttempts(db, "r0", "m"));
    db.exec("INSERT INTO grill_board_confirmations VALUES('r0','valid','m1100')");
    assert.equal(pilotAttempts(db, "r0", "m"), undefined);
    db.exec(
      "INSERT INTO github_intake VALUES('r1',0); UPDATE github_intake SET confirmed=1 WHERE root='r1'",
    );
    assert.equal(pilotAttempts(db, "r1", "m"), undefined);
  } finally {
    db.close();
  }
});

test("a format repair has its own token receipt and redelivery after reopening does not launch Pi", () => {
  const dir = mkdtempSync(join(tmpdir(), "intake-field-"));
  try {
    writeFileSync(join(dir, "config.json"), "{}");
    mkdirSync(join(dir, "bin"));
    writeFileSync(
      join(dir, "bin/pi"),
      `#!/usr/bin/env node
const fs=require("node:fs"),args=process.argv.slice(2);
if(args[args.indexOf("--mode")+1]!=="json"||!args.includes("--no-mcp"))process.exit(8);
fs.readFileSync(0);
const fixed=args[args.indexOf("--system-prompt")+1].includes("previous output was rejected");
console.log(JSON.stringify({type:"message_end",message:{role:"assistant",stopReason:"stop",usage:{input:10,output:4,cacheRead:128,cacheWrite:1},content:[{type:"text",text:fixed?'{"brief":"Done","runLength":"short"}':'invalid JSON'}]}}));
`,
      { mode: 0o700 },
    );
    const modulePath = (s: string) => new URL("../../../plugins/lark/src/" + s + ".ts", import.meta.url).href;
    const code = `import {DatabaseSync} from "node:sqlite";
      import {createGrill} from ${JSON.stringify(modulePath("grill-model"))};
      import {createGrillFlow} from ${JSON.stringify(modulePath("grill-flow"))};
      import {activatePilot} from ${JSON.stringify(modulePath("intake-pilot"))};
      const open=()=>new DatabaseSync(process.argv[1]+"/test.sqlite");
      let db=open();db.exec("create table threads(root text primary key);create table github_intake(root text primary key,confirmed integer)");
      const create=()=>createGrillFlow(db,async()=>({state:"sent",sentAt:2,messageId:"sent"}),{},createGrill(process.argv[1]+"/config.json"));
      let flow=create();activatePilot(db,1); db.exec("insert into threads values('root')");flow.begin("root","request");
      const turn=()=>flow.turn("root","goal",{id:"m",text:"request",raw:{createTime:2}},null);
      await turn();db.close();db=open();flow=create();await turn();
      console.log(JSON.stringify(db.prepare("select input,output,cache_read,cache_write from intake_pilot_calls order by id").all()));
      db.close();`;
    const output = execFileSync(process.execPath, ["--input-type=module", "-e", code, dir], {
      encoding: "utf8",
      env: {
        ...process.env,
        CAFFEINE_LARK_INTAKE_PILOT: "1",
        PATH: join(dir, "bin") + ":" + process.env.PATH,
      },
    });
    assert.deepEqual(
      JSON.parse(output),
      Array(2).fill({ input: 10, output: 4, cache_read: 128, cache_write: 1 }),
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
