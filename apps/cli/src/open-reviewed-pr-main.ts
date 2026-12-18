import { readFileSync, realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { Data, Effect } from "effect";
import { runMain } from "@caffeine/core/shared/cli";
import { checkAcceptance } from "@caffeine/core/intake-task/checkpoint-review";
import { openReviewedPrEffect } from "@caffeine/publication/open-reviewed-pr";
import { validatePaseoPublication } from "@caffeine/delivery/paseo";

export { checkAcceptance };
export { openReviewedPr } from "@caffeine/publication/open-reviewed-pr";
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
    ];
    const options: Record<string, { type: "string" | "boolean" }> = Object.fromEntries(
      keys.map((key) => [key, { type: "string" }]),
    );
    options["check-only"] = { type: "boolean" };
    options["draft"] = { type: "boolean" };
    const values = yield* Effect.try({
      try: () => parseArgs({ options }).values,
      catch: (error) => new CliError({ message: (error as Error).message }),
    });
    const strings = values as Record<string, string | undefined>;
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
        validateEvidence: () => validatePaseoPublication(strings["required-checks"], strings.tree, inputs),
        repo: strings.repo!,
        base: strings.base!,
        head: strings.head!,
        sha: strings.sha!,
        title: strings.title!,
        headRepo: strings["head-repo"],
        body,
        draft: values["draft"] === true,
      });
      console.log(url);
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
