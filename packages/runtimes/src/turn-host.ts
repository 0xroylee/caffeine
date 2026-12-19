import { existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { runLegacy } from "@caffeine/core/intake-task/compat";
import { createTextOnce } from "@caffeine/core/shared/files";
import { command, NativeDispatchDeferred, nativeHarness, Refused, json } from "@caffeine/core/jobs/runtime";
import type { NativeDispatch } from "@caffeine/core/jobs/runtime";
import type { SavedJob } from "@caffeine/core/jobs/store";
import { abortedBeforeSpawn, turnAborted, turnFiles } from "@caffeine/core/jobs/turn-files";

export { turnFiles } from "@caffeine/core/jobs/turn-files";

type TurnOccupancy = "idle" | "running" | "settling" | "foreign worker";
type TurnReadiness = { observedAt: number; occupancy: TurnOccupancy };
type PreparedTurn = { exec(): void; discard?(): void };
export type TurnHost = {
  ready(job: SavedJob, settle?: boolean): void;
  finalReadiness(job: SavedJob): TurnReadiness;
  observe?(job: SavedJob): TurnOccupancy;
  prepare(job: SavedJob, shell: string, id: string): PreparedTurn;
};
export const quote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'";

type HerdrIO = typeof json;
function requireIdle(state: TurnOccupancy) {
  if (state !== "idle")
    throw new NativeDispatchDeferred("Use a reserved Herdr pane without another worker.", state === "settling");
}

export function createHerdrTurnHost(call: HerdrIO = json, action = command): TurnHost {
  const paneArgs = (job: SavedJob, args: string[]) => {
    if (job.runtime.backend !== "herdr") throw new Refused("Expected a Herdr profile.");
    return ["--session", job.runtime.session, "pane", ...args];
  };
  function occupant(job: SavedJob): TurnOccupancy {
    if (job.runtime.backend !== "herdr" || !job.pane || !/^w[1-9]\d*:p[1-9]\d*$/.test(job.pane))
      throw new Refused("Supply the pinned Herdr pane.");
    const agents = call("herdr", ["--session", job.runtime.session, "agent", "list"], job.checkout) as {
      result?: { agents?: { pane_id?: string; agent?: string; agent_session?: { agent?: string }; kind?: string; name?: string }[] };
    };
    if (!Array.isArray(agents?.result?.agents) || agents.result.agents.some(agent => typeof agent?.pane_id !== "string"))
      throw new Refused("Cannot verify Herdr agent inventory.");
    const occupants = agents.result.agents.filter(agent => agent.pane_id === job.pane);
    if (!occupants.length) return "idle";
    const row = occupants[0]!;
    const identity = row.agent ?? row.agent_session?.agent ?? row.kind ?? row.name;
    if (occupants.length !== 1 || identity !== nativeHarness(job.runtime) ||
        (row.agent && row.agent_session?.agent && row.agent !== row.agent_session.agent))
      return "foreign worker";
    const root = dirname(turnFiles(job, "ready").dir);
    if (!existsSync(root)) return "foreign worker";
    const latest = readdirSync(root).filter(id => /^[a-z0-9-]+$/.test(id)).map(id => turnFiles(job, id))
      .filter(files => existsSync(files.intent) && !turnAborted(files))
      .map(files => ({ files, dispatched: statSync(files.intent).mtimeMs }))
      .sort((a, b) => b.dispatched - a.dispatched)[0]?.files;
    if (!latest || !existsSync(latest.started)) return "foreign worker";
    if (!existsSync(latest.exit)) return "running";
    if (!/^\d+\n$/.test(readFileSync(latest.exit, "utf8")) || Date.now() - statSync(latest.exit).mtimeMs > 15_000)
      return "foreign worker";
    return "settling";
  }
  function checkPane(job: SavedJob) {
    const value = call("herdr", paneArgs(job, ["get", job.pane!]), job.checkout) as { result?: { pane?: { cwd?: string; foreground_cwd?: string } } };
    if (value?.result?.pane?.cwd !== job.checkout || value.result.pane.foreground_cwd !== job.checkout)
      throw new Refused("Herdr pane checkout does not match the assigned checkout.");
  }
  return {
    observe: occupant,
    ready(job, settle = true) {
      checkPane(job);
      const deadline = Date.now() + 10_000;
      const pause = new Int32Array(new SharedArrayBuffer(4));
      for (;;) {
        const state = occupant(job);
        if (state === "idle") return;
        if (!settle || state !== "settling" || Date.now() >= deadline) requireIdle(state);
        Atomics.wait(pause, 0, 0, 100);
      }
    },
    finalReadiness(job) {
      checkPane(job);
      return { observedAt: Date.now(), occupancy: occupant(job) };
    },
    prepare(job, shell) {
      // A private script keeps untrusted prompt bytes out of the pane command.
      const prefix = join(realpathSync(tmpdir()), "caffeine-turn-");
      if (!/^[a-zA-Z0-9_./-]+$/.test(prefix))
        throw new Refused("Herdr native turns require a temporary directory without shell metacharacters.");
      const directory = mkdtempSync(prefix);
      const discard = () => {
        try { rmSync(directory, { recursive: true, force: true }); } catch { /* Best-effort cleanup of an unsent script. */ }
      };
      try {
        const script = join(directory, "run.sh");
        const args = paneArgs(job, ["run", job.pane!, "sh", script]);
        writeFileSync(script, `rm -f ${quote(script)}; rmdir ${quote(directory)}\n` + shell + "\n", { mode: 0o600, flag: "wx" });
        return { exec: () => { action("herdr", args, job.checkout); }, discard };
      } catch (error) {
        discard();
        throw error;
      }
    },
  };
}

export type OrcaTurnIO = {
  inventory(job: SavedJob): unknown;
  create(job: SavedJob, args: string[]): void;
};
const realOrcaIO: OrcaTurnIO = {
  inventory: job => json("orca", ["terminal", "list", "--worktree", `path:${job.checkout}`, "--json"], job.checkout),
  create: (job, args) => { command("orca", args, job.checkout); },
};

export function createOrcaTurnHost(io: OrcaTurnIO = realOrcaIO): TurnHost {
  function finalReadiness(job: SavedJob): TurnReadiness {
    const profile = job.runtime;
    if (profile.backend !== "orca" || !profile.dedicated || !process.env.ORCA_USER_DATA_PATH ||
        resolve(process.env.ORCA_USER_DATA_PATH) !== profile.userDataPath ||
        realpathSync(profile.userDataPath) !== profile.userDataPath)
      throw new Refused("Use the pinned dedicated Orca profile via ORCA_USER_DATA_PATH.");
    const observedAt = Date.now();
    const inventory = io.inventory(job) as { result?: {
      truncated?: boolean; hostScope?: { hostIds?: string[]; omittedHostIds?: string[] };
      terminals?: { connected?: boolean; executionHostId?: string; worktreePath?: string }[];
    } };
    const scope = inventory.result?.hostScope;
    const terminals = inventory.result?.terminals;
    if (inventory.result?.truncated !== false || scope?.hostIds?.length !== 1 || scope.hostIds[0] !== "local" ||
        scope.omittedHostIds?.length !== 0 || !Array.isArray(terminals) ||
        terminals.some(row => row?.connected !== true || row.executionHostId !== "local" || row.worktreePath !== job.checkout))
      throw new Refused("Cannot verify the local Orca terminal inventory.");
    return { observedAt, occupancy: "idle" };
  }
  return {
    ready: finalReadiness,
    finalReadiness,
    prepare(job, shell, id) {
      const args = ["terminal", "create", "--worktree", `path:${job.checkout}`,
        "--title", `Caffeine native ${job.pane} ${id}`, "--command", "exec sh -c " + quote(shell), "--json"];
      return { exec: () => io.create(job, args) };
    },
  };
}

export function runTurn(host: TurnHost, job: SavedJob, id: string, argv: string[], prompt: string, dispatch?: NativeDispatch) {
  const f = turnFiles(job, id);
  const launchRetry = id.startsWith("ready-");
  if ((!dispatch || launchRetry) && existsSync(f.intent) && !turnAborted(f)) return;
  const intent = JSON.stringify({ prompt }) + "\n";
  const temp = f.intent + "." + randomUUID();
  let prepared: PreparedTurn | undefined;
  let attempted = false;
  try {
    let published = false;
    try {
      host.ready(job);
      mkdirSync(f.dir, { recursive: true, mode: 0o700 });
      writeFileSync(temp, intent, { flag: "wx", mode: 0o600 });
      const shell = [
        "umask 077",
        `(set -C; : > ${quote(f.started)}) || exit 1`,
        `cd ${quote(job.checkout)} || exit 1`,
        `${argv.map(quote).join(" ")} </dev/null >${quote(f.output)} 2>${quote(f.errors)}`,
        "result=$?",
        `printf '%s\\n' "$result" >${quote(f.exit + ".tmp")} && mv ${quote(f.exit + ".tmp")} ${quote(f.exit)}`,
      ].join("\n");
      prepared = host.prepare(job, shell, id);
      const publish = () => {
        if (turnAborted(f)) {
          unlinkSync(f.aborted);
          unlinkSync(f.intent);
        }
        // A newly pinned claim can replace a link left before a prior commit.
        const exclusive = launchRetry || !dispatch;
        if (!exclusive && existsSync(f.intent)) unlinkSync(f.intent);
        try { linkSync(temp, f.intent); }
        catch (error) {
          if (exclusive && (error as NodeJS.ErrnoException).code === "EEXIST") return;
          throw error;
        }
        published = true;
      };
      if (dispatch) {
        if (!dispatch.admit(publish)) return;
      } else publish();
    } catch (error) {
      if (published) try { unlinkSync(f.intent); } catch { /* The unpinned row remains authoritative. */ }
      if (error instanceof NativeDispatchDeferred) throw error;
      throw new NativeDispatchDeferred((error as Error).message);
    }
    if (!published) return;
    try {
      const { observedAt, occupancy } = host.finalReadiness(job);
      try { dispatch?.beforeSpawn?.(); }
      catch (error) { throw new NativeDispatchDeferred((error as Error).message, false); }
      requireIdle(occupancy);
      if (Date.now() - observedAt > 1500)
        throw new NativeDispatchDeferred("Native worker inventory changed or expired before dispatch.");
    } catch (error) {
      // A missing or unreadable proof leaves the committed admission uncertain.
      try { runLegacy(createTextOnce(f.aborted, abortedBeforeSpawn)); }
      catch (cause) { throw new Error("Could not record that the native turn was aborted before spawn.", { cause }); }
      try { dispatch?.resetAfterAbort?.(); } catch { /* Reconciliation can read the proof later. */ }
      if (error instanceof NativeDispatchDeferred) throw error;
      throw new NativeDispatchDeferred((error as Error).message);
    }
    attempted = true;
    try { prepared.exec(); }
    catch (error) {
      if (dispatch && error instanceof Refused) throw new Error(error.message, { cause: error });
      throw error;
    }
  } finally {
    if (!attempted) prepared?.discard?.();
    try { unlinkSync(temp); } catch { /* Admission evidence is stored at the final path. */ }
  }
}
