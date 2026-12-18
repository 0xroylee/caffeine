import { expect, test } from "bun:test";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { execute } from "./parity/run.ts";
import { scenarios } from "./parity/scenarios.ts";

const root = resolve(import.meta.dir, "../..");
const ids = [
  "dispatch-enobufs-stdout",
  "dispatch-enobufs-stderr",
  "dispatch-missing-binary",
  "dispatch-timeout",
  "dispatch-silent-failure",
  "dispatch-stderr-failure",
  "repo-config-missing-git",
  "publish-missing-gh",
  "publish-enobufs",
  "scope-checkout-stderr-success",
  "scope-checkout-stderr-failure",
];

for (const id of ids) {
  test(`Bun source matches the Node baseline: ${id}`, () => {
    const scenario = scenarios.find((item) => item.id === id);
    if (!scenario) throw new Error(`Missing scenario ${id}`);
    const file = resolve(root, "tests/runtime/parity/goldens", `${id}.json`);
    const expected = JSON.parse(readFileSync(file, "utf8"));
    expect(execute(scenario, root, false, true)).toEqual(expected);
  }, 10000);
}

test("a changed timeout fails even when the caller handles the subprocess error", () => {
  const preload = join(import.meta.dir, "fixtures/short-timeout.mjs");
  const code = `
    import { execFileSync } from "node:child_process";
    try { execFileSync("/bin/sh", ["-c", "exit 7"], { timeout: 30001 }); }
    catch { console.log("handled"); }
  `;
  for (const host of ["node", process.execPath]) {
    const result = spawnSync(host, ["--import", preload, "--input-type=module", "-e", code], {
      env: { ...process.env, TEST_TIMEOUT_COMMAND: "/bin/sh", TEST_TIMEOUT_MS: "30000" },
      encoding: "utf8",
    });
    expect(result.stdout).toBe("handled\n");
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("Expected /bin/sh with a 30000ms timeout");
  }
});

test("dispatch preserves Node diagnostics for unterminated stderr and signals", () => {
  const node = execFileSync("node", ["-p", "process.execPath"], { encoding: "utf8" }).trim();
  const cases = [
    { script: "printf fixture >&2; exit 7", suffix: "\nfixture" },
    { script: "kill -TERM $$", suffix: "" },
  ];
  for (const { script, suffix } of cases) {
    for (const host of ["node", "bun"] as const) {
      const dir = mkdtempSync(join(tmpdir(), "caffeine-dispatch-parity-"));
      const bin = join(dir, "bin");
      mkdirSync(bin);
      writeFileSync(join(bin, "paseo"), `#!/bin/sh\n${script}\n`, { mode: 0o700 });
      try {
        const entry = host === "node"
          ? join(root, "skills/intake-task/scripts/dispatch-once.mjs")
          : import.meta.resolveSync("@caffeine/cli/dispatch-once-main");
        const args = [entry, "--repo", "fixture/product", "--issue", "17", "--revision", "v1",
          "--route", "implementation-to-pr", "--workspace", "fixture-workspace", "--model",
          "fixture-coordinator", "--effort", "high", "--wait-ms", "0", "--state",
          join(dir, "state")];
        const result = spawnSync(host === "node" ? node : process.execPath, args, {
          env: { ...process.env, HOME: dir, PATH: bin },
          encoding: "utf8",
        });
        expect(result.status).toBe(1);
        expect(result.stdout).toBe("");
        expect(result.stderr).toBe(
          "Paseo launch receipt unavailable; reconciling the same attempt.\n" +
          `Command failed: paseo ls --all --global --json${suffix}\n`,
        );
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  }
});
