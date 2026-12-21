import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { createRequire } from "node:module";
import { isDeepStrictEqual } from "node:util";
import {
  checkEvidence,
  isGitOid,
  validPlan,
  reportDefect,
  reportVerdict,
  readReports,
  type ReviewPlan,
  type ScopeSetting,
} from "@caffeine/core/intake-task/checkpoint-review";
import { createHash } from "node:crypto";
import { assertFrozen, baselineTree, freeze } from "./delivery-git.ts";
import { deliveryRuntime } from "@caffeine/core/shared/runtime-selection";
import { type CorrectionContext, rejectedReason, rememberReview } from "@caffeine/core/workflow/correction";
import { reviewFocus } from "@caffeine/core/workflow/review-focus";
import { buildGuidance, defaultBlueprint, planningGuidance, type Action } from "@caffeine/core/workflow/blueprint";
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
} from "@caffeine/core/workflow/engine";
import { parseWorkflowPolicy, type WorkflowPolicy } from "@caffeine/core/workflow/policy";
import { recordDelivery } from "@caffeine/core/performance/collect";
import type { ExecutionProgress } from "@caffeine/core/checkpoints";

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
  local?: { repo: string; run: string; brief: string; goals: string[]; routesSha256: string };
  runtime?: string;
  coordination?: Workflow["coordination"];
  baseline_commit: string;
  required_checks: string[];
  review_scopes?: ScopeSetting[];
  blueprint?: Workflow["blueprint"];
  workflow_policy?: WorkflowPolicy;
  blueprint_selection?: import("@caffeine/core/workflow/named-blueprints").BlueprintPin;
  publication?: { plugin: string };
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
  buildGuidanceVersion?: 1;
  version: 1 | 2;
  settings: Settings;
  flow: Workflow;
  decisions: (Decision & {
    verifiedThrough?: number;
    recoveryToken?: string;
    verifiedRoute?: import("@caffeine/core/routes/resolve").Route;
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
  retainedReviews?: { attempt: string; decisionIndex: number; scopes: string[] }[];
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
  if (settings.coordination === "controller")
    throw new Error("Use caffeine delivery for controller coordination.");
  if (settings.workflow_policy !== undefined)
    parseWorkflowPolicy(settings.workflow_policy, "workflow_policy");
  if (
    !isGitOid(settings?.baseline_commit) ||
    !Array.isArray(settings.required_checks) ||
    settings.required_checks.some(
      (id) => typeof id !== "string" || !id.trim() || id !== id.trim(),
    ) ||
    new Set(settings.required_checks).size !== settings.required_checks.length
  )
    throw new Error("Invalid pinned baseline or required checks.");
  if (settings.workflow_policy?.delivery?.target === "local") {
    if (
      !settings.local ||
      settings.runtime !== "paseo" ||
      !settings.required_checks.length ||
      !Array.isArray(settings.local.goals) ||
      !settings.local.goals.length ||
      !settings.local.brief
    )
      throw new Error("Local-only workflow policy requires caffeine delivery start.");
  } else if (settings.local !== undefined)
    throw new Error("A local run cannot change its delivery target.");
}
function create(settings: Settings, checkpoints: string[]): Workflow {
  if (
    settings.local &&
    !isDeepStrictEqual(
      checkpoints,
      settings.local.goals.map((_, i) => "CP" + (i + 1)),
    )
  )
    throw new Error("Checkpoint plan differs from the saved local goals.");
  return createWorkflow({
    blueprint: settings.blueprint,
    checkpoints,
    runtime: deliveryRuntime(settings.runtime),
    target: settings.local ? "local" : "pr",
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
  const named = state.settings.blueprint_selection;
  const plugin = state.settings.publication?.plugin;
  if (named || plugin) {
    const roles = new Map<string, ExecutionProgress["roles"][number]>();
    for (const decision of state.decisions) {
      const role = state.flow.blueprint.stages[decision.stage]?.worker;
      if (!role || (!decision.verifiedRoute && !decision.workerRunId)) continue;
      const route = decision.verifiedRoute;
      roles.set(role, { role, ...(decision.workerRunId ? { session: decision.workerRunId } : {}),
        ...(route ? { effective: { provider: route.provider, model: route.model, effort: route.effort,
          ...(route.fast !== undefined ? { fast: route.fast } : {}) } } : {}) });
    }
    atomic(join(run, "execution.json"), {
      ...(named ? { blueprint: `${named.origin}:${named.name}` } : {}),
      publication: { plugin: plugin ?? "github-publication",
        state: state.flow.target === "local" ? "local" : state.flow.stage === "end" ? "delivery recorded" : "pending" },
      roles: [...roles.values()],
    } satisfies ExecutionProgress);
  }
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
// A disputed duplicate can only settle if its saved bundle preserved
// earlier completed siblings. Otherwise use the existing rejection.
function recoverableDispute(state: State) {
  const dispute = pendingDispute(state);
  if (dispute && pendingRejection(state.flow) && !preservesDuplicate(state.decisions, dispute))
    return undefined;
  return dispute;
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
  if (["build", "fix", "checks", "qa", "review", "deliver"].includes(action) && !isGitOid(decision.tree))
    throw new Error("A full candidate tree is required.");
  if (["checks", "qa", "review", "deliver"].includes(action) && decision.tree !== state.tree)
    throw new Error("Evidence does not match the frozen candidate tree.");
  if (decision.retainedReviews !== undefined) {
    // Validate the recorded references on replay. Earlier controllers
    // required fewer references, so enforce completeness only at submission.
    const refs = decision.retainedReviews;
    if (
      action !== "review" ||
      decision.priorRejection ||
      !Array.isArray(refs) ||
      !refs.length ||
      !refs.every((ref) => {
        if (!Number.isSafeInteger(ref?.decisionIndex)) return false;
        const saved = state.decisions[ref.decisionIndex];
        if (
          !saved?.reviewPlan ||
          saved.checkpoint !== decision.checkpoint ||
          saved.stage !== decision.stage ||
          saved.round !== decision.round ||
          saved.tree !== decision.tree ||
          saved.dispute?.attempt === ref.attempt
        )
          return false;
        const plan = saved.reviewPlan as ReviewPlan;
        const owner = plan.assignments.find((a) => a.attempt === ref.attempt);
        return (
          owner?.mode === "required" &&
          reportVerdict(plan.tree, readReports(saved.review)?.[owner.attempt], owner, plan) ===
            "PASS" &&
          Array.isArray(ref.scopes) &&
          ref.scopes.length > 0 &&
          ref.scopes.every((scope) => owner.scopes.some((s) => s.id === scope))
        );
      })
    )
      throw new Error("Invalid grouped review references.");
  }
  if (decision.priorRejection !== undefined) {
    if (
      decision.priorRejection !== true ||
      recoverableDispute(state) ||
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
      (state.recoveryPin || settings.local) &&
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
    const disputed = pendingDispute(state);
    const { completed } = reviewEvidence(state.decisions, decision, disputed);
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
          (!recent?.assignments.some((x) => x.attempt === a.attempt) &&
            !completed.some(
              ({ assignment, report }) =>
                isDeepStrictEqual(assignment, a) && reports?.[a.attempt] === report,
            ))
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
    if (disputed) {
      // Original decisions must still replay. A valid restoration can
      // instead match the sibling reports preceding a conflicting save.
      try {
        validateAdjudication(disputed, decision);
      } catch (error) {
        if (
          pendingRejection(flow) ||
          preservesReports(state.decisions, disputed) ||
          !preservesReports(state.decisions, decision, disputed)
        )
          throw error;
        const restored = restoreSiblings(disputed, completed);
        validateAdjudication(restored, decision);
      }
    }
    if (decision.dispute !== undefined) {
      if (disputed || outcome !== "fail")
        throw new Error("Only one confirmed blocker can be disputed.");
      if (receiptOutcome(receipts!, settings.required_checks) !== "pass")
        throw new Error("A dispute requires complete passing check receipts.");
      validateDispute(decision, plan);
    } else if (outcome !== decision.outcome) {
      const message = "Review and check evidence does not establish this outcome.";
      if (outcome === "missing") {
        for (const assignment of plan.assignments) {
          const report = reports?.[assignment.attempt];
          if (assignment.mode !== "required" || typeof report !== "string") continue;
          const defect = reportDefect(plan.tree, report, assignment, plan);
          if (defect) throw new Error(`${message} Report ${assignment.attempt}: ${defect}`);
        }
      }
      throw new Error(message);
    }
  }
  return appendDecision(state, decision, action);
}

function appendDecision(state: State, decision: Decision, action: Action): State {
  return {
    ...state,
    flow: step(state.flow, decision.outcome, decision.tree),
    decisions: [...state.decisions, jsonCopy(decision)],
    ...(action === "build" || action === "fix" ? { tree: decision.tree! } : {}),
  };
}
function load(run: string, settings: Settings): State {
  validateSettings(settings);
  if (settings.local) {
    if (realpathSync(run) !== settings.local.run) throw new Error("Local run directory changed.");
    const bytes = readFileSync(join(run, "routes.json"));
    if (createHash("sha256").update(bytes).digest("hex") !== settings.local.routesSha256)
      throw new Error("Restore the original local Paseo route pin before continuing.");
  }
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
    ...(state.buildGuidanceVersion === 1 ? { buildGuidanceVersion: 1 } : {}),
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
  validateSettings(settings);
  return locked(run, () => {
    if (existsSync(join(run, "native-request.json")) ||
      (existsSync(join(run, "workflow.json")) && !existsSync(stateFile(run))))
      throw new Error("Use caffeine delivery for controller coordination.");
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
      buildGuidanceVersion: 1,
      ...(recoveryPin ? { recoveryPin } : {}),
      settings: jsonCopy(settings),
      flow,
      decisions: [],
      startedAt: Date.now(),
    });
    return flow;
  });
}
// Keep the first settled owner and exact report for each required scope.
// Historical saves may omit the report, overwrite it or drop the assignment.
type Completed = { assignment: ReviewPlan["assignments"][number]; report: string; index: number };
function disputeTarget(disputed?: Decision) {
  return (disputed?.reviewPlan as ReviewPlan | undefined)?.assignments.find(
    (a) => a.attempt === disputed?.dispute?.attempt,
  );
}
// Resolve once per scope, in journal order. If part of a group was
// already covered or is being adjudicated, retain the exact original
// report by index for every remaining scope. Keep the report text intact.
function reviewEvidence(history: Decision[], decision: Decision, adjudicating?: Decision) {
  const retained: NonNullable<Decision["retainedReviews"]> = [];
  const completed: Completed[] = [];
  // Only a previously recorded dispute can supersede a completed scope.
  // validateAdjudication separately requires an independent replacement.
  const scopes = new Set(disputeTarget(adjudicating)?.scopes.map((s) => s.id));
  for (const [index, saved] of history.entries()) {
    if (
      saved.stage !== decision.stage ||
      saved.checkpoint !== decision.checkpoint ||
      saved.round !== decision.round ||
      saved.tree !== decision.tree ||
      !saved.reviewPlan
    )
      continue;
    const plan = saved.reviewPlan as ReviewPlan;
    const reports = readReports(saved.review);
    for (const assignment of plan.assignments) {
      if (assignment.mode !== "required" || assignment.attempt === saved.dispute?.attempt) continue;
      const report = reports?.[assignment.attempt];
      const verdict = reportVerdict(plan.tree, report, assignment, plan);
      if (!report || (verdict !== "PASS" && verdict !== "NEEDS_CHANGES")) continue;
      const fresh = assignment.scopes.map((s) => s.id).filter((id) => !scopes.has(id));
      for (const id of fresh) scopes.add(id);
      if (fresh.length === assignment.scopes.length) completed.push({ assignment, report, index });
      else if (fresh.length)
        retained.push({ attempt: assignment.attempt, decisionIndex: index, scopes: fresh });
    }
  }
  return { completed, retained };
}

function preservesReports(history: Decision[], decision: Decision, adjudicating?: Decision) {
  const plan = decision.reviewPlan as ReviewPlan;
  const next = readReports(decision.review);
  return reviewEvidence(history, decision, adjudicating).completed.every(
    ({ assignment, report }) =>
      plan.assignments.some((a) => isDeepStrictEqual(a, assignment)) &&
      next?.[assignment.attempt] === report,
  );
}

// A duplicate cannot start a new assignment. An overlapping group
// cannot be recovered whole in the active plan, so return to the known fix.
function preservesDuplicate(history: Decision[], decision: Decision) {
  return !reviewEvidence(history, decision).retained.length && preservesReports(history, decision);
}

// Only restore evidence already bound to the same freeze. Never change the
// disputed target, its receipts or the requirement for an independent retry.
function restoreSiblings(original: Decision, completed: Completed[]) {
  const restored = jsonCopy(original);
  const plan = restored.reviewPlan as ReviewPlan;
  const reports = readReports(restored.review)!;
  for (const { assignment, report } of completed) {
    const overlaps = plan.assignments.filter((a) =>
      a.scopes.some((s) => assignment.scopes.some((t) => t.id === s.id)),
    );
    if (overlaps.some((a) => a.attempt === original.dispute!.attempt))
      throw new Error("A completed required report cannot be disputed as a new blocker.");
    if (
      overlaps.some((a) =>
        a.scopes.some(
          (s) => !completed.some((c) => c.assignment.scopes.some((t) => t.id === s.id)),
        ),
      )
    )
      throw new Error("Restore completed reports without dropping an unaffected scope.");
    for (const a of overlaps) delete reports[a.attempt];
    plan.assignments = plan.assignments.filter((a) => !overlaps.includes(a));
    plan.assignments.push(assignment);
    reports[assignment.attempt] = report;
  }
  restored.review = JSON.stringify(reports);
  return restored;
}
// A local checkout must be selected by the caller, never by an exported run file.
function localCandidate(run: string, settings: Settings) {
  const repo = realpathSync(process.cwd());
  if (repo !== settings.local?.repo)
    throw new Error("Inspect or advance this run from the original project root.");
  return { repo, baseline: settings.baseline_commit, run };
}

function checkLocalProgress(run: string, { settings, flow }: State) {
  // The next build or fix can already be changing the checkout.
  if (
    settings.local &&
    flow.tree &&
    (flow.stage === "end" || !["build", "fix"].includes(current(flow).action))
  )
    assertFrozen(localCandidate(run, settings), flow.tree);
}

export function localPaseoStatus(run: string, settings: Settings) {
  const state = load(run, settings);
  checkLocalProgress(run, state);
  return state.flow;
}

export function advancePaseo(run: string, settings: Settings, decision: Decision) {
  return locked(run, () => advanceLocked(run, settings, load(run, settings), decision));
}

function advanceLocked(run: string, settings: Settings, previous: State, decision: Decision) {
  const action = current(previous.flow).action;
  const pending = pendingRejection(previous.flow);
  const last = previous.decisions.at(-1);
  const adjudicating = pendingDispute(previous);
  // Historical duplicates may complete their existing assignments or
  // finish an existing dispute, but cannot start a new review.
  const duplicate = pending && !decision?.priorRejection && !recoverableDispute(previous);
  if (
    duplicate &&
    (decision?.dispute !== undefined ||
      last?.outcome !== "missing" ||
      !last.reviewPlan ||
      !isDeepStrictEqual(last.reviewPlan, decision?.reviewPlan) ||
      !preservesDuplicate(previous.decisions, decision))
  )
    throw new Error(pending + " Submit returnToFix from current before continuing.");
  if (settings.local && action !== "plan") {
    const candidate = localCandidate(run, settings);
    if (action === "build" || action === "fix") {
      const tree = freeze(candidate);
      if (decision.tree !== undefined && decision.tree !== tree)
        throw new Error("The supplied tree differs from the local checkout.");
      if (tree === baselineTree(candidate.repo, candidate.baseline))
        throw new Error("The implementer produced no changes.");
      decision = { ...decision, tree };
    } else if (decision.tree) assertFrozen(candidate, decision.tree);
  }
  const updated = apply(previous, decision);
  // Check continuity on new submissions without invalidating old journals.
  if (
    action === "review" &&
    !duplicate &&
    !decision.priorRejection &&
    last?.outcome === "missing" &&
    !preservesReports(previous.decisions, decision, adjudicating)
  )
    throw new Error("Preserve completed required assignments and reports during recovery.");
  if (action === "review" && !decision.priorRejection) {
    const { retained } = reviewEvidence(previous.decisions, decision, adjudicating);
    const requested = disputeTarget(decision);
    if (
      !isDeepStrictEqual(retained, decision.retainedReviews ?? []) ||
      retained.some((ref) => requested?.scopes.some((s) => ref.scopes.includes(s.id)))
    )
      throw new Error("Retain the completed grouped review for every unaffected scope.");
  }
  if (adjudicating && !decision.priorRejection) {
    // An overwritten owner cannot adjudicate their own scope. Count
    // earlier owners too, while permitting a pending retry to finish.
    const target = disputeTarget(adjudicating)!;
    const retry = (decision.reviewPlan as ReviewPlan).assignments.find((a) =>
      isDeepStrictEqual(a.scopes, target.scopes),
    )!;
    for (const saved of previous.decisions) {
      if (
        saved.stage !== decision.stage ||
        saved.round !== decision.round ||
        saved.checkpoint !== decision.checkpoint ||
        !saved.reviewPlan
      )
        continue;
      if (
        (saved.reviewPlan as ReviewPlan).assignments.some(
          (a) => a.reviewerRunId === retry.reviewerRunId,
        )
      )
        throw new Error("Adjudication requires a fresh independent replacement assignment.");
      if (saved === adjudicating) break;
    }
  }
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
  if (action === "deliver") return saveDelivery(run, updated);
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
      ...measurementTotals(measurements, builds.length, true),
      ...(measured ? { model: measured.model, provider: measured.provider } : {}),
    });
  if (decision.outcome === "fail" || updated.flow.stage === "end")
    recordRunSample(run, updated, decision.outcome === "fail" ? "failed" : "passed");
  return updated.flow;
}

function measurementTotals(
  measurements: NonNullable<Decision["measurement"]>[],
  count: number,
  includeDuration = false,
) {
  if (!count || measurements.length !== count) return {};
  const sum = (key: "freshTokens" | "cacheRead" | "durationMs") =>
    measurements.every((m) => m[key] !== undefined)
      ? measurements.reduce((n, m) => n + m[key]!, 0)
      : undefined;
  const freshTokens = sum("freshTokens");
  const cacheRead = sum("cacheRead");
  const durationMs = includeDuration ? sum("durationMs") : undefined;
  return {
    ...(freshTokens === undefined ? {} : { freshTokens }),
    ...(cacheRead === undefined ? {} : { cacheRead }),
    ...(durationMs === undefined ? {} : { durationMs }),
  };
}

function recordRunSample(
  run: string,
  { settings, flow, decisions, startedAt }: State,
  status: "failed" | "passed",
) {
  const builds = flow.history.filter((event) =>
    ["build", "fix"].includes(flow.blueprint.stages[event.stage]!.action),
  );
  const measurements = decisions.filter((d) => d.measurement).map((d) => d.measurement!);
  const model =
    measurements.length === builds.length &&
    measurements.every(
      (m) => m.model === measurements[0]?.model && m.provider === measurements[0]?.provider,
    )
      ? measurements[0]
      : undefined;
  recordDelivery({
    identity: resolve(run),
    revision: flow.history.length,
    complexity: settings.adaptive?.complexity ?? "unknown",
    runtime: "paseo",
    category: "run",
    status,
    retries: builds.filter((event) => flow.blueprint.stages[event.stage]!.action === "fix").length,
    defects: flow.history.filter((event) => event.outcome === "fail").length,
    ...(startedAt !== undefined ? { durationMs: Math.max(0, Date.now() - startedAt) } : {}),
    ...measurementTotals(measurements, builds.length),
    ...(model ? { model: model.model, provider: model.provider } : {}),
  });
}

function saveDelivery(run: string, state: State) {
  save(run, state);
  recordRunSample(run, state, "passed");
  return state.flow;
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

export function showPaseo(run: string, settings: Settings, repo = process.cwd()) {
  return locked(run, () => {
    const state = load(run, settings);
    checkLocalProgress(run, state);
    saveWorkflow(run, state.flow);
    const dispute = recoverableDispute(state);
    const pending = !dispute && pendingRejection(state.flow);
    const last = state.decisions.at(-1);
    const { completed, retained } =
      last?.outcome === "missing" && last.reviewPlan
        ? reviewEvidence(state.decisions, last, dispute)
        : { completed: [], retained: [] };
    const context =
      state.flow.stage === "end" || current(state.flow).action === "deliver"
        ? undefined
        : correctionContext(state);
    return {
      ...(context ? { correctionContext: context } : {}),
      ...(retained.length ? { retainedReviews: retained } : {}),
      ...(completed.length
        ? {
            completedReviews: completed.map(({ assignment, index }) => ({
              attempt: assignment.attempt,
              decisionIndex: index,
            })),
          }
        : {}),
      ...(!pending && state.flow.stage !== "end" && current(state.flow).action === "review"
        ? { reviewFocus: reviewFocus(state.flow, context, repo) }
        : {}),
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
      ...(state.buildGuidanceVersion === 1 &&
      state.flow.stage !== "end" &&
      ["build", "fix"].includes(current(state.flow).action)
        ? { buildGuidance }
        : {}),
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
      ...(dispute ? { nextAction: "adjudicate", dispute: dispute.dispute } : {}),
      ...(state.recoveryPin || settings.local
        ? {
            requiresWorkerIdentity: true,
            routePinned: !!(state.recoveryPin?.routes || settings.local),
          }
        : {}),
    };
  });
}
export function escalatePaseo(run: string, settings: Settings, tree: string, reason: string) {
  return locked(run, () => switchRoute(load(run, settings), tree, reason));
}

function managedRun(requiredFile: string): string | undefined {
  const markerFile = join(dirname(resolve(requiredFile)), managedMarker);
  if (!existsSync(markerFile)) return;
  const marker = read(markerFile);
  if (marker?.version !== 1 || typeof marker.run !== "string" || !marker.run)
    throw new Error("Managed Paseo workflow is not initialized.");
  return marker.run;
}

function readPublicationSettings(requiredFile: string) {
  const settings = read(requiredFile) as Settings;
  if (settings.local !== undefined || settings.workflow_policy?.delivery?.target === "local")
    throw new Error("Local-only workflow policy cannot publish a PR.");
  return settings;
}

function assertDeliveryTree(
  { flow, tree: frozen }: State,
  tree: string | undefined,
): asserts tree is string {
  if (
    (flow.stage !== "end" && current(flow).action !== "deliver") ||
    !isGitOid(tree) ||
    tree !== frozen ||
    flow.index !== flow.checkpoints.length - 1
  )
    throw new Error("Managed Paseo workflow has not reached delivery on the reviewed tree.");
}

export function recordPaseoDelivery(requiredFile: string | undefined, tree: string | undefined) {
  if (!requiredFile) return;
  const run = managedRun(requiredFile);
  if (!run) return;
  locked(run, () => {
    const state = load(run, readPublicationSettings(requiredFile));
    assertDeliveryTree(state, tree);
    const { flow } = state;
    if (flow.stage === "end") return;
    const decision: Decision = {
      stage: flow.stage,
      checkpoint: flow.checkpoints[flow.index]!,
      round: flow.round,
      outcome: "pass",
      tree,
    };
    saveDelivery(run, appendDecision(state, decision, "deliver"));
  });
}

export function validatePaseoPublication(
  requiredFile: string | undefined,
  tree: string | undefined,
  evidence?: { reviewPlan?: unknown; review?: string | undefined; receipts?: unknown },
) {
  if (!requiredFile) return;
  const settings = readPublicationSettings(requiredFile);
  validateSettings(settings);
  const run = managedRun(requiredFile);
  if (!run) {
    // Legacy unmanaged pins can include routing preferences without a managed workflow.
    if (settings.blueprint !== undefined || settings.workflow_policy !== undefined)
      throw new Error("Custom blueprint or policy requires a managed Paseo workflow marker.");
    return;
  }
  return locked(run, () => {
    const state = load(run, settings);
    if (
      state.recoveryPin &&
      !isDeepStrictEqual(pinRecovery(settings, requiredFile), state.recoveryPin)
    )
      throw new Error("Publication requires the original recovery route pin.");
    assertDeliveryTree(state, tree);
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
