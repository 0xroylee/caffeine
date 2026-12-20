import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve, sep } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";
import { chooseBlueprint, gitEnv, resolveBaseline, resolveLocalDelivery } from "@caffeine/core/intake-task/repo-config";
import {
  advance,
  correct,
  folder,
  recordProgress,
  recoverReview,
  type Delivery,
} from "@caffeine/delivery/delivery";
import { assertFrozen, baselineTree, validateChecks } from "@caffeine/delivery/delivery-git";
import { jobStatePath, localProfile, Refused, workerSettings } from "@caffeine/core/jobs/runtime";
import { correctionLimit, localDeliveryPath, nativeDeliveryEnded } from "@caffeine/core/jobs/local-delivery-state";
import { advancePublication, readPrHandoff, type HostPublisher } from "@caffeine/delivery/host-publication";
import { packageRoot } from "@caffeine/core/shared/paths";
import { deliveryHosts, finishNativeDelivery } from "@caffeine/delivery/jobs";
import { claimNativeRun, hostRoutePin, nativeRoute, persistHostRoutes, pickHostRoute } from "@caffeine/delivery/native-route";
import { readEvents, selection as routeSelection } from "@caffeine/core/routes/pick";
import { jobsWriterTimeoutMs, openJobs } from "@caffeine/core/jobs/store";
import { buildGuidance, planningGuidance } from "@caffeine/core/workflow/blueprint";
import { trustedRepo } from "@caffeine/core/host/settings";
import { machine } from "./machine-runtime.ts";
import type { NamedBlueprint } from "@caffeine/core/workflow/named-blueprints";
import { checkTarget, runtimeName } from "@caffeine/core/shared/runtime-selection";
import { initPaseo, localPaseoStatus, showPaseo, type Settings } from "@caffeine/delivery/paseo";
import {
  createWorkflow,
  current,
  recovery,
  saveWorkflow,
  stageChecks,
  step,
  validateWorkflow,
  type Workflow,
} from "@caffeine/core/workflow/engine";
import { recordDelivery } from "@caffeine/core/performance/collect";
import { triggeredRun } from "@caffeine/core/workflow/trigger";
import { deliveryPresetName } from "@caffeine/core/workflow/presets";

const usage = `Usage: caffeine delivery start --run NEW_DIR --repo DIR --brief FILE --task FILE
       caffeine blueprint run NAME --run DIR --repo DIR --brief FILE --task FILE [--trigger manual | --schedule CRON]
       caffeine delivery resume|status --run DIR
       caffeine delivery correct --run DIR --brief FILE (local Pi workers)
Options: --json, --runtime NAME, --checkpoints FILE (JSON array of goals), --max-attempts N (default 20)
Start from a clean checkout with an external run directory. Herdr and Orca require --pr-handoff FILE for PR delivery.
Paseo: the coordinator dispatches work and records decisions with caffeine workflow paseo advance.
Herdr: also supply --checks FILE --implementer-pane w1:p1 --reviewer-pane w2:p1.
Orca: set backends.orca.checksFile in workers.yaml or pass --checks FILE.
Orca assigns fresh slots unless you supply both pane options.
Repeat --reviewer-pane for additional reviewers. --wait-ms N defaults to 30000 for Pi workers.`;

function brief(path: string) {
  const text = readFileSync(path, "utf8").trim();
  if (!text || Buffer.byteLength(text) > 8000) throw new Refused("Supply a brief of 1–8000 bytes.");
  return text;
}
async function loadHostPublisher(): Promise<HostPublisher> {
  const root = packageRoot(import.meta.url);
  const path = "skills/intake-task/scripts/open-reviewed-pr.mjs";
  if (!readFileSync(join(root, ".node-runtime"), "utf8").split("\n").includes(path))
    throw new Refused("Install the publication bundle before starting PR delivery.");
  const entry = pathToFileURL(join(root, path));
  return (await import(entry.href)).hostPublisher;
}

