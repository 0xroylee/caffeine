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
const id = (v: unknown): v is string =>
  typeof v === "string" && /^[a-zA-Z0-9][a-zA-Z0-9_.:-]*$/.test(v);
const text = (v: unknown) => typeof v === "string" && !!v.trim();
const gap = (reason: string): ReviewResult => ({ verdict: "INSUFFICIENT_EVIDENCE", reason });

// Assignments come from the pre-dispatch plan, never inferred from returned reports.
export function validPlan(plan: ReviewPlan, settings: ScopeSetting[]): boolean {
  if (
    !plan ||
    !id(plan.checkpoint) ||
    !/^[0-9a-f]{40}$/.test(plan.tree) ||
    !/^[0-9a-f]{40}$/.test(plan.baseline_commit) ||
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

export function reportVerdict(
  tree: string,
  report?: string,
  assignment?: Assignment,
  plan?: ReviewPlan,
) {
  if (typeof report !== "string") return;
  const lines = report.trimEnd().split(/\r?\n/);
  function single(label: string, value: string) {
    const found = lines.filter((line) => line.startsWith(label + ":"));
    return found.length === 1 && found[0]!.trimEnd() === label + ": " + value;
  }
  if (
    !single("Reviewed-tree", tree) ||
    lines.filter((line) => line.startsWith("VERDICT:")).length !== 1
  )
    return;
  if (
    assignment &&
    (!plan ||
      !single(
        "Review-assignment",
        [plan.checkpoint, plan.round, assignment.reviewerRunId, assignment.mode].join(" "),
      ) ||
      !single("Review-attempt", assignment.attempt) ||
      !single("Review-scopes", assignment.scopes.map((s) => s.id).join(",")))
  )
    return;
  const last = lines.at(-1);
  if (last === "VERDICT: PASS") return "PASS";
  if (last === "VERDICT: NEEDS_CHANGES") return "NEEDS_CHANGES";
  if (last === "VERDICT: INSUFFICIENT_EVIDENCE") return "INSUFFICIENT_EVIDENCE";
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
