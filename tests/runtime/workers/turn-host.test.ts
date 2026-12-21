import { test, expect } from "bun:test";
import { execFileSync, spawn } from "node:child_process";
import { closeSync, constants, existsSync, mkdirSync, openSync, readFileSync, readdirSync, writeFileSync, writeSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { nativeFixture } from "./native-harness-fixture.ts";
import { createHerdrTurnHost, createOrcaTurnHost, runTurn, turnFiles } from "@caffeine/runtimes/turn-host";
import type { SavedJob } from "@caffeine/core/jobs/store";

test("recovery case: OrcaIO double keeps one turn dispatch after a lost launch response", () => {
  const f = nativeFixture();
  const before = process.env.ORCA_USER_DATA_PATH;
  process.env.ORCA_USER_DATA_PATH = f.env.ORCA_USER_DATA_PATH;
  try {
    const dir = join(f.root, "job-state");
    mkdirSync(dir);
    const job: SavedJob = {
      id:"j-test", checkout:f.repo, pane:"worker",
      runtime: { backend:"orca", enabled:true, dedicated:true,userDataPath:f.env.ORCA_USER_DATA_PATH,statusExtension:"",
        provider:"codex",model:"fixture",tools:[],startTimeoutMs:5000,harness:"codex",effort:"low",fast:false },
      launch:"attempted", binding:null, observation:null, failure:null, launchToken:"test", socket:null, sessionFile:join(dir,"session"),
    };
    let launches = 0;
    const host = createOrcaTurnHost({
      inventory: () => ({result:{truncated:false, hostScope:{hostIds:["local"],omittedHostIds:[]},terminals:[]}}),
      create(_job,args) {
        launches++;
        execFileSync("/bin/sh",["-c",args[args.indexOf("--command")+1]!],{cwd:f.repo});
        throw new Error("Lost response");
      },
    });
    expect(() => runTurn(host, job, "ready", ["printf", "%s", "hello 'world'"], "private prompt")).toThrow("Lost response");
    runTurn(host, job, "ready", ["false"], "private prompt");
    const files = turnFiles(job,"ready");
    expect(readFileSync(files.exit,"utf8")).toBe("0\n");
    expect(readFileSync(files.output,"utf8")).toBe("hello 'world'");
    expect(launches).toBe(1);
  } finally {
    if (before === undefined) delete process.env.ORCA_USER_DATA_PATH;
    else process.env.ORCA_USER_DATA_PATH = before;
    f.close();
  }
});

const claude = {provider:"claude",model:"claude-fixture",effort:"low",fast:true};
const codex = {provider:"codex",model:"codex-fixture",effort:"low"};
function task(routes: object) { return JSON.stringify({requiredChecks:["unit"],routes}); }
for (const runtime of ["herdr","orca"] as const) {
  test(`${runtime} CLI double completes native delivery with distinct Claude and Codex sessions`, () => {
    const f = nativeFixture();
    try {
      writeFileSync(f.task,task({build:codex,review:claude}));
      const run = join(f.root,"delivery");
      const result = f.run("blueprint","run","delivery","--repo",f.repo,"--task",f.task,
        "--brief",f.brief,"--runtime",runtime,"--run",run,"--wait-ms","12000","--json");
      expect([result.status,result.status === 0 ? "" : result.stdout + result.stderr]).toEqual([0,""]);
      const summary = JSON.parse(result.stdout);
      expect(summary.verdict.verdict ?? summary.verdict).toBe("PASS");
      expect(new Set(f.calls().map(call=>call.session)).size).toBe(3);
      expect(new Set(f.calls().map(call=>call.name))).toEqual(new Set(["codex","claude"]));
      expect(readFileSync(join(run,"route-events.jsonl"),"utf8")).toContain("Using normal speed");
      expect(f.run("delivery","status","--run",run,"--json").status).toBe(0);
    } finally { f.close(); }
  },20000);
}

test("native delivery refuses a route mismatch before assigning implementation", () => {
  const f = nativeFixture();
  try {
    writeFileSync(f.task, task({build:codex,review:claude}));
    writeFileSync(join(f.home,"wrong-model"),"1");
    const result = f.run("blueprint","run","delivery","--repo",f.repo,"--task",f.task,"--brief",f.brief,
      "--runtime","herdr","--run",join(f.root,"delivery"),"--wait-ms","12000","--json");
    expect(result.status).toBe(3);
    expect(result.stdout).toContain("Native route differs from pin");
    expect(f.calls().every(call=>call.prompt.startsWith("Reply only: READY"))).toBe(true);
  } finally { f.close(); }
});

for (const [flag, status] of [["ready-extra", 3], ["ready-period", 0]] as const) {
  test(`Herdr delivery checks native READY with ${flag}`, () => {
    const f = nativeFixture();
    try {
      writeFileSync(f.task, task({build:codex,review:claude}));
      writeFileSync(join(f.home, flag), "1");
      const result = f.run("blueprint","run","delivery","--repo",f.repo,"--task",f.task,"--brief",f.brief,
        "--runtime","herdr","--run",join(f.root,"delivery"),"--wait-ms","12000","--json");
      expect(result.status, result.stdout + result.stderr).toBe(status);
      if (status === 0) {
        const summary = JSON.parse(result.stdout);
        expect(summary.verdict.verdict ?? summary.verdict).toBe("PASS");
      } else {
        expect(result.stdout).toContain("Native readiness reply did not match the launch token.");
      }
    } finally { f.close(); }
  }, 20000);
}

test("native efforts stay strict, downgrade produces evidence, and check commands must be registered", () => {
  const f = nativeFixture();
  try {
    const run = (destination:string,...flags:string[]) => f.run("blueprint","run","delivery","--repo",f.repo,"--task",f.task,"--brief",f.brief,
      "--runtime","herdr","--run",join(f.root,destination),"--wait-ms","12000","--json",...flags);
    const build = {...codex,effort:"max"};
    writeFileSync(f.task,task({build,review:claude}));
    expect(run("strict").stdout).toContain("does not support native effort max");
    writeFileSync(f.task,task({build:{...build,effortDowngrade:true},review:claude}));
    const outside = join(f.root,"unregistered.json");
    writeFileSync(outside,readFileSync(f.checks));
    expect(run("untrusted","--checks",outside).stdout).toContain("checks file registered");
    expect(f.calls()).toHaveLength(0);
    expect(run("normal").status).toBe(0);
    expect(readFileSync(join(f.root,"normal","route-events.jsonl"),"utf8")).toContain("max -> xhigh");
    expect(f.calls().filter(call=>call.name==="codex").every(call=>call.effort==="xhigh")).toBe(true);
  } finally { f.close(); }
}, 20000);

for (const problem of ["no-read","review-edit"]) {
  test(`native Claude reviewers cannot pass with ${problem} evidence`, () => {
    const f = nativeFixture();
    try {
      writeFileSync(f.task,task({build:claude,review:claude}));
      writeFileSync(join(f.home,problem),"1");
      const result=f.run("blueprint","run","delivery","--repo",f.repo,"--task",f.task,"--brief",f.brief,
        "--runtime","herdr","--run",join(f.root,"delivery"),"--wait-ms","12000","--json");
      expect(result.status).not.toBe(0);
      expect(new Set(f.calls().map(call=>call.session)).size).toBe(3);
      expect(result.stdout).toContain(problem === "no-read" ? "Missing read evidence" : "changed");
    } finally { f.close(); }
  }, 20000);
}

test("nine preset/runtime combinations use the selected execution path with local doubles", () => {
  for (const runtime of ["paseo","herdr","orca"]) {
    for (const name of ["review","triage","delivery"]) {
      const f = nativeFixture();
      try {
        const localNative = name === "delivery" && runtime !== "paseo";
        writeFileSync(f.task, localNative ? task({build:claude,review:codex}) : JSON.stringify({requiredChecks:["unit"]}));
        if(name==="review") writeFileSync(join(f.repo,"code.txt"),"advisory change\n");
        const run = join(f.root,name);
        const result = f.run("blueprint","run",name,"--repo",f.repo,"--runtime",runtime,"--brief",f.brief,"--task",f.task,
          "--run",run,"--json", ...(name==="delivery"? ["--wait-ms","12000"] : []));
        expect([runtime,name,result.status,result.status===0 ? "" : result.stdout + result.stderr]).toEqual([runtime,name,0,""]);
        const report = JSON.parse(result.stdout);
        if (name !== "delivery") {
          expect(report.report).toBe("Hosted fixture report.");
          expect(report.assignment.profile.backend).toBe(runtime);
        } else {
          expect(report).toMatchObject({ runtime, coordination: "controller", verdict: "PASS" });
          expect(report.workflow.history.map(({ stage }: { stage: string }) => stage))
            .toEqual(["plan", "build", "checks", "review", "deliver"]);
          expect(report.reviewer.session).not.toBe(report.implementer.session);
          if (runtime === "paseo") {
            const sends = readFileSync(join(f.home, "paseo-sends"), "utf8").trim().split("\n")
              .map(line => JSON.parse(line) as { kind: string; id: string })
              .filter(send => send.kind !== "ready");
            expect(sends.map(send => send.kind)).toEqual(["plan", "build", "review"]);
            expect(new Set(sends.map(send => send.id)).size).toBe(3);
            expect(readFileSync(join(run, "route-events.jsonl"), "utf8")).toContain("Using normal speed for the default route.");
          }
        }
      } finally { f.close(); }
    }
  }
},40000);

test("explicit direct advisory keeps the tool-free Claude judge path", () => {
  const f = nativeFixture();
  try {
    const result = f.run("blueprint","run","triage","--repo",f.repo,"--brief",f.brief,
      "--run",join(f.root,"direct"),"--direct","--runtime","orca","--json");
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout).report).toBe("Direct judge fixture report.");
    expect(f.calls()).toHaveLength(0);
  } finally { f.close(); }
});

