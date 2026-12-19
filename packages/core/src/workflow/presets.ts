import catalog from "../../../../blueprints/presets.json" with { type: "json" };
import type { Task } from "../intake-task/repo-config.ts";
import { runtimeName } from "../shared/runtime-selection.ts";

export const deliveryPresetName = "delivery";
export type Preset = typeof deliveryPresetName | "review" | "triage";
export const presets = catalog as readonly {
  name: Preset;
  description: string;
  triggers: readonly string[];
}[];

export function selectPreset(name: string, trigger: string) {
  const preset = presets.find((entry) => entry.name === name);
  if (!preset) throw new Error(`Unknown blueprint: ${name}`);
  if (!preset.triggers.includes(trigger))
    throw new Error(`Unsupported trigger for ${name}: ${trigger}`);
  return { name: preset.name, trigger };
}

// A delivery adapter must never accept an advisory preset as a writer.
export function selectDelivery(name: string, trigger: string) {
  const { name: preset } = selectPreset(name, trigger);
  if (preset !== deliveryPresetName) throw new Error("Expected delivery preset.");
  return preset;
}
// The ticket worker supplies only these task fields; project settings remain effective.
export function ticketTask(input: unknown, host = false): Task {
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw new Error("ticket.ready task must be an object with requiredChecks.");
  const task = input as Record<string, unknown>;
  if (Object.keys(task).some((key) => !["runtime", "reviewScopes", "requiredChecks"].includes(key)))
    throw new Error("ticket.ready task contains an unsupported override.");
  const { requiredChecks } = task;
  if (
    !Array.isArray(requiredChecks) ||
    requiredChecks.length > 1 ||
    (requiredChecks.length === 1 && requiredChecks[0] !== "confirmed-acceptance")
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
    blueprint: field("Delivery blueprint") ?? deliveryPresetName,
    reviewScopes: field("Review scopes"),
  };
}
