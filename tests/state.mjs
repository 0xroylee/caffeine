// Plain node --test tests/*.test.mjs loads no preload, so the ten root test files import this setup.
import { lstatSync, mkdtempSync, rmSync, writeSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";

const hostState = resolve(process.env.XDG_STATE_HOME || join(homedir(), ".local", "state"));
const hostFiles = ["caffeine", "coffee-bean"].flatMap((name) =>
  ["samples.sqlite", "samples.sqlite-wal", "samples.sqlite-shm"].map((file) =>
    join(hostState, name, "performance", file),
  ),
);

function signature(file) {
  try {
    const stat = lstatSync(file, { throwIfNoEntry: false });
    return stat ? `${stat.size}:${stat.mtimeMs}` : undefined;
  } catch (error) {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") return undefined;
    return "unreadable";
  }
}

let previous = hostFiles.map(signature);
const state = mkdtempSync(join(tmpdir(), "caffeine-test-state-"));
process.env.XDG_STATE_HOME = state;

function checkHostStore() {
  const current = hostFiles.map(signature);
  const changed = hostFiles.filter((_, index) => current[index] !== previous[index]);
  previous = current;
  if (changed.length > 0) {
    throw new Error(
      `Test changed the host performance store: ${changed.join(", ")}. ` +
        "A test may have dropped or reset XDG_STATE_HOME, or another process may have written to " +
        "the same store (a real delivery or another checkout running older tests). " +
        "See docs/bug-faq.md#why-did-running-the-tests-add-samples-to-the-performance-store.",
    );
  }
}

function finish() {
  try {
    checkHostStore();
  } finally {
    rmSync(state, { recursive: true, force: true });
  }
}

function finalCheck() {
  try {
    finish();
  } catch (error) {
    process.exitCode = 1;
    writeSync(2, `${error.message}\n`);
  }
}

const on = process.on;
on.call(process, "exit", finalCheck);
// EventEmitter snapshots the listener order when emitting exit, so keep the check last at registration.
for (const method of ["on", "once", "addListener", "prependListener", "prependOnceListener"]) {
  const register = process[method];
  process[method] = function (event, listener) {
    const result = register.call(this, event, listener);
    if (this === process && event === "exit") {
      const listeners = process.listeners("exit");
      const index = listeners.indexOf(finalCheck);
      if (index !== -1 && index !== listeners.length - 1) {
        process.removeListener("exit", finalCheck);
        on.call(process, "exit", finalCheck);
      }
    }
    return result;
  };
}

if (process.versions.bun) {
  const { afterEach, afterAll } = await import("bun:test");
  afterEach(checkHostStore);
  // Native Bun tests can finish without emitting exit, including in parallel workers.
  afterAll(finish);
} else {
  const { afterEach } = await import("node:test");
  afterEach(checkHostStore);
}
