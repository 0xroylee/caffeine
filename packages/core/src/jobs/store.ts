import { isDeepStrictEqual } from "node:util";
import { createHash, randomUUID } from "node:crypto";
import {
  closeSync,
  constants,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  realpathSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import * as Schema from "effect/Schema";
import {
  adoptedJobId, decodeRuntime, isAdoptedJobId, jobPaneKey, nativeHarness, NativeDispatchDeferred, NativeLaunchExhausted,
  operationPrompt as markedPrompt, Refused, workerCommandTimeoutMs,
} from "./runtime.ts";
import type { Binding, JobIdentity, Observation, Receipt, Runtime } from "./runtime.ts";
import { localDeliveryEnded } from "./local-delivery-state.ts";
import { turnAborted, turnFiles, turnId } from "./turn-files.ts";

const jobRow = Schema.decodeUnknownSync(
  Schema.Struct({
    id: Schema.String,
    checkout: Schema.String,
    runtime: Schema.String,
    pane: Schema.NullOr(Schema.String),
    binding: Schema.NullOr(Schema.String),
    token: Schema.NullOr(Schema.String),
    socket: Schema.NullOr(Schema.String),
    session_file: Schema.NullOr(Schema.String),
    launch: Schema.Literals(["new", "attempted", "bound", "refused"]),
    observation: Schema.NullOr(Schema.String),
    failure: Schema.NullOr(Schema.String),
  }),
);
const decodeBinding = Schema.decodeUnknownSync(
  Schema.Struct({
    target: Schema.String,
    session: Schema.NullOr(Schema.String),
    generation: Schema.NullOr(Schema.String),
    endpoint: Schema.NullOr(Schema.String),
    processId: Schema.optionalKey(Schema.Number),
    workspaceId: Schema.optionalKey(Schema.String),
  }),
);
const decodeObservation = Schema.decodeUnknownSync(
  Schema.Struct({
    status: Schema.String,
    at: Schema.String,
    send: Schema.Boolean,
    waiting: Schema.optionalKey(Schema.Literal("permission")),
    lastStatus: Schema.optionalKey(Schema.String),
    lastAt: Schema.optionalKey(Schema.String),
  }),
);
const operationRow = Schema.decodeUnknownSync(
  Schema.Struct({
    seq: Schema.Number,
    marker: Schema.String,
    prompt: Schema.String,
    state: Schema.Literals(["ready", "submitting", "accepted", "completed", "refused"]),
    input: Schema.NullOr(Schema.String),
    output: Schema.NullOr(Schema.String),
    failure: Schema.NullOr(Schema.String),
  }),
);
export type Operation = ReturnType<typeof operationRow>;
const nativeInterruptionFailure = "Native turn interrupted.";

export function nativeTurnInterrupted(op?: Pick<Operation, "state" | "input" | "failure"> | null) {
  return op?.state === "refused" && !!op.input && op.failure === nativeInterruptionFailure;
}

const launchExhaustedMessage = NativeLaunchExhausted.reason;

export function nativeLaunchInterrupted(op?: Pick<Operation, "state" | "input" | "failure"> | null) {
  return op?.state === "refused" && !!op.input && op.failure === launchExhaustedMessage;
}

type HeadlessReleaseProof = {
  binding: Binding | null; seq: number; interrupted?: true; launchOnly?: true; unsent?: true;
};

export type SavedJob = JobIdentity & {
  launch: ReturnType<typeof jobRow>["launch"];
  binding: Binding | null;
  observation: Observation | null;
  failure: string | null;
  launchToken: string | null;
  socket: string | null;
  sessionFile: string | null;
};
export type JobView = {
  id: string;
  checkout: string;
  owner: Runtime["backend"];
  route?: { role: string; provider: string; model?: string; effort: string; mode?: string };
  delivery?: { id: string; role: string };
  native?: { harness: string; model: string; effort?: string; session?: string };
  target: string | null;
  status: string;
  observedAt: string | null;
  lastObservation: { status: string; at: string } | null;
  actions: string[];
  operation: Pick<Operation, "seq" | "state" | "input" | "output" | "failure"> | null;
  reason: string | null;
};

function decodeJob(row: unknown): SavedJob {
  const j = jobRow(row);
  return {
    id: j.id,
    checkout: j.checkout,
    runtime: decodeRuntime(JSON.parse(j.runtime)),
    pane: j.pane,
    launch: j.launch,
    binding: j.binding ? decodeBinding(JSON.parse(j.binding)) : null,
    observation: j.observation ? decodeObservation(JSON.parse(j.observation)) : null,
    failure: j.failure,
    launchToken: j.token,
    socket: j.socket,
    sessionFile: j.session_file,
  };
}
function publicView(job: SavedJob, op: Operation | null): JobView {
  const status =
    job.launch === "bound"
      ? (job.observation?.status ?? "status pending")
      : job.launch === "attempted"
        ? "launch unknown"
        : job.launch === "new"
          ? "launch pending"
          : "refused";
  const terminal = !op || op.state === "completed" || op.state === "refused";
  return {
    id: job.id,
    checkout: job.checkout,
    owner: job.runtime.backend,
    ...(job.runtime.backend === "paseo" && job.runtime.role
      ? { route: {
          role: job.runtime.role, provider: job.runtime.provider, effort: job.runtime.thinking ?? "none",
          ...(job.runtime.model ? { model: job.runtime.model } : {}),
          ...(job.runtime.mode ? { mode: job.runtime.mode } : {}),
        } }
      : {}),
    ...(job.runtime.delivery
      ? { delivery: { id: job.runtime.delivery.id, role: job.runtime.delivery.role } }
      : {}),
    ...(job.runtime.backend !== "paseo" && job.runtime.delivery && job.runtime.harness
      ? { native: { harness: job.runtime.harness, model: job.runtime.model,
        ...(job.runtime.effort ? { effort: job.runtime.effort } : {}),
        ...(job.binding?.session ? { session: job.binding.session } : {}) } }
      : {}),
    target: job.binding?.target ?? job.pane,
    status,
    observedAt: job.observation?.at ?? null,
    lastObservation:
      job.observation?.lastStatus && job.observation.lastAt
        ? { status: job.observation.lastStatus, at: job.observation.lastAt }
        : null,
    actions:
      job.runtime.delivery
        ? ["status", "caffeine delivery resume"]
        : [
            "status",
            ...((status === "needs resume" || status === "unavailable") &&
            job.runtime.backend !== "paseo" &&
            job.binding
              ? ["resume"]
              : []),
            ...(terminal && job.observation?.send ? ["send"] : []),
          ],
    operation: op
      ? { seq: op.seq, state: op.state, input: op.input, output: op.output, failure: op.failure }
      : null,
    reason: job.failure,
  };
}

// A saved assignment precedes the durable send claim. A crash after that
// claim must reconcile the original attempt instead of starting another one.
function savedOperation(state: string, job: string, key: string) {
  const db = new DatabaseSync(join(state, "jobs.sqlite"), { readOnly: true, timeout: 1000 });
  try {
    return db
      .prepare(`SELECT o.state, o.input, o.prompt, o.marker, j.runtime, j.session_file
        FROM operations o JOIN jobs j ON j.id=o.job_id WHERE o.job_id=? AND o.request_key=?`)
      .get(job, key);
  } finally {
    db.close();
  }
}

export function operationSubmitted(state: string, job: string, key: string): boolean {
  const row = savedOperation(state, job, key);
  if (!row) return false;
  if (row.state !== "submitting") return row.state === "accepted" || row.state === "completed";
  if (typeof row.session_file !== "string" || !nativeHarness(decodeRuntime(JSON.parse(String(row.runtime))))) return true;
  return !turnAborted(turnFiles({ id: job, sessionFile: row.session_file }, turnId(markedPrompt(String(row.marker), String(row.prompt)))));
}

export function operationPrompt(state: string, job: string, key: string) {
  if (!existsSync(join(state, "jobs.sqlite"))) return;
  const prompt = savedOperation(state, job, key)?.prompt;
  if (typeof prompt === "string") return prompt;
}

export function operationRefusedBeforeDispatch(state: string, job: string, key: string) {
  const row = savedOperation(state, job, key);
  return row?.state === "refused" && row.input === null;
}

function readJobStore<T>(state: string, read: (db: DatabaseSync) => T) {
  const file = join(state, "jobs.sqlite");
  if (!existsSync(file)) return;
  const db = new DatabaseSync(file, { readOnly: true, timeout: 1000 });
  try { return read(db); }
  finally { db.close(); }
}

export function pendingDeliveryJob(state: string, id: string) {
  return readJobStore(state, db => {
    const row = db.prepare(`SELECT jobs.* FROM jobs JOIN operations ON jobs.id = operations.job_id
      WHERE binding IS NOT NULL AND state NOT IN ('completed','refused')
        AND CASE WHEN json_valid(runtime) THEN json_extract(runtime, '$.delivery.id') = ? END
      LIMIT 1`).get(id);
    if (row) return decodeJob(row);
  });
}

export function readJobs(state: string): { jobs: JobView[]; notices: string[] } {
  return readJobStore(state, db => {
    const notices: string[] = [];
    const jobs = db
      .prepare("SELECT * FROM jobs ORDER BY created DESC")
      .all()
      .flatMap((row) => {
        try {
          const job = decodeJob(row);
          return [publicView(job, latest(db, job.id))];
        } catch {
          notices.push("A local job record needs review. Its saved data was retained.");
          return [];
        }
      });
    return { jobs, notices };
  }) ?? { jobs: [], notices: [] };
}
export function readListedJobs(state: string) {
  const { jobs, notices } = readJobs(state);
  return { jobs: jobs.filter(job => !isAdoptedJobId(job.id)), notices };
}

export function readFinishedJob(state: string, id: string) {
  return readJobStore(state, db => {
    const rows = db.prepare(`SELECT jobs.*, seq, state, input, output FROM jobs
      JOIN operations ON job_id=jobs.id WHERE jobs.id=? AND launch='bound' ORDER BY seq`).all(id);
    if (rows[0] && rows.every((row, index) => row.seq === index + 1 && row.state === "completed" &&
      typeof row.input === "string" && row.input.trim() && typeof row.output === "string" && row.output.trim()))
      return decodeJob(rows[0]);
  });
}
function latest(db: DatabaseSync, id: string) {
  const row = db
    .prepare("SELECT * FROM operations WHERE job_id=? ORDER BY seq DESC LIMIT 1")
    .get(id);
  return row ? operationRow(row) : null;
}

export const jobsWriterTimeoutMs = workerCommandTimeoutMs + 5000;

export function openJobs(state: string) {
  mkdirSync(state, { recursive: true, mode: 0o700 });
  const file = join(state, "jobs.sqlite");
  const directory = lstatSync(state);
  if (!directory.isDirectory() || directory.uid !== process.getuid?.() || directory.mode & 0o022)
    throw new Refused("Worker state directory must be owned by this user and private to writes.");
  const fd = openSync(file, constants.O_CREAT | constants.O_NOFOLLOW | constants.O_RDWR, 0o600);
  closeSync(fd);
  const metadata = lstatSync(file);
  if (!metadata.isFile() || metadata.uid !== process.getuid?.() || metadata.mode & 0o077)
    throw new Refused("Worker database must be private to this user.");
  // Native admission uses its own shorter writer timeout and commits before host I/O.
  const db = new DatabaseSync(file, { timeout: jobsWriterTimeoutMs });
  db.exec(`
    PRAGMA synchronous=FULL;
    CREATE TABLE IF NOT EXISTS jobs (
      id TEXT PRIMARY KEY, checkout TEXT NOT NULL, request_key TEXT NOT NULL, brief_hash TEXT NOT NULL,
      runtime TEXT NOT NULL, pane TEXT, pane_key TEXT UNIQUE, token TEXT, socket TEXT, session_file TEXT,
      created TEXT NOT NULL, launch TEXT NOT NULL DEFAULT 'new', binding TEXT, observation TEXT, failure TEXT,
      UNIQUE(checkout,request_key)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS native_delivery_ends (
      checkout TEXT NOT NULL, run TEXT NOT NULL, delivery_id TEXT NOT NULL,
      PRIMARY KEY (checkout,run,delivery_id)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS worker_resumes (
      job_id TEXT NOT NULL REFERENCES jobs(id), generation TEXT NOT NULL, PRIMARY KEY(job_id,generation)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS operations (
      job_id TEXT NOT NULL REFERENCES jobs(id), seq INTEGER NOT NULL, request_key TEXT NOT NULL,
      marker TEXT NOT NULL, prompt TEXT NOT NULL, state TEXT NOT NULL DEFAULT 'ready',
      input TEXT, output TEXT, failure TEXT, PRIMARY KEY(job_id,seq), UNIQUE(job_id,request_key)
    ) STRICT;
  `);
  function transaction<T>(f: () => T) {
    db.exec("BEGIN IMMEDIATE");
    try {
      const value = f();
      db.exec("COMMIT");
      return value;
    } catch (cause) {
      db.exec("ROLLBACK");
      throw cause;
    }
  }
  const byId = (id: string) => {
    const row = db.prepare("SELECT * FROM jobs WHERE id=?").get(id);
    if (!row) throw new Refused("Job not found.");
    return decodeJob(row);
  };
  const rowByKey = (checkout: string, key: string) =>
    db.prepare("SELECT * FROM jobs WHERE checkout=? AND request_key=?").get(checkout, key);
  function operation(id: string, seq: number) {
    return operationRow(
      db.prepare("SELECT * FROM operations WHERE job_id=? AND seq=?").get(id, seq),
    );
  }
  function insertOperation(id: string, key: string, seq: number, content: string) {
    db.prepare(
      "INSERT INTO operations(job_id,seq,request_key,marker,prompt) VALUES (?,?,?,?,?)",
    ).run(id, seq, key, `[caffeine ${id}/${seq} ${randomUUID()}]`, content);
    return operation(id, seq);
  }
  const closedNativeDelivery = `EXISTS (
    SELECT 1 FROM native_delivery_ends ended
    WHERE ended.checkout=jobs.checkout
      AND ended.run=json_extract(jobs.runtime, '$.delivery.run')
      AND ended.delivery_id=json_extract(jobs.runtime, '$.delivery.id')
      AND json_extract(jobs.runtime, '$.harness') IN ('claude','codex')
  )`;
  function deliveryEnded(checkout: string, runtime: Runtime) {
    if (runtime.backend === "paseo" || !runtime.delivery || !nativeHarness(runtime)) return false;
    const marker = db.prepare("SELECT 1 FROM native_delivery_ends WHERE checkout=? AND run=? AND delivery_id=?")
      .get(checkout, runtime.delivery.run, runtime.delivery.id);
    return !!marker || localDeliveryEnded(state, checkout, runtime.delivery);
  }
  function assertDispatchOpen(job: Pick<SavedJob, "checkout" | "runtime">) {
    if (deliveryEnded(job.checkout, job.runtime)) throw new Refused("This native delivery has ended.");
  }
  function nativeAbort(job: SavedJob, op: Operation) {
    if (!nativeHarness(job.runtime) || op.input !== null) return false;
    if (job.launch === "attempted" && op.seq === 1 && op.state === "ready")
      return turnAborted(turnFiles(job, "ready"));
    return job.launch === "bound" && op.state === "submitting" &&
      turnAborted(turnFiles(job, turnId(markedPrompt(op.marker, op.prompt))));
  }
  function headlessReleaseProof(id: string, exhausted: boolean): HeadlessReleaseProof | undefined {
    const job = byId(id);
    if (!nativeHarness(job.runtime) || !db.prepare("SELECT 1 FROM jobs WHERE id=? AND pane_key IS NOT NULL").get(id))
      return;
    const op = latest(db, id);
    if (!op) return;
    const proof = { binding: job.binding, seq: op.seq };
    if (job.binding && op.state === "completed") return proof;
    if (exhausted && (job.binding ? nativeTurnInterrupted(op)
      : job.launch === "refused" && op.seq === 1 && nativeLaunchInterrupted(op)))
      return { ...proof, interrupted: true };
    // Ready is either an unclaimed operation or a claim reset before any
    // external call. An attempted launch with a ready managed prompt can
    // still be live and is deliberately excluded.
    if ((nativeAbort(job, op) ||
        (op.state === "ready" && op.input === null && (job.binding ? job.launch === "bound" : job.launch === "new"))) &&
        deliveryEnded(job.checkout, job.runtime))
      return job.binding && op.seq === 1 ? { ...proof, launchOnly: true } : { ...proof, unsent: true };
  }
  function pinSubmit(id: string, seq: number, binding: Binding) {
    return (
      db
        .prepare(`UPDATE operations SET state='submitting' WHERE job_id=? AND seq=? AND state='ready'
        AND EXISTS (SELECT 1 FROM jobs WHERE id=? AND binding=? AND NOT ${closedNativeDelivery})`)
        .run(id, seq, id, JSON.stringify(binding)).changes === 1
    );
  }
  function pinLaunch(id: string) {
    return db.prepare(`UPDATE jobs SET launch='attempted' WHERE id=? AND launch='new' AND NOT ${closedNativeDelivery}`).run(id)
      .changes === 1;
  }
  return {
    close: () => db.close(),
    byId,
    byKey(checkout: string, key: string) {
      const row = rowByKey(checkout, key);
      return row && decodeJob(row);
    },
    adopt(checkout: string, runtime: Runtime, binding: Binding) {
      const id = adoptedJobId(runtime, binding);
      db.prepare(`INSERT INTO jobs(id,checkout,request_key,brief_hash,runtime,created,launch,binding)
        VALUES (?,?,?,?,?,?,'bound',?) ON CONFLICT(id) DO NOTHING`)
        .run(id, checkout, id, "", JSON.stringify(runtime), new Date().toISOString(), JSON.stringify(binding));
      const job = byId(id);
      const sameRuntime = job.runtime.backend === "paseo" && runtime.backend === "paseo"
        ? job.runtime.host === runtime.host
        : isDeepStrictEqual(job.runtime, runtime);
      if (job.checkout !== checkout || !isDeepStrictEqual(job.binding, binding) ||
          !sameRuntime)
        throw new Refused("Adopted worker differs from the saved job binding or route.");
      return job;
    },
    all: () => db.prepare("SELECT * FROM jobs").all().map(decodeJob),
    latest: (id: string) => latest(db, id),
    operation,
    view: (id: string, op?: Operation) => publicView(byId(id), op ?? latest(db, id)),
    deliveryEnded,
    admitNativeTurn(job: SavedJob, publish: () => void, claim: "launch" | "retry" | { seq: number; binding: Binding }) {
      const admit = () => {
        if (deliveryEnded(job.checkout, job.runtime))
          throw new NativeDispatchDeferred("This native delivery has ended.", false);
        if (claim !== "retry" && !(claim === "launch" ? pinLaunch(job.id) : pinSubmit(job.id, claim.seq, claim.binding)))
          return false;
        publish();
        return true;
      };
      try {
        db.exec("PRAGMA busy_timeout = 500");
        try { return transaction(admit); }
        finally { db.exec(`PRAGMA busy_timeout = ${jobsWriterTimeoutMs}`); }
      } catch (error) {
        if (error instanceof NativeDispatchDeferred) throw error;
        throw new NativeDispatchDeferred((error as Error).message);
      }
    },
    reconcileNativeAbort(job: SavedJob) {
      const op = latest(db, job.id);
      if (!op || !nativeAbort(job, op)) return job;
      db.exec("PRAGMA busy_timeout = 500");
      try {
        return transaction(() => {
          const current = byId(job.id);
          const latestOp = latest(db, job.id);
          if (!latestOp || !nativeAbort(current, latestOp)) return current;
          if (current.launch === "attempted")
            db.prepare("UPDATE jobs SET launch='new', failure=NULL WHERE id=?").run(job.id);
          else
            db.prepare("UPDATE operations SET state='ready', failure=NULL WHERE job_id=? AND seq=?").run(job.id, latestOp.seq);
          return byId(job.id);
        });
      } catch (error) {
        throw new NativeDispatchDeferred((error as Error).message);
      } finally { db.exec(`PRAGMA busy_timeout = ${jobsWriterTimeoutMs}`); }
    },
    headlessReleaseProof,
    endNativeDelivery(checkout: string, run: string, id: string, commit?: () => void) {
      transaction(() => {
        db.prepare("INSERT OR IGNORE INTO native_delivery_ends (checkout,run,delivery_id) VALUES (?,?,?)")
          .run(checkout, run, id);
        commit?.();
      });
    },
    nativeDeliveryJobs(checkout: string, run: string, id: string) {
      return db.prepare(`SELECT * FROM jobs WHERE checkout=? AND pane_key IS NOT NULL
        AND CASE WHEN json_valid(runtime) THEN
          json_extract(runtime, '$.delivery.run')=? AND json_extract(runtime, '$.delivery.id')=?
        ELSE 0 END`).all(checkout, run, id)
        .map(decodeJob)
        .filter(job => job.runtime.backend !== "paseo" && nativeHarness(job.runtime) &&
          job.runtime.delivery?.run === run && job.runtime.delivery.id === id);
    },
    start(input: {
      checkout: string;
      key: string;
      content: string;
      runtime: Runtime;
      explicitBackend: Runtime["backend"] | undefined;
      pane: string | undefined;
    }) {
      return transaction(() => {
        assertDispatchOpen({ checkout: input.checkout, runtime: input.runtime });
        const hash = createHash("sha256").update(input.content).digest("hex");
        const row = rowByKey(input.checkout, input.key);
        if (row) {
          const existing = decodeJob(row);
          if (
            row.brief_hash !== hash ||
            (input.runtime.backend === "paseo" && input.runtime.role &&
              (existing.runtime.backend !== "paseo" || existing.runtime.role !== input.runtime.role)) ||
            ((existing.runtime.delivery || input.runtime.delivery) &&
              !isDeepStrictEqual(existing.runtime, input.runtime)) ||
            (input.explicitBackend && input.explicitBackend !== existing.runtime.backend) ||
            (input.pane && input.pane !== existing.pane)
          )
            throw new Refused("Start key already belongs to a different job request.");
          return existing;
        }
        if (!input.runtime.enabled)
          throw new Refused(input.runtime.backend + " is disabled in workers.yaml.");
        const paneKey = jobPaneKey(input.runtime, input.pane);
        const id = "j-" + randomUUID().replaceAll("-", "");
        const pi = input.runtime.backend !== "paseo";
        if (paneKey && db.prepare("SELECT id FROM jobs WHERE pane_key=?").get(paneKey))
          throw new Refused("Worker pane or slot is reserved by another job.");
        const socket = pi && !nativeHarness(input.runtime)
          ? join(mkdtempSync(join(realpathSync(tmpdir()), "cbw-")), "worker.json")
          : null;
        db.prepare(`INSERT INTO jobs
          (id,checkout,request_key,brief_hash,runtime,pane,pane_key,token,socket,session_file,created)
          VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(
          id,
          input.checkout,
          input.key,
          hash,
          JSON.stringify(input.runtime),
          input.pane ?? null,
          paneKey,
          pi ? randomUUID() : null,
          socket,
          pi ? join(state, id + ".jsonl") : null,
          new Date().toISOString(),
        );
        insertOperation(id, "", 1, input.content);
        return byId(id);
      });
    },
    pinLaunch,
    bind(id: string, binding: Binding) {
      db.prepare("UPDATE jobs SET binding=?, launch='bound' WHERE id=? AND launch='attempted'").run(
        JSON.stringify(binding),
        id,
      );
    },
    // The adapter proved there was no external call. Preserve the key and
    // workspace reservation and allow the next attempt to recheck inventory.
    deferBeforeDispatch(id: string, seq?: number) {
      if (nativeHarness(byId(id).runtime)) throw new Refused("Native admissions cannot be reset.");
      if (seq === undefined)
        db.prepare(
          "UPDATE jobs SET launch='new' WHERE id=? AND launch='attempted' AND binding IS NULL",
        ).run(id);
      else
        db.prepare(
          "UPDATE operations SET state='ready' WHERE job_id=? AND seq=? AND state='submitting' AND input IS NULL",
        ).run(id, seq);
    },
    refuseLaunch(id: string, reason: string) {
      db.prepare(
        "UPDATE jobs SET launch='refused', failure=?, pane_key=NULL WHERE id=? AND launch='attempted'",
      ).run(reason, id);
    },
    observation(id: string, binding: Binding, observed: Observation) {
      db.prepare("UPDATE jobs SET observation=? WHERE id=? AND binding=?").run(
        JSON.stringify(observed),
        id,
        JSON.stringify(binding),
      );
    },
    pinResume(id: string, prior: Binding) {
      return transaction(() => {
        const saved = byId(id);
        if (JSON.stringify(saved.binding) !== JSON.stringify(prior) || !prior.generation)
          return false;
        const op = latest(db, id);
        if (op && (op.state === "submitting" || op.state === "accepted"))
          throw new Refused("Resolve the last submitted prompt before relaunching.");
        return (
          db
            .prepare("INSERT OR IGNORE INTO worker_resumes(job_id,generation) VALUES (?,?)")
            .run(id, prior.generation).changes === 1
        );
      });
    },
    clearResume(id: string, generation: string) {
      db.prepare("DELETE FROM worker_resumes WHERE job_id=? AND generation=?").run(id, generation);
    },
    rebind(id: string, prior: Binding, next: Binding) {
      return transaction(() => {
        const op = latest(db, id);
        if (op && (op.state === "submitting" || op.state === "accepted"))
          throw new Refused("Resolve the last submitted prompt before rebinding.");
        return (
          db
            .prepare("UPDATE jobs SET binding=?, observation=NULL WHERE id=? AND binding=?")
            .run(JSON.stringify(next), id, JSON.stringify(prior)).changes === 1
        );
      });
    },
    paneOwner(paneKey: string) {
      const row = db.prepare("SELECT id FROM jobs WHERE pane_key=?").get(paneKey);
      return typeof row?.id === "string" ? byId(row.id) : undefined;
    },
    exhaustNativeLaunch(id: string, proof: NativeLaunchExhausted) {
      transaction(() => {
        const job = byId(id);
        if (!nativeHarness(job.runtime) || job.launch !== "attempted" || job.binding || operation(id, 1).state !== "ready")
          return;
        db.prepare("UPDATE jobs SET launch='refused', failure=? WHERE id=?").run(proof.message, id);
        // Sequence 1 was waiting for the binding. Keep the accepted launch
        // prompt as terminal evidence without claiming the managed prompt.
        db.prepare("UPDATE operations SET state='refused', failure=?, input=? WHERE job_id=? AND seq=1")
          .run(proof.message, proof.acceptedPrompt, id);
      });
    },
    releaseHeadless(id: string, proof: HeadlessReleaseProof) {
      transaction(() => {
        if (!isDeepStrictEqual(headlessReleaseProof(id, proof.interrupted === true), proof)) return;
        db.prepare("UPDATE jobs SET pane_key=NULL WHERE id=?").run(id);
      });
    },
    pinSubmit,
    claimSend(id: string, key: string, content: string, binding: Binding, checkReady: () => void) {
      return transaction(() => {
        const existing = db
          .prepare("SELECT * FROM operations WHERE job_id=? AND request_key=?")
          .get(id, key);
        let op: Operation;
        if (existing) {
          op = operationRow(existing);
          if (op.prompt !== content)
            throw new Refused("Operation key already belongs to a different prompt.");
          if (op.state !== "ready") return { op, claimed: false };
        } else {
          const prior = latest(db, id);
          if (prior && prior.state !== "completed" && prior.state !== "refused")
            throw new Refused("An earlier operation is still pending. Inspect job status.");
          op = insertOperation(id, key, (prior?.seq ?? 0) + 1, content);
        }
        // Both checks must succeed before a new key becomes visible to another controller.
        const native = nativeHarness(byId(id).runtime);
        if (native && !db.prepare("SELECT pane_key FROM jobs WHERE id=? AND pane_key IS NOT NULL").get(id))
          throw new Refused("This completed headless worker released its slot.");
        checkReady();
        if (!native && !pinSubmit(id, op.seq, binding))
          throw new Refused("Worker binding changed. Inspect job status.");
        return { op, claimed: true };
      });
    },
    receipt(id: string, seq: number, receipt: Receipt) {
      db.prepare(`UPDATE operations SET input=?, output=?, state=?, failure=? WHERE job_id=? AND seq=?
        AND state IN ('submitting','accepted')`).run(
        receipt.input,
        receipt.output,
        receipt.interrupted ? "refused" : receipt.output ? "completed" : "accepted",
        receipt.interrupted ? nativeInterruptionFailure : null,
        id,
        seq,
      );
    },
    unknownOperation(id: string, seq: number) {
      db.prepare(
        "UPDATE operations SET failure=? WHERE job_id=? AND seq=? AND state='submitting'",
      ).run("Submission outcome unknown. Check status to recover the receipt.", id, seq);
    },
    refuseOperation(id: string, seq: number, reason: string) {
      db.prepare(
        "UPDATE operations SET state='refused', failure=? WHERE job_id=? AND seq=? AND state='submitting'",
      ).run(reason, id, seq);
    },
  };
}
export type Store = ReturnType<typeof openJobs>;