test("damaged host repository settings block a native run before launch and keep their bytes", () => {
  const f = nativeFixture();
  try {
    const file = join(f.host,"host.json");
    writeFileSync(file,"{torn");
    writeFileSync(f.task,task({build:codex,review:claude}));
    const result=f.run("blueprint","run","delivery","--repo",f.repo,"--task",f.task,"--brief",f.brief,
      "--runtime","herdr","--run",join(f.root,"delivery"),"--wait-ms","0","--json");
    expect(result.status).toBe(3);
    expect(result.stdout).toContain(file);
    expect(readFileSync(file,"utf8")).toBe("{torn");
    expect(f.calls()).toHaveLength(0);
  } finally { f.close(); }
});

for (const runtime of ["herdr","orca"] as const) {
  test(`${runtime} doubles route planning to Claude, building to Codex, and independent review to Pi`, () => {
    const f = nativeFixture();
    try {
      writeFileSync(f.task,task({
        plan:{...claude,model:"claude-opus-fixture"},build:{...codex,model:"terra-fixture",fast:true},
        review:{provider:"pi",model:"openai-codex/sol-fixture",effort:"low"},
        "build-mechanical":{...claude,model:"claude-fix-fixture"},
      }));
      writeFileSync(join(f.home,"reject-review"),"1");
      const run = join(f.root,"mixed");
      const result=f.run("blueprint","run","delivery","--repo",f.repo,"--task",f.task,"--brief",f.brief,
        "--runtime",runtime,"--run",run,"--wait-ms","12000","--json");
      expect([result.status,result.status===1 ? "" : result.stdout+result.stderr]).toEqual([1,""]);
      expect(JSON.parse(result.stdout).verdict).toBe("NEEDS_CHANGES");
      const corrected=f.run("delivery","correct","--run",run,"--brief",f.brief,"--wait-ms","12000","--json");
      expect([corrected.status,corrected.status===0 ? "" : corrected.stdout+corrected.stderr]).toEqual([0,""]);
      const calls=f.calls();
      const planner=calls.find(call=>call.prompt.includes("Plan the confirmed task"));
      const builder=calls.find(call=>call.prompt.includes("Implement only") && !call.prompt.includes("Correction:"));
      const fixing=calls.find(call=>call.prompt.includes("Implement only") && call.prompt.includes("Correction:"));
      const reviewer=calls.find(call=>call.prompt.includes("Review-assignment:"));
      expect([planner.name,planner.model,builder.name,builder.model,fixing.name,fixing.model,reviewer.name,reviewer.model])
        .toEqual(["claude","claude-opus-fixture","codex","terra-fixture","claude","claude-fix-fixture","pi","sol-fixture"]);
      expect(new Set([planner.session,builder.session,fixing.session,reviewer.session]).size).toBe(4);
      expect(readFileSync(join(run,"route-events.jsonl"),"utf8")).toContain("Using normal speed");
    } finally { f.close(); }
  },25000);
}

