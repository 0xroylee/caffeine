import type { PiRuntimeAdapter } from "./adapter.ts";
import type { Plugin, PluginManifest } from "@caffeine/plugin-contract";
import { existsSync, lstatSync, realpathSync } from "node:fs";
import { isAbsolute, join, resolve, sep } from "node:path";
import * as Schema from "effect/Schema";
import { command, DeferredBeforeDispatch, jobStatePath, json, orcaSlot, Refused, workerAssets } from "@caffeine/core/jobs/runtime";
import { piHarness, SocketOffline, type HarnessAdapter } from "./pi-harness.ts";
import {
  inventoryPanes,
  resolveOrcaIdentity,
  type OrcaInventory,
  type PiIdentity,
} from "./orca-identity.ts";
import { openJobs, type SavedJob } from "@caffeine/core/jobs/store";
import type { Binding } from "@caffeine/core/jobs/runtime";

const inventorySchema = Schema.decodeUnknownSync(
  Schema.Struct({
    result: Schema.Struct({
      truncated: Schema.Boolean,
      hostScope: Schema.Struct({
        hostIds: Schema.Array(Schema.String),
        omittedHostIds: Schema.Array(Schema.String),
      }),
      terminals: Schema.Array(
        Schema.Struct({
          tabId: Schema.String,
          leafId: Schema.String,
          connected: Schema.Boolean,
          executionHostId: Schema.optionalKey(Schema.String),
          worktreePath: Schema.optionalKey(Schema.String),
          agentIdentity: Schema.optionalKey(Schema.String),
        }),
      ),
    }),
  }),
);

function settings(job: SavedJob) {
  const pi = piHarness.settings(job);
  if (pi.runtime.backend !== "orca" || !job.pane)
    throw new Refused("Missing dedicated Orca worker slot.");
  const runtime = pi.runtime;
  let actual: string;
  try {
    actual = realpathSync(runtime.userDataPath);
  } catch {
    throw new Refused("The pinned Orca profile directory is unavailable.");
  }
  if (
    !runtime.enabled ||
    !runtime.dedicated ||
    !process.env.ORCA_USER_DATA_PATH ||
    resolve(process.env.ORCA_USER_DATA_PATH) !== resolve(runtime.userDataPath) ||
    actual !== resolve(runtime.userDataPath)
  )
    throw new Refused("Use the pinned dedicated Orca profile via ORCA_USER_DATA_PATH.");
  return { ...pi, runtime };
}

function inventory(job: SavedJob): OrcaInventory {
  settings(job);
  return inventorySchema(
    json(
      "orca",
      ["terminal", "list", "--worktree", `path:${job.checkout}`, "--json"],
      job.checkout,
    ),
  ).result;
}

async function direct(job: SavedJob) {
  const { session } = settings(job);
  const loc = piHarness.readLocator(job);
  if (!loc) return null;
  try {
    const reply = await piHarness.request(job, loc.endpoint, { kind: "identify" });
    // Discovery retries transport failures. A live Pi refusal is conclusive.
    const { refused } = piHarness.response(reply);
    if (refused) throw new Refused(refused);
    const result = piHarness.identifyOrca(reply);
    if (
      result.session !== loc.session ||
      result.generation !== loc.generation ||
      result.file !== session ||
      result.cwd !== job.checkout ||
      !result.pane ||
      result.processId !== loc.processId ||
      (result.processId !== undefined &&
        (!Number.isSafeInteger(result.processId) || result.processId <= 0)) ||
      (job.runtime.backend !== "paseo" && job.runtime.delivery && !result.verified)
    )
      throw new Refused("Pi identity differs from the pinned worker.");
    return { ...result, endpoint: loc.endpoint };
  } catch (error) {
    if (error instanceof SocketOffline) return null;
    throw error;
  }
}

async function snapshot(job: SavedJob) {
  const store = openJobs(jobStatePath());
  let candidates: SavedJob[];
  try {
    candidates = store
      .all()
      .filter(
        (other) =>
          other.checkout === job.checkout &&
          other.runtime.backend === "orca" &&
          job.runtime.backend === "orca" &&
          other.runtime.userDataPath === job.runtime.userDataPath &&
          other.launch !== "refused",
      );
  } finally {
    store.close();
  }
  const rows = await Promise.all(
    candidates.map(async (other) => ({ job: other, identity: await direct(other) })),
  );
  const live = rows.filter((row) => row.identity !== null);
  if (new Set(live.map((row) => row.identity!.pane)).size !== live.length)
    throw new Refused("Multiple Pi identities claim one Orca pane.");
  return live;
}

type OrcaIO = {
  inventory: typeof inventory;
  snapshot: typeof snapshot;
  create: (job: SavedJob, args: string[], timeout: number) => void;
  submit: HarnessAdapter["request"];
  processExited?: (pid: number) => boolean;
};
const realIO: OrcaIO = {
  inventory,
  snapshot,
  create: (job, args, timeout) => {
    json("orca", args, job.checkout, timeout);
  },
  submit: piHarness.request,
};

