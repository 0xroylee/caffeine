import type { RuntimeAdapter, workerSettings } from "@caffeine/core/jobs/runtime";
import type { HarnessAdapter } from "./pi-harness.ts";

// Local Pi hosts have stronger constraints than the general job interface.
// Only the resolved assignments and runtime profile belong in saved state.
export type PiRuntimeAdapter = RuntimeAdapter & {
  readonly delivery: {
    title: string;
    panePattern?: RegExp;
    fixedTarget: boolean;
    observationRefusal: "record" | "stop";
    review: { mode: "concurrent" } | { mode: "exclusive"; reason: string };
    defaultPanes?(id: string): { implementer: string; reviewer: string };
    defaultChecksFile?(host: ReturnType<typeof workerSettings>): string;
    readReply: HarnessAdapter["deliveryReply"];
  };
};
