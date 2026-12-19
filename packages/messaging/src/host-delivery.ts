import { createHash } from "node:crypto";
import { isAbsolute, join, resolve } from "node:path";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { runLegacy } from "@caffeine/core/intake-task/compat";
import { chooseBlueprint, repositoryRuntime, resolveBaseline } from "@caffeine/core/intake-task/repo-config";
import { linkedRuntime, readHost } from "@caffeine/core/host/settings";
import { localDeliveryPath } from "@caffeine/core/jobs/local-delivery-state";
import { jobStatePath } from "@caffeine/core/jobs/runtime";
import { effectiveRuntime } from "@caffeine/core/workflow/named-blueprints";
import { ticketDeliveryChoice, ticketTask } from "@caffeine/core/workflow/presets";
import { createTextOnce, once } from "@caffeine/core/shared/files";
import { packageRoot } from "@caffeine/core/shared/paths";
import { runSpawn } from "@caffeine/core/shared/process";
import { Effect } from "effect";
import type { DeliveryBackend, DeliveryResult } from "./contracts.ts";
import { createPaseoDelivery, issueNumber, type DeliveryConfig } from "./paseo-delivery.ts";

type HostRun = {
  id: string;
  checkout: string;
  baseline: string;
  runtime: "herdr" | "orca";
  blueprint: string;
  base: string;
  task: ReturnType<typeof ticketTask>;
};
const caffeine = join(packageRoot(import.meta.url), "scripts/caffeine");
const blocked = (reason: string): DeliveryResult => ({ state: "blocked", reason });

function configuredCheckout(repo: string) {
  const host = readHost();
  // Preserve the existing Paseo path for unrelated or unavailable host
  // settings. An implicit host choice still calls linkedRuntime below.
  const repos = host.status === "ok" ? host.value.repos : undefined;
  if (!repos || typeof repos !== "object" || Array.isArray(repos)) return;
  const entry = Object.entries(repos).find(([key]) => key.toLowerCase() === repo.toLowerCase())?.[1];
  if (!entry) return;
  if (!Array.isArray(entry.checkouts) || entry.checkouts.length !== 1 || typeof entry.checkouts[0] !== "string")
    throw new Error("Register one delivery checkout for this repository on the queue host.");
  return resolveBaseline(entry.checkouts[0]);
}

async function defaultBranch(repo: string) {
  const result = await Effect.runPromise(runSpawn("gh", ["api", "repos/" + repo]));
  return JSON.parse(result.stdout).default_branch;
}

