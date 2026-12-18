import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDeliveryClaims } from "../../../packages/messaging/src/claims.ts";

test("claims isolate different tickets and persist ownership for duplicate retries", () => {
  const dir = mkdtempSync(join(tmpdir(), "ticket-claims-"));
  let store = openDeliveryClaims(dir);
  try {
    expect(store.claim("linear:uuid-one", "first")).toBe(true);
    expect(store.claim("linear:uuid-two", "second")).toBe(true);
    expect(store.claim("linear:uuid-one", "second")).toBe(false);
    store.close();
    store = openDeliveryClaims(dir);
    expect(store.claim("linear:uuid-one", "first")).toBe(true);
    expect(store.claim("linear:uuid-one", "second")).toBe(false);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
