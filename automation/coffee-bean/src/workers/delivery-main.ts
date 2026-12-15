import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve, sep } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";
import { gitEnv, resolveBaseline, resolveLocalConfig } from "../intake-task/repo-config.ts";
import {
  advance,
  correct,
  folder,
  recordProgress,
  recoverReview,
  type Delivery,
} from "./delivery.ts";
import { assertFrozen, baselineTree, validateChecks } from "./delivery-git.ts";
import { jobStatePath, localProfile, Refused } from "./runtime.ts";
import { openJobs } from "./store.ts";
import { buildGuidance, planningGuidance } from "../workflow/blueprint.ts";
import { createWorkflow, saveWorkflow, validateWorkflow } from "../workflow/engine.ts";
import { recordDelivery } from "../performance/collect.ts";

const usage = `Usage: bean delivery start --run NEW_DIR --repo DIR --brief FILE --task FILE --checks FILE
         --implementer-pane w1:p1 --reviewer-pane w2:p1 [--reviewer-pane w3:p1]
       bean delivery resume|status --run DIR
       bean delivery correct --run DIR --brief FILE
Options: --json, --wait-ms N (default 30000, zero advances one step)
         --checkpoints FILE (JSON array of goals), --max-attempts N (default 20 per checkpoint)
Local Herdr only. Select herdr in the task or repository. --checks supplies trusted
command arrays keyed by required check ID. Start from a clean checkout and use
a new external run directory. A pass leaves an unstaged diff for local use.`;

