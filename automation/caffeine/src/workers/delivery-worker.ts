import { isDeepStrictEqual } from "node:util";
import { assertFrozen } from "./delivery-git.ts";
import { piHarness } from "./pi-harness.ts";
import { orcaRuntime } from "./orca-runtime.ts";
import { resumeJob, sendJob, startJob, statusJob } from "./jobs.ts";
import {
  herdrConfigRoot,
  jobStatePath,
  localProfile,
  Refused,
  type PiProfile,
  type SubmissionAccess,
} from "./runtime.ts";
import { openJobs, operationPrompt } from "./store.ts";

export type Role = "implementer" | "reviewer";
export type WorkerPlan = {
  id: string;
  repo: string;
  run: string;
  baseline: string;
  inputTree: string;
  profile: PiProfile;
  panes: Record<Role, string>;
};
export type Actor = { job: string; session: string };

function profile(plan: WorkerPlan, role: Role): PiProfile {
  if (!isDeepStrictEqual(localProfile(plan.profile.backend), plan.profile))
    throw new Refused("Restore the pinned Pi worker settings before resuming.");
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
  access?: SubmissionAccess,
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
    let recovered: Awaited<ReturnType<typeof statusJob>> | undefined;
    if (owner) {
      const saved = store.byId(owner.job);
      if (
        saved.checkout !== plan.repo ||
        !isDeepStrictEqual(saved.runtime, managed) ||
        saved.pane !== plan.panes[role] ||
        saved.binding?.session !== owner.session
      )
        throw new Refused("Recorded Pi worker identity changed.");
      // A pause before the first send must not absorb unrelated edits. After
      // dispatch the implementer can already have changed the working tree.
      if (role === "implementer" && store.latest(owner.job)?.prompt !== prompt)
        assertFrozen(plan, plan.inputTree);
      const view = await statusJob(owner.job);
      if (view.status.includes("differ") || view.status.includes("verify"))
        throw new Refused(view.status);
      if (
        saved.runtime.backend === "orca" &&
        saved.binding &&
        view.status === "unavailable" &&
        view.operation?.state === "completed" &&
        operationPrompt(jobStatePath(), owner.job, key) === prompt &&
        (await orcaRuntime.finishedAfterExit?.(saved, saved.binding))
      ) {
        recovered = view;
      } else if (["needs resume", "unavailable"].includes(view.status)) {
        await resumeJob(owner.job, plan.id);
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
        ? await sendJob(owner.job, key, prompt, plan.id, access)
        : await startJob({
            checkout: plan.repo,
            key,
            content: prompt,
            backend: managed.backend,
            pane: plan.panes[role],
            managed,
          }));
    if (view.status === "refused" || view.operation?.state === "refused")
      throw new Refused(
        view.reason ?? view.operation?.failure ?? "Pi worker refused the assignment.",
      );
    if (view.operation?.state !== "completed") return;
    const current = store.byId(view.id);
    if (
      !current.binding?.session ||
      (managed.backend === "herdr" && current.binding.target !== plan.panes[role]) ||
      (owner && current.binding.session !== owner.session) ||
      !isDeepStrictEqual(current.runtime, managed)
    )
      throw new Refused("Pi worker returned a different session or role.");
    const op = store.operation(view.id, view.operation.seq);
    if (op.prompt !== prompt || !isDeepStrictEqual(op.access ?? undefined, access))
      throw new Refused("Unexpected delivery operation.");
    if (current.runtime.backend === "herdr") {
      if (process.env.HERDR_SOCKET_PATH || process.env.HERDR_CLIENT_SOCKET_PATH)
        throw new Refused("Run local job commands outside a Herdr pane.");
      if (current.runtime.configRoot !== herdrConfigRoot())
        throw new Refused("Use the Herdr config directory pinned for this job.");
    }
    const evidence = await piHarness.deliveryReply(current, op);
    return {
      actor: { job: view.id, session: current.binding.session },
      ...evidence,
      verifiedModel: { model: managed.model, provider: managed.provider },
    };
  } finally {
    store.close();
  }
}
