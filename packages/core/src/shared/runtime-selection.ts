// An adapter can support local jobs without proving managed delivery or review.
export const capabilities = {
  paseo: { delivery: true, local: true, job: true },
  herdr: { delivery: true, local: true, job: true },
  orca: { delivery: true, local: true, job: true },
} as const;

export type RuntimeName = keyof typeof capabilities;
export class IncompatibleRuntime extends Error {}

export function runtimeName(value: unknown): RuntimeName {
  if (typeof value !== "string" || !Object.hasOwn(capabilities, value))
    throw new IncompatibleRuntime("Unknown runtime. Choose paseo, herdr or orca.");
  return value as RuntimeName;
}

export function selectRuntime(value: unknown, purpose: keyof typeof capabilities.paseo) {
  const name = runtimeName(value);
  if (!capabilities[name][purpose])
    throw new IncompatibleRuntime(`${name} does not support ${purpose}.`);
  return name;
}

// An omitted field in an existing managed pin always denotes the original Paseo route.
export function deliveryRuntime(value: unknown = "paseo") {
  const name = runtimeName(value);
  if (name === "herdr")
    throw new IncompatibleRuntime("Herdr supports local Pi jobs and local delivery. PR delivery requires Paseo.");
  if (name === "orca")
    throw new IncompatibleRuntime("Orca supports local Pi work. PR delivery requires Paseo.");
  return name;
}

// Runtime support and the task's authorized output must agree.
export function checkTarget(purpose: "delivery" | "local", target: unknown) {
  if (target !== undefined && target !== (purpose === "local" ? "local" : "pr"))
    throw new IncompatibleRuntime("The delivery target conflicts with the requested operation.");
}