// Only raised before create/submit. A terminal without a native identity
// cannot safely be ignored, classified as advisory, or closed by Caffeine.
export class OrcaInventoryBlocked extends DeferredBeforeDispatch {}
function requireKnownTerminals(list: OrcaInventory, rows: Awaited<ReturnType<typeof snapshot>>) {
  const known = new Set(rows.map((r) => r.identity!.pane));
  const extra = list.terminals.map((t) => t.tabId + ":" + t.leafId).filter((id) => !known.has(id));
  if (extra.length || list.terminals.length !== rows.length) {
    const ids = extra.map((id) => JSON.stringify(id)).join(", ") || "missing terminal";
    throw new OrcaInventoryBlocked(
      "Orca inventory and live Pi processes differ. Check " +
        ids +
        " in the dedicated profile. Restore the worker connection or close only a confirmed abandoned terminal, then resume the same run.",
    );
  }
}

// Every inventory read before a side effect must use the same retry
// semantics, even if a new terminal appears between the two snapshots.
function readInventory(job: SavedJob, io: OrcaIO, rows: Awaited<ReturnType<typeof snapshot>>) {
  try {
    const result = io.inventory(job);
    requireKnownTerminals(result, rows);
    inventoryPanes(result, job.checkout);
    return result;
  } catch (error) {
    if (error instanceof OrcaInventoryBlocked) throw error;
    throw new OrcaInventoryBlocked(
      "Cannot verify Orca inventory. Check the dedicated profile and resume the same run. " +
        (error as Error).message,
    );
  }
}

async function current(job: SavedJob, io: OrcaIO) {
  const rows = await io.snapshot(job);
  const own = rows.find((row) => row.job.id === job.id)?.identity;
  if (!own) return null;
  const identities = new Map<string, PiIdentity>(
    rows.map(({ identity: row }) => [
      row!.pane,
      { pane: row!.pane, cwd: row!.cwd, id: row!.session, file: row!.file },
    ]),
  );
  await resolveOrcaIdentity(
    job.checkout,
    { pane: own.pane, id: own.session, file: own.file },
    async () => readInventory(job, io, rows),
    async (pane) => {
      const found = identities.get(pane);
      if (!found) throw new Error("No direct Pi identity");
      return found;
    },
  );
  return {
    binding: {
      target: own.pane,
      session: own.session,
      generation: own.generation,
      endpoint: own.endpoint,
      ...(own.processId === undefined ? {} : { processId: own.processId }),
    },
    ready: own.ready,
  };
}