test("named and linked advisory selections use a hosted runtime without a hosted flag", () => {
  const f = nativeFixture();
  try {
    writeFileSync(join(f.host,"host.json"),JSON.stringify({...f.trusted,runtime:{default:"herdr",decided:true}}));
    const config=join(f.repo,".caffeine");
    mkdirSync(join(config,"workers","coordinator-long"),{recursive:true});
    writeFileSync(join(config,"workers","coordinator-long","worker.md"),"---\nworkerRole: foreman\n---\n");
    writeFileSync(join(config,"factory.yaml"),
      'schemaVersion: "0.1"\nname: native\nrepositories: []\nworkerDefaults: {model: auto}\nx-caffeine:\n  blueprints: {inspect: {extends: triage, runtime: orca}}\n');
    f.git("add",".");
    f.git("commit","-qm","named fixture");
    for (const [name,runtime] of [["triage","herdr"],["inspect","orca"]]) {
      const args=["blueprint","run",name!,"--repo",f.repo,"--brief",f.brief,"--run",join(f.root,name!),"--json"];
      const result=f.run(...args);
      expect([result.status,result.status===0 ? "" : result.stderr]).toEqual([0,""]);
      expect(JSON.parse(result.stdout).assignment.profile.backend).toBe(runtime);
    }
    const args=["blueprint","run","triage","--repo",f.repo,"--brief",f.brief,"--run",join(f.root,"triage"),"--json"];
    writeFileSync(join(f.host,"host.json"),"{broken");
    expect(JSON.parse(f.run(...args).stdout).report).toBe("Hosted fixture report.");
    expect(f.calls().filter(call=>call.prompt.includes("Triage the supplied brief"))).toHaveLength(2);
  } finally { f.close(); }
}, 20000);

test("Herdr accepts a silent pane action, settles the exiting worker, and never sends to a foreign occupant", () => {
  const f = nativeFixture();
  const oldPath = process.env.PATH, oldHome = process.env.HOME;
  try {
    process.env.PATH = f.env.PATH;
    process.env.HOME = f.home;
    const job: SavedJob = {
      id: "j-silent", checkout: f.repo, pane: "w1:p1", sessionFile: join(f.home, "session"),
      runtime: { backend: "herdr", enabled: true, session: "test", configRoot: f.home,
        tools: [], model: "fixture", provider: "claude", harness: "claude", startTimeoutMs: 1000 },
      launch: "attempted", binding: null, observation: null, failure: null, launchToken: "test", socket: null,
    };
    runTurn(createHerdrTurnHost(), job, "ready", ["printf", "ok"], "hello");
    expect(readFileSync(turnFiles(job, "ready").output, "utf8")).toBe("ok");
    writeFileSync(join(f.home, "lag-herdr"), "yes");
    writeFileSync(f.task, task({ build: codex, review: claude }));
    const start = (name: string) => f.run("blueprint", "run", "delivery", "--repo", f.repo, "--task", f.task,
      "--brief", f.brief, "--runtime", "herdr", "--run", join(f.root, name), "--wait-ms", "12000", "--json");
    writeFileSync(join(f.home, "foreign-herdr-pane"), "w1:p2");
    expect(start("busy").stdout).toContain("without another worker");
    expect(f.calls()).toHaveLength(0);
    writeFileSync(join(f.home, "foreign-herdr-pane"), "");
    const settled = f.run("delivery", "resume", "--run", join(f.root, "busy"), "--wait-ms", "12000", "--json");
    expect([settled.status, settled.status ? settled.stdout + settled.stderr : ""]).toEqual([0, ""]);
  } finally {
    if (oldPath === undefined) delete process.env.PATH; else process.env.PATH = oldPath;
    if (oldHome === undefined) delete process.env.HOME; else process.env.HOME = oldHome;
    f.close();
  }
}, 20000);

test("native route policy refuses unapproved API candidates and selects a usable subscription fallback", () => {
  const f = nativeFixture();
  try {
    const run = join(f.root, "fallback");
    const start = (directory: string) => f.run("blueprint", "run", "delivery", "--repo", f.repo, "--task", f.task,
      "--brief", f.brief, "--runtime", "orca", "--run", directory, "--wait-ms", "12000", "--json");
    const api = { provider: "pi", model: "anthropic/claude-api", effort: "low" };
    writeFileSync(f.task, task({ build: codex, review: api }));
    const refused = start(join(f.root, "approval"));
    expect(refused.stdout).toContain("candidate 0 needs approval");
    expect(f.calls()).toHaveLength(0);
    writeFileSync(f.task, task({ build: { ...codex, effort: "max", fallback: [codex] }, review: claude }));
    expect(start(run).status).toBe(0);
    expect(f.calls().filter(call => call.name === "codex").every(call => call.effort === "low")).toBe(true);
    expect(readFileSync(join(run, "route-events.jsonl"), "utf8")).toContain('"kind":"skipped"');
  } finally { f.close(); }
}, 20000);

test("hosted preview and execution agree on runtime, harness, effort and normal speed", () => {
  const f = nativeFixture();
  try {
    const directArgs = ["blueprint", "run", "triage", "--repo", f.repo, "--brief", f.brief,
      "--run", join(f.root, "previous-direct"), "--json"];
    const originalDirect = f.run(...directArgs);
    expect(originalDirect.status).toBe(0);
    writeFileSync(join(f.host, "host.json"), JSON.stringify({ ...f.trusted, runtime: { default: "herdr", decided: true } }));
    writeFileSync(f.task, task({ review: { effort: "high", fast: true } }));
    const preview = f.run("blueprint", "preview", "triage", "--repo", f.repo, "--task", f.task, "--check", "--json");
    const run = join(f.root, "triage");
    const args = ["--repo", f.repo, "--task", f.task, "--brief", f.brief, "--json"];
    const report = f.run("blueprint", "run", "triage", ...args, "--run", run);
    expect(report.status).toBe(0);
    const pin = JSON.parse(report.stdout).assignment.profile;
    expect(JSON.parse(preview.stdout)).toMatchObject({
      runtime: { name: pin.backend, source: "linked" },
      roles: { review: { harness: pin.harness, effective: { model: pin.model, effort: "high", fast: false } } },
    });
    expect(pin.effort).toBe("high");
    expect(readFileSync(join(run, "route-events.jsonl"), "utf8")).toContain("Using normal speed");
    writeFileSync(join(f.host, "host.json"), "{torn");
    expect(f.run(...directArgs).stdout).toBe(originalDirect.stdout);
    expect(f.run("blueprint", "run", "triage", ...args, "--run", join(f.root, "damaged")).stderr).toContain("repair");
    expect(f.run("blueprint", "run", "triage", ...args, "--run", run).status).toBe(0);
    expect(f.run("blueprint", "run", "triage", "--repo", f.repo, "--brief", f.brief, "--direct", "--run", join(f.root, "direct")).status).toBe(0);
  } finally { f.close(); }
}, 20000);

