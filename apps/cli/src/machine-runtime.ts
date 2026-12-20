import { spawnSync } from "node:child_process";
import { linkedRuntime } from "@caffeine/core/host/settings";
import { capabilities, machineRuntime, type RuntimeName } from "@caffeine/core/shared/runtime-selection";

export const names = Object.keys(capabilities) as RuntimeName[];

export function detect(runtime: RuntimeName) {
  const options = { encoding: "utf8", timeout: 1000, killSignal: "SIGKILL", maxBuffer: 8192 } as const;
  const found = spawnSync("/bin/sh", ["-c", 'command -v "$1"', "caffeine", runtime], options);
  const binary = found.stdout?.trim();
  if (found.status !== 0 || !binary)
    return { detected: false, reason: `${runtime} was not found on PATH.` } as const;
  const version = spawnSync(binary, ["--version"], options);
  const output = (version.stdout?.trim() || version.stderr?.trim())?.split("\n")[0];
  return version.status === 0 && output
    ? { detected: true, version: output } as const
    : { detected: false, reason: `${runtime} --version did not return a version.` } as const;
}

export function installedRuntimes() {
  return names.filter(name => detect(name).detected);
}

export const machine = () => machineRuntime(linkedRuntime, installedRuntimes);

export function machineName() {
  const choice = machine();
  return typeof choice === "string" ? choice : choice.name;
}
