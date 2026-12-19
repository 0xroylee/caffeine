import { createHash } from "node:crypto";
import { lstatSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { recovery, type Workflow } from "../workflow/engine.ts";
import { Refused } from "./runtime.ts";

type Budget = { round: number; attempts?: number; nativeReviewRetries?: number; maxAttempts?: number; workflow?: Workflow };
type LocalDelivery = Budget & {
  id: string; run: string; repo: string; nativeProfiles?: unknown; phase: string;
  result?: { verdict: string }; nativeRecoveryExhausted?: true; tree?: string; plan?: unknown;
};

// Review-only retries spend budget without opening a new evidence folder.
export const usedAttempts = (s: Budget) => (s.attempts ?? s.round) + (s.nativeReviewRetries ?? 0);

export function correctionLimit(s: Budget) {
  if (s.workflow && recovery(s.workflow).reviewRoundsRemaining === 0)
    return "Review round limit reached. Preserve the frozen evidence.";
  if (usedAttempts(s) >= (s.maxAttempts ?? (s.workflow ? 20 : 3)))
    return "Local attempt budget exhausted. Keep the evidence and report remaining blockers.";
}

export function nativeDeliveryEnded(s: LocalDelivery) {
  if (!s.nativeProfiles || s.phase !== "finished" || !s.result) return false;
  if (s.result.verdict === "PASS" || s.nativeRecoveryExhausted) return true;
  if (s.result.verdict === "NEEDS_CHANGES") return !s.tree || !!correctionLimit(s);
  return !s.plan;
}

export function localDeliveryPath(state: string, run: string) {
  return join(state, "delivery-" + createHash("sha256").update(run).digest("hex") + ".sqlite");
}

export function localDeliveryEnded(state: string, checkout: string, delivery: { id: string; run: string }) {
  const file = localDeliveryPath(state, delivery.run);
  // Hosted advisory keeps its own receipts and has no local delivery database.
  const record = lstatSync(file, { throwIfNoEntry: false });
  if (!record) return false;
  if (!record.isFile()) throw new Refused("Invalid local delivery record.");
  const db = new DatabaseSync(file, { readOnly: true, timeout: 1000 });
  try {
    const raw = db.prepare("SELECT data FROM delivery").get()?.data;
    if (typeof raw !== "string") throw new Refused("Missing local delivery record.");
    const s: LocalDelivery = JSON.parse(raw);
    if (s.id !== delivery.id || s.run !== delivery.run || s.repo !== checkout)
      throw new Refused("The local delivery record does not match the worker.");
    return nativeDeliveryEnded(s);
  } finally {
    db.close();
  }
}
