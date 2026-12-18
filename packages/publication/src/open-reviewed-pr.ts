import type { AuthorizedPublicationTarget, Plugin, PluginManifest } from "@caffeine/plugin-contract";
import { checkAcceptance, isGitOid, type GateInput } from "@caffeine/core/intake-task/checkpoint-review";
import { hostPath } from "@caffeine/core/shared/paths";
import { exec } from "@caffeine/core/shared/process";
import { Data, Effect } from "effect";
import { runLegacy } from "@caffeine/core/intake-task/compat";
import { claimPublicationSync } from "@caffeine/core/shared/files";
import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { homedir } from "node:os";
import { join } from "node:path";

// Preserve the existing helper API for callers outside the delivery controllers.
export { checkAcceptance, checkEvidence } from "@caffeine/core/intake-task/checkpoint-review";

type PublicationInput = GateInput & {
  repo: string;
  base: string;
  headRepo?: string | undefined;
  head: string;
  sha: string;
  title: string;
  body: string;
  draft?: boolean | undefined;
  reviewBytes?: Uint8Array | undefined;
  validateEvidence?: (() => void) | undefined;
};
type Pull = {
  number?: number;
  state: string;
  html_url: string;
  body: string | null;
  base: { ref: string; repo?: { full_name?: string } };
  head: { ref: string; sha: string; repo?: { full_name?: string } };
};
type Api = (endpoint: string, payload?: Record<string, string | boolean>) => any;

export class PublicationError extends Data.TaggedError("PublicationError")<{
  message: string;
  cause: unknown;
}> {}
export class PublicationPending extends Data.TaggedError("PublicationPending")<{
  message: string;
  cause: unknown;
}> {}
export class HeadMismatch extends Data.TaggedError("HeadMismatch")<{
  message: string;
  cause: unknown;
}> {}
export class NeedsChanges extends Data.TaggedError("NeedsChanges")<{
  message: string;
  cause: unknown;
}> {}
export class InsufficientEvidence extends Data.TaggedError("InsufficientEvidence")<{
  message: string;
  cause: unknown;
}> {}
const failure = (cause: unknown) =>
  new PublicationError({ message: (cause as Error).message, cause });
const pending = (message: string) => new PublicationPending({ message, cause: new Error(message) });

