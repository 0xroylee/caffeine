import { readFileSync, realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { Data, Effect } from "effect";
import { runMain } from "@caffeine/core/shared/cli";
import { pinConfigEffect, repoRootEffect, resolveConfigEffect } from "@caffeine/core/intake-task/repo-config";
import type { Task } from "@caffeine/core/intake-task/repo-config";

class CliError extends Data.TaggedError("CliError")<{ message: string }> {}
export { resolveConfig } from "@caffeine/core/intake-task/repo-config";

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const program = Effect.gen(function* () {
    const values = yield* Effect.try({
      try: () =>
        parseArgs({
          options: {
            repo: { type: "string" },
            base: { type: "string" },
            task: { type: "string" },
            out: { type: "string" },
          },
        }).values,
      catch: (error) => new CliError({ message: (error as Error).message }),
    });
    if (!values.repo || !values.base || !values.task) {
      return yield* Effect.fail(
        new CliError({
          message: "Usage: repo-config.mjs --repo DIR --base SHA --task FILE [--out FILE]",
        }),
      );
    }
    const repo = yield* repoRootEffect(values.repo);
    const task = yield* Effect.try({
      try: () => JSON.parse(readFileSync(values.task!, "utf8")) as Task,
      catch: (error) => new CliError({ message: (error as Error).message }),
    });
    const config = yield* resolveConfigEffect(repo, values.base, task);
    const bytes = JSON.stringify(config, null, 2) + "\n";
    if (values.out) yield* pinConfigEffect(values.out, bytes, repo);
    process.stdout.write(bytes);
  });
  await runMain(program, {
    exitCodes: { CliError: 1, ConfigInvalid: 1, ConfigIO: 1, PinConflict: 1 },
  });
}
