import { checkTarget, deliveryRuntime, selectRuntime } from "../shared/runtime-selection.ts";
import type { ReviewScope } from "./repo-config.ts";

export type ScopeSetting = Pick<ReviewScope, "id"> & {
  mode?: ReviewScope["mode"] | "disabled";
  focus?: string;
};
type Assignment = {
  reviewerRunId: string;
  attempt: string;
  mode: ReviewScope["mode"];
  scopes: Pick<ReviewScope, "id" | "focus">[];
};
export type ReviewPlan = {
  checkpoint: string;
  round: number;
  baseline_commit: string;
  tree: string;
  implementerRunId: string;
  assignments: Assignment[];
  skipped?: Record<string, string>;
};
export type ReviewResult = {
  verdict: "PASS" | "NEEDS_CHANGES" | "INSUFFICIENT_EVIDENCE";
  reason?: string;
  checks?: string[];
};
export type GateInput = {
  tree?: string | undefined;
  review?: string | undefined;
  reviewPlan?: ReviewPlan | null | undefined;
  required?:
    | {
        runtime?: string;
        workflow_policy?: { delivery?: { target?: string } };
        baseline_commit?: string;
        required_checks?: string[];
        review_scopes?: ScopeSetting[];
      }
    | undefined;
  receipts?:
    | Array<{
        required_check: string;
        baseline_commit: string;
        candidate_tree: string;
        status: string;
      }>
    | undefined;
};
export const isGitOid = (value: unknown): value is string =>
  typeof value === "string" && /^[0-9a-f]{40}$/.test(value);
const id = (v: unknown): v is string =>
  typeof v === "string" && /^[a-zA-Z0-9][a-zA-Z0-9_.:-]*$/.test(v);
const text = (v: unknown) => typeof v === "string" && !!v.trim();
const gap = (reason: string): ReviewResult => ({ verdict: "INSUFFICIENT_EVIDENCE", reason });

// Assignments come from the pre-dispatch plan, never inferred from returned reports.
export function validPlan(plan: ReviewPlan, settings: ScopeSetting[]): boolean {
  if (
    !plan ||
    !id(plan.checkpoint) ||
    !isGitOid(plan.tree) ||
    !isGitOid(plan.baseline_commit) ||
    !Number.isSafeInteger(plan.round) ||
    plan.round < 1 ||
    !id(plan.implementerRunId) ||
    !Array.isArray(plan.assignments) ||
    plan.assignments.length > 3 ||
    !Array.isArray(settings) ||
    (plan.skipped !== undefined &&
      (!plan.skipped || typeof plan.skipped !== "object" || Array.isArray(plan.skipped)))
  )
    return false;
  const actors = new Set([plan.implementerRunId]);
  const attempts = new Set<string>();
  const scopes = new Map<string, ScopeSetting>();
  for (const a of plan.assignments) {
    if (
      !a ||
      !id(a.reviewerRunId) ||
      actors.has(a.reviewerRunId) ||
      !id(a.attempt) ||
      attempts.has(a.attempt) ||
      !["required", "advisory"].includes(a.mode) ||
      !Array.isArray(a.scopes) ||
      !a.scopes.length
    )
      return false;
    actors.add(a.reviewerRunId);
    attempts.add(a.attempt);
    for (const s of a.scopes) {
      if (
        !s ||
        typeof s.id !== "string" ||
        !/^[a-z][a-z0-9-]*$/.test(s.id) ||
        !text(s.focus) ||
        scopes.has(s.id) ||
        Object.hasOwn(plan.skipped ?? {}, s.id)
      )
        return false;
      scopes.set(s.id, { id: s.id, focus: s.focus, mode: a.mode });
    }
  }
  if (scopes.get("correctness")?.mode !== "required") return false;
  return settings.every((s) => {
    if (!s || !id(s.id)) return false;
    const assigned = scopes.get(s.id);
    if (s.mode === "disabled") return !assigned;
    if (!assigned) return Object.hasOwn(plan.skipped ?? {}, s.id) && text(plan.skipped?.[s.id]);
    return (
      (s.mode === undefined || s.mode === assigned.mode) &&
      (s.focus === undefined || s.focus === assigned.focus)
    );
  });
}

export function readReports(raw?: string): Record<string, string> | undefined {
  try {
    const parsed = JSON.parse(raw ?? "");
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed;
  } catch {
    // An unreadable bundle leaves required evidence open.
  }
  return undefined;
}

const verdictLines = ["VERDICT: PASS", "VERDICT: NEEDS_CHANGES", "VERDICT: INSUFFICIENT_EVIDENCE"];

