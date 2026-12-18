import { Effect } from "effect";
import { createPaseoDeliveryWorker } from "./paseo-delivery.ts";

let input = "";
try {
  for await (const chunk of process.stdin) input += chunk;
  const { repo, stateDir, base, job, skillEnv } = JSON.parse(input);
  const result = await Effect.runPromise(
    createPaseoDeliveryWorker({ repo, stateDir, base }, skillEnv).advance(job).pipe(
      Effect.match({
        onFailure: (error) => ({ ok: false as const, error }),
        onSuccess: (value) => ({ ok: true as const, value }),
      }),
    ),
  );
  if (!result.ok) throw result.error.cause;
  console.log(JSON.stringify(result.value));
} catch (error) {
  console.error((error as Error).message);
  process.exitCode = 1;
}
