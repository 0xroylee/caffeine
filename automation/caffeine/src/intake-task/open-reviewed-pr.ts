import { hostPath } from "../shared/paths.ts";
import { checkTarget, deliveryRuntime } from "../shared/runtime-selection.ts";
import {
  checkpointReview,
  reportVerdict,
  type ReviewPlan,
  type ReviewResult,
  type ScopeSetting,
} from "./checkpoint-review.ts";
import { exec } from "../shared/process.ts";
import { Data, Effect } from "effect";
import { runLegacy } from "./compat.ts";
import { claimPublicationSync } from "../shared/files.ts";
import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { homedir } from "node:os";
import { join } from "node:path";

type GateInput = {
  tree?: string | undefined;
  review?: string | undefined;
  reviewPlan?: ReviewPlan | null | undefined;
  required?:
    | { runtime?: string; workflow_policy?: { delivery?: { target?: string } }; baseline_commit?: string; required_checks?: string[]; review_scopes?: ScopeSetting[] }
    | undefined;
  receipts?:
    | Array<{
        required_check: string;
        baseline_commit: string;
        candidate_tree: string;
        status: string;
      }>
    | undefined;
};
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

function isOid(value: unknown) {
  return typeof value === "string" && /^[0-9a-f]{40}$/.test(value);
}

export function checkAcceptance({
  tree,
  review,
  reviewPlan,
  required,
  receipts,
}: GateInput): ReviewResult {
  const gap = (reason: string) => ({ verdict: "INSUFFICIENT_EVIDENCE" as const, reason });
  try {
    deliveryRuntime(required?.runtime);
    checkTarget("delivery", required?.workflow_policy?.delivery?.target);
  } catch (error) {
    return gap((error as Error).message);
  }
  return checkEvidence({ tree, review, reviewPlan, required, receipts });
}

// The local controller can use the evidence rules without entering publication.
export function checkEvidence({ tree, review, reviewPlan, required, receipts }: GateInput): ReviewResult {
  const gap = (reason: string) => ({ verdict: "INSUFFICIENT_EVIDENCE" as const, reason });
  if (!tree || !isOid(tree)) return gap("The final review must identify the current candidate tree.");
  let result: ReviewResult;
  if (reviewPlan !== undefined || required?.review_scopes !== undefined) {
    if (!reviewPlan) return gap("Missing checkpoint review plan.");
    result = checkpointReview(
      reviewPlan,
      tree,
      required?.baseline_commit ?? "",
      required?.review_scopes ?? [],
      review,
    );
  } else {
    const verdict = reportVerdict(tree, review);
    if (!verdict) return gap("The final review must identify the current candidate tree.");
    if (verdict === "NEEDS_CHANGES")
      return { verdict, reason: "The final review has confirmed blockers." };
    result =
      verdict === "PASS" ? { verdict } : gap("The final review must end with VERDICT: PASS.");
  }
  if (result.verdict === "NEEDS_CHANGES") return result;
  const ids = required?.required_checks;
  if (
    !isOid(required?.baseline_commit) ||
    !Array.isArray(ids) ||
    !ids.every((id) => typeof id === "string" && id.trim() && id === id.trim())
  ) {
    return gap("Supply the baseline and required check IDs from the confirmed brief.");
  }
  if (!Array.isArray(receipts)) return gap("Supply the project check receipts for the candidate.");

  const failed: string[] = [];
  const missing: string[] = [];
  for (const id of new Set(ids)) {
    const current = receipts.filter(
      (r) =>
        r?.required_check === id &&
        r.baseline_commit === required!.baseline_commit &&
        r.candidate_tree === tree,
    );
    if (current.some((r) => r.status === "FAIL")) failed.push(id);
    else if (!current.length || !current.every((r) => r.status === "PASS")) missing.push(id);
  }
  if (failed.length)
    return { verdict: "NEEDS_CHANGES", reason: "Required checks failed.", checks: failed };
  if (missing.length)
    return { ...gap("Rerun required checks for this candidate."), checks: missing };
  return result;
}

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

export function openReviewedPrEffect(
  {
    repo,
    base,
    headRepo = repo,
    head,
    sha,
    tree,
    review,
    reviewBytes,
    reviewPlan,
    required,
    receipts,
    title,
    body,
    draft,
    validateEvidence,
  }: PublicationInput,
  api?: Api,
  {
    stateDir = hostPath(join(homedir(), ".local", "state"), "pr-publication"),
    reviewStateDir = hostPath(process.env.XDG_STATE_HOME || join(homedir(), ".local", "state"), "reviews"),
  }: { stateDir?: string; reviewStateDir?: string } = {},
) {
  return Effect.gen(function* () {
    const repoName = /^[\w.-]+\/[\w.-]+$/;
    if (
      ![repo, headRepo].every((name) => typeof name === "string" && repoName.test(name)) ||
      !base ||
      !head ||
      !isOid(sha) ||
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
    const key = (name: string | undefined) => name?.toLowerCase();
    if (key(repo) === key(headRepo) && base === head) {
      return yield* Effect.fail(failure(new Error("Use the unit’s own head branch.")));
    }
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

export function openReviewedPr(
  input: PublicationInput,
  api?: Api,
  options?: { stateDir?: string; reviewStateDir?: string },
) {
  return runLegacy(openReviewedPrEffect(input, api, options));
}
