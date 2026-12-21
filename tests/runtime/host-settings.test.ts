import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync,
  statSync, symlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { runtimeTools } from "./fixtures/runtime-tools.ts";
import { test } from "bun:test";

const cli = join(import.meta.dirname, "../../runtime/workers/runtime.mjs");
const hash = (path: string) => createHash("sha256").update(readFileSync(path)).digest("hex");

function fixture() {
  const home = mkdtempSync(join(tmpdir(), "caffeine-host-settings-"));
  const config = join(home, "xdg");
  const path = join(config, "caffeine", "host.json");
  const workers = join(home, "workers.yaml");
  writeFileSync(workers, "schemaVersion: 1\n");
  const env = { HOME: home, XDG_CONFIG_HOME: config, PATH: home, CAFFEINE_WORKER_CONFIG: workers };
  const args = (...args: string[]) => [cli, ...args, "--json"];
  const run = (...command: string[]) => {
    const result = spawnSync(process.execPath, args(...command), { env, encoding: "utf8", timeout: 5000 });
    return { status: result.status, output: JSON.parse(result.stdout) };
  };
  const read = () => JSON.parse(readFileSync(path, "utf8"));
  const cleanup = () => rmSync(home, { recursive: true, force: true });
  return { home, config, path, workers, env, args, run, read, cleanup };
}

test("runtime link gets detected versions without contacting a host", () => {
  const f = fixture();
  try {
    writeFileSync(join(f.home, "herdr"), '#!/bin/sh\n[ "$#" = 1 ] && [ "$1" = --version ] || exit 91\nprintf "herdr 0.9.0\\n"\n', { mode: 0o755 });
    assert.equal(f.run("link", "herdr").status, 0);
    assert.deepEqual(f.read(), { schemaVersion: 1, runtime: { default: "herdr", decided: true } });
    assert.equal(statSync(f.path).mode & 0o777, 0o600);
    const { output } = f.run("list");
    assert.equal(output.decided, true);
    assert.deepEqual(output.runtimes[1], {
      runtime: "herdr", linked: true, operations: ["delivery", "local", "job"], detected: true, version: "herdr 0.9.0",
    });
    assert.match(output.runtimes[2].reason, /orca.*PATH/);
  } finally { f.cleanup(); }
});

test("deferring the machine default still allows the sole installed runtime", () => {
  const f = fixture();
  try {
    runtimeTools(f.home, ["paseo"]);
    assert.equal(f.run("link", "later").status, 0);
    assert.deepEqual(f.read().runtime, { default: null, decided: true });
    assert.deepEqual(f.run("check"), {
      status: 0, output: { compatible: true, purpose: "delivery", runtime: "paseo" },
    });
  } finally { f.cleanup(); }
});

test("runtime link refuses corrupt settings and preserves their hash", () => {
  const f = fixture();
  try {
    mkdirSync(dirname(f.path), { recursive: true });
    writeFileSync(f.path, "{bad JSON");
    const before = hash(f.path);
    const list = f.run("list");
    assert.equal(list.output.status, "needs-repair");
    assert.equal(list.output.path, f.path);
    const link = f.run("link", "paseo");
    assert.equal(link.status, 3);
    assert.ok(link.output.error.includes(f.path));
    assert.equal(hash(f.path), before);
  } finally { f.cleanup(); }
});

test.skipIf(process.getuid?.() === 0)("runtime link reports a read-only directory without leaving a temp file", () => {
  const f = fixture();
  try {
    assert.equal(f.run("link", "herdr").status, 0);
    const before = hash(f.path);
    chmodSync(dirname(f.path), 0o500);
    const denied = f.run("link", "paseo");
    assert.equal(denied.status, 3);
    assert.ok(denied.output.error.includes(f.path));
    assert.deepEqual(readdirSync(dirname(f.path)), ["host.json"]);
    assert.equal(hash(f.path), before);
    chmodSync(dirname(f.path), 0o700);
    assert.equal(f.run("link", "paseo").status, 0);
    assert.equal(f.read().runtime.default, "paseo");
  } finally {
    chmodSync(dirname(f.path), 0o700);
    f.cleanup();
  }
});

test("link follows the legacy config directory symlink and preserves other host settings", () => {
  const f = fixture();
  try {
    const target = join(f.home, "machine-settings");
    const alias = join(f.config, "coffee-bean");
    mkdirSync(target);
    mkdirSync(f.config);
    symlinkSync(target, alias, "dir");
    const destination = join(target, "host.json");
    writeFileSync(destination, JSON.stringify({schemaVersion: 1, publication: {bindings: []}}));
    assert.equal(f.run("link", "later").status, 0);
    assert.ok(lstatSync(alias).isSymbolicLink());
    assert.equal(existsSync(f.path), false);
    assert.deepEqual(readdirSync(target), ["host.json"]);
    assert.deepEqual(JSON.parse(readFileSync(destination, "utf8")), {
      schemaVersion: 1, publication: { bindings: [] }, runtime: { default: null, decided: true },
    });
  } finally { f.cleanup(); }
});

test("absent Orca can be linked with a warning and local check refuses the missing executable", () => {
  const f = fixture();
  try {
    const link = f.run("link", "orca");
    assert.equal(link.status, 0);
    assert.match(link.output.warning, /orca.*PATH/);
    assert.equal(f.read().runtime.default, "orca");
    writeFileSync(f.workers, JSON.stringify({ schemaVersion: 1, backends: { orca: {
      enabled: true, dedicated: true, userDataPath: f.home, statusExtension: join(f.home, "status.ts"),
      provider: "test", model: "fixture", tools: ["read", "edit"],
    } } }));
    const check = f.run("check", "--for", "local", "--runtime", "orca");
    assert.equal(check.status, 3);
    assert.match(check.output.error, /orca.*PATH/);
  } finally { f.cleanup(); }
});

test("concurrent runtime links leave one complete decision and no temp files", async () => {
  const f = fixture();
  try {
    const link = (name: string) => new Promise<void>((resolve, reject) => {
      const child = spawn(process.execPath, f.args("link", name), { env: f.env, stdio: "ignore" });
      child.once("error", reject);
      child.once("close", status => status === 0 ? resolve() : reject(new Error(`Link exited ${status}`)));
    });
    await Promise.allSettled([link("paseo"), link("herdr")]).then(results => {
      for (const result of results) if (result.status === "rejected") throw result.reason;
    });
    const settings = f.read();
    assert.equal(settings.schemaVersion, 1);
    assert.equal(settings.runtime.decided, true);
    assert.ok(["paseo", "herdr"].includes(settings.runtime.default));
    assert.deepEqual(readdirSync(dirname(f.path)), ["host.json"]);
  } finally { f.cleanup(); }
});
