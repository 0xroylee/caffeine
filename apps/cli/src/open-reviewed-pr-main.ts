import { readFileSync, realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { Data, Effect } from "effect";
import { runMain } from "@caffeine/core/shared/cli";
import { checkAcceptance, isGitOid } from "@caffeine/core/intake-task/checkpoint-review";
import { repositoryPublication, resolveBaseline } from "@caffeine/core/intake-task/repo-config";
import { openReviewedPrEffect, verifyPublication } from "@caffeine/publication/open-reviewed-pr";
import { selectPublisherId } from "@caffeine/publication/selection";
import { checkTarget, deliveryRuntime } from "@caffeine/core/shared/runtime-selection";
import { recordPaseoDelivery, validatePaseoPublication } from "@caffeine/delivery/paseo";

export { checkAcceptance };
export { openReviewedPr } from "@caffeine/publication/open-reviewed-pr";
// Used through this installed bundle by the host controller. The CLI path
// below continues to require the existing Paseo evidence checks.
export const hostPublisher = {
  select: selectPublisherId,
  publish: (input: Parameters<typeof openReviewedPrEffect>[0]) => Effect.runPromise(openReviewedPrEffect(input)),
  verify: verifyPublication,
};
function readGateFile(file: string | undefined, format?: "json"): any {
  if (!file) return;
  try {
    const contents = readFileSync(file, "utf8");
    return format === "json" ? JSON.parse(contents) : contents;
  } catch {
    return undefined;
  }
}
class CliError extends Data.TaggedError("CliError")<{ message: string }> {}
async function verify(strings: Record<string, string | undefined>) {
  const blocked = (reason: string) => ({ status: "blocked" as const, reason });
  const { repo, head, base, sha, tree, baseline } = strings;
  const headRepo = strings["head-repo"] ?? repo;
  const url = strings["pr-url"];
  const repoName = /^[a-z\d][a-z\d_.-]*\/[a-z\d_.-]+$/i;
  if (!repo || !repoName.test(repo)) return blocked("Supply the publication repository.");
  if (!url) return blocked("Invalid pull request URL.");
  const pinFile = strings["required-checks"];
  const full = [head, base, sha, tree, baseline, pinFile, strings["head-repo"]].some(value => value !== undefined);
  if (!full) {
    const plugin = strings["publication-plugin"];
    try {
      return await verifyPublication({ repo }, url, plugin === undefined ? undefined : { plugin });
    } catch (error) { return blocked((error as Error).message); }
  }
  if (!headRepo || !repoName.test(headRepo) || !base || !head || !isGitOid(sha) || !isGitOid(tree) ||
      !isGitOid(baseline) || strings["publication-plugin"] !== undefined)
    return blocked("Supply the pinned base, head, commit, tree and baseline for verification.");
  const pin = readGateFile(pinFile, "json");
  if (pinFile && (!pin || pin.baseline_commit !== baseline))
    return blocked("Unreadable or mismatched publication settings: " + pinFile);
  try {
    deliveryRuntime(pin?.runtime);
    checkTarget("delivery", pin?.local === undefined ? pin?.workflow_policy?.delivery?.target : "local");
  } catch (error) {
    return blocked((error as Error).message);
  }
  // Provider lookup failures reject so managed delivery can retry the read.
  return verifyPublication({ repo, base, headRepo, head, sha, tree }, url, pin?.publication, baseline);
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const program = Effect.gen(function* () {
    const keys = [
      "repo",
      "base",
      "head-repo",
      "head",
      "sha",
      "tree",
      "review",
      "review-plan",
      "required-checks",
      "receipts",
      "title",
      "body-file",
      "pr-url",
      "baseline",
      "publication-plugin",
    ];
    const options: Record<string, { type: "string" | "boolean" }> = Object.fromEntries(
      keys.map((key) => [key, { type: "string" }]),
    );
    options["check-only"] = { type: "boolean" };
    options["verify"] = { type: "boolean" };
    options["json"] = { type: "boolean" };
    options["draft"] = { type: "boolean" };
    const values = yield* Effect.try({
      try: () => parseArgs({ options }).values,
      catch: (error) => new CliError({ message: (error as Error).message }),
    });
    const strings = values as Record<string, string | undefined>;
    if (values.verify) {
      if (values["check-only"]) return yield* Effect.fail(new CliError({ message: "Choose --verify or --check-only." }));
      const result = yield* Effect.tryPromise({
        try: () => verify(strings),
        catch: error => new CliError({ message: (error as Error).message }),
      }).pipe(Effect.result);
      if (result._tag === "Failure") {
        console.log(JSON.stringify({ status: "blocked", reason: result.failure.message }));
        process.exitCode = 1;
      } else console.log(JSON.stringify(result.success));
      return;
    }
    if (strings["publication-plugin"] !== undefined || strings["pr-url"] !== undefined || strings.baseline !== undefined)
      return yield* Effect.fail(new CliError({ message: "Verification options require --verify." }));
    let reviewBytes: Buffer | undefined;
    try { if (strings.review) reviewBytes = readFileSync(strings.review); } catch { /* Gate reports missing review. */ }
    const inputs = {
      tree: strings.tree,
      review: reviewBytes?.toString("utf8"),
      reviewPlan:
        strings["review-plan"] === undefined
          ? undefined
          : (readGateFile(strings["review-plan"], "json") ?? null),
      required: readGateFile(strings["required-checks"], "json"),
      receipts: readGateFile(strings.receipts, "json"),
    };
    if (values["check-only"]) {
      const result = checkAcceptance(inputs);
      console.log(JSON.stringify(result));
      process.exitCode = { PASS: 0, NEEDS_CHANGES: 1, INSUFFICIENT_EVIDENCE: 2 }[result.verdict];
    } else {
      const body = yield* Effect.try({
        try: () => readFileSync(strings["body-file"]!, "utf8"),
        catch: (error) => new CliError({ message: (error as Error).message }),
      });
      const url = yield* openReviewedPrEffect({
        ...inputs,
        reviewBytes,
        validateEvidence: () => {
          validatePaseoPublication(strings["required-checks"], strings.tree, inputs);
          const pin = inputs.required;
          if (pin?.publication === undefined) return;
          const { repo, base } = resolveBaseline(process.cwd(), pin.baseline_commit);
          const committed = repositoryPublication(repo, base);
          if (JSON.stringify(committed) !== JSON.stringify(pin.publication))
            throw new Error("The pinned publication plugin differs from the committed repository setting.");
        },
        repo: strings.repo!,
        base: strings.base!,
        head: strings.head!,
        sha: strings.sha!,
        title: strings.title!,
        headRepo: strings["head-repo"],
        body,
        draft: values["draft"] === true,
      });
      yield* Effect.try({
        try: () => recordPaseoDelivery(strings["required-checks"], strings.tree),
        catch: (error) => new CliError({
          message: `PR verified at ${url}, but delivery could not be recorded. ${(error as Error).message}`,
        }),
      });
      console.log(values.json ? JSON.stringify({ prUrl: url }) : url);
    }
  });
  await runMain(program, {
    exitCodes: {
      CliError: 1,
      PublicationError: 1,
      PublicationPending: 1,
      HeadMismatch: 1,
      NeedsChanges: 1,
      InsufficientEvidence: 2,
    },
  });
}
