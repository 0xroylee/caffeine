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
import { defaultBlueprint, resolveBlueprint } from "../../packages/core/src/workflow/blueprint.ts";
import { compareTrials, previewTrials, runTrials } from "../../packages/core/src/bench/trials.ts";

test("matched local trials reject stale, missing and regressed evidence; retry after failure is safe", () => {
  const root = mkdtempSync(join(tmpdir(), "caffeine-trial-test-"));
  try {
    const repo = join(root, "repo"),
      dir = join(repo, ".caffeine/benchmarks/example");
    mkdirSync(join(dir, "tasks"), { recursive: true });
    writeFileSync(
      join(dir, "suite.yaml"),
      "name: Example\nscopeMode: task\ntasks: [one, two, three]\n",
    );
    for (const id of ["one", "two", "three"])
      writeFileSync(
        join(dir, "tasks", id + ".yaml"),
        `title: ${id}\nprompt: Fix\nsuccessCriteria: Works\n`,
      );
    const stages = Object.fromEntries(
      Object.entries(defaultBlueprint.stages).map(([id, s]) => [
        id,
        {
          worker: s.worker,
          displayName: s.label,
          prompt: s.prompt + (id === "build" ? " Check evidence." : ""),
          to: Object.entries(s.next).map(([when, stage]) => ({ when, stage })),
          "x-caffeine": { action: s.action },
        },
      ]),
    );
    const candidate = resolveBlueprint(
      { worker: "coordinator-long", start: { to: defaultBlueprint.start }, stages },
      [],
      ["coordinator-long", "plan", "build", "review"],
    );
    const baseFile = join(root, "base.json"),
      candidateFile = join(root, "candidate.json"),
      runner = join(root, "runner"),
      output = join(root, "evidence.json");
    writeFileSync(
      baseFile,
      JSON.stringify({
        ...defaultBlueprint,
        selection: { name: "delivery", trigger: "schedule" },
        schedule: { expression: "* * * * *", timezone: "UTC", due: true },
      }),
    );
    writeFileSync(candidateFile, JSON.stringify(candidate));
    const failing = `#!/bin/sh\nexit 1\n`;
    const passing = `#!${process.execPath}\nlet s=''; for await (const c of Bun.stdin.stream()) s+=new TextDecoder().decode(c); const x=JSON.parse(s); console.log(JSON.stringify({score: 90, defects:0, regressions:0, firstPass:true, freshTokens:x.blueprint.stages.build.prompt.includes('Check evidence.')?80:100, durationMs:100}));\n`;
    writeFileSync(runner, failing);
    chmodSync(runner, 0o700);
    const opts = {
      repo,
      suite: "example",
      baseline: baseFile,
      candidate: candidateFile,
      runner,
      output,
      samples: 2,
    };
    // A scheduled preview is an ordinary graph for benchmarking. The runner
    // deliberately fails if preview attempts to execute it.
    expect(previewTrials(opts)).toMatchObject({
      suite: "example",
      trials: 12,
      baseline: defaultBlueprint.digest,
      candidate: candidate.digest,
      autoPromote: false,
      scorer: null,
    });
    expect(existsSync(output)).toBe(false);
    const invalid = join(root, "invalid.json");
    writeFileSync(invalid, JSON.stringify({ ...defaultBlueprint, unrecognized: true }));
    expect(() => previewTrials({ ...opts, baseline: invalid })).toThrow("unsupported");
    expect(() => runTrials(opts)).toThrow("runner failed");
    expect(existsSync(output)).toBe(false);
    writeFileSync(runner, passing);
    chmodSync(runner, 0o700);
    // A policy decision already pinned both inputs. Replacing a path must not
    // change the graph executed or the version attributed to the trial.
    const pinned = join(root, "pinned.json");
    writeFileSync(candidateFile, JSON.stringify(defaultBlueprint));
    runTrials({ ...opts, output: pinned }, undefined, { baseline: defaultBlueprint, candidate });
    const proof = JSON.parse(readFileSync(pinned, "utf8"));
    expect(proof.candidate.digest).toBe(candidate.digest);
    expect(compareTrials(pinned, repo, runner).candidate.freshTokens).toBe(80);
    writeFileSync(candidateFile, JSON.stringify(candidate));
    const cli = join(import.meta.dir, "../../apps/cli/src/bench-main.ts");
    const run = spawnSync(
      process.execPath,
      [
        cli,
        "run",
        "--repo",
        repo,
        "--suite",
        "example",
        "--baseline",
        baseFile,
        "--candidate",
        candidateFile,
        "--runner",
        runner,
        "--output",
        output,
      ],
      { encoding: "utf8" },
    );
    expect(run.status).toBe(0);
    expect(JSON.parse(run.stdout).trials).toBe(12);
    const compared = spawnSync(
      process.execPath,
      [cli, "compare", "--repo", repo, "--runner", runner, "--evidence", output],
      { encoding: "utf8" },
    );
    expect(compared.status).toBe(0);
    expect(JSON.parse(compared.stdout).eligible).toBe(true);
    expect(compareTrials(output, repo, runner)).toMatchObject({
      eligible: true,
      cases: 3,
      samplesPerCase: 2,
      baseline: { freshTokens: 100 },
      candidate: { freshTokens: 80 },
    });
    expect(() => runTrials(opts)).toThrow("already exists");
    const evidence = JSON.parse(readFileSync(output, "utf8"));
    const bad = join(root, "bad.json");
    evidence.rows[1].result.score = 1;
    writeFileSync(bad, JSON.stringify(evidence));
    expect(() => compareTrials(bad, repo, runner)).toThrow("regression");
    evidence.rows[1] = structuredClone(evidence.rows[0]);
    writeFileSync(bad, JSON.stringify(evidence));
    expect(() => compareTrials(bad, repo, runner)).toThrow("duplicate");
    evidence.rows.pop();
    writeFileSync(bad, JSON.stringify(evidence));
    expect(() => compareTrials(bad, repo, runner)).toThrow("Missing");
    const scorerDir = join(repo, ".caffeine/scorers/quality");
    mkdirSync(scorerDir, { recursive: true });
    const scorerFile = join(scorerDir, "scorer.md");
    writeFileSync(
      scorerFile,
      "---\nname: Quality\nscopeMode: task\nlabels:\n  - value: pass\n    score: 1\n  - value: fail\n    score: 0\npassingScore: 1\n---\nCheck the task.\n",
    );
    const scoredRunner = join(root, "scored-runner");
    writeFileSync(
      scoredRunner,
      `#!${process.execPath}\nlet s=''; for await (const c of Bun.stdin.stream()) s+=new TextDecoder().decode(c); const x=JSON.parse(s); if (!x.scorer.body.includes('Check the task')) process.exit(1); console.log(JSON.stringify({judgment:'LABEL: pass\\nREASON: Verified.',defects:0,regressions:0,firstPass:true,freshTokens:x.blueprint.stages.build.prompt.includes('Check evidence.')?80:100,durationMs:100}));\n`,
    );
    chmodSync(scoredRunner, 0o700);
    const scored = join(root, "scored.json");
    runTrials({ ...opts, runner: scoredRunner, scorer: "quality", output: scored });
    expect(compareTrials(scored, repo, scoredRunner).candidate.score).toBe(100);
    const manipulated = JSON.parse(readFileSync(scored, "utf8"));
    manipulated.rows[0].result.score = 20;
    writeFileSync(bad, JSON.stringify(manipulated));
    expect(() => compareTrials(bad, repo, scoredRunner)).toThrow("Scorer evidence");
    writeFileSync(scorerFile, readFileSync(scorerFile, "utf8") + "More rubric.\n");
    expect(() => compareTrials(scored, repo, scoredRunner)).toThrow("stale");
    writeFileSync(
      join(dir, "tasks/one.yaml"),
      "title: changed\nprompt: Fix\nsuccessCriteria: Works\n",
    );
    expect(() => compareTrials(output, repo, runner)).toThrow("stale");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
