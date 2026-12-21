import { isDeepStrictEqual } from "node:util";
import { jobStatePath, Refused } from "@caffeine/core/jobs/runtime";
import { openJobs, operationSubmitted } from "@caffeine/core/jobs/store";
import { assertFrozen } from "./delivery-git.ts";
import type { Actor, Role, WorkerPlan } from "./delivery-worker.ts";
import { sendJob, startJob, statusJob } from "./jobs.ts";

export async function paseoTurn(
  plan: WorkerPlan,
  role: Role,
  owner: Actor | undefined,
  key: string,
  prompt: string,
) {
  const pinned = plan.roleProfiles?.[role];
  if (!pinned) throw new Refused("Missing the pinned Paseo worker route.");
  const managed = { ...pinned, delivery: { id: plan.id, run: plan.run, role } };
  const state = jobStatePath();
  const store = openJobs(state);
  try {
    const verify = (id: string) => {
      const job = store.byId(id);
      if (job.checkout !== plan.repo || !isDeepStrictEqual(job.runtime, managed) ||
          job.pane !== null || (owner && job.binding?.target !== owner.session))
        throw new Refused("Recorded Paseo worker identity or route changed.");
      return job;
    };
    if (owner) {
      verify(owner.job);
      const status = await statusJob(owner.job);
      if (status.status !== "idle" ||
          (status.operation && !["ready", "completed", "refused"].includes(status.operation.state)))
        return;
    }
    // A submitted build may already have changed the checkout.
    if (!owner || role === "reviewer" || !operationSubmitted(state, owner.job, key))
      assertFrozen(plan, role === "reviewer" ? plan.tree ?? plan.inputTree : plan.inputTree);
    const view = owner
      ? await sendJob(owner.job, key, prompt, plan.id)
      : await startJob({ checkout: plan.repo, key, content: prompt, backend: "paseo", managed });
    if (view.status === "refused" || view.operation?.state === "refused")
      throw new Refused(view.reason ?? view.operation?.failure ?? "Paseo worker refused the assignment.");
    if (view.operation?.state !== "completed") return;
    const job = verify(view.id);
    const op = store.operation(job.id, view.operation.seq);
    if (!job.binding || !op.output || op.prompt !== prompt)
      throw new Refused("Missing the verified Paseo operation.");
    const { paseoReply } = await import("@caffeine/runtimes/paseo-runtime");
    return {
      actor: { job: job.id, session: job.binding.target },
      reply: paseoReply(job, job.binding, op.output),
      ...(pinned.model ? { verifiedModel: { model: pinned.model, provider: pinned.provider } } : {}),
    };
  } finally {
    store.close();
  }
}
