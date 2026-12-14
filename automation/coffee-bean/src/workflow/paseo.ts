import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { createRequire } from "node:module";
import { isDeepStrictEqual } from "node:util";
import { checkEvidence } from "../intake-task/open-reviewed-pr.ts";
import {
  validPlan,
  reportVerdict,
  readReports,
  type ReviewPlan,
  type ScopeSetting,
} from "../intake-task/checkpoint-review.ts";
import { deliveryRuntime } from "../shared/runtime-selection.ts";
import { type CorrectionContext, rejectedReason, rememberReview } from "./correction.ts";
import { defaultBlueprint, planningGuidance } from "./blueprint.ts";
import {
  createWorkflow,
  current,
  stageChecks,
  pendingRejection,
  recovery,
  saveWorkflow,
  step,
  validateWorkflow,
  type Workflow,
} from "./engine.ts";
import { parseWorkflowPolicy, type WorkflowPolicy } from "./policy.ts";
import { recordDelivery } from "../performance/collect.ts";

import { validateAdjudication, validateDispute } from "./adjudication.ts";
import {
  correctionAction,
  pinRecovery,
  switchRoute,
  validateRecovery,
  verifyBuilder,
  type RecoveryPin,
} from "./recovery.ts";

export const managedMarker = "paseo-workflow.json";
export type Settings = {
  runtime?: string;
  baseline_commit: string;
  required_checks: string[];
  review_scopes?: ScopeSetting[];
  blueprint?: Workflow["blueprint"];
  workflow_policy?: WorkflowPolicy;
  adaptive?: {
    complexity: string;
    workload?: { budget?: string };
    recoveryPolicy?: { ineffectiveCorrection?: "escalate" };
  };
};
export type State = {
  recoveryPin?: RecoveryPin;
  // Absent on older runs. Resuming one must not change the planner assignment.
  planningVersion?: 1;
  version: 1 | 2;
  settings: Settings;
  flow: Workflow;
  decisions: (Decision & {
    verifiedThrough?: number;
    recoveryToken?: string;
    verifiedRoute?: import("../routes/resolve.ts").Route;
  })[];
  startedAt?: number;
  tree?: string;
};
export type Decision = {
  stage: string;
  checkpoint: string;
  round: number;
  outcome: "pass" | "fail" | "missing";
  priorRejection?: true;
  tree?: string;
  receipts?: unknown;
  reviewPlan?: unknown;
  review?: string;
  workerRunId?: string;
  correction?: { failedTree: string; cause: string; plan: string };
  dispute?: { attempt: string; reason: string };
  measurement?: {
    model: string;
    provider: string;
    durationMs?: number;
    freshTokens?: number;
    cacheRead?: number;
  };
};
const oid = (value: unknown): value is string =>
  typeof value === "string" && /^[0-9a-f]{40}$/.test(value);
