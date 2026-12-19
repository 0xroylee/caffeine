import { createHash } from "node:crypto";

// Coordinator guidance sits outside the blueprint digest so existing runs still replay.
export const planningGuidance =
  "For each consequential choice, compare two viable approaches against the same requirements and failure cases. " +
  "Record the simplest viable choice, deciding evidence and what would change the decision. For a single clear fix, give the reason and direct check. " +
  "For file effects, cover denied writes, path aliases and supported failures. Check the reported outcome and remaining state.";

// Keep this version stable for saved Paseo assignments. Herdr stores the text.
export const buildGuidance =
  "Before handoff, compare the actual change with the acceptance cases. For a risky transition, prepare a valid control and vary the condition most likely to break it. " +
  "For recovery, interrupt before and after the effect. Mix completed and pending work, swap which item retries and verify preserved state plus the next action. " +
  "Reuse existing coverage. Give the coordinator the check and any gap for verification.";

export type Action = "plan" | "build" | "checks" | "qa" | "review" | "fix" | "deliver";
export type Stage = {
  action: Action;
  worker: string;
  label: string;
  prompt: string;
  next: Partial<Record<"pass" | "fail" | "missing", string>>;
  check?: string;
};
export type Blueprint = {
  version: 1;
  start: string;
  stages: Record<string, Stage>;
  digest: string;
};

type Obj = Record<string, unknown>;
const error = (message: string): never => {
  throw new Error(`blueprint: ${message}`);
};
const object = (value: unknown, where: string): Obj =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Obj)
    : error(`${where} must be a mapping.`);
