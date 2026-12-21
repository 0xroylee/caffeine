import { existsSync, readFileSync, realpathSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { createHerdrTurnHost, createOrcaTurnHost } from "@caffeine/runtimes/turn-host";
import { deliveryHosts } from "@caffeine/runtimes/delivery-hosts";
import { createTurnRuntime, nativeLaunchAttempts, nativeReply } from "@caffeine/runtimes/turn-harness";
import {
  DeferredBeforeDispatch,
  jobPaneKey,
  jobStatePath,
  maxPromptBytes,
  NativeDispatchDeferred,
  nativeHarness,
  NativeLaunchExhausted,
  nativeWorkerProfile,
  operationPrompt,
  Refused,
  workerSettings,
} from "@caffeine/core/jobs/runtime";
import { runLegacy } from "@caffeine/core/intake-task/compat";
import { createTextOnce } from "@caffeine/core/shared/files";
import type { Backend, Binding, PiProfile, Runtime, RuntimeAdapter } from "@caffeine/core/jobs/runtime";
import { nativeLaunchInterrupted, nativeTurnInterrupted, openJobs, readFinishedJob, readListedJobs } from "@caffeine/core/jobs/store";
import { localDeliveryPath } from "@caffeine/core/jobs/local-delivery-state";
import type { Operation, SavedJob, Store } from "@caffeine/core/jobs/store";

export async function piRuntime(backend: PiProfile["backend"]) {
  return backend === "herdr"
    ? (await import("@caffeine/runtimes/herdr-runtime")).herdrPlugin.implementations.runtime
    : (await import("@caffeine/runtimes/orca-runtime")).orcaPlugin.implementations.runtime;
}
const nativeHosts = { herdr: createHerdrTurnHost(), orca: createOrcaTurnHost() };
const nativeRuntimes = {
  herdr: createTurnRuntime(nativeHosts.herdr),
  orca: createTurnRuntime(nativeHosts.orca),
};
export async function adapterFor(runtime: Backend): Promise<RuntimeAdapter> {
  if (runtime === "paseo")
    return (await import("@caffeine/runtimes/paseo-runtime")).paseoPlugin.implementations.runtime;
  return piRuntime(runtime);
}
async function adapter(job: SavedJob): Promise<RuntimeAdapter> {
  return job.runtime.backend !== "paseo" && nativeHarness(job.runtime)
    ? nativeRuntimes[job.runtime.backend] : adapterFor(job.runtime.backend);
}
export { deliveryHosts, nativeLaunchAttempts, nativeReply };

function dispatchAllowed(job: SavedJob) {
  if (job.runtime.backend !== "paseo" && (nativeHarness(job.runtime) || job.runtime.harness === "pi")) {
    nativeWorkerProfile(job.runtime.backend);
    return;
  }
  if (!workerSettings(job.runtime.backend === "paseo" && job.runtime.advisory ? "paseo" : undefined, job.runtime.backend)[job.runtime.backend].enabled)
    throw new Refused(job.runtime.backend + " is disabled in workers.yaml.");
}

function prompt(op: Operation) {
  return operationPrompt(op.marker, op.prompt);
}

function nativeDispatch(
  store: Store, job: SavedJob, claim: Parameters<Store["admitNativeTurn"]>[2], beforeSpawn?: () => void,
) {
  if (!nativeHarness(job.runtime)) return;
  return {
    admit(publish: () => void) {
      if (claim !== "retry") store.reconcileNativeAbort(store.byId(job.id));
      return store.admitNativeTurn(job, publish, claim);
    },
    ...(beforeSpawn ? { beforeSpawn } : {}),
    resetAfterAbort() {
      if (claim !== "retry") store.reconcileNativeAbort(store.byId(job.id));
    },
  };
}

async function retryNativeTurn<T>(job: SavedJob, send: () => Promise<T>) {
  const delivery = job.runtime.backend !== "paseo" && job.runtime.delivery;
  if (!nativeHarness(job.runtime) || !delivery || !existsSync(localDeliveryPath(jobStatePath(), delivery.run)))
    return send();
  const deadline = Date.now() + 10_000;
  for (;;) {
    try { return await send(); }
    catch (error) {
      if (!(error instanceof NativeDispatchDeferred) || !error.retryable || Date.now() >= deadline) throw error;
      await delay(150);
    }
  }
}

async function discover(store: Store, job: SavedJob, wait: boolean, recover?: Parameters<RuntimeAdapter["find"]>[1]) {
  const deadline = Date.now() + (wait ? 10_000 : 0);
  do {
    if (wait && store.deliveryEnded(job.checkout, job.runtime)) break;
    try {
      const runtime = await adapter(job);
      const binding = recover?.dispatch
        ? await retryNativeTurn(job, () => runtime.find(job, recover))
        : await runtime.find(job, recover);
      if (binding) {
        store.bind(job.id, binding);
        return store.byId(job.id);
      }
    } catch (cause) {
      if (cause instanceof NativeLaunchExhausted) {
        store.exhaustNativeLaunch(job.id, cause);
        return store.byId(job.id);
      }
      if (cause instanceof Refused) throw cause;
    }
    if (!wait) break;
    await delay(250);
  } while (Date.now() < deadline);
  return store.byId(job.id);
}

async function refresh(store: Store, job: SavedJob) {
  if (nativeHarness(job.runtime)) job = store.reconcileNativeAbort(job);
  if (job.launch === "attempted") job = await discover(store, job, false);
  const binding = job.binding;
  if (!binding) return job;
  const op = store.latest(job.id);
  const runtime = await adapter(job);
  let receipt = null;
  if (op && (op.state === "submitting" || op.state === "accepted")) {
    try {
      receipt = await runtime.receipt(job, binding, prompt(op));
    } catch (error) {
      // Retain the durable intent until evidence is readable again.
      if (nativeHarness(job.runtime) && error instanceof Refused) throw error;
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
    // A bound worker can reject its pinned profile while READY is in flight.
    // Surface the refusal without losing or resubmitting the pending operation.
    if (
      cause instanceof Refused &&
      job.runtime.delivery &&
      (nativeHarness(job.runtime) || deliveryHosts[job.runtime.backend].observationRefusal === "stop")
    )
      throw cause;
  }
  if (op && receipt)
    store.receipt(job.id, op.seq, { ...receipt, output: (ready || nativeHarness(job.runtime)) ? receipt.output : null });
  return store.byId(job.id);
}

function requireReady(job: SavedJob) {
  dispatchAllowed(job);
  const observed = job.observation;
  if (!observed?.send)
    throw new Refused(`Worker is ${observed?.status ?? "unavailable"}. Inspect job status.`);
}

async function submitClaimed(store: Store, job: SavedJob, binding: Binding, op: Operation, beforeSpawn?: () => void) {
  const native = nativeHarness(job.runtime);
  try {
    const runtime = await adapter(job);
    await retryNativeTurn(job, () =>
      runtime.submit(job, binding, prompt(op), nativeDispatch(store, job, { binding, seq: op.seq }, beforeSpawn)));
  } catch (cause) {
    if (cause instanceof DeferredBeforeDispatch) {
      if (!native) store.deferBeforeDispatch(job.id, op.seq);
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
  defaultBackend?: () => Backend;
  pane?: string;
  managed?: Runtime;
  initialAttempts?: number;
  beforeRetry?: () => void;
}) {
  validate(input.key, input.content);
  const checkout = realpathSync(input.checkout);
  const store = openJobs(jobStatePath());
  try {
    const saved = input.backend === undefined && input.managed === undefined
      ? store.byKey(checkout, input.key)?.runtime
      : undefined;
    if (saved?.delivery)
      throw new Refused("Start key already belongs to a different job request.");
    const runtime = input.managed ?? saved ?? (() => {
      const settings = workerSettings(undefined, input.backend ?? "default",
        input.backend === undefined ? input.defaultBackend : undefined);
      return settings[input.backend ?? settings.selected];
    })();
    const paneKey = input.pane === undefined ? null : jobPaneKey(runtime, input.pane);
    const occupied = paneKey ? store.paneOwner(paneKey) : undefined;
    if (occupied) await settleReservation(store, occupied);
    let job = store.start({
      checkout,
      key: input.key,
      content: input.content,
      runtime,
      explicitBackend: input.backend,
      pane: input.pane,
    });
    if (nativeHarness(job.runtime)) job = store.reconcileNativeAbort(job);
    let op = store.operation(job.id, 1);
    const native = nativeHarness(job.runtime);
    const initialAttempts = native ? input.initialAttempts ?? 1 : 1;
    if (nativeLaunchInterrupted(op)) return { ...store.view(job.id, op), nativeExhausted: true as const };
    if (job.launch === "refused" || op.state === "completed" || (op.state === "refused" && !nativeTurnInterrupted(op)))
      return store.view(job.id, op);
    dispatchAllowed(job);
    if (job.launch === "new" && (native || store.pinLaunch(job.id))) {
      try {
        const runtime = await adapter(job);
        await retryNativeTurn(job, () => runtime.launch(job, nativeDispatch(store, job, "launch", input.beforeRetry)));
      } catch (cause) {
        if (cause instanceof DeferredBeforeDispatch) {
          if (!native) store.deferBeforeDispatch(job.id);
          throw cause;
        }
        if (cause instanceof Refused) store.refuseLaunch(job.id, cause.message);
      }
    }
    job = store.byId(job.id);
    if (job.launch === "attempted") job = await discover(store, job, true, {
      maxAttempts: initialAttempts, beforeRetry: input.beforeRetry,
      ...(native ? { dispatch: nativeDispatch(store, job, "retry", input.beforeRetry)! } : {}),
    });
    op = store.operation(job.id, 1);
    if (store.deliveryEnded(job.checkout, job.runtime)) return store.view(job.id, op);
    if (nativeLaunchInterrupted(op)) return { ...store.view(job.id, op), nativeExhausted: true as const };
    job = await refresh(store, job);
    if (nativeHarness(job.runtime) && job.observation?.status === "foreign worker")
      throw new Refused("Use a reserved Herdr pane without another worker.");
    op = store.operation(job.id, 1);
    if (job.binding && job.observation?.send && op.state === "ready") {
      requireReady(job);
      if (native || store.pinSubmit(job.id, op.seq, job.binding))
        await submitClaimed(store, job, job.binding, op, input.beforeRetry);
    }
    job = await refresh(store, store.byId(job.id));
    op = store.operation(job.id, 1);
    const remaining = nativeHarness(job.runtime) ? initialAttempts - nativeLaunchAttempts(job) + 1 : 1;
    for (let attempt = 2; attempt <= remaining && nativeTurnInterrupted(op); attempt++) {
      if (job.runtime.backend === "herdr" && job.observation?.status === "settling") {
        nativeHosts.herdr.ready(job);
        job = await refresh(store, store.byId(job.id));
      }
      if (!job.binding) break;
      const key = `initial-native-retry:${attempt}`;
      const retry = store.claimSend(job.id, key, input.content, job.binding, () => {
        requireReady(job);
        input.beforeRetry?.();
      });
      if (retry.claimed) await submitClaimed(store, job, job.binding, retry.op, input.beforeRetry);
      job = await refresh(store, store.byId(job.id));
      op = store.operation(job.id, retry.op.seq);
    }
    const view = store.view(job.id, op);
    return nativeTurnInterrupted(op) && op.seq === remaining ? { ...view, nativeExhausted: true as const } : view;
  } finally {
    store.close();
  }
}

function checkOwner(job: SavedJob, owner?: string) {
  if (job.runtime.backend === "paseo" && job.runtime.advisory) throw new Refused("Resume this worker with its original Blueprint command.");
  const recorded = job.runtime.delivery?.id;
  if (recorded !== owner)
    throw new Refused("This worker belongs to a delivery. Use caffeine delivery resume.");
}

export async function sendJob(id: string, key: string, content: string, owner?: string, beforeSpawn?: () => void) {
  validate(key, content);
  const store = openJobs(jobStatePath());
  try {
    const job = await refresh(store, store.byId(id));
    checkOwner(job, owner);
    if (!job.binding) throw new Refused("The job has no verified worker. Inspect job status.");
    const { op, claimed } = store.claimSend(id, key, content, job.binding, () => requireReady(job));
    if (claimed) await submitClaimed(store, job, job.binding, op, beforeSpawn);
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
    if (nativeHarness(job.runtime)) return store.view(id);
    const prior = job.binding;
    if (job.runtime.backend === "paseo" || !prior)
      throw new Refused("Resume applies to a previously bound local Pi worker.");
    const runtime = await piRuntime(job.runtime.backend);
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
      (runtime.delivery.fixedTarget && next.target !== prior.target)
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

function cleanupNote(identity: string, error: unknown) {
  process.stderr.write(`Native slot cleanup deferred for ${identity}: ${(error as Error).message}\n`);
}

function reconcileRelease(store: Store, job: SavedJob, options: { exhausted: boolean; record: boolean; wait: boolean }) {
  if (job.runtime.backend === "paseo" || !job.sessionFile) return;
  const proof = store.headlessReleaseProof(job.id, options.exhausted);
  if (!proof) return;
  const file = job.sessionFile + ".release.json";
  const receipt = JSON.stringify(proof) + "\n";
  if (options.record) runLegacy(createTextOnce(file, receipt));
  let saved: string;
  try { saved = readFileSync(file, "utf8"); }
  catch (error) {
    if (!options.record && (error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
  if (saved !== receipt) throw new Refused("The release receipt differs from the latest worker evidence.");
  nativeHosts[job.runtime.backend].ready(job, options.wait);
  store.releaseHeadless(job.id, proof);
}

async function settleReservation(store: Store, occupied: SavedJob) {
  try {
    const ended = store.deliveryEnded(occupied.checkout, occupied.runtime);
    let job = occupied;
    if (ended) {
      // Reconcile an optional turn that settled after closure without launching
      // a replacement or resending a pending operation.
      if (nativeHarness(job.runtime)) job = store.reconcileNativeAbort(job);
      const latest = store.latest(job.id);
      if (job.launch === "attempted") job = await discover(store, job, false, { maxAttempts: 0 });
      else if (latest && ["submitting", "accepted"].includes(latest.state))
        job = await refresh(store, job);
    }
    reconcileRelease(store, job, { exhausted: true, record: ended, wait: true });
  } catch (error) {
    cleanupNote(occupied.id, error);
  }
}

export function finishNativeDelivery(checkout: string, run: string, id: string, commit: () => void) {
  let store: Store | undefined;
  let committing = false, committed = false;
  try {
    try {
      store = openJobs(jobStatePath());
      store.endNativeDelivery(checkout, run, id, () => {
        committing = true;
        commit();
        committed = true;
      });
    } catch (error) {
      if (committing && !committed) throw error;
      cleanupNote(id, error);
    }
    if (!committed) commit();
    if (store) {
      try {
        for (const job of store.nativeDeliveryJobs(checkout, run, id)) {
          try { reconcileRelease(store, job, { exhausted: true, record: true, wait: false }); }
          catch (error) { cleanupNote(job.id, error); }
        }
      } catch (error) {
        cleanupNote(id, error);
      }
    }
  } finally {
    try { store?.close(); }
    catch (error) { cleanupNote(id, error); }
  }
}

export function releaseHeadlessJob(id: string, run: string, exhausted = false) {
  try {
    const store = openJobs(jobStatePath());
    try {
      const job = store.byId(id);
      if (job.runtime.backend === "paseo" || job.runtime.delivery?.run !== run) return;
      reconcileRelease(store, job, { exhausted, record: true, wait: true });
    } finally { store.close(); }
  } catch (error) {
    cleanupNote(id, error);
  }
}

export function listJobs() {
  return readListedJobs(jobStatePath());
}

export async function jobWorkspaceCleanup(id: string) {
  try {
    const job = readFinishedJob(jobStatePath(), id);
    if (job?.runtime.backend === "paseo" && job.binding) {
      const { paseoWorkspaceArchiveCommand } = await import("@caffeine/runtimes/paseo-runtime");
      const archiveCommand = paseoWorkspaceArchiveCommand(job, job.binding);
      if (archiveCommand) return { archiveCommand };
    }
  } catch {
    // A missing or unreadable inventory cannot establish workspace ownership.
  }
  throw new Refused("No verified Paseo workspace cleanup is available for this finished job.");
}
