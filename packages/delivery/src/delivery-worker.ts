import { isDeepStrictEqual } from "node:util";
import { paseoTurn } from "./paseo-worker.ts";
import { assertFrozen } from "./delivery-git.ts";
import { nativeLaunchAttempts, nativeReply, piRuntime, resumeJob, sendJob, startJob, statusJob } from "./jobs.ts";
import { jobStatePath, localProfile, nativeHarness, Refused, type PaseoProfile, type PiProfile } from "@caffeine/core/jobs/runtime";
import { nativeTurnInterrupted, openJobs, operationPrompt, operationSubmitted } from "@caffeine/core/jobs/store";

export type Role = "implementer" | "reviewer";
export type WorkerPlan = {
  id: string;
  repo: string;
  run: string;
  baseline: string;
  inputTree: string;
  tree?: string;
  attempts?: number;
  maxAttempts?: number;
  readOnly?: boolean;
  profile: PiProfile | PaseoProfile;
  panes?: Record<Role, string>;
  roleProfiles?: Record<Role, PaseoProfile>;
  nativeProfiles?: Record<Role, PiProfile>;
};
export type Actor = { job: string; session: string };

export class NativeWorkerExhausted extends Refused {}

export function deliveryTools<T extends string>(tools: readonly T[], readOnly: boolean) {
  return tools.filter(tool => tool !== "bash" && (!readOnly || (tool !== "edit" && tool !== "write")));
}

function profile(plan: WorkerPlan, base: PiProfile, role: Role): PiProfile {
  const pinned = plan.nativeProfiles?.[role] ?? base;
  if (!plan.nativeProfiles && !isDeepStrictEqual(localProfile(base.backend), base))
    throw new Refused("Restore the pinned Pi worker settings before resuming.");
  const readOnly = plan.readOnly || role === "reviewer";
  const tools = deliveryTools(pinned.tools, readOnly);
  if (pinned.harness === "pi" && (!tools.includes("read") ||
      (!readOnly && !tools.some(t => t === "edit" || t === "write"))))
    throw new Refused("Pinned Pi roles require the corresponding trusted tools in workers.yaml.");
  return { ...pinned, tools, delivery: { id: plan.id, run: plan.run, role } };
}

export async function turn(
  plan: WorkerPlan,
  role: Role,
  owner: Actor | undefined,
  key: string,
  prompt: string,
): Promise<
  | {
      actor: Actor;
      reply: string;
      missingRead?: boolean;
      interrupted?: true;
      retries?: number;
      usage?: { freshTokens: number; cacheRead: number };
      verifiedModel?: { model: string; provider: string };
    }
  | undefined
> {
  if (plan.profile.backend === "paseo") return paseoTurn(plan, role, owner, key, prompt);
  const pane = plan.panes?.[role];
  if (!pane) throw new Refused("Missing the pinned worker pane.");
  const managed = profile(plan, plan.profile, role);
  const native = nativeHarness(managed);
  const beforeSpawn = () => assertFrozen(plan, role === "reviewer" ? plan.tree ?? plan.inputTree : plan.inputTree);
  const runtime = native ? undefined : await piRuntime(managed.backend);
  const store = openJobs(jobStatePath());
  try {
    let recovered: Awaited<ReturnType<typeof statusJob>> | undefined;
    if (owner) {
      const saved = store.byId(owner.job);
      if (
        saved.checkout !== plan.repo ||
        !isDeepStrictEqual(saved.runtime, managed) ||
        saved.pane !== pane ||
        saved.binding?.session !== owner.session
      )
        throw new Refused(native ? "Recorded native worker identity changed." : "Recorded Pi worker identity changed.");
      // A pause before the first send must not absorb unrelated edits. After
      // dispatch the implementer can already have changed the working tree.
      if (role === "implementer" && (native
        ? !operationSubmitted(jobStatePath(), owner.job, key)
        : store.latest(owner.job)?.prompt !== prompt))
        beforeSpawn();
      const view = await statusJob(owner.job);
      if (native && view.status === "foreign worker")
        throw new Refused("Use a reserved Herdr pane without another worker.");
      if (view.status.includes("differ") || view.status.includes("verify"))
        throw new Refused(view.status);
      if (
        runtime?.finishedAfterExit &&
        saved.binding &&
        view.status === "unavailable" &&
        view.operation?.state === "completed" &&
        operationPrompt(jobStatePath(), owner.job, key) === prompt &&
        (await runtime.finishedAfterExit(saved, saved.binding))
      ) {
        recovered = view;
      } else if (["needs resume", "unavailable"].includes(view.status)) {
        if (!native) await resumeJob(owner.job, plan.id);
        return;
      }
      if (
        !recovered &&
        view.operation &&
        !["completed", "refused"].includes(view.operation.state) &&
        view.operation.state !== "ready"
      )
        return;
      if (!recovered && !["idle", "done"].includes(view.status)) {
        return;
      }
    }
    const view =
      recovered ??
      (owner
        ? await sendJob(owner.job, key, prompt, plan.id, native ? beforeSpawn : undefined)
        : await startJob({
            checkout: plan.repo,
            key,
            content: prompt,
            backend: managed.backend,
            pane: pane,
            managed,
            beforeRetry: beforeSpawn,
            initialAttempts: Math.max(1, (plan.maxAttempts ?? 20) - (plan.attempts ?? 1) + 1),
          }));
    if (owner && native && nativeTurnInterrupted(view.operation))
      return { actor: owner, reply: "", interrupted: true };
    if (native && "nativeExhausted" in view && view.nativeExhausted)
      throw new NativeWorkerExhausted(view.reason ?? "Native READY interrupted and the attempt budget is exhausted.");
    if (view.status === "refused" || view.operation?.state === "refused")
      throw new Refused(
        view.reason ?? view.operation?.failure ?? "Pi worker refused the assignment.",
      );
    if (view.operation?.state !== "completed") return;
    const current = store.byId(view.id);
    if (
      !current.binding?.session ||
      ((native || runtime?.delivery.fixedTarget) && current.binding.target !== pane) ||
      (owner && current.binding.session !== owner.session) ||
      !isDeepStrictEqual(current.runtime, managed)
    )
      throw new Refused(native ? "Native worker returned a different session or role." : "Pi worker returned a different session or role.");
    const op = store.operation(view.id, view.operation.seq);
    if (op.prompt !== prompt) throw new Refused("Unexpected delivery operation.");
    const evidence = native ? nativeReply(current, op) : await runtime!.delivery.readReply(current, op);
    return {
      actor: { job: view.id, session: current.binding.session },
      ...evidence,
      ...(!owner && native ? { retries: op.seq + nativeLaunchAttempts(current) - 2 } : {}),
      verifiedModel: { model: managed.model, provider: managed.provider },
    };
  } finally {
    store.close();
  }
}
