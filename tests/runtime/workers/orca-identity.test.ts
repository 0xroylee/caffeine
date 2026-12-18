import { expect, test } from "bun:test";
import {
  resolveOrcaIdentity,
  type OrcaInventory,
  type PiIdentity,
} from "../../../packages/runtimes/src/orca-identity.ts";

const checkout = "/fixture/checkout";
const terminal = (leafId: string) => ({
  tabId: "tab",
  leafId,
  connected: true,
  executionHostId: "local",
  worktreePath: checkout,
  agentIdentity: "pi",
});
const inventory = (...leaves: string[]): OrcaInventory => ({
  truncated: false,
  hostScope: { hostIds: ["local"], omittedHostIds: [] },
  terminals: leaves.map(terminal),
});
const a: PiIdentity = { pane: "tab:a", cwd: checkout, id: "session-a", file: "/state/a.jsonl" };
const b: PiIdentity = { pane: "tab:b", cwd: checkout, id: "session-b", file: "/state/b.jsonl" };
const expected = { pane: a.pane, id: a.id, file: a.file };

test("native Pi identities resolve a unique worker and reject duplicate or missing evidence", async () => {
  const lookup = (rows: PiIdentity[]) => async (pane: string) => {
    const row = rows.find((item) => item.pane === pane);
    if (!row) throw new Error("offline");
    return row;
  };
  expect(
    await resolveOrcaIdentity(checkout, expected, async () => inventory("a", "b"), lookup([a, b])),
  ).toEqual(a);
  const copy = { ...a, pane: "tab:copy" };
  await expect(
    resolveOrcaIdentity(
      checkout,
      expected,
      async () => inventory("a", "b", "copy"),
      lookup([a, b, copy]),
    ),
  ).rejects.toThrow(/duplicated/);
  await expect(
    resolveOrcaIdentity(checkout, expected, async () => inventory("a", "copy"), lookup([a])),
  ).rejects.toThrow(/did not provide/);
  await expect(
    resolveOrcaIdentity(checkout, expected, async () => inventory("copy"), lookup([copy])),
  ).rejects.toThrow(/replaced/);
  await expect(
    resolveOrcaIdentity(
      checkout,
      expected,
      async () => inventory("a", "b"),
      lookup([a, { ...b, file: a.file }]),
    ),
  ).rejects.toThrow(/duplicated/);
});

test("stale, incomplete, and changing inventory cannot authorize a worker", async () => {
  let calls = 0;
  await expect(
    resolveOrcaIdentity(
      checkout,
      expected,
      async () => (++calls === 1 ? inventory("a") : inventory("a", "b")),
      async () => a,
    ),
  ).rejects.toThrow(/changed/);
  await expect(
    resolveOrcaIdentity(
      checkout,
      expected,
      async () => ({ ...inventory("a"), truncated: true }),
      async () => a,
    ),
  ).rejects.toThrow(/Incomplete/);
  await expect(
    resolveOrcaIdentity(
      checkout,
      expected,
      async () => inventory("a"),
      async () => ({ ...a, cwd: "/other" }),
    ),
  ).rejects.toThrow(/differs/);
  await expect(
    resolveOrcaIdentity(
      checkout,
      expected,
      async () => inventory("a"),
      async () => ({ ...a, id: "replacement" }),
    ),
  ).rejects.toThrow(/replaced/);
  const unknown = inventory("a");
  delete unknown.terminals[0]!.agentIdentity;
  await expect(
    resolveOrcaIdentity(
      checkout,
      expected,
      async () => unknown,
      async () => a,
    ),
  ).rejects.toThrow(/unverified/);
});
