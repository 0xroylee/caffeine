import { isDeepStrictEqual } from "node:util";
import { assertFrozen } from "./delivery-git.ts";
import { deliveryReply } from "./herdr-runtime.ts";
import { resumeJob, sendJob, startJob, statusJob } from "./jobs.ts";
import { jobStatePath, localProfile, Refused, type HerdrProfile } from "./runtime.ts";
import { openJobs } from "./store.ts";

export type Role = "implementer" | "reviewer";
export type WorkerPlan = {
  id: string;
  repo: string;
  run: string;
  baseline: string;
  inputTree: string;
  profile: HerdrProfile;
  panes: Record<Role, string>;
};
export type Actor = { job: string; session: string };

function profile(plan: WorkerPlan, role: Role): HerdrProfile {
  if (!isDeepStrictEqual(localProfile(), plan.profile))
    throw new Refused("Restore the pinned Herdr settings before resuming.");
  const tools = plan.profile.tools.filter(
    (t) => t !== "bash" && (role === "implementer" || (t !== "edit" && t !== "write")),
  );
  return { ...plan.profile, tools, delivery: { id: plan.id, run: plan.run, role } };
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
      usage?: { freshTokens: number; cacheRead: number };
      verifiedModel?: { model: string; provider: string };
    }
  | undefined
> {
  const managed = profile(plan, role);
  const store = openJobs(jobStatePath());
  try {
    if (owner) {
      const saved = store.byId(owner.job);
      if (
        saved.checkout !== plan.repo ||
        !isDeepStrictEqual(saved.runtime, managed) ||
        saved.pane !== plan.panes[role] ||
        saved.binding?.session !== owner.session
      )
        throw new Refused("Recorded Herdr worker identity changed.");
      // A pause before the first send must not absorb unrelated edits. After
      // dispatch the implementer can already have changed the working tree.
      if (role === "implementer" && store.latest(owner.job)?.prompt !== prompt)
        assertFrozen(plan, plan.inputTree);
      const view = await statusJob(owner.job);
      if (["needs resume", "unavailable"].includes(view.status)) {
        await resumeJob(owner.job, plan.id);
        return;
      }
      if (
        view.operation &&
        !["completed", "refused"].includes(view.operation.state) &&
        view.operation.state !== "ready"
      )
        return;
      if (!["idle", "done"].includes(view.status)) {
        if (view.status.includes("differ") || view.status.includes("verify"))
          throw new Refused(view.status);
        return;
      }
    }
    const view = owner
      ? await sendJob(owner.job, key, prompt, plan.id)
      : await startJob({
          checkout: plan.repo,
          key,
          content: prompt,
          backend: "herdr",
          pane: plan.panes[role],
          managed,
        });
    if (view.status === "refused" || view.operation?.state === "refused")
      throw new Refused(view.reason ?? view.operation?.failure ?? "Herdr refused the assignment.");
    if (view.operation?.state !== "completed") return;
    const current = store.byId(view.id);
    if (
      !current.binding?.session ||
      current.binding.target !== plan.panes[role] ||
      (owner && current.binding.session !== owner.session) ||
      !isDeepStrictEqual(current.runtime, managed)
    )
      throw new Refused("Herdr returned a different session or role.");
    const op = store.operation(view.id, view.operation.seq);
    if (op.prompt !== prompt) throw new Refused("Unexpected delivery operation.");
    const evidence = await deliveryReply(current, op);
    return {
      actor: { job: view.id, session: current.binding.session },
      ...evidence,
      verifiedModel: { model: managed.model, provider: managed.provider },
    };
  } finally {
    store.close();
  }
}
