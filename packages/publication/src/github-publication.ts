import type { AuthorizedPublicationTarget, PublicationVerificationTarget, Plugin, PluginManifest } from "@caffeine/plugin-contract";
import { exec } from "@caffeine/core/shared/process";
import { hostPath } from "@caffeine/core/shared/paths";
import { homedir } from "node:os";
import { claimPublicationSync } from "@caffeine/core/shared/files";
import { Effect } from "effect";
import { lstatSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { failure, HeadMismatch, pending, type Api, type PublicationContent, type PublicationState } from "./types.ts";

type Pull = {
  number?: number;
  state: string;
  html_url: string;
  body: string | null;
  base: { ref: string; repo?: { full_name?: string } };
  head: { ref: string; sha: string; repo?: { full_name?: string } };
};
export const githubPublicationManifest = {
  id: "github-publication",
  version: "1.0.0",
  apiVersion: 1,
  capabilities: ["publication"],
} as const satisfies PluginManifest;

export function hasHowToTest(body: string | null): boolean {
  if (typeof body !== "string") return false;
  const lines = body.replace(/<!--[\s\S]*?-->/g, "").split(/\r?\n/);
  let fence: { marker: string; length: number } | undefined;
  let inSection = false;
  for (const line of lines) {
    const opening = line.match(/^ {0,3}(`{3,}|~{3,})/);
    if (fence) {
      const closing = line.match(/^ {0,3}(`+|~+)[ \t]*$/);
      if (closing && closing[1]![0] === fence.marker && closing[1]!.length >= fence.length) {
        fence = undefined;
      }
      continue;
    }
    if (opening) {
      fence = { marker: opening[1]![0]!, length: opening[1]!.length };
      continue;
    }
    if (/^## How to test[ \t]*$/.test(line)) {
      inSection = true;
    } else if (/^#{1,2} /.test(line)) {
      inSection = false;
    } else if (inSection && /^1\.[ \t]+\S/.test(line)) {
      return true;
    }
  }
  return false;
}

function githubApi(api?: Api) {
  return (endpoint: string, payload?: Record<string, string | boolean>) => {
    if (api) {
      return Effect.try({
        try: () => (payload === undefined ? api(endpoint) : api(endpoint, payload)),
        catch: failure,
      });
    }
    const args = ["api", endpoint];
    if (payload) args.push("--method", "POST", "--input", "-");
    return exec("gh", args, {
      stdio: "pipe",
      ...(payload ? { input: JSON.stringify(payload) } : {}),
      timeout: 60_000,
    }).pipe(
      Effect.mapError((error) => failure(error.cause ?? error)),
      Effect.flatMap((stdout) => Effect.try({ try: () => JSON.parse(stdout), catch: failure })),
    );
  };
}