export function createDeliveryBackend(config: DeliveryConfig): DeliveryBackend {
  const paseo = createPaseoDelivery(config);
  const { repo, stateDir } = config;
  return {
    repo,
    async advance(job) {
      const issue = issueNumber(repo, job.issueUrl);
      const id = "host-" + createHash("sha256")
        .update(JSON.stringify([repo.toLowerCase(), issue, job.root, job.request, job.accepted])).digest("hex");
      if (job.expectedRunId && !job.expectedRunId.startsWith("host-")) return paseo.advance(job);
      if (job.expectedRunId && job.expectedRunId !== id) return blocked("Existing host run identity differs from the handoff.");
      const dir = resolve(stateDir, repo, issue);
      const request = join(dir, id + ".json"), run = join(dir, id);
      const readRequest = (): HostRun => {
        const saved = JSON.parse(readFileSync(request, "utf8"));
        if (saved?.id !== id || !isAbsolute(saved.checkout) || !/^[0-9a-f]{40}$/.test(saved.baseline) ||
            !["herdr", "orca"].includes(saved.runtime) || typeof saved.blueprint !== "string" ||
            typeof saved.base !== "string" || !saved.task)
          throw new Error("Invalid pinned host delivery request: " + request);
        return saved;
      };
      let pinned: HostRun;
      if (existsSync(request)) pinned = readRequest();
      else {
        if (job.expectedRunId) return { state: "running", runId: id, retry: true, reason: "Existing host delivery request is unavailable." };
        if (job.verifyOnly) return blocked("Existing host delivery request is unavailable.");
        // An already-started Paseo attempt may not have returned its run ID.
        if (["job.json", "clone.claim", "settings.json", "handoffs"].some(file => existsSync(join(dir, file))))
          return paseo.advance(job);
        const choice = ticketDeliveryChoice(job.accepted);
        const checkout = configuredCheckout(repo);
        const selection = checkout ? chooseBlueprint(checkout.repo, checkout.base, choice.blueprint) : undefined;
        if (selection && selection.preset !== "delivery") return blocked("Expected a delivery Blueprint.");
        const runtime = effectiveRuntime({ explicit: choice.runtime, blueprint: selection?.named?.runtime,
          repo: checkout && repositoryRuntime(checkout.repo, checkout.base), linked: linkedRuntime }).name;
        if (runtime === "paseo") return choice.blueprint === "delivery"
          ? paseo.advance(job) : blocked("Managed tickets use built-in delivery.");
        if (!checkout) return blocked("Register a trusted checkout, checks and slots for this repository on the queue host.");
        const base = config.base ?? await defaultBranch(repo);
        if (typeof base !== "string" || !base) return blocked("Cannot determine the target base branch.");
        const task = ticketTask({ requiredChecks: [], ...(choice.reviewScopes ? { reviewScopes: JSON.parse(choice.reviewScopes) } : {}) }, true);
        pinned = { id, runtime, checkout: checkout.repo, baseline: checkout.base, blueprint: choice.blueprint, task, base };
        mkdirSync(dir, { mode: 0o700, recursive: true });
        if (!runLegacy(createTextOnce(request, JSON.stringify(pinned) + "\n"))) pinned = readRequest();
      }
      const record = localDeliveryPath(jobStatePath(), run);
      let args: string[];
      if (existsSync(record)) {
        args = job.verifyOnly ? ["delivery", "status", "--verify-publication"] : ["delivery", "resume", "--wait-ms", "0"];
      } else {
        if (job.expectedRunId) return { state: "running", runId: id, retry: true, reason: "Existing host controller record is unavailable." };
        if (job.verifyOnly) return blocked("Existing host controller record is unavailable.");
        if (resolveBaseline(pinned.checkout).base !== pinned.baseline)
          return blocked("The trusted checkout baseline changed before delivery started.");
        const brief = request + ".brief", task = request + ".task", handoff = request + ".handoff";
        runLegacy(once(brief, `Request: ${job.request.trim()}\n\nAcceptance: ${job.accepted.trim()}\n`));
        runLegacy(once(task, JSON.stringify(pinned.task) + "\n"));
        runLegacy(once(handoff, JSON.stringify({ repo, issueUrl: job.issueUrl, base: pinned.base,
          permissions: { commit: true, push: true, publish: true } }) + "\n"));
        args = ["blueprint", "run", pinned.blueprint, "--repo", pinned.checkout,
          "--brief", brief, "--task", task, "--runtime", pinned.runtime, "--pr-handoff", handoff, "--wait-ms", "0"];
      }

      const invoke = async (args: string[]) => {
        const result = await Effect.runPromise(runSpawn(caffeine, [...args, "--run", run, "--json"], { timeout: 60_000 }).pipe(
          Effect.match({ onFailure: error => ({ stdout: error.stdout, error }), onSuccess: value => value }),
        ));
        const summary = JSON.parse(result.stdout ?? "{}");
        if (!summary.error && (!summary.id || summary.runtime !== pinned.runtime || summary.run !== run))
          throw new Error("Host controller returned a different run.");
        return summary;
      };
      let summary = await invoke(args);
      if (!job.verifyOnly && summary.publication?.state === "published")
        summary = await invoke(["delivery", "status", "--verify-publication"]);
      if (summary.publication?.state === "verified-pending-receipt" ||
          (summary.publication?.state === "published" && summary.verdict !== "PASS"))
        summary = await invoke(["delivery", "resume", "--verify-publication", "--wait-ms", "0"]);
      if (summary.error) {
        // A controller record is durable even when the first command did not
        // return its ID. Later queue attempts resume it.
        if (existsSync(record)) return { state: "running", runId: id, reason: summary.error, retry: true };
        throw new Error(summary.error);
      }
      const publication = summary.publication;
      if (publication?.state === "published" && summary.verdict === "PASS")
        return { state: "review-ready", runId: id, prUrl: publication.prUrl, publicationPlugin: publication.plugin };
      if (publication?.state === "blocked")
        return { state: "blocked", runId: id, reason: publication.reason,
          ...(publication.repairable && publication.prUrl ? { publicationRepair: true, prUrl: publication.prUrl } : {}) };
      if (summary.verdict === "NEEDS_CHANGES" || (summary.verdict === "INSUFFICIENT_EVIDENCE" && summary.phase === "finished"))
        return { state: "blocked", runId: id, reason: summary.reason ?? summary.verdict };
      return { state: "running", runId: id };
    },
  };
}
