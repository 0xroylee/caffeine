import { Effect } from "effect";

// Preserve synchronous signatures and original errors for legacy callers.
export function runLegacy<A, E extends { cause?: unknown }>(program: Effect.Effect<A, E>): A {
  const result = Effect.runSync(
    program.pipe(
      Effect.match({
        onFailure: (error) => ({ ok: false as const, error }),
        onSuccess: (value) => ({ ok: true as const, value }),
      }),
    ),
  );
  if (!result.ok) throw result.error.cause ?? result.error;
  return result.value;
}
