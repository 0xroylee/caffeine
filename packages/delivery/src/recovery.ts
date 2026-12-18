import { createHash, randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { localPaseo, type Paseo } from "@caffeine/core/routes/catalog";
import { assertRecoverySelection, escalate, readEvents, selection } from "@caffeine/core/routes/pick";
import type { ResolvedRoute, RoleId } from "@caffeine/core/routes/resolve";
import { current, recovery } from "@caffeine/core/workflow/engine";
import type { Decision, Settings, State } from "./paseo.ts";

const digest = (value: string) => createHash("sha256").update(value).digest("hex");
const text = (v: unknown) => typeof v === "string" && !!v.trim();
export type RecoveryPin = { routes: { file: string; sha256: string } };

export function pinRecovery(settings: Settings, settingsFile?: string): RecoveryPin | undefined {
  if (!settings.adaptive?.recoveryPolicy) return;
  if (!settingsFile) throw new Error("Adaptive recovery requires a settings file and routes.json.");
  const file = join(dirname(resolve(settingsFile)), "routes.json");
  if (!existsSync(file)) throw new Error("Pin routes.json before enabling adaptive recovery.");
  const raw = readFileSync(file, "utf8"),
    pin = JSON.parse(raw);
  if (
    pin.baseline_commit !== settings.baseline_commit ||
    !isDeepStrictEqual(pin.adaptive, settings.adaptive) ||
    (pin.runtime ?? "paseo") !== "paseo" ||
    !pin.routes
  )
    throw new Error("The adaptive settings and route pin disagree.");
  return { routes: { file, sha256: digest(raw) } };
}

function routesFor(state: State) {
  const pin = state.recoveryPin?.routes;
  if (!pin) throw new Error("Escalation requires routes.json pinned at initialization.");
  const raw = readFileSync(pin.file, "utf8");
  if (digest(raw) !== pin.sha256) throw new Error("The pinned routes changed.");
  return { file: pin.file, routes: JSON.parse(raw).routes as Record<RoleId, ResolvedRoute> };
}

function lastBuild(state: State) {
  return state.decisions.findLast((d) =>
    ["build", "fix"].includes(state.flow.blueprint.stages[d.stage]!.action),
  );
}

function separateFixer(state: State) {
  const previous = lastBuild(state);
  return (
    !!previous && state.flow.blueprint.stages[previous.stage]!.worker !== current(state.flow).worker
  );
}
function recoveryAttempt({ flow }: State) {
  return (
    "recovery-" +
    digest(JSON.stringify([flow.checkpoints[flow.index], flow.history.length, flow.tree]))
  );
}

// A failed revised plan, not a second failure by itself, makes a switch eligible.
export function correctionAction(state: State) {
  const budget = recovery(state.flow);
  if (budget.remaining === 0 || budget.reviewRoundsRemaining === 0) return "stop";
  if (!budget.investigate) return separateFixer(state) ? "configured-fixer" : "same-worker";
  const policy = state.settings.adaptive;
  if (
    state.recoveryPin?.routes &&
    policy?.recoveryPolicy?.ineffectiveCorrection === "escalate" &&
    policy.workload?.budget !== "constrained" &&
    lastBuild(state)?.correction
  )
    return "replan-and-escalate";
  return "replan";
}

export function validateRecovery(state: State, decision: Decision) {
  const action = current(state.flow).action;
  if (decision.dispute !== undefined && action !== "review")
    throw new Error("Only a review can be disputed.");
  if (decision.correction !== undefined && action !== "fix")
    throw new Error("Correction evidence belongs to a fix.");
  if (
    decision.workerRunId !== undefined &&
    (!text(decision.workerRunId) || !["build", "fix"].includes(action))
  )
    throw new Error("Worker identity belongs to a build or fix.");
  if (!state.recoveryPin && !state.settings.local) return;
  if ((action === "build" || action === "fix") && !text(decision.workerRunId))
    throw new Error("This workflow requires the implementer's workerRunId.");
  // returnToFix records an earlier rejection, never a new review report.
  if (action === "review" && !decision.priorRejection) {
    const plan = decision.reviewPlan as { implementerRunId?: string } | undefined;
    if (plan?.implementerRunId !== lastBuild(state)?.workerRunId)
      throw new Error("Review must name the actual implementer.");
  }
  if (action !== "fix") return;
  const mode = correctionAction(state);
  if (mode === "stop") return; // The engine reports which budget was spent before advancing.
  const prior = lastBuild(state);
  const same = decision.workerRunId === prior?.workerRunId;
  if (mode === "configured-fixer") {
    if (decision.correction !== undefined)
      throw new Error("No replan requested for the configured fixer.");
    return;
  }
  if (mode === "same-worker") {
    if (!same || decision.correction !== undefined)
      throw new Error("First correction must use the same worker without a replan.");
    return;
  }
  const detail = decision.correction;
  if (!detail || detail.failedTree !== state.flow.tree || !text(detail.cause) || !text(detail.plan))
    throw new Error("Record the failed tree, root cause and revised plan.");
  if (mode === "replan" && !same && !separateFixer(state))
    throw new Error("Replan with the current worker before switching.");
  if (
    mode === "replan-and-escalate" &&
    state.decisions.some((d) => d.workerRunId === decision.workerRunId)
  )
    throw new Error("Use an independent replacement implementer after an ineffective replan.");
}

function builder(state: State) {
  return current(state.flow).worker === "build-mechanical" ? "build-mechanical" : "build";
}

// Verification is checked at dispatch completion only. Later journal entries must
// never reinterpret a previously accepted build when replaying the workflow.
export function verifyBuilder(state: State, decision: Decision) {
  if (!state.recoveryPin) return;
  const isBuild = ["build", "fix"].includes(current(state.flow).action);
  if (!isBuild && decision.outcome !== "fail") return;
  const { file, routes } = routesFor(state);
  const journal = readEvents(file, routes);
  // A failure closes the previous verification window, even on the same tree.
  if (!isBuild)
    return { verifiedThrough: journal.length, recoveryToken: "recovery-" + randomUUID() };
  const cutoff =
    state.decisions.findLast((d) => d.verifiedThrough !== undefined)?.verifiedThrough ?? 0;
  const role = builder(state),
    events = journal.filter((e) => e.role === role);
  const chosen = selection(routes[role], role, events);
  const recent = events.slice(events.findLastIndex((e) => e.kind === "selected") + 1);
  const match = recent.findLast((e) => e.kind === "verified" && e.agentId === decision.workerRunId);
  if (
    !chosen ||
    recent.some((e) => e.kind === "verified" && e.result === "mismatch") ||
    match?.result !== "match" ||
    journal.indexOf(match) < cutoff ||
    (current(state.flow).action === "fix" &&
      (!match.recoveryToken || match.recoveryToken !== state.decisions.at(-1)?.recoveryToken)) ||
    !isDeepStrictEqual(match.route, chosen.route)
  )
    throw new Error("Verify the current pinned build route and worker before advancing.");
  if (current(state.flow).action === "fix" && !separateFixer(state)) {
    const prior = lastBuild(state)?.verifiedRoute;
    if (!prior) throw new Error("Previous worker route evidence is missing.");
    assertRecoverySelection(file, routes, role, recoveryAttempt(state), prior, chosen.route);
  }
  const m = decision.measurement;
  if (m && (m.model !== chosen.route.model || m.provider !== chosen.route.provider))
    throw new Error("Measurement differs from verified route.");
  return { verifiedRoute: chosen.route, verifiedThrough: journal.length };
}

export function switchRoute(state: State, tree: string, reason: string, paseo: Paseo = localPaseo) {
  const { flow } = state;
  if (
    current(flow).action !== "fix" ||
    tree !== flow.tree ||
    correctionAction(state) !== "replan-and-escalate"
  )
    throw new Error("This candidate is not eligible for escalation.");
  const { file, routes } = routesFor(state);
  return escalate(file, routes, builder(state), recoveryAttempt(state), reason, paseo);
}
