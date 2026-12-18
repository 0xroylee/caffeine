import { Effect } from "effect";
export async function runMain<E extends { readonly _tag: string; readonly message?: string }>(
  program: Effect.Effect<unknown, E>,
  options: { exitCodes: Record<string, number> },
): Promise<void> {
  await Effect.runPromise(
    program.pipe(
      Effect.catch((error) =>
        Effect.sync(() => {
          console.error(error.message ?? String(error));
          process.exitCode = options.exitCodes[error._tag] ?? 1;
        }),
      ),
    ),
  ).catch((error) => {
    console.error(`Error: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  });
}
