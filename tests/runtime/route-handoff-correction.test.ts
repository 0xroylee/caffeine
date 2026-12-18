import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createPaseoDelivery } from "../../packages/messaging/src/paseo-delivery.ts";
import { resolveRoutes } from "../../packages/core/src/routes/resolve.ts";

test("handoff passes the existing route pin", async () => exerciseHandoff(true));
test("handoff identifies legacy settings without a route pin", async () => exerciseHandoff(false));

async function exerciseHandoff(pinnedRoute: boolean) {
  const { createHash } = await import("node:crypto");
  const dir = mkdtempSync(join(tmpdir(), "delivery-integration-")),
    home = join(dir, "home"),
    bin = join(dir, "bin"),
    checkout = join(dir, "state", "owner", "repo", "9", "checkout"),
    handoffs = join(dir, "state", "owner", "repo", "9", "handoffs");
  for (const path of [
    home,
    bin,
    checkout,
    handoffs,
    join(home, ".paseo", "agents", "p"),
    join(home, ".claude", "projects", "p"),
  ])
    mkdirSync(path, { recursive: true });
  const attempt = "11111111-1111-4111-8111-111111111111",
    runId = "agent-1",
    token = "COORD1-" + attempt,
    revision = createHash("sha256")
      .update(JSON.stringify(["root", "request", "accept"]))
      .digest("hex");
  const hash = createHash("sha256")
    .update(JSON.stringify(["owner/repo", "9", revision, "paseo-review-ready-pr-v1"]))
    .digest("hex");
  writeFileSync(
    join(handoffs, hash + ".json"),
    JSON.stringify({
      key: ["owner/repo", "9", revision, "paseo-review-ready-pr-v1"],
      workspace: "workspace-1",
      host: null,
      model: "claude-sonnet-5-5",
      effort: "high",
      attempt,
    }),
  );
  writeFileSync(join(handoffs, hash + ".receipt.json"), JSON.stringify({ attempt, runId }));
  writeFileSync(
    join(home, ".paseo", "agents", "p", runId + ".json"),
    JSON.stringify({ runtimeInfo: { sessionId: "session-1" } }),
  );
  writeFileSync(
    join(home, ".claude", "projects", "p", "session-1.jsonl"),
    [
      {
        type: "api-request",
        id: "req",
        params: { output_config: { effort: "high" } },
      },
      {
        type: "assistant",
        requestRef: "req",
        message: {
          model: "claude-sonnet-5-5",
          content: [{ type: "text", text: "READY " + token }],
        },
      },
    ]
      .map((value) => JSON.stringify(value))
      .join("\n"),
  );
  const fake = `#!/usr/bin/env node\nconst fs=require('fs'); const a=process.argv.slice(2), name=require('path').basename(process.argv[1]); const c=${JSON.stringify(
    checkout,
  )}, h=${JSON.stringify(home)}, token=${JSON.stringify(
    token,
  )}; let out;\nif(process.env.LARK_SECRET) throw Error('secret leaked');\nif(name==='git') { if(a[0]==='-C' && a[2]==='cat-file') out='commit'; else if(a[0]==='-C' && a[2]==='ls-tree') out=''; else if(a[0]==='remote') out='https://github.com/owner/repo.git'; else if(a[0]==='branch') out='codex/caffeine-issue-9'; else if(a[1]==='--show-toplevel') out=c; else out='aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'; }\nelse if(name==='gh') { const route=a[1]; if(route==='repos/owner/repo') out=JSON.stringify({default_branch:'main'}); else if(route.includes('/compare/')) out=JSON.stringify({status:'ahead'}); else if(route.includes('/pulls/')) out=JSON.stringify({state:'open',draft:false,html_url:'https://github.com/owner/repo/pull/12',base:{ref:'main',repo:{full_name:'owner/repo'}},head:{ref:'codex/caffeine-issue-9',repo:{full_name:'owner/repo'},sha:'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'}}); else out=JSON.stringify({commit:{sha:'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',commit:{tree:{sha:'cccccccccccccccccccccccccccccccccccccccc'}}}}); }\nelse if(name==='paseo') { if(a[0]==='workspace') { let entries=[{workspaceId:'workspace-1',cwd:c,isolation:'local'}]; if(fs.existsSync(h+'/alias')) entries.push({workspaceId:'alias',cwd:c,isolation:'local'}); if(fs.existsSync(h+'/missing')) entries=entries.filter(x=>x.workspaceId!=='workspace-1'); if(fs.existsSync(h+'/foreign')) entries[0]={workspaceId:'workspace-1',cwd:c+'/foreign',isolation:'local'}; out=JSON.stringify(entries); } else if(a[0]==='inspect') out=JSON.stringify({Id:a[1],Name:a[1]==='reviewer'?(fs.existsSync(h+'/wrong-role')?'job/builder/1':'job/reviewer/1'):a[1]==='builder'?'job/builder/1':'job/coordinator/1',Cwd:c,Provider:'claude',Model:'claude-sonnet-5-5',Thinking:'high',Mode:'auto'}); else if(a[0]==='send') { fs.copyFileSync(a[a.indexOf('--prompt-file')+1],h+'/sent'); fs.appendFileSync(h+'/count','x'); out='{}'; } else if(a[0]==='logs' && a[1]==='reviewer') { const items=[{type:'assistant_message',text:'Review complete:\\nReviewed-tree: cccccccccccccccccccccccccccccccccccccccc\\nVERDICT: PASS\\nEnd report'}]; if(fs.existsSync(h+'/later-rejection')) items.push({type:'assistant_message',text:'Updated review:\\nReviewed-tree: cccccccccccccccccccccccccccccccccccccccc\\nVERDICT: NEEDS_CHANGES'}); if(fs.existsSync(h+'/later-uncertain')) items.push({type:'assistant_message',text:'VERDICT: INSUFFICIENT_EVIDENCE'}); if(fs.existsSync(h+'/other-tree')) items.push({type:'assistant_message',text:'Reviewed-tree: dddddddddddddddddddddddddddddddddddddddd\\nVERDICT: INSUFFICIENT_EVIDENCE'}); if(fs.existsSync(h+'/other-tree-pass')) items.push({type:'assistant_message',text:'Reviewed-tree: dddddddddddddddddddddddddddddddddddddddd\\nVERDICT: PASS'}); if(fs.existsSync(h+'/later-comment')) items.push({type:'assistant_message',text:'Review finished.'}); out=JSON.stringify({agentId:'reviewer',items}); } else if(a[0]==='logs') { const items=[{type:'assistant_message',text:'READY '+token}]; if(fs.existsSync(h+'/sent')) items.push({type:'user_message',text:fs.readFileSync(h+'/sent','utf8'),messageId:'m1'}); out=JSON.stringify({agentId:'agent-1',items}); } else throw Error(a); }\nconsole.log(out);`;
  for (const name of ["git", "gh", "paseo"]) {
    writeFileSync(join(bin, name), fake, { mode: 0o755 });
  }
  const saved = {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    LARK_SECRET: process.env.LARK_SECRET,
    XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME,
  };
  Object.assign(process.env, {
    PATH: bin + ":" + saved.PATH,
    HOME: home,
    LARK_SECRET: "do-not-forward",
    XDG_CONFIG_HOME: join(home, "empty-config"),
  });
  try {
    const d = createPaseoDelivery({
        repo: "owner/repo",
        stateDir: join(dir, "state"),
      }),
      job: {
        root: string;
        issueUrl: string;
        request: string;
        accepted: string;
        expectedRunId?: string;
      } = {
        root: "root",
        issueUrl: "https://github.com/owner/repo/issues/9",
        request: "request",
        accepted: "accept",
      };
    const routeFile = join(dir, "state", "owner", "repo", "9", "routes.json");
    if (pinnedRoute) writeFileSync(routeFile, JSON.stringify({ routes: resolveRoutes() }));
    assert.deepEqual(await d.advance(job), { state: "running", runId });
    const packet = readFileSync(join(home, "sent"), "utf8");
    if (pinnedRoute) {
      assert.ok(packet.includes(routeFile));
      assert.match(packet, /do not repin/i);
    } else {
      assert.match(packet, /Legacy handoff/);
      assert.match(packet, /without host settings or a new pin/);
      assert.equal(existsSync(routeFile), false);
    }
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(dir, { recursive: true, force: true });
  }
}