const read = (file: string) => JSON.parse(readFileSync(file, "utf8"));
const stateFile = (run: string) => join(run, "paseo-state.json");
const jsonCopy = <T>(value: T): T => JSON.parse(JSON.stringify(value));
function atomic(file: string, value: unknown) {
  const temp = file + "." + process.pid + "." + Math.random().toString(16).slice(2) + ".tmp";
  try {
    writeFileSync(temp, JSON.stringify(value, null, 2) + "\n", { mode: 0o600, flag: "wx" });
    renameSync(temp, file);
  } finally {
    try {
      unlinkSync(temp);
    } catch {
      /* renamed or never created */
    }
  }
}
// SQLite holds an OS-released lock; the atomic state file remains authoritative
// even if the process dies before the transaction commits or the CLI replies.
function locked<T>(run: string, action: () => T): T {
  mkdirSync(run, { recursive: true, mode: 0o700 });
  // Keep legacy publication and check-only commands free of SQLite startup warnings.
  const { DatabaseSync } = createRequire(import.meta.url)(
    "node:sqlite",
  ) as typeof import("node:sqlite");
  const db = new DatabaseSync(join(run, ".paseo-workflow.sqlite"));
  try {
    db.exec("PRAGMA busy_timeout = 5000; BEGIN IMMEDIATE");
    try {
      const result = action();
      db.exec("COMMIT");
      return result;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  } finally {
    db.close();
  }
}
function validateSettings(settings: Settings) {
  deliveryRuntime(settings?.runtime);
  if (settings.workflow_policy !== undefined)
    parseWorkflowPolicy(settings.workflow_policy, "workflow_policy");
  if (
    !oid(settings?.baseline_commit) ||
    !Array.isArray(settings.required_checks) ||
    settings.required_checks.some(
      (id) => typeof id !== "string" || !id.trim() || id !== id.trim(),
    ) ||
    new Set(settings.required_checks).size !== settings.required_checks.length
  )
    throw new Error("Invalid pinned baseline or required checks.");
  if (settings.workflow_policy?.delivery?.target === "local")
    throw new Error("Local-only workflow policy cannot publish a PR.");
}
function create(settings: Settings, checkpoints: string[]): Workflow {
  return createWorkflow({
    blueprint: settings.blueprint,
    checkpoints,
    runtime: "paseo",
    target: "pr",
    requiredChecks: settings.required_checks,
    policy: settings.workflow_policy,
  });
}
function pinMarker(settingsFile: string, run: string) {
  const path = join(dirname(resolve(settingsFile)), managedMarker),
    expected = resolve(run);
  try {
    writeFileSync(path, JSON.stringify({ version: 1, run: expected }) + "\n", {
      flag: "wx",
      mode: 0o600,
    });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
  const marker = read(path);
  if (marker?.version !== 1 || typeof marker.run !== "string" || resolve(marker.run) !== expected)
    throw new Error("Managed workflow marker conflicts with this run.");
}
function save(run: string, state: State) {
  atomic(stateFile(run), state);
  saveWorkflow(run, state.flow);
}
function checkReceipts(settings: Settings, tree: string, receipts: unknown, previous: Decision[]) {
  if (!Array.isArray(receipts)) throw new Error("Supply check receipts for this candidate.");
  const seen = new Set<string>();
  for (const r of receipts) {
    if (
      !r ||
      typeof r !== "object" ||
      !settings.required_checks.includes(r.required_check) ||
      r.baseline_commit !== settings.baseline_commit ||
      r.candidate_tree !== tree ||
      !["PASS", "FAIL"].includes(r.status) ||
      seen.has(r.required_check)
    )
      throw new Error("Ambiguous, stale or invalid check receipt.");
    seen.add(r.required_check);
    for (const old of previous) {
      if (old.tree !== tree || !Array.isArray(old.receipts)) continue;
      const prior = old.receipts.find((x: any) => x?.required_check === r.required_check);
      if (prior && !isDeepStrictEqual(prior, r))
        throw new Error("A receipt changed for the same candidate tree.");
    }
  }
  return receipts as {
    required_check: string;
    baseline_commit: string;
    candidate_tree: string;
    status: string;
  }[];
}
function receiptOutcome(receipts: ReturnType<typeof checkReceipts>, ids: string[]) {
  const matches = ids.map((id) => receipts.find((r) => r.required_check === id));
  if (matches.some((r) => r?.status === "FAIL")) return "fail";
  return matches.some((r) => !r) ? "missing" : "pass";
}
function pendingDispute(state: State) {
  for (let i = state.decisions.length - 1; i >= 0; i--) {
    const d = state.decisions[i]!;
    if (d.outcome !== "missing") break;
    if (d.dispute) return d;
  }
  return undefined;
}
function apply(state: State, decision: Decision): State {
  const { flow, settings } = state,
    stage = current(flow);
  if (
    !decision ||
    decision.stage !== flow.stage ||
    decision.checkpoint !== flow.checkpoints[flow.index] ||
    decision.round !== flow.round ||
    !["pass", "fail", "missing"].includes(decision.outcome)
  )
    throw new Error("Decision does not match the active stage, checkpoint and round.");
  if (decision.outcome === "missing" && state.decisions.some((d) => isDeepStrictEqual(d, decision)))
    throw new Error("This missing-evidence decision was already recorded.");
  const action = stage.action;
  validateRecovery(state, decision);
  if (decision.measurement !== undefined) {
    const m = decision.measurement;
    const validLabel = (v: unknown) =>
      typeof v === "string" &&
      v.length <= 128 &&
      /^[a-zA-Z0-9][a-zA-Z0-9_.:/+-]*$/.test(v) &&
      !v.includes("..");
    if (
      !m ||
      typeof m !== "object" ||
      !["build", "fix"].includes(action) ||
      !validLabel(m.model) ||
      !validLabel(m.provider) ||
      Object.keys(m).some(
        (k) => !["model", "provider", "durationMs", "freshTokens", "cacheRead"].includes(k),
      ) ||
      [m.durationMs, m.freshTokens, m.cacheRead].some(
        (v) => v !== undefined && (typeof v !== "number" || !Number.isSafeInteger(v) || v < 0),
      )
    )
      throw new Error("Invalid measured build metadata.");
  }
  if (["build", "fix", "checks", "qa", "review", "deliver"].includes(action) && !oid(decision.tree))
    throw new Error("A full candidate tree is required.");
  if (["checks", "qa", "review", "deliver"].includes(action) && decision.tree !== state.tree)
    throw new Error("Evidence does not match the frozen candidate tree.");
  if (decision.priorRejection !== undefined) {
    if (
      decision.priorRejection !== true ||
      pendingDispute(state) ||
      decision.receipts !== undefined ||
      decision.reviewPlan !== undefined ||
      decision.review !== undefined ||
      decision.dispute !== undefined
    )
      throw new Error("A previous rejection cannot submit new evidence.");
    return {
      ...state,
      flow: step(flow, decision.outcome, decision.tree, true),
      decisions: [...state.decisions, jsonCopy(decision)],
    };
  }
  let receipts: ReturnType<typeof checkReceipts> | undefined;
  if (decision.receipts !== undefined || ["checks", "qa", "review"].includes(action)) {
    // A rebuild starts a new verification attempt, even for an identical tree.
    const frozenAt = flow.history.findLastIndex((event) => {
      const kind = flow.blueprint.stages[event.stage]!.action;
      return kind === "build" || kind === "fix";
    });
    receipts = checkReceipts(
      settings,
      decision.tree!,
      decision.receipts,
      state.decisions.slice(frozenAt + 1),
    );
  }
  if (action === "checks" || action === "qa") {
    const ids = stageChecks(flow);
    const outcome = receiptOutcome(receipts!, ids);
    if (outcome !== decision.outcome || outcome === "missing")
      throw new Error("Check receipts do not establish this outcome.");
  }
  if (action === "review") {
    const plan = decision.reviewPlan as ReviewPlan;
    if (
      !validPlan(plan, settings.review_scopes ?? []) ||
      plan.checkpoint !== decision.checkpoint ||
      plan.round !== flow.round ||
      plan.tree !== decision.tree ||
      plan.baseline_commit !== settings.baseline_commit
    )
      throw new Error(
        "A valid independent review plan for the active checkpoint, round and tree is required.",
      );
    if (
      state.recoveryPin &&
      plan.assignments.some((a) => state.decisions.some((d) => d.workerRunId === a.reviewerRunId))
    )
      throw new Error("An earlier implementer cannot supply independent review.");
    const reports = readReports(decision.review);
    if (
      reports &&
      Object.keys(reports).some((attempt) => !plan.assignments.some((a) => a.attempt === attempt))
    )
      throw new Error("Review reports include a stale attempt.");
    const max = settings.workflow_policy?.review?.maxReviewers;
    if (max !== undefined && plan.assignments.length > max)
      throw new Error("Review plan exceeds the pinned reviewer limit.");
    const earlier = state.decisions.filter((d) => d.reviewPlan && d.stage === decision.stage);
    const recent = earlier
      .filter((d) => d.checkpoint === decision.checkpoint && d.round === decision.round)
      .at(-1)?.reviewPlan as ReviewPlan | undefined;
    for (const a of plan.assignments) {
      for (const old of earlier) {
        const oldPlan = old.reviewPlan as ReviewPlan;
        const previous = oldPlan.assignments.find((x) => x.attempt === a.attempt);
        if (!previous) continue;
        if (
          old.checkpoint !== decision.checkpoint ||
          old.round !== decision.round ||
          !isDeepStrictEqual(previous, a) ||
          !recent?.assignments.some((x) => x.attempt === a.attempt)
        )
          throw new Error("Stale or changed review attempt.");
      }
    }
    const result = checkEvidence({
      tree: decision.tree,
      reviewPlan: plan,
      required: settings,
      receipts,
      review: decision.review,
    });
    const outcome =
      result.verdict === "PASS" ? "pass" : result.verdict === "NEEDS_CHANGES" ? "fail" : "missing";
    const disputed = pendingDispute(state);
    if (disputed) validateAdjudication(disputed, decision);
    if (decision.dispute !== undefined) {
      if (disputed || outcome !== "fail")
        throw new Error("Only one confirmed blocker can be disputed.");
      if (receiptOutcome(receipts!, settings.required_checks) !== "pass")
        throw new Error("A dispute requires complete passing check receipts.");
      validateDispute(decision, plan);
    } else if (outcome !== decision.outcome)
      throw new Error("Review and check evidence does not establish this outcome.");
  }
  const next = step(flow, decision.outcome, decision.tree);
  return {
    ...state,
    flow: next,
    decisions: [...state.decisions, jsonCopy(decision)],
    ...(state.startedAt !== undefined ? { startedAt: state.startedAt } : {}),
    ...(action === "build" || action === "fix" ? { tree: decision.tree! } : {}),
  };
}
function load(run: string, settings: Settings): State {
  validateSettings(settings);
  const state = read(stateFile(run)) as State;
  if (
    (state.version !== 1 && state.version !== 2) ||
    (state.version === 2) !== !!state.recoveryPin ||
    (state.version === 2 && (!settings.adaptive?.recoveryPolicy || !state.recoveryPin?.routes)) ||
    !Array.isArray(state.decisions) ||
    !state.flow ||
    !isDeepStrictEqual(state.settings, jsonCopy(settings)) ||
    !isDeepStrictEqual(state.flow.blueprint, jsonCopy(settings.blueprint ?? defaultBlueprint))
  )
    throw new Error("Managed workflow state or settings pin is missing or mismatched.");
  validateWorkflow(state.flow);
  let replay: State = {
    version: state.version,
    ...(state.planningVersion === 1 ? { planningVersion: 1 } : {}),
    settings: jsonCopy(settings),
    flow: create(settings, state.flow.checkpoints),
    ...(state.recoveryPin ? { recoveryPin: state.recoveryPin } : {}),
    decisions: [],
    ...(state.startedAt !== undefined ? { startedAt: state.startedAt } : {}),
  };
  for (const decision of state.decisions) replay = apply(replay, decision);
  if (!isDeepStrictEqual(replay, state))
    throw new Error("Managed workflow decisions and evidence disagree with its state.");
  return state;
}
export function initPaseo(
  run: string,
  settings: Settings,
  checkpoints: string[],
  settingsFile?: string,
) {
  return locked(run, () => {
    validateSettings(settings);
    const flow = create(settings, checkpoints);
    if (existsSync(stateFile(run))) {
      const old = load(run, settings);
      if (!isDeepStrictEqual(old.flow.checkpoints, checkpoints))
        throw new Error("Checkpoint plan differs from the saved workflow.");
      if (settingsFile) pinMarker(settingsFile, run);
      saveWorkflow(run, old.flow);
      return old.flow;
    }
    const recoveryPin = pinRecovery(settings, settingsFile);
    if (settingsFile) pinMarker(settingsFile, run);
    save(run, {
      version: recoveryPin ? 2 : 1,
      ...(current(flow).action === "plan" ? { planningVersion: 1 } : {}),
      ...(recoveryPin ? { recoveryPin } : {}),
      settings: jsonCopy(settings),
      flow,
      decisions: [],
      startedAt: Date.now(),
    });
    return flow;
  });
}
// When an older controller already started a duplicate review, allow
// supplements only. A partial bundle cannot erase a settled required report.
function supplementsOnly(previous: State, decision: Decision) {
  const last = previous.decisions.at(-1);
  if (
    decision?.dispute !== undefined ||
    last?.outcome !== "missing" ||
    !last.reviewPlan ||
    !isDeepStrictEqual(last.reviewPlan, decision?.reviewPlan)
  )
    return false;
  const plan = last.reviewPlan as ReviewPlan;
  const next = readReports(decision.review);
  for (const saved of previous.decisions) {
    if (
      saved.stage !== last.stage ||
      saved.checkpoint !== last.checkpoint ||
      saved.round !== last.round ||
      saved.tree !== last.tree ||
      !saved.reviewPlan
    )
      continue;
    // Another reviewer may have been replaced on a previous resume.
    // A surviving assignment retains its own evidence across those plans.
    const earlier = saved.reviewPlan as ReviewPlan;
    const reports = readReports(saved.review);
    for (const a of plan.assignments) {
      if (a.mode !== "required" || !earlier.assignments.some((old) => isDeepStrictEqual(old, a)))
        continue;
      const report = reports?.[a.attempt];
      const verdict = reportVerdict(plan.tree, report, a, plan);
      if ((verdict === "PASS" || verdict === "NEEDS_CHANGES") && next?.[a.attempt] !== report)
        return false;
    }
  }
  return true;
}
export function advancePaseo(run: string, settings: Settings, decision: Decision) {
  return locked(run, () => {
    const previous = load(run, settings);
    const action = current(previous.flow).action;
    const pending = pendingRejection(previous.flow);
    if (pending && !decision?.priorRejection && !pendingDispute(previous)) {
      if (!supplementsOnly(previous, decision))
        throw new Error(pending + " Submit returnToFix from current before continuing.");
    }
    const updated = apply(previous, decision);
    // Enforce only on new submissions. Historical decisions must still replay.
    if (action === "fix") {
      const reason = rejectedReason(previous.flow, decision.tree!);
      if (reason) throw new Error(reason);
    }
    if (
      ["verifiedRoute", "verifiedThrough", "recoveryToken"].some((k) => Object.hasOwn(decision, k))
    )
      throw new Error("Route evidence is controller-owned.");
    const verified = verifyBuilder(previous, decision);
    if (verified) Object.assign(updated.decisions.at(-1)!, verified);
    save(run, updated);
    const history = updated.flow.history.filter(
      (event) => event.checkpoint === decision.checkpoint,
    );
    const builds = history.filter((event) =>
      ["build", "fix"].includes(updated.flow.blueprint.stages[event.stage]!.action),
    );
    const failures = history.filter((event) => event.outcome === "fail").length;
    const measurements = updated.decisions
      .filter((d) => d.checkpoint === decision.checkpoint && d.measurement)
      .map((d) => d.measurement!);
    const measured =
      measurements.length === builds.length &&
      measurements.every(
        (m) => m.model === measurements[0]?.model && m.provider === measurements[0]?.provider,
      )
        ? measurements[0]
        : undefined;
    const totals = (items: typeof measurements, count: number) => {
      if (!count || items.length !== count) return {};
      const sum = (key: "freshTokens" | "cacheRead" | "durationMs") =>
        items.every((m) => m[key] !== undefined)
          ? items.reduce((n, m) => n + m[key]!, 0)
          : undefined;
      const freshTokens = sum("freshTokens"),
        cacheRead = sum("cacheRead");
      return {
        ...(freshTokens === undefined ? {} : { freshTokens }),
        ...(cacheRead === undefined ? {} : { cacheRead }),
        ...(items === measurements && sum("durationMs") !== undefined
          ? { durationMs: sum("durationMs")! }
          : {}),
      };
    };
    if (
      (action === "review" && decision.outcome !== "missing") ||
      (["checks", "qa"].includes(action) && decision.outcome === "fail")
    )
      recordDelivery({
        identity: JSON.stringify([resolve(run), decision.checkpoint]),
        revision: updated.flow.history.length,
        complexity: settings.adaptive?.complexity ?? "unknown",
        runtime: "paseo",
        category: "checkpoint",
        status: decision.outcome === "pass" ? "passed" : "failed",
        retries: Math.max(0, builds.length - 1),
        defects: failures,
        ...totals(measurements, builds.length),
        ...(measured ? { model: measured.model, provider: measured.provider } : {}),
      });
    if (decision.outcome === "fail" || updated.flow.stage === "end") {
      const allBuilds = updated.flow.history.filter((event) =>
        ["build", "fix"].includes(updated.flow.blueprint.stages[event.stage]!.action),
      );
      const allMeasurements = updated.decisions
        .filter((d) => d.measurement)
        .map((d) => d.measurement!);
      const runModel =
        allMeasurements.length === allBuilds.length &&
        allMeasurements.every(
          (m) =>
            m.model === allMeasurements[0]?.model && m.provider === allMeasurements[0]?.provider,
        )
          ? allMeasurements[0]
          : undefined;
      recordDelivery({
        identity: resolve(run),
        revision: updated.flow.history.length,
        complexity: settings.adaptive?.complexity ?? "unknown",
        runtime: "paseo",
        category: "run",
        status: decision.outcome === "fail" ? "failed" : "passed",
        retries: allBuilds.filter(
          (event) => updated.flow.blueprint.stages[event.stage]!.action === "fix",
        ).length,
        defects: updated.flow.history.filter((event) => event.outcome === "fail").length,
        ...(updated.startedAt !== undefined
          ? { durationMs: Math.max(0, Date.now() - updated.startedAt) }
          : {}),
        ...totals(allMeasurements, allBuilds.length),
        ...(runModel ? { model: runModel.model, provider: runModel.provider } : {}),
      });
    }
    return updated.flow;
  });
}
function correctionContext({ flow, decisions }: State) {
  const evidence: CorrectionContext = { reviews: [] };
  const checkpoint = flow.checkpoints[flow.index];
  for (const decision of decisions) {
    if (
      decision.checkpoint !== checkpoint ||
      decision.outcome !== "fail" ||
      decision.priorRejection
    )
      continue;
    const stage = flow.blueprint.stages[decision.stage]!;
    if (stage.action === "review")
      rememberReview(evidence, decision.reviewPlan as ReviewPlan, readReports(decision.review));
    const receipts = decision.receipts;
    if ((stage.action === "checks" || stage.action === "qa") && Array.isArray(receipts)) {
      const ids = stageChecks(flow, stage).filter((id) =>
        receipts.some((r) => r.required_check === id && r.status === "FAIL"),
      );
      if (ids.length) evidence.checks = { tree: decision.tree!, ids };
    }
  }
  return evidence.reviews.length || evidence.checks ? evidence : undefined;
}

export function showPaseo(run: string, settings: Settings) {
  return locked(run, () => {
    const state = load(run, settings);
    saveWorkflow(run, state.flow);
    const pending = !pendingDispute(state) && pendingRejection(state.flow);
    const context =
      state.flow.stage === "end" || current(state.flow).action === "deliver"
        ? undefined
        : correctionContext(state);
    return {
      ...(context ? { correctionContext: context } : {}),
      ...(pending
        ? {
            nextAction: "return-to-fix",
            reason: pending,
            returnToFix: {
              checkpoint: state.flow.checkpoints[state.flow.index]!,
              round: state.flow.round,
              stage: state.flow.stage,
              tree: state.tree!,
              outcome: "fail" as const,
              priorRejection: true as const,
            },
          }
        : {}),
      flow: state.flow,
      stage: state.flow.stage === "end" ? null : current(state.flow),
      ...(state.planningVersion === 1 &&
      state.flow.stage !== "end" &&
      current(state.flow).action === "plan"
        ? { planningGuidance }
        : {}),
      tree: state.tree,
      maxReviewers: settings.workflow_policy?.review?.maxReviewers,
      parallel: settings.workflow_policy?.review?.parallel ?? true,
      checks: state.flow.stage === "end" ? [] : stageChecks(state.flow),
      recovery: recovery(state.flow),
      ...(state.flow.stage !== "end" && current(state.flow).action === "fix"
        ? {
            nextAction: correctionAction(state),
            ...(state.recoveryPin && correctionAction(state) !== "stop"
              ? { recoveryToken: state.decisions.at(-1)?.recoveryToken }
              : {}),
          }
        : {}),
      ...(pendingDispute(state)
        ? { nextAction: "adjudicate", dispute: pendingDispute(state)!.dispute }
        : {}),
      ...(state.recoveryPin
        ? { requiresWorkerIdentity: true, routePinned: !!state.recoveryPin.routes }
        : {}),
    };
  });
}
export function escalatePaseo(run: string, settings: Settings, tree: string, reason: string) {
  return locked(run, () => switchRoute(load(run, settings), tree, reason));
}
export function validatePaseoPublication(
  requiredFile: string | undefined,
  tree: string | undefined,
  evidence?: { reviewPlan?: unknown; review?: string | undefined; receipts?: unknown },
) {
  if (!requiredFile) return;
  const settings = read(requiredFile) as Settings;
  validateSettings(settings);
  const markerFile = join(dirname(resolve(requiredFile)), managedMarker);
  if (!existsSync(markerFile)) {
    // Legacy unmanaged pins can include routing preferences without a managed workflow.
    if (settings.blueprint !== undefined || settings.workflow_policy !== undefined)
      throw new Error("Custom blueprint or policy requires a managed Paseo workflow marker.");
    return;
  }
  const marker = read(markerFile);
  if (marker?.version !== 1 || typeof marker.run !== "string" || !marker.run)
    throw new Error("Managed Paseo workflow is not initialized.");
  return locked(marker.run, () => {
    const state = load(marker.run, settings);
    if (
      state.recoveryPin &&
      !isDeepStrictEqual(pinRecovery(settings, requiredFile), state.recoveryPin)
    )
      throw new Error("Publication requires the original recovery route pin.");
    if (
      (state.flow.stage !== "end" && current(state.flow).action !== "deliver") ||
      !oid(tree) ||
      tree !== state.tree ||
      state.flow.index !== state.flow.checkpoints.length - 1
    )
      throw new Error("Managed Paseo workflow has not reached delivery on the reviewed tree.");
    const finalReview = state.decisions.findLast(
      (d) => state.flow.blueprint.stages[d.stage]?.action === "review",
    );
    if (
      !finalReview ||
      !evidence ||
      !isDeepStrictEqual(finalReview.reviewPlan, evidence.reviewPlan) ||
      !isDeepStrictEqual(readReports(finalReview.review), readReports(evidence.review)) ||
      !isDeepStrictEqual(finalReview.receipts, evidence.receipts)
    )
      throw new Error("Publication evidence differs from the accepted final review.");
    const author = state.flow.history.findLast((event) => {
      const action = state.flow.blueprint.stages[event.stage]!.action;
      return action === "build" || action === "fix";
    });
    if (!author) throw new Error("Missing implementer stage.");
    return state.flow.blueprint.stages[author.stage]!.worker === "build-mechanical"
      ? "build-mechanical"
      : "build";
  });
}
