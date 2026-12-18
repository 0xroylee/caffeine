import { Effect } from "effect";
import { runMain } from "@caffeine/core/shared/cli";
import { dispatchProgram } from "@caffeine/core/intake-task/dispatch-once";

await runMain(
  dispatchProgram.pipe(
    Effect.tap((result) =>
      Effect.sync(() => {
        console.log(JSON.stringify(result));
        if ("delivery" in result && result.delivery === "pending") process.exitCode = 2;
      }),
    ),
  ),
  { exitCodes: { DispatchError: 1, HandoffPending: 1 } },
);