for (const runtime of ["herdr", "orca"]) {
  test(`hosted Pi on ${runtime} exposes read-only tools and returns verified assistant text`, () => {
    const f = nativeFixture();
    try {
      writeFileSync(f.task, task({ review: { provider: "pi", model: "openai-codex/fixture", effort: "low", fast: true } }));
      const run = join(f.root, "pi");
      const result = f.run("blueprint", "run", "triage", "--repo", f.repo, "--task", f.task,
        "--brief", f.brief, "--runtime", runtime, "--run", run, "--json");
      expect([result.status, result.status ? result.stderr : ""]).toEqual([0, ""]);
      expect(f.calls().at(-1).tools).toEqual(["read"]);
      expect(JSON.parse(result.stdout).report).toBe("Actual triage report");
      expect(readFileSync(join(run, "route-events.jsonl"), "utf8")).toContain("Using normal speed");
    } finally { f.close(); }
  }, 20000);

  test(`recovery case: a settled headless ${runtime} advisory gives its slot to a distinct run`, () => {
    const f = nativeFixture();
    try {
      const start = (event: string) => f.run("blueprint", "run", "triage", "--repo", f.repo,
        "--brief", f.brief, "--runtime", runtime, "--run", join(f.root, "events"), "--trigger", "ticket.created", "--event-id", event, "--json");
      mkdirSync(join(f.root, "events"));
      writeFileSync(join(f.home, "interrupt-kind"), "triage-once");
      const first = start("one");
      expect([first.status, first.status ? first.stdout + first.stderr : ""]).toEqual([0, ""]);
      expect(start("one").status).toBe(0);
      checkPassed(start("two"));
      const calls = f.calls().filter(call => call.prompt.includes("Triage the supplied brief"));
      expect(calls).toHaveLength(3);
      expect(new Set(calls.map(call => call.prompt.split("\n")[0])).size).toBe(3);
    } finally { f.close(); }
  }, 20000);
}

test("recovery case: accepted READY retries and review interruptions stop at the pinned budget", () => {
  const f = nativeFixture();
  try {
    writeFileSync(f.task, task({ build: codex, review: claude }));
    const start = (name: string, budget: string) => f.run("blueprint", "run", "delivery", "--repo", f.repo, "--task", f.task,
      "--brief", f.brief, "--runtime", "orca", "--run", join(f.root, name), "--wait-ms", "12000", "--max-attempts", budget, "--json");
    writeFileSync(join(f.home, "interrupt-kind"), "launch-ready-once");
    expect(start("launch-ready", "2").status).toBe(0);
    writeFileSync(join(f.repo, "code.txt"), "original\n");
    writeFileSync(join(f.home, "interrupt-kind"), "managed-ready-once");
    expect(start("ready", "2").status).toBe(0);
    writeFileSync(join(f.repo, "code.txt"), "original\n");
    writeFileSync(join(f.home, "interrupt-kind"), "review");
    expect(start("review", "1").stdout).toContain("attempt budget is exhausted");
    const calls = f.calls().filter(call => call.prompt.includes("Review-assignment:"));
    expect(calls).toHaveLength(3);
    expect(f.run("delivery", "resume", "--run", join(f.root, "review"), "--wait-ms", "300", "--json").stdout).toContain("attempt budget is exhausted");
    expect(f.calls().filter(call => call.prompt.includes("Review-assignment:"))).toEqual(calls);
  } finally { f.close(); }
}, 25000);

test("native-only configuration leaves standalone Paseo start and runtime check available", () => {
  const f = nativeFixture();
  try {
    const workers = f.env.CAFFEINE_WORKER_CONFIG;
    writeFileSync(workers, readFileSync(workers, "utf8").replace("schemaVersion: 1", "schemaVersion: 1\ndefaultBackend: paseo"));
    const check = f.run("runtime", "check", "--for", "job", "--json");
    expect(check.status).toBe(0);
    expect(JSON.parse(check.stdout).runtime).toBe("paseo");
    const started = f.run("job", "start", "--brief", f.brief, "--key", "standalone", "--checkout", f.repo, "--json");
    expect([started.status, started.status ? started.stderr : ""]).toEqual([0, ""]);
  } finally { f.close(); }
}, 20000);

test("Bun metafiles keep Pi and Paseo behind dynamic imports from native entry points", async () => {
  for (const entry of ["packages/delivery/src/jobs.ts", "packages/delivery/src/hosted-advisory.ts"]) {
    const result = await Bun.build({ entrypoints: [entry], target: "node", metafile: true,
      external: ["effect", "effect/*", "yaml"] });
    expect(result.success).toBe(true);
    const meta = (result as unknown as { metafile: { inputs: Record<string, { imports: { path: string; kind: string }[] }> } }).metafile;
    const loaded = new Set<string>();
    function follow(path: string) {
      if (loaded.has(path)) return;
      loaded.add(path);
      for (const dep of meta.inputs[path]?.imports ?? [])
        if (dep.kind !== "dynamic-import" && meta.inputs[dep.path]) follow(dep.path);
    }
    follow(entry);
    expect([...loaded].some(path => path.endsWith("/turn-harness.ts"))).toBe(true);
    expect([...loaded].filter(path => /\/(?:paseo-runtime|pi-harness|herdr-runtime|orca-runtime)\.ts$/.test(path))).toEqual([]);
  }
});

test("hosted API route needs candidate approval both before dispatch and on replay", () => {
  const f = nativeFixture();
  try {
    writeFileSync(f.task, task({ review: { provider: "pi", model: "anthropic/claude-api", effort: "low" } }));
    const run = join(f.root, "api");
    const start = () => f.run("blueprint", "run", "triage", "--repo", f.repo, "--task", f.task,
      "--brief", f.brief, "--runtime", "herdr", "--run", run, "--json");
    expect(start().stderr).toContain("candidate 0 needs approval");
    expect(f.calls()).toHaveLength(0);
    const routes = join(run, "routes.json");
    const events = join(run, "route-events.jsonl");
    const before = readFileSync(events, "utf8");
    expect(f.run("route", "pick", "--pin", routes, "--role", "review", "--approve", "0", "--approval", "Fixture").status).toBe(0);
    expect(start().status).toBe(0);
    const completed = f.calls();
    expect(start().status).toBe(0);
    // Simulate a torn approval journal tail by retaining the last complete prefix.
    writeFileSync(events, before + '{"seq":');
    expect(start().stderr).toContain("requires recorded approval");
    expect(f.calls()).toEqual(completed);
  } finally { f.close(); }
}, 20000);

