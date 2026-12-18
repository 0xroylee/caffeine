import { test, expect } from "bun:test";
import { Effect } from "effect";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import { runSpawn } from "../../../packages/core/src/shared/process.ts";

test("interrupting the parent scope terminates the delivery worker", async () => {
  const dir = mkdtempSync(join(tmpdir(), "caffeine-worker-interrupt-"));
  const bin = join(dir, "bin");
  const workerFile = join(dir, "worker-pid");
  const commandFile = join(dir, "command-pid");
  mkdirSync(bin);
  writeFileSync(join(bin, "gh"),
    `#!/bin/sh\necho $PPID > "${workerFile}"\necho $$ > "${commandFile}"\nexec /bin/sleep 30\n`,
    { mode: 0o700 });
  const source = fileURLToPath(new URL("../../../packages/messaging/src/delivery-worker-main.ts", import.meta.url));
  const input = JSON.stringify({
    repo: "owner/repo",
    stateDir: join(dir, "state"),
    job: {
      root: "root",
      issueUrl: "https://github.com/owner/repo/issues/9",
      request: "r",
      accepted: "a",
    },
  });
  const controller = new AbortController();
  const pending = Effect.runPromiseExit(runSpawn(process.execPath, [source], {
    env: { PATH: bin + delimiter + (process.env.PATH ?? ""), HOME: dir },
    input,
  }), { signal: controller.signal });
  try {
    for (let i = 0; i < 100 && !existsSync(workerFile); i++) await Bun.sleep(20);
    expect(existsSync(workerFile)).toBe(true);
    const pid = Number(readFileSync(workerFile, "utf8"));
    controller.abort();
    expect((await pending)._tag).toBe("Failure");
    let gone = false;
    for (let i = 0; i < 100 && !gone; i++) {
      try {
        process.kill(pid, 0);
      } catch (error) {
        gone = (error as NodeJS.ErrnoException).code === "ESRCH";
      }
      if (!gone) await Bun.sleep(20);
    }
    expect(gone).toBe(true);
  } finally {
    controller.abort();
    await pending;
    // While the worker is alive, its host command has the baseline 60-second timeout.
    // The test cleans up its grandchild after killing the worker; baseline does not guarantee it.
    if (existsSync(commandFile)) {
      try { process.kill(Number(readFileSync(commandFile, "utf8")), "SIGKILL"); } catch {}
    }
    rmSync(dir, { recursive: true, force: true });
  }
});
