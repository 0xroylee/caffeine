// Preloaded only in a timeout fixture's child process. Check the production
// deadline before letting the runtime time out a real, sleeping command.
import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";

const target = process.env.TEST_TIMEOUT_COMMAND;
const expected = Number(process.env.TEST_TIMEOUT_MS);
const deadlines = new Set();

function shorten(run) {
  return (...args) => {
    if (args[0] === target) {
      deadlines.add(args[2]?.timeout);
      args[2] = { ...args[2], timeout: 500 };
    }
    return run(...args);
  };
}

// Some adapters translate errors to a generic refusal. A missed or incorrect
// deadline must fail the child independently of the application's error handling.
process.on("exit", () => {
  assert.deepEqual([...deadlines], [expected], `Expected ${target} with a ${expected}ms timeout`);
});

const execFileSync = shorten(childProcess.execFileSync);
const execFile = shorten(childProcess.execFile);
if (process.versions.bun) {
  const { mock } = await import("bun:test");
  mock.module("node:child_process", () => ({ ...childProcess, execFileSync, execFile }));
} else {
  Object.assign(childProcess, { execFileSync, execFile });
  syncBuiltinESMExports();
}