test("named Orca Codex and Paseo Claude previews match the hosted profiles and evidence", () => {
  const f = nativeFixture();
  try {
    const config = join(f.repo, ".caffeine");
    mkdirSync(join(config, "workers", "coordinator-long"), { recursive: true });
    writeFileSync(join(config, "workers", "coordinator-long", "worker.md"), "---\nworkerRole: foreman\n---\n");
    writeFileSync(join(config, "factory.yaml"), [
      'schemaVersion: "0.1"', "name: native", "repositories: []", "workerDefaults: {model: auto}", "x-caffeine:", "  blueprints:",
      "    orca-check:", "      extends: triage", "      runtime: orca",
      "      routes: {review: {provider: codex, model: test-codex, effort: max, effortDowngrade: true, fast: true}}",
      "    paseo-check:", "      extends: triage", "      runtime: paseo",
      "      routes: {review: {provider: claude, model: test-claude, effort: high, fast: true}}", "",
    ].join("\n"));
    f.git("add", ".");
    f.git("commit", "-qm", "Hosted preview scenarios");
    for (const [host, harness, effort] of [["orca", "codex", "xhigh"], ["paseo", "claude", "high"]]) {
      const name = host + "-check";
      const run = join(f.root, host!);
      const report = f.run("blueprint", "run", name, "--repo", f.repo, "--brief", f.brief, "--run", run, "--json");
      expect([report.status, report.status ? report.stderr : ""]).toEqual([0, ""]);
      const profile = JSON.parse(report.stdout).assignment.profile;
      expect(profile.effort ?? profile.thinking).toBe(effort);
      const preview = f.run("blueprint", "preview", name, "--repo", f.repo, "--check", "--json");
      expect(JSON.parse(preview.stdout)).toMatchObject({
        runtime: { name: host, source: "blueprint" },
        roles: { review: { harness, effective: { model: profile.model, effort, fast: false } } },
      });
      const events = readFileSync(join(run, "route-events.jsonl"), "utf8");
      expect(events).toContain("Using normal speed");
      if (host === "orca") expect(events).toContain("max -> xhigh");
    }
  } finally { f.close(); }
}, 20000);

type NativeFixture = ReturnType<typeof nativeFixture>;
function configureBlueprints(f: NativeFixture, settings: Record<string, unknown>) {
  const config = join(f.repo, ".caffeine");
  mkdirSync(join(config, "workers", "coordinator-long"), { recursive: true });
  writeFileSync(join(config, "workers", "coordinator-long", "worker.md"), "---\nworkerRole: foreman\n---\n");
  writeFileSync(join(config, "factory.yaml"), [
    'schemaVersion: "0.1"', "name: native", "repositories: []", "workerDefaults: {model: auto}",
    "x-caffeine:", "  blueprints: " + JSON.stringify(settings), "",
  ].join("\n"));
  f.git("add", ".");
  f.git("commit", "-qm", "Blueprint fixture");
}
function reviewedRun(f: NativeFixture, name: string, host: string, budget = "2") {
  return f.run("blueprint", "run", "delivery", "--repo", f.repo, "--task", f.task, "--brief", f.brief,
    "--run", join(f.root, name), "--runtime", host, "--max-attempts", budget, "--wait-ms", "12000", "--json");
}
function reviewCalls(f: NativeFixture) {
  return f.calls().filter(call => call.prompt.includes("Review-assignment:"));
}
function checkPassed(result: ReturnType<NativeFixture["run"]>) {
  expect([result.status, result.status ? result.stdout + result.stderr : ""]).toEqual([0, ""]);
}

test("Herdr settlement reads the top-level agent and refuses a conflicting display name without waiting", () => {
  const f = nativeFixture();
  try {
    const job: SavedJob = {
      id: "j-shape", checkout: f.repo, pane: "w1:p1", sessionFile: join(f.home, "session"),
      runtime: { backend: "herdr", enabled: true, session: "test", configRoot: f.home,
        tools: [], model: "fixture", provider: "claude", harness: "claude", startTimeoutMs: 1000 },
      launch: "attempted", binding: null, observation: null, failure: null, launchToken: "test", socket: null,
    };
    const files = turnFiles(job, "ready");
    mkdirSync(files.dir, { recursive: true });
    for (const [path, bytes] of [[files.intent,"{}"], [files.started,""], [files.exit,"0\n"]] as const) writeFileSync(path, bytes);
    let rows: object[] = [{ pane_id: job.pane, agent: "claude" }];
    let reads = 0;
    const host = createHerdrTurnHost((_tool, argv) => {
      if (argv.includes("get")) return { result: { pane: { cwd: f.repo, foreground_cwd: f.repo } } };
      reads++;
      const agents = rows;
      rows = [];
      return { result: { agents } };
    });
    host.ready(job);
    expect(reads).toBe(2);
    rows = [{ pane_id: job.pane, name: "claude" }];
    host.ready(job);
    expect(reads).toBe(4);
    rows = [{ pane_id: job.pane, agent: "pi", name: "claude" }];
    expect(() => host.ready(job)).toThrow("without another worker");
    expect(reads).toBe(5);
    rows = [{ pane_id: job.pane, agent: "pi", name: "claude" }];
    expect(host.observe?.(job)).toBe("foreign worker");
  } finally { f.close(); }
});

test("recovery case: Orca acquisition retries settled release after one inventory read fails", () => {
  const f = nativeFixture();
  try {
    writeFileSync(f.task, task({ build: codex, review: claude }));
    writeFileSync(join(f.home, "fail-orca-release"), "yes");
    checkPassed(reviewedRun(f, "first", "orca"));
    writeFileSync(join(f.repo, "code.txt"), "original\n");
    checkPassed(reviewedRun(f, "second", "orca"));
    expect(reviewCalls(f)).toHaveLength(2);
  } finally { f.close(); }
}, 25000);

for (const host of ["herdr", "orca"]) {
  for (const review of [claude, codex]) {
    test(`recovery case: ${host} ${review.provider} review interruption retries on frozen evidence and respects budget one`, () => {
      const f = nativeFixture();
      try {
        writeFileSync(f.task, task({ build: codex, review }));
        writeFileSync(join(f.home, "interrupt-kind"), "review-once");
        checkPassed(reviewedRun(f, "recover", host));
        const calls = reviewCalls(f);
        expect(calls).toHaveLength(2);
        const identity = (prompt: string, field: string) => prompt.split("\n").find(line => line.startsWith(field));
        for (const field of ["Diff:", "Reviewed-tree:", "Review-assignment:"])
          expect(identity(calls[0].prompt, field)).toBe(identity(calls[1].prompt, field));
        expect(identity(calls[0].prompt, "Review-attempt:")).not.toBe(identity(calls[1].prompt, "Review-attempt:"));
        const run = join(f.root, "recover");
        expect(existsSync(join(run, "round-1", "candidate.diff"))).toBe(true);
        expect(existsSync(join(run, "round-1-attempt-2"))).toBe(false);

        writeFileSync(join(f.repo, "code.txt"), "original\n");
        writeFileSync(join(f.home, "interrupt-kind"), "review");
        const exhausted = reviewedRun(f, "exhausted", host, "1");
        expect(exhausted.stdout).toContain("attempt budget is exhausted");
        const resume = f.run("delivery", "resume", "--run", join(f.root, "exhausted"), "--wait-ms", "500", "--json");
        expect(resume.stdout).toContain("attempt budget is exhausted");
        expect(reviewCalls(f)).toHaveLength(3);
      } finally { f.close(); }
    }, 25000);
  }
}