function brief(path: string) {
  const text = readFileSync(path, "utf8").trim();
  if (!text || Buffer.byteLength(text) > 8000) throw new Refused("Supply a brief of 1–8000 bytes.");
  return text;
}
function start(run: string, options: Record<string, string>, reviewerPanes: string[]): Delivery {
  const { repo, base } = resolveBaseline(options.repo!);
  const settings = resolveLocalConfig(repo, base, JSON.parse(readFileSync(options.task!, "utf8")));
  if (settings.runtime !== "herdr")
    throw new Refused(
      "Select Herdr explicitly for local Pi delivery. Paseo uses the existing delivery workflow.",
    );
  const policy = settings.workflow_policy;
  if (policy?.checkpoints?.strategy === "explicit" && !options.checkpoints)
    throw new Refused("This project requires --checkpoints FILE.");
  if (reviewerPanes.length > (policy?.review?.maxReviewers ?? 3))
    throw new Refused("Too many reviewer panes for the pinned review policy.");
  const profile = localProfile();
  const panes = { implementer: options["implementer-pane"]!, reviewer: reviewerPanes[0]! };
  if (
    reviewerPanes.length < 1 ||
    reviewerPanes.length > 3 ||
    new Set([panes.implementer, ...reviewerPanes]).size !== reviewerPanes.length + 1 ||
    ![panes.implementer, ...reviewerPanes].every((x) => /^w[1-9]\d*:p[1-9]\d*$/.test(x))
  )
    throw new Refused("Use distinct Herdr panes for the implementer and one to three reviewers.");
  const checks = JSON.parse(readFileSync(options.checks!, "utf8"));
  validateChecks(settings.required_checks, checks);
  const outside = (path: string) => path !== repo && !path.startsWith(repo + sep);
  if (
    !outside(run) ||
    !outside(realpathSync(options.checks!)) ||
    !outside(realpathSync(jobStatePath()))
  )
    throw new Refused(
      "Keep run evidence, trusted check commands and worker state outside the checkout.",
    );
  const task = brief(options.brief!);
  const goals: unknown = options.checkpoints
    ? JSON.parse(readFileSync(options.checkpoints, "utf8"))
    : [task];
  if (
    !Array.isArray(goals) ||
    goals.length < 1 ||
    goals.length > 100 ||
    goals.some((g) => typeof g !== "string" || !g.trim() || Buffer.byteLength(g) > 8000)
  )
    throw new Refused(
      "Checkpoints must be a JSON array of 1–100 nonempty goals of at most 8000 bytes each.",
    );
  const maxAttempts = Number(options["max-attempts"] ?? policy?.recovery?.maxAttempts ?? 20);
  if (policy?.recovery?.maxAttempts !== undefined && maxAttempts > policy.recovery.maxAttempts)
    throw new Refused("The local attempt budget cannot exceed the confirmed maximum.");
  if (!Number.isSafeInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 1000)
    throw new Refused("--max-attempts must be an integer from 1 to 1000.");
  const workflow = createWorkflow({
    blueprint: settings.blueprint,
    policy: { ...policy, recovery: { ...policy?.recovery, maxAttempts } },
    checkpoints: goals.map((_, index) => "CP" + (index + 1)),
    runtime: "herdr",
    target: "local",
    requiredChecks: settings.required_checks,
  });
  if (
    execFileSync(
      "git",
      ["-C", repo, "status", "--porcelain", "--untracked-files=all", "--ignore-submodules=none"],
      { env: gitEnv() },
    ).length
  )
    throw new Refused(
      "Start from a clean checkout. Preserve existing edits in their own worktree.",
    );
  mkdirSync(run, { mode: 0o700 });
  writeFileSync(join(run, "required-checks.json"), JSON.stringify(settings, null, 2) + "\n", {
    mode: 0o600,
  });
  return {
    id: randomUUID(),
    performanceStartedAt: Date.now(),
    repo,
    baseline: base,
    inputTree: baselineTree(repo, base),
    run,
    settings,
    profile,
    panes,
    reviewerPanes,
    goals,
    workflow,
    maxAttempts,
    attempts: 1,
    checks,
    brief: task,
    planningGuidance,
    buildGuidance,
    round: 1,
    phase: "preflight",
    receipts: [],
  };
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      run: { type: "string" },
      repo: { type: "string" },
      brief: { type: "string" },
      task: { type: "string" },
      checks: { type: "string" },
      "implementer-pane": { type: "string" },
      "reviewer-pane": { type: "string", multiple: true },
      checkpoints: { type: "string" },
      "max-attempts": { type: "string" },
      "wait-ms": { type: "string" },
      json: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
  });
  if (values.help || process.argv.length === 2) {
    console.log(usage);
    return;
  }
  const [cmd] = positionals;
  const args = ["repo", "brief", "task", "checks", "implementer-pane"];
  const options = values as Record<string, string>;
  const reviewerPanes = values["reviewer-pane"] ?? [];
  const wait = Number(values["wait-ms"] ?? 30000);
  if (
    !cmd ||
    positionals.length !== 1 ||
    !["start", "resume", "status", "correct"].includes(cmd) ||
    !values.run ||
    (cmd === "start"
      ? reviewerPanes.length === 0
      : reviewerPanes.length !== 0 ||
        values.checkpoints !== undefined ||
        values["max-attempts"] !== undefined) ||
    !Number.isSafeInteger(wait) ||
    wait < 0 ||
    args.some((k) =>
      cmd === "start" || (cmd === "correct" && k === "brief")
        ? !options[k]
        : options[k] !== undefined,
    )
  )
    throw new Refused(usage);
  const path = resolve(values.run);
  const run =
    cmd === "start" ? join(realpathSync(dirname(path)), basename(path)) : realpathSync(path);
  // Resume trusts only this user's private controller state, never check commands from exported evidence.
  const root = jobStatePath();
  if (cmd === "start") openJobs(root).close();
  const file = join(root, "delivery-" + createHash("sha256").update(run).digest("hex") + ".sqlite");
  const initial = cmd === "start" ? start(run, options, reviewerPanes) : undefined;
  if (initial) writeFileSync(file, "", { flag: "wx", mode: 0o600 });
  else if (!existsSync(file)) throw new Refused("No local delivery record for this run.");
  const db = new DatabaseSync(file, { readOnly: cmd === "status", timeout: 1000 });
  const deadline = Date.now() + wait;
  try {
    if (initial) {
      db.exec("CREATE TABLE delivery (data TEXT NOT NULL)");
      db.prepare("INSERT INTO delivery VALUES (?)").run(JSON.stringify(initial));
      recordProgress(initial);
      if (initial.workflow) saveWorkflow(run, initial.workflow);
    }
    let correction = cmd === "correct" ? brief(values.brief!) : undefined;
    for (;;) {
      if (cmd !== "status") db.exec("BEGIN IMMEDIATE");
      const raw = db.prepare("SELECT data FROM delivery").get()?.data;
      if (typeof raw !== "string") throw new Refused("Missing local delivery record.");
      const s: Delivery = JSON.parse(raw);
      if (s.workflow) validateWorkflow(s.workflow);
      if (s.run !== run) throw new Refused("Run directory changed.");
      if (s.tree && (cmd === "status" || s.result)) assertFrozen(s, s.tree);
      if (cmd !== "status") {
        if (correction) {
          correct(s, correction);
          correction = undefined;
        } else if (cmd === "resume" && s.plan && s.result?.verdict === "INSUFFICIENT_EVIDENCE") {
          recoverReview(s);
        } else if (!s.result) await advance(s);
        const next = JSON.stringify(s);
        if (next !== raw) {
          db.prepare("UPDATE delivery SET data=?").run(next);
          recordProgress(s);
        }
        db.exec("COMMIT");
        const previous: Delivery = JSON.parse(raw);
        const usage = (checkpoint?: string) => {
          const rows = s.buildUsage?.filter((x) => !checkpoint || x.checkpoint === checkpoint);
          if (
            !rows?.length ||
            rows.some((x) => x.freshTokens === undefined || x.cacheRead === undefined)
          )
            return {};
          return {
            freshTokens: rows.reduce((n, x) => n + x.freshTokens!, 0),
            cacheRead: rows.reduce((n, x) => n + x.cacheRead!, 0),
          };
        };
        const added = s.workflow?.history.slice(previous.workflow?.history.length ?? 0) ?? [];
        for (const event of added) {
          const action = s.workflow!.blueprint.stages[event.stage]!.action;
          if (
            (action === "review" && event.outcome !== "missing") ||
            ((action === "checks" || action === "qa" || action === "fix") &&
              event.outcome === "fail")
          ) {
            const history = s.workflow!.history.filter((e) => e.checkpoint === event.checkpoint);
            const failures = history.filter((e) => e.outcome === "fail").length;
            recordDelivery({
              identity: s.id + ":" + event.checkpoint,
              revision: s.workflow!.history.length,
              ...usage(event.checkpoint),
              effort: "off",
              runtime: "herdr",
              category: "checkpoint",
              status: event.outcome === "pass" ? "passed" : "failed",
              retries: Math.max(
                0,
                history.filter((e) =>
                  ["build", "fix"].includes(s.workflow!.blueprint.stages[e.stage]!.action),
                ).length - 1,
              ),
              defects: failures,
              ...s.performanceModel,
            });
          }
        }
        if (s.result && JSON.stringify(s.result) !== JSON.stringify(previous.result)) {
          const status =
            s.result.verdict === "PASS"
              ? "passed"
              : s.result.verdict === "NEEDS_CHANGES"
                ? "failed"
                : "pending";
          const history = s.workflow?.history ?? [];
          const builds = history.filter((e) =>
            ["build", "fix"].includes(s.workflow!.blueprint.stages[e.stage]!.action),
          );
          const checkpointsBuilt = new Set(builds.map((e) => e.checkpoint)).size;
          recordDelivery({
            identity: s.id,
            revision: s.workflow?.history.length ?? s.round,
            ...usage(),
            effort: "off",
            runtime: "herdr",
            category: "run",
            status,
            retries: s.workflow
              ? Math.max(0, builds.length - checkpointsBuilt)
              : Math.max(0, (s.attempts ?? s.round) - 1),
            ...(s.workflow ? { defects: history.filter((e) => e.outcome === "fail").length } : {}),
            ...(s.performanceStartedAt
              ? { durationMs: Math.max(0, Date.now() - s.performanceStartedAt) }
              : {}),
            ...s.performanceModel,
          });
        }
        if (s.workflow) saveWorkflow(run, s.workflow);
        if (!s.result && Date.now() < deadline) {
          if (next === raw) await delay(400);
          continue;
        }
      }
      const summary = {
        runtime: "herdr",
        run,
        id: s.id,
        phase: s.phase,
        round: s.round,
        implementer: s.implementer,
        reviewer: s.reviewer,
        reviewers: s.reviewers,
        workflow: s.workflow,
        baseline: s.baseline,
        tree: s.tree,
        evidence: folder(s),
        ...s.result,
      };
      console.log(
        values.json
          ? JSON.stringify(summary)
          : [s.result?.verdict ?? s.phase, s.result?.reason, "Evidence: " + folder(s)]
              .filter(Boolean)
              .join("\n"),
      );
      process.exitCode =
        s.result?.verdict === "PASS" ? 0 : s.result?.verdict === "NEEDS_CHANGES" ? 1 : 2;
      return;
    }
  } finally {
    db.close();
  }
}
try {
  await main();
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  if (process.argv.includes("--json")) console.log(JSON.stringify({ error: message }));
  else console.error(message);
  process.exitCode = 3;
}
