import { realpathSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { herdrRuntime } from "./herdr-runtime.ts";
import { paseoRuntime } from "./paseo-runtime.ts";
import { orcaRuntime, OrcaInventoryBlocked } from "./orca-runtime.ts";
import { orcaChat } from "./orca-chat.ts";
import {
  jobStatePath,
  maxPromptBytes,
  operationPrompt,
  Refused,
  workerSettings,
} from "./runtime.ts";
import type { Backend, Binding, PiProfile, RuntimeAdapter } from "./runtime.ts";
import { openJobs, readJobs } from "./store.ts";
import type { Operation, SavedJob, Store } from "./store.ts";

const adapters: Record<Backend, RuntimeAdapter> = {
  herdr: herdrRuntime,
  paseo: paseoRuntime,
  orca: orcaRuntime,
};
const adapter = (job: SavedJob) =>
  job.runtime.backend === "orca" && job.runtime.harness === "dsh"
    ? orcaChat
    : adapters[job.runtime.backend];

function dispatchAllowed(job: SavedJob) {
  if (!workerSettings()[job.runtime.backend].enabled)
    throw new Refused(job.runtime.backend + " is disabled in workers.yaml.");
}

function prompt(op: Operation) {
  return operationPrompt(op.marker, op.prompt);
}

async function discover(store: Store, job: SavedJob, wait: boolean) {
  const deadline = Date.now() + (wait ? 10_000 : 0);
  do {
    try {
      const binding = await adapter(job).find(job);
      if (binding) {
        store.bind(job.id, binding);
        return store.byId(job.id);
      }
    } catch (cause) {
      if (cause instanceof Refused) throw cause;
    }
    if (!wait) break;
    await delay(250);
  } while (Date.now() < deadline);
  return store.byId(job.id);
}

async function refresh(store: Store, job: SavedJob) {
  if (job.launch === "attempted") job = await discover(store, job, false);
  const binding = job.binding;
  if (!binding) return job;
  const op = store.latest(job.id);
  const runtime = adapter(job);
  let receipt = null;
  if (op && (op.state === "submitting" || op.state === "accepted")) {
    try {
      receipt = await runtime.receipt(job, binding, prompt(op), op.input);
    } catch {
      // Retain the durable intent until evidence is readable again.
    }
  }
  let ready = false;
  const last = job.observation
    ? {
        lastStatus: job.observation.lastStatus ?? job.observation.status,
        lastAt: job.observation.lastAt ?? job.observation.at,
      }
    : {};
  try {
    // Verify readiness after reading the receipt, which can appear before Pi settles.
    const observed = await runtime.observe(job, binding);
    ready = observed.send;
    if (!ready && observed.status === "unavailable" && receipt?.output && runtime.finishedAfterExit)
      ready = await runtime.finishedAfterExit(job, binding);
    store.observation(
      job.id,
      binding,
      observed.status === "unavailable" ? { ...observed, ...last } : observed,
    );
  } catch (cause) {
    store.observation(job.id, binding, {
      at: new Date().toISOString(),
      status: cause instanceof Refused ? cause.message : "unavailable",
      send: false,
      ...last,
    });
  }
  if (op && receipt)
    store.receipt(job.id, op.seq, { ...receipt, output: ready ? receipt.output : null });
  return store.byId(job.id);
}

function requireReady(job: SavedJob) {
  dispatchAllowed(job);
  const observed = job.observation;
  if (!observed?.send) {
    const status = observed?.status ?? "unavailable";
    throw new Refused(status.endsWith(".") ? status : `Worker is ${status}. Inspect job status.`);
  }
}

async function submitClaimed(store: Store, job: SavedJob, binding: Binding, op: Operation) {
  try {
    const accepted = await adapter(job).submit(job, binding, prompt(op));
    if (accepted) store.receipt(job.id, op.seq, accepted);
  } catch (cause) {
    if (cause instanceof OrcaInventoryBlocked) {
      store.deferBeforeDispatch(job.id, op.seq);
      throw cause;
    }
    if (cause instanceof Refused) store.refuseOperation(job.id, op.seq, cause.message);
    else store.unknownOperation(job.id, op.seq);
    // A transport failure can follow a successful submission. Reconcile without replay.
  }
}

function validate(key: string, content: string) {
  if (!key.trim() || key.length > 200) throw new Refused("Set a request key of 1–200 characters.");
  if (!content.trim() || Buffer.byteLength(content) > maxPromptBytes)
    throw new Refused("The prompt must contain 1–12,000 bytes.");
}

export async function startJob(input: {
  checkout: string;
  key: string;
  content: string;
  backend?: Backend;
  pane?: string;
  managed?: PiProfile;
}) {
  validate(input.key, input.content);
  const checkout = realpathSync(input.checkout);
  const settings = workerSettings();
  const store = openJobs(jobStatePath());
  try {
    let job = store.start({
      checkout,
      key: input.key,
      content: input.content,
      runtime: input.managed ?? settings[input.backend ?? settings.selected],
      explicitBackend: input.backend,
      pane: input.pane,
    });
    let op = store.operation(job.id, 1);
    if (job.launch === "refused" || op.state === "completed" || op.state === "refused")
      return store.view(job.id, op);
    dispatchAllowed(job);
    if (job.launch === "new" && store.pinLaunch(job.id)) {
      try {
        await adapter(job).launch(job);
      } catch (cause) {
        if (cause instanceof OrcaInventoryBlocked) {
          store.deferBeforeDispatch(job.id);
          throw cause;
        }
        if (cause instanceof Refused) store.refuseLaunch(job.id, cause.message);
      }
    }
    job = store.byId(job.id);
    if (job.launch === "attempted") job = await discover(store, job, true);
    job = await refresh(store, job);
    op = store.operation(job.id, 1);
    if (job.binding && job.observation?.send && op.state === "ready") {
      requireReady(job);
      if (store.pinSubmit(job.id, op.seq, job.binding))
        await submitClaimed(store, job, job.binding, op);
    }
    await refresh(store, store.byId(job.id));
    return store.view(job.id, store.operation(job.id, 1));
  } finally {
    store.close();
  }
}

function checkOwner(job: SavedJob, owner?: string) {
  const recorded = job.runtime.backend !== "paseo" ? job.runtime.delivery?.id : undefined;
  if (recorded !== owner)
    throw new Refused("This worker belongs to a delivery. Use bean delivery resume.");
}

export async function sendJob(id: string, key: string, content: string, owner?: string) {
  validate(key, content);
  const store = openJobs(jobStatePath());
  try {
    const job = await refresh(store, store.byId(id));
    checkOwner(job, owner);
    if (!job.binding) throw new Refused("The job has no verified worker. Inspect job status.");
    const { op, claimed } = store.claimSend(id, key, content, job.binding, () => requireReady(job));
    if (claimed) await submitClaimed(store, job, job.binding, op);
    await refresh(store, store.byId(id));
    return store.view(id, store.operation(id, op.seq));
  } finally {
    store.close();
  }
}

export async function statusJob(id: string) {
  const store = openJobs(jobStatePath());
  try {
    await refresh(store, store.byId(id));
    return store.view(id);
  } finally {
    store.close();
  }
}

export async function resumeJob(id: string, owner?: string) {
  const store = openJobs(jobStatePath());
  try {
    let job = await refresh(store, store.byId(id));
    checkOwner(job, owner);
    dispatchAllowed(job);
    const prior = job.binding;
    if (job.runtime.harness === "dsh") {
      // Both hosts own persistence. Never replace a lost conversation or replay a claimed turn.
      const op = store.operation(id, 1);
      if (prior && op.state === "ready" && job.observation?.send && store.pinSubmit(id, 1, prior)) {
        await submitClaimed(store, job, prior, op);
        await refresh(store, job);
      }
      return store.view(id);
    }
    if (job.runtime.backend === "paseo" || !prior)
      throw new Refused("Resume applies to a previously bound local Pi worker.");
    const runtime = adapter(job);
    let next = await runtime.find(job);
    if (!next && prior.generation && store.pinResume(id, prior)) {
      try {
        await runtime.launch(job);
      } catch (cause) {
        if (cause instanceof Refused) {
          store.clearResume(id, prior.generation);
          throw cause;
        }
        // Keep the attempt claimed and reconcile its response.
      }
      next = await runtime.find(job);
    }
    if (!next) return store.view(id);
    if (
      next.session !== prior.session ||
      (job.runtime.backend === "herdr" && next.target !== prior.target)
    )
      throw new Refused("The recorded Pi session was replaced.");
    if (next.generation !== prior.generation) {
      const op = store.latest(id);
      if (op && (op.state === "submitting" || op.state === "accepted")) {
        const evidence = await runtime.receipt(job, prior, prompt(op));
        if (evidence?.output && (await runtime.observe(job, next)).send)
          store.receipt(id, op.seq, evidence);
      }
      store.rebind(id, prior, next);
    }
    job = await refresh(store, store.byId(id));
    return store.view(job.id);
  } finally {
    store.close();
  }
}

export function listJobs() {
  return readJobs(jobStatePath());
}
