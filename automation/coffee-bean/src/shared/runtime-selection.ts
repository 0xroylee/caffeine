// An adapter can support local jobs without proving managed delivery or review.
const capabilities = {
  paseo: { delivery: true, job: true },
  herdr: { delivery: false, job: true },
  orca: { delivery: false, job: false },
} as const;

export type RuntimeName = keyof typeof capabilities;
export class IncompatibleRuntime extends Error {}

export function runtimeName(value: unknown): RuntimeName {
  if (typeof value !== "string" || !Object.hasOwn(capabilities, value))
    throw new IncompatibleRuntime("Unknown runtime. Choose paseo, herdr or orca.");
  return value as RuntimeName;
}

export function selectRuntime(value: unknown, purpose: "delivery"): "paseo";
export function selectRuntime(value: unknown, purpose: "job"): "paseo" | "herdr";
export function selectRuntime(value: unknown, purpose: "delivery" | "job") {
  const name = runtimeName(value);
  if (!capabilities[name][purpose])
    throw new IncompatibleRuntime(
      name === "herdr"
        ? "Herdr supports local Pi jobs only. Managed delivery requires Paseo."
        : "Orca has no Coffee Bean adapter. Managed delivery requires Paseo. Local jobs support Paseo and Herdr.",
    );
  return name;
}

// An omitted field in an existing managed pin always denotes the original Paseo route.
export function deliveryRuntime(value: unknown = "paseo") {
  return selectRuntime(value, "delivery");
}
