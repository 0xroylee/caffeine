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
import { decodeRuntime, Refused, SubmissionAccess } from "./runtime.ts";
import type { Binding, JobIdentity, Observation, Receipt, Runtime } from "./runtime.ts";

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
  }),
);
const decodeObservation = Schema.decodeUnknownSync(
  Schema.Struct({
    status: Schema.String,
    at: Schema.String,
    send: Schema.Boolean,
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
    access: Schema.optionalKey(Schema.NullOr(Schema.fromJsonString(SubmissionAccess))),
  }),
);
export type Operation = ReturnType<typeof operationRow>;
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
  delivery?: { id: string; role: string };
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
    ...(job.runtime.backend !== "paseo" && job.runtime.delivery
      ? { delivery: { id: job.runtime.delivery.id, role: job.runtime.delivery.role } }
      : {}),
    target: job.binding?.target ?? job.pane,
    status,
    observedAt: job.observation?.at ?? null,
    lastObservation:
      job.observation?.lastStatus && job.observation.lastAt
        ? { status: job.observation.lastStatus, at: job.observation.lastAt }
        : null,
    actions:
      job.runtime.backend !== "paseo" && job.runtime.delivery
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
      .prepare("SELECT state, prompt FROM operations WHERE job_id=? AND request_key=?")
      .get(job, key);
  } finally {
    db.close();
  }
}

export function operationSubmitted(state: string, job: string, key: string): boolean {
  const row = savedOperation(state, job, key);
  return !!row && ["submitting", "accepted", "completed"].includes(String(row.state));
}

export function operationPrompt(state: string, job: string, key: string) {
  if (!existsSync(join(state, "jobs.sqlite"))) return;
  const prompt = savedOperation(state, job, key)?.prompt;
  if (typeof prompt === "string") return prompt;
}

