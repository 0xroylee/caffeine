import { isDeepStrictEqual } from "node:util";
import { readReports, reportVerdict, type ReviewPlan } from "@caffeine/core/intake-task/checkpoint-review";
import type { Decision } from "./paseo.ts";

function reportsFor(decision: Decision, plan: ReviewPlan) {
  const reports = readReports(decision.review);
  if (!reports) throw new Error("A readable review report bundle is required.");
  for (const [attempt, report] of Object.entries(reports)) {
    const assignment = plan.assignments.find((a) => a.attempt === attempt);
    if (!assignment || !reportVerdict(plan.tree, report, assignment, plan))
      throw new Error("Review report has an unassigned attempt or invalid metadata.");
  }
  return reports;
}

export function validateDispute(decision: Decision, plan: ReviewPlan): void {
  const dispute = decision.dispute;
  if (
    decision.outcome !== "missing" ||
    !dispute ||
    typeof dispute.attempt !== "string" ||
    typeof dispute.reason !== "string" ||
    !dispute.reason.trim()
  )
    throw new Error("A missing decision requires a disputed attempt and reason.");
  const reports = reportsFor(decision, plan);
  const target = plan.assignments.find((a) => a.attempt === dispute.attempt);
  if (
    !target ||
    target.mode !== "required" ||
    reportVerdict(plan.tree, reports[target.attempt], target, plan) !== "NEEDS_CHANGES"
  )
    throw new Error("Dispute must identify a required blocking review.");
  for (const assignment of plan.assignments) {
    if (
      assignment.mode === "required" &&
      assignment.attempt !== target.attempt &&
      reportVerdict(plan.tree, reports[assignment.attempt], assignment, plan) !== "PASS"
    )
      throw new Error("All other required reviews must pass.");
  }
}

export function validateAdjudication(original: Decision, decision: Decision): void {
  const plan = original.reviewPlan as ReviewPlan;
  const next = decision.reviewPlan as ReviewPlan;
  validateDispute(original, plan);
  if (decision.dispute !== undefined)
    throw new Error("An adjudication cannot declare another dispute.");
  if (
    !next ||
    !Array.isArray(next.assignments) ||
    original.stage !== decision.stage ||
    original.checkpoint !== decision.checkpoint ||
    original.round !== decision.round ||
    original.tree !== decision.tree ||
    !isDeepStrictEqual(original.receipts, decision.receipts)
  )
    throw new Error("Adjudication must preserve the original candidate and receipts.");
  const { assignments: oldAssignments, ...oldPlan } = plan;
  const { assignments: newAssignments, ...newPlan } = next;
  if (!isDeepStrictEqual(oldPlan, newPlan) || oldAssignments.length !== newAssignments.length)
    throw new Error("Adjudication must preserve the review plan.");
  const attempt = original.dispute!.attempt;
  const target = oldAssignments.find((a) => a.attempt === attempt)!;
  const unchanged = oldAssignments.filter((a) => a.attempt !== attempt);
  for (const assignment of unchanged) {
    if (!newAssignments.some((a) => isDeepStrictEqual(a, assignment)))
      throw new Error("Adjudication changed an unaffected assignment.");
  }
  const replacements = newAssignments.filter(
    (a) => !unchanged.some((old) => isDeepStrictEqual(old, a)),
  );
  const replacement = replacements[0];
  if (
    replacements.length !== 1 ||
    !replacement ||
    typeof replacement.reviewerRunId !== "string" ||
    !replacement.reviewerRunId ||
    typeof replacement.attempt !== "string" ||
    !replacement.attempt ||
    replacement.reviewerRunId === plan.implementerRunId ||
    oldAssignments.some(
      (a) => a.reviewerRunId === replacement.reviewerRunId || a.attempt === replacement.attempt,
    ) ||
    !isDeepStrictEqual(
      { ...replacement, reviewerRunId: target.reviewerRunId, attempt: target.attempt },
      target,
    )
  )
    throw new Error("Adjudication requires a fresh independent replacement assignment.");
  const oldReports = reportsFor(original, plan);
  const newReports = decision.review === undefined ? {} : reportsFor(decision, next);
  for (const [key, value] of Object.entries(oldReports)) {
    if (key !== attempt && newReports[key] !== value)
      throw new Error("Adjudication must preserve unaffected reports.");
  }
}