const quote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'";
export function createOrcaRuntime(io: OrcaIO = realIO): PiRuntimeAdapter {
  return {
    delivery: {
      title: "Local Orca delivery",
      panePattern: orcaSlot,
      fixedTarget: false,
      observationRefusal: "stop",
      // Each start inventories the entire checkout. Only one launch may change it at a time.
      review: {
        mode: "exclusive",
        reason: "Orca reserves the dedicated profile for required reviewers.",
      },
      defaultPanes: (id) => ({ implementer: "build-" + id, reviewer: "review-" + id }),
      defaultChecksFile({ orcaChecksFile }) {
        if (typeof orcaChecksFile !== "string" || !isAbsolute(orcaChecksFile))
          throw new Refused("Set backends.orca.checksFile to an absolute path in workers.yaml or pass --checks FILE.");
        return orcaChecksFile;
      },
      readReply: piHarness.deliveryReply,
    },
    async launch(job) {
      const { runtime, socket, session, token } = settings(job);
      piHarness.verifySavedSession(job, session);
      let orcaVersion: string, piVersion: string;
      try {
        orcaVersion = command("orca", ["--version"], job.checkout).trim();
        piVersion = command("pi", ["--version"], job.checkout).trim();
      } catch {
        throw new Refused("Orca or Pi executable is unavailable; no worker was started.");
      }
      if (orcaVersion !== "1.4.310" || piVersion !== "1.10.0")
        throw new Refused("Orca jobs require Orca 1.4.310 and Pi 1.10.0.");
      const extension = join(workerAssets(), "herdr-submit.ts");
      if (!existsSync(extension) || !existsSync(runtime.statusExtension))
        throw new Refused("The Pi worker or Orca status extension is missing.");
      const statusPath = realpathSync(runtime.statusExtension);
      if (
        statusPath !== resolve(runtime.statusExtension) ||
        statusPath === job.checkout ||
        statusPath.startsWith(job.checkout + sep) ||
        !lstatSync(statusPath).isFile()
      )
        throw new Refused(
          "Keep the trusted Orca status extension outside the checkout at a canonical path.",
        );
      const running = await io.snapshot(job);
      const first = readInventory(job, io, running);
      // Check all existing terminals, including uninstrumented copies, before launch.
      const map = new Map(running.map(({ identity: row }) => [row!.pane, row!]));
      if (first.terminals.length) {
        const control = running[0]?.identity;
        if (!control) throw new Refused("Orca inventory contains unverified terminals.");
        await resolveOrcaIdentity(
          job.checkout,
          { pane: control.pane, id: control.session, file: control.file },
          async () => readInventory(job, io, running),
          async (pane) => {
            const row = map.get(pane);
            if (!row) throw new Error("unverified");
            return { pane: row.pane, cwd: row.cwd, id: row.session, file: row.file };
          },
        );
      } else {
        readInventory(job, io, running);
      }
      if (
        running.some(
          ({ identity: row }) =>
            row!.file === session || (job.binding && row!.session === job.binding.session),
        )
      )
        throw new Refused("The saved Pi session is already running.");
      const args = [
        "pi",
        "--provider",
        runtime.provider,
        "--model",
        runtime.model,
        ...(runtime.delivery
          ? ["--no-context-files", "--no-prompt-templates", "--thinking", runtime.thinking ?? "off"]
          : []),
        "--no-mcp",
        "--no-extensions",
        "--no-skills",
        ...(runtime.tools.length ? ["--tools", runtime.tools.join(",")] : ["--no-tools"]),
        "--session",
        session,
        "-e",
        runtime.statusExtension,
        "-e",
        extension,
        "--caffeine-worker-socket",
        socket,
        "--caffeine-worker-token",
        token,
        "--caffeine-worker-session",
        session,
      ];
      io.create(
        job,
        [
          "terminal",
          "create",
          "--worktree",
          `path:${job.checkout}`,
          "--title",
          `Caffeine ${job.id}`,
          "--command",
          "exec " + args.map(quote).join(" "),
          "--json",
        ],
        runtime.startTimeoutMs + 2000,
      );
    },
    async find(job) {
      return (await current(job, io))?.binding ?? null;
    },
    async observe(job, binding) {
      const now = await current(job, io);
      const same =
        now?.binding.target === binding.target &&
        now.binding.session === binding.session &&
        now.binding.generation === binding.generation &&
        now.binding.endpoint === binding.endpoint &&
        now.binding.processId === binding.processId;
      return {
        status: same
          ? now.ready
            ? "idle"
            : "working"
          : now?.binding.session === binding.session
            ? "needs resume"
            : "unavailable",
        at: new Date().toISOString(),
        send: !!same && now!.ready,
      };
    },
    async finishedAfterExit(job, binding) {
      const pid = binding.processId;
      if (!Number.isSafeInteger(pid) || !pid || pid <= 0 || !binding.session || !job.sessionFile)
        return false;
      const exited =
        io.processExited ??
        ((id: number) => {
          try {
            process.kill(id, 0);
            return false;
          } catch (error) {
            return (error as NodeJS.ErrnoException).code === "ESRCH";
          }
        });
      if (!exited(pid)) return false;
      const rows = await io.snapshot(job);
      const first = io.inventory(job);
      const keys = inventoryPanes(first, job.checkout);
      if (rows.length !== keys.length || keys.includes(binding.target)) return false;
      if (
        rows.some(
          ({ identity: row }) =>
            row!.session === binding.session ||
            row!.file === job.sessionFile ||
            row!.processId === pid,
        )
      )
        return false;
      if (rows.length) {
        const map = new Map(rows.map(({ identity: row }) => [row!.pane, row!]));
        const control = rows[0]!.identity!;
        await resolveOrcaIdentity(
          job.checkout,
          { pane: control.pane, id: control.session, file: control.file },
          async () => io.inventory(job),
          async (pane) => {
            const row = map.get(pane);
            if (!row) throw new Refused("A Pi terminal did not provide identity evidence.");
            return { pane: row.pane, cwd: row.cwd, id: row.session, file: row.file };
          },
        );
      } else if (
        JSON.stringify(inventoryPanes(io.inventory(job), job.checkout)) !== JSON.stringify(keys)
      )
        return false;
      const after = await io.snapshot(job);
      const fingerprint = (values: typeof rows) =>
        values
          .map(({ job: j, identity: row }) => [
            j.id,
            row!.pane,
            row!.session,
            row!.file,
            row!.generation,
            row!.endpoint,
            row!.processId,
          ])
          .sort((a, b) => String(a[0]).localeCompare(String(b[0])));
      return (
        exited(pid) && JSON.stringify(fingerprint(rows)) === JSON.stringify(fingerprint(after))
      );
    },
    async submit(job, binding: Binding, prompt) {
      const now = await current(job, io);
      if (
        !now ||
        JSON.stringify(now.binding) !== JSON.stringify(binding) ||
        !now.ready ||
        !binding.endpoint
      )
        throw new Refused("Orca Pi worker identity changed or is unavailable.");
      const response = piHarness.response(
        await io.submit(job, binding.endpoint, {
          kind: "submit",
          ...binding,
          pane: binding.target,
          text: prompt,
        }),
      );
      if (response.refused) throw new Refused(response.refused);
      if (!response.submitted) throw new Error("Pi submission has no receipt.");
    },
    receipt: piHarness.receipt,
  };
}
export const orcaRuntime = createOrcaRuntime();

export const orcaManifest = {
  id: "orca",
  version: "1.0.0",
  apiVersion: 1,
  capabilities: ["runtime"],
} as const satisfies PluginManifest;

export const orcaPlugin = {
  manifest: orcaManifest,
  implementations: { runtime: orcaRuntime },
} satisfies Plugin<typeof orcaManifest>;
