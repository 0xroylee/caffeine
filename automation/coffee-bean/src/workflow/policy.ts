export type WorkflowPolicy = {
  review?: { parallel?: boolean; maxReviewers?: number };
  recovery?: {
    maxAttempts?: number;
    reviewRoundsBeforeInvestigation?: number;
    repeatedFailure?: "replan";
  };
  checkpoints?: { strategy?: "adaptive" | "explicit" };
  delivery?: { target?: "local" | "pr" };
};

type ObjectValue = Record<string, unknown>;
const mapping = (value: unknown, path: string): ObjectValue => {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error(`${path}: expected a mapping.`);
  return value as ObjectValue;
};
const allowed: Record<string, readonly string[]> = {
  policy: ["review", "recovery", "checkpoints", "delivery"],
  review: ["parallel", "maxReviewers"],
  recovery: ["maxAttempts", "reviewRoundsBeforeInvestigation", "repeatedFailure"],
  checkpoints: ["strategy"],
  delivery: ["target"],
};
export function parseWorkflowPolicy(value: unknown, path: string): WorkflowPolicy {
  const policy = mapping(value, path);
  for (const [section, raw] of Object.entries(policy)) {
    if (!allowed.policy!.includes(section)) throw new Error(`${path}: unknown field ${section}.`);
    const part = mapping(raw, `${path}.${section}`);
    for (const [key, item] of Object.entries(part)) {
      const at = `${path}.${section}.${key}`;
      if (!allowed[section]!.includes(key)) throw new Error(`${at}: unknown field.`);
      const integer = (max: number) =>
        typeof item === "number" && Number.isInteger(item) && item >= 1 && item <= max;
      const valid =
        key === "parallel"
          ? typeof item === "boolean"
          : key === "maxReviewers"
            ? integer(3)
            : key === "maxAttempts"
              ? integer(1000)
              : key === "reviewRoundsBeforeInvestigation"
                ? integer(100)
                : key === "repeatedFailure"
                  ? item === "replan"
                  : key === "strategy"
                    ? item === "adaptive" || item === "explicit"
                    : key === "target"
                      ? item === "local" || item === "pr"
                      : false;
      if (!valid) throw new Error(`${at}: invalid value.`);
    }
  }
  return policy as WorkflowPolicy;
}
export function mergeWorkflowPolicy(
  repo?: WorkflowPolicy,
  task?: WorkflowPolicy,
): WorkflowPolicy | undefined {
  if (repo === undefined && task === undefined) return undefined;
  const merged: WorkflowPolicy = {};
  for (const key of ["review", "recovery", "checkpoints", "delivery"] as const) {
    if (repo?.[key] !== undefined || task?.[key] !== undefined)
      Object.assign(merged, { [key]: { ...repo?.[key], ...task?.[key] } });
  }
  return merged;
}
