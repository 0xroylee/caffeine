import { createHash } from "node:crypto";
import { saveSample, type Sample } from "./store.ts";

// Hash all source identities before persistence; no checkout paths or task text enter the store.
export function recordDelivery(input: {
  identity: string;
  runtime: Sample["runtime"];
  category: "run" | "checkpoint";
  status: Sample["status"];
  revision?: number;
  complexity?: string;
  effort?: string;
  retries: number;
  defects?: number;
  durationMs?: number;
  model?: string;
  provider?: string;
  freshTokens?: number;
  cacheRead?: number;
}) {
  const id = createHash("sha256")
    .update(JSON.stringify([input.runtime, input.category, input.identity]))
    .digest("hex");
  try {
    saveSample({
      version: 1,
      id,
      at: new Date().toISOString(),
      source: "delivery",
      runtime: input.runtime,
      category: input.category,
      role: "build",
      model: input.model ?? "unknown",
      provider: input.provider ?? "unknown",
      complexity: input.complexity ?? "unknown",
      ...(input.effort ? { effort: input.effort } : {}),
      ...(input.revision !== undefined ? { revision: input.revision } : {}),
      status: input.status,
      retries: input.retries,
      ...(input.status !== "pending"
        ? { firstPass: input.retries === 0 && input.status === "passed" }
        : {}),
      ...(input.defects === undefined ? {} : { defects: input.defects }),
      ...(input.durationMs === undefined ? {} : { durationMs: input.durationMs }),
      ...(input.freshTokens === undefined ? {} : { freshTokens: input.freshTokens }),
      ...(input.cacheRead === undefined ? {} : { cacheRead: input.cacheRead }),
    });
  } catch {
    /* Telemetry never blocks the delivery. */
  }
}
