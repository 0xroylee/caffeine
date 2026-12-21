const stringOption = { type: "string" } as const;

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
