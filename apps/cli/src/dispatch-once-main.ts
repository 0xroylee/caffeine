import { Effect } from "effect";
import { runMain } from "@caffeine/core/shared/cli";
import { dispatchProgram } from "@caffeine/core/intake-task/dispatch-once";
import { coordinatorHost } from "@caffeine/delivery/coordinator-host";

await runMain(
  dispatchProgram(coordinatorHost).pipe(
    Effect.tap((result) =>
      Effect.sync(() => {
        console.log(JSON.stringify(result));
        if ("delivery" in result && result.delivery === "pending") process.exitCode = 2;
      }),
    ),
  ),
  { exitCodes: { DispatchError: 1, HandoffPending: 1 } },
);
