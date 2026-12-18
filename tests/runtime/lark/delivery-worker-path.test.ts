import { test } from "bun:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("Node and Bun advance through their respective delivery worker entries", () => {
  const dir = mkdtempSync(join(tmpdir(), "delivery-worker-path-"));
  const bin = join(dir, "bin");
  const checkout = join(dir, "state", "owner", "repo", "9", "checkout");
  mkdirSync(bin, { recursive: true });
  mkdirSync(checkout, { recursive: true });
  writeFileSync(join(bin, "gh"), "#!/bin/sh\necho '{\"default_branch\":\"main\"}'\n", {
    mode: 0o755,
  });
  writeFileSync(
    join(bin, "git"),
    "#!/bin/sh\nif [ \"$2\" = \"--show-toplevel\" ]; then pwd; " +
      "else echo https://github.com/evil/repo.git; fi\n",
    { mode: 0o755 },
  );
  const module = new URL("../../../packages/messaging/src/paseo-delivery.ts", import.meta.url).href;
  const program = `
    import { createPaseoDelivery } from ${JSON.stringify(module)};
    const delivery = createPaseoDelivery({ repo: "owner/repo", stateDir: process.env.STATE });
    console.log(JSON.stringify(await delivery.advance({
      root: "r", issueUrl: "https://github.com/owner/repo/issues/9", request: "r", accepted: "a"
    })));
  `;
  try {
    for (const runtime of ["node", process.execPath]) {
      const result = spawnSync(runtime, ["--input-type=module", "-e", program], {
        encoding: "utf8",
        env: {
          ...process.env,
          HOME: dir,
          PATH: `${bin}:${process.env.PATH}`,
          STATE: join(dir, "state"),
        },
      });
      assert.equal(result.status, 0, result.stderr);
      const value = JSON.parse(result.stdout);
      assert.equal(value.state, "blocked");
      assert.match(value.reason, /Checkout/);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
