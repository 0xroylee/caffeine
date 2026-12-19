import { Cron } from "effect";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { resolveBaseline } from "../intake-task/repo-config.ts";
import { presets, selectPreset } from "./presets.ts";

type TriggerOptions = {
  trigger?: string | undefined;
  schedule?: string | undefined;
  eventId?: string | undefined;
};

function triggerSlot(options: TriggerOptions, now: Date) {
  const { schedule, eventId } = options;
  const trigger = options.trigger ?? (schedule === undefined ? "manual" : "schedule");
  if (trigger === "manual") {
    if (schedule !== undefined || eventId !== undefined)
      throw new Error("Manual work takes no schedule or event ID.");
    return { trigger };
  }
  if (trigger === "ticket.ready")
    throw new Error("Use the managed delivery queue for ticket.ready after approval.");
  if (trigger === "schedule") {
    if (eventId !== undefined || !schedule || schedule.trim().split(/\s+/).length !== 5)
      throw new Error("Supply a five-field UTC schedule without an event ID.");
    const minute = new Date(Math.floor(now.getTime() / 60000) * 60000);
    const due = Cron.match(Cron.parseUnsafe(schedule, "UTC"), minute);
    return {
      trigger,
      schedule: { expression: schedule, timezone: "UTC", due },
      id: minute.toISOString(),
    };
  }
  if (schedule !== undefined || !eventId?.trim())
    throw new Error("A plugin event requires an event ID without a schedule.");
  return { trigger, id: eventId };
}

function resolveTrigger(name: string, options: TriggerOptions, now: Date) {
  const trigger = options.trigger ?? (options.schedule === undefined ? "manual" : "schedule");
  const selection = selectPreset(name, trigger);
  const { schedule, id } = triggerSlot(options, now);
  return { selection, schedule, id };
}

function runDirectory(run: string, prefix: string, key: string[]) {
  const hash = createHash("sha256").update(JSON.stringify(key)).digest("hex");
  return join(run, prefix + "-" + hash);
}

// Lookup accepts qualified and unqualified requests without resolving a mutable catalog.
// Include the earlier prefix/key for readable runs written before names became stable.
export function namedRunLookup(
  requested: string,
  options: TriggerOptions & { repo: string; run: string },
  now = new Date(),
) {
  const { trigger, schedule, id } = triggerSlot(options, now);
  if (schedule && !schedule.due) return null;
  if (id === undefined) return { trigger, directories: [options.run] };
  const { repo, run } = options;
  const identities = requested.includes(":") ? [requested] : [`project:${requested}`, `personal:${requested}`];
  const directories = identities.flatMap(identity => [
    runDirectory(run, "blueprint", [repo, identity, trigger, id]),
    ...presets.filter(preset => (preset.triggers as readonly string[]).includes(trigger)).map(preset =>
      runDirectory(run, preset.name, [repo, preset.name, trigger, id, identity])),
  ]);
  return { trigger, directories };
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
  options: TriggerOptions & { repo: string; run: string; blueprintId?: string | undefined },
  now = new Date(),
) {
  const { repo, run } = options;
  const { selection, schedule, id } = resolveTrigger(name, options, now);
  if (schedule && !schedule.due) return null;
  if (id === undefined) return { ...selection, run };
  const checkout = resolveBaseline(repo).repo;
  const directory = options.blueprintId
    ? runDirectory(run, "blueprint", [checkout, options.blueprintId, selection.trigger, id])
    : runDirectory(run, name, [checkout, name, selection.trigger, id]);
  return { ...selection, run: directory };
}
