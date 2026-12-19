import type { Task } from "../intake-task/repo-config.ts";
import { runtimeName } from "../shared/runtime-selection.ts";

export const deliveryPreset = {
  name: "delivery",
  description: "Deliver a confirmed change through the existing review gates",
  triggers: ["manual", "ticket.ready", "schedule"],
} as const;

export const presets = [
  deliveryPreset,
  {
    name: "review",
    description: "Review a diff against a brief without changing files",
    triggers: ["manual", "pull_request.opened", "schedule"],
  },
  {
    name: "triage",
    description: "Investigate a ticket and recommend a next step",
    triggers: ["manual", "ticket.created", "schedule"],
  },
] as const;
export type Preset = (typeof presets)[number]["name"];

export function selectPreset(name: string, trigger: string) {
  const preset = presets.find((entry) => entry.name === name);
  if (!preset) throw new Error(`Unknown blueprint: ${name}`);
  if (!(preset.triggers as readonly string[]).includes(trigger))
    throw new Error(`Unsupported trigger for ${name}: ${trigger}`);
  return { name: preset.name, trigger };
}

// A delivery adapter must never accept an advisory preset as a writer.
export function selectDelivery(name: string, trigger: string) {
  const selection = selectPreset(name, trigger);
  if (selection.name !== "delivery") throw new Error("Expected delivery preset.");
  return deliveryPreset.name;
}
// The ticket worker supplies only these task fields; project settings remain effective.
export function ticketTask(input: unknown, host = false): Task {
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw new Error("ticket.ready task must be an object with requiredChecks.");
  const task = input as Record<string, unknown>;
  if (Object.keys(task).some((key) => !["runtime", "reviewScopes", "requiredChecks"].includes(key)))
    throw new Error("ticket.ready task contains an unsupported override.");
  if (
    !Array.isArray(task.requiredChecks) ||
    !(
      task.requiredChecks.length === 0 ||
      (task.requiredChecks.length === 1 && task.requiredChecks[0] === "confirmed-acceptance")
    )
  )
    throw new Error(
      "ticket.ready requiredChecks must be empty or contain only confirmed-acceptance.",
    );
  return { ...task, requiredChecks: host ? [] : ["confirmed-acceptance"] } as Task;
}

export function ticketDeliveryChoice(accepted: string) {
  const field = (label: string) => {
    const matches = [...accepted.matchAll(new RegExp(`^${label}:[ \\t]*(.*)$`, "gim"))];
    if (matches.length > 1) throw new Error("Specify a single " + label.toLowerCase() + ".");
    return matches[0]?.[1]?.trim();
  };
  const runtime = field("Delivery runtime");
  return {
    runtime: runtime === undefined ? undefined : runtimeName(runtime.toLowerCase()),
    blueprint: field("Delivery blueprint") ?? deliveryPreset.name,
    reviewScopes: field("Review scopes"),
  };
}
