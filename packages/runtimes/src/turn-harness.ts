import { createHash } from "node:crypto";
import { existsSync, lstatSync, readFileSync, realpathSync } from "node:fs";
import { NativeLaunchExhausted, Refused, nativeHarness, operationPrompt } from "@caffeine/core/jobs/runtime";
import type { Binding, NativeDispatch, PiProfile, RuntimeAdapter } from "@caffeine/core/jobs/runtime";
import type { SavedJob, Operation } from "@caffeine/core/jobs/store";
import { turnAborted, turnId } from "@caffeine/core/jobs/turn-files";
import { isReadyReply } from "@caffeine/core/routes/verify/ready";
import { runTurn, turnFiles } from "./turn-host.ts";
import type { TurnHost } from "./turn-host.ts";
import { claudeHarness } from "./claude-harness.ts";
import { codexHarness } from "./codex-harness.ts";

type Evidence = { accepted: true; reply?: string; missingRead?: boolean };
export type TurnHarness = {
  command(profile: PiProfile, job: SavedJob, session: string | null, prompt: string, ready: boolean): string[];
  ready(profile: PiProfile, job: SavedJob, token: string, output: string): { session: string; file: string } | undefined;
  readyAccepted(job: SavedJob, token: string, output: string, prompt: string): boolean;
  reply(profile: PiProfile, job: SavedJob, session: string, file: string, prompt: string, output: string): Evidence | undefined;
  output(file: string): string | undefined;
};

export function nativeRows(file: string): any[] {
  if (!lstatSync(file).isFile()) throw new Refused(`Expected a native transcript file at ${file}.`);
  const text = new TextDecoder("utf-8", { fatal: true }).decode(readFileSync(file));
  return text.split("\n").filter(line => line.trim()).map(line => JSON.parse(line));
}

export function routeMismatch(profile: PiProfile, model: unknown, effort: unknown) {
  if (model !== profile.model || effort !== profile.effort)
    throw new Refused(`Native route differs from pin: expected ${profile.model} / ${profile.effort}, observed ${String(model)} / ${String(effort)}.`);
}

export function nativePlanning(prompt: string) {
  return prompt.split("\n\n", 2)[1]?.startsWith("Plan the confirmed task without editing files.") === true;
}

export function requestedReads(prompt: string) {
  const lines = [...prompt.matchAll(/^(?:Diff|Assignment file): (.+)$/gm)];
  return lines.flatMap(([, path]) => {
    if (!path) return [];
    const parts = /^Assignment parts: (\d+)$/m.exec(prompt)?.[1];
    return parts && path.endsWith("-1.txt") ? Array.from({ length: Number(parts) }, (_, i) => path.replace(/-1\.txt$/, `-${i + 1}.txt`)) : [path];
  });
}
export function readMatch(reads: unknown[], path: string) {
  return reads.some(read => {
    if (typeof read !== "string") return false;
    try { return realpathSync(read) === realpathSync(path); } catch { return false; }
  });
}

function profile(job: SavedJob) {
  if (job.runtime.backend === "paseo" || !job.runtime.delivery || !nativeHarness(job.runtime) ||
      !job.runtime.effort || job.runtime.fast !== false || !job.pane)
    throw new Refused("Expected a pinned native delivery worker profile.");
  return job.runtime;
}
const adapterFor = (job: SavedJob) => nativeHarness(job.runtime) === "claude" ? claudeHarness : codexHarness;
const exit = (file: string) => existsSync(file) ? readFileSync(file, "utf8").trim() : undefined;

const readyId = (attempt: number) => attempt === 1 ? "ready" : "ready-" + attempt;
export function nativeLaunchAttempts(job: SavedJob) {
  let attempt = 1;
  for (;;) {
    const next = turnFiles(job, readyId(attempt + 1));
    if (!existsSync(next.intent) || turnAborted(next)) return attempt;
    attempt++;
  }
}

