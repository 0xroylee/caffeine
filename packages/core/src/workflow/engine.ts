import { randomUUID } from "node:crypto";
import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { parseWorkflowPolicy, type WorkflowPolicy } from "./policy.ts";
import { rejectedReason } from "./correction.ts";
import { selectRuntime } from "../shared/runtime-selection.ts";
import { defaultBlueprint, validateBlueprint, type Blueprint, type Stage } from "./blueprint.ts";

// Adapters own external effects and verify receipts. The engine consumes their
// verified outcomes only. A transition can never launch a worker or publish.
export type Outcome = keyof Stage["next"];
export type Coordination = "controller" | "agent";
export type WorkflowInput = {
  coordination?: Coordination;
  blueprint?: Blueprint | undefined;
  checkpoints: string[];
  requiredChecks: string[];
  runtime: "paseo" | "herdr" | "orca";
  target: "local" | "pr";
  policy?: WorkflowPolicy | undefined;
};
const controllerRun = ({ runtime, coordination }: Pick<WorkflowInput, "runtime" | "coordination">) =>
  coordination === undefined ? runtime !== "paseo" : coordination === "controller";
type Transition = {
  checkpoint: string;
  round: number;
  stage: string;
  outcome: Outcome;
  priorRejection?: true;
  tree?: string;
};
export type Workflow = WorkflowInput & {
  version: 1;
  blueprint: Blueprint;
  index: number;
  round: number;
  stage: string;
  tree?: string;
  history: Transition[];
};

function ids(values: string[], pattern: RegExp) {
  return (
    Array.isArray(values) &&
    values.every((v) => typeof v === "string" && pattern.test(v)) &&
    new Set(values).size === values.length
  );
}

export function createWorkflow(input: WorkflowInput): Workflow {
  if (input.target !== "pr" && input.target !== "local")
    throw new Error("Unknown workflow target.");
  if (input.coordination !== undefined && input.coordination !== "controller" && input.coordination !== "agent")
    throw new Error("Unknown workflow coordination.");
  const policy =
    input.policy === undefined ? undefined : parseWorkflowPolicy(input.policy, "workflow policy");
  if (policy?.delivery?.target && policy.delivery.target !== input.target)
    throw new Error("Workflow target conflicts with the pinned delivery policy.");
  if (input.target === "pr") selectRuntime(input.runtime, "delivery");
  else selectRuntime(input.runtime, "local");
  if (!ids(input.checkpoints, /^[a-zA-Z0-9][a-zA-Z0-9_.:-]*$/) || !input.checkpoints.length)
    throw new Error("Supply distinct checkpoint IDs.");
  if (
    !ids(input.requiredChecks, /^\S(?:[\s\S]*\S)?$/) ||
    (controllerRun(input) && !input.requiredChecks.length)
  )
    throw new Error("Invalid or missing required check IDs.");
  const blueprint = structuredClone(
    input.blueprint === undefined ? defaultBlueprint : input.blueprint,
  );
  validateBlueprint(blueprint, input.requiredChecks);
  return {
    version: 1,
    blueprint,
    checkpoints: [...input.checkpoints],
    requiredChecks: [...input.requiredChecks],
    runtime: input.runtime,
    ...(input.coordination === undefined ? {} : { coordination: input.coordination }),
    target: input.target,
    ...(policy ? { policy: structuredClone(policy) } : {}),
    index: 0,
    round: 1,
    stage: blueprint.start,
    history: [],
  };
}

export function current(flow: Workflow): Stage {
  if (!Object.hasOwn(flow.blueprint.stages, flow.stage))
    throw new Error("Workflow ended or active stage is unknown.");
  return flow.blueprint.stages[flow.stage]!;
}

export function recovery(flow: Workflow) {
  const id = flow.checkpoints[flow.index];
  const failures = flow.history.filter((e) => e.checkpoint === id && e.outcome === "fail");
  const reviews = failures.filter(
    (e) => !e.priorRejection && flow.blueprint.stages[e.stage]!.action === "review",
  );
  const max = flow.policy?.recovery?.maxAttempts;
  const reviewCap = flow.policy?.recovery?.maxReviewRounds;
  // Only a settled review consumes a round. A missing report retains the same freeze.
  const settled =
    reviewCap === undefined
      ? 0
      : flow.history.filter(
          (e) =>
            e.checkpoint === id &&
            flow.blueprint.stages[e.stage]!.action === "review" &&
            !e.priorRejection &&
            e.outcome !== "missing",
        ).length;
  const investigate =
    reviews.length >= (flow.policy?.recovery?.reviewRoundsBeforeInvestigation ?? 3) ||
    failures.length >= 2;
  return {
    ...(reviewCap === undefined ? {} : { reviewRoundsRemaining: Math.max(0, reviewCap - settled) }),
    failures: failures.length,
    remaining: max === undefined ? null : Math.max(0, max - failures.length),
    investigate,
  };
}

