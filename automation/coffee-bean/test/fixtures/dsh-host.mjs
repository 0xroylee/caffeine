#!/usr/bin/env node
// Control the host's response independently of Bean's stored job and request keys.
import { readFileSync, writeFileSync, existsSync, appendFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import assert from "node:assert/strict";
import { join } from "node:path";
const argv = process.argv.slice(2);
const orca = argv[0] === "agent";
if (orca) argv.shift();
const [action, target] = argv;
const arg = (key) => argv[argv.indexOf(key) + 1];
const fault = process.env.FAULT;
const model = process.env.EXPECTED_MODEL;
const effort = process.env.EXPECTED_EFFORT || undefined;
const id = "cbafaaaa-3333-4444-a000-000000000001";
const path = join(process.cwd(), "session.json");
const state = existsSync(path) ? JSON.parse(readFileSync(path)) : {entries: []};
const save = () => writeFileSync(path, JSON.stringify(state));
const reply = (result) => console.log(JSON.stringify(orca ? {result} : result));
const agent = "dsh";
const kind = "chat";
const worktreeId = "repo::" + process.cwd();
const chat = {agent, kind, orcaSessionId:id, worktreeId, hostId:"local", state:fault==="busy"?"working":"done",
  paneKey:"structured-agent-session-" + id + ":leaf", lastAssistantMessage:state.entries.at(-1)?.text};
function turn(text, answer) {
  for (const [role, content] of [["user", text], ["assistant", answer]]) {
    state.entries.push({kind:"message", role, text:content, type:role+"_message", messageId:"m"+state.entries.length});
  }
  save();
}
function log(operation) {
  appendFileSync("effects", operation + "\n");
}
const dbPath = join(process.env.ORCA_USER_DATA_PATH, "agent-session-domain.db");
if (action === "provider") {
  assert.deepEqual(argv.slice(1,4), ["models", "deepseek-harness", "--thinking"]);
  if (fault === "plugin") process.exit(1);
  reply(fault === "catalog" ? [] : [{id:model, thinkingOptionIds:["high"]}]);
} else if (action === "models") {
  assert.equal(arg("--agent"), "dsh");
  if (fault === "plugin") process.exit(1);
  reply({agent,models:fault === "catalog" ? [] : [{id:model,efforts:[{value:"high"}]}]});
} else if (action === "run" || action === "launch") {
  assert.equal(arg("--model"),model);
  const flag = orca ? "--effort" : "--thinking";
  assert.equal(argv.includes(flag) ? arg(flag) : undefined, effort);
  if (orca) {
    assert.equal(arg("--surface"), "chat");
    assert.equal(arg("--agent"), agent);
    assert.equal(arg("--worktree"), "path:"+process.cwd());
    const db = new DatabaseSync(dbPath);
    db.exec("CREATE TABLE agent_session_records(session_id TEXT PRIMARY KEY,record_json TEXT)");
    db.prepare("INSERT INTO agent_session_records VALUES(?,?)").run(id, JSON.stringify({
      sessionId:id, provider:agent, location:{workspaceId:worktreeId,executionHostId:"local"},
      launchDirectory:process.cwd(), providerHandleChain:[{handle:{nativeId:"native-1"}}],
      options:{model:fault === "wrong" ? "other" : model, effort},
    }));
    db.close();
  } else {
    assert.equal(arg("--provider"), "deepseek-harness");
    assert.equal(arg("--cwd"), process.cwd());
    assert.ok(!argv.includes("--mode"));
    state.name = arg("--title");
  }
  const prompt = orca ? arg("--prompt") : arg("--no-wait");
  turn(prompt, prompt.match(/READY j-\w+/)[0]);
  log("launch");
  if (fault === "lost-launch") process.exit(1);
  reply({agentId:id, outcome:{kind:fault === "terminal" ? "terminal":"structured",sessionId:id}});
} else if (action === "ls") {
  reply([{name:state.name,cwd:"~/repo",id,archivedAt:null}]);
} else if (action === "list") {
  reply({truncated:false,hostScope:{hostIds:["local"],omittedHostIds:[]},
    agents:!state.entries.length?[]:fault==="duplicate"?[chat,chat]:[chat]});
} else if (action === "inspect") {
  assert.equal(target,id);
  reply({Id:id,Archived:false,Cwd:process.cwd(),Provider:"deepseek-harness",
    Model:fault === "wrong" ? "other": model,Thinking:effort,Status:fault==="busy"?"running":"idle"});
} else if (action === "logs" || action === "read") {
  assert.equal(target,orca?"orca_session_id:"+id:id);
  const entries = fault === "duplicate" ? state.entries.concat(state.entries) : state.entries;
  reply(orca?{...chat,source:"chat",entries,limited:false}:{agentId:id,items:entries});
} else if (action === "send") {
  assert.equal(target,orca?"orca_session_id:"+id:id);
  const prompt = orca ? argv[2] : readFileSync(arg("--prompt-file"),"utf8");
  log("send");
  if (fault === "unknown") process.exit(1);
  turn(prompt,"finished");
  if (fault === "lost-send") process.exit(1);
  reply({status:"accepted",receipt:{kind,orcaSessionId:id,requestId:"r"+state.entries.length,chat:{sessionId:id}}});
} else if (action === "wait") {
  assert.equal(target,"r"+state.entries.length);
  reply({requestId:target,orcaSessionId:id,status:"done",turn:fault==="shared"?"shared":"own",outcome:"success"});
} else throw new Error("Unexpected action "+action);
