import { Cron } from "effect";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { resolveBaseline } from "../intake-task/repo-config.ts";
import { selectPreset } from "./presets.ts";

// The host owns the timer and grants access by invoking the command.
// Repeated ticks and duplicate events choose the same child run directory.
export function triggeredRun(
  name: string,
  options: {
    repo: string;
    run: string;
    trigger?: string | undefined;
    schedule?: string | undefined;
    eventId?: string | undefined;
  },
  now = new Date(),
) {
  const { schedule, eventId, repo, run } = options;
  const trigger = options.trigger ?? (schedule === undefined ? "manual" : "schedule");
  const selection = selectPreset(name, trigger);
  if (trigger === "manual") {
    if (schedule !== undefined || eventId !== undefined)
      throw new Error("Manual work takes no schedule or event ID.");
    return { ...selection, run };
  }
  let id: string;
  if (trigger === "schedule") {
    if (eventId !== undefined || !schedule || schedule.trim().split(/\s+/).length !== 5)
      throw new Error("Supply a five-field UTC schedule without an event ID.");
    const minute = new Date(Math.floor(now.getTime() / 60000) * 60000);
    if (!Cron.match(Cron.parseUnsafe(schedule, "UTC"), minute)) return null;
    id = minute.toISOString();
  } else {
    if (schedule !== undefined || !eventId?.trim())
      throw new Error("A plugin event requires an event ID without a schedule.");
    id = eventId;
  }
  const checkout = resolveBaseline(repo).repo;
  const hash = createHash("sha256")
    .update(JSON.stringify([checkout, name, trigger, id]))
    .digest("hex");
  return { ...selection, run: join(run, name + "-" + hash) };
}
