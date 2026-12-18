import { Refused } from "@caffeine/core/jobs/runtime";

// This is an inventory check, not a transport or an authorization to send.
// The caller must obtain each identity directly from its Pi process.
export type OrcaTerminal = {
  tabId: string;
  leafId: string;
  connected: boolean;
  executionHostId?: string;
  worktreePath?: string;
  agentIdentity?: string;
};
export type OrcaInventory = {
  truncated: boolean;
  hostScope: { hostIds: readonly string[]; omittedHostIds: readonly string[] };
  terminals: readonly OrcaTerminal[];
};
export type PiIdentity = { pane: string; cwd: string; id: string; file: string };

export function inventoryPanes(inventory: OrcaInventory, checkout: string) {
  if (
    inventory.truncated ||
    inventory.hostScope.hostIds.length !== 1 ||
    inventory.hostScope.hostIds[0] !== "local" ||
    inventory.hostScope.omittedHostIds.length
  )
    throw new Refused("Incomplete Orca terminal inventory.");
  // The experiment covered a dedicated checkout containing only local Pi
  // terminals. An unknown terminal cannot be ruled out as an unreported copy.
  const rows = inventory.terminals;
  if (
    rows.some(
      (t) =>
        !t.connected ||
        t.executionHostId !== "local" ||
        t.worktreePath !== checkout ||
        t.agentIdentity !== "pi",
    )
  )
    throw new Refused("Orca inventory contains an unverified terminal.");
  const keys = rows.map((t) => `${t.tabId}:${t.leafId}`);
  if (
    keys.some((key) => key.startsWith(":") || key.endsWith(":")) ||
    new Set(keys).size !== keys.length
  )
    throw new Refused("Ambiguous Orca terminal inventory.");
  return keys.sort();
}

export async function resolveOrcaIdentity(
  checkout: string,
  expected: { pane: string; id: string; file: string },
  inventory: () => Promise<OrcaInventory>,
  identify: (pane: string) => Promise<PiIdentity>,
) {
  const before = inventoryPanes(await inventory(), checkout);
  const identities: PiIdentity[] = [];
  for (const pane of before) {
    let identity: PiIdentity;
    try {
      identity = await identify(pane);
    } catch {
      throw new Refused("A Pi terminal did not provide identity evidence.");
    }
    if (identity.pane !== pane || identity.cwd !== checkout || !identity.id || !identity.file)
      throw new Refused("Pi identity differs from the Orca terminal.");
    identities.push(identity);
  }
  const after = inventoryPanes(await inventory(), checkout);
  if (JSON.stringify(before) !== JSON.stringify(after))
    throw new Refused("Orca terminal inventory changed during identification.");
  if (
    new Set(identities.map((identity) => identity.id)).size !== identities.length ||
    new Set(identities.map((identity) => identity.file)).size !== identities.length
  )
    throw new Refused("Pi session is duplicated in the Orca inventory.");
  const matches = identities.filter(
    (identity) => identity.id === expected.id || identity.file === expected.file,
  );
  if (
    matches.length !== 1 ||
    matches[0]?.pane !== expected.pane ||
    matches[0].id !== expected.id ||
    matches[0].file !== expected.file
  )
    throw new Refused("Pi session is missing, replaced or duplicated.");
  return matches[0];
}