export function reportDefect(
  tree: string,
  report?: string,
  assignment?: Assignment,
  plan?: ReviewPlan,
): string | undefined {
  const lines = typeof report === "string" ? report.trimEnd().split(/\r?\n/) : [];
  function fieldDefect(label: string, expected: string[], detail = "", last = false) {
    const found = lines.filter((line) => line.startsWith(label + ":"));
    const line = found[0];
    if (
      line !== undefined &&
      found.length === 1 &&
      expected.includes(line.trimEnd()) &&
      (!last || line === lines.at(-1))
    )
      return;
    const shape = expected.map((value) => JSON.stringify(value)).join(" or ");
    const guidance = `Expected ${shape}${detail}.`;
    if (line === undefined) return `Missing ${label} line. ${guidance}`;
    if (found.length > 1)
      return `Duplicate ${label} line ${JSON.stringify(found[1]!.slice(0, 200))}. ${guidance}`;
    return `Malformed ${label} line ${JSON.stringify(line.slice(0, 200))}. ${guidance}`;
  }
  if (assignment) {
    if (!plan) return "Review-assignment requires the saved review plan.";
    const defect =
      fieldDefect(
        "Review-assignment",
        [`Review-assignment: ${plan.checkpoint} ${plan.round} ${assignment.reviewerRunId} ${assignment.mode}`],
        " (checkpoint ID, round, reviewer run ID, mode)",
      ) ||
      fieldDefect("Review-attempt", [`Review-attempt: ${assignment.attempt}`]) ||
      fieldDefect("Review-scopes", [`Review-scopes: ${assignment.scopes.map((s) => s.id).join(",")}`]);
    if (defect) return defect;
  }
  return (
    fieldDefect("Reviewed-tree", [`Reviewed-tree: ${tree}`]) ||
    fieldDefect("VERDICT", verdictLines, " as the final line", true)
  );
}

export function reportVerdict(
  tree: string,
  report?: string,
  assignment?: Assignment,
  plan?: ReviewPlan,
): ReviewResult["verdict"] | undefined {
  if (typeof report !== "string" || reportDefect(tree, report, assignment, plan)) return;
  const trimmed = report.trimEnd();
  return trimmed.slice(trimmed.lastIndexOf("\n") + "\nVERDICT: ".length) as ReviewResult["verdict"];
}

export function checkpointReview(
  plan: ReviewPlan,
  tree: string,
  baseline: string,
  settings: ScopeSetting[],
  raw?: string,
): ReviewResult {
  if (!validPlan(plan, settings) || plan.tree !== tree || plan.baseline_commit !== baseline)
    return gap("Supply the saved assignments for this baseline, checkpoint and tree.");
  const reports = readReports(raw);
  let incomplete = false;
  for (const a of plan.assignments) {
    if (a.mode === "advisory") continue;
    const verdict = reportVerdict(tree, reports?.[a.attempt], a, plan);
    if (verdict === "NEEDS_CHANGES")
      return { verdict, reason: "Required review found a blocker: " + a.attempt };
    if (verdict !== "PASS") incomplete = true;
  }
  return incomplete ? gap("Complete the missing or stale required reviews.") : { verdict: "PASS" };
}

// Managed delivery also requires a PR-compatible runtime and output target.
export function checkAcceptance(input: GateInput): ReviewResult {
  const { required } = input;
  try {
    if (required?.workflow_policy?.delivery?.target === "pr")
      selectRuntime(required.runtime ?? "paseo", "delivery");
    else deliveryRuntime(required?.runtime);
    checkTarget("delivery", required?.workflow_policy?.delivery?.target);
  } catch (error) {
    return gap((error as Error).message);
  }
  return checkEvidence(input);
}

// The local controller can use the evidence rules without entering publication.
export function checkEvidence({
  tree,
  review,
  reviewPlan,
  required,
  receipts,
}: GateInput): ReviewResult {
  if (!isGitOid(tree)) return gap("The final review must identify the current candidate tree.");
  let result: ReviewResult;
  if (reviewPlan !== undefined || required?.review_scopes !== undefined) {
    if (!reviewPlan) return gap("Missing checkpoint review plan.");
    result = checkpointReview(
      reviewPlan,
      tree,
      required?.baseline_commit ?? "",
      required?.review_scopes ?? [],
      review,
    );
  } else {
    const verdict = reportVerdict(tree, review);
    if (!verdict) return gap("The final review must identify the current candidate tree.");
    if (verdict === "NEEDS_CHANGES")
      return { verdict, reason: "The final review has confirmed blockers." };
    result =
      verdict === "PASS" ? { verdict } : gap("The final review must end with VERDICT: PASS.");
  }
  if (result.verdict === "NEEDS_CHANGES") return result;
  const ids = required?.required_checks;
  if (
    !isGitOid(required?.baseline_commit) ||
    !Array.isArray(ids) ||
    !ids.every((id) => typeof id === "string" && id.trim() && id === id.trim())
  ) {
    return gap("Supply the baseline and required check IDs from the confirmed brief.");
  }
  if (!Array.isArray(receipts)) return gap("Supply the project check receipts for the candidate.");

  const failed: string[] = [];
  const missing: string[] = [];
  for (const id of new Set(ids)) {
    const current = receipts.filter(
      (r) =>
        r?.required_check === id &&
        r.baseline_commit === required.baseline_commit &&
        r.candidate_tree === tree,
    );
    if (current.some((r) => r.status === "FAIL")) failed.push(id);
    else if (!current.length || !current.every((r) => r.status === "PASS")) missing.push(id);
  }
  if (failed.length)
    return { verdict: "NEEDS_CHANGES", reason: "Required checks failed.", checks: failed };
  if (missing.length)
    return { ...gap("Rerun required checks for this candidate."), checks: missing };
  return result;
}