function publishReviewedTarget(
  { repo, base, headRepo, head, sha, tree }: AuthorizedPublicationTarget,
  { review, reviewBytes, title, body, draft }: PublicationContent,
  api: Api | undefined,
  options: PublicationState,
) {
  return Effect.gen(function* () {
    const stateDir = yield* Effect.try({
      try: () => options.stateDir ?? hostPath(join(homedir(), ".local", "state"), "pr-publication"),
      catch: failure,
    });
    const key = (name: string | undefined) => name?.toLowerCase();
    const call = githubApi(api);
    const branchPath = `repos/${headRepo}/branches/${encodeURIComponent(head)}`;
    const reviewedHead = () => Effect.gen(function* () {
      const branch = yield* call(branchPath);
      if (branch?.commit?.sha !== sha || branch.commit.commit?.tree?.sha !== tree) {
        const message =
          "The published head differs from the reviewed candidate. Reconcile before opening a PR.";
        return yield* Effect.fail(new HeadMismatch({ message, cause: new Error(message) }));
      }
      return branch;
    });
    yield* reviewedHead();
    const pulls = `repos/${repo}/pulls`;
    const headLabel = `${headRepo.split("/")[0]}:${head}`;
    const query = new URLSearchParams({
      state: "all",
      base,
      head: headLabel,
      sort: "created",
      direction: "desc",
    });
    // Each confirmed run owns a fresh branch. Include closed PRs when reconciling lost receipts.
    const findPr = () =>
      call(`${pulls}?${query}`).pipe(
        Effect.flatMap((items) =>
          Effect.try({
            try: () => items.find(
              (pr: Pull) =>
                pr.head.ref === head &&
                pr.base.ref === base &&
                key(pr.head.repo?.full_name) === key(headRepo) &&
                key(pr.base.repo?.full_name) === key(repo),
            ) as Pull | undefined,
            catch: failure,
          }),
        ),
      );
    // Key it by branch pair, so a moved head cannot bypass an uncertain create.
    const identity = JSON.stringify([key(repo), base, key(headRepo), head]);
    const claim = join(stateDir, createHash("sha256").update(identity).digest("hex") + ".claim");
    const reconcile = () => findPr().pipe(
      Effect.mapError(error => pending(
        `PR publication is pending: lookup failed (${error.message}). ` +
          `Check GitHub for ${headLabel} into ${base}, then retry. Claim: ${claim}`,
      )),
    );
    const existingClaim = yield* Effect.try({
      try: () => {
        const entry = lstatSync(claim, { throwIfNoEntry: false });
        if (!entry) return false;
        if (!entry.isFile() || readFileSync(claim).length !== 0) throw new Error("Expected an empty claim file.");
        return true;
      },
      catch: error => pending(`PR publication is pending: repair Claim: ${claim}. ${(error as Error).message}`),
    });
    const pendingCreate = () => pending(
      "PR publication is pending: a prior attempt may have created it. " +
        `Check GitHub for ${headLabel} into ${base}; retry when visible. Claim: ${claim}`,
    );
    let pr = yield* (existingClaim ? reconcile() : findPr());
    if (!pr && existingClaim) return yield* Effect.fail(pendingCreate());
    if (!pr) {
      // GitHub creates by ref name. Check the lock before re-reading the commit,
      // and before claiming a POST so a refused preflight remains retryable.
      const protection = yield* call(branchPath + "/protection").pipe(
        Effect.mapError(error => failure(new Error(
          `Cannot verify branch protection for ${headRepo}:${head}. ${error.message}`,
        ))),
      );
      if (protection?.lock_branch?.enabled !== true ||
          protection.allow_fork_syncing?.enabled === true ||
          protection.allow_deletions?.enabled === true ||
          (yield* reviewedHead()).protected !== true)
        return yield* Effect.fail(failure(new Error(
          `Protect and lock ${headRepo}:${head} with fork syncing and deletion disabled before creating a PR.`,
        )));
      yield* Effect.try({
        try: () => mkdirSync(stateDir, { recursive: true, mode: 0o700 }),
        catch: failure,
      });
      const claimed = yield* claimPublicationSync(claim).pipe(
        Effect.match({
          onFailure: (error) => ({ ok: false as const, error }),
          onSuccess: () => ({ ok: true as const }),
        }),
      );
      if (!claimed.ok) {
        if (claimed.error._tag !== "AlreadyExists")
          return yield* Effect.fail(failure(claimed.error.cause));
        pr = yield* reconcile();
        if (!pr) return yield* Effect.fail(pendingCreate());
      }
      if (!pr) {
        const payload: Record<string, string | boolean> = {
          base,
          head: key(headRepo) === key(repo) ? head : headLabel,
          title,
          body,
        };
        if (draft) payload.draft = true;
        if (key(headRepo) !== key(repo)) payload.head_repo = headRepo.split("/")[1]!;
        const created = yield* call(pulls, payload).pipe(
          Effect.match({
            onFailure: (error) => ({ ok: false as const, error }),
            onSuccess: () => ({ ok: true as const }),
          }),
        );
        if (!created.ok) {
          pr = yield* reconcile();
          if (!pr)
            return yield* Effect.fail(
              pending(
                `PR publication is pending after an uncertain create: ${created.error.message}. ` +
                  `Check GitHub for ${headLabel} into ${base}; retry when visible. Claim: ${claim}`,
              ),
            );
        }
        if (!pr) pr = yield* reconcile();
        if (!pr)
          return yield* Effect.fail(
            pending(
              "PR publication is pending: created PR is not yet visible. " +
                `Check GitHub for ${headLabel} into ${base}; retry when visible. Claim: ${claim}`,
            ),
          );
      }
    }
    if (pr?.state !== "open" || pr.head.sha !== sha || !pr.html_url) {
      return yield* Effect.fail(
        failure(
          new Error("Could not verify an open PR at the reviewed head. Keep publication pending."),
        ),
      );
    }
    if (repo.toLowerCase() === "osu-xyz/interface" && !hasHowToTest(pr.body)) {
      return yield* Effect.fail(
        failure(
          new Error(
            `osu-xyz/interface PR ${pr.html_url} needs a ## How to test section with a numbered step.`,
          ),
        ),
      );
    }
    try {
      const number = pr.number ?? Number(pr.html_url.match(/\/pull\/(\d+)\/?$/)?.[1]);
      if (!Number.isSafeInteger(number) || number <= 0) throw new Error("verified PR number unavailable");
      const reviewStateDir = options.reviewStateDir ??
        hostPath(process.env.XDG_STATE_HOME || join(homedir(), ".local", "state"), "reviews");
      const dir = join(reviewStateDir, ...repo.split("/"), `pr-${number}`);
      const bytes = reviewBytes ?? Buffer.from(review ?? "", "utf8");
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      const atomic = (name: string, data: Uint8Array | string) => {
        const temp = join(dir, `.${name}.${process.pid}.${Math.random().toString(16).slice(2)}.tmp`);
        writeFileSync(temp, data);
        renameSync(temp, join(dir, name));
      };
      atomic("review.md", bytes);
      atomic("meta.json", JSON.stringify({ repo, pr: number, headSha: sha, tree, savedAt: new Date().toISOString(), sha256: createHash("sha256").update(bytes).digest("hex") }) + "\n");
    } catch (error) {
      console.error(`Warning: could not save review report: ${String((error as Error).message).replace(/[\r\n]+/g, " ")}`);
    }
    return pr.html_url;
  });
}

