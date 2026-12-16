import { Cron } from "effect";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { resolveBaseline } from "../intake-task/repo-config.ts";
import { selectPreset } from "./presets.ts";

type TriggerOptions = {
  trigger?: string | undefined;
  schedule?: string | undefined;
  eventId?: string | undefined;
};

function resolveTrigger(name: string, options: TriggerOptions, now: Date) {
  const { schedule, eventId } = options;
  const trigger = options.trigger ?? (schedule === undefined ? "manual" : "schedule");
  const selection = selectPreset(name, trigger);
  if (trigger === "manual") {
    if (schedule !== undefined || eventId !== undefined)
      throw new Error("Manual work takes no schedule or event ID.");
    return { selection };
  }
  if (trigger === "ticket.ready")
    throw new Error("Use the managed delivery queue for ticket.ready after approval.");
  if (trigger === "schedule") {
    if (eventId !== undefined || !schedule || schedule.trim().split(/\s+/).length !== 5)
      throw new Error("Supply a five-field UTC schedule without an event ID.");
    const minute = new Date(Math.floor(now.getTime() / 60000) * 60000);
    const due = Cron.match(Cron.parseUnsafe(schedule, "UTC"), minute);
    return {
      selection,
      schedule: { expression: schedule, timezone: "UTC", due },
      id: minute.toISOString(),
    };
  }
  if (schedule !== undefined || !eventId?.trim())
    throw new Error("A plugin event requires an event ID without a schedule.");
  return { selection, id: eventId };
}

export function previewTrigger(name: string, options: TriggerOptions, now = new Date()) {
  // A bare trigger describes a preset without requiring an actual event or tick.
  if (options.schedule === undefined && options.eventId === undefined)
    return { selection: selectPreset(name, options.trigger ?? "manual") };
  const { selection, schedule } = resolveTrigger(name, options, now);
  return schedule ? { selection, schedule } : { selection };
}

// The host owns the timer. Repeated ticks and duplicate events use the same directory.
export function triggeredRun(
  name: string,
  options: TriggerOptions & { repo: string; run: string },
  now = new Date(),
) {
  const { repo, run } = options;
  const { selection, schedule, id } = resolveTrigger(name, options, now);
  if (schedule && !schedule.due) return null;
  if (id === undefined) return { ...selection, run };
  const checkout = resolveBaseline(repo).repo;
  const hash = createHash("sha256")
    .update(JSON.stringify([checkout, name, selection.trigger, id]))
    .digest("hex");
  return { ...selection, run: join(run, name + "-" + hash) };
}
