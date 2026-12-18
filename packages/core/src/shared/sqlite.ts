import { DatabaseSync } from "node:sqlite";
import { Data, Effect } from "effect";

export const openReadOnlyDatabase = (path: string) => new DatabaseSync(path, { readOnly: true });

export class SqliteError extends Data.TaggedError("SqliteError")<{ cause: unknown }> {}
export const openDatabase = (path: string) =>
  Effect.acquireRelease(
    Effect.try({
      try: () => {
        const db = new DatabaseSync(path);
        try {
          db.exec("PRAGMA busy_timeout=5000");
          return db;
        } catch (error) {
          db.close();
          throw error;
        }
      },
      catch: (cause) => new SqliteError({ cause }),
    }),
    (db) => Effect.sync(() => db.close()),
  );
export const transaction = <A, E, R>(db: DatabaseSync, effect: Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    yield* Effect.try({
      try: () => db.exec("BEGIN"),
      catch: (cause) => new SqliteError({ cause }),
    });
    return yield* effect.pipe(
      Effect.tap(() =>
        Effect.try({ try: () => db.exec("COMMIT"), catch: (cause) => new SqliteError({ cause }) }),
      ),
      Effect.onExit((exit) =>
        exit._tag === "Failure" ? Effect.sync(() => db.exec("ROLLBACK")) : Effect.void,
      ),
    );
  });
