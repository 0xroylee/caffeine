import { isAbsolute } from "node:path";
import { orcaSlot, Refused } from "@caffeine/core/jobs/runtime";
import type { PiRuntimeAdapter } from "./adapter.ts";

export const deliveryHosts: Record<"paseo" | "herdr" | "orca", Omit<PiRuntimeAdapter["delivery"], "readReply">> = {
  paseo: {
    title: "Local Paseo delivery",
    fixedTarget: false,
    observationRefusal: "stop",
    review: { mode: "concurrent" },
  },
  herdr: {
    title: "Local Herdr delivery",
    panePattern: /^w[1-9]\d*:p[1-9]\d*$/,
    fixedTarget: true,
    observationRefusal: "record",
    review: { mode: "concurrent" },
  },
  orca: {
    title: "Local Orca delivery",
    panePattern: orcaSlot,
    fixedTarget: false,
    observationRefusal: "stop",
    // Each start inventories the entire checkout. Only one launch may change it at a time.
    review: {
      mode: "exclusive",
      reason: "Orca reserves the dedicated profile for required reviewers.",
    },
    defaultPanes: (id) => ({ implementer: "build-" + id, reviewer: "review-" + id }),
    defaultChecksFile({ orcaChecksFile }) {
      if (typeof orcaChecksFile !== "string" || !isAbsolute(orcaChecksFile))
        throw new Refused("Set backends.orca.checksFile to an absolute path in workers.yaml or pass --checks FILE.");
      return orcaChecksFile;
    },
  },
};

export function reviewPolicy(backend: keyof typeof deliveryHosts, native: boolean): PiRuntimeAdapter["delivery"]["review"] {
  const policy = deliveryHosts[backend].review;
  return native && policy.mode !== "exclusive"
    ? { mode: "exclusive", reason: "Native Claude Code and Codex delivery reserves its slots for required reviewers." }
    : policy;
}
