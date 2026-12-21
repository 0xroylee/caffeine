import { createHash, randomUUID } from "node:crypto";
import { readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { adoptedJobId, jobStatePath, Refused, workerSettings } from "@caffeine/core/jobs/runtime";
import type { Backend, RuntimeAdapter } from "@caffeine/core/jobs/runtime";
import { openJobs, operationPrompt, operationRefusedBeforeDispatch, operationSubmitted } from "@caffeine/core/jobs/store";
import { createTextOnce } from "@caffeine/core/shared/files";
import { runtimeName } from "@caffeine/core/shared/runtime-selection";
import { readWorkflow } from "@caffeine/core/workflow/engine";
import { runLegacy } from "@caffeine/core/intake-task/compat";
import { adapterFor, sendJob } from "./jobs.ts";

type Flags = { coordinator?: string; notify?: string; runtime?: string };
type Adopted = Awaited<ReturnType<NonNullable<RuntimeAdapter["adopt"]>>>;
type Registration = { coordinator: Adopted; notify: string; job: string };
type Status = { status: string; waiting: boolean };
type Pending = { key: string; prompt: string };
type State = { seq: number; last?: Status; pending?: Pending };
type Dependencies = {
  adapter?: typeof adapterFor;
  host?: () => string | null;
  send?: typeof sendJob;
};
type LoopDependencies = Dependencies & {
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
};

function readJson<T>(path: string): T | undefined {
  try {
    return JSON.parse(readFileSync(path, "utf8")) as T;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}

function saveState(path: string, state: State) {
  const temp = path + "." + randomUUID();
  try {
    writeFileSync(temp, JSON.stringify(state) + "\n", { flag: "wx", mode: 0o600 });
    renameSync(temp, path);
  } finally {
    rmSync(temp, { force: true });
  }
}

function recordedRuntime(run: string): Backend | undefined {
  const paseo = readJson<{ settings: { runtime?: string } }>(join(run, "paseo-state.json"));
  if (paseo) return runtimeName(paseo.settings.runtime ?? "paseo");
  const checks = readJson<{ runtime?: string }>(join(run, "required-checks.json"));
  if (checks?.runtime !== undefined) return runtimeName(checks.runtime);
}

function sessionId(value: string | undefined, flag: string) {
  if (!value?.trim() || value.length > 200 || value.startsWith("-"))
    throw new Refused(`Pass --${flag} with a session ID of 1–200 characters.`);
  return value;
}

async function registration(run: string, flags: Flags, deps: Dependencies) {
  const path = join(run, "heartbeat.json");
  const saved = readJson<Registration>(path);
  const explicit = flags.runtime === undefined ? undefined : runtimeName(flags.runtime);
  const recorded = recordedRuntime(run);
  const backend = recorded ?? saved?.coordinator.runtime.backend ?? explicit;
  if (!backend) throw new Refused("Pass --runtime to register a heartbeat without a recorded runtime.");
  if ((explicit && explicit !== backend) || (saved && saved.coordinator.runtime.backend !== backend))
    throw new Refused("The heartbeat runtime differs from the run's recorded runtime.");
  if (saved && ((flags.coordinator !== undefined && flags.coordinator !== saved.coordinator.binding.target) ||
      (flags.notify !== undefined && flags.notify !== saved.notify)))
    throw new Refused("The heartbeat's coordinator and notify session are already pinned.");
  const adapter = await (deps.adapter ?? adapterFor)(backend);
  if (!adapter.adopt) throw new Refused(`${backend} does not support adopting heartbeat sessions.`);
  if (saved) return { saved, adapter };

  const coordinatorId = sessionId(flags.coordinator, "coordinator");
  const notify = sessionId(flags.notify, "notify");
  const host = deps.host ? deps.host() : backend === "paseo" ? workerSettings(undefined, backend).paseo.host : null;
  const coordinator = await adapter.adopt(coordinatorId, host);
  const recipient = notify === coordinatorId ? coordinator : await adapter.adopt(notify, host);
  const store = openJobs(jobStatePath());
  try {
    const job = store.adopt(recipient.checkout, recipient.runtime, recipient.binding).id;
    const saved = { coordinator, notify, job };
    await runLegacy(createTextOnce(path, JSON.stringify(saved) + "\n"));
    return { saved, adapter };
  } finally {
    store.close();
  }
}

function lock(path: string, timeout: number) {
  const db = new DatabaseSync(path, { timeout });
  try {
    db.exec("BEGIN IMMEDIATE");
    return db;
  } catch (error) {
    db.close();
    if ((error as { errcode?: number }).errcode !== 5) throw error;
  }
}

export async function tick(run: string, flags: Flags = {}, deps: Dependencies = {}): Promise<Status> {
  run = realpathSync(run);
  const locked = lock(join(run, ".heartbeat-tick.sqlite"), 5000);
  if (!locked) throw new Refused("Another heartbeat tick is in progress.");
  try {
    const { saved, adapter } = await registration(run, flags, deps);
    const { coordinator, job } = saved;
    const observed = await adapter.observe({
      ...coordinator,
      id: adoptedJobId(coordinator.runtime, coordinator.binding),
      pane: null,
      launch: "bound",
      observation: null,
      failure: null,
      launchToken: null,
      socket: null,
      sessionFile: null,
    }, coordinator.binding);
    const current = { status: observed.status, waiting: observed.waiting === "permission" };
    const path = join(run, "heartbeat-state.json");
    const state = readJson<State>(path) ?? { seq: 0 };
    const storage = jobStatePath();
    let unresolved = false;
    let prompt: string | undefined;
    if (state.pending) {
      if (operationSubmitted(storage, job, state.pending.key)) delete state.pending;
      else if (operationRefusedBeforeDispatch(storage, job, state.pending.key)) prompt = state.pending.prompt;
      else unresolved = operationPrompt(storage, job, state.pending.key) !== undefined;
    }
    if (state.last && !unresolved &&
        (state.last.status !== current.status || state.last.waiting !== current.waiting)) {
      prompt = `Heartbeat for ${run}: coordinator status is ${current.status}; ` +
        (current.waiting ? "waiting on a permission prompt." : "no permission prompt is pending.");
    }
    if (prompt !== undefined) {
      const runKey = createHash("sha256").update(run).digest("hex");
      state.pending = { key: `heartbeat-${runKey}-${++state.seq}`, prompt };
    }
    state.last = current;
    saveState(path, state);
    if (state.pending && !unresolved) {
      try {
        await (deps.send ?? sendJob)(job, state.pending.key, state.pending.prompt);
      } catch (error) {
        // A busy worker or an earlier operation leaves this key available for a later tick.
        if (!(error instanceof Refused)) throw error;
      }
    }
    return current;
  } finally {
    locked.close();
  }
}

export function parseDuration(value: unknown, flag: "every" | "expires-in") {
  const units = { s: 1000, m: 60_000, h: 3_600_000 };
  const match = typeof value === "string" ? /^(\d+)([smh])$/.exec(value) : null;
  const ms = match ? Number(match[1]) * units[match[2] as keyof typeof units] : 0;
  const [min, max] = flag === "every" ? [units.m, units.h] : [units.s, 24 * units.h];
  if (ms < min || ms > max)
    throw new Refused(flag === "every" ? "--every must be between 1m and 60m." : "--expires-in must be positive and at most 24h.");
  return ms;
}

export async function loop(
  run: string,
  options: Flags & { every: number; expiresIn: number; report: (status: Status | { status: "already-running" }) => void },
  deps: LoopDependencies = {},
) {
  run = realpathSync(run);
  const locked = lock(join(run, ".heartbeat.sqlite"), 0);
  if (!locked) {
    options.report({ status: "already-running" });
    return;
  }
  try {
    const now = deps.now ?? (() => performance.now());
    const sleep = deps.sleep ?? delay;
    const deadline = now() + options.expiresIn;
    while (now() < deadline && readWorkflow(run)?.stage !== "end") {
      options.report(await tick(run, options, deps));
      const remaining = deadline - now();
      if (remaining <= 0 || readWorkflow(run)?.stage === "end") break;
      await sleep(Math.min(options.every, remaining));
    }
  } finally {
    locked.close();
  }
}