function hasHowToTest(body: string | null): boolean {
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

type PublicationState = { stateDir?: string; reviewStateDir?: string };

export const githubPublicationManifest = {
  id: "github-publication",
  version: "1.0.0",
  apiVersion: 1,
  capabilities: ["publication"],
} as const satisfies PluginManifest;

function prepareReviewedPublication(
  input: PublicationInput,
  {
    stateDir = hostPath(join(homedir(), ".local", "state"), "pr-publication"),
    reviewStateDir = hostPath(process.env.XDG_STATE_HOME || join(homedir(), ".local", "state"), "reviews"),
  }: PublicationState,
) {
  const {
    repo, base, headRepo = repo, head, sha, tree,
    review, reviewBytes, reviewPlan, required, receipts, title, body, draft, validateEvidence,
  } = input;
  return Effect.gen(function* () {
    const repoName = /^[\w.-]+\/[\w.-]+$/;
    if (
      ![repo, headRepo].every((name) => typeof name === "string" && repoName.test(name)) ||
      !base ||
      !head ||
      !isGitOid(sha) ||
      !title ||
      !body
    ) {
      return yield* Effect.fail(
        failure(
          new Error("Supply the target repo, base, head, full commit SHA, PR title and body."),
        ),
      );
    }
    if (
      repo.toLowerCase() === "osu-xyz/interface" &&
      !hasHowToTest(body)
    ) {
      return yield* Effect.fail(
        failure(
          new Error("osu-xyz/interface PR body needs a ## How to test section with a numbered step."),
        ),
      );
    }
    const acceptance = checkAcceptance({ tree, review, reviewPlan, required, receipts });
    if (acceptance.verdict !== "PASS") {
      const message = JSON.stringify(acceptance);
      const cause = Object.assign(new Error(message), { code: acceptance.verdict });
      return yield* Effect.fail(
        acceptance.verdict === "NEEDS_CHANGES"
          ? new NeedsChanges({ message, cause })
          : new InsufficientEvidence({ message, cause }),
      );
    }
    if (validateEvidence) {
      yield* Effect.try({ try: validateEvidence, catch: failure });
    }
    if (repo.toLowerCase() === headRepo.toLowerCase() && base === head) {
      return yield* Effect.fail(failure(new Error("Use the unit’s own head branch.")));
    }
    // The pin and evidence checks above are the only source of this type.
    const target = { repo, base, headRepo, head, sha, tree } as AuthorizedPublicationTarget;
    return {
      target,
      content: { review, reviewBytes, title, body, draft },
      state: { stateDir, reviewStateDir },
    };
  });
}

function publishReviewedTarget(
  { repo, base, headRepo, head, sha, tree }: AuthorizedPublicationTarget,
  { review, reviewBytes, title, body, draft }: Pick<PublicationInput, "review" | "reviewBytes" | "title" | "body" | "draft">,
  api: Api | undefined,
  { stateDir, reviewStateDir }: Required<PublicationState>,
) {
  return Effect.gen(function* () {
    const key = (name: string | undefined) => name?.toLowerCase();
    const call = (endpoint: string, payload?: Record<string, string | boolean>) => {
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
    const branch = yield* call(`repos/${headRepo}/branches/${encodeURIComponent(head)}`);
    const matchesHead = yield* Effect.try({
      try: () => branch.commit.sha === sha && branch.commit.commit.tree.sha === tree,
      catch: failure,
    });
    if (!matchesHead) {
      const message =
        "The published head differs from the reviewed candidate. Reconcile before opening a PR.";
      return yield* Effect.fail(new HeadMismatch({ message, cause: new Error(message) }));
    }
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
    let pr = yield* findPr();
    if (!pr) {
      // A claim is permanent: a crash or lost response can leave creation unconfirmed.
      // Key it by branch pair, not commit, so a moved head cannot bypass it.
      const identity = JSON.stringify([key(repo), base, key(headRepo), head]);
      const claim = join(stateDir, createHash("sha256").update(identity).digest("hex") + ".claim");
      yield* Effect.try({
        try: () => mkdirSync(stateDir, { recursive: true, mode: 0o700 }),
        catch: failure,
      });
      const reconcile = () =>
        findPr().pipe(
          Effect.mapError((error) =>
            pending(
              `PR publication is pending: lookup failed (${error.message}). ` +
                `Check GitHub for ${headLabel} into ${base}, then retry. Claim: ${claim}`,
            ),
          ),
        );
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
        if (!pr)
          return yield* Effect.fail(
            pending(
              "PR publication is pending: a prior attempt may have created it. " +
                `Check GitHub for ${headLabel} into ${base}; retry when visible. Claim: ${claim}`,
            ),
          );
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

export function openReviewedPrEffect(input: PublicationInput, api?: Api, options: PublicationState = {}) {
  const prepared = prepareReviewedPublication(input, options);
  return Effect.gen(function* () {
    const { target, content, state } = yield* prepared;
    const plugin = {
      manifest: githubPublicationManifest,
      implementations: {
        publication: {
          async publish(target) {
            const prUrl = await Effect.runPromise(publishReviewedTarget(target, content, api, state));
            return { prUrl };
          },
        },
      },
    } satisfies Plugin<typeof githubPublicationManifest>;
    const { prUrl } = yield* Effect.tryPromise({
      try: () => plugin.implementations.publication.publish(target),
      catch: (error) => {
        if (error instanceof PublicationError || error instanceof PublicationPending || error instanceof HeadMismatch)
          return error;
        throw error;
      },
    });
    return prUrl;
  });
}

export function openReviewedPr(input: PublicationInput, api?: Api, options: PublicationState = {}) {
  return runLegacy(
    prepareReviewedPublication(input, options).pipe(
      Effect.flatMap(({ target, content, state }) => publishReviewedTarget(target, content, api, state)),
    ),
  );
}