export function stageChecks(flow: Workflow, stage = current(flow)): string[] {
  if (stage.action === "qa") return [stage.check!];
  if (stage.action !== "checks") return [];
  const assigned = new Set(
    Object.values(flow.blueprint.stages)
      .filter((s) => s.action === "qa")
      .map((s) => s.check),
  );
  return flow.requiredChecks.filter((id) => !assigned.has(id));
}

// Apply one decision to an already validated snapshot. Keep failed checks,
// evidence supplements and actual review rounds distinct.
function apply(flow: Workflow, outcome: Outcome, tree?: string, priorRejection?: true): Transition {
  const stage = current(flow);
  const checkpoint = flow.checkpoints[flow.index]!;
  if (stage.action === "fix") {
    const budget = recovery(flow);
    if (budget.reviewRoundsRemaining === 0)
      throw new Error("Review round limit reached. Preserve the frozen evidence.");
    if (budget.remaining === 0)
      throw new Error("Attempt budget exhausted. Preserve the frozen evidence.");
  }
  // A local worker has already used an attempt even if its fix produced
  // a rejected tree. Stay in fix, including when reconstructing the journal.
  const ineffective =
    controllerRun(flow) &&
    stage.action === "fix" &&
    outcome === "fail" &&
    tree &&
    rejectedReason(flow, tree);
  if (!ineffective && !Object.hasOwn(stage.next, outcome))
    throw new Error("Invalid outcome for " + flow.stage);
  if (stage.action === "plan") {
    if (tree !== undefined) throw new Error("Planning cannot attest to a candidate.");
  } else {
    if (!tree || !/^[a-f0-9]{40}$/.test(tree)) throw new Error("A full Git tree ID is required.");
    if (stage.action === "build" || stage.action === "fix") flow.tree = tree;
    else if (tree !== flow.tree) throw new Error("Evidence does not match the frozen tree.");
  }
  if (priorRejection && (outcome !== "fail" || !pendingRejection(flow)))
    throw new Error("No previously rejected candidate waiting for verification.");
  const record: Transition = {
    ...(priorRejection ? { priorRejection: true } : {}),
    checkpoint,
    round: flow.round,
    stage: flow.stage,
    outcome,
    ...(tree ? { tree } : {}),
  };
  if (!ineffective) flow.stage = stage.next[outcome]!;
  if (stage.action === "review" && !priorRejection) {
    if (outcome === "fail") flow.round++;
    if (outcome === "pass" && flow.index + 1 < flow.checkpoints.length) {
      flow.index++;
      flow.round = 1;
      flow.stage = Object.keys(flow.blueprint.stages).find(
        (id) => flow.blueprint.stages[id]!.action === "build",
      )!;
      delete flow.tree;
    }
  }
  return record;
}

// Reconstruct the cursor from recorded events. Never accept a saved 'end'
// merely because a file says so. Publication still needs independent evidence.
export function validateWorkflow(value: Workflow): void {
  if (value?.version !== 1 || !Array.isArray(value.history) || !value.blueprint)
    throw new Error("Invalid workflow snapshot.");
  const replay = createWorkflow(value);
  for (const event of value.history)
    replay.history.push(apply(replay, event.outcome, event.tree, event.priorRejection));
  if (!isDeepStrictEqual(replay, value))
    throw new Error("Workflow history and current stage disagree.");
}

// Older controllers could accept a rejected fix. Keep historical decisions
// replayable and preserve any in-flight review that already recorded evidence.
export function pendingRejection(flow: Workflow) {
  if (!flow.tree || flow.stage === "end") return;
  if (["checks", "qa", "review"].includes(current(flow).action))
    return rejectedReason(flow, flow.tree);
}

export function step(
  flow: Workflow,
  outcome: Outcome,
  tree?: string,
  priorRejection?: true,
): Workflow {
  validateWorkflow(flow);
  const next = { ...flow, history: [...flow.history] };
  next.history.push(apply(next, outcome, tree, priorRejection));
  return next;
}

// This is the read-only projection for the terminal board. Each adapter keeps
// its own durable effect claims and can rebuild the projection after restart.
export function saveWorkflow(run: string, flow: Workflow) {
  validateWorkflow(flow);
  const file = join(run, "workflow.json");
  const bytes = JSON.stringify(flow, null, 2) + "\n";
  try {
    if (readFileSync(file, "utf8") === bytes) return;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  const temp = file + "." + randomUUID();
  try {
    writeFileSync(temp, bytes, { flag: "wx", mode: 0o600 });
    renameSync(temp, file);
  } finally {
    rmSync(temp, { force: true });
  }
}
export function readWorkflow(run: string): Workflow | undefined {
  let text: string;
  try {
    text = readFileSync(join(run, "workflow.json"), "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return;
    throw e;
  }
  const flow = JSON.parse(text);
  validateWorkflow(flow);
  return flow;
}
