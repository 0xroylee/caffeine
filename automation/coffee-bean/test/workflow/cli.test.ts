import { test, expect } from "bun:test";
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "../../../..");
const bean = join(root, "scripts/bean");
const intake = join(root, "skills/intake-task/scripts");
test("Paseo coordinator CLI follows the same committed QA blueprint as Herdr across restarts", () => {
  const scratch = mkdtempSync(join(tmpdir(), "paseo-blueprint-"));
  try {
    const repo = join(scratch, "project"),
      factory = join(repo, ".coffee-bean"),
      run = join(scratch, "run");
    const pin = join(scratch, "required-checks.json"),
      task = join(scratch, "task.json");
    function json(path: string, value: unknown) {
      writeFileSync(path, JSON.stringify(value));
      return path;
    }
    for (const role of ["coordinator-long", "build", "plan", "review"]) {
      const path = join(factory, "workers", role);
      mkdirSync(path, { recursive: true });
      writeFileSync(
        join(path, "worker.md"),
        "---\n" + (role === "coordinator-long" ? "workerRole: foreman\n" : "") + "---\n",
      );
    }
    const factoryFile = join(factory, "factory.yaml");
    copyFileSync(join(import.meta.dirname, "../workers/qa-factory.yaml"), factoryFile);
    const git = (...args: string[]) =>
      execFileSync(
        "git",
        [
          "-C",
          repo,
          "-c",
          "user.name=Bean",
          "-c",
          "user.email=bean@example.invalid",
          "-c",
          "commit.gpgsign=false",
          "-c",
          "core.hooksPath=/dev/null",
          ...args,
        ],
        { encoding: "utf8" },
      ).trim();
    git("init", "--quiet", "--template=");
    git("add", ".coffee-bean");
    git("commit", "-qm", "Project baseline");
    const baseline = git("rev-parse", "HEAD");
    json(task, { runtime: "paseo", requiredChecks: [] });
    const invoke = (...args: string[]) =>
      JSON.parse(execFileSync(bean, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }));
    const preview = invoke("blueprint", "preview", "--repo", repo, "--task", task, "--json");
    execFileSync("node", [
      join(intake, "repo-config.mjs"),
      "--repo",
      repo,
      "--base",
      baseline,
      "--task",
      task,
      "--out",
      pin,
    ]);
    const workflow = (command: string, ...extra: string[]) => [
      "workflow",
      "paseo",
      command,
      "--run",
      run,
      "--settings",
      pin,
      ...extra,
    ];
    let flow = invoke(
      ...workflow("init", "--checkpoints", json(join(scratch, "ids.json"), ["CP1", "CP2"])),
    );
    expect(flow.blueprint).toEqual(preview);
    const send = (outcome: string, extra: Record<string, unknown> = {}) => {
      const decision = {
        stage: flow.stage,
        round: flow.round,
        checkpoint: flow.checkpoints[flow.index],
        outcome,
        ...extra,
      };
      flow = invoke(
        ...workflow("advance", "--decision", json(join(scratch, "decision.json"), decision)),
      );
    };
    send("pass");
    for (const checkpoint of ["CP1", "CP2"]) {
      expect(flow.stage).toBe("implement");
      writeFileSync(join(repo, "hello.txt"), checkpoint === "CP1" ? "hello\n" : "hello!\n");
      git("add", "hello.txt");
      const tree = git("write-tree");
      send("pass", { tree });
      send("pass", { tree, receipts: [] });
      expect(invoke(...workflow("current")).stage.check).toBe("greeting");
      const receipt = {
        required_check: "greeting",
        baseline_commit: baseline,
        candidate_tree: tree,
        status: "PASS",
      };
      const bad = json(join(scratch, "stale.json"), {
        stage: flow.stage,
        checkpoint,
        round: 1,
        outcome: "pass",
        tree,
        receipts: [{ ...receipt, candidate_tree: "0".repeat(40) }],
      });
      expect(spawnSync(bean, workflow("advance", "--decision", bad)).status).not.toBe(0);
      expect(readFileSync(join(repo, "hello.txt"), "utf8").startsWith("hello")).toBe(true);
      const receipts = [receipt];
      send("pass", { tree, receipts });
      const attempt = "review-" + checkpoint;
      const reviewPlan = {
        checkpoint,
        round: 1,
        baseline_commit: baseline,
        tree,
        implementerRunId: "builder",
        assignments: [
          {
            reviewerRunId: "reader",
            mode: "required",
            attempt,
            scopes: [
              { id: "correctness", focus: "Acceptance" },
              { id: "formatting", focus: "Check whitespace" },
            ],
          },
        ],
      };
      const report = [
        "Review-assignment: " + checkpoint + " 1 reader required",
        "Review-attempt: " + attempt,
        "Review-scopes: correctness,formatting",
        "Reviewed-tree: " + tree,
        "VERDICT: PASS",
      ].join("\n");
      send("pass", { tree, receipts, reviewPlan, review: JSON.stringify({ [attempt]: report }) });
      if (checkpoint === "CP2") {
        expect(flow.stage).toBe("complete");
        send("pass", { tree });
      }
    }
    expect(flow.stage).toBe("end");
    expect(flow.history.filter((x: { stage: string }) => x.stage === "quality")).toHaveLength(2);
    expect(invoke(...workflow("current")).flow).toEqual(flow);
    const board = execFileSync(bean, ["board", "--run", run, "--view", "blueprint", "--snapshot"], {
      encoding: "utf8",
    });
    expect(board).toContain("Greeting QA");
    expect(board).toContain("Completed");
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}, 30000);
