import { execFile, execFileSync, spawn } from "node:child_process";
import { Data, Effect } from "effect";
export class ProcessError extends Data.TaggedError("ProcessError")<{
  message: string;
  code?: number | string;
  stdout?: string;
  stderr?: string;
  cause?: unknown;
}> {}
export interface ProcessOptions {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  timeout?: number;
  killSignal?: NodeJS.Signals;
  maxBuffer?: number;
  input?: string;
}
function normalizeBunError(cause: unknown, cmd: string, sync: boolean): unknown {
  if (!process.versions.bun || !(cause instanceof Error)) return cause;
  const error = cause as NodeJS.ErrnoException;
  if (
    error.code === "ENOENT" &&
    (error.message.startsWith("Executable not found in $PATH:") ||
      error.message === `ENOENT: no such file or directory, posix_spawn '${cmd}'`)
  ) {
    error.message = `${sync ? "spawnSync" : "spawn"} ${cmd} ENOENT`;
    error.errno = -2;
    error.syscall = `${sync ? "spawnSync" : "spawn"} ${cmd}`;
    error.path = cmd;
  } else if (
    sync && error.code === "ENOBUFS" &&
    error.message ===
      `spawnSync ${cmd} ENOBUFS (stdout or stderr buffer reached maxBuffer size limit)`
  ) {
    error.message = `spawnSync ${cmd} ENOBUFS`;
  } else if (
    !sync && error.code == null &&
    (error.message === "stdout maxBuffer length exceeded" ||
      error.message === "stderr maxBuffer length exceeded")
  ) {
    error.code = "ERR_CHILD_PROCESS_STDIO_MAXBUFFER";
  }
  return error;
}
export function exec(
  cmd: string,
  args: readonly string[],
  options: {
    env?: NodeJS.ProcessEnv;
    cwd?: string;
    stdio?: "default" | "pipe";
    input?: string;
    timeout?: number;
    maxBuffer?: number;
  },
): Effect.Effect<string, ProcessError> {
  const { stdio, ...execOptions } = options;
  return Effect.try({
    try: () =>
      execFileSync(cmd, [...args], {
        ...execOptions,
        encoding: "utf8",
        ...(stdio === "default" ? {} : {
          stdio: [
            stdio === "pipe" || execOptions.input !== undefined ? "pipe" : "ignore",
            "pipe",
            "pipe",
          ] as ["pipe" | "ignore", "pipe", "pipe"],
        }),
      }),
    catch: (cause) => {
      cause = normalizeBunError(cause, cmd, true);
      return new ProcessError({ message: (cause as Error).message, cause });
    },
  });
}
export const run = (cmd: string, args: readonly string[], opts: ProcessOptions = {}) =>
  Effect.scoped(
    Effect.gen(function* () {
      const { input, ...options } = opts;
      const child = yield* Effect.acquireRelease(
        Effect.try({
          try: () => {
            let complete!: (result: {
              error: Error | null;
              stdout: string;
              stderr: string;
            }) => void;
            const result = new Promise<{
              error: Error | null;
              stdout: string;
              stderr: string;
            }>((resolve) => { complete = resolve; });
            const process = execFile(cmd, [...args], {
              ...options,
              encoding: "utf8",
              maxBuffer: options.maxBuffer ?? Infinity,
            }, (error, stdout, stderr) => complete({ error, stdout, stderr }));
            process.stdin?.on("error", () => {});
            if (input !== undefined) process.stdin?.end(input);
            return { process, result };
          },
          catch: (cause) => {
            const error = normalizeBunError(cause, cmd, false) as Error;
            return new ProcessError({ message: error.message, cause: error });
          },
        }),
        ({ process }) => Effect.promise(() => new Promise<void>((resolve) => {
          if (process.exitCode !== null || process.signalCode !== null || !process.pid) {
            resolve();
            return;
          }
          process.once("close", () => resolve());
          process.kill("SIGKILL");
        })),
      );
      const result = yield* Effect.promise(() => child.result);
      if (!result.error) return { stdout: result.stdout, stderr: result.stderr, code: 0 };
      const cause = normalizeBunError(result.error, cmd, false) as NodeJS.ErrnoException & {
        code?: string | number;
      };
      return yield* Effect.fail(new ProcessError({
        message: cause.message,
        cause,
        ...(cause.code == null ? {} : { code: cause.code }),
        stdout: result.stdout,
        stderr: result.stderr,
      }));
    }),
  );

export const runSpawn = (cmd: string, args: readonly string[], opts: ProcessOptions = {}) =>
  Effect.scoped(
    Effect.gen(function* () {
      const child = yield* Effect.acquireRelease(
        Effect.try({
          try: () => spawn(cmd, [...args], {
            ...(opts.env ? { env: opts.env } : {}),
            ...(opts.cwd ? { cwd: opts.cwd } : {}),
            stdio: ["pipe", "pipe", "pipe"],
          }),
          catch: (cause) => {
            const error = normalizeBunError(cause, cmd, false) as Error;
            return new ProcessError({ message: error.message, cause: error });
          },
        }),
        (process) => Effect.promise(() => new Promise<void>((resolve) => {
          if (process.exitCode !== null || process.signalCode !== null || !process.pid) {
            resolve();
            return;
          }
          process.once("close", () => resolve());
          process.kill("SIGKILL");
        })),
      );
      return yield* Effect.callback<{ stdout: string; stderr: string; code: number }, ProcessError>(
        (resume) => {
          let stdout = "";
          let stderr = "";
          child.stdout.setEncoding("utf8");
          child.stderr.setEncoding("utf8");
          child.stdout.on("data", (chunk: string) => { stdout += chunk; });
          child.stderr.on("data", (chunk: string) => { stderr += chunk; });
          child.stdin.on("error", () => {});
          child.stdin.end(opts.input);
          child.on("error", (cause) => {
            const error = normalizeBunError(cause, cmd, false) as Error;
            resume(Effect.fail(new ProcessError({ message: error.message, cause: error })));
          });
          child.on("close", (code) => {
            if (code === 0) {
              resume(Effect.succeed({ stdout, stderr, code }));
            } else {
              resume(Effect.fail(new ProcessError({
                message: "Child process exited unsuccessfully",
                ...(code === null ? {} : { code }),
                stdout,
                stderr,
              })));
            }
          });
        },
      );
    }),
  );