const fields = (value: Obj, allowed: string[], where: string) => {
  for (const key of Object.keys(value))
    if (!allowed.includes(key)) error(`unsupported ${where} field ${key}.`);
};
const str = (value: unknown, where: string): string =>
  typeof value === "string" && value.trim() && value === value.trim()
    ? value
    : error(`${where} must be a nonempty trimmed string.`);
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object")
    return `{${Object.keys(value)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical((value as Obj)[k])}`)
      .join(",")}}`;
  return JSON.stringify(value);
}
function complete(start: string, stages: Record<string, Stage>): Blueprint {
  const content = { version: 1 as const, start, stages };
  return { ...content, digest: createHash("sha256").update(canonical(content)).digest("hex") };
}
const actionWorkers: Record<Action, readonly string[]> = {
  plan: ["plan", "plan-specialist"],
  build: ["build", "build-mechanical"],
  checks: ["coordinator-long"],
  qa: ["coordinator-long"],
  review: ["review"],
  fix: ["build", "build-mechanical"],
  deliver: ["coordinator-long"],
};
const defaults: Record<string, Stage> = {
  plan: {
    action: "plan",
    worker: "plan",
    label: "Plan",
    prompt: "Plan the task.",
    next: { pass: "build" },
  },
  build: {
    action: "build",
    worker: "build",
    label: "Build",
    prompt: "Implement the task.",
    next: { pass: "checks" },
  },
  checks: {
    action: "checks",
    worker: "coordinator-long",
    label: "Checks",
    prompt: "Run the required checks.",
    next: { pass: "review", fail: "fix" },
  },
  review: {
    action: "review",
    worker: "review",
    label: "Review",
    prompt: "Review the candidate.",
    next: { pass: "deliver", fail: "fix", missing: "review" },
  },
  fix: {
    action: "fix",
    worker: "build",
    label: "Fix",
    prompt: "Fix the findings.",
    next: { pass: "checks" },
  },
  deliver: {
    action: "deliver",
    worker: "coordinator-long",
    label: "Deliver",
    prompt: "Deliver the reviewed candidate.",
    next: { pass: "end" },
  },
};
export const defaultBlueprint: Blueprint = complete("plan", defaults);

/** Resolve only the executable flat-leaf subset shared by Open Factory Spec 0.1 and 0.2.0. */
export function resolveBlueprint(
  raw: unknown,
  requiredChecks: readonly string[],
  workers: readonly string[],
): Blueprint {
  if (raw === undefined) return defaultBlueprint;
  const root = object(raw, "root");
  fields(root, ["worker", "start", "stages"], "root");
  if (str(root.worker, "worker") !== "coordinator-long" || !workers.includes("coordinator-long"))
    error("root worker must be the committed coordinator-long foreman.");
  const start = object(root.start, "start");
  fields(start, ["to"], "start");
  const startId = str(start.to, "start.to");
  const source = object(root.stages, "stages");
  const stages: Record<string, Stage> = Object.create(null);
  for (const [id, value] of Object.entries(source)) {
    if (!id.trim() || id.includes("/") || ["start", "end", "foreman"].includes(id))
      error(`invalid stage name ${id}.`);
    const item = object(value, id);
    fields(item, ["worker", "displayName", "prompt", "to", "x-caffeine"], id);
    const worker = str(item.worker, `${id}.worker`);
    if (!workers.includes(worker)) error(`${id} references unknown worker ${worker}.`);
    const ext = object(item["x-caffeine"], `${id}.x-caffeine`);
    fields(ext, ["action", "check"], `${id}.x-caffeine`);
    const action = str(ext.action, `${id}.action`) as Action;
    if (!["plan", "build", "checks", "qa", "review", "fix", "deliver"].includes(action))
      error(`${id} has unsupported action.`);
    if (!actionWorkers[action].includes(worker))
      error(`${id} worker ${worker} is incompatible with ${action}.`);
    const check = ext.check === undefined ? undefined : str(ext.check, `${id}.check`);
    if (action === "qa" ? !check || !requiredChecks.includes(check) : check !== undefined)
      error(`${id} must use a registered required check only for qa.`);
    const next: Stage["next"] = {};
    if (typeof item.to === "string") next.pass = str(item.to, `${id}.to`);
    else if (Array.isArray(item.to) && item.to.length)
      for (const edge of item.to) {
        const e = object(edge, `${id}.to`);
        fields(e, ["stage", "when"], `${id}.to`);
        const when = str(e.when, `${id}.when`);
        if (!(when === "pass" || when === "fail" || when === "missing"))
          error(`${id} has unsupported outcome ${when}.`);
        const outcome = when as "pass" | "fail" | "missing";
        if (next[outcome] !== undefined) error(`${id} has duplicate outcome ${outcome}.`);
        next[outcome] = str(e.stage, `${id}.stage`);
      }
    else error(`${id}.to must be a target or ordered edges.`);
    stages[id] = {
      action,
      worker,
      label: item.displayName == null ? id : str(item.displayName, `${id}.displayName`),
      prompt: str(item.prompt, `${id}.prompt`),
      next,
      ...(check === undefined ? {} : { check }),
    };
  }
  if (!Object.hasOwn(stages, startId)) error("start references an unknown stage.");
  for (const [id, stage] of Object.entries(stages))
    for (const target of Object.values(stage.next))
      if (target !== "end" && !Object.hasOwn(stages, target))
        error(`${id} references unknown stage ${target}.`);
  const byAction = (action: Action) =>
    Object.entries(stages)
      .filter(([, s]) => s.action === action)
      .map(([id]) => id);
  for (const action of ["build", "checks", "review", "fix", "deliver"] as const)
    if (byAction(action).length !== 1) error(`requires exactly one ${action} stage.`);
  if (byAction("plan").length > 1) error("allows at most one plan stage.");
  const [build] = byAction("build"),
    [checks] = byAction("checks"),
    [review] = byAction("review"),
    [fix] = byAction("fix"),
    [deliver] = byAction("deliver");
  const seen = new Set<string>();
  let id = startId;
  const order: Action[] = [];
  while (id !== "end") {
    if (seen.has(id)) error("success path has a cycle.");
    seen.add(id);
    const stage = stages[id]!;
    order.push(stage.action);
    if (!stage.next.pass) error(`${id} needs a pass transition.`);
    const allowed =
      stage.action === "review"
        ? ["pass", "fail", "missing"]
        : ["checks", "qa"].includes(stage.action)
          ? ["pass", "fail"]
          : ["pass"];
    if (Object.keys(stage.next).some((key) => !allowed.includes(key)))
      error(`${id} has an unsupported outcome.`);
    if (["checks", "qa", "review"].includes(stage.action) && stage.next.fail !== fix)
      error(`${id} must send failures to fix.`);
    if (stage.action === "review" && stage.next.missing !== id)
      error("review must retain missing evidence on review.");
    id = stage.next.pass!;
  }
  const expected = [
    ...(byAction("plan").length ? ["plan"] : []),
    "build",
    "checks",
    ...byAction("qa").map(() => "qa"),
    "review",
    "deliver",
  ];
  if (
    order.join(",") !== expected.join(",") ||
    stages[fix!]!.next.pass !== checks ||
    Object.keys(stages[fix!]!.next).join(",") !== "pass"
  )
    error("required build, checks, qa, review, deliver and fix order is invalid.");
  if (seen.size + 1 !== Object.keys(stages).length || seen.has(fix!))
    error("unreachable or unexpected stages.");
  if (!seen.has(build!) || !seen.has(review!) || !seen.has(deliver!))
    error("required stages are unreachable.");
  return complete(startId, stages);
}

/** Validate an untrusted persisted graph, including all normalized fields and its digest. */
export function validateBlueprint(value: Blueprint, requiredChecks: readonly string[]): void {
  const root = object(value, "persisted blueprint");
  fields(root, ["version", "start", "stages", "digest"], "persisted blueprint");
  if (root.version !== 1) error("unsupported persisted version.");
  const digest = str(root.digest, "digest");
  if (!/^[a-f0-9]{64}$/.test(digest)) error("invalid digest.");
  const source = object(root.stages, "persisted stages");
  const stages: Record<string, unknown> = Object.create(null);
  const workers = new Set(["coordinator-long"]);
  for (const [id, value] of Object.entries(source)) {
    const stage = object(value, id);
    fields(stage, ["action", "worker", "label", "prompt", "next", "check"], id);
    const worker = str(stage.worker, `${id}.worker`);
    workers.add(worker);
    const next = object(stage.next, `${id}.next`);
    const to = Object.entries(next).map(([when, target]) => ({ when, stage: target }));
    stages[id] = {
      worker,
      displayName: stage.label,
      prompt: stage.prompt,
      to,
      "x-caffeine": {
        action: stage.action,
        ...(Object.hasOwn(stage, "check") ? { check: stage.check } : {}),
      },
    };
  }
  const resolved = resolveBlueprint(
    { worker: "coordinator-long", start: { to: root.start }, stages },
    requiredChecks,
    [...workers],
  );
  if (canonical(value) !== canonical(resolved))
    error("persisted graph or digest does not match its validated contents.");
}
