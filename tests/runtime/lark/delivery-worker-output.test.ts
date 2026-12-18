import { expect, test } from "bun:test";
import { cpSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const root = resolve(import.meta.dir, "../../..");
const job = {
  root: "r",
  issueUrl: "https://github.com/owner/repo/issues/9",
  request: "r",
  accepted: "a",
};

async function withWorker(script: string, check: (delivery: any) => Promise<void>) {
  const dir = mkdtempSync(join(tmpdir(), "caffeine-worker-output-"));
  try {
    cpSync(join(root, "packages/messaging"), join(dir, "packages/messaging"), { recursive: true });
    const defaults = "skills/intake-task/references/routes.default.json";
    cpSync(join(root, defaults), join(dir, defaults));
    cpSync(join(root, "package.json"), join(dir, "package.json"));
    symlinkSync(join(root, "node_modules"), join(dir, "node_modules"), "dir");
    writeFileSync(join(dir, "packages/messaging/src/delivery-worker-main.ts"), script);
    const path = pathToFileURL(join(dir, "packages/messaging/src/paseo-delivery.ts")).href;
    const module = await import(path);
    const delivery = module.createPaseoDelivery({ repo: "owner/repo", stateDir: dir });
    await check(delivery);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("delivery worker accepts JSON larger than one MiB", async () => {
  await withWorker(
    "console.log(JSON.stringify({value: 'x'.repeat(1100000)}));",
    async (delivery) => {
      const value = await delivery.advance(job);
      expect(value.value.length).toBe(1100000);
    },
  );
});

test("delivery worker reports its stderr on failure", async () => {
  await withWorker("console.error('fixture stderr'); process.exit(7);", async (delivery) => {
    await expect(delivery.advance(job)).rejects.toThrow(/^Delivery worker failed: fixture stderr$/);
  });
});
