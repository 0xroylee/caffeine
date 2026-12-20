import { IncompatibleRuntime, type RuntimeName } from "@caffeine/core/shared/runtime-selection";
import type { CoordinatorActions } from "@caffeine/core/intake-task/dispatch-once";
import { paseoCoordinator } from "@caffeine/runtimes/paseo-coordinator";

const hosts: Partial<Record<RuntimeName, CoordinatorActions>> = { paseo: paseoCoordinator };

export function coordinatorHost(runtime: RuntimeName): CoordinatorActions {
  const host = hosts[runtime];
  if (!host) throw new IncompatibleRuntime("No coordinator adapter for " + runtime + ".");
  return host;
}
