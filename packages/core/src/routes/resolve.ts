import defaults from "../../../../skills/intake-task/references/routes.default.json" with {
  type: "json",
};

export const roleIds = [
  "coordinator-short",
  "coordinator-long",
  "plan",
  "plan-specialist",
  "build",
  "build-mechanical",
  "review",
  "grill",
] as const;
export type RoleId = (typeof roleIds)[number];
export type Effort = "low" | "medium" | "high" | "xhigh" | "max" | "none";
export type Route = {
  provider: string;
  model: string;
  effort: Effort;
  mode?: string;
  fast?: boolean;
};
export type RouteSource = "default" | "host" | "repo" | "blueprint" | "brief" | "explicit" | "legacy";
export type ResolvedRoute = {
  route: Route;
  candidates?: Candidate[];
  effortDowngrade?: boolean;
  billingBaseline?: Candidate["billing"];
  namedBlueprint?: true;
  sources: {
    provider: RouteSource;
    model: RouteSource;
    effort: RouteSource;
    mode?: RouteSource;
    fast?: RouteSource;
  };
};
export type RouteOverride = Partial<Route> & { fallback?: (Partial<Route> & Pick<Route, "provider" | "model">)[]; effortDowngrade?: boolean };
export const workerRoles: readonly RoleId[] = ["plan", "plan-specialist", "build", "build-mechanical", "review"];
export type Candidate = { route: Route; billing: "subscription" | "api"; warning?: string };
export function billingFor(route: Route): Candidate["billing"] {
  const map = defaults.billing.subscription as Record<string, string[]>;
  return Object.hasOwn(map, route.provider) && map[route.provider]!.some((pattern) =>
    pattern.endsWith("*") ? route.model.startsWith(pattern.slice(0, -1)) : route.model === pattern
  ) ? "subscription" : "api";
}
export type RouteLayer = Partial<Record<RoleId, RouteOverride>>;
// The route settings shared by a repository config and a task brief. This is the only owner.
export type RouteSettings = {
  models?: Record<string, { model?: string; effort?: string }>;
  routes?: RouteLayer;
};
export type RouteLayers = {
  host?: RouteLayer | undefined;
  explicit?: RouteLayer | undefined;
  repo?: RouteSettings;
  blueprint?: RouteLayer | undefined;
  brief?: RouteSettings;
};
type Defaults = { schemaVersion: number; roles: Record<RoleId, { label: string; route: Route }> };
const efforts: readonly string[] = ["low", "medium", "high", "xhigh", "max", "none"];
export function isCoordinatorEffort(value: string): boolean {
  return value !== "none" && efforts.includes(value);
}
function isEffort(value: string): value is Effort {
  return efforts.includes(value);
}
export function validateOverride(
  value: unknown,
  where: string,
  paired = true,
  allowSettings = false,
): asserts value is RouteOverride {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error(`${where} must be an object.`);
  const v = value as Record<string, unknown>;
  if (!Object.keys(v).length) throw new Error(`${where} is empty.`);
  for (const key of Object.keys(v))
    if (!["provider", "model", "effort", "mode", "fast", ...(allowSettings ? ["fallback", "effortDowngrade"] : [])].includes(key))
      throw new Error(`Unknown field ${where}.${key}.`);
  if (paired && (v.provider === undefined) !== (v.model === undefined))
    throw new Error(`${where}: set provider and model together`);
  for (const key of ["provider", "model", "mode"])
    if (
      v[key] !== undefined &&
      (typeof v[key] !== "string" ||
        !(v[key] as string).trim() ||
        v[key] !== (v[key] as string).trim())
    )
      throw new Error(`Invalid ${where}.${key}.`);
  if (v.effort !== undefined && (typeof v.effort !== "string" || !efforts.includes(v.effort)))
    throw new Error(`Invalid ${where}.effort.`);
  if (v.fallback !== undefined) {
    if (!Array.isArray(v.fallback)) throw new Error(`Invalid ${where}.fallback.`);
    for (const [i, entry] of v.fallback.entries()) {
      validateOverride(entry, `${where}.fallback[${i}]`);
      if (!entry.provider || !entry.model) throw new Error(`Missing provider or model in ${where}.fallback[${i}].`);
    }
  }
  if (v.effortDowngrade !== undefined && typeof v.effortDowngrade !== "boolean") throw new Error(`Invalid ${where}.effortDowngrade.`);
  if (v.fast !== undefined && typeof v.fast !== "boolean")
    throw new Error(`Invalid ${where}.fast.`);
}
export function validateDefaults(value: unknown): asserts value is Defaults {
  if (
    !value ||
    typeof value !== "object" ||
    !("roles" in value) ||
    !value.roles ||
    typeof value.roles !== "object"
  )
    throw new Error("Invalid route defaults: expected roles.");
  const roles = value.roles as Record<string, { route?: unknown }>;
  for (const id of roleIds) {
    const route = roles[id]?.route;
    try {
      validateOverride(route, id);
    } catch {
      throw new Error(
        `Invalid route defaults for ${id}: expected provider, model and valid effort.`,
      );
    }
    if (!route.provider || !route.model || !route.effort)
      throw new Error(
        `Invalid route defaults for ${id}: expected provider, model and valid effort.`,
      );
  }
}
validateDefaults(defaults);
const validatedDefaults: Defaults = defaults;
export function resolveRoutes(layers: RouteLayers = {}): Record<RoleId, ResolvedRoute> {
  const result = {} as Record<RoleId, ResolvedRoute>;
  for (const id of roleIds) {
    const route = { ...validatedDefaults.roles[id].route };
    let fallback: RouteOverride["fallback"];
    let effortDowngrade: boolean | undefined;
    const sources: ResolvedRoute["sources"] = {
      provider: "default",
      model: "default",
      effort: "default",
    };
    if (route.mode !== undefined) sources.mode = "default";
    if (route.fast !== undefined) sources.fast = "default";
    for (const source of ["host", "repo", "blueprint", "brief", "explicit"] as const) {
      const layer = layers[source];
      const legacyRole = id.startsWith("coordinator-") ? "coordinator" : id;
      const legacy =
        source === "host" || source === "blueprint" || source === "explicit"
          ? undefined
          : (layer as RouteLayers["repo"])?.models?.[legacyRole];
      const override =
        source === "host" || source === "blueprint" || source === "explicit"
          ? (layer as RouteLayer | undefined)?.[id]
          : (layer as RouteLayers["repo"])?.routes?.[id];
      if (legacy && ["coordinator", "plan", "build", "review"].includes(legacyRole)) {
        validateOverride(legacy, `${source}.models.${legacyRole}`, false);
        if (legacy.model !== undefined) {
          route.model = legacy.model;
          sources.model = source;
        }
        if (legacy.effort !== undefined && id.startsWith("coordinator-") && !isCoordinatorEffort(legacy.effort))
          throw new Error("The coordinator requires an effort other than none (#74).");
        if (legacy.effort !== undefined) {
          if (!isEffort(legacy.effort))
            throw new Error(`Invalid ${source}.models.${legacyRole}.effort.`);
          route.effort = legacy.effort;
          sources.effort = source;
        }
      }
      if (!override) continue;
      if (id === "grill" && source !== "explicit")
        throw new Error(`grill is not a ${source} setting.`);
      validateOverride(override, `routes.${id}`, source !== "explicit", true);
      if (!workerRoles.includes(id) && (override.fallback !== undefined || override.effortDowngrade !== undefined)) throw new Error(`Fallback settings are not allowed for ${id}.`);
      if (override.fallback !== undefined) fallback = override.fallback;
      if (override.effortDowngrade !== undefined) effortDowngrade = override.effortDowngrade;
      if (
        id.startsWith("coordinator-") &&
        override.provider !== undefined &&
        override.provider !== "claude"
      )
        throw new Error("The coordinator stays on Claude (#74).");
      if (id.startsWith("coordinator-") && override.mode !== undefined && override.mode !== "auto")
        throw new Error("The coordinator requires auto mode (#74).");
      if (id.startsWith("coordinator-") && override.effort !== undefined && !isCoordinatorEffort(override.effort))
        throw new Error("The coordinator requires an effort other than none (#74).");
      if (id.startsWith("coordinator-") && override.fast !== undefined)
        throw new Error("The coordinator does not support a fast setting (#74).");
      if (id === "grill" && override.provider !== undefined && override.provider !== "pi")
        throw new Error("The grill requires the Pi provider.");
      if (override.provider !== undefined && override.provider !== route.provider) {
        delete route.mode;
        delete route.fast;
        delete sources.mode;
        delete sources.fast;
      }
      if (override.provider !== undefined) {
        route.provider = override.provider;
        sources.provider = source;
      }
      if (override.model !== undefined) {
        route.model = override.model;
        sources.model = source;
      }
      if (override.effort !== undefined) {
        route.effort = override.effort;
        sources.effort = source;
      }
      if (override.mode !== undefined) {
        route.mode = override.mode;
        sources.mode = source;
      }
      if (override.fast !== undefined) {
        route.fast = override.fast;
        sources.fast = source;
      }
    }
    result[id] = { route, sources, ...(fallback !== undefined ? { candidates: [{route, billing: billingFor(route)}, ...fallback.map((entry) => { const candidate: Route = { ...entry, effort: entry.effort ?? route.effort }; return { route: candidate, billing: billingFor(candidate) }; })] } : {}), ...(effortDowngrade !== undefined ? { effortDowngrade } : {}) };
  }
  return result;
}

// Paseo's fast-mode evidence is available only for Codex routes.
export function normalSpeed(route: Route): { route: Route; warning?: string } {
  if (route.provider === "codex" || route.fast === undefined) return { route };
  const { fast, ...effective } = route;
  return {
    route: effective,
    ...(fast ? { warning: `${route.provider} does not support fast mode. Using normal speed.` } : {}),
  };
}
