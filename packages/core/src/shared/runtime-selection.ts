// An adapter can support local jobs without proving managed delivery or review.
export const capabilities = {
  paseo: { delivery: true, local: true, job: true, coordinator: true },
  herdr: { delivery: true, local: true, job: true, coordinator: false },
  orca: { delivery: true, local: true, job: true, coordinator: false },
} as const;

export type RuntimeName = keyof typeof capabilities;
export type MachineChoice = RuntimeName | { name: RuntimeName; source: "installed" } | undefined;
export type MachineDefault = () => MachineChoice;
export class IncompatibleRuntime extends Error {}

export function machineRuntime(linked: () => RuntimeName | undefined, installed: () => RuntimeName[]): Exclude<MachineChoice, undefined> {
  const choice = linked();
  if (choice !== undefined) return choice;
  const names = installed();
  if (names.length === 1) return { name: names[0]!, source: "installed" };
  if (names.length === 0)
    throw new IncompatibleRuntime("No runtime is selected and none of paseo, herdr or orca is installed.");
  throw new IncompatibleRuntime(`No runtime is selected. Installed: ${names.join(", ")}. Run caffeine runtime link NAME.`);
}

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
  if (!capabilities[name].coordinator)
    throw new IncompatibleRuntime(name === "herdr"
      ? "Herdr supports local Pi jobs and local delivery. PR delivery requires Paseo."
      : "Orca supports local Pi work. PR delivery requires Paseo.");
  return name;
}

// Runtime support and the task's authorized output must agree.
export function checkTarget(purpose: "delivery" | "local", target: unknown) {
  if (target !== undefined && target !== (purpose === "local" ? "local" : "pr"))
    throw new IncompatibleRuntime("The delivery target conflicts with the requested operation.");
}
