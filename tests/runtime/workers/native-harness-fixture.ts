import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveRoutes } from "@caffeine/core/routes/resolve";

const defaultRoutes = resolveRoutes();
const defaultPaseoCatalog = Object.groupBy(
  (["plan", "build", "review"] as const).map(role => {
    const { provider, model, effort } = defaultRoutes[role].route;
    return { provider, id: model, thinkingOptionIds: [effort] };
  }),
  model => model.provider,
);

const toolSource = String.raw`#!/usr/bin/env node
const fs = require("node:fs"), path = require("node:path"), cp = require("node:child_process"), crypto = require("node:crypto");
const args = process.argv.slice(2), name = path.basename(process.argv[1]), cwd = fs.realpathSync(process.cwd()), home = process.env.HOME;
const flag = key => args[args.indexOf(key)+1];
const out = data => console.log(JSON.stringify(data));
function append(file, rows) {
  fs.mkdirSync(path.dirname(file), {recursive:true});
  fs.appendFileSync(file, rows.map(row => JSON.stringify(row)).join("\n")+"\n");
}
function endedDelivery() {
  const db = new (require("node:sqlite").DatabaseSync)(path.join(process.env.CAFFEINE_WORKER_STATE,"jobs.sqlite"), {readOnly:true});
  try { return db.prepare("SELECT count(*) AS n FROM native_delivery_ends").get().n>0; }
  finally { db.close(); }
}
function traceAdmission(pane) {
  if(!fs.existsSync(path.join(home,"trace-admission"))) return;
  const db = new (require("node:sqlite").DatabaseSync)(path.join(process.env.CAFFEINE_WORKER_STATE,"jobs.sqlite"), {timeout:0});
  let locked = false;
  try {
    db.exec("BEGIN IMMEDIATE");
    db.exec("ROLLBACK");
  } catch (error) {
    if(error.errcode !== 5) throw error;
    locked = true;
  } finally { db.close(); }
  append(path.join(home,"admission.jsonl"),[{pane,locked}]);
}
const agentsFile = path.join(home,"pi-agents.json");
const agents = () => fs.existsSync(agentsFile) ? JSON.parse(fs.readFileSync(agentsFile,"utf8")) : [];
function startPi(command, argv, agent, env = process.env, structured = true) {
  const child = cp.spawn(command, argv, { detached:true, stdio:"ignore", env });
  fs.appendFileSync(path.join(home,"pi-pids"), child.pid+"\n");
  fs.writeFileSync(agentsFile, JSON.stringify([...agents(), agent]));
  child.unref();
  if (structured) out({});
}
if (name === "pi") {
  if (args[0]==="--version") { console.log("1.10.0"); process.exit(); }
  const locator=flag("--caffeine-worker-socket"), file=flag("--session"), token=flag("--caffeine-worker-token");
  const generation=crypto.randomUUID(), session=crypto.randomUUID(), endpoint=path.join(path.dirname(locator),"pi.sock");
  const provider=flag("--provider"), model=flag("--model"), tools=flag("--tools").split(",").sort(), thinking=flag("--thinking");
  append(file,[{type:"session",id:session}]);
  require("node:net").createServer(socket => {
    let input="";
    socket.on("data",buffer => {
      input+=buffer;
      if(!input.endsWith("\n")) return;
      const request=JSON.parse(input);
      if(request.token!==token || request.profile?.provider!==provider || request.profile?.model!==model ||
          (request.profile?.thinking??"off")!==thinking || JSON.stringify(request.profile?.tools?.slice().sort())!==JSON.stringify(tools))
        return socket.end(JSON.stringify({refused:"Pi fixture profile mismatch"})+"\n");
      if(request.kind==="identify") return socket.end(JSON.stringify({
        ready:true,verified:true,session,generation,file,cwd,pane:process.env.ORCA_PANE_KEY,processId:process.pid,
      })+"\n");
      const prompt=request.text, id=crypto.randomUUID(), rows=[{type:"message",id,message:{role:"user",content:prompt}}];
      const suffix=prompt.split("\n").at(-1).match(/STATUS: SUCCESS .+$/)?.[0];
      if (suffix && prompt.includes("Implement only") && fs.existsSync(path.join(home,"pi-build")))
        fs.writeFileSync(path.join(cwd,"code.txt"),"changed\n");
      const fields=prompt.split("\n").filter(l=>/^(Review-assignment|Review-attempt|Review-scopes|Reviewed-tree): /.test(l));
      const diff=prompt.match(/^Diff: (.+)$/m)?.[1];
      let parentId=id;
      if(diff) {
        const call=crypto.randomUUID(), requested=crypto.randomUUID(), read=crypto.randomUUID();
        rows.push({type:"message",id:requested,parentId,message:{role:"assistant",content:[{type:"toolCall",name:"read",id:call,arguments:{path:diff}}]}});
        rows.push({type:"message",id:read,parentId:requested,message:{role:"toolResult",toolName:"read",toolCallId:call,isError:false,content:fs.readFileSync(diff,"utf8")}});
        parentId=read;
      }
      const ready=prompt.match(/Reply only (READY [^\n]+)\s*$/)?.[1];
      const correction = path.join(home,"reject-review");
      const reject = fields.length && fs.existsSync(correction);
      if (reject) fs.unlinkSync(correction);
      const response=ready || (fields.length ? fields.join("\n")+"\nVERDICT: "+(reject?"NEEDS_CHANGES":"PASS") : prompt.includes("Triage the supplied brief") ? "Actual triage report" : "Fixture implementation.\n"+suffix);
      rows.push({type:"message",id:crypto.randomUUID(),parentId,message:{role:"assistant",provider,model,stopReason:"stop",content:response}});
      append(file,rows);
      append(path.join(home,"calls.jsonl"),[{name:"pi",session,model,effort:thinking,prompt,tools}]);
      socket.end(JSON.stringify({submitted:true})+"\n");
    });
  }).listen(endpoint,()=>{
    fs.chmodSync(endpoint,0o600);
    fs.writeFileSync(locator,JSON.stringify({endpoint,generation,session,processId:process.pid}),{mode:0o600});
  });
  return;
} else
if (name === "herdr") {
  if (args.includes("--version")) console.log("herdr 0.9.0");
  else if (args.includes("get")) {
    const afterClose=path.join(home,"unreadable-pane-after-close");
    if(fs.existsSync(afterClose) && args.includes(fs.readFileSync(afterClose,"utf8")) && endedDelivery()) {
      console.error("EACCES: pane inventory unavailable");
      process.exit(2);
    }
    const file=path.join(home,"defer-pane-get");
    if(fs.existsSync(file)) {
      const rule=JSON.parse(fs.readFileSync(file,"utf8"));
      if(args.includes(rule.pane)) {
        rule.remaining--;
        fs.writeFileSync(file,JSON.stringify(rule));
        if(rule.remaining===0) process.exit(2);
      }
    }
    out({result:{pane:{cwd,foreground_cwd:cwd}}});
  }
  else if (args.includes("list")) {
    const foreign=path.join(home,"foreign-herdr-pane"), lag=path.join(home,"herdr-exit");
    const entries=agents();
    if(fs.existsSync(foreign)) entries.push({pane_id:fs.readFileSync(foreign,"utf8"),name:"foreign"});
    if(fs.existsSync(lag)) {
      const last=JSON.parse(fs.readFileSync(lag,"utf8"));
      if(last.remaining>0) {
        entries.push(fs.existsSync(path.join(home,"herdr-name-only"))
          ? {pane_id:last.pane,name:last.name} : {pane_id:last.pane,agent:last.name});
        fs.writeFileSync(lag,JSON.stringify({...last,remaining:last.remaining-1}));
      }
    }
    out({result:{agents:entries}});
  }
  else if (args.includes("start")) {
    const piArgs=args.slice(args.indexOf("--")+1);
    startPi("pi",piArgs,{name:args[args.indexOf("start")+1],pane_id:flag("--pane"),cwd,agent_status:"idle",
      agent_session:{value:piArgs[piArgs.indexOf("--session")+1],source:"herdr:pi",kind:"path",agent:"pi"}}, process.env, false);
  }
  else if (args.includes("run")) {
    const pane = args[args.indexOf("run")+1];
    traceAdmission(pane);
    if(fs.existsSync(path.join(home,"trace-herdr-panes")))
      append(path.join(home,"pane-runs.jsonl"),[{pane,closed:endedDelivery()}]);
    const shell = args.slice(args.indexOf("run")+2).join(" ");
    const env = {...process.env, CAFFEINE_FIXTURE_PANE:pane};
    const paneHold = path.join(home,"hold-native-" + pane);
    const file = fs.existsSync(paneHold) ? paneHold : path.join(home,"hold-native-launch");
    const hold = fs.existsSync(file) && JSON.parse(fs.readFileSync(file,"utf8"));
    const sent=hold?.after && fs.existsSync(path.join(home,"calls.jsonl"))
      ? fs.readFileSync(path.join(home,"calls.jsonl"),"utf8").trim().split("\n").filter(line=>JSON.parse(line).pane===pane).length : 0;
    if (hold && hold.pane === pane && sent === (hold.after || 0)) {
      if (hold.mode !== "uncertain") {
        const child = cp.spawn("/bin/sh", ["-c",shell], {detached:true,stdio:"ignore",env:{...env,CAFFEINE_FIXTURE_HOLD:hold.mode}});
        fs.appendFileSync(path.join(home,"pi-pids"),child.pid+"\n");
        child.unref();
      }
      process.exit(0);
    }
    const result = cp.spawnSync("/bin/sh", ["-c", shell], {stdio:"inherit",env});
    if (result.status) process.exit(result.status);
    if (fs.existsSync(path.join(home,"lose-launch"))) process.exit(1);
    if(fs.existsSync(path.join(home,"lag-herdr")) && fs.existsSync(path.join(home,"calls.jsonl"))) {
      const calls=fs.readFileSync(path.join(home,"calls.jsonl"),"utf8").trim().split("\n");
      const name=JSON.parse(calls.at(-1)).name;
      fs.writeFileSync(path.join(home,"herdr-exit"),JSON.stringify({pane:args[args.indexOf("run")+1],name,remaining:Number(fs.readFileSync(path.join(home,"lag-herdr"),"utf8")) || 2}));
    }
  } else process.exit(99);
  process.exit(0);
}
if (name === "orca") {
  if (args.includes("--version")) console.log("1.4.310");
  else if (args[1] === "list" && fs.existsSync(path.join(home,"fail-orca-inventory"))) {
    fs.unlinkSync(path.join(home,"fail-orca-inventory"));
    process.exit(1);
  } else if (args[1] === "list") out({result:{truncated:false,hostScope:{hostIds:["local"],omittedHostIds:[]},terminals:agents()}});
  else if (args[1] === "create" && flag("--command").startsWith("exec 'pi'"))
    startPi("/bin/sh",["-c",flag("--command")],{tabId:"tab",leafId:"pi"+agents().length,executionHostId:"local",agentIdentity:"pi",worktreePath:cwd,connected:true},
      {...process.env, ORCA_PANE_KEY:"tab:pi"+agents().length});
  else if (args[1] === "create") {
    const pane=flag("--title").split(" ")[2];
    traceAdmission(pane);
    const result = cp.spawnSync("/bin/sh", ["-c", flag("--command")], {stdio:"inherit",env:{...process.env,CAFFEINE_FIXTURE_PANE:pane}});
    if (result.status) process.exit(result.status);
    out({});
  } else process.exit(99);
  process.exit(0);
}
if (name === "paseo") {
  const option=key=>args.includes(key) ? flag(key) : undefined;
  if(args[0]==="provider") {
    fs.appendFileSync(path.join(home,"paseo-route-calls"),"provider\n");
    fs.appendFileSync(path.join(home,"paseo-providers"),args[2]+"\n");
    const catalog=path.join(home,"paseo-catalog.json");
    if(!fs.existsSync(catalog)) process.exit(99);
    const saved=JSON.parse(fs.readFileSync(catalog,"utf8"));
    const models=Array.isArray(saved) ? saved : saved[args[2]];
    if(args[1]==="diagnostic") out({available:!!models});
    else if(args[1]==="models") out(models ?? []);
    else process.exit(99);
    process.exit(0);
  }
  const file = path.join(home,"paseo-agents.json");
  const agents = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file,"utf8")) : {};
  const save = state => {
    agents[state.id]=state;
    fs.writeFileSync(file,JSON.stringify(agents));
    // Keep the last touched agent available to single-agent tests.
    fs.writeFileSync(path.join(home,"paseo.json"),JSON.stringify(state));
  };
  if (args[0] === "run") {
    const title=flag("--title"), ready=args.find(s => s.startsWith("Reply only READY")).match(/READY (j-[a-f0-9]+)/)[0];
    const labels=args.flatMap((arg,i)=>arg==="--label" ? [args[i+1]] : []);
    const workerCwd=process.env.PASEO_AGENT_ID && process.env.PASEO_AGENT_CWD && !args.includes("--new-workspace")
      ? process.env.PASEO_AGENT_CWD : option("--cwd");
    fs.appendFileSync(path.join(home,"paseo-launches"),"launch\n");
    fs.appendFileSync(path.join(home,"paseo-run-args"),JSON.stringify(args)+"\n");
    const id="paseo-"+(Object.keys(agents).length+1);
    const workspaceId=args.includes("--new-workspace") ? "wks_"+(Object.keys(agents).length+1).toString(16).padStart(16,"0") : "workspace";
    save({id,cwd:workerCwd,title,labels,workspaceId,
      provider:flag("--provider"),mode:option("--mode"),model:option("--model"),thinking:option("--thinking"),
      items:[{type:"assistant_message",text:ready,messageId:"ready"}]});
    if(fs.existsSync(path.join(home,"paseo-lose-launch-reply"))) process.exit(1);
    out({});
  } else if(args[0]==="ls") {
    fs.appendFileSync(path.join(home,"paseo-lookups"),JSON.stringify(args)+"\n");
    const label=option("--label");
    if(fs.existsSync(path.join(home,"paseo-hide-agent"))) { out([]); process.exit(0); }
    const tilde=fs.existsSync(path.join(home,"paseo-tilde-cwd"));
    out(Object.values(agents).filter(state=>!label || state.labels.includes(label)).map(state=>({
      id:state.id, name:state.title, workspaceId:state.workspaceId,
      cwd:tilde && state.cwd===home ? "~" : tilde && state.cwd.startsWith(home+path.sep) ? "~/"+path.relative(home,state.cwd) : state.cwd,
      archivedAt:state.archivedAt ?? null, status:state.status ?? (state.archivedAt ? "closed" : "idle"),
      labels:(label ? state.filteredLabels : state.fullLabels) ?? Object.fromEntries(state.labels.map(value=>value.split("="))),
    })));
  } else if (args[0] === "workspace" && args[1] === "ls" && args.includes("--background")) {
    out(JSON.parse(fs.readFileSync(path.join(home,"paseo-workspaces.json"),"utf8")));
  } else if (args[0] === "terminal" && args[1] === "ls" && args.includes("--all")) {
    fs.appendFileSync(path.join(home,"paseo-lookups"),JSON.stringify(args)+"\n");
    const swap=path.join(home,"paseo-swap-checkout");
    if (fs.existsSync(swap)) {
      fs.unlinkSync(swap);
      fs.renameSync(cwd,cwd+"-original");
      fs.mkdirSync(cwd);
    }
    out(JSON.parse(fs.readFileSync(path.join(home,"paseo-terminals.json"),"utf8")));
  } else {
    const state=agents[args[1]];
    if(!state) process.exit(99);
    if(args[0]==="inspect") out({Id:state.inspectId ?? state.id,Status:state.archivedAt ? "closed" : "idle",
      Archived:Boolean(state.archivedAt),ArchivedAt:state.archivedAt ?? null,
      Provider:state.provider,Cwd:state.cwd,Mode:state.provider==="pi"?"default":state.mode,Thinking:state.thinking,Model:state.model,
      PendingPermissions:state.awaitingPermission && fs.existsSync(path.join(home,"paseo-plan-permission")) ? ["ExitPlanMode"] : [],
      ...state.inspectOverrides});
    else if(args[0]==="logs") {
      const hideTools=args.includes("--filter") && fs.existsSync(path.join(home,"paseo-agent-sender"));
      const hideOutput=fs.existsSync(path.join(home,"paseo-hold-send-reply")) && state.heldOutput;
      const hideInput=fs.existsSync(path.join(home,"paseo-hide-send-input")) && state.heldInput;
      out({items:state.items.filter(item => (!hideTools || item.type!=="tool_call") &&
        (!hideOutput || item.messageId!==state.heldOutput) &&
        (!hideInput || (item.messageId ?? item.callId)!==state.heldInput))});
    }
    else if(args[0]==="send") {
      const text=fs.readFileSync(flag("--prompt-file"),"utf8");
      const fromAgent=fs.existsSync(path.join(home,"paseo-agent-sender")) && process.env.PASEO_AGENT_ID && process.env.PASEO_WORKSPACE_ID;
      const seq=state.items.length;
      const input=fromAgent ? {type:"tool_call",name:"agent_message",status:"completed",error:null,
        callId:"paseo-agent-message:"+seq,agentMessage:{event:"message",text}} : {type:"user_message",text,messageId:"input:"+seq};
      const ready=text.match(/^Do not use tools\. Reply only (READY .+)$/m)?.[1];
      const success=text.match(/STATUS: SUCCESS .+$/)?.[0];
      const reviewLines=text.split("\n").filter(l=>/^(Review-assignment|Review-attempt|Review-scopes|Reviewed-tree): /.test(l));
      const kind=ready ? "ready" : reviewLines.length ? "review"
        : text.includes("Plan the confirmed task") ? "plan" : text.includes("Implement only") ? "build" : "other";
      let response=ready || (success && "Fixture rationale.\n"+success) || "Hosted fixture report.";
      if(kind==="plan") state.awaitingPermission=true;
      if(kind==="plan" && fs.existsSync(path.join(home,"paseo-quota"))) response="Baseline model quota reached";
      if(kind==="build") fs.writeFileSync(path.join(state.cwd,"code.txt"),text.includes("Correction:")
        ? (text.includes("Investigate the failed assumption") ? "corrected again\n" : "corrected\n") : "changed\n");
      if(kind==="review") {
        const omit=path.join(home,"paseo-omit-footer");
        const reject=path.join(home,"paseo-reject-review");
        if(fs.existsSync(omit)) {
          fs.unlinkSync(omit);
          response="Incomplete report.";
        } else {
          const rejected=fs.existsSync(reject);
          if(rejected) fs.unlinkSync(reject);
          response=reviewLines.join("\n")+"\nVERDICT: "+(rejected ? "NEEDS_CHANGES" : "PASS");
        }
      }
      const output="output:"+seq;
      const lose=path.join(home,"paseo-lose-send-reply");
      const lost=fs.existsSync(lose) && fs.readFileSync(lose,"utf8")===kind;
      if(lost) {
        fs.unlinkSync(lose);
        state.heldOutput=output;
        state.heldInput=input.messageId ?? input.callId;
      }
      state.items.push(input,{type:"assistant_message",text:response,messageId:output});
      fs.appendFileSync(path.join(home,"paseo-sends"),JSON.stringify({id:state.id,kind,text})+"\n");
      save(state);
      if(lost) process.exit(1);
      out({});
    } else process.exit(99);
  }
  process.exit(0);
}
if (name === "claude" && args.includes("--no-session-persistence")) {
  if(fs.existsSync(path.join(home,"fail-direct"))) process.exit(1);
  fs.appendFileSync(path.join(home,"direct-judge-calls"),"call\n");
  out({result:"Direct judge fixture report."});
  process.exit(0);
}
const pane = process.env.CAFFEINE_FIXTURE_PANE;
const prompt = args.at(-1);
const model = name === "claude" ? flag("--model") : flag("-m");
const effort = name === "claude" ? flag("--effort") : args.find(x=>x.startsWith("model_reasoning_effort=")).split("=")[1];
const session = name === "claude" ? (args.includes("--resume") ? flag("--resume") : flag("--session-id"))
  : (args.includes("resume") ? args[args.indexOf("--")-1] : crypto.randomUUID());
let accepted;
if(process.env.CAFFEINE_FIXTURE_HOLD) {
  const mode=process.env.CAFFEINE_FIXTURE_HOLD;
  fs.appendFileSync(path.join(home,"pi-pids"),process.pid+"\n");
  if(mode==="accepted" && name==="claude") {
    accepted={type:"user",uuid:crypto.randomUUID(),cwd,sessionId:session,message:{content:prompt}};
    append(path.join(home,".claude","projects","fixture",session+".jsonl"),[accepted]);
  }
  const deadline=Date.now()+30000;
  const pause=new Int32Array(new SharedArrayBuffer(4));
  const byPane=fs.existsSync(path.join(home,"hold-native-"+pane));
  if(byPane) fs.writeFileSync(path.join(home,"waiting-"+pane),"yes");
  const release=path.join(home,byPane?"resume-"+pane:"finish-native-hold");
  while(!fs.existsSync(release) && Date.now()<deadline) Atomics.wait(pause,0,0,50);
}
const ready = prompt.match(/Reply only(?: with)?\s*:?\s*(READY [^\n]+)\s*$/m)?.[1];
const success = prompt.split("\n").at(-1).match(/STATUS: SUCCESS .+$/)?.[0];
const reviewLines = prompt.split("\n").filter(l=>/^(Review-assignment|Review-attempt|Review-scopes|Reviewed-tree): /.test(l));
const fileReads = [...prompt.matchAll(/^(?:Diff|Assignment file): (.+)$/gm)].map(match=>match[1]);
if(fs.existsSync(path.join(home,"no-read"))) fileReads.splice(0);
const reviewer = Boolean(reviewLines.length);
if(name==="claude" && reviewer && flag("--tools") !== "Read,Glob,Grep") process.exit(97);
if(name==="codex" && reviewer && !args.includes('sandbox_mode="read-only"')) process.exit(98);
if(reviewer && fs.existsSync(path.join(home,"fail-orca-release")))
  fs.writeFileSync(path.join(home,"fail-orca-inventory"),"yes");
let response = ready || (reviewer ? reviewLines.join("\n")+"\nVERDICT: PASS" : success ? "Fixture rationale.\n"+success : "Hosted fixture report.");
if(ready && fs.existsSync(path.join(home,"ready-period"))) response += ".";
if(ready && fs.existsSync(path.join(home,"ready-extra"))) response += " ok";
const rejectNative=path.join(home,"reject-native-review");
if(reviewer && fs.existsSync(rejectNative)) {
  fs.unlinkSync(rejectNative);
  response=reviewLines.join("\n")+"\nVERDICT: NEEDS_CHANGES";
}
if(reviewer && fs.existsSync(path.join(home,"review-edit"))) fs.writeFileSync(path.join(cwd,"code.txt"),"review edit\n");
const omit=path.join(home,"omit-footer");
if(reviewer && fs.existsSync(omit)) {
  if(fs.readFileSync(omit,"utf8")==="once") fs.unlinkSync(omit);
  response=reviewLines.at(-1)+"\nVERDICT: PASS";
}
// The reproduced Claude reply copied both delimiters. Assignment values
// come from the current fixture so the END line is the only verdict defect.
const copied=path.join(home,"copy-live-footer");
if(reviewer && fs.existsSync(copied)) {
  if(fs.readFileSync(copied,"utf8")==="once") fs.unlinkSync(copied);
  response="**Verdict:** The change meets the single acceptance requirement and nothing else changed in the diff.\n\n"+
    "<<< REQUIRED REVIEW FOOTER >>>\n"+reviewLines.join("\n")+"\nVERDICT: PASS\n<<< END REQUIRED REVIEW FOOTER >>>";
}
const malformed=path.join(home,"malformed-footer");
if(reviewer && fs.existsSync(malformed)) {
  const mode=fs.readFileSync(malformed,"utf8");
  const fields=mode==="omitted" ? reviewLines.filter(line=>!line.startsWith("Review-attempt:")) : reviewLines;
  response=fields.join("\n")+(mode==="omitted" ? "\nVERDICT: PASS." : "\nVERDICT: PASS Thanks.");
}
const interruptFile=path.join(home,"interrupt-kind");
const kind=ready ? prompt.startsWith("[caffeine") ? "managed-ready" : "launch-ready"
  : reviewer ? "review"
  : prompt.includes("Plan the confirmed task") ? "plan"
  : prompt.includes("Triage the supplied brief") ? "triage"
  : prompt.includes("Implement only") ? "build" : "none";
const repeat=fs.existsSync(interruptFile) ? fs.readFileSync(interruptFile,"utf8") : "";
const targetFile=path.join(home,"interrupt-native-slot");
const target=fs.existsSync(targetFile) && JSON.parse(fs.readFileSync(targetFile,"utf8"));
const targeted=target && target.pane===pane && target.kind===kind;
if(targeted) fs.unlinkSync(targetFile);
const interrupted = targeted || repeat.replace(/-once$/, "")===kind || success && prompt.includes("Implement only") && fs.existsSync(path.join(home,"interrupt"));
if(success && prompt.includes("Implement only") && !interrupted)
  fs.writeFileSync(path.join(cwd,"code.txt"),prompt.includes("Correction:") ? "corrected\n" : "changed\n");
if (interrupted && fs.existsSync(path.join(home,"interrupt"))) fs.unlinkSync(path.join(home,"interrupt"));
if (interrupted && repeat.endsWith("-once")) fs.unlinkSync(interruptFile);
if(kind==="plan" && fs.existsSync(path.join(home,"omit-plan-success"))) response="Done.";
const observed = fs.existsSync(path.join(home,"wrong-model")) ? "other-model" : model;
append(path.join(home,"calls.jsonl"), [{name,session,effort,model,prompt,pane,kind,interrupted:Boolean(interrupted)}]);
if (name === "claude") {
  const requestRef = crypto.randomUUID(), user = accepted?.uuid || crypto.randomUUID();
  let parent = user;
  const rows = [...(accepted ? [] : [{type:"user",uuid:user,cwd,sessionId:session,message:{content:prompt}}]),
    {type:"api-request",sessionId:session,id:requestRef,params:{output_config:{effort}}}];
  for (const file_path of fileReads) {
    const call=crypto.randomUUID(), reader=crypto.randomUUID(), result=crypto.randomUUID();
    rows.push({type:"assistant",uuid:reader,parentUuid:parent,cwd,sessionId:session,message:{content:[
      {type:"tool_use",id:call,name:"Read",input:{file_path}}]}});
    rows.push({type:"user",uuid:result,parentUuid:reader,cwd,sessionId:session,message:{content:[
      {type:"tool_result",tool_use_id:call,is_error:false,content:"Reviewed fixture."}]}});
    parent=result;
  }
  if (!interrupted) rows.push({type:"assistant",uuid:crypto.randomUUID(),parentUuid:parent,cwd,sessionId:session,requestRef,
    message:{model:observed,content:[{type:"text",text:response}]}});
  const file=path.join(home,".claude","projects","fixture",session+".jsonl");
  append(file,rows);
  if(reviewer && fs.existsSync(path.join(home,"truncate-review"))) {
    fs.unlinkSync(path.join(home,"truncate-review"));
    fs.appendFileSync(file,"{");
  }
  if (interrupted) process.exit(1);
  console.log(response);
} else {
  const file=path.join(home,".codex","sessions","rollout-2026-"+session+".jsonl"), turn_id=crypto.randomUUID();
  const rows=fs.existsSync(file)?[]:[{type:"session_meta",payload:{id:session,cwd}}];
  rows.push({type:"event_msg",payload:{type:"task_started",turn_id}},
    {type:"response_item",payload:{role:"user",content:[{text:prompt}]}},
    {type:"turn_context",payload:{turn_id,cwd,model:observed,effort,approval_policy:"never",
      sandbox_policy:{type:args.includes('sandbox_mode="read-only"')?"read-only":"workspace-write"}}});
  if(!interrupted) rows.push({type:"response_item",payload:{role:"assistant",phase:"final_answer",content:[{text:response}]}},
    {type:"event_msg",payload:{type:"task_complete",turn_id,last_agent_message:response}});
  append(file, rows);
  out({type:"thread.started",thread_id:session});
  if (interrupted) process.exit(1);
  for(const file of fileReads) out({type:"item.completed",item:{type:"command_execution",exit_code:0,command:"cat "+file}});
  out({type:"item.completed",item:{type:"agent_message",phase:"final_answer",text:response}});
  out({type:"turn.completed",usage:{input_tokens:1,output_tokens:1}});
}
`;

