import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { githubTracker } from "../../../packages/messaging/src/github.ts";

test("tracker timeout uses SIGTERM and preserves the child's exit code", async () => {
  const dir = mkdtempSync(join(tmpdir(), "caffeine-gh-term-"));
  const bin = join(dir, "bin");
  const previousPath = process.env.PATH;
  mkdirSync(bin);
  writeFileSync(join(bin, "gh"),
    "#!/bin/sh\ntrap 'exit 23' TERM\nwhile :; do /bin/sleep 1 & wait $!; done\n",
    { mode: 0o700 });
  process.env.PATH = bin;
  try {
    await expect(githubTracker("owner/repo", { timeout: 300 }).find("marker"))
      .rejects.toThrow(/^GitHub CLI failed \(23\)\.$/);
  } finally {
    if (previousPath === undefined) delete process.env.PATH;
    else process.env.PATH = previousPath;
    rmSync(dir, { recursive: true, force: true });
  }
}, 5000);

test("tracker leaves stdin open when no input is provided", async () => {
  const dir = mkdtempSync(join(tmpdir(), "caffeine-gh-stdin-"));
  const bin = join(dir, "bin");
  const previousPath = process.env.PATH;
  mkdirSync(bin);
  writeFileSync(join(bin, "gh"), "#!/bin/sh\nexec /bin/cat\n", { mode: 0o700 });
  process.env.PATH = bin;
  try {
    await expect(githubTracker("owner/repo", { timeout: 300 }).find("marker"))
      .rejects.toThrow(/^GitHub CLI failed \(unknown\)\.$/);
  } finally {
    if (previousPath === undefined) delete process.env.PATH;
    else process.env.PATH = previousPath;
    rmSync(dir, { recursive: true, force: true });
  }
}, 5000);
