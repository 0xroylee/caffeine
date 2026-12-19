import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveRoutes } from "@caffeine/core/routes/resolve";
import { appendEvents } from "@caffeine/core/routes/pick";
import { createPaseoDelivery, matchesReviewerReport } from "@caffeine/messaging/paseo-delivery";
import { createDeliveryQueue } from "@caffeine/messaging/delivery-queue";
import { validatePaseoPublication } from "@caffeine/delivery/paseo";

test("reviewer report comparison accepts only the exact scoped frame", () => {
  const attempt = "REVIEW2-fixture";
  const metadata = `Review-assignment: last 3 reviewer required\nReview-attempt: ${attempt}\nReview-scopes: correctness\nReviewed-tree: ${"c".repeat(40)}\nVERDICT: PASS`;
  const report = `Reviewed the change.\n\n${metadata}`;
  const begin = `=====BEGIN REVIEW REPORT ${attempt}=====`;
  const end = `=====END REVIEW REPORT ${attempt}=====`;
  const framed = `${begin}\n\nReviewed the change.\n\n${end}\n${metadata}`;
  const whole = `${begin}\n${report}\n${end}`;
  assert.equal(matchesReviewerReport(framed, report, attempt), true);
  assert.equal(matchesReviewerReport(whole, report, attempt), true);
  assert.equal(matchesReviewerReport(whole, whole, attempt), true);
  assert.equal(matchesReviewerReport(report, whole, attempt), false);
  assert.equal(matchesReviewerReport(`  ${report}  `, report, attempt), true);
  assert.equal(matchesReviewerReport(`More findings\n${report}`, report, attempt), false);
  assert.equal(matchesReviewerReport(`Preface\n${report}\nEnd`, report), true);
  for (const invalid of [
    framed.replace(begin, begin.replace(attempt, "wrong")),
    framed.replace(end, end.replace(attempt, "wrong")),
    framed.replace(begin, ""),
    framed.replace(end, ""),
    framed.replace(begin, `${begin}\n${begin}`),
    framed.replace("BEGIN REVIEW", "BEGIN  REVIEW"),
    framed.replace("Review-attempt: " + attempt, "Review-attempt: other"),
    framed.replace("Reviewed the change.", "Reviewed a change."),
    framed.replace(end, `${end}\nReview-attempt: ${attempt}`),
    framed.replace("VERDICT: PASS", "VERDICT: NEEDS_CHANGES"),
    framed.replace("c".repeat(40), "d".repeat(40)),
    `extra\n${framed}`,
  ]) assert.equal(matchesReviewerReport(invalid, report, attempt), false, invalid);
  for (const invalid of [
    whole.replace(begin, begin.replace(attempt, "wrong")),
    whole.replace(end, end.replace(attempt, "wrong")),
    whole.replace(begin, ""),
    whole.replace(end, ""),
    whole.replace(begin, `${begin}\n${begin}`),
    whole.replace(end, `${end}\n${end}`),
    whole.replace("Reviewed the change.", "Reviewed a change."),
    whole.replace("Reviewed the change.\n\n", ""),
    whole.replace("VERDICT: PASS", "VERDICT: NEEDS_CHANGES"),
    whole.replace("Review-attempt: " + attempt, "Review-attempt: other"),
    whole.replace("c".repeat(40), "d".repeat(40)),
    `${begin}\n${whole}\n${end}`,
    `${whole}\nextra`,
  ]) {
    assert.equal(matchesReviewerReport(invalid, report, attempt), false, invalid);
  }
  assert.equal(matchesReviewerReport(framed, report), false);
});

test("reviewer report comparison preserves CRLF evidence across both frame shapes", () => {
  const attempt = "REVIEW2-crlf";
  const begin = `=====BEGIN REVIEW REPORT ${attempt}=====`;
  const end = `=====END REVIEW REPORT ${attempt}=====`;
  const findings = "First finding.\r\nSecond finding.\r\n\r\n";
  const metadata = `Review-assignment: last 3 reviewer required\r\nReview-attempt: ${attempt}\r\nReview-scopes: correctness\r\nReviewed-tree: ${"c".repeat(40)}\r\nVERDICT: PASS`;
  const report = findings + metadata;
  const whole = `${begin}\r\n${report}\r\n${end}`;
  const findingsFrame = `${begin}\r\n${findings}${end}\r\n${metadata}`;
  const mixedWhole = `${begin}\n${report}\n${end}`;
  const mixedFindings = `${begin}\n${findings}${end}\n${metadata}`;
  for (const framed of [whole, findingsFrame, mixedWhole, mixedFindings]) {
    assert.equal(matchesReviewerReport(framed, report, attempt), true);
    assert.equal(matchesReviewerReport(framed, report.replaceAll("\r\n", "\n"), attempt), false);
    assert.equal(matchesReviewerReport(framed.replace("Second finding.", "Changed finding."), report, attempt), false);
    assert.equal(matchesReviewerReport(framed.replace("VERDICT: PASS", "VERDICT: FAIL"), report, attempt), false);
    assert.equal(matchesReviewerReport(framed.replace(end, end.replace(attempt, "wrong")), report, attempt), false);
  }
  assert.equal(matchesReviewerReport(report, report, attempt), true);
  assert.equal(matchesReviewerReport(report.replaceAll("\r\n", "\n"), report, attempt), false);
});

for (const [label, newline] of [["LF", "\n"], ["CRLF", "\r\n"]] as const) {
  test(`reviewer report comparison accepts a final blank line in a whole ${label} frame`, () => {
    const attempt = "REVIEW3-blank";
    const report = [
      "Reviewed the change.",
      "",
      "Review-assignment: last 3 reviewer required",
      `Review-attempt: ${attempt}`,
      "Review-scopes: correctness",
      `Reviewed-tree: ${"c".repeat(40)}`,
      "VERDICT: PASS",
      "",
    ].join(newline);
    const framed = `=====BEGIN REVIEW REPORT ${attempt}=====${newline}${report}${newline}=====END REVIEW REPORT ${attempt}=====`;
    assert.equal(matchesReviewerReport(framed.replace("Reviewed the change.", "Changed findings."), report, attempt), false);
    assert.equal(matchesReviewerReport(framed, report, attempt), true);
  });
}

test("scoped identical reports validate marker lines before equality", () => {
  const attempt = "REVIEW2-fixture";
  const metadata = `Review-assignment: last 3 reviewer required\nReview-attempt: ${attempt}\nReview-scopes: correctness\nReviewed-tree: ${"c".repeat(40)}\nVERDICT: PASS`;
  const prose = "The BEGIN REVIEW REPORT phrase is ordinary prose.";
  const plain = `${prose}\n\n${metadata}`;
  const begin = `=====BEGIN REVIEW REPORT ${attempt}=====`;
  const end = `=====END REVIEW REPORT ${attempt}=====`;
  const framed = `${begin}\n\n${prose}\n\n${end}\n${metadata}`;
  assert.equal(matchesReviewerReport(plain, plain, attempt), true);
  assert.equal(matchesReviewerReport(framed, framed, attempt), true);
  assert.equal(matchesReviewerReport(framed, plain, attempt), true);
  assert.equal(matchesReviewerReport(plain, framed, attempt), false);
  assert.equal(matchesReviewerReport(`Preface\n${plain}\nEnd`, plain), true);
  for (const invalid of [
    framed.replaceAll(attempt + "=====", "wrong====="),
    framed.replace(begin, ""),
    framed.replace(end, ""),
    framed.replace(begin, `${begin}\n${begin}`),
    framed.replace(end, `${end}\n${end}`),
    framed.replace("BEGIN REVIEW", "BEGIN  REVIEW"),
  ]) {
    assert.equal(matchesReviewerReport(invalid, invalid, attempt), false, "identical malformed frame");
    assert.equal(matchesReviewerReport(invalid, plain, attempt), false, "malformed latest frame");
    assert.equal(matchesReviewerReport(plain, invalid, attempt), false, "malformed saved frame");
    assert.equal(matchesReviewerReport(framed, framed, attempt), true, "valid frame remains accepted");
  }
});