export function readJobs(state: string): { jobs: JobView[]; notices: string[] } {
  const file = join(state, "jobs.sqlite");
  if (!existsSync(file)) return { jobs: [], notices: [] };
  const db = new DatabaseSync(file, { readOnly: true, timeout: 1000 });
  try {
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
  } finally {
    db.close();
  }
}
function latest(db: DatabaseSync, id: string) {
  const row = db
    .prepare("SELECT * FROM operations WHERE job_id=? ORDER BY seq DESC LIMIT 1")
    .get(id);
  return row ? operationRow(row) : null;
}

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
  const db = new DatabaseSync(file, { timeout: 5000 });
  db.exec(`
    PRAGMA synchronous=FULL;
    CREATE TABLE IF NOT EXISTS jobs (
      id TEXT PRIMARY KEY, checkout TEXT NOT NULL, request_key TEXT NOT NULL, brief_hash TEXT NOT NULL,
      runtime TEXT NOT NULL, pane TEXT, pane_key TEXT UNIQUE, token TEXT, socket TEXT, session_file TEXT,
      created TEXT NOT NULL, launch TEXT NOT NULL DEFAULT 'new', binding TEXT, observation TEXT, failure TEXT,
      UNIQUE(checkout,request_key)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS worker_resumes (
      job_id TEXT NOT NULL REFERENCES jobs(id), generation TEXT NOT NULL, PRIMARY KEY(job_id,generation)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS operations (
      job_id TEXT NOT NULL REFERENCES jobs(id), seq INTEGER NOT NULL, request_key TEXT NOT NULL,
      marker TEXT NOT NULL, prompt TEXT NOT NULL, state TEXT NOT NULL DEFAULT 'ready',
      input TEXT, output TEXT, failure TEXT, access TEXT, PRIMARY KEY(job_id,seq), UNIQUE(job_id,request_key)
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
  const hasAccessColumn = () => db.prepare("PRAGMA table_info(operations)").all()
    .some((column) => column.name === "access");
  if (!hasAccessColumn())
    transaction(() => {
      if (!hasAccessColumn()) db.exec("ALTER TABLE operations ADD COLUMN access TEXT");
    });
  const byId = (id: string) => {
    const row = db.prepare("SELECT * FROM jobs WHERE id=?").get(id);
    if (!row) throw new Refused("Job not found.");
    return decodeJob(row);
  };
  function operation(id: string, seq: number) {
    return operationRow(
      db.prepare("SELECT * FROM operations WHERE job_id=? AND seq=?").get(id, seq),
    );
  }
  function insertOperation(
    id: string, key: string, seq: number, content: string, access?: SubmissionAccess,
  ) {
    db.prepare(
      "INSERT INTO operations(job_id,seq,request_key,marker,prompt,access) VALUES (?,?,?,?,?,?)",
    ).run(
      id, seq, key, `[caffeine ${id}/${seq} ${randomUUID()}]`, content,
      access ? JSON.stringify(access) : null,
    );
    return operation(id, seq);
  }
  function pinSubmit(id: string, seq: number, binding: Binding) {
    return (
      db
        .prepare(`UPDATE operations SET state='submitting' WHERE job_id=? AND seq=? AND state='ready'
        AND EXISTS (SELECT 1 FROM jobs WHERE id=? AND binding=?)`)
        .run(id, seq, id, JSON.stringify(binding)).changes === 1
    );
  }
  return {
    close: () => db.close(),
    byId,
    all: () => db.prepare("SELECT * FROM jobs").all().map(decodeJob),
    latest: (id: string) => latest(db, id),
    operation,
    view: (id: string, op?: Operation) => publicView(byId(id), op ?? latest(db, id)),
    start(input: {
      checkout: string;
      key: string;
      content: string;
      runtime: Runtime;
      explicitBackend: Runtime["backend"] | undefined;
      pane: string | undefined;
    }) {
      return transaction(() => {
        const hash = createHash("sha256").update(input.content).digest("hex");
        const row = db
          .prepare("SELECT * FROM jobs WHERE checkout=? AND request_key=?")
          .get(input.checkout, input.key);
        if (row) {
          const existing = decodeJob(row);
          if (
            row.brief_hash !== hash ||
            (((existing.runtime.backend !== "paseo" && existing.runtime.delivery) ||
              (input.runtime.backend !== "paseo" && input.runtime.delivery)) &&
              !isDeepStrictEqual(existing.runtime, input.runtime)) ||
            (input.explicitBackend && input.explicitBackend !== existing.runtime.backend) ||
            (input.pane && input.pane !== existing.pane)
          )
            throw new Refused("Start key already belongs to a different job request.");
          return existing;
        }
        if (!input.runtime.enabled)
          throw new Refused(input.runtime.backend + " is disabled in workers.yaml.");
        if (input.runtime.backend === "herdr" && !input.pane)
          throw new Refused("Pass --pane for the configured Herdr session.");
        if (input.runtime.backend === "paseo" && input.pane)
          throw new Refused("--pane applies to local Pi workers.");
        const id = "j-" + randomUUID().replaceAll("-", "");
        if (
          input.runtime.backend === "orca" &&
          (!input.pane || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(input.pane))
        )
          throw new Refused("Pass a valid dedicated Orca worker slot with --pane.");
        const pi = input.runtime.backend !== "paseo";
        const paneKey =
          input.runtime.backend === "herdr"
            ? JSON.stringify([input.runtime.configRoot, input.runtime.session, input.pane])
            : input.runtime.backend === "orca"
              ? JSON.stringify(["orca", input.runtime.userDataPath, input.pane])
              : null;
        if (paneKey && db.prepare("SELECT id FROM jobs WHERE pane_key=?").get(paneKey))
          throw new Refused("Worker pane or slot is reserved by another job.");
        const socket = pi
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
    pinLaunch(id: string) {
      return (
        db.prepare("UPDATE jobs SET launch='attempted' WHERE id=? AND launch='new'").run(id)
          .changes === 1
      );
    },
    bind(id: string, binding: Binding) {
      db.prepare("UPDATE jobs SET binding=?, launch='bound' WHERE id=? AND launch='attempted'").run(
        JSON.stringify(binding),
        id,
      );
    },
    // The adapter proved there was no external call. Preserve the key and
    // workspace reservation and allow the next attempt to recheck inventory.
    deferBeforeDispatch(id: string, seq?: number) {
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
    pinSubmit,
    claimSend(
      id: string, key: string, content: string, binding: Binding, checkReady: () => void,
      access?: SubmissionAccess,
    ) {
      return transaction(() => {
        const existing = db
          .prepare("SELECT * FROM operations WHERE job_id=? AND request_key=?")
          .get(id, key);
        let op: Operation;
        if (existing) {
          op = operationRow(existing);
          if (op.prompt !== content || !isDeepStrictEqual(op.access ?? undefined, access))
            throw new Refused("Operation key already belongs to a different prompt.");
          if (op.state !== "ready") return { op, claimed: false };
        } else {
          const prior = latest(db, id);
          if (prior && prior.state !== "completed" && prior.state !== "refused")
            throw new Refused("An earlier operation is still pending. Inspect job status.");
          op = insertOperation(id, key, (prior?.seq ?? 0) + 1, content, access);
        }
        // Both checks must succeed before a new key becomes visible to another controller.
        checkReady();
        if (!pinSubmit(id, op.seq, binding))
          throw new Refused("Worker binding changed. Inspect job status.");
        return { op, claimed: true };
      });
    },
    receipt(id: string, seq: number, receipt: Receipt) {
      db.prepare(`UPDATE operations SET input=?, output=?, state=?, failure=NULL WHERE job_id=? AND seq=?
        AND state IN ('submitting','accepted')`).run(
        receipt.input,
        receipt.output,
        receipt.output ? "completed" : "accepted",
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
