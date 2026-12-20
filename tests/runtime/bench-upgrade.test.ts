import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createWorkflow } from "@caffeine/core/workflow/engine";
import { defaultBlueprint } from "@caffeine/core/workflow/blueprint";
import { runtimeTools } from "./fixtures/runtime-tools.ts";

test("policy-gated trial promotion, pinned control, retry recovery, rollback and stale evidence", async () => {
  const root = mkdtempSync(join(tmpdir(), "caffeine-upgrade-"));
  try {
    const repo = join(root, "repo"),
      state = join(root, "state"),
      dir = join(repo, ".caffeine/benchmarks/work"),
      suite = join(dir, "suite.yaml");
    mkdirSync(join(dir, "tasks"), { recursive: true });
    const tools = join(root, "bin");
    runtimeTools(tools, ["paseo"]);
    const env = {
      PATH: `${tools}:${process.env.PATH}`,
      XDG_STATE_HOME: state,
      HOME: root,
      GIT_CONFIG_NOSYSTEM: "1",
    };
    const git = (...args: string[]) => {
      const r = spawnSync("git", ["-C", repo, ...args], { encoding: "utf8", env });
      expect(r.status).toBe(0);
      return r.stdout.trim();
    };
    git("init", "-q");
    git("remote", "add", "origin", "git@github.com:Fixture/Delivery.git");
    // Git fetch and the managed worker use the first URL, not the last value.
    git("remote", "set-url", "--add", "origin", "https://github.com/fixture/other.git");
    expect(git("remote", "get-url", "origin")).toBe("git@github.com:Fixture/Delivery.git");
    writeFileSync(join(repo, "README"), "fixture\n");
    git("add", "README");
    git(
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.invalid",
      "commit",
      "-qm",
      "fixture",
    );
    writeFileSync(suite, "name: Work\nscopeMode: task\ntasks: [one, two, three]\n");
    for (const id of ["one", "two", "three"])
      writeFileSync(
        join(dir, "tasks", id + ".yaml"),
        `title: ${id}\nprompt: Fix\nsuccessCriteria: Works\n`,
      );
    const runner = join(root, "runner"),
      policy = join(root, "policy.json"),
      baseline = join(root, "baseline.json"),
      candidate = join(root, "candidate.json"),
      prompt = join(root, "prompt.txt"),
      output = join(root, "evidence.json");
    writeFileSync(
      runner,
      `#!${process.execPath}\nlet s=''; for await (const c of Bun.stdin.stream()) s+=new TextDecoder().decode(c); const x=JSON.parse(s); console.log(JSON.stringify({score:95,defects:0,regressions:0,firstPass:true,freshTokens:x.blueprint.stages.build.prompt.includes('Validate the result')?90:100,durationMs:100}));\n`,
    );
    chmodSync(runner, 0o700);
    writeFileSync(
      policy,
      JSON.stringify({
        repo,
        runner,
        suite: "work",
        autoPromote: true,
        minSamples: 2,
        goal: { metric: "tokens", minimumImprovement: 0.1, minimumScore: 90 },
      }),
      { mode: 0o600 },
    );
    writeFileSync(baseline, JSON.stringify(defaultBlueprint));
    writeFileSync(prompt, "Validate the result. \uFFFD");
    const cli = import.meta.resolveSync("@caffeine/cli/bench-main"),
      preview = import.meta.resolveSync("@caffeine/cli/blueprint-main");
    const call = (...args: string[]) =>
      spawnSync(process.execPath, [cli, ...args], { encoding: "utf8", env });
    const invoke = (...args: string[]) => {
      const r = call(...args);
      if (r.status !== 0) throw new Error(r.stderr);
      return JSON.parse(r.stdout);
    };
    const probe = join(root, "probe.ts");
    writeFileSync(
      probe,
      `import { resolveBaseline, resolveLocalDelivery } from ${JSON.stringify(import.meta.resolve("@caffeine/core/intake-task/repo-config"))}; const {repo,base}=resolveBaseline(process.argv[2]); console.log(JSON.stringify(resolveLocalDelivery(repo,base,{requiredChecks:["unit"]}).settings));`,
    );
    const pin = () => {
      const r = spawnSync(process.execPath, [probe, repo], { encoding: "utf8", env });
      if (r.status !== 0) throw new Error(r.stderr);
      return JSON.parse(r.stdout);
    };
    const oldPin = pin().blueprint ?? structuredClone(defaultBlueprint);
    const proposal = invoke(
      "upgrade",
      "propose",
      "--repo",
      repo,
      "--stage",
      "build",
      "--prompt-file",
      prompt,
      "--output",
      candidate,
    );
    expect(proposal.baseline).toBe(defaultBlueprint.digest);
    const compact = ["--repo", repo, "--policy", policy, "--candidate", candidate];
    const plan = invoke("preview", ...compact, "--json");
    expect(plan).toMatchObject({
      suite: "work",
      cases: 3,
      samplesPerCase: 2,
      trials: 12,
      baseline: proposal.baseline,
      candidate: proposal.candidate,
      autoPromote: true,
      goal: { metric: "tokens", minimumImprovement: 0.1, minimumScore: 90 },
    });
    expect(existsSync(output)).toBe(false);
    expect(existsSync(state)).toBe(false);
    expect(call("preview", ...compact, "--output", output).status).not.toBe(0);
    expect(call("preview", ...compact, "--suite", "other").status).not.toBe(0);
    expect(call("preview", ...compact, "--runner", candidate).status).not.toBe(0);
    expect(call("preview", ...compact, "--scorer", "unapproved").status).not.toBe(0);
    expect(call("preview", ...compact, "--baseline", candidate).status).not.toBe(0);
    expect(call("preview", ...compact, "--samples", "1").status).not.toBe(0);
    expect(existsSync(output)).toBe(false);
    const args = [
      "run",
      "--repo",
      repo,
      "--suite",
      "work",
      "--baseline",
      baseline,
      "--candidate",
      candidate,
      "--policy",
      policy,
      "--output",
      output,
    ];
    const start = () =>
      Bun.spawn([process.execPath, cli, ...args], { env, stdout: "pipe", stderr: "pipe" });
    const attempts = [start(), start()];
    const results = await Promise.all(
      attempts.map(async (child) => ({
        status: await child.exited,
        stdout: await new Response(child.stdout).text(),
        stderr: await new Response(child.stderr).text(),
      })),
    );
    const success = results.filter((r) => r.status === 0);
    expect(success.length).toBeGreaterThanOrEqual(1);
    const result = JSON.parse(success[0]!.stdout);
    expect(result.trials).toBe(12);
    expect(result.upgrade.promoted).toBe(true);
    expect(result.upgrade.active).toBe(proposal.candidate);
    console.log("Fixture matched comparison: " + JSON.stringify(result.upgrade.comparison));
    for (const failed of results.filter((r) => r.status !== 0))
      expect(failed.stderr).toMatch(/concurrently|already exists/);
    const current = spawnSync(process.execPath, [preview, "preview", "--repo", repo, "--json"], {
      encoding: "utf8",
      env,
    });
    expect(current.status).toBe(0);
    expect(JSON.parse(current.stdout).digest).toBe(proposal.candidate);
    expect(pin().blueprint.digest).toBe(proposal.candidate);
    const sibling = join(root, "sibling");
    git("worktree", "add", "--detach", sibling, "HEAD");
    const siblingPreview = spawnSync(
      process.execPath,
      [preview, "preview", "--repo", sibling, "--json"],
      { encoding: "utf8", env },
    );
    expect(siblingPreview.status).toBe(0);
    expect(JSON.parse(siblingPreview.stdout).digest).toBe(proposal.candidate);
    const fresh = join(root, "managed-clone");
    git("clone", "--local", repo, fresh);
    const inspectClone = (slug: string) => {
      git("-C", fresh, "remote", "set-url", "origin", "https://github.com/" + slug + ".git");
      const result = spawnSync(
        process.execPath,
        [preview, "preview", "delivery", "--repo", fresh, "--trigger", "ticket.ready", "--json"],
        { env, encoding: "utf8" },
      );
      expect(result.status).toBe(0);
      return JSON.parse(result.stdout).digest;
    };
    expect(inspectClone("fixture/delivery")).toBe(proposal.candidate);
    expect(inspectClone("fixture/other")).toBe(defaultBlueprint.digest);
    expect(
      createWorkflow({
        blueprint: oldPin,
        checkpoints: ["one"],
        runtime: "paseo",
        target: "local",
        requiredChecks: [],
      }).blueprint.digest,
    ).toBe(defaultBlueprint.digest);
    expect(invoke("upgrade", "status", "--repo", repo).active).toBe(proposal.candidate);
    rmSync(output);
    const recovered = invoke("run", ...compact, "--output", output);
    expect(recovered.reused).toBe(true);
    expect(JSON.parse(readFileSync(output, "utf8")).baseline.digest).toBe(proposal.baseline);
    expect(existsSync(output)).toBe(true);
    expect(invoke(...args).reused).toBe(true);
    const nextPrompt = join(root, "next.txt"),
      nextCandidate = join(root, "next.json"),
      marker = join(root, "started"),
      raceOutput = join(root, "race.json");
    writeFileSync(nextPrompt, "Second improvement.");
    invoke(
      "upgrade",
      "propose",
      "--repo",
      repo,
      "--stage",
      "build",
      "--prompt-file",
      nextPrompt,
      "--output",
      nextCandidate,
    );
    const originalRunner = readFileSync(runner, "utf8");
    writeFileSync(
      runner,
      `#!${process.execPath}\nlet s=''; for await (const c of Bun.stdin.stream()) s+=new TextDecoder().decode(c); const x=JSON.parse(s); await Bun.write(${JSON.stringify(marker)},'started'); await Bun.sleep(50); console.log(JSON.stringify({score:95,defects:0,regressions:0,firstPass:true,freshTokens:x.blueprint.stages.build.prompt.includes('Second improvement')?80:100,durationMs:100}));\n`,
    );
    chmodSync(runner, 0o700);
    const raced = Bun.spawn(
      [
        process.execPath,
        cli,
        "run",
        "--repo",
        repo,
        "--suite",
        "work",
        "--baseline",
        candidate,
        "--candidate",
        nextCandidate,
        "--policy",
        policy,
        "--output",
        raceOutput,
      ],
      { env, stdout: "pipe", stderr: "pipe" },
    );
    for (let i = 0; i < 150 && !existsSync(marker); i++) await Bun.sleep(20);
    expect(existsSync(marker)).toBe(true);
    const rollback = invoke(
      "upgrade",
      "rollback",
      "--repo",
      repo,
      "--version",
      defaultBlueprint.digest,
    );
    expect(rollback.changed).toBe(true);
    expect(
      invoke("upgrade", "rollback", "--repo", repo, "--version", proposal.candidate).changed,
    ).toBe(true);
    expect(await raced.exited).not.toBe(0);
    expect(await new Response(raced.stderr).text()).toContain("changed during trials");
    expect(existsSync(raceOutput)).toBe(false);
    writeFileSync(runner, originalRunner);
    chmodSync(runner, 0o700);
    expect(
      invoke("upgrade", "rollback", "--repo", repo, "--version", defaultBlueprint.digest).changed,
    ).toBe(true);
    expect(
      invoke("upgrade", "rollback", "--repo", repo, "--version", defaultBlueprint.digest).changed,
    ).toBe(false);
    const after = spawnSync(process.execPath, [preview, "preview", "--repo", repo, "--json"], {
      encoding: "utf8",
      env,
    });
    expect(JSON.parse(after.stdout).digest).toBe(defaultBlueprint.digest);
    // A retried completed operation never promotes again after an explicit rollback.
    expect(invoke(...args).reused).toBe(true);
    expect(invoke("upgrade", "status", "--repo", repo).active).toBe(defaultBlueprint.digest);
    const tampered = JSON.parse(readFileSync(output, "utf8"));
    tampered.rows[0].result.score = 0;
    writeFileSync(output, JSON.stringify(tampered));
    expect(call(...args).status).not.toBe(0);
    expect(invoke("upgrade", "status", "--repo", repo).active).toBe(defaultBlueprint.digest);
    const task = join(dir, "tasks/one.yaml");
    writeFileSync(task, "title: changed\nprompt: Fix\nsuccessCriteria: Works\n");
    expect(call(...args).stderr).toContain("stale");
    writeFileSync(task, "title: one\nprompt: Fix\nsuccessCriteria: Works\n");
    const spec = {
      repo,
      runner,
      suite: "work",
      autoPromote: true,
      minSamples: 3,
      goal: { metric: "tokens", minimumImprovement: 0.1, minimumScore: 90 },
    };
    writeFileSync(policy, JSON.stringify(spec));
    const out2 = join(root, "second.json");
    const args2 = [...args.slice(0, -1), out2];
    expect(call(...args2).stderr).toContain("sample count");
    expect(call("preview", ...compact).stderr).toContain("--samples 3");
    expect(invoke("preview", ...compact, "--samples", "3", "--json").trials).toBe(18);
    expect(existsSync(out2)).toBe(false);
    spec.minSamples = 2;
    spec.autoPromote = false;
    writeFileSync(policy, JSON.stringify(spec));
    expect(invoke("run", ...compact, "--output", out2).upgrade.promoted).toBe(false);
    expect(invoke(...args2).reused).toBe(true);
    expect(invoke("upgrade", "status", "--repo", repo).active).toBe(defaultBlueprint.digest);
    const compare = ["upgrade", "compare", ...compact, "--output", out2];
    const adopt = ["upgrade", "adopt", "--repo", repo, "--policy", policy, "--evidence"];
    expect(invoke(...compare)).toMatchObject({
      decision: "ready",
      baseline: proposal.baseline,
      candidate: proposal.candidate,
      reused: true,
    });
    const original = readFileSync(out2);
    const copied = join(root, "copy.json");
    writeFileSync(copied, original);
    expect(call(...adopt, copied).status).not.toBe(0);
    writeFileSync(out2, JSON.stringify(tampered));
    expect(call(...adopt, out2).status).not.toBe(0);
    writeFileSync(out2, original);
    // Invalid UTF-8 must not decode to the same U+FFFD as the recorded evidence.
    const replacement = Buffer.from("\uFFFD", "utf8");
    const offset = original.indexOf(replacement);
    expect(offset).toBeGreaterThanOrEqual(0);
    writeFileSync(
      out2,
      Buffer.concat([
        original.subarray(0, offset),
        Buffer.from([0xff]),
        original.subarray(offset + replacement.length),
      ]),
    );
    expect(call(...adopt, out2).status).not.toBe(0);
    expect(invoke("upgrade", "status", "--repo", repo).active).toBe(proposal.baseline);
    writeFileSync(out2, original);
    writeFileSync(policy, JSON.stringify({ ...spec, goal: { ...spec.goal, minimumScore: 85 } }));
    expect(call(...adopt, out2).status).not.toBe(0);
    writeFileSync(policy, JSON.stringify(spec));
    const pending = join(root, "pending.json");
    expect(invoke("upgrade", "compare", ...compact, "--output", pending)).toMatchObject({
      decision: "ready",
      reused: false,
    });
    expect(invoke(...adopt, out2)).toMatchObject({
      changed: true,
      previous: proposal.baseline,
      active: proposal.candidate,
    });
    expect(invoke(...adopt, out2).changed).toBe(false);
    expect(invoke(...compare).decision).toBe("adopted");
    expect(
      invoke("upgrade", "rollback", "--repo", repo, "--version", proposal.baseline).changed,
    ).toBe(true);
    expect(invoke(...adopt, out2)).toMatchObject({ changed: false, active: proposal.baseline });
    expect(invoke(...compare).decision).toBe("inactive");
    // A different, unused receipt also predates the intervening adoption and rollback.
    expect(call(...adopt, pending).stderr).toContain("fresh comparison");
    expect(invoke("upgrade", "status", "--repo", repo).active).toBe(proposal.baseline);
    spec.autoPromote = true;
    spec.goal.minimumImprovement = 0.3;
    writeFileSync(policy, JSON.stringify(spec));
    const out3 = join(root, "third.json");
    const args3 = [...args.slice(0, -1), out3];
    expect(invoke(...args3).upgrade.promoted).toBe(false);
    expect(call(...adopt, out3).status).not.toBe(0);
    spec.goal.minimumImprovement = 0.1;
    writeFileSync(policy, JSON.stringify(spec));
    writeFileSync(
      runner,
      `#!${process.execPath}\nconsole.log(JSON.stringify({score:50,defects:1,regressions:0,firstPass:false,freshTokens:100,durationMs:100}));\n`,
    );
    chmodSync(runner, 0o700);
    const out4 = join(root, "failure.json");
    const args4 = [...args.slice(0, -1), out4];
    expect(invoke(...args4).upgrade.promoted).toBe(false);
    const generated = join(root, "generated.json");
    invoke(
      "upgrade",
      "propose",
      "--repo",
      repo,
      "--stage",
      "build",
      "--evidence",
      out4,
      "--output",
      generated,
    );
    expect(JSON.parse(readFileSync(generated, "utf8")).stages.build.prompt).toContain(
      "failure cases (one, two, three)",
    );
    expect(invoke("upgrade", "status", "--repo", repo).active).toBe(defaultBlueprint.digest);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 30000);

test("committed custom graphs accept only policy-approved committed workers and reject a stale origin", async () => {
  const { resolveBlueprint } = await import("@caffeine/core/workflow/blueprint");
  const root = mkdtempSync(join(tmpdir(), "caffeine-upgrade-workers-"));
  try {
    const repo = join(root, "repo"),
      state = join(root, "state"),
      dir = join(repo, ".caffeine"),
      bench = join(dir, "benchmarks/work");
    mkdirSync(join(bench, "tasks"), { recursive: true });
    const tools = join(root, "bin");
    runtimeTools(tools, ["paseo"]);
    const env = {
      PATH: `${tools}:${process.env.PATH}`,
      XDG_STATE_HOME: state,
      HOME: root,
      GIT_CONFIG_NOSYSTEM: "1",
    };
    const git = (...args: string[]) => {
      const r = spawnSync("git", ["-C", repo, ...args], { encoding: "utf8", env });
      expect(r.status).toBe(0);
      return r.stdout.trim();
    };
    git("init", "-q");
    const raw = Object.fromEntries(
      Object.entries(defaultBlueprint.stages).map(([id, s]) => [
        id,
        {
          worker: s.worker,
          displayName: s.label,
          prompt: id === "build" ? "Custom build." : s.prompt,
          to: Object.entries(s.next).map(([when, stage]) => ({ when, stage })),
          "x-caffeine": { action: s.action },
        },
      ]),
    );
    const graph = {
      worker: "coordinator-long",
      start: { to: defaultBlueprint.start },
      stages: raw,
    };
    const factory = () =>
      `schemaVersion: "0.1"\nname: Fixture\nrepositories: []\nworkerDefaults: {model: auto}\nblueprint: ${JSON.stringify(graph)}\n`;
    writeFileSync(join(dir, "factory.yaml"), factory());
    for (const id of ["coordinator-long", "plan", "build", "build-mechanical", "review"]) {
      mkdirSync(join(dir, "workers", id), { recursive: true });
      writeFileSync(
        join(dir, "workers", id, "worker.md"),
        id === "coordinator-long" ? "---\nworkerRole: foreman\n---\n" : "---\n---\n",
      );
    }
    mkdirSync(join(dir, "scorers/quality"), { recursive: true });
    writeFileSync(
      join(dir, "scorers/quality/scorer.md"),
      "---\nname: Quality\nscopeMode: task\nlabels:\n  - value: pass\n    score: 0.95\n  - value: fail\n    score: 0\npassingScore: 0.9\n---\nCheck the task.\n",
    );
    writeFileSync(
      join(bench, "suite.yaml"),
      "name: Work\nscopeMode: task\ntasks: [one, two, three]\n",
    );
    for (const id of ["one", "two", "three"])
      writeFileSync(
        join(bench, "tasks", id + ".yaml"),
        `title: ${id}\nprompt: Fix\nsuccessCriteria: Works\n`,
      );
    git("add", ".caffeine");
    git(
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.invalid",
      "commit",
      "-qm",
      "factory",
    );
    const workers = ["coordinator-long", "plan", "build", "build-mechanical", "review"];
    const base = resolveBlueprint(graph, [], workers),
      change = structuredClone(graph);
    change.stages.build!.worker = "build-mechanical";
    const candidate = resolveBlueprint(change, [], workers);
    const runner = join(root, "runner"),
      policy = join(root, "policy.json"),
      baseline = join(root, "base.json"),
      candidateFile = join(root, "candidate.json"),
      output = join(root, "out.json");
    writeFileSync(baseline, JSON.stringify(base));
    writeFileSync(candidateFile, JSON.stringify(candidate));
    writeFileSync(
      runner,
      `#!${process.execPath}\nlet s=''; for await (const c of Bun.stdin.stream()) s+=new TextDecoder().decode(c); const x=JSON.parse(s); console.log(JSON.stringify({judgment:'LABEL: pass\\nREASON: Verified.',defects:0,regressions:0,firstPass:true,freshTokens:x.blueprint.stages.build.worker==='build-mechanical'?80:100,durationMs:100}));\n`,
    );
    chmodSync(runner, 0o700);
    const spec = {
      repo,
      runner,
      suite: "work",
      scorer: "quality",
      autoPromote: true,
      minSamples: 2,
      goal: { metric: "tokens", minimumImprovement: 0.1, minimumScore: 90 },
      approvedWorkers: {} as Record<string, string[]>,
    };
    writeFileSync(policy, JSON.stringify(spec), { mode: 0o600 });
    const cli = import.meta.resolveSync("@caffeine/cli/bench-main"),
      preview = import.meta.resolveSync("@caffeine/cli/blueprint-main");
    const args = [
      "run",
      "--repo",
      repo,
      "--suite",
      "work",
      "--baseline",
      baseline,
      "--candidate",
      candidateFile,
      "--policy",
      policy,
      "--output",
      output,
    ];
    const call = (...a: string[]) =>
      spawnSync(process.execPath, [cli, ...a], { env, encoding: "utf8" });
    expect(call(...args).stderr).toContain("protected graph");
    expect(existsSync(output)).toBe(false);
    const missingGraph = structuredClone(graph);
    missingGraph.stages.plan!.worker = "plan-specialist";
    const missingWorker = resolveBlueprint(missingGraph, [], [...workers, "plan-specialist"]);
    writeFileSync(candidateFile, JSON.stringify(missingWorker));
    spec.approvedWorkers = { plan: ["plan-specialist"] };
    writeFileSync(policy, JSON.stringify(spec));
    expect(call(...args).stderr).toContain("must be committed");
    expect(existsSync(output)).toBe(false);
    writeFileSync(candidateFile, JSON.stringify(candidate));
    spec.approvedWorkers = { build: ["build-mechanical"] };
    writeFileSync(policy, JSON.stringify(spec));
    const piTask = join(root, "pi-task.json");
    for (const runtime of ["orca", "herdr"]) {
      writeFileSync(piTask, JSON.stringify({ runtime, requiredChecks: [] }));
      expect(call(...args, "--task", piTask).stderr).toMatch(/worker upgrade requires Paseo/);
      expect(existsSync(output)).toBe(false);
    }
    // A pinned old base cannot authorize adoption after the project HEAD changes.
    spec.autoPromote = false;
    writeFileSync(policy, JSON.stringify(spec));
    const oldBase = git("rev-parse", "HEAD");
    const staleOutput = join(root, "stale-base.json");
    const compare = call(
      "upgrade",
      "compare",
      ...args.slice(1, -1),
      staleOutput,
      "--base",
      oldBase,
    );
    expect(compare.status).toBe(0);
    expect(JSON.parse(compare.stdout).decision).toBe("ready");
    graph.stages.build!.prompt = "Changed committed rule.";
    writeFileSync(join(dir, "factory.yaml"), factory());
    git("add", ".caffeine/factory.yaml");
    git(
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.invalid",
      "commit",
      "-qm",
      "change baseline",
    );
    const staleAdoption = call(
      "upgrade",
      "adopt",
      "--repo",
      repo,
      "--policy",
      policy,
      "--evidence",
      staleOutput,
      "--base",
      oldBase,
    );
    expect(staleAdoption.status).not.toBe(0);
    const unchanged = call("upgrade", "status", "--repo", repo);
    expect(unchanged.status).toBe(0);
    expect(JSON.parse(unchanged.stdout).active).not.toBe(candidate.digest);
    spec.autoPromote = true;
    writeFileSync(policy, JSON.stringify(spec));
    const historicalPreview = call("preview", ...args.slice(1, -2), "--base", oldBase, "--json");
    expect(existsSync(output)).toBe(false);
    const afterPreview = call("upgrade", "status", "--repo", repo);
    expect(afterPreview.status).toBe(0);
    expect(JSON.parse(afterPreview.stdout).active).toBe(JSON.parse(unchanged.stdout).active);
    const staleRun = call(...args.slice(0, -1), join(root, "stale-run.json"), "--base", oldBase);
    expect(staleRun.status).not.toBe(0);
    expect(staleRun.stderr).toContain("current HEAD");
    const afterRun = call("upgrade", "status", "--repo", repo);
    expect(afterRun.status).toBe(0);
    expect(JSON.parse(afterRun.stdout).active).toBe(JSON.parse(unchanged.stdout).active);
    expect(historicalPreview.status).toBe(0);
    expect(JSON.parse(historicalPreview.stdout)).toMatchObject({
      baseline: base.digest,
      candidate: candidate.digest,
      autoPromote: true,
    });
    graph.stages.build!.prompt = "Custom build.";
    writeFileSync(join(dir, "factory.yaml"), factory());
    git("add", ".caffeine/factory.yaml");
    git(
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.invalid",
      "commit",
      "-qm",
      "restore baseline",
    );
    spec.autoPromote = true;
    writeFileSync(policy, JSON.stringify(spec));
    const good = call(...args);
    expect(good.status).toBe(0);
    expect(JSON.parse(good.stdout).upgrade.promoted).toBe(true);
    const visible = spawnSync(process.execPath, [preview, "preview", "--repo", repo, "--json"], {
      env,
      encoding: "utf8",
    });
    expect(visible.status).toBe(0);
    expect(JSON.parse(visible.stdout).stages.build.worker).toBe("build-mechanical");
    const piPreview = spawnSync(
      process.execPath,
      [preview, "preview", "--repo", repo, "--task", piTask, "--json"],
      { env, encoding: "utf8" },
    );
    expect(piPreview.status).not.toBe(0);
    expect(piPreview.stderr).toMatch(/worker upgrade requires Paseo/);
    graph.stages.build!.prompt = "Changed committed rule.";
    writeFileSync(join(dir, "factory.yaml"), factory());
    git("add", ".caffeine/factory.yaml");
    git(
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.invalid",
      "commit",
      "-qm",
      "change origin",
    );
    const stale = spawnSync(process.execPath, [preview, "preview", "--repo", repo, "--json"], {
      env,
      encoding: "utf8",
    });
    expect(stale.status).not.toBe(0);
    expect(stale.stderr).toContain("stale");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 30000);
