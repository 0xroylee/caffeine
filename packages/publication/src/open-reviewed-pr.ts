import type { AuthorizedPublicationTarget, PublicationVerificationTarget } from "@caffeine/plugin-contract";
import { checkAcceptance, isGitOid } from "@caffeine/core/intake-task/checkpoint-review";
import { Effect } from "effect";
import { runLegacy } from "@caffeine/core/intake-task/compat";
import { hasHowToTest, githubPublicationManifest } from "./github-publication.ts";
import { publisher } from "./registry.ts";
import { pinnedPublisherId, selectPublisherId } from "./selection.ts";
import { failure, HeadMismatch, InsufficientEvidence, NeedsChanges, PublicationError, PublicationPending, type Api, type PublicationInput, type PublicationState } from "./types.ts";

export { checkAcceptance, checkEvidence } from "@caffeine/core/intake-task/checkpoint-review";
export { githubPublicationManifest };
export { PublicationError, PublicationPending, HeadMismatch, NeedsChanges, InsufficientEvidence } from "./types.ts";

function prepareReviewedPublication(
  input: PublicationInput,
  options: PublicationState,
) {
  const {
    repo, base, headRepo = repo, head, sha, tree,
    review, reviewBytes, reviewPlan, required, receipts, title, body, draft, validateEvidence,
  } = input;
  const configured = required?.publication;
  const setting = configured && typeof configured === "object" && !Array.isArray(configured)
    ? { ...configured } : configured;
  const baseline = required?.baseline_commit;
  const stateOptions = { ...options };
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
    const acceptance = required?.local !== undefined
      ? { verdict: "INSUFFICIENT_EVIDENCE", reason: "Local-only workflow policy cannot publish a PR." }
      : checkAcceptance({ tree, review, reviewPlan, required, receipts });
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
      content: { review, reviewBytes, title, body, draft, baseline },
      setting,
      state: stateOptions,
    };
  });
}

function preparePublisher(input: PublicationInput, api: Api | undefined, options: PublicationState) {
  const prepared = prepareReviewedPublication(input, options);
  return Effect.gen(function* () {
    const { target, content, setting, state } = yield* prepared;
    const adapter = yield* Effect.try({
      try: () => publisher(selectPublisherId(target.repo, setting), state, content, api),
      catch: failure,
    });
    return { target, adapter };
  });
}

export function openReviewedPrEffect(input: PublicationInput, api?: Api, options: PublicationState = {}) {
  return preparePublisher(input, api, options).pipe(
    Effect.flatMap(({ target, adapter }) => Effect.tryPromise({
      try: () => adapter.implementations.publication.publish(target),
      catch: error => error instanceof PublicationError || error instanceof PublicationPending || error instanceof HeadMismatch
        ? error : failure(error),
    })),
    Effect.map(({ prUrl }) => prUrl),
  );
}

export function openReviewedPr(input: PublicationInput, api?: Api, options: PublicationState = {}) {
  // Existing synchronous callers share the same gate, selection and adapter effect.
  return runLegacy(preparePublisher(input, api, options).pipe(
    Effect.flatMap(({ target, adapter }) => adapter.publishEffect(target)),
  ));
}

export function verifyPublication(
  target: PublicationVerificationTarget, prUrl: string, setting: unknown, baseline?: string,
  options: PublicationState = {},
) {
  try {
    // Verification reads the frozen plugin choice and receipt. The live binding is checked before publication writes.
    const adapter = publisher(pinnedPublisherId(setting), options, { title: "", body: "" });
    return adapter.implementations.publication.verify(target, { prUrl }, { baseline });
  } catch (error) {
    return Promise.resolve({ status: "blocked" as const, reason: (error as Error).message });
  }
}