test("recovery case: a missing native review footer gets one budgeted request with an exact five-line footer", () => {
  const f = nativeFixture();
  try {
    writeFileSync(f.task, task({ build: codex, review: claude }));
    writeFileSync(join(f.home, "omit-footer"), "once");
    checkPassed(reviewedRun(f, "footer", "orca"));
    const calls = reviewCalls(f);
    expect(calls).toHaveLength(2);
    for (const call of calls) {
      expect(call.prompt).toContain("Stop immediately after the VERDICT line.");
      expect(call.prompt).toMatch(/Stop immediately after the VERDICT line\.\nReview-assignment: [^\n]+\nReview-attempt: [^\n]+\nReview-scopes: [^\n]+\nReviewed-tree: [^\n]+\nVERDICT: <decision>$/);
      expect(call.prompt).not.toContain("REQUIRED REVIEW FOOTER");
    }
    writeFileSync(join(f.repo, "code.txt"), "original\n");
    writeFileSync(join(f.home, "omit-footer"), "always");
    expect(reviewedRun(f, "no-budget", "orca", "1").stdout).toContain("footer invalid and the attempt budget is exhausted");
    for (let n = 0; n < 2; n++)
      expect(f.run("delivery", "resume", "--run", join(f.root, "no-budget"), "--wait-ms", "500", "--json").stdout)
        .toContain("footer invalid and the attempt budget is exhausted");
    expect(reviewCalls(f)).toHaveLength(3);
  } finally { f.close(); }
}, 25000);

for (const [name, preset, host, explicit] of [
  ["inspect", "triage", "herdr", false], ["inspect", "triage", "herdr", true], ["ship", "delivery", "orca", true],
] as const) {
  test(`matching ${name} native approval continues with ${explicit ? "explicit" : "implicit"} runtime`, () => {
    const f = nativeFixture();
    try {
      configureBlueprints(f, {
        [name]: { extends: preset, runtime: host, routes: {
          ...(preset === "delivery" ? { build: codex, plan: claude } : {}),
          review: { provider: "pi", model: "anthropic/claude-api", effort: "low" },
        } },
      });
      writeFileSync(f.task, JSON.stringify({ requiredChecks: ["unit"] }));
      const run = join(f.root, "approval");
      const invoke = (brief = f.brief, selection = "project:" + name) => f.run(
        "blueprint", "run", selection, "--repo", f.repo, "--task", f.task, "--brief", brief, "--run", run,
        ...(explicit ? ["--runtime", host] : []), ...(preset === "delivery" ? ["--wait-ms", "12000"] : []), "--json",
      );
      const paused = invoke();
      expect(paused.stdout + paused.stderr).toContain("needs approval");
      expect(f.calls()).toHaveLength(0);
      checkPassed(f.run("route", "pick", "--pin", join(run, "routes.json"), "--role", "review", "--approve", "0", "--approval", "Fixture"));
      const wrongBrief = join(f.root, "different");
      writeFileSync(wrongBrief, "Different assignment.");
      expect(invoke(wrongBrief).status).toBe(3);
      expect(f.calls()).toHaveLength(0);
      checkPassed(invoke());
      expect(f.calls().some(call => call.name === "pi")).toBe(true);
    } finally { f.close(); }
  }, 25000);
}

test("native claims never overwrite successful or failed direct judge directories", () => {
  for (const fail of [false, true]) {
    const f = nativeFixture();
    try {
      const run = join(f.root, "direct");
      if (fail) writeFileSync(join(f.home, "fail-direct"), "yes");
      const direct = f.run("blueprint", "run", "triage", "--direct", "--repo", f.repo, "--brief", f.brief, "--run", run, "--json");
      expect(direct.status).toBe(fail ? 3 : 0);
      const saved = readdirSync(run).sort().map(file => [file, readFileSync(join(run, file), "utf8")]);
      expect(f.run("blueprint", "run", "triage", "--runtime", "orca", "--repo", f.repo, "--brief", f.brief, "--run", run, "--json").status).toBe(3);
      writeFileSync(f.task, task({ build: codex, review: claude }));
      expect(reviewedRun(f, "direct", "orca").status).toBe(3);
      expect(f.calls()).toHaveLength(0);
      expect(readdirSync(run).sort().map(file => [file, readFileSync(join(run, file), "utf8")])).toEqual(saved);
      if (!fail)
        expect(f.run("blueprint", "run", "triage", "--direct", "--repo", f.repo, "--brief", f.brief, "--run", run, "--json").stdout).toBe(direct.stdout);
    } finally { f.close(); }
  }
}, 25000);

test("empty hosted fallback retains the effective Claude primary on Orca and Paseo", () => {
  for (const host of ["orca", "paseo"]) {
    const f = nativeFixture();
    try {
      configureBlueprints(f, { inspect: { extends: "triage", runtime: host, routes: { review: { fallback: [] } } } });
      const preview = f.run("blueprint", "preview", "inspect", "--repo", f.repo, "--check", "--json");
      checkPassed(preview);
      expect(JSON.parse(preview.stdout).roles.review.effective).toMatchObject({ provider: "claude", model: "claude-haiku-5-5", effort: "low" });
      const report = f.run("blueprint", "run", "inspect", "--repo", f.repo, "--brief", f.brief, "--run", join(f.root, "inspect"), "--json");
      checkPassed(report);
      expect(JSON.parse(report.stdout).assignment.profile).toMatchObject({ model: "claude-haiku-5-5" });
    } finally { f.close(); }
  }
}, 20000);

for (const host of ["herdr", "orca"]) {
  test(`legacy ${host} local check and resume ignore Pi settings on the other native-only host`, () => {
    const f = nativeFixture();
    try {
      const raw = readFileSync(f.env.CAFFEINE_WORKER_CONFIG, "utf8").trim().split("\n");
      const selected = raw.find(line => line.includes(host + ": "))!.replace("enabled: true", "enabled: true, provider: openai-codex, model: fixture");
      const other = raw.find(line => line.includes((host === "herdr" ? "orca" : "herdr") + ": "))!;
      const config = (mixed: boolean) => writeFileSync(f.env.CAFFEINE_WORKER_CONFIG, [...raw.slice(0, 2), selected, ...(mixed ? [other] : []), ""].join("\n"));
      config(false);
      writeFileSync(f.task, JSON.stringify({ requiredChecks: ["unit"] }));
      const run = join(f.root, "legacy");
      const start = f.run("delivery", "start", "--repo", f.repo, "--task", f.task, "--brief", f.brief, "--run", run,
        "--runtime", host, "--checks", f.checks, "--wait-ms", "0", "--json",
        ...(host === "herdr" ? ["--implementer-pane", "w1:p1", "--reviewer-pane", "w1:p2"] : []));
      expect(start.status).toBe(2);
      config(true);
      checkPassed(f.run("runtime", "check", "--for", "local", "--runtime", host, "--json"));
      const resumed = f.run("delivery", "resume", "--run", run, "--wait-ms", "0", "--json");
      expect([resumed.status, JSON.parse(resumed.stdout).phase]).toEqual([2, "build"]);
    } finally { f.close(); }
  }, 25000);
}

