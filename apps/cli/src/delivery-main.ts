import { execFileSync } from "node:child_process";
import { hash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";
import { isDeepStrictEqual } from "node:util";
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
import { latestProgress } from "@caffeine/core/checkpoints";
import { packageRoot } from "@caffeine/core/shared/paths";
import { adapterFor, deliveryHosts, finishNativeDelivery } from "@caffeine/delivery/jobs";
import { claimNativeRun, hostRoutePin, nativeRoute, persistHostRoutes, pickHostRoute, paseoControllerRoutes, paseoJobProfile, profileForRole } from "@caffeine/delivery/native-route";
import { readEvents, selection as routeSelection } from "@caffeine/core/routes/pick";
import { jobsWriterTimeoutMs, openJobs, pendingDeliveryJob } from "@caffeine/core/jobs/store";
import { buildGuidance, defaultBlueprint, planningGuidance } from "@caffeine/core/workflow/blueprint";
import type { RoleId } from "@caffeine/core/routes/resolve";
import { trustedRepo } from "@caffeine/core/host/settings";
import { machine } from "./machine-runtime.ts";
import { deliveryArgs, invalidPrHandoffTrigger } from "./delivery-options.ts";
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
  type Coordination,
} from "@caffeine/core/workflow/engine";
import { recordDelivery } from "@caffeine/core/performance/collect";
import { triggeredRun } from "@caffeine/core/workflow/trigger";
import { deliveryPresetName } from "@caffeine/core/workflow/presets";

const usage = `Usage: caffeine delivery start --run NEW_DIR --repo DIR --brief FILE --task FILE
       caffeine delivery resume|status --run DIR
       caffeine delivery correct --run DIR --brief FILE
Use a clean checkout and an external run directory.
Manual same-repo PRs require an external --pr-handoff FILE and registered checks.
Paseo local: use --checks FILE or registered checks. Agent coordination: --coordination agent.
Herdr: pass --checks FILE --implementer-pane w1:p1 --reviewer-pane w2:p1.
Orca: use --checks FILE or backends.orca.checksFile. Slots default to fresh.
Options: --runtime NAME, --json, --checkpoints FILE, --max-attempts N
(default 20), --wait-ms N (default 30000), repeatable --reviewer-pane.`;

const sha256 = (value: string | Buffer) => hash("sha256", value);
const pinBytes = (value: unknown) => JSON.stringify(value, null, 2) + "\n";
const readJson = (path: string) => JSON.parse(readFileSync(path, "utf8"));

