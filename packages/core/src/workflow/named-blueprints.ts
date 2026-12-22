import { createHash } from "node:crypto";
import { lstatSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { roleIds, resolveRoutes, validateOverride, type RoleId, type RouteLayer, type RouteSettings } from "../routes/resolve.ts";
import { hostPath } from "../shared/paths.ts";
import { runtimeName, type MachineDefault, type RuntimeName } from "../shared/runtime-selection.ts";
import { presets, type Preset } from "./presets.ts";

type Definition = Pick<RouteSettings, "routes"> & {
  extends: Preset;
  description?: string;
  runtime?: RuntimeName;
  target?: "local" | "pr";
  passPlanToBuilder?: boolean;
};
export type BlueprintDefinitions = Record<string, Definition>;
type Origin = "project" | "personal";
export type BlueprintPin = { name: string; origin: Origin; extends: Preset; sha256: string; passPlanToBuilder?: true };
export type NamedBlueprint = Definition & { pin: BlueprintPin };
type Personal = { entries: BlueprintDefinitions; repair?: { path: string; reason: string } };
const builtin = (name: unknown): name is Preset => presets.some(entry => entry.name === name);

function mapping(value: unknown, path: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error(`${path}: expected a mapping.`);
  return value as Record<string, unknown>;
}

export function parseNamedBlueprints(value: unknown, path: string): BlueprintDefinitions {
  return Object.fromEntries(Object.entries(mapping(value, path)).map(([name, value]) => {
    const where = `${path}.${name}`;
    if (builtin(name)) throw new Error(`${where}: reserved Blueprint name.`);
    if (!/^[a-z][a-z0-9-]{0,63}$/.test(name)) throw new Error(`${where}: invalid Blueprint name.`);
    const entry = mapping(value, where);
    for (const key of Object.keys(entry))
      if (!["extends", "description", "runtime", "target", "routes", "passPlanToBuilder"].includes(key))
        throw new Error(`${where}: unknown field ${key}.`);
    if (!builtin(entry.extends)) throw new Error(`${where}.extends: choose delivery, review or triage.`);
    if (entry.passPlanToBuilder !== undefined &&
        (typeof entry.passPlanToBuilder !== "boolean" || entry.extends !== "delivery"))
      throw new Error(`${where}.passPlanToBuilder: expected a boolean on a delivery Blueprint.`);
    if (entry.description !== undefined && (typeof entry.description !== "string" || !entry.description.trim()))
      throw new Error(`${where}.description: expected non-empty text.`);
    if (entry.target !== undefined && entry.target !== "local" && entry.target !== "pr")
      throw new Error(`${where}.target: choose local or pr.`);
    let routes: RouteLayer | undefined;
    if (entry.routes !== undefined) {
      routes = {};
      for (const [role, override] of Object.entries(mapping(entry.routes, where + ".routes"))) {
        if (!roleIds.includes(role as RoleId) || role === "grill")
          throw new Error(`${where}.routes.${role}: unknown Blueprint role.`);
        validateOverride(override, `${where}.routes.${role}`, true, true);
        routes[role as RoleId] = override;
      }
      try {
        resolveRoutes({ blueprint: routes });
      } catch (error) {
        throw new Error(`${where}: ${(error as Error).message}`);
      }
    }
    let runtime: RuntimeName | undefined;
    if (entry.runtime !== undefined) {
      try {
        runtime = runtimeName(entry.runtime);
      } catch (error) {
        throw new Error(`${where}.runtime: ${(error as Error).message}`);
      }
    }
    return [name, {
      extends: entry.extends,
      ...(entry.passPlanToBuilder ? { passPlanToBuilder: true } : {}),
      ...(entry.description === undefined ? {} : { description: entry.description }),
      ...(runtime === undefined ? {} : { runtime }),
      ...(entry.target === undefined ? {} : { target: entry.target }),
      ...(routes === undefined ? {} : { routes }),
    }];
  }));
}

export function readPersonalBlueprints(
  yaml: (text: string, path: string) => Record<string, unknown>,
  env = process.env,
): Personal {
  const parent = env.XDG_CONFIG_HOME || join(env.HOME || homedir(), ".config");
  let path = join(parent, "caffeine", "blueprints.yaml");
  try {
    path = hostPath(parent, "blueprints.yaml");
    const stat = lstatSync(path, { throwIfNoEntry: false });
    if (!stat) return { entries: {} };
    if (!stat.isFile()) throw new Error("Expected a regular file.");
    const data = yaml(new TextDecoder("utf-8", { fatal: true }).decode(readFileSync(path)), path);
    if (data.schemaVersion !== 1 || Object.keys(data).some(key => !["schemaVersion", "blueprints"].includes(key)))
      throw new Error("Expected schemaVersion 1 and blueprints.");
    return { entries: parseNamedBlueprints(data.blueprints, path + " blueprints") };
  } catch (error) {
    return { entries: {}, repair: { path, reason: (error as Error).message } };
  }
}

export function selectBlueprint(name: string, project: BlueprintDefinitions, personal: Personal) {
  if (builtin(name)) return { preset: name };
  const [first, rest, extra] = name.split(":");
  const key = rest ?? first!;
  const origin = rest === undefined ? undefined : first;
  if (extra !== undefined || (origin !== undefined && origin !== "project" && origin !== "personal"))
    throw new Error(`Unknown blueprint: ${name}`);
  const fromProject = origin !== "personal" && Object.hasOwn(project, key) ? project[key] : undefined;
  const fromPersonal = origin !== "project" && Object.hasOwn(personal.entries, key) ? personal.entries[key] : undefined;
  if (fromProject && fromPersonal)
    throw new Error(`Ambiguous Blueprint ${name}. Use project:${key} or personal:${key}.`);
  const definition = fromProject ?? fromPersonal;
  if (!definition) {
    if (origin === "personal" && personal.repair)
      throw new Error(`Personal Blueprints need repair at ${personal.repair.path}: ${personal.repair.reason}`);
    throw new Error(`Unknown blueprint: ${name}`);
  }
  const named: NamedBlueprint = {
    ...definition,
    pin: {
      name: key,
      ...(definition.passPlanToBuilder ? { passPlanToBuilder: true } : {}),
      origin: fromProject ? "project" : "personal",
      extends: definition.extends,
      sha256: createHash("sha256").update(JSON.stringify(definition)).digest("hex"),
    },
  };
  return { preset: definition.extends, named };
}

export function effectiveRuntime(input: {
  pin?: { runtime?: RuntimeName };
  explicit?: RuntimeName | undefined;
  blueprint?: RuntimeName | undefined;
  repo?: RuntimeName | undefined;
  linked?: MachineDefault | undefined;
}) {
  if (input.pin) return { name: input.pin.runtime ?? "paseo", source: "pin" } as const;
  if (input.explicit !== undefined) return { name: input.explicit, source: "explicit" } as const;
  if (input.blueprint !== undefined) return { name: input.blueprint, source: "blueprint" } as const;
  if (input.repo !== undefined) return { name: input.repo, source: "repo" } as const;
  const linked = input.linked?.();
  if (typeof linked === "string") return { name: linked, source: "linked" } as const;
  return linked ?? { name: "paseo", source: "legacy" } as const;
}