test("a completed native delivery passes local checks with either supported pin form", () => {
  const f = nativeFixture();
  try {
    writeFileSync(f.task, task({ build: codex, review: claude }));
    checkPassed(reviewedRun(f, "pins", "orca"));
    const dir = join(f.root, "pins"), routes = join(dir, "routes.json");
    for (const file of [routes, join(dir, "required-checks.json")])
      checkPassed(f.run("runtime", "check", "--for", "local", "--pin", file, "--json"));
  } finally { f.close(); }
}, 25000);

test("native route inspection refuses Paseo checks and verification without touching the journal", () => {
  const f = nativeFixture();
  try {
    writeFileSync(f.task, task({ build: codex, review: claude }));
    checkPassed(reviewedRun(f, "pins", "orca"));
    const dir = join(f.root, "pins"), routes = join(dir, "routes.json");
    const events = join(dir, "route-events.jsonl");
    const before = readFileSync(events, "utf8");
    checkPassed(f.run("route", "ls", "--pin", routes, "--json"));
    expect(f.run("route", "ls", "--check", "--pin", routes, "--json").stderr).toContain("unavailable for native pins");
    expect(f.run("route", "verify", "--pin", routes, "--role", "review", "--agent", "example", "--token", "ready", "--json").stderr)
      .toContain("unavailable for native pins");
    expect(existsSync(join(f.home, "paseo-route-calls"))).toBe(false);
    expect(readFileSync(events, "utf8")).toBe(before);
  } finally { f.close(); }
}, 25000);

test("recovery case: the live Claude copied ending gets one formatting retry and never validates at budget one", () => {
  for (const [budget, mode, expectedSends] of [["3", "once", 2], ["3", "always", 2], ["1", "always", 1], ["3", "missing", 2]] as const) {
    const f = nativeFixture();
    try {
      writeFileSync(f.task, task({ build: codex, review: claude }));
      writeFileSync(join(f.home, mode === "missing" ? "omit-footer" : "copy-live-footer"), mode);
      const result = reviewedRun(f, "copied-footer", "herdr", budget);
      if (mode === "once") checkPassed(result);
      else {
        expect(result.status).toBe(2);
        expect(result.stdout).toContain(budget === "1" ? "attempt budget is exhausted" : "invalid after its formatting retry");
        for (let n = 0; n < 2; n++)
          expect(f.run("delivery", "resume", "--run", join(f.root, "copied-footer"), "--wait-ms", "100", "--json").status).toBe(2);
      }
      const review = reviewCalls(f);
      expect(review).toHaveLength(expectedSends);
      expect(new Set(review.map(call => call.prompt.match(/^Reviewed-tree: (.+)$/m)?.[1])).size).toBe(1);
      expect(new Set(review.map(call => call.prompt.match(/^Review-attempt: (.+)$/m)?.[1])).size).toBe(expectedSends);
      for (const call of review) {
        expect(call.prompt).toEndWith("VERDICT: <decision>");
        expect(call.prompt).not.toContain("REQUIRED REVIEW FOOTER");
      }
      const reports = readFileSync(join(f.root, "copied-footer", "round-1", "reports.json"), "utf8");
      if (mode !== "missing") expect(reports).toContain("<<< END REQUIRED REVIEW FOOTER >>>");
    } finally { f.close(); }
  }
}, 40000);

test("recovery case: interrupted Herdr READY and triage settle before the fresh send", () => {
  for (const scenario of ["managed-ready", "triage"]) {
    const f = nativeFixture();
    try {
      writeFileSync(join(f.home, "lag-herdr"), scenario === "triage" ? "3" : "2");
      writeFileSync(join(f.home, "interrupt-kind"), scenario + "-once");
      if (scenario === "managed-ready") {
        writeFileSync(f.task, task({ build: codex, review: claude }));
        checkPassed(reviewedRun(f, "fresh", "herdr", "2"));
      } else {
        checkPassed(f.run("blueprint", "run", "triage", "--runtime", "herdr", "--repo", f.repo,
          "--brief", f.brief, "--run", join(f.root, "fresh"), "--json"));
      }
      const retries = f.calls().filter(call => scenario === "triage"
        ? call.prompt.includes("Triage the supplied brief")
        : call.prompt.includes("Do not use tools. Reply only READY"));
      const first = retries[0].prompt.split("\n", 1)[0];
      const second = retries[1].prompt.split("\n", 1)[0];
      expect(first).toContain("/1 ");
      expect(second).toContain("/2 ");
      expect(retries[0].session).toBe(retries[1].session);
      if (scenario === "triage") expect(retries).toHaveLength(2);
    } finally { f.close(); }
  }
}, 30000);

for (const host of ["herdr", "orca"]) {
  test(`recovery case: ${host} terminal review exhaustion releases both interrupted and footer-failed slots`, () => {
    const f = nativeFixture();
    try {
      writeFileSync(f.task, task({ build: codex, review: claude }));
      writeFileSync(join(f.home, "interrupt-kind"), "review-once");
      expect(reviewedRun(f, "interrupted", host, "1").stdout).toContain("attempt budget is exhausted");
      writeFileSync(join(f.repo, "code.txt"), "original\n");
      writeFileSync(join(f.home, "copy-live-footer"), "once");
      expect(reviewedRun(f, "footer", host, "1").stdout).toContain("footer invalid and the attempt budget is exhausted");
      writeFileSync(join(f.repo, "code.txt"), "original\n");
      checkPassed(reviewedRun(f, "control", host, "1"));
      expect(reviewCalls(f)).toHaveLength(3);
    } finally { f.close(); }
  }, 25000);

  test(`recovery case: ${host} triage releases its slot after three proven interruptions`, () => {
    const f = nativeFixture();
    try {
      const triage = (name: string) => f.run("blueprint", "run", "triage", "--runtime", host, "--repo", f.repo,
        "--brief", f.brief, "--run", join(f.root, name), "--json");
      writeFileSync(join(f.home, "interrupt-kind"), "triage");
      expect(triage("exhausted").stderr).toContain("Native turn interrupted");
      expect(triage("exhausted").stderr).toContain("Native turn interrupted");
      writeFileSync(join(f.home, "interrupt-kind"), "none");
      checkPassed(triage("control"));
      const calls = f.calls().filter(call => call.prompt.includes("Triage the supplied brief"));
      expect(calls).toHaveLength(4);
      expect(new Set(calls.map(call => call.prompt.split("\n", 1)[0])).size).toBe(4);
    } finally { f.close(); }
  }, 25000);
}