function verifyGithub(target: PublicationVerificationTarget, prUrl: string, baseline: string | undefined, api?: Api) {
  return Effect.gen(function* () {
    let url: URL;
    try { url = new URL(prUrl); } catch {
      return { status: "blocked", reason: "Invalid pull request URL." } as const;
    }
    const parts = url.pathname.split("/");
    if (
      url.origin !== "https://github.com" || url.username || url.password || url.search || url.hash ||
      parts.length !== 5 || parts.slice(1, 3).join("/").toLowerCase() !== target.repo.toLowerCase() ||
      parts[3] !== "pull" || !/^[1-9]\d*$/.test(parts[4]!)
    ) return { status: "blocked", reason: "Pull request URL is outside the configured repository." } as const;
    if (!("sha" in target)) return { status: "verified" } as const;

    const { repo, headRepo, base, head, sha, tree } = target;
    const call = githubApi(api);
    const pr = yield* call("repos/" + repo + "/pulls/" + parts[4]);
    const remote = yield* call("repos/" + headRepo + "/branches/" + encodeURIComponent(head));
    if (
      pr?.state !== "open" || pr.draft !== false || pr.html_url !== prUrl || pr.base?.ref !== base ||
      pr.base?.repo?.full_name?.toLowerCase() !== repo.toLowerCase() || pr.head?.ref !== head ||
      pr.head?.repo?.full_name?.toLowerCase() !== headRepo.toLowerCase() || pr.head?.sha !== sha ||
      remote.commit?.sha !== sha || remote.commit?.commit?.tree?.sha !== tree
    ) return { status: "blocked", reason: "Published PR does not match the reviewed branch and tree." } as const;
    const comparison = yield* call("repos/" + repo + "/compare/" + baseline + "..." + sha);
    if (comparison.status !== "ahead")
      return { status: "blocked", reason: "Published commit is not based on the pinned baseline." } as const;
    return { status: "verified" } as const;
  });
}

export function githubPublisher(state: PublicationState, content: PublicationContent, api?: Api) {
  const publishEffect = (target: AuthorizedPublicationTarget) => publishReviewedTarget(target, content, api, state);
  return {
    manifest: githubPublicationManifest,
    implementations: { publication: {
      async publish(target) { return { prUrl: await Effect.runPromise(publishEffect(target)) }; },
      verify(target, receipt, { baseline }) {
        return Effect.runPromise(verifyGithub(target, receipt.prUrl, baseline, api));
      },
    } },
    publishEffect,
  } satisfies Plugin<typeof githubPublicationManifest> & { publishEffect: typeof publishEffect };
}
