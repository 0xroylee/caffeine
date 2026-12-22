const stringOption = { type: "string" } as const;

export function invalidPrHandoffTrigger(options: {
  "pr-handoff"?: string | undefined;
  schedule?: string | undefined;
  trigger?: string | undefined;
}) {
  return options["pr-handoff"] !== undefined && (!options["pr-handoff"] ||
    options.schedule !== undefined ||
    (options.trigger !== undefined && options.trigger !== "manual"));
}

export const workflowArgs = {
  repo: stringOption,
  task: stringOption,
  runtime: stringOption,
  trigger: stringOption,
  schedule: stringOption,
  "event-id": stringOption,
  json: { type: "boolean" },
} as const;

export const deliveryArgs = {
  ...workflowArgs,
  run: stringOption,
  brief: stringOption,
  coordination: stringOption,
  checks: stringOption,
  "implementer-pane": stringOption,
  "reviewer-pane": { type: "string", multiple: true },
  checkpoints: stringOption,
  "max-attempts": stringOption,
  "wait-ms": stringOption,
  "pr-handoff": stringOption,
} as const;