function existingLocation(path: string): string {
  try { return realpathSync(path); }
  catch (error) {
    const parent = dirname(path);
    if ((error as NodeJS.ErrnoException).code !== "ENOENT" || parent === path) throw error;
    return existingLocation(parent);
  }
}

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
  const taskSettings = options.task ? readJson(options.task) : { requiredChecks: [] };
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
  const requestedCoordination = options.coordination ?? "controller";
  if (requestedCoordination !== "controller" && requestedCoordination !== "agent")
    throw new Refused("Use --coordination controller or agent.");
  const coordination: Coordination = requestedCoordination;
  if (settings.blueprint_selection?.passPlanToBuilder && (coordination !== "controller" || target !== "local"))
    throw new Refused("passPlanToBuilder requires local controller delivery.");
  if (coordination === "agent" && target === "pr")
    throw new Refused("Use controller coordination with --pr-handoff.");
  if (coordination === "agent" && runtime !== "paseo")
    throw new Refused("Agent coordination requires Paseo.");
  const checkout = statSync(repo, { bigint: true });
  function outside(path: string) {
    // A new path inherits the containment of its closest existing ancestor.
    for (let entry = existingLocation(path); ; entry = dirname(entry)) {
      const { dev, ino } = statSync(entry, { bigint: true });
      if (dev === checkout.dev && ino === checkout.ino) return false;
      if (dirname(entry) === entry) return true;
    }
  }
  const handoffFile = options["pr-handoff"] && realpathSync(options["pr-handoff"]);
  if (handoffFile && !outside(handoffFile))
    throw new Refused("Keep the confirmed PR handoff outside the checkout.");
  const handoff = handoffFile &&
    readPrHandoff(handoffFile, repo, settings.publication?.plugin === "file-publication");
  if (handoff) (await loadHostPublisher()).select(handoff.repo, settings.publication);
  if (!settings.required_checks.length)
    throw new Refused("Local delivery requires at least one required check.");
  if (
    runtime === "paseo" &&
    (options["implementer-pane"] !== undefined ||
      reviewerPanes.length ||
      (coordination === "agent" && (options.checks !== undefined ||
        (options["wait-ms"] !== undefined && Number(options["wait-ms"]) !== 0))))
  )
    throw new Refused(
      "Paseo uses role jobs without pane assignments. Use controller coordination for --checks or a positive wait time.",
    );
  const policy = settings.workflow_policy;
  if (policy?.checkpoints?.strategy === "explicit" && !options.checkpoints)
    throw new Refused("This project requires --checkpoints FILE.");
  if (reviewerPanes.length > (policy?.review?.maxReviewers ?? 3))
    throw new Refused("Too many reviewer panes for the pinned review policy.");
  if (!outside(run)) throw new Refused("Keep run evidence outside the checkout.");
  const task = brief(options.brief!);
  const rawGoals: unknown = options.checkpoints
    ? readJson(options.checkpoints)
    : [task];
  if (
    !Array.isArray(rawGoals) ||
    rawGoals.length < 1 ||
    rawGoals.length > 100 ||
    rawGoals.some((g) => typeof g !== "string" || !g.trim() || Buffer.byteLength(g) > 8000)
  )
    throw new Refused(
      "Checkpoints must be a JSON array of 1–100 nonempty goals of at most 8000 bytes each.",
    );
  const goals: string[] = rawGoals;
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
  // Preserve the pins of native PR runs created before Paseo controller publication.
  const coordinationPin = target === "local" || runtime === "paseo" ? { coordination } : {};
  const localSettings = { ...settings, runtime, workflow_policy: workflowPolicy, ...coordinationPin };
  const id = randomUUID();
  const pin = join(run, "required-checks.json");
  function saveSettings(value: unknown) {
    mkdirSync(run, { mode: 0o700 });
    writeFileSync(pin, pinBytes(value), { flag: "wx", mode: 0o600 });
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
  const routeFile = join(run, "routes.json");
  function registeredChecks(configPath: string) {
    const trusted = trustedRepo(repo);
    const source = realpathSync(trusted.checksFile);
    if (!outside(realpathSync(trusted.path)) || !outside(source) || !outside(configPath))
      throw new Refused("Keep host settings and trusted checks outside the checkout.");
    if (options.checks !== undefined && realpathSync(options.checks) !== source)
      throw new Refused("Use the checks file registered for this checkout on the host.");
    return { source, slots: trusted.slots };
  }
  function readChecks(file: string) {
    const source = realpathSync(file);
    if (!outside(source)) throw new Refused("Keep trusted check commands outside the checkout.");
    const checks = readJson(source);
    validateChecks(settings.required_checks, checks);
    const workerState = jobStatePath();
    if (!outside(workerState))
      throw new Refused("Keep worker state outside the checkout.");
    openJobs(workerState).close();
    return { source, checks };
  }
  const workflow = coordination === "controller" ? createWorkflow({
    blueprint: settings.blueprint,
    policy: workflowPolicy,
    checkpoints,
    runtime,
    target,
    requiredChecks: settings.required_checks,
    ...coordinationPin,
  }) : undefined;
  function controller(checks: Delivery["checks"], workers: Pick<Delivery, "profile" | "panes" |
    "reviewerPanes" | "nativeProfiles" | "nativeRoleIds" | "nativeRoutesSha256" | "stageWorkers" |
    "roleProfiles" | "routesSha256">): Delivery {
    return {
      id, repo, run, baseline: base, inputTree: baselineTree(repo, base),
      performanceStartedAt: Date.now(),
      settings: localSettings,
      ...(handoff ? { prHandoff: handoff } : {}),
      ...workers,
      workflow: workflow!,
      goals, maxAttempts, attempts: 1, checks, brief: task, buildGuidance,
      planningGuidance: workers.stageWorkers?.plan?.profile.provider === "antigravity"
        ? planningGuidance + " Use built-in file reads and search. Avoid shell commands and plan artifacts. Keep the plan and rationale within 180 words."
        : planningGuidance,
      round: 1, phase: "preflight", receipts: [],
    };
  }
  if (runtime === "paseo") {
    const routePin = routes && coordination === "controller"
      ? { ...routes, routes: paseoControllerRoutes(routes.routes) }
      : routes;
    const bytes = pinBytes({ ...routePin, runtime, workflow_policy: { delivery: workflowPolicy.delivery } });
    const routesSha256 = sha256(bytes);
    if (coordination === "agent") {
      const local = { ...localSettings, local: { repo, run, brief: task, goals, routesSha256 } };
      saveSettings(local);
      writeFileSync(routeFile, bytes, { flag: "wx", mode: 0o600 });
      initPaseo(run, local, checkpoints, pin);
      return;
    }
    const hostSettings = workerSettings(undefined, "paseo");
    const host = hostSettings.paseo;
    if (!host.enabled) throw new Refused("paseo is disabled in workers.yaml.");
    if (handoff && routes?.host_file && !outside(realpathSync(routes.host_file.path)))
      throw new Refused("Keep host routes outside the checkout.");
    const { source, checks } = readChecks(handoff
      ? registeredChecks(hostSettings.configPath).source
      : options.checks ?? (() => {
          try { return trustedRepo(repo).checksFile; }
          catch (error) {
            throw new Refused(`Paseo requires --checks FILE or registered checks. For an agent use --coordination agent. ${(error as Error).message}`);
          }
        })());
    const blueprint = settings.blueprint ?? defaultBlueprint;
    const worker = (action: "plan" | "build") =>
      Object.values(blueprint.stages).find(stage => stage.action === action)?.worker as RoleId | undefined;
    const requestHash = sha256(JSON.stringify(
      [repo, base, task, goals, localSettings, source, checks, routesSha256, ...(handoff ? [handoff, host] : [])],
    ));
    claimNativeRun(run, "delivery", requestHash);
    persistHostRoutes(routeFile, bytes);
    const choose = (role: RoleId) => profileForRole(role, routeFile, host);
    const plan = worker("plan");
    const fix = routes?.routes["build-mechanical"]?.sources;
    const roleProfiles = { implementer: choose(worker("build") ?? "build"), reviewer: choose("review") };
    const state = controller(checks, {
      profile: roleProfiles.implementer,
      roleProfiles,
      routesSha256,
      stageWorkers: {
        ...(plan ? { plan: { profile: choose(plan) } } : {}),
        ...(fix && (fix.provider !== "default" || fix.model !== "default")
          ? { fix: { profile: choose("build-mechanical") } } : {}),
      },
    });
    persistHostRoutes(pin, pinBytes(localSettings));
    return state;
  }
  const delivery = deliveryHosts[runtime];
  const host = workerSettings(native ? runtime : undefined, native ? undefined : runtime);
  let implementer = options["implementer-pane"];
  let checksFile = options.checks;
  let planner: string | undefined;
  let fixer: string | undefined;
  if (native || handoff) {
    const trusted = registeredChecks(host.configPath);
    checksFile = trusted.source;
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
    !allPanes.every((x) => delivery.panePattern?.test(x))
  )
    throw new Refused(
      "Use distinct worker panes or slots for the implementer and one to three reviewers.",
    );
  const { source, checks } = readChecks(checksFile);
  const workers = { profile, panes, reviewerPanes };
  if (!native || !routes) {
    saveSettings(localSettings);
    return controller(checks, workers);
  }
  const pinned = hostRoutePin(routes.routes);
  const requestHash = sha256(JSON.stringify(
    [repo, base, task, goals, localSettings, allPanes, source, checks, ...(handoff ? [handoff] : [])],
  ));
  claimNativeRun(run, "delivery", requestHash);
  const routeBytes = pinBytes({ ...routes, runtime, nativePolicy: runtime, routes: pinned, requestHash });
  persistHostRoutes(routeFile, routeBytes);
  const choose = (role: RoleId) => nativeRoute(profile, { ...pinned[role],
    route: pickHostRoute(routeFile, pinned, role, runtime) }).profile;
  const nativeProfiles = { implementer: choose(native.buildRole), reviewer: choose("review") };
  const nativeRoleIds: NonNullable<Delivery["nativeRoleIds"]> = { implementer: native.buildRole, reviewer: "review" };
  const stageWorkers: NonNullable<Delivery["stageWorkers"]> = {};
  if (native.plan && native.planRole) {
    nativeRoleIds.plan = native.planRole;
    const profile = choose(native.planRole);
    if (planner) stageWorkers.plan = { profile, pane: planner };
  }
  if (native.fix) {
    nativeRoleIds.fix = "build-mechanical";
    const profile = choose(nativeRoleIds.fix);
    if (fixer) stageWorkers.fix = { profile, pane: fixer };
  }
  persistHostRoutes(pin, pinBytes(localSettings));
  return controller(checks, { ...workers, nativeProfiles, nativeRoleIds, stageWorkers, nativeRoutesSha256: sha256(routeBytes) });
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

async function permissionWait(s: Delivery, inspect: boolean) {
  if (s.result || s.profile.backend !== "paseo") return;
  try {
    const job = pendingDeliveryJob(jobStatePath(), s.id);
    if (job?.runtime.backend !== "paseo" || !job.binding) return;
    const observed = inspect ? await (await adapterFor("paseo")).observe(job, job.binding) : job.observation;
    if (observed?.waiting === "permission")
      return { role: job.runtime.role, agent: job.binding.target, action: "Answer the prompt in Paseo, then run caffeine delivery resume." };
  } catch { /* Status can still show saved progress when Paseo is unavailable. */ }
}

function printSummary(
  summary: {
    phase: string;
    runtime: string;
    evidence: string;
    verdict?: string | undefined;
    reason?: string | undefined;
    workflow?: Workflow | undefined;
    permission?: Awaited<ReturnType<typeof permissionWait>>;
  },
  json: boolean,
  agent = false,
) {
  const { verdict, phase, runtime, workflow, permission } = summary;
  const checkpoint =
    workflow && [runtime, workflow.checkpoints[workflow.index], workflow.stage].join(" · ");
  console.log(
    json
      ? JSON.stringify(summary)
      : [
          verdict ?? phase,
          summary.reason,
          permission && `${permission.role} (Paseo agent ${permission.agent}) is waiting on a permission prompt. ${permission.action}`,
          checkpoint,
          "Evidence: " + summary.evidence,
          agent &&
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
  const pin = join(run, "required-checks.json");
  const settings = readJson(pin) as Settings;
  assertCoordination(settings.coordination, "agent");
  if (command === "correct")
    throw new Refused("Use caffeine workflow paseo advance for a Paseo correction.");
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
    ...(settings.coordination ? { coordination: settings.coordination } : {}),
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
  printSummary(summary, json, true);
}

function assertCoordination(pinned: unknown, expected: "controller" | "agent") {
  if (pinned !== undefined && pinned !== expected)
    throw new Refused("Pinned coordination disagrees with the delivery record.");
}

function pinnedRoutes(run: string, digest: string, host: "Paseo" | "native") {
  const file = join(run, "routes.json");
  const bytes = readFileSync(file);
  if (sha256(bytes) !== digest) throw new Refused(`Pinned ${host} routes changed.`);
  return { file, bytes };
}

function routeSelections({ file, bytes }: ReturnType<typeof pinnedRoutes>) {
  const routes = JSON.parse(bytes.toString()).routes;
  const journal = readEvents(file, routes);
  return { routes, selected: (role: RoleId) => routeSelection(routes[role], role, journal)?.route };
}

function checkRunIdentity(run: string, id?: string) {
  const progress = existsSync(run) ? latestProgress(run)?.data : undefined;
  if (progress && progress.coordinatorId !== id) throw new Refused("Checkpoint run identity changed.");
  return progress;
}

function pendingCorrection(s: Delivery) {
  return s.prHandoff && s.result?.verdict === "NEEDS_CHANGES" && s.tree && !correctionLimit(s);
}

function pendingPublication(s: Delivery) {
  return s.prHandoff && s.result?.verdict === "PASS" && s.workflow?.stage !== "end";
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      ...deliveryArgs,
      "verify-publication": { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
  });
  if (values.help || process.argv.length === 2) {
    console.log(usage);
    return;
  }
  const verifyPublication = values["verify-publication"];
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
    (verifyPublication && cmd !== "status" && cmd !== "resume") ||
    (values["pr-handoff"] !== undefined && cmd !== "start") ||
    invalidPrHandoffTrigger(values) ||
    (cmd !== "start" &&
      (values.runtime !== undefined ||
        values.coordination !== undefined ||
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
  if (cmd === "start") {
    if (existsSync(file)) throw new Refused("A local delivery record already exists for this run.");
    checkRunIdentity(run);
  }
  const initial = cmd === "start" ? await start(run, options, reviewerPanes, context) : undefined;
  if (!initial && existsSync(join(run, "paseo-state.json"))) {
    if (existsSync(file)) throw new Refused("Conflicting delivery records for this run.");
    return paseoDelivery(run, cmd, !!values.json);
  }
  if (initial) {
    checkRunIdentity(run);
    writeFileSync(file, "", { flag: "wx", mode: 0o600 });
  }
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
      const savedProgress = checkRunIdentity(run, s.id);
      const { coordination } = s.settings;
      assertCoordination(coordination, "controller");
      const pin = join(run, "required-checks.json");
      let pinnedCoordination: unknown;
      try { pinnedCoordination = readJson(pin)?.coordination; }
      catch (error) {
        // Older SQLite deliveries did not read this settings file on resume.
        if (coordination !== undefined) throw error;
      }
      if (pinnedCoordination !== coordination || pinnedCoordination !== s.workflow?.coordination)
        throw new Refused("Pinned coordination disagrees with the delivery record.");
      if (s.routesSha256) {
        const pin = pinnedRoutes(run, s.routesSha256, "Paseo");
        const roles = s.roleProfiles;
        if (!roles?.implementer || !roles.reviewer) throw new Refused("Missing the pinned Paseo worker routes.");
        const { selected } = routeSelections(pin);
        const profiles = [roles.implementer, roles.reviewer, s.stageWorkers?.plan?.profile, s.stageWorkers?.fix?.profile];
        for (const profile of profiles) {
          if (!profile) continue;
          if (profile.backend !== "paseo" || !profile.role)
            throw new Refused("Missing the pinned Paseo worker route.");
          const role = profile.role as RoleId;
          const route = selected(role);
          if (!route || !isDeepStrictEqual(paseoJobProfile(profile, route, role, true), profile))
            throw new Refused("The pinned Paseo route selection changed.");
        }
      }
      if (s.nativeRoutesSha256) {
        const pin = pinnedRoutes(run, s.nativeRoutesSha256, "native");
        if (cmd !== "status" && !s.result) {
          if (!s.nativeRoleIds) throw new Refused("The saved native delivery has no recorded route selection.");
          if (s.profile.backend === "paseo") throw new Refused("Invalid pinned native worker profile.");
          const { routes, selected } = routeSelections(pin);
          for (const [stage, role] of Object.entries(s.nativeRoleIds)) {
            const expected = stage === "plan" || stage === "fix" ? s.stageWorkers?.[stage]?.profile
              : s.nativeProfiles?.[stage as "implementer" | "reviewer"];
            const route = selected(role);
            if (!route || !expected || JSON.stringify(nativeRoute(s.profile, { ...routes[role], route }).profile) !== JSON.stringify(expected))
              throw new Refused("The pinned native route requires recorded approval.");
          }
        }
      }
      if (s.tree && (cmd === "status" || s.result)) assertFrozen(s, s.tree);
      if (cmd === "status" && verifyPublication && s.prHandoff && s.result?.verdict === "PASS")
        s.publicationProgress = await advancePublication(s, await loadHostPublisher(), "verify");
      if (cmd !== "status") {
        if (!savedProgress && !s.result) recordProgress(s);
        if (verifyPublication && (!s.prHandoff || s.result?.verdict !== "PASS"))
          throw new Refused("No accepted publication to reconcile.");
        if (verifyPublication || (!correction && pendingPublication(s))) {
          s.publicationProgress = await advancePublication(s, await loadHostPublisher(), verifyPublication ? "repair" : undefined);
          if (s.publicationProgress.state === "published" && s.workflow?.stage !== "end")
            s.workflow = step(s.workflow!, "pass", s.tree);
        } else if (correction) {
          correct(s, correction);
          correction = undefined;
        } else if (cmd === "resume" && s.plannerQuotaReached) {
          const limit = correctionLimit(s);
          if (limit) throw new Refused(limit);
          assertFrozen(s, s.inputTree);
          s.attempts = (s.attempts ?? 1) + 1;
          s.planningRetries = (s.planningRetries ?? 0) + 1;
          s.phase = "build";
          delete s.plannerQuotaReached;
          delete s.result;
        } else if (cmd === "resume" && s.plan && s.result?.verdict === "INSUFFICIENT_EVIDENCE") {
          recoverReview(s);
        } else if (pendingCorrection(s)) {
          correct(s, s.brief);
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
        const history = s.workflow?.history ?? [];
        const actionOf = (event: (typeof history)[number]) => s.workflow!.blueprint.stages[event.stage]!.action;
        const builds = (events: typeof history) => events.filter(event => ["build", "fix"].includes(actionOf(event)));
        const failures = (events: typeof history) => events.filter(event => event.outcome === "fail").length;
        const metrics = { revision: s.workflow ? history.length : s.round, effort: "off", runtime: s.profile.backend } as const;
        for (const event of history.slice(previous.workflow?.history.length ?? 0)) {
          const action = actionOf(event);
          if (
            (action === "review" && event.outcome !== "missing") ||
            ((action === "checks" || action === "qa" || action === "fix") &&
              event.outcome === "fail")
          ) {
            const checkpointHistory = history.filter(e => e.checkpoint === event.checkpoint);
            recordDelivery({
              identity: s.id + ":" + event.checkpoint,
              ...metrics,
              ...usage(event.checkpoint),
              category: "checkpoint",
              status: event.outcome === "pass" ? "passed" : "failed",
              retries: Math.max(0, builds(checkpointHistory).length - 1),
              defects: failures(checkpointHistory),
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
          const turns = builds(history);
          const checkpointsBuilt = new Set(turns.map(e => e.checkpoint)).size;
          recordDelivery({
            identity: s.id,
            ...metrics,
            ...usage(),
            category: "run",
            status,
            retries: s.workflow
              ? Math.max(0, turns.length - checkpointsBuilt)
              : Math.max(0, (s.attempts ?? s.round) - 1),
            ...(s.workflow ? { defects: failures(history) } : {}),
            ...(s.performanceStartedAt
              ? { durationMs: Math.max(0, Date.now() - s.performanceStartedAt) }
              : {}),
            ...s.performanceModel,
          });
        }
        if (s.workflow) saveWorkflow(run, s.workflow);
        const canPublish = pendingPublication(s) && s.publicationProgress?.state !== "blocked";
        if (!verifyPublication && (!s.result || canPublish || pendingCorrection(s)) && Date.now() < deadline) {
          if (next === raw) await delay(400);
          continue;
        }
      }
      const summary = {
        runtime: s.profile.backend,
        permission: await permissionWait(s, cmd === "status"),
        ...(coordination ? { coordination } : {}),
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
          ...(pendingCorrection(s)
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
