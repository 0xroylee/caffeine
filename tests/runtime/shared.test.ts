import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { Effect } from "effect";
import { openDatabase } from "../../packages/core/src/shared/sqlite.ts";
import { exec, run } from "../../packages/core/src/shared/process.ts";
import { claim, claimPublicationSync, exclusiveCreate, once } from "../../packages/core/src/shared/files.ts";
import { packageRoot } from "../../packages/core/src/shared/paths.ts";
import { runMain } from "../../packages/core/src/shared/cli.ts";

describe("shared resources", () => {
  test("database closes on scope exit and failed open fails", async () => {
    const db = await Effect.runPromise(Effect.scoped(openDatabase(":memory:")));
    expect(() => db.exec("SELECT 1")).toThrow();
    expect((await Effect.runPromise(Effect.flip(Effect.scoped(openDatabase("/missing-parent/db")))))._tag).toBe("SqliteError");
  });
  test("process success, failure, timeout and interruption", async () => {
    expect((await Effect.runPromise(run(process.execPath, ["-e", "console.log(42)"]))).stdout.trim()).toBe("42");
    expect((await Effect.runPromise(Effect.flip(run(process.execPath, ["-e", "process.exit(3)"]))))._tag).toBe("ProcessError");
  });
  test("synchronous process and publication claim return tagged failures", async () => {
    const output = await Effect.runPromise(exec(process.execPath, ["-e", "console.log(42)"], {}));
    expect(output.trim()).toBe("42");
    const failure = await Effect.runPromise(Effect.flip(exec(process.execPath, ["-e", "process.exit(3)"], {})));
    expect(failure._tag).toBe("ProcessError");
    const dir = mkdtempSync(join(tmpdir(), "caffeine-publication-"));
    try {
      const file = join(dir, "claim");
      await Effect.runPromise(claimPublicationSync(file));
      const conflict = await Effect.runPromise(Effect.flip(claimPublicationSync(file)));
      expect(conflict._tag).toBe("AlreadyExists");
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
  test("missing processes retain Node-compatible error details", async () => {
    const name = "caffeine-nonexistent-process-for-parity";
    const dir = mkdtempSync(join(tmpdir(), "caffeine-missing-process-"));
    try {
      for (const command of [name, join(dir, name)]) {
        const sync = await Effect.runPromise(Effect.flip(exec(command, [], {})));
        const async = await Effect.runPromise(Effect.flip(run(command, [])));
        for (const [error, syscall] of [[sync, "spawnSync"], [async, "spawn"]] as const) {
          const cause = error.cause as NodeJS.ErrnoException;
          expect(error.message).toBe(`${syscall} ${command} ENOENT`);
          expect(error.message).toBe(cause.message);
          expect(cause.code).toBe("ENOENT");
          expect(cause.errno).toBe(-2);
          expect(cause.syscall).toBe(`${syscall} ${command}`);
          expect(cause.path).toBe(command);
        }
        expect(async.code).toBe("ENOENT");
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  test("process sends stdin and tolerates a child that closes it early", async () => {
    const echo = await Effect.runPromise(run(process.execPath, ["-e",
      "process.stdin.on('data', x => process.stdout.write(x))"], { input: "hello" }));
    expect(echo.stdout).toBe("hello");
    const result = await Effect.runPromiseExit(run(process.execPath, ["-e", "process.exit(1)"], {
      input: "x".repeat(1024 * 1024),
    }));
    expect(result._tag).toBe("Failure");
  });
  test("process output limit terminates the child", async () => {
    const error = await Effect.runPromise(Effect.flip(run(
      process.execPath,
      ["-e", "process.stdout.write('x'.repeat(1000)); setInterval(() => {}, 1000)"],
      { maxBuffer: 10 },
    )));
    expect(error._tag).toBe("ProcessError");
    expect(error.message).toBe("stdout maxBuffer length exceeded");
  });
  test("timeout and interruption kill the child", async () => {
    const dir = mkdtempSync(join(tmpdir(), "caffeine-process-"));
    const waitFor = async (predicate: () => boolean) => {
      for (let i = 0; i < 100; i++) { if (predicate()) return; await Bun.sleep(20); }
      throw new Error("condition timed out");
    };
    const gone = (pid: number) => {
      try { process.kill(pid, 0); return false; } catch (error) { return (error as NodeJS.ErrnoException).code === "ESRCH"; }
    };
    try {
      for (const mode of ["timeout", "interrupt"] as const) {
        const file = join(dir, mode);
        const controller = new AbortController();
        const command = 'require("node:fs").writeFileSync(process.argv[1], String(process.pid)); setInterval(()=>{},1000)';
        const program = run(process.execPath, ["-e", command, file], mode === "timeout" ? { timeout: 500 } : {});
        const pending = mode === "timeout"
          ? Effect.runPromise(Effect.flip(program)).then(error => error._tag)
          : Effect.runPromiseExit(program, { signal: controller.signal }).then(result => result._tag);
        await waitFor(() => existsSync(file));
        const pid = Number(readFileSync(file, "utf8"));
        if (mode === "interrupt") controller.abort();
        expect(await pending).toBe(mode === "timeout" ? "ProcessError" : "Failure");
        await waitFor(() => gone(pid));
      }
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
  test("exclusive writes and stale claims", async () => {
    const dir = mkdtempSync(join(tmpdir(), "caffeine-shared-"));
    try {
      const file = join(dir, "pin"), lock = join(dir, "claim");
      await Effect.runPromise(exclusiveCreate(file, "data"));
      expect(statSync(file).mode & 0o777).toBe(0o600);
      expect((await Effect.runPromise(Effect.flip(exclusiveCreate(file, "data"))))._tag).toBe("AlreadyExists");
      await Effect.runPromise(once(file, "data"));
      expect((await Effect.runPromise(Effect.flip(once(file, "other"))))._tag).toBe("Invalid");
      expect(await Effect.runPromise(claim(lock))).toBe(true);
      expect(readFileSync(lock, "utf8")).toBe("claimed\n");
      expect(await Effect.runPromise(claim(lock))).toBe(false);
      const old = new Date(Date.now() - 121_000); utimesSync(lock, old, old);
      expect(await Effect.runPromise(claim(lock))).toBe(false);
      expect(await Effect.runPromise(claim(lock))).toBe(true);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
  test("package root from nested URL", () => {
    expect(packageRoot(pathToFileURL(join(import.meta.dir, "nested/file.ts")).href)).toBe(join(import.meta.dir, "../.."));
  });
  test("CLI maps tagged errors", async () => {
    const old = process.exitCode; const log = console.error; console.error = () => {};
    try { await runMain(Effect.fail({ _tag: "Usage", message: "usage" }), { exitCodes: { Usage: 2 } }); expect(process.exitCode).toBe(2); }
    finally { process.exitCode = old ?? 0; console.error = log; }
  });
});