export function nativeFixture(cliTimeout = 20_000) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "caffeine-native-fixture-")));
  const repo = join(root, "repo"), bin = join(root, "bin"), home = join(root, "home");
  const host = join(root, "config", "caffeine"), checks = join(root, "checks.json"), workers = join(root, "workers.yaml");
  const brief = join(root, "brief"), task = join(root, "task.json"), profile = join(root, "orca-profile");
  const env = { PATH: bin + ":" + process.env.PATH, HOME: home, XDG_CONFIG_HOME: join(root, "config"),
    XDG_STATE_HOME: process.env.XDG_STATE_HOME, CAFFEINE_WORKER_CONFIG: workers, CAFFEINE_WORKER_STATE: join(root, "jobs"), ORCA_USER_DATA_PATH: profile };
  for (const directory of [repo, bin, home, host, profile]) mkdirSync(directory, { recursive: true });
  for (const tool of ["claude", "codex", "herdr", "orca", "paseo", "pi"]) writeFileSync(join(bin,tool),toolSource,{mode:0o700});
  const git = (...args: string[]) => execFileSync("/usr/bin/git", ["-C",repo,"-c","user.name=Fixture","-c","user.email=f@example.invalid",
    "-c","commit.gpgsign=false","-c","core.hooksPath=/dev/null",...args], { env, encoding:"utf8" }).trim();
  git("init","-q","--template=");
  writeFileSync(join(repo,"code.txt"),"original\n");
  git("add",".");
  git("commit","-qm","fixture");
  writeFileSync(join(home,"paseo-catalog.json"), JSON.stringify(defaultPaseoCatalog));
  writeFileSync(brief,"Change the greeting and review it.");
  writeFileSync(checks, JSON.stringify({unit:["node","-e","process.exit(0)"]}));
  const integration = join(home,".pi","agent","extensions");
  mkdirSync(integration,{recursive:true});
  const extension=join(integration,"herdr-agent-state.ts");
  writeFileSync(extension,"// CLI double uses its own private socket.\n");
  writeFileSync(workers, `schemaVersion: 1\nbackends:\n  herdr: {enabled: true, tools: [read, edit, write]}\n  orca: {enabled: true, dedicated: true, userDataPath: ${JSON.stringify(profile)}, statusExtension: ${JSON.stringify(extension)}, tools: [read, edit, write]}\n`);
  const trusted = { schemaVersion:1, repos:{"org/native":{checkouts:[repo],checksFile:checks,
    slots:{herdr:{implementer:"w1:p1",reviewers:["w1:p2"],advisory:"w1:p3",planner:"w1:p4",fixer:"w1:p5"},
      orca:{implementer:"build",reviewers:["review"],advisory:"judge",planner:"plan",fixer:"fix"}}}}};
  writeFileSync(join(host,"host.json"), JSON.stringify(trusted));
  const cli = join(import.meta.dirname, "../../../scripts/caffeine");
  const run = (...args:string[]) => spawnSync(cli,args,{cwd:repo,env,encoding:"utf8",timeout:cliTimeout});
  const calls = () => {
    try { return readFileSync(join(home,"calls.jsonl"),"utf8").trim().split("\n").map(line=>JSON.parse(line)); }
    catch { return []; }
  };
  return { root, repo, home, env, checks, host, trusted, brief, task, run, calls, git,
    close: () => {
      const pidFile = join(home,"pi-pids");
      try {
        for (const pid of readFileSync(pidFile,"utf8").trim().split("\n").map(Number)) {
          if (Number.isSafeInteger(pid) && pid > 1) {
            try { process.kill(pid); } catch { /* A fixture worker may already have exited. */ }
          }
        }
      } catch { /* No Pi worker was needed. */ }
      rmSync(root,{recursive:true,force:true});
    } };
}
