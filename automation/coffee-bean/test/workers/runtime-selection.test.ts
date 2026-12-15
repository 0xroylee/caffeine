import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "bun:test";
import { checkAcceptance } from "../../src/intake-task/open-reviewed-pr.ts";
import { createPaseoDelivery } from "../../src/lark/paseo-delivery.ts";

const bean = join(import.meta.dirname, "../../../../scripts/bean");

test("runtime checks reflect local configuration without starting jobs or touching a host", () => {
  const home = mkdtempSync(join(tmpdir(), "bean-runtimes-"));
  try {
    const config = join(home, "workers.yaml");
    const run = (...args: string[]) =>
      spawnSync(bean, ["runtime", "check", "--json", ...args], {
        encoding: "utf8",
        env: { HOME: home, PATH: process.env.PATH, COFFEE_WORKER_CONFIG: config },
      });
    assert.deepEqual(JSON.parse(run().stdout), {
      runtime: "paseo",
      purpose: "delivery",
      compatible: true,
    });
    for (const name of ["herdr", "orca", "missing", "constructor", ""]) {
      const result = run("--runtime", name);
      assert.equal(result.status, 3);
      assert.equal(JSON.parse(result.stdout).compatible, false);
    }
    writeFileSync(config, "schemaVersion: 1\n");
    assert.equal(run("--for", "job", "--runtime", "herdr").status, 3);
    assert.equal(run("--for", "job", "--runtime", "orca").status, 3);
    writeFileSync(
      config,
      `schemaVersion: 1
defaultBackend: herdr
backends:
  herdr: { enabled: true, provider: test, model: fixture }
`,
    );
    assert.equal(JSON.parse(run("--for", "job").stdout).runtime, "herdr");
    assert.equal(JSON.parse(run("--for", "job", "--runtime", "paseo").stdout).runtime, "paseo");
    assert.equal(JSON.parse(run().stdout).runtime, "paseo");
    assert.deepEqual(readdirSync(home), ["workers.yaml"]);
    const pin = join(home, "settings.json");
    writeFileSync(pin, JSON.stringify({ required_checks: [] }));
    assert.equal(JSON.parse(run("--pin", pin).stdout).runtime, "paseo");
    assert.notEqual(run("--pin", pin, "--runtime", "paseo").status, 0);
    writeFileSync(pin, JSON.stringify({ runtime: "herdr", routes: {} }));
    assert.equal(run("--pin", pin).status, 3);
    assert.equal(run("--for", "local", "--pin", pin).status, 3);
    writeFileSync(
      config,
      "schemaVersion: 1\nbackends:\n  herdr: {enabled: true, provider: test, model: fixture, tools: [read, edit]}\n",
    );
    assert.equal(run("--for", "local", "--pin", pin).status, 0);
    assert.equal(run("--for", "local", "--runtime", "orca").status, 3);
    assert.equal(run("--pin", pin).status, 3);
    assert.notEqual(spawnSync(bean, ["route", "ls", "--pin", pin]).status, 0);
    writeFileSync(config, `schemaVersion: 1\nbackends:\n  orca: {enabled: true, dedicated: true, userDataPath: ${home}, statusExtension: ${home}/status.ts, provider: test, model: fixture, tools: [read, edit]}\n`);
    assert.equal(JSON.parse(run("--for", "local", "--runtime", "orca").stdout).runtime, "orca");
    assert.equal(JSON.parse(run("--for", "job", "--runtime", "orca").stdout).runtime, "orca");
    assert.equal(run("--runtime", "orca").status, 3);
    writeFileSync(pin, "{}");
    assert.notEqual(run("--pin", pin).status, 0);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("Lark blocks unsupported or ambiguous delivery choices before provisioning", async () => {
  const home = mkdtempSync(join(tmpdir(), "runtime-lark-"));
  try {
    const stateDir = join(home, "delivery");
    const worker = createPaseoDelivery({ repo: "owner/repo", stateDir });
    for (const choice of ["herdr", "orca", "unknown", "paseo\nDelivery runtime: herdr"]) {
      const result = await worker.advance({
        root: "thread",
        issueUrl: "https://github.com/owner/repo/issues/7",
        request: "Build",
        accepted: "Build\nDelivery runtime: " + choice,
      });
      assert.equal(result.state, "blocked");
      assert.match(result.reason, /runtime|Herdr|Orca/i);
      assert.equal(existsSync(stateDir), false);
    }
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("a passing report cannot authorize an incompatible delivery pin", () => {
  const tree = "a".repeat(40);
  const required = { baseline_commit: "b".repeat(40), required_checks: [] };
  const input = { tree, review: "Reviewed-tree: " + tree + "\nVERDICT: PASS", receipts: [] };
  assert.equal(checkAcceptance({ ...input, required }).verdict, "PASS");
  for (const runtime of ["herdr", "orca", "unsupported"]) {
    assert.equal(
      checkAcceptance({ ...input, required: { ...required, runtime } }).verdict,
      "INSUFFICIENT_EVIDENCE",
    );
  }
});

for (const [preference, reason] of [
  ["herdr", /Herdr/],
  ["panther", /Unknown runtime/],
] as const) {
  test(`a committed ${preference} factory runtime blocks Lark before taking a coordinator claim`, async () => {
    const stateDir = mkdtempSync(join(tmpdir(), "bean-runtime-factory-"));
    try {
      const dir = join(stateDir, "owner/repo/7");
      const checkout = join(dir, "checkout");
      const factory = join(checkout, ".coffee-bean");
      mkdirSync(join(factory, "workers/coordinator-long"), { recursive: true });
      writeFileSync(
        join(factory, "factory.yaml"),
        `schemaVersion: "0.1"
name: fixture
repositories: []
workerDefaults: {model: auto}
x-coffee-bean: {runtime: ${preference}}
`,
      );
      writeFileSync(
        join(factory, "workers/coordinator-long/worker.md"),
        "---\nworkerRole: foreman\n---\n",
      );
      const git = (...args: string[]) =>
        execFileSync("git", [
          "-C",
          checkout,
          "-c",
          "user.name=Test",
          "-c",
          "user.email=test@example.invalid",
          "-c",
          "commit.gpgSign=false",
          "-c",
          "core.hooksPath=/dev/null",
          ...args,
        ]);
      git("init", "--quiet", "-b", "codex/coffee-bean-issue-7");
      git("remote", "add", "origin", "https://github.com/owner/repo.git");
      git("add", ".");
      git("commit", "-qm", "fixture");
      git("update-ref", "refs/remotes/origin/main", "HEAD");
      const worker = createPaseoDelivery({ repo: "owner/repo", stateDir, base: "main" });
      const result = await worker.advance({
        root: "r",
        issueUrl: "https://github.com/owner/repo/issues/7",
        request: "r",
        accepted: "confirmed",
      });
      assert.equal(result.state, "blocked");
      assert.match(result.reason, reason);
      for (const file of ["handoffs", "settings.json", "routes.json"])
        assert.equal(existsSync(join(dir, file)), false);
    } finally {
      rmSync(stateDir, { recursive: true, force: true });
    }
  });
}