export function createTurnRuntime(host: TurnHost, selectedHarness?: TurnHarness): RuntimeAdapter {
  const harness = (job: SavedJob) => selectedHarness ?? adapterFor(job);
  function readiness(job: SavedJob, attempt: number) {
    const token = job.launchToken! + (attempt === 1 ? "" : "-" + attempt);
    const identity = attempt === 1 ? job : {
      ...job, id: "j-" + createHash("sha256").update(job.id + ":" + attempt).digest("hex").slice(0, 32),
    };
    return { token, identity, prompt: "Reply only: READY " + token };
  }
  function launch(job: SavedJob, attempt: number, dispatch?: NativeDispatch) {
    const { identity, prompt } = readiness(job, attempt);
    runTurn(host, job, readyId(attempt), harness(job).command(profile(job), identity, null, prompt, true), prompt, dispatch);
  }
  function binding(job: SavedJob, attempt = nativeLaunchAttempts(job)) {
    const f = turnFiles(job, readyId(attempt));
    const status = exit(f.exit);
    if (status === undefined) return null;
    if (status !== "0") throw new Refused(`Native readiness turn failed. Inspect ${f.errors}.`);
    const { token, identity } = readiness(job, attempt);
    if (!isReadyReply(harness(job).output(f.output), token))
      throw new Refused("Native readiness reply did not match the launch token.");
    let observed: ReturnType<TurnHarness["ready"]>;
    try {
      observed = harness(job).ready(profile(job), identity, token, f.output);
    } catch (error) {
      if (error instanceof Refused) throw error;
      throw new Refused(`Native session needs attention at ${job.binding?.endpoint ?? f.output}: ${(error as Error).message}`);
    }
    if (!observed) throw new Refused(`Native session evidence unavailable. Inspect ${job.binding?.endpoint ?? f.output}.`);
    return { target: job.pane!, session: observed.session, generation: job.id, endpoint: observed.file };
  }
  function assertBinding(job: SavedJob, saved: Binding) {
    const observed = binding(job);
    if (!observed || observed.session !== saved.session || observed.endpoint !== saved.endpoint ||
        observed.target !== saved.target || observed.generation !== saved.generation)
      throw new Refused("The saved native session changed.");
  }
  return {
    async launch(job, dispatch) { launch(job, 1, dispatch); },
    async find(job, recover) {
      const attempt = nativeLaunchAttempts(job);
      const files = turnFiles(job, readyId(attempt));
      const status = exit(files.exit);
      if (recover && status && /^[1-9]\d*$/.test(status) && existsSync(files.started)) {
        const { token, identity, prompt } = readiness(job, attempt);
        if (!harness(job).readyAccepted(identity, token, files.output, prompt))
          throw new Refused(`Native readiness prompt evidence unavailable. Inspect ${files.errors}.`);
        if (attempt >= recover.maxAttempts) throw new NativeLaunchExhausted(prompt);
        recover.beforeRetry?.();
        launch(job, attempt + 1, recover.dispatch);
        return null;
      }
      return binding(job, attempt);
    },
    async observe(job, saved) {
      assertBinding(job, saved);
      const status = host.observe?.(job) ?? "idle";
      return { status, at: new Date().toISOString(), send: status === "idle" };
    },
    async submit(job, saved, prompt, dispatch) {
      assertBinding(job, saved);
      runTurn(host, job, turnId(prompt), harness(job).command(profile(job), job, saved.session, prompt, false), prompt, dispatch);
    },
    async receipt(job, saved, prompt) {
      const f = turnFiles(job, turnId(prompt));
      if (!existsSync(f.intent) || turnAborted(f)) return null;
      assertBinding(job, saved);
      const status = exit(f.exit);
      let evidence: Evidence | undefined;
      try {
        evidence = harness(job).reply(profile(job), job, saved.session!, saved.endpoint!, prompt, f.output);
      } catch (error) {
        if (error instanceof Refused) throw error;
        if (status !== undefined) throw new Refused(`Native transcript needs attention at ${saved.endpoint}: ${(error as Error).message}`);
        return null;
      }
      if (!evidence) {
        if (status !== undefined) throw new Refused(`Native prompt evidence unavailable. Inspect ${f.errors} and the native transcript.`);
        return null;
      }
      if (status !== undefined && status !== "0") return { input: prompt, output: null, interrupted: true };
      if (status !== "0" || !evidence.reply) return { input: prompt, output: null };
      if (harness(job).output(f.output) !== evidence.reply.trim())
        throw new Refused(`Native turn output differs from the saved transcript. Inspect ${f.output}.`);
      return { input: prompt, output: evidence.reply };
    },
  };
}

export function nativeReply(job: SavedJob, op: Operation) {
  const prompt = operationPrompt(op.marker, op.prompt);
  const file = turnFiles(job, turnId(prompt)).output;
  const evidence = adapterFor(job).reply(profile(job), job, job.binding!.session!, job.binding!.endpoint!, prompt, file);
  if (!evidence?.reply || evidence.reply !== op.output)
    throw new Refused("Saved native reply evidence is unavailable.");
  return { reply: evidence.reply, ...(evidence.missingRead ? { missingRead: true } : {}) };
}