async function start(
  run: string,
  options: Record<string, string>,
  reviewerPanes: string[],
  context?: { repo: string; base: string; named: NamedBlueprint },
): Promise<Delivery | undefined> {
  const { repo, base } = context ?? resolveBaseline(options.repo!);
  const taskSettings = options.task ? JSON.parse(readFileSync(options.task, "utf8")) : { requiredChecks: [] };
  if (options.runtime !== undefined) {
    if (!taskSettings || typeof taskSettings !== "object" || Array.isArray(taskSettings))
      throw new Refused("Expected task settings.");
    taskSettings.runtime = runtimeName(options.runtime);
  }
  const { settings, routes, native } = resolveLocalDelivery(
    repo,
    base,
    taskSettings,
    machine,
    context?.named,
    options["pr-handoff"] !== undefined,
  );
  const runtime = runtimeName(settings.runtime);
  const target = options["pr-handoff"] ? "pr" : "local";
  checkTarget(target === "pr" ? "delivery" : "local", settings.workflow_policy?.delivery?.target);
  if (target === "pr" && runtime === "paseo")
    throw new Refused("Use the existing managed Paseo handoff for PR delivery on Paseo.");
  const handoff = options["pr-handoff"] &&
    readPrHandoff(options["pr-handoff"], repo, settings.publication?.plugin === "file-publication");
  if (handoff) (await loadHostPublisher()).select(handoff.repo, settings.publication);
  if (!settings.required_checks.length)
    throw new Refused("Local delivery requires at least one required check.");
  if (
    runtime === "paseo" &&
    (options.checks !== undefined ||
      options["implementer-pane"] !== undefined ||
      reviewerPanes.length ||
      (options["wait-ms"] !== undefined && Number(options["wait-ms"]) !== 0))
  )
    throw new Refused(
      "Only Herdr and Orca local Pi delivery accept --checks, worker assignments and positive wait times. Check the selected runtime.",
    );
  const policy = settings.workflow_policy;
  if (policy?.checkpoints?.strategy === "explicit" && !options.checkpoints)
    throw new Refused("This project requires --checkpoints FILE.");
  if (reviewerPanes.length > (policy?.review?.maxReviewers ?? 3))
    throw new Refused("Too many reviewer panes for the pinned review policy.");
  const outside = (path: string) => path !== repo && !path.startsWith(repo + sep);
  if (!outside(run)) throw new Refused("Keep run evidence outside the checkout.");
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
  const checkpoints = goals.map((_, index) => "CP" + (index + 1));
  const workflowPolicy = {
    ...policy,
    delivery: { target },
    recovery: { ...policy?.recovery, maxAttempts },
  } satisfies NonNullable<Delivery["settings"]["workflow_policy"]>;
  const localSettings = { ...settings, runtime, workflow_policy: workflowPolicy };
  const pin = join(run, "required-checks.json");
  function saveSettings(value: unknown) {
    mkdirSync(run, { mode: 0o700 });
    writeFileSync(pin, JSON.stringify(value, null, 2) + "\n", { flag: "wx", mode: 0o600 });
  }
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
  if (runtime === "paseo") {
    const bytes =
      JSON.stringify(
        { ...routes, runtime, workflow_policy: { delivery: workflowPolicy.delivery } },
        null,
        2,
      ) + "\n";
    const local = {
      ...localSettings,
      local: {
        repo,
        run,
        brief: task,
        goals,
        routesSha256: createHash("sha256").update(bytes).digest("hex"),
      },
    };
    saveSettings(local);
    writeFileSync(join(run, "routes.json"), bytes, { flag: "wx", mode: 0o600 });
    initPaseo(run, local, checkpoints, pin);
    return;
  }
  const delivery = deliveryHosts[runtime];
  const host = workerSettings(native ? runtime : undefined, native ? undefined : runtime);
  const id = randomUUID();
  let implementer = options["implementer-pane"];
  let checksFile = options.checks;
  let planner: string | undefined;
  let fixer: string | undefined;
  if (native || handoff) {
    const trusted = trustedRepo(repo);
    if (!outside(realpathSync(trusted.path)) || !outside(realpathSync(trusted.checksFile)) ||
        !outside(realpathSync(host.configPath)))
      throw new Refused("Keep native host settings and trusted checks outside the checkout.");
    if (checksFile !== undefined && realpathSync(checksFile) !== realpathSync(trusted.checksFile))
      throw new Refused("Use the checks file registered for this checkout on the host.");
    checksFile = trusted.checksFile;
    const slots = trusted.slots[runtime] as { implementer?: unknown; reviewers?: unknown; planner?: unknown; fixer?: unknown } | undefined;
    if (!slots || typeof slots.implementer !== "string" || !Array.isArray(slots.reviewers) ||
        slots.reviewers.some(slot => typeof slot !== "string"))
      throw new Refused("Register an implementer and reviewer slots for this runtime on the host.");
    const approvedReviewers = slots.reviewers;
    if ((implementer !== undefined && implementer !== slots.implementer) ||
        (reviewerPanes.length && reviewerPanes.some(pane => !approvedReviewers.includes(pane))))
      throw new Refused("Use native slots registered for this checkout on the host.");
    if (native?.plan) {
      if (typeof slots.planner !== "string") throw new Refused("Register the plan route's planner slot on the host.");
      planner = slots.planner;
    }
    if (native?.fix) {
      if (typeof slots.fixer !== "string") throw new Refused("Register the configured fix route's fixer slot on the host.");
      fixer = slots.fixer;
    }
    implementer ??= slots.implementer;
    if (!reviewerPanes.length) reviewerPanes = slots.reviewers;
  }
  if (implementer === undefined && !reviewerPanes.length && delivery.defaultPanes) {
    const defaults = delivery.defaultPanes(id);
    implementer = defaults.implementer;
    reviewerPanes = [defaults.reviewer];
  }
  if (!native && checksFile === undefined && delivery.defaultChecksFile) {
    checksFile = delivery.defaultChecksFile(host);
    if (!outside(realpathSync(host.configPath)))
      throw new Refused("Keep the worker configuration for trusted checks outside the checkout.");
  }
  if (!checksFile || !implementer) throw new Refused(usage);
  const profile = native ? host[runtime] : localProfile(runtime, host);
  if (!profile.enabled) throw new Refused(runtime + " is disabled in workers.yaml.");
  const panes = { implementer, reviewer: reviewerPanes[0]! };
  const allPanes = [panes.implementer, ...reviewerPanes, ...(planner ? [planner] : []), ...(fixer ? [fixer] : [])];
  if (
    reviewerPanes.length < 1 ||
    reviewerPanes.length > 3 ||
    new Set(allPanes).size !== allPanes.length ||
    !allPanes.every((x) => delivery.panePattern.test(x))
  )
    throw new Refused(
      "Use distinct worker panes or slots for the implementer and one to three reviewers.",
    );
  const source = realpathSync(checksFile);
  if (!outside(source))
    throw new Refused("Keep trusted check commands outside the checkout.");
  const checks = JSON.parse(readFileSync(source, "utf8"));
  validateChecks(settings.required_checks, checks);
  openJobs(jobStatePath()).close();
  if (!outside(realpathSync(jobStatePath())))
    throw new Refused("Keep worker state outside the checkout.");
  const workflow = createWorkflow({
    blueprint: settings.blueprint,
    policy: workflowPolicy,
    checkpoints,
    runtime,
    target,
    requiredChecks: settings.required_checks,
  });
  let routeBytes: string | undefined;
  let selected: Record<"implementer" | "reviewer", ReturnType<typeof nativeRoute>> & Partial<Record<"plan" | "fix", ReturnType<typeof nativeRoute>>> | undefined;
  if (native && routes) {
    const pinned = hostRoutePin(routes.routes);
    const requestHash = createHash("sha256").update(JSON.stringify(
      [repo, base, task, goals, localSettings, allPanes, source, checks, ...(handoff ? [handoff] : [])],
    )).digest("hex");
    claimNativeRun(run, "delivery", requestHash);
    routeBytes = JSON.stringify({ ...routes, runtime, nativePolicy: runtime, routes: pinned, requestHash }, null, 2) + "\n";
    const file = join(run, "routes.json");
    persistHostRoutes(file, routeBytes);
    const choose = (role: keyof typeof pinned) => nativeRoute(profile, { ...pinned[role],
      route: pickHostRoute(file, pinned, role, runtime) });
    selected = {
      implementer: choose(native.buildRole),
      reviewer: choose("review"),
      ...(native.plan && native.planRole ? { plan: choose(native.planRole) } : {}),
      ...(native.fix ? { fix: choose("build-mechanical") } : {}),
    };
    persistHostRoutes(pin, JSON.stringify(localSettings, null, 2) + "\n");
  } else saveSettings(localSettings);
  return {
    id,
    performanceStartedAt: Date.now(),
    repo,
    baseline: base,
    inputTree: baselineTree(repo, base),
    run,
    settings: localSettings,
    ...(handoff ? { prHandoff: handoff } : {}),
    profile,
    ...(selected && routeBytes ? {
      nativeProfiles: { implementer: selected.implementer.profile, reviewer: selected.reviewer.profile },
      nativeRoleIds: { implementer: native!.buildRole, reviewer: "review" as const,
        ...(native!.planRole && selected.plan ? { plan: native!.planRole } : {}),
        ...(selected.fix ? { fix: "build-mechanical" as const } : {}) },
      nativeRoutesSha256: createHash("sha256").update(routeBytes).digest("hex"),
      stageWorkers: {
        ...(selected.plan && planner ? { plan: { profile: selected.plan.profile, pane: planner } } : {}),
        ...(selected.fix && fixer ? { fix: { profile: selected.fix.profile, pane: fixer } } : {}),
      },
    } : {}),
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

function progress(flow: Workflow) {
  return {
    target: flow.target,
    checkpoint: flow.checkpoints[flow.index],
    stage: flow.stage,
    checks: flow.stage === "end" ? [] : stageChecks(flow),
    recovery: recovery(flow),
  };
}

function printSummary(
  summary: {
    phase: string;
    runtime: string;
    evidence: string;
    verdict?: string | undefined;
    reason?: string | undefined;
    workflow?: Workflow | undefined;
  },
  json: boolean,
) {
  const { verdict, phase, runtime, workflow } = summary;
  const checkpoint =
    workflow && [runtime, workflow.checkpoints[workflow.index], workflow.stage].join(" · ");
  console.log(
    json
      ? JSON.stringify(summary)
      : [
          verdict ?? phase,
          summary.reason,
          checkpoint,
          "Evidence: " + summary.evidence,
          runtime === "paseo" &&
            phase !== "finished" &&
            "Coordinator action required. Use caffeine delivery resume --run DIR --json for the assignment.",
        ]
          .filter(Boolean)
          .join("\n"),
  );
  process.exitCode = verdict === "PASS" ? 0 : verdict === "NEEDS_CHANGES" ? 1 : 2;
}

// Paseo's coordinator owns worker dispatch. The saved journal owns progression.
function paseoDelivery(run: string, command: string, json: boolean) {
  if (command === "correct")
    throw new Refused("Use caffeine workflow paseo advance for a Paseo correction.");
  const pin = join(run, "required-checks.json");
  const settings = JSON.parse(readFileSync(pin, "utf8")) as Settings;
  if (!settings.local) throw new Refused("No local delivery record for this run.");
  const { flow: workflow, ...coordinator } =
    command === "status" ? { flow: localPaseoStatus(run, settings) } : showPaseo(run, settings);
  const phase = workflow.stage === "end" ? "finished" : current(workflow).action;
  const verdict =
    phase === "finished"
      ? "PASS"
      : phase === "fix"
        ? "NEEDS_CHANGES"
        : workflow.history.at(-1)?.outcome === "missing"
          ? "INSUFFICIENT_EVIDENCE"
          : undefined;
  const goal = settings.local.goals[workflow.index];
  const summary = {
    runtime: "paseo",
    run,
    phase,
    round: workflow.round,
    tree: workflow.tree,
    workflow,
    baseline: settings.baseline_commit,
    evidence: run,
    ...progress(workflow),
    verdict,
    goal,
    settings: pin,
    routes: join(run, "routes.json"),
    ...(command === "status" ? {} : { brief: settings.local.brief, coordinator }),
  };
  printSummary(summary, json);
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      run: { type: "string" },
      repo: { type: "string" },
      runtime: { type: "string" },
      brief: { type: "string" },
      task: { type: "string" },
      "pr-handoff": { type: "string" },
      "verify-publication": { type: "boolean" },
      checks: { type: "string" },
      "implementer-pane": { type: "string" },
      "reviewer-pane": { type: "string", multiple: true },
      checkpoints: { type: "string" },
      "max-attempts": { type: "string" },
      "wait-ms": { type: "string" },
      json: { type: "boolean" },
      trigger: { type: "string" },
      "event-id": { type: "string" },
      schedule: { type: "string" },
      help: { type: "boolean", short: "h" },
    },
  });
  if (values.help || process.argv.length === 2) {
    console.log(usage);
    return;
  }
  const [requested] = positionals;
  const cmd = requested === "run" ? "start" : requested;
  const args = ["repo", "brief", "task"];
  const options = values as Record<string, string>;
  const reviewerPanes = values["reviewer-pane"] ?? [];
  const wait = Number(values["wait-ms"] ?? 30000);
  if (
    !cmd ||
    (requested === "run" ? positionals.length !== 2 : positionals.length !== 1) ||
    !["start", "resume", "status", "correct"].includes(cmd) ||
    !values.run ||
    (values["verify-publication"] && cmd !== "status" && cmd !== "resume") ||
    (values["pr-handoff"] !== undefined && (cmd !== "start" || !values["pr-handoff"] ||
      values.schedule !== undefined || (values.trigger !== undefined && values.trigger !== "manual"))) ||
    (cmd !== "start" &&
      (values.runtime !== undefined ||
        values.checks !== undefined ||
        values["implementer-pane"] !== undefined ||
        reviewerPanes.length !== 0 ||
        values.checkpoints !== undefined ||
        values["max-attempts"] !== undefined)) ||
    !Number.isSafeInteger(wait) ||
    wait < 0 ||
    args.some((k) =>
      cmd === "start" || (cmd === "correct" && k === "brief")
        ? !options[k] && !(k === "task" && requested === "run" && positionals[1] !== deliveryPresetName)
        : options[k] !== undefined,
    )
  )
    throw new Refused(usage);
  if (
    requested !== "run" &&
    (values.schedule !== undefined ||
      values.trigger !== undefined ||
      values["event-id"] !== undefined)
  )
    throw new Refused(usage);
  let selectedRun = values.run;
  let context: { repo: string; base: string; named: NamedBlueprint } | undefined;
  if (cmd === "start") {
    if (requested === "run" && positionals[1] !== deliveryPresetName) {
      const baseline = resolveBaseline(options.repo!);
      const { preset, named } = chooseBlueprint(baseline.repo, baseline.base, positionals[1]!);
      if (preset !== "delivery" || !named) throw new Refused("Expected a delivery Blueprint.");
      if (named.target === "pr" && !values["pr-handoff"])
        throw new Refused("This Blueprint requests PR delivery. A confirmed PR handoff is required.");
      context = { ...baseline, named };
    }
    const entry = triggeredRun(deliveryPresetName, {
      repo: options.repo!,
      run: selectedRun,
      trigger: values.trigger,
      eventId: values["event-id"],
      schedule: values.schedule,
      blueprintId: context && `${context.named.pin.origin}:${context.named.pin.name}`,
    });
    if (!entry) {
      console.log(values.json ? '{"status":"not-due"}' : "Not due");
      return;
    }
    selectedRun = entry.run;
  }
  const path = resolve(selectedRun);
  const run =
    cmd === "start" ? join(realpathSync(dirname(path)), basename(path)) : realpathSync(path);
  // Only a private local controller record can supply executable check commands.
  const root = jobStatePath();

  const file = localDeliveryPath(root, run);
  if (cmd === "start" && existsSync(file))
    throw new Refused("A local delivery record already exists for this run.");
  const initial = cmd === "start" ? await start(run, options, reviewerPanes, context) : undefined;
  if (!initial && existsSync(join(run, "paseo-state.json"))) {
    if (existsSync(file)) throw new Refused("Conflicting delivery records for this run.");
    return paseoDelivery(run, cmd, !!values.json);
  }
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
      if (s.nativeRoutesSha256) {
        const routeFile = join(run, "routes.json");
        const bytes = readFileSync(routeFile);
        if (createHash("sha256").update(bytes).digest("hex") !== s.nativeRoutesSha256)
          throw new Refused("Pinned native routes changed.");
        if (cmd !== "status" && !s.result) {
          if (!s.nativeRoleIds) throw new Refused("The saved native delivery has no recorded route selection.");
          const pinned = JSON.parse(bytes.toString()).routes;
          const journal = readEvents(routeFile, pinned);
          for (const [stage, role] of Object.entries(s.nativeRoleIds)) {
            const expected = stage === "plan" || stage === "fix" ? s.stageWorkers?.[stage]?.profile
              : s.nativeProfiles?.[stage as "implementer" | "reviewer"];
            const current = routeSelection(pinned[role], role, journal)?.route;
            if (!current || !expected || JSON.stringify(nativeRoute(s.profile, { ...pinned[role], route: current }).profile) !== JSON.stringify(expected))
              throw new Refused("The pinned native route requires recorded approval.");
          }
        }
      }
      if (s.tree && (cmd === "status" || s.result)) assertFrozen(s, s.tree);
      if (cmd === "status" && values["verify-publication"] && s.prHandoff && s.result?.verdict === "PASS")
        s.publicationProgress = await advancePublication(s, await loadHostPublisher(), "verify");
      if (cmd !== "status") {
        if (values["verify-publication"]) {
          if (!s.prHandoff || s.result?.verdict !== "PASS")
            throw new Refused("No accepted publication to reconcile.");
          s.publicationProgress = await advancePublication(s, await loadHostPublisher(), "repair");
          if (s.publicationProgress.state === "published" && s.workflow?.stage !== "end")
            s.workflow = step(s.workflow!, "pass", s.tree);
        } else if (correction) {
          correct(s, correction);
          correction = undefined;
        } else if (cmd === "resume" && s.plan && s.result?.verdict === "INSUFFICIENT_EVIDENCE") {
          recoverReview(s);
        } else if (s.prHandoff && s.result?.verdict === "NEEDS_CHANGES" && s.tree && !correctionLimit(s)) {
          correct(s, s.brief);
        } else if (s.prHandoff && s.result?.verdict === "PASS" && s.workflow?.stage !== "end") {
          s.publicationProgress = await advancePublication(s, await loadHostPublisher());
          if (s.publicationProgress.state === "published") s.workflow = step(s.workflow!, "pass", s.tree);
        } else if (!s.result) await advance(s);
        const next = JSON.stringify(s);
        if (next !== raw) {
          db.prepare("UPDATE delivery SET data=?").run(next);
          recordProgress(s);
        }
        if (nativeDeliveryEnded(s)) {
          finishNativeDelivery(s.repo, s.run, s.id, () => {
            // A terminal result can outlive a failed jobs marker write.
            db.exec(`PRAGMA busy_timeout = ${jobsWriterTimeoutMs}`);
            try { db.exec("COMMIT"); }
            finally { db.exec("PRAGMA busy_timeout = 1000"); }
          });
        } else db.exec("COMMIT");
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
              runtime: s.profile.backend,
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
            runtime: s.profile.backend,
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
        const pendingPublication = s.prHandoff && s.result?.verdict === "PASS" &&
          s.workflow?.stage !== "end" && s.publicationProgress?.state !== "blocked";
        const pendingCorrection = s.prHandoff && s.result?.verdict === "NEEDS_CHANGES" &&
          s.tree && !correctionLimit(s);
        if (!values["verify-publication"] && (!s.result || pendingPublication || pendingCorrection) && Date.now() < deadline) {
          if (next === raw) await delay(400);
          continue;
        }
      }
      const summary = {
        runtime: s.profile.backend,
        run,
        id: s.id,
        phase: s.phase,
        round: s.round,
        implementer: s.implementer,
        reviewer: s.reviewer,
        reviewers: s.reviewers,
        workflow: s.workflow,
        ...(s.workflow ? { ...progress(s.workflow), goal: s.goals?.[s.workflow.index] } : {}),
        baseline: s.baseline,
        tree: s.tree,
        evidence: folder(s),
        ...s.result,
        ...(s.prHandoff ? {
          publication: s.publicationProgress ?? { state: "pending", plugin: s.settings.publication?.plugin ?? "github-publication" },
          ...(s.result?.verdict === "PASS" && (s.workflow?.stage !== "end" || s.publicationProgress?.state !== "published")
            ? { verdict: undefined, reason: s.publicationProgress?.reason }
            : {}),
          ...(s.result?.verdict === "NEEDS_CHANGES" && s.tree && !correctionLimit(s)
            ? { verdict: undefined, phase: "correcting" }
            : {}),
        } : {}),
      };
      printSummary(summary, !!values.json);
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
