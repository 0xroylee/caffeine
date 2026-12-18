import { parseArgs } from "node:util";
import { Effect } from "effect";
import { runMain } from "@caffeine/core/shared/cli";
import { scopeProgram } from "@caffeine/core/intake-task/skill-scope";

await runMain(
  scopeProgram(process.argv.slice(2), parseArgs).pipe(
    Effect.tap((output) => Effect.sync(() => console.log(output))),
  ),
  { exitCodes: { ScopeError: 1 } },
);