test("direct review and triage cannot claim pending or completed native directories", () => {
  const f = nativeFixture();
  try {
    configureBlueprints(f, { inspect: { extends: "triage", runtime: "orca",
      routes: { review: { provider: "pi", model: "anthropic/claude-api", effort: "low" } } } });
    const run = join(f.root, "approval");
    const start = () => f.run("blueprint", "run", "project:inspect", "--repo", f.repo,
      "--brief", f.brief, "--run", run, "--json");
    expect(start().stderr).toContain("needs approval");
    const assertReserved = (dir: string) => {
      const before = readdirSync(dir).sort().map(file => [file, readFileSync(join(dir, file), "utf8")]);
      for (const preset of ["triage", "review"]) {
        for (const args of [["--direct"], ["--model", "sonnet"]]) {
          const result = f.run("blueprint", "run", preset, "--repo", f.repo, "--brief", f.brief, "--run", dir, "--json", ...args);
          expect(result.status).toBe(3);
          expect(result.stderr).toContain("belongs to another assignment");
        }
      }
      expect(readdirSync(dir).sort().map(file => [file, readFileSync(join(dir, file), "utf8")])).toEqual(before);
    };
    assertReserved(run);
    expect(f.calls()).toHaveLength(0);
    checkPassed(f.run("route", "pick", "--pin", join(run, "routes.json"), "--role", "review", "--approve", "0", "--approval", "Fixture"));
    checkPassed(start());
  } finally { f.close(); }

  const delivery = nativeFixture();
  try {
    writeFileSync(delivery.task, task({ build: codex, review: claude }));
    checkPassed(reviewedRun(delivery, "completed", "orca"));
    const run = join(delivery.root, "completed");
    const direct = delivery.run("blueprint", "run", "triage", "--direct", "--repo", delivery.repo,
      "--brief", delivery.brief, "--run", run, "--json");
    expect(direct.status).toBe(3);
    expect(direct.stderr).toContain("belongs to another assignment");
    expect(existsSync(join(run, "assignment.json"))).toBe(false);
    expect(existsSync(join(run, "report.json"))).toBe(false);
  } finally { delivery.close(); }
}, 25000);

for (const host of ["herdr", "orca"]) {
  test(`recovery case: ${host} footer suffixes and missing identities share one retry limit across start and resume`, () => {
    for (const mode of ["thanks", "omitted"]) {
      for (const budget of ["1", "3"]) {
        const f = nativeFixture();
        try {
          const run = join(f.root, "review");
          writeFileSync(f.task, task({ build: codex, review: claude }));
          writeFileSync(join(f.home, "malformed-footer"), mode);
          expect(reviewedRun(f, "review", host, budget).status).toBe(2);
          for (let replay = 0; replay < 2; replay++)
            expect(f.run("delivery", "resume", "--run", run, "--wait-ms", "1200", "--json").status).toBe(2);
          const reviews = reviewCalls(f);
          expect(reviews).toHaveLength(budget === "1" ? 1 : 2);
          expect(new Set(reviews.map(call => call.prompt.match(/^Reviewed-tree: (.+)$/m)?.[1])).size).toBe(1);
          const reports = readFileSync(join(run, "round-1", "reports.json"), "utf8");
          expect(reports).toContain(mode === "thanks" ? "VERDICT: PASS Thanks." : "VERDICT: PASS.");
        } finally { f.close(); }
      }
    }
  }, 45000);

  for (const stage of ["plan", "build", "managed-ready", "launch-ready"]) {
    test(`recovery case: ${host} proven ${stage} exhaustion releases slots at budget one`, () => {
      const f = nativeFixture();
      try {
        const run = join(f.root, "exhausted");
        writeFileSync(f.task, task({ plan: claude, build: codex, review: claude }));
        writeFileSync(join(f.home, "interrupt-kind"), stage + "-once");
        const exhausted = reviewedRun(f, "exhausted", host, "1");
        expect(exhausted.status).toBe(2);
        expect(exhausted.stdout).toContain("attempt budget is exhausted");
        expect(f.git("status", "--porcelain")).toBe("");
        const requests = f.calls();
        expect(f.run("delivery", "resume", "--run", run, "--wait-ms", "800", "--json").status).toBe(2);
        expect(f.calls()).toEqual(requests);
        checkPassed(reviewedRun(f, "next", host, "1"));
        expect(reviewCalls(f)).toHaveLength(1);
      } finally { f.close(); }
    }, 25000);
  }
}

for (const kind of ["--direct", "--model"]) {
  test(`recovery case: ${kind} loses a native reservation acquired during its brief read`, async () => {
    const f = nativeFixture();
    const run = join(f.root, "approval"), fifo = join(f.root, "brief-pipe");
    let child: ReturnType<typeof spawn> | undefined;
    let fd: number | undefined;
    let done: Promise<number | null> | undefined;
    try {
      configureBlueprints(f, { inspect: { extends: "triage", runtime: "orca",
        routes: { review: { provider: "pi", model: "anthropic/claude-api", effort: "low" } } } });
      execFileSync("mkfifo", [fifo]);
      const args = ["blueprint", "run", "triage", "--repo", f.repo, "--brief", fifo, "--run", run, "--json", kind,
        ...(kind === "--model" ? ["sonnet"] : [])];
      const launched = spawn(join(import.meta.dirname, "../../../scripts/caffeine"), args,
        { cwd: f.repo, env: f.env, timeout: 10000 });
      child = launched;
      let output = "";
      launched.stdout.on("data", chunk => { output += chunk.toString(); });
      launched.stderr.on("data", chunk => { output += chunk.toString(); });
      done = new Promise((resolve, reject) => {
        launched.once("error", reject);
        launched.once("close", resolve);
      });
      while (fd === undefined) {
        try { fd = openSync(fifo, constants.O_WRONLY | constants.O_NONBLOCK); }
        catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ENXIO") throw error;
          if (await Promise.race([done.then(() => true), delay(20, false)]))
            throw new Error("Direct CLI exited before reaching its brief reader: " + output);
        }
      }
      const native = () => f.run("blueprint", "run", "project:inspect", "--repo", f.repo,
        "--brief", f.brief, "--run", run, "--json");
      expect(native().stderr).toContain("needs approval");
      const snapshot = () => readdirSync(run).sort().map(file => [file, readFileSync(join(run, file), "utf8")]);
      const pending = snapshot();
      expect(pending.map(([file]) => file)).toContain("native-request.json");
      writeSync(fd, readFileSync(f.brief));
      closeSync(fd);
      fd = undefined;
      expect(await done).toBe(3);
      expect(output).toContain("belongs to another assignment");
      expect(snapshot()).toEqual(pending);
      expect(existsSync(join(f.home, "direct-judge-calls"))).toBe(false);
      checkPassed(f.run("route", "pick", "--pin", join(run, "routes.json"), "--role", "review", "--approve", "0", "--approval", "Fixture"));
      checkPassed(native());
    } finally {
      if (fd !== undefined) closeSync(fd);
      child?.kill();
      await done?.catch(() => {});
      f.close();
    }
  }, 20000);
}