test("chat plugins can pass the configured Paseo backend directly to the queue", () => {
  const delivery = createPaseoDelivery({ repo: "owner/chat", stateDir: tmpdir() });
  assert.equal(delivery.repo, "owner/chat");
});

test("rejects a different preset before starting the delivery worker", async () => {
  const dir = mkdtempSync(join(tmpdir(), "delivery-preset-"));
  try {
    const d = createPaseoDelivery({ repo: "owner/repo", stateDir: dir });
    await assert.rejects(d.advance({ root: "r", issueUrl: "https://github.com/owner/repo/issues/1", request: "r", accepted: "a", blueprint: "other" }), /Unknown blueprint/);
    assert.deepEqual((await import("node:fs")).readdirSync(dir), []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("rejects untrusted issue URLs before accessing the host", async () => {
  const d = createPaseoDelivery({ repo: "owner/repo", stateDir: tmpdir() });
  for (
    const issueUrl of [
      "https://github.com/evil/repo/issues/1",
      "https://github.com/owner/repo/issues/1?x=1",
      "https://github.com/owner/repo/issues/01",
      "https://github.com.evil/owner/repo/issues/1",
    ]
  ) {
    await assert.rejects(
      d.advance({ root: "r", issueUrl, request: "r", accepted: "a" }),
    );
  }
});

test("mismatched checkout cannot reach Paseo", async () => {
  const dir = mkdtempSync(join(tmpdir(), "delivery-")),
    bin = join(dir, "bin"),
    checkout = join(dir, "owner", "repo", "9", "checkout");
  mkdirSync(bin, { recursive: true });
  mkdirSync(checkout, { recursive: true });
  writeFileSync(
    join(bin, "gh"),
    `#!/bin/sh\necho '{"default_branch":"main"}'\n`,
    { mode: 0o755 },
  );
  writeFileSync(
    join(bin, "git"),
    `#!/bin/sh\nif [ "$2" = "--show-toplevel" ]; then pwd; else echo https://github.com/evil/repo.git; fi\n`,
    { mode: 0o755 },
  );
  const old = process.env.PATH;
  process.env.PATH = bin + ":" + old;
  try {
    const d = createPaseoDelivery({ repo: "owner/repo", stateDir: dir });
    const result = await d.advance({
      root: "r",
      issueUrl: "https://github.com/owner/repo/issues/9",
      request: "r",
      accepted: "a",
    });
    assert.equal(result.state, "blocked");
    assert.match(result.reason, /Checkout/);
  } finally {
    process.env.PATH = old;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("checkpoint delivery verifies each required reviewer and ignores missing advisory evidence", {timeout:30000}, async () => {
  await exerciseHandoff({ resumeLegacy: false });
});

test("managed handoff without configured scopes requests checkpoint reviews", { timeout: 30000 }, async () => {
  await exerciseHandoff({ resumeLegacy: false, managed: true });
});

test("preflight and delivery resume once without leaking Lark secrets", { timeout: 30000 }, async () => {
  await exerciseHandoff({ resumeLegacy: true });
});

for (const denial of ["record", "parent", "reviews"] as const) {
  test(`recovery case: the Paseo file publisher handles ${denial} access denial`, { timeout: 30000 }, async () => {
    await exerciseHandoff({ resumeLegacy: true, filePublication: denial });
  });
}
test("recovery case: the Paseo GitHub queue verifies with unused stores inaccessible", { timeout: 30000 }, async () => {
  await exerciseHandoff({ resumeLegacy: true, githubUnusedStores: true });
});

for (const [readyText, sent] of [["READY <token> ok", false], ["READY <token>.", true]] as const) {
  test(`Paseo handoff sends the assignment for ${readyText}: ${sent}`, async () => {
    await exerciseHandoff({ resumeLegacy: false, readyText: { template: readyText, sent } });
  });
}

async function exerciseHandoff({ resumeLegacy, managed = false, filePublication, githubUnusedStores = false, readyText }: {
  readyText?: { template: string; sent: boolean };
  resumeLegacy: boolean; managed?: boolean; filePublication?: "record" | "parent" | "reviews"; githubUnusedStores?: boolean;
}) {
  const { createHash } = await import("node:crypto");
  const dir = mkdtempSync(join(tmpdir(), "delivery-integration-")),
    home = join(dir, "home"),
    bin = join(dir, "bin"),
    checkout = join(dir, "state", "owner", "repo", "9", "checkout"),
    handoffs = join(dir, "state", "owner", "repo", "9", "handoffs");
  for (
    const path of [
      home,
      bin,
      checkout,
      handoffs,
      join(home, ".paseo", "agents", "p"),
      join(home, ".claude", "projects", "p"),
    ]
  ) mkdirSync(path, { recursive: true });
  const attempt = "11111111-1111-4111-8111-111111111111",
    runId = "agent-1",
    token = "COORD1-" + attempt,
    accepted = resumeLegacy || managed ? "accept" : 'accept\nReview scopes: [{"id":"style","when":"always","mode":"advisory","focus":"style"}]',
    revision = createHash("sha256").update(
      JSON.stringify(["root", "request", accepted]),
    ).digest("hex");
  const hash = createHash("sha256").update(
    JSON.stringify(["owner/repo", "9", revision, "paseo-review-ready-pr-v1"]),
  ).digest("hex");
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
  writeFileSync(
    join(handoffs, hash + ".receipt.json"),
    JSON.stringify({ attempt, runId }),
  );
  writeFileSync(
    join(home, ".paseo", "agents", "p", runId + ".json"),
    JSON.stringify({ runtimeInfo: { sessionId: "session-1" } }),
  );
  const coordinatorReply = (readyText?.template ?? "READY <token>").replace("<token>", token);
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
          content: [{ type: "text", text: coordinatorReply }],
        },
      },
    ].map((value) => JSON.stringify(value)).join("\n"),
  );
  const fake =
    `#!/usr/bin/env node\nconst fs=require('fs'); const a=process.argv.slice(2), name=require('path').basename(process.argv[1]); const c=${
      JSON.stringify(checkout)
    }, h=${JSON.stringify(home)}, readyReply=${JSON.stringify(coordinatorReply)}; let out;\nif(process.env.LARK_SECRET) throw Error('secret leaked');\nif(name==='git') { if(a[0]==='-C' && a[2]==='cat-file') {
      if(a[3]!=='blob') out='commit';
      else if(a[4]==='e'.repeat(40)) out='schemaVersion: "0.1"\\nname: fixture\\nrepositories: []\\nworkerDefaults: {model: auto}\\nx-caffeine: {publication: {plugin: file-publication}}\\n';
      else out='---\\nworkerRole: foreman\\n---\\n';
    } else if(a[0]==='-C' && a[2]==='ls-tree') {
      out=${Boolean(filePublication)} ? [
        ['040000','tree','d','.caffeine'], ['100644','blob','e','.caffeine/factory.yaml'],
        ['040000','tree','f','.caffeine/workers'], ['040000','tree','a','.caffeine/workers/coordinator-long'],
        ['100644','blob','b','.caffeine/workers/coordinator-long/worker.md'],
      ].map(x=>x[0]+' '+x[1]+' '+x[2].repeat(40)+'\\t'+x[3]).join('\\0')+'\\0' : '';
    } else if(a[0]==='remote') out='https://github.com/owner/repo.git'; else if(a[0]==='branch') out='codex/caffeine-issue-9'; else if(a[1]==='--show-toplevel' || a[3]==='--show-toplevel') out=c; else out='aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'; }\nelse if(name==='gh') { const route=a[1]; if(route==='repos/owner/repo') out=JSON.stringify({default_branch:'main'}); else if(route.includes('/compare/')) out=JSON.stringify({status:'ahead'}); else if(route.includes('/pulls/')) out=JSON.stringify({state:'open',draft:fs.existsSync(h+'/draft-pr'),html_url:'https://github.com/owner/repo/pull/12',base:{ref:'main',repo:{full_name:'owner/repo'}},head:{ref:'codex/caffeine-issue-9',repo:{full_name:'owner/repo'},sha:'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'}}); else out=JSON.stringify({commit:{sha:'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',commit:{tree:{sha:fs.existsSync(h+'/wrong-remote-tree')?'dddddddddddddddddddddddddddddddddddddddd':'cccccccccccccccccccccccccccccccccccccccc'}}}}); }\nelse if(name==='paseo') { if(a[0]==='workspace') { let entries=[{workspaceId:'workspace-1',cwd:c,isolation:'local'}]; if(fs.existsSync(h+'/alias')) entries.push({workspaceId:'alias',cwd:c,isolation:'local'}); if(fs.existsSync(h+'/missing')) entries=entries.filter(x=>x.workspaceId!=='workspace-1'); if(fs.existsSync(h+'/foreign')) entries[0]={workspaceId:'workspace-1',cwd:c+'/foreign',isolation:'local'}; out=JSON.stringify(entries); } else if(a[0]==='inspect') out=JSON.stringify({Id:a[1],Status:'idle',Name:a[1].startsWith('reviewer')?(fs.existsSync(h+'/wrong-role')?'job/builder/1':'job/reviewer/1'):a[1]==='builder'?(fs.existsSync(h+'/builder-title')?fs.readFileSync(h+'/builder-title','utf8'):'job/builder/1'):'job/coordinator/1',Cwd:c,Provider:'claude',Model:a[1]==='reviewer1'?'claude-opus-5-5':'claude-sonnet-5-5',Thinking:'high',Mode:'auto'}); else if(a[0]==='send') { fs.copyFileSync(a[a.indexOf('--prompt-file')+1],h+'/sent'); fs.appendFileSync(h+'/count','x'); out='{}'; } else if(a[0]==='logs' && fs.existsSync(h+'/'+a[1]+'.report')) out=JSON.stringify({agentId:a[1],items:[{type:'assistant_message',text:fs.readFileSync(h+'/'+a[1]+'.report','utf8')}]}); else if(a[0]==='logs' && a[1]==='reviewer') { const items=[{type:'assistant_message',text:'Review complete:\\nReviewed-tree: cccccccccccccccccccccccccccccccccccccccc\\nVERDICT: PASS\\nEnd report'}]; if(fs.existsSync(h+'/later-rejection')) items.push({type:'assistant_message',text:'Updated review:\\nReviewed-tree: cccccccccccccccccccccccccccccccccccccccc\\nVERDICT: NEEDS_CHANGES'}); if(fs.existsSync(h+'/later-uncertain')) items.push({type:'assistant_message',text:'VERDICT: INSUFFICIENT_EVIDENCE'}); if(fs.existsSync(h+'/other-tree')) items.push({type:'assistant_message',text:'Reviewed-tree: dddddddddddddddddddddddddddddddddddddddd\\nVERDICT: INSUFFICIENT_EVIDENCE'}); if(fs.existsSync(h+'/other-tree-pass')) items.push({type:'assistant_message',text:'Reviewed-tree: dddddddddddddddddddddddddddddddddddddddd\\nVERDICT: PASS'}); if(fs.existsSync(h+'/later-comment')) items.push({type:'assistant_message',text:'Review finished.'}); out=JSON.stringify({agentId:'reviewer',items}); } else if(a[0]==='logs') { const items=[{type:'assistant_message',text:readyReply}]; if(fs.existsSync(h+'/sent')) {
    const text = fs.readFileSync(h+'/sent','utf8');
    if (${resumeLegacy}) items.push({type:'user_message',text,messageId:'m1'});
    else items.push(
      {type:'tool_call',name:'agent_message',status:'completed',error:null,
       agentMessage:{event:'message',text,sender:{id:'invoker'}},callId:'paseo-agent-message:m1'},
      {type:'assistant_message',text:'Finished without a release record.'}
    );
  } out=JSON.stringify({agentId:'agent-1',items}); } else throw Error(a); }\nconsole.log(out);`;
  for (const name of ["git", "gh", "paseo"]) {
    writeFileSync(join(bin, name), fake, { mode: 0o755 });
  }
  const saved = {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME,
    XDG_STATE_HOME: process.env.XDG_STATE_HOME,
    LARK_SECRET: process.env.LARK_SECRET,
  };
  Object.assign(process.env, {
    PATH: bin + ":" + saved.PATH,
    HOME: home,
    XDG_CONFIG_HOME: join(dir, "config"),
    XDG_STATE_HOME: join(dir, "xdg-state"),
    LARK_SECRET: "do-not-forward",
  });
  try {
    const d = createPaseoDelivery({
        repo: "owner/repo",
        stateDir: join(dir, "state"),
      }),
      job: { root: string; issueUrl: string; request: string; accepted: string; expectedRunId?: string } = {
        root: "root",
        issueUrl: "https://github.com/owner/repo/issues/9",
        request: "request",
        accepted,
      };
    if (!resumeLegacy) {
      const routes = resolveRoutes();
      const primary = {provider:"claude", model:"claude-sonnet-5-5", effort:"high" as const};
      const backup = {...primary, model:"claude-opus-5-5"};
      routes.build.route = primary;
      routes.build.candidates = [{ route: primary, billing: "subscription" }];
      routes.review.route = primary;
      routes.review.sources.model = "repo";
      routes.review.candidates = [primary,backup].map(route=>({route,billing:"subscription"}));
      const pin = join(checkout, "..", "routes.json");
      writeFileSync(pin, JSON.stringify({routes}));
      if (managed) writeFileSync(join(checkout, "..", "paseo-workflow.json"), JSON.stringify({version: 1, run: join(home, ".local", "state", "paseo-plan-build-review", "caffeine-owner-repo-9-11111111")}));
      assert.deepEqual(await d.advance(job), { state: "running", runId });
      if (readyText) {
        assert.equal(existsSync(join(home, "sent")), readyText.sent);
        return;
      }
      const assignment = readFileSync(join(home, "sent"), "utf8");
      const idle = join(dir, "state", "owner", "repo", "9", "idle-since");
      assert.ok(Number(readFileSync(idle, "utf8")) > 0);
      writeFileSync(idle, String(Date.now() - 61_000));
      const stopped = await d.advance(job);
      assert.equal(stopped.state, "blocked");
      assert.match(stopped.reason, /finished without review-ready evidence/);
      assert.equal(readFileSync(join(home, "count"), "utf8"), "x");
      assert.ok(assignment.includes("/skills/deliver-task/SKILL.md"));
      assert.match(assignment, /--review-plan/);
      const jobDir = join(checkout, "..");
      const recheck = { ...job, expectedRunId: runId, verifyOnly: true as const };
      assert.equal((await d.advance(recheck)).state, "blocked", "no release to recheck");
      if (managed) {
        assert.match(assignment, /managed workflow/);
        assert.match(assignment, /compare two viable approaches/i);
        assert.match(assignment, /denied writes/);
        assert.match(assignment, /correctionContext as historical data/);
        assert.match(assignment, /buildGuidance/);
        assert.match(assignment, /Pass reviewFocus to each new reviewer/);
        assert.match(assignment, /include retainedReviews from current unchanged/);
        assert.deepEqual(JSON.parse(readFileSync(join(jobDir, "settings.json"), "utf8")).review_scopes, []);
        return;
      }
      assert.equal(
        JSON.parse(readFileSync(join(jobDir, "settings.json"), "utf8")).review_scopes[0].mode,
        "advisory",
      );
      const tree = "c".repeat(40),
        baseline_commit = "a".repeat(40);
      const save = (file: string, value: unknown) =>
        writeFileSync(join(jobDir, file), JSON.stringify(value));
      save("release.json", {
        tree,
        sha: "b".repeat(40),
        prUrl: "https://github.com/owner/repo/pull/12",
        implementerRunId: "builder",
      });
      save("receipts.json", [
        { required_check: "confirmed-acceptance", baseline_commit, candidate_tree: tree, status: "PASS" },
      ]);
      const assignments = ["correctness", "data", "style"].map((id, i) => ({
        reviewerRunId: "reviewer" + i,
        attempt: id,
        mode: i === 2 ? "advisory" : "required",
        scopes: [{ id, focus: id }],
      }));
      const reports: Record<string, string> = {};
      for (const a of assignments.slice(0, 2)) {
        const report = `Reviewed the change.

Review-assignment: last 3 ${a.reviewerRunId} ${a.mode}\nReview-attempt: ${a.attempt}\nReview-scopes: ${a.attempt}\nReviewed-tree: ${tree}\nVERDICT: PASS`;
        reports[a.attempt] = report;
        writeFileSync(join(home, a.reviewerRunId + ".report"), report);
      }
      save("review.txt", reports);
      assert.equal((await d.advance(job)).state, "blocked");
      save("review-plan.json", {
        tree,
        baseline_commit,
        round: 3,
        checkpoint: "last",
        implementerRunId: "builder",
        assignments,
      });
      assert.equal((await d.advance(job)).state, "blocked", "no reviewer verification");
      // A sibling replacement can select a fallback after the first reviewer passed.
      const verify = (agentId:string, route:typeof primary, result:string) =>
        appendEvents(pin, routes, "verify", [{role:"review", kind:"verified", agentId, result, route}]);
      verify("reviewer0", primary, "match");
      appendEvents(pin, routes, "pick", [{role:"review",kind:"selected",candidate:1,route:backup}]);
      assert.equal((await d.advance(job)).state, "blocked", "missing replacement verification");
      verify("reviewer1", backup, "match");
      assert.equal((await d.advance(job)).state, "review-ready", "retain completed sibling on primary");
      const framed = `=====BEGIN REVIEW REPORT data=====

Reviewed the change.

=====END REVIEW REPORT data=====
` + reports.data!.split("\n").slice(-5).join("\n");
      writeFileSync(join(home, "reviewer1.report"), framed);
      assert.equal((await d.advance(job)).state, "review-ready", "accept the exact framed scoped report");
      writeFileSync(join(home, "reviewer1.report"), `=====BEGIN REVIEW REPORT data=====\n${reports.data}\n=====END REVIEW REPORT data=====`);
      assert.equal((await d.advance(job)).state, "review-ready", "accept the exact whole framed report");
      assert.equal((await d.advance(recheck)).state, "review-ready", "recheck the saved handoff");
      const titleFile = join(home, "builder-title");
      writeFileSync(titleFile, "9 builder: Lark example");
      assert.equal((await d.advance(recheck)).state, "blocked", "an unverified title cannot assert a role");
      appendEvents(pin, routes, "verify", [
        { role: "build", kind: "verified", agentId: "builder", result: "match", route: primary },
      ]);
      assert.equal((await d.advance(recheck)).state, "review-ready", "verified role with a trailing colon");
      for (const invalid of ["9 notbuilder: Lark example", "9 reviewer: Lark example", "9 builder:other"]) {
        writeFileSync(titleFile, invalid);
        assert.equal((await d.advance(recheck)).state, "blocked", invalid);
      }
      rmSync(titleFile);
      assert.equal((await d.advance({ ...recheck, expectedRunId: "different" })).state, "blocked");
      assert.equal(readFileSync(join(home, "count"), "utf8"), "x", "no new assignment");
      writeFileSync(join(home, "reviewer1.report"), reports.data!.replace("PASS", "NEEDS_CHANGES"));
      assert.equal((await d.advance(job)).state, "blocked");
      writeFileSync(join(home, "reviewer1.report"), reports.data!);
      verify("reviewer0", backup, "mismatch");
      assert.equal((await d.advance(job)).state, "blocked", "a mismatched verification never passes");
      verify("reviewer0", primary, "match");
      assert.equal((await d.advance(job)).state, "blocked", "a new verification cannot erase route drift");
      save("review.txt", { correctness: reports.correctness });
      assert.equal((await d.advance(job)).state, "blocked");
      rmSync(join(handoffs, hash + ".assignment.txt"));
      rmSync(join(handoffs, hash + ".delivered.json"));
      await assert.rejects(d.advance(recheck));
      assert.equal(readFileSync(join(home, "count"), "utf8"), "x", "never replace missing evidence");
      return;
    }
    const legacyDir = join(dir, "state", "owner", "repo", "9");
    const legacyPacket = "Read skills/run-paseo-workflow/SKILL.md now. Legacy assignment.\n";
    writeFileSync(
      join(legacyDir, "assignment.md"),
      legacyPacket,
    );
    writeFileSync(
      join(legacyDir, "required-checks.json"),
      JSON.stringify({
        baseline_commit: "a".repeat(40),
        required_checks: ["confirmed-acceptance"],
        ...(filePublication ? { publication: { plugin: "file-publication" } } : {}),
      }) + "\n",
    );
    assert.deepEqual(await d.advance(job), { state: "running", runId });
    writeFileSync(join(home, "alias"), "x");
    job.expectedRunId = runId;
    const restarted = createPaseoDelivery({
      repo: "owner/repo",
      stateDir: join(dir, "state"),
    });
    assert.deepEqual(await restarted.advance(job), { state: "running", runId });
    writeFileSync(join(home, "missing"), "x");
    assert.equal((await restarted.advance(job)).state, "running");
    rmSync(join(home, "missing"));
    writeFileSync(join(home, "foreign"), "x");
    assert.equal((await restarted.advance(job)).state, "blocked");
    rmSync(join(home, "foreign"));
    const claimPath = join(handoffs, hash + ".json");
    const originalClaim = readFileSync(claimPath, "utf8");
    const wrongClaim = JSON.parse(originalClaim);
    wrongClaim.host = "foreign";
    writeFileSync(claimPath, JSON.stringify(wrongClaim));
    assert.equal((await restarted.advance(job)).state, "blocked");
    writeFileSync(claimPath, originalClaim);
    assert.deepEqual(await restarted.advance(job), { state: "running", runId });
    assert.equal(
      readFileSync(join(legacyDir, "assignment.md"), "utf8"),
      legacyPacket,
    );
    assert.equal(readFileSync(join(home, "count"), "utf8"), "x");
    assert.match(
      readFileSync(join(home, "sent"), "utf8"),
      /skills\/run-paseo-workflow\/SKILL\.md/,
    );
    const jobDir = join(dir, "state", "owner", "repo", "9"),
      tree = "c".repeat(40),
      sha = "b".repeat(40),
      baseline = "a".repeat(40);
    writeFileSync(
      join(jobDir, "release.json"),
      JSON.stringify({
        prUrl: "https://github.com/owner/repo/pull/12",
        sha,
        tree,
        reviewerRunId: "reviewer",
        implementerRunId: "builder",
      }),
    );
    writeFileSync(
      join(jobDir, "review.txt"),
      "Reviewed-tree: " + tree + "\nVERDICT: PASS",
    );
    writeFileSync(
      join(jobDir, "receipts.json"),
      JSON.stringify([{
        required_check: "confirmed-acceptance",
        baseline_commit: baseline,
        candidate_tree: tree,
        status: "PASS",
      }]),
    );
    if (filePublication) {
      const host = join(dir, "config", "caffeine");
      mkdirSync(host, { recursive: true });
      writeFileSync(join(host, "host.json"), JSON.stringify({
        schemaVersion: 1, publication: { bindings: [{ repo: "owner/repo", plugin: "file-publication" }] },
      }));
      const body = join(jobDir, "body");
      writeFileSync(body, "Check the reviewed change.");
      const publish = (head: string) => spawnSync(process.execPath, [
        join(import.meta.dirname, "../../../skills/intake-task/scripts/open-reviewed-pr.mjs"),
        "--repo", "owner/repo", "--base", "main", "--head", head, "--sha", sha, "--tree", tree,
        "--required-checks", join(jobDir, "required-checks.json"), "--receipts", join(jobDir, "receipts.json"),
        "--review", join(jobDir, "review.txt"), "--title", "Fixture", "--body-file", body,
      ], {
        cwd: checkout, encoding: "utf8",
        env: { PATH: process.env.PATH, HOME: home, XDG_CONFIG_HOME: join(dir, "config"), XDG_STATE_HOME: join(dir, "xdg-state") },
      });
      const published = publish("codex/caffeine-issue-9");
      assert.equal(published.status, 0, published.stderr);
      const prUrl = published.stdout.trim();
      writeFileSync(join(jobDir, "release.json"), JSON.stringify({
        prUrl, tree, sha, reviewerRunId: "reviewer", implementerRunId: "builder",
      }));
      assert.deepEqual(await restarted.advance({ ...job, verifyOnly: true }), {
        state: "review-ready", runId, prUrl, publicationPlugin: "file-publication",
      });
      const records = join(home, ".local", "state", "caffeine", "pr-publication", "test-file-publication");
      const originalRecords = readdirSync(records);
      const record = join(records, originalRecords[0]!);
      const receiptBytes = readFileSync(record);
      const reviewsParent = join(dir, "xdg-state", "caffeine");
      const denied = filePublication === "parent" ? join(home, ".local", "state", "caffeine")
        : filePublication === "reviews" ? reviewsParent : record;
      const mode = filePublication === "record" ? 0o600 : 0o700;
      if (filePublication === "reviews") mkdirSync(join(reviewsParent, "reviews"), { recursive: true, mode });
      const releaseFile = join(jobDir, "release.json");
      const releaseBytes = readFileSync(releaseFile);
      const database = join(dir, "queue.sqlite");
      let db = new DatabaseSync(database);
      const notices: string[] = [];
      const checks: Array<{ expectedRunId: string | undefined; verifyOnly: true | undefined }> = [];
      const openQueue = () => createDeliveryQueue({
        db, stateDir: join(dir, "state"),
        issues: { enabledFor: () => false, row: () => undefined },
        receipt: (root, event) => root === "completed" && event === "implementation-pr-v1" ? "sent" : null,
        send: async (root, event) => {
          notices.push(root + "/" + event);
          return { state: "sent", sentAt: 100 };
        },
        backend: {
          repo: "owner/repo",
          advance: async (input) => {
            checks.push({ expectedRunId: input.expectedRunId, verifyOnly: input.verifyOnly });
            return restarted.advance(input);
          },
        },
      })!;
      let queue = openQueue();
      try {
        db.prepare(`INSERT INTO implementation_jobs
          (root,issue_url,request,accepted,state,run_id,pr_url,notified,final_notice)
          VALUES(?,?,?,?,'review-ready',?,?,?,?)`)
          .run(job.root, job.issueUrl, job.request, job.accepted, runId, prUrl, 0, null);
        db.prepare(`INSERT INTO implementation_jobs
          (root,issue_url,request,accepted,state,run_id,pr_url,notified,final_notice)
          VALUES('completed','https://github.com/owner/repo/issues/8','q','a','review-ready','completed',?,1,'sent')`)
          .run(prUrl);
        chmodSync(denied, 0o000);
        if (filePublication === "reviews") {
          assert.throws(() => readFileSync(join(reviewsParent, "reviews", "probe")), { code: "EACCES" });
          assert.deepEqual(readFileSync(record), receiptBytes);
          const another = publish("codex/caffeine-issue-10");
          await queue.reconcile();
          await queue.reconcile();
          assert.deepEqual({ exit: another.status, notices }, { exit: 0, notices: [job.root + "/implementation-pr-v1"] });
          assert.deepEqual(readFileSync(record), receiptBytes);
          assert.equal(readdirSync(records).length, 2);
          assert.equal(checks.length, 1);
          assert.equal(readFileSync(join(home, "count"), "utf8"), "x", "no extra dispatch");
          return;
        }
        assert.throws(() => readFileSync(record), { code: "EACCES" });
        await queue.reconcile();
        const repair = queue.status(job.root);
        assert.equal(repair?.state, "blocked");
        assert.match(repair?.reason ?? "", /Test publication needs repair/);
        assert.equal(repair?.runId, runId);
        assert.deepEqual(notices.filter(event => event.endsWith("/implementation-pr-v1")), []);
        await queue.close();
        db.close();

        db = new DatabaseSync(database);
        queue = openQueue();
        assert.deepEqual(queue.status(job.root), repair, "retain the repair indication across restart");
        queue.resume(job.root);
        await queue.reconcile();
        assert.deepEqual(notices.filter(event => event.endsWith("/implementation-pr-v1")), []);
        assert.equal(queue.status(job.root)?.prUrl, prUrl, "retain the original receipt while repair is needed");
        await queue.close();
        db.close();

        chmodSync(denied, mode);
        db = new DatabaseSync(database);
        queue = openQueue();
        queue.resume(job.root);
        await queue.reconcile();
        await queue.reconcile();
        assert.deepEqual(notices.filter(event => event.endsWith("/implementation-pr-v1")), [job.root + "/implementation-pr-v1"]);
        assert.deepEqual(checks, Array.from({ length: 3 }, () => ({ expectedRunId: runId, verifyOnly: true })));
        assert.equal(queue.status(job.root)?.state, "review-ready");
        assert.equal(queue.status("completed")?.finalNotification, "sent");
        assert.deepEqual(readFileSync(record), receiptBytes);
        assert.deepEqual(readFileSync(releaseFile), releaseBytes);
        assert.deepEqual(readdirSync(records), originalRecords);
        assert.equal(readFileSync(join(home, "count"), "utf8"), "x", "no extra dispatch");
      } finally {
        await queue.close();
        db.close();
        chmodSync(denied, mode);
      }
      return;
    }
    if (githubUnusedStores) {
      const prUrl = "https://github.com/owner/repo/pull/12";
      for (const [parent, entry] of [
        [join(dir, "xdg-state", "caffeine"), "reviews"],
        [join(home, ".local", "state", "caffeine"), "pr-publication"],
      ] as const) {
        mkdirSync(join(parent, entry), { recursive: true, mode: 0o700 });
        const db = new DatabaseSync(":memory:");
        const notices: string[] = [];
        const queue = createDeliveryQueue({
          db, stateDir: join(dir, "state"), backend: restarted,
          issues: { enabledFor: () => false, row: () => undefined },
          receipt: () => null,
          send: async (_root, event) => {
            notices.push(event);
            return { state: "sent", sentAt: 100 };
          },
        })!;
        try {
          db.prepare(`INSERT INTO implementation_jobs(root,issue_url,request,accepted,state,run_id,pr_url)
            VALUES(?,?,?,?,'review-ready',?,?)`).run(job.root, job.issueUrl, job.request, job.accepted, runId, prUrl);
          chmodSync(parent, 0o000);
          assert.throws(() => readFileSync(join(parent, entry, "probe")), { code: "EACCES" });
          await queue.reconcile();
          await queue.reconcile();
          assert.deepEqual(notices, ["implementation-pr-v1"], entry);
          assert.equal(queue.status(job.root)?.prUrl, prUrl);
        } finally {
          chmodSync(parent, 0o700);
          await queue.close();
          db.close();
        }
      }
      assert.equal(readFileSync(join(home, "count"), "utf8"), "x", "no extra dispatch");
      return;
    }
    assert.deepEqual(await d.advance(job), {
      state: "review-ready",
      runId,
      prUrl: "https://github.com/owner/repo/pull/12",
    });
    for (const marker of ["draft-pr", "wrong-remote-tree", "foreign-url"]) {
      const file = join(jobDir, "release.json");
      const original = readFileSync(file);
      if (marker === "foreign-url") {
        writeFileSync(file, JSON.stringify({ ...JSON.parse(original.toString()), prUrl: "https://github.com/other/repo/pull/12" }));
      } else writeFileSync(join(home, marker), "1");
      const db = new DatabaseSync(":memory:");
      const notices: string[] = [];
      let checks = 0;
      const queue = createDeliveryQueue({
        db, stateDir: join(dir, "state"),
        issues: { enabledFor: () => false, row: () => undefined },
        receipt: () => null,
        send: async (_root, event) => {
          notices.push(event);
          return { state: "sent", sentAt: 100 };
        },
        backend: { repo: "owner/repo", advance: async input => {
          checks++;
          assert.equal(input.expectedRunId, runId);
          assert.equal(input.verifyOnly, true);
          return restarted.advance(input);
        } },
      })!;
      try {
        db.prepare(`INSERT INTO implementation_jobs(root,issue_url,request,accepted,state,run_id,pr_url)
          VALUES(?,?,?,?,'review-ready',?,?)`).run(
          job.root, job.issueUrl, job.request, job.accepted, runId, JSON.parse(readFileSync(file, "utf8")).prUrl,
        );
        await queue.reconcile();
        assert.equal(queue.status(job.root)?.state, "blocked", marker);
        assert.equal(queue.status(job.root)?.reason, marker === "foreign-url"
          ? "Pull request URL is outside the configured repository."
          : "Published PR does not match the reviewed branch and tree.");
        if (marker === "foreign-url") writeFileSync(file, original);
        else rmSync(join(home, marker));
        queue.resume(job.root);
        await queue.reconcile();
        assert.equal(checks, 1, "permanent refusal must stay terminal");
        assert.equal(notices.length, 1);
        assert.match(notices[0]!, /^implementation-blocked-/);
      } finally {
        await queue.close();
        db.close();
      }
    }
    const routesPath = join(jobDir, "routes.json");
    const pinnedRoutes = resolveRoutes();
    const reviewRoute = pinnedRoutes.review;
    reviewRoute.route.model = "claude-opus-5-5";
    reviewRoute.sources.model = "repo";
    writeFileSync(routesPath, JSON.stringify({routes: pinnedRoutes}));
    assert.equal((await d.advance(job)).state, "blocked", "repo model mismatch");
    reviewRoute.route.model = "claude-sonnet-5-5";
    writeFileSync(routesPath, JSON.stringify({routes: pinnedRoutes}));
    assert.equal((await d.advance(job)).state, "review-ready", "repo model matches");
    pinnedRoutes.build.sources.model = "repo";
    pinnedRoutes.build.route.model = "claude-opus-5-5";
    writeFileSync(routesPath, JSON.stringify({routes: pinnedRoutes}));
    assert.equal((await d.advance(job)).state, "blocked", "build repo model mismatch");
    pinnedRoutes.build.route.model = "claude-sonnet-5-5";
    writeFileSync(routesPath, JSON.stringify({routes: pinnedRoutes}));
    assert.equal((await d.advance(job)).state, "review-ready", "build repo model matches");
    reviewRoute.route.effort = "medium";
    reviewRoute.sources.effort = "repo";
    writeFileSync(routesPath, JSON.stringify({routes: pinnedRoutes}));
    assert.equal((await d.advance(job)).state, "blocked", "repo effort mismatch");
    reviewRoute.sources.model = "default";
    reviewRoute.sources.effort = "default";
    reviewRoute.route.model = "claude-opus-5-5";
    writeFileSync(routesPath, JSON.stringify({routes: pinnedRoutes}));
    assert.equal((await d.advance(job)).state, "review-ready", "default fields are not enforced");
    reviewRoute.sources.model = "repo";
    const fallback = {...reviewRoute.route, model: "claude-sonnet-5-5", effort: "high" as const};
    reviewRoute.candidates = [{route: reviewRoute.route, billing: "subscription"}, {route: fallback, billing: "subscription"}];
    writeFileSync(routesPath, JSON.stringify({routes: pinnedRoutes}));
    appendEvents(routesPath, pinnedRoutes, "pick", [{role: "review", kind: "selected", candidate: 1, route: fallback}]);
    assert.equal((await d.advance(job)).state, "review-ready", "selected fallback is enforced");
    rmSync(join(jobDir, "route-events.jsonl"));
    rmSync(routesPath);
    const releasePath = join(jobDir, "release.json");
    const release = JSON.parse(readFileSync(releasePath, "utf8"));
    writeFileSync(releasePath, JSON.stringify({ ...release, implementerRunId: runId }));
    assert.equal((await restarted.advance(job)).state, "review-ready");
    writeFileSync(releasePath, JSON.stringify({ ...release, implementerRunId: runId, reviewerRunId: runId }));
    assert.equal((await restarted.advance(job)).state, "blocked");
    writeFileSync(releasePath, JSON.stringify({ ...release, implementerRunId: release.reviewerRunId }));
    assert.equal((await restarted.advance(job)).state, "blocked");
    writeFileSync(releasePath, JSON.stringify(release));
    writeFileSync(join(home, "later-comment"), "x");
    assert.equal((await d.advance(job)).state, "review-ready");
    rmSync(join(home, "later-comment"));
    for (const marker of ["other-tree", "other-tree-pass"]) {
      writeFileSync(join(home, marker), "x");
      assert.equal((await d.advance(job)).state, "blocked");
      rmSync(join(home, marker));
    }
    writeFileSync(join(home, "later-rejection"), "x");
    assert.equal((await d.advance(job)).state, "blocked");
    rmSync(join(home, "later-rejection"));
    writeFileSync(join(home, "later-uncertain"), "x");
    assert.equal((await d.advance(job)).state, "blocked");
    rmSync(join(home, "later-uncertain"));
    writeFileSync(join(home, "wrong-role"), "x");
    assert.equal((await d.advance(job)).state, "blocked");
    rmSync(join(home, "wrong-role"));
    writeFileSync(join(jobDir, "receipts.json"), "[]");
    assert.equal((await d.advance(job)).state, "blocked");
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    rmSync(dir, { recursive: true, force: true });
  }
}

test("uncertain clone is claimed once and never repeated blindly", async () => {
  const dir = mkdtempSync(join(tmpdir(), "delivery-clone-")),
    bin = join(dir, "bin");
  mkdirSync(bin);
  writeFileSync(
    join(bin, "gh"),
    `#!/bin/sh\nif [ "$1" = api ]; then echo '{"default_branch":"main"}'; else echo x >> ${
      JSON.stringify(join(dir, "calls"))
    }; exit 1; fi\n`,
    { mode: 0o755 },
  );
  const old = process.env.PATH;
  process.env.PATH = bin + ":" + old;
  try {
    const d = createPaseoDelivery({
        repo: "owner/repo",
        stateDir: join(dir, "state"),
      }),
      job = {
        root: "r",
        issueUrl: "https://github.com/owner/repo/issues/9",
        request: "r",
        accepted: "a",
      };
    await assert.rejects(d.advance(job), /outcome is unknown/);
    assert.deepEqual(await d.advance(job), { state: "running" });
    assert.equal(readFileSync(join(dir, "calls"), "utf8"), "x\n");
  } finally {
    process.env.PATH = old;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("new job provisions one checkout, workspace and coordinator and resumes it", { timeout: 30000 }, () =>
  provisionWorkspace("immediate"));
test("delayed workspace listing recovers the returned ID without a second create", { timeout: 30000 }, () =>
  provisionWorkspace("delayed"));
test("an uncertain workspace create stays claimed until the checkout is listed", { timeout: 30000 }, () =>
  provisionWorkspace("uncertain"));
test("a legacy workspace claim stays pending until the checkout is listed", { timeout: 30000 }, () =>
  provisionWorkspace("legacy"));
test("an invalid create response ID cannot authorize a workspace", { timeout: 30000 }, () =>
  provisionWorkspace("invalid"));

async function provisionWorkspace(mode: "immediate" | "delayed" | "uncertain" | "legacy" | "invalid") {
  const dir = mkdtempSync(join(tmpdir(), "delivery-new-")),
    bin = join(dir, "bin"),
    home = join(dir, "home"),
    checkout = join(dir, "state", "owner", "repo", "7", "checkout");
  mkdirSync(bin);
  mkdirSync(home);
  writeFileSync(join(home, "checkout"), checkout);
  const fake =
    `#!/usr/bin/env node\nconst fs=require('fs'), path=require('path'), a=process.argv.slice(2), n=path.basename(process.argv[1]), h=process.env.HOME, c=fs.readFileSync(h+'/checkout','utf8'); let result;\nif(n==='gh') { if(a[0]==='api') result={default_branch:'main'}; else {fs.mkdirSync(c,{recursive:true});fs.writeFileSync(h+'/branch','main');fs.appendFileSync(h+'/clones','x');result='';} }\nif(n==='git') { if(a[0]==='-C' && a[2]==='cat-file' && a[3]==='-t') result='commit'; else if(a[0]==='-C' && a[2]==='cat-file' && a[3]==='blob') { if(a[4]==='e'.repeat(40)) result='schemaVersion: "0.1"\\nname: repo\\nrepositories: []\\nworkerDefaults: {model: auto}\\nx-caffeine: {requiredChecks: [unit-tests]}\\n'; else if(a[4]==='b'.repeat(40)) result=fs.existsSync(h+'/bad-effort')?'---\\nworkerRole: foreman\\nharness: {reasoningLevel: none}\\n---\\n':'---\\nworkerRole: foreman\\n---\\n'; else result='---\\nharness: {type: pi, model: pi/sol, reasoningLevel: high}\\n---\\n'; } else if(a[0]==='-C' && a[2]==='ls-tree') { fs.appendFileSync(h+'/repo-reads','x'); result=fs.existsSync(h+'/old-config') ? ['040000 tree '+ 'd'.repeat(40)+'\\t.caffeine','100644 blob '+ 'e'.repeat(40)+'\\t.caffeine/config.json'].join('\\0')+'\\0' : [['040000','tree','d','.caffeine'],['100644','blob','e','.caffeine/factory.yaml'],['040000','tree','f','.caffeine/workers'],['040000','tree','a','.caffeine/workers/coordinator-long'],['100644','blob','b','.caffeine/workers/coordinator-long/worker.md'],['040000','tree','c','.caffeine/workers/review'],['100644','blob','1','.caffeine/workers/review/worker.md']].map(x=>x[0]+' '+x[1]+' '+x[2].repeat(40)+'\\t'+x[3]).join('\\0')+'\\0'; } else if(a[0]==='remote') result='https://github.com/owner/repo.git'; else if(a[0]==='branch') result=fs.readFileSync(h+'/branch','utf8'); else if(a[0]==='status') result=''; else if(a[0]==='switch') {fs.writeFileSync(h+'/branch',a[2]);result='';} else if(a[1]==='--show-toplevel') result=c; else result='aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'; }
if(n==='paseo') {
  const agentId=fs.existsSync(h+'/other-agent')?'other-agent':'new-agent';
  if(a[0]==='workspace' && a[1]==='ls') {
    const record={workspaceId:'w',cwd:c,isolation:'local'};
    if(fs.existsSync(h+'/malformed')) result=[null,{...record,workspaceId:42}];
    else if(fs.existsSync(h+'/listing')) result=JSON.parse(fs.readFileSync(h+'/listing','utf8'));
    else result=fs.existsSync(h+'/workspace') && !fs.existsSync(h+'/delay')?[record]:[];
  } else if(a[0]==='workspace' && a[1]==='create') {
    fs.appendFileSync(h+'/creates','x');
    fs.writeFileSync(h+'/workspace','x');
    if(fs.existsSync(h+'/lose-response')) process.exit(1);
    result={workspaceId:fs.existsSync(h+'/invalid-id')?42:'w'};
  } else if(a[0]==='run') {
    fs.appendFileSync(h+'/launches',a[a.indexOf('--workspace')+1]);
    fs.writeFileSync(h+'/model',a[a.indexOf('--model')+1]);
    result={agentId};
  } else if(a[0]==='inspect') result={Cwd:c,Provider:'claude',Model:fs.readFileSync(h+'/model','utf8'),Thinking:'high',Mode:'auto'};
  else if(a[0]==='logs') result={agentId,items:[]};
  else throw Error(a);
}\nprocess.stdout.write(typeof result==='string'?result:JSON.stringify(result));`;
  for (const name of ["git", "gh", "paseo"]) {
    writeFileSync(join(bin, name), fake, { mode: 0o755 });
  }
  const saved = { PATH: process.env.PATH, HOME: process.env.HOME };
  Object.assign(process.env, { PATH: bin + ":" + saved.PATH, HOME: home });
  try {
    const reopen = () => createPaseoDelivery({ repo: "owner/repo", stateDir: join(dir, "state") });
    const job = {
      root: "r",
      issueUrl: "https://github.com/owner/repo/issues/7",
      request: "r",
      accepted: "Decide the rollout order together.\nDelivery runtime: paseo\n\nRun length: long",
    };
    const jobDir = join(checkout, "..");
    const claim = join(jobDir, "workspace.claim");
    const creates = join(home, "creates");
    const launches = join(home, "launches");
    const listing = join(home, "listing");
    const record = { workspaceId: "w", cwd: checkout, isolation: "local" };
    const show = (...records: typeof record[]) => writeFileSync(listing, JSON.stringify(records));
    const d = reopen();

    const otherHome = join(dir, "other-home");
    const otherListing = join(otherHome, "listing");
    const otherCheckout = join(dir, "state", "owner", "repo", "8", "checkout");
    const otherRecord = { workspaceId: "other", cwd: otherCheckout, isolation: "local" };
    const advanceOther = async () => {
      process.env.HOME = otherHome;
      try {
        return await reopen().advance({ ...job, issueUrl: "https://github.com/owner/repo/issues/8" });
      } finally {
        process.env.HOME = home;
      }
    };
    writeFileSync(join(home, "malformed"), "x");
    assert.equal((await d.advance(job)).state, "blocked");
    rmSync(join(home, "malformed"));
    if (mode === "invalid") {
      writeFileSync(join(home, "invalid-id"), "x");
      for (let i = 0; i < 2; i++) {
        const result = await reopen().advance(job);
        assert.equal(result.state, "blocked");
        assert.match(result.reason, /Invalid provisioned Paseo workspace ID/);
      }
      writeFileSync(join(jobDir, "workspace.json"), "{");
      const interrupted = await reopen().advance(job);
      assert.equal(interrupted.state, "blocked");
      assert.match(interrupted.reason, /Unreadable provisioned Paseo workspace ID/);
      assert.equal(readFileSync(creates, "utf8"), "x");
      assert.throws(() => readFileSync(launches), { code: "ENOENT" });
      return;
    }
    if (mode !== "immediate") {
      writeFileSync(join(home, "delay"), "x");
      if (mode === "legacy") writeFileSync(claim, "claimed\n");
      if (mode === "uncertain") writeFileSync(join(home, "lose-response"), "x");
      assert.deepEqual(await d.advance(job), { state: "running" });
      const old = new Date(Date.now() - 121_000);
      utimesSync(claim, old, old);
      assert.deepEqual(await reopen().advance(job), { state: "running" });
      assert.deepEqual(await reopen().advance(job), { state: "running" });
      if (mode === "legacy") {
        assert.equal(readFileSync(claim, "utf8"), "claimed\n");
        assert.throws(() => readFileSync(creates), { code: "ENOENT" });
      } else assert.equal(readFileSync(creates, "utf8"), "x");
      if (mode === "delayed") {
        mkdirSync(otherHome);
        writeFileSync(join(otherHome, "checkout"), otherCheckout);
        writeFileSync(join(otherHome, "other-agent"), "x");
        writeFileSync(otherListing, JSON.stringify([otherRecord]));
        assert.deepEqual(await advanceOther(), { state: "running", runId: "other-agent" });
        const alias = { ...record, workspaceId: "alias" };
        show(otherRecord, alias);
        assert.deepEqual(await reopen().advance(job), { state: "running" });
        for (const records of [
          [{ ...record, cwd: checkout + "-other" }],
          [{ ...record, isolation: "worktree" }],
          [record, { ...record, cwd: checkout + "-other" }],
        ]) {
          show(otherRecord, alias, ...records);
          assert.equal((await reopen().advance(job)).state, "blocked");
        }
        show(otherRecord, alias, record);
      } else show(record);
      assert.throws(() => readFileSync(launches), { code: "ENOENT" });
    }
    assert.deepEqual(await reopen().advance(job), { state: "running", runId: "new-agent" });
    assert.deepEqual(await reopen().advance(job), { state: "running", runId: "new-agent" });
    assert.equal(readFileSync(join(home, "clones"), "utf8"), "x");
    assert.equal(readFileSync(launches, "utf8"), "w");
    if (mode !== "legacy") assert.equal(readFileSync(creates, "utf8"), "x");
    if (mode === "delayed") {
      writeFileSync(otherListing, JSON.stringify([record]));
      assert.deepEqual(await advanceOther(), { state: "running" });
      writeFileSync(otherListing, JSON.stringify([record, otherRecord]));
      assert.deepEqual(await advanceOther(), { state: "running", runId: "other-agent" });
      assert.equal(readFileSync(join(otherHome, "launches"), "utf8"), "other");
      assert.throws(() => readFileSync(join(otherHome, "creates")), { code: "ENOENT" });
    }
    assert.equal(readFileSync(join(home, "model"), "utf8"), "claude-opus-5-5");
    const pin = JSON.parse(
      readFileSync(
        join(dir, "state", "owner", "repo", "7", "required-checks.json"),
        "utf8",
      ),
    );
    assert.equal(pin.runtime, "paseo");
    assert.deepEqual(pin.review_scopes, [], "new unscoped runs use managed checkpoint reviews");
    const marker = JSON.parse(readFileSync(join(jobDir, "paseo-workflow.json"), "utf8"));
    assert.equal(marker.version, 1);
    assert.match(marker.run, /caffeine-owner-repo-7-/);
    assert.throws(() => validatePaseoPublication(join(jobDir, "required-checks.json"), "a".repeat(40)));
    const routeFile = join(checkout, "..", "routes.json");
    const saved = JSON.parse(readFileSync(routeFile, "utf8"));
    assert.equal(saved.runtime, "paseo");
    writeFileSync(routeFile, JSON.stringify({ ...saved, runtime: "herdr" }));
    const incompatible = await d.advance(job);
    assert.equal(incompatible.state, "blocked");
    assert.match(incompatible.reason, /Herdr/);
    assert.equal(readFileSync(launches, "utf8"), "w");
    assert.deepEqual(pin.required_checks, [
      "unit-tests",
      "confirmed-acceptance",
    ]);
    assert.deepEqual(pin.models, {});
  } finally {
    Object.assign(process.env, saved);
    rmSync(dir, { recursive: true, force: true });
  }
}

test("existing run requires its stock claim and receipt before provisioning", async () => {
  const { createHash } = await import("node:crypto");
  const dir = mkdtempSync(join(tmpdir(), "delivery-existing-"));
  const bin = join(dir, "bin"), home = join(dir, "home");
  const handoffs = join(dir, "state", "owner", "repo", "9", "handoffs");
  mkdirSync(bin);
  mkdirSync(home);
  mkdirSync(handoffs, { recursive: true });
  for (const name of ["gh", "git", "paseo"]) {
    writeFileSync(
      join(bin, name),
      `#!/bin/sh\necho x >> "${home}/calls"\nexit 1\n`,
      { mode: 0o755 },
    );
  }
  const job = {
    root: "root",
    issueUrl: "https://github.com/owner/repo/issues/9",
    request: "request",
    accepted: "accept",
    expectedRunId: "existing-agent",
  };
  const revision = createHash("sha256").update(
    JSON.stringify([job.root, job.request, job.accepted]),
  ).digest("hex");
  const key = ["owner/repo", "9", revision, "paseo-review-ready-pr-v1"];
  const hash = createHash("sha256").update(JSON.stringify(key)).digest("hex");
  const claimPath = join(handoffs, hash + ".json"),
    receiptPath = join(handoffs, hash + ".receipt.json");
  const attempt = "11111111-1111-4111-8111-111111111111";
  const claim = {
    key,
    workspace: "w",
    host: null,
    model: "claude-sonnet-5-5",
    effort: "high",
    attempt,
  };
  const saved = { PATH: process.env.PATH, HOME: process.env.HOME };
  Object.assign(process.env, { PATH: bin + ":" + saved.PATH, HOME: home });
  try {
    const d = createPaseoDelivery({
      repo: "owner/repo",
      stateDir: join(dir, "state"),
    });
    writeFileSync(claimPath, JSON.stringify(claim));
    for (
      const receipt of [
        undefined,
        "{",
        JSON.stringify({ attempt, runId: "other" }),
        JSON.stringify({ attempt: "other", runId: job.expectedRunId }),
      ]
    ) {
      if (receipt !== undefined) writeFileSync(receiptPath, receipt);
      assert.equal((await d.advance(job)).state, "blocked");
    }
    rmSync(claimPath);
    writeFileSync(
      receiptPath,
      JSON.stringify({ attempt, runId: job.expectedRunId }),
    );
    assert.equal((await d.advance(job)).state, "blocked");
    assert.throws(() => readFileSync(join(home, "calls")), { code: "ENOENT" });
    assert.throws(
      () =>
        readFileSync(join(dir, "state", "owner", "repo", "9", "clone.claim")),
      { code: "ENOENT" },
    );
  } finally {
    Object.assign(process.env, saved);
    rmSync(dir, { recursive: true, force: true });
  }
});

test("rejects repository path traversal", () => {
  assert.throws(() =>
    createPaseoDelivery({ repo: "owner/..", stateDir: tmpdir() })
  );
  assert.throws(() =>
    createPaseoDelivery({ repo: "owner/.", stateDir: tmpdir() })
  );
});
