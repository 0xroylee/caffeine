import { loadHostRoutes } from "@caffeine/core/routes/host";
import { Refused, workerSettings, type PaseoProfile, type PiProfile } from "@caffeine/core/jobs/runtime";
import { deliveryRuntime, runtimeName } from "@caffeine/core/shared/runtime-selection";
import type { ResolvedRoute, Route } from "@caffeine/core/routes/resolve";
import { billingFor, resolveRoutes, workerRoles } from "@caffeine/core/routes/resolve";
import { pick, previewPick, type RouteEvaluator } from "@caffeine/core/routes/pick";
import { localPaseo } from "@caffeine/core/routes/catalog";
import type { RoleId } from "@caffeine/core/routes/resolve";
import { join } from "node:path";
import { runLegacy } from "@caffeine/core/intake-task/compat";
import { createTextOnce } from "@caffeine/core/shared/files";
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";

const efforts = ["low", "medium", "high", "xhigh", "max"] as const;

export function readRoutesPin(path: string, mode?: "check" | "verify") {
  const pin = JSON.parse(readFileSync(path, "utf8"));
  const routes = pin.routes as Record<RoleId, ResolvedRoute>;
  if (!routes || typeof routes !== "object" || Array.isArray(routes)) throw new Error("Invalid routes pin.");
  if (pin.nativePolicy !== undefined) {
    const host = runtimeName(pin.nativePolicy);
    if (host !== runtimeName(pin.runtime)) throw new Error("Invalid native routes pin.");
    if (mode) throw new Error(`Route ${mode} is unavailable for native pins. Inspect the run's native worker evidence.`);
    return { routes, evaluate: hostRouteEvaluator(host) };
  }
  deliveryRuntime(pin.runtime);
  return { routes };
}

export function paseoControllerRoutes(routes: Record<RoleId, ResolvedRoute>) {
  const pinned = { ...routes };
  for (const role of workerRoles) {
    const item = routes[role];
    if (!item.route.fast || item.sources.fast !== "default") continue;
    const route = { ...item.route, fast: false };
    const [, ...fallbacks] = item.candidates ?? [];
    pinned[role] = { ...item, route, candidates: [
      { route, billing: billingFor(route), warning: "Paseo jobs require standard speed. Using normal speed for the default route." },
      ...fallbacks,
    ] };
  }
  return pinned;
}

export function paseoJobRouteError({ provider, fast, mode, model }: Route, role: RoleId, controller = true) {
  if (provider === "antigravity") {
    if ((role !== "plan" && role !== "plan-specialist") || mode !== "plan" || model !== "gemini-4-neon")
      return "Paseo Antigravity jobs require a Gemini Neon planner in plan mode.";
  } else if (provider !== "claude" && provider !== "codex" && provider !== "pi")
    return "Paseo jobs require Claude, Codex, Pi or an Antigravity planner.";
  if (fast) return "Paseo job routes require standard speed. Remove fast: true.";
  if (provider === "pi") {
    if (controller && mode !== undefined) return "Paseo Pi jobs require the mode field to be omitted.";
  } else if (mode === "default") return "Paseo job routes require a concrete mode.";
}

export function paseoJobProfile(host: PaseoProfile, route: Route, role: RoleId, controller = false): PaseoProfile {
  const reason = paseoJobRouteError(route, role, controller);
  if (reason) throw new Refused(reason);
  const { model, effort } = route;
  const provider = route.provider as PaseoProfile["provider"];
  const mode = provider === "pi" ? undefined : route.mode ?? (provider === "codex" ? "auto-review" :
    provider === "claude" && (role === "plan" || role === "plan-specialist") ? "plan" : "auto");
  return {
    backend: "paseo", enabled: host.enabled, host: host.host, role, provider, model,
    ...(mode === undefined ? {} : { mode }),
    ...(effort === "none" ? {} : { thinking: effort }),
  };
}

export function profileForRole(role: RoleId, pin?: string, controllerHost?: PaseoProfile) {
  const host = controllerHost ?? workerSettings(undefined, "paseo").paseo;
  if (pin === undefined)
    return paseoJobProfile(host, resolveRoutes({ host: loadHostRoutes() })[role].route, role);
  const { routes, evaluate } = readRoutesPin(pin);
  if (evaluate) throw new Refused("Paseo job roles require a Paseo routes pin.");
  const selected = pick(pin, routes, { role }, localPaseo).roles[role];
  if (selected?.status !== "selected" || !selected.route)
    throw new Refused(selected?.status === "needs-approval"
      ? `Route ${role} candidate ${selected.candidate} needs approval. Use caffeine route pick --pin ${pin} --role ${role} --approve ${selected.candidate} --approval NOTE.`
      : selected?.reason ?? `No authorized route for ${role}. Use caffeine route pick to inspect the pin.`);
  return paseoJobProfile(host, selected.route, role, !!controllerHost);
}

export function hostRouteEvaluator(host: "herdr" | "orca" | "paseo"): RouteEvaluator {
  return (route, effortDowngrade) => {
    if (host === "paseo" && route.provider !== "claude")
      return { reason: "Hosted Paseo advisory uses Claude in plan mode." };
    try { return nativeRouteDecision({ route, effortDowngrade }); }
    catch (error) { return { reason: (error as Error).message }; }
  };
}

export function previewHostRoute(item: ResolvedRoute, host: "herdr" | "orca" | "paseo") {
  return previewPick(item, localPaseo, true, hostRouteEvaluator(host));
}

export function hostRoutePin(routes: Record<RoleId, ResolvedRoute>) {
  return Object.fromEntries(Object.entries(routes).map(([id, item]) => [id, {
    ...item, namedBlueprint: true,
    ...(billingFor(item.route) === "api" ? { billingBaseline: "subscription" } : {}),
  }])) as typeof routes;
}

export function hasNativeRunRequest(run: string) {
  return !!lstatSync(join(run, "native-request.json"), { throwIfNoEntry: false });
}

export function claimNativeRun(run: string, operation: "delivery" | "review" | "triage", requestHash: string) {
  const path = join(run, "native-request.json");
  const bytes = JSON.stringify({ operation, requestHash }) + "\n";
  try {
    mkdirSync(run, { mode: 0o700 });
    runLegacy(createTextOnce(path, bytes));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
  const marker = lstatSync(path, { throwIfNoEntry: false });
  if (realpathSync(run) !== run || !marker?.isFile() || marker.nlink !== 1 ||
      readFileSync(path, "utf8") !== bytes ||
      ["assignment.json", "hosted-advisory.json", "report.json", "paseo-state.json"].some(file =>
        lstatSync(join(run, file), { throwIfNoEntry: false })))
    throw new Refused("This run directory belongs to another assignment or contains existing evidence.");
}

export function persistHostRoutes(file: string, bytes: string) {
  if (!existsSync(file)) {
    try { writeFileSync(file, bytes, { flag: "wx", mode: 0o600 }); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
  }
  if (readFileSync(file, "utf8") !== bytes) throw new Refused("Pinned native routes changed.");
}

export function pickHostRoute(file: string, routes: Record<RoleId, ResolvedRoute>, role: RoleId, host: "herdr" | "orca" | "paseo") {
  const decision = pick(file, routes, { role }, localPaseo, hostRouteEvaluator(host));
  const result = decision.roles[role]!;
  if (result.status === "needs-approval")
    throw new Refused(`Route ${role} candidate ${result.candidate} needs approval. Use caffeine route pick --pin ${file} --role ${role} --approve ${result.candidate} --approval NOTE.`);
  if (result.status !== "selected" || !result.route)
    throw new Refused(previewHostRoute(routes[role], host).reason ?? `No authorized native route for ${role}.`);
  return result.route;
}

export function nativeRouteDecision(item: Pick<ResolvedRoute, "route" | "effortDowngrade">) {
  const { provider, model, effort, fast } = item.route;
  if (provider !== "claude" && provider !== "codex" && provider !== "pi")
    throw new Refused("Expected a Claude, Codex or Pi route.");
  if (provider === "pi" && (model.indexOf("/") <= 0 || model.endsWith("/")))
    throw new Refused("Pi routes require the native provider and model separated by /.");
  const supported = provider === "claude" ? efforts : provider === "codex" ? efforts.slice(0, 4) : (["none", ...efforts] as const);
  const requested = efforts.findIndex(level => level === effort);
  const effective = supported.find(level => level === effort) ??
    (item.effortDowngrade ? supported.filter(level => level !== "none" && efforts.indexOf(level) < requested).at(-1) : undefined);
  if (!effective) throw new Refused(`${provider} does not support native effort ${effort}.`);
  const route: Route = { provider, model, effort: effective, fast: false };
  return {
    route, harness: provider as "claude" | "codex" | "pi",
    warning: fast ? `${provider} native turns do not support fast mode. Using normal speed.` : undefined,
    downgrade: effective !== effort ? `${effort} -> ${effective}` : undefined,
  };
}

export function nativeRoute(host: PiProfile, item: ResolvedRoute) {
  const decision = nativeRouteDecision(item);
  const { provider, model, effort } = decision.route;
  let profile: PiProfile;
  if (provider === "pi") {
    const separator = model.indexOf("/");
    const thinking = effort === "none" ? "off" : effort;
    profile = { ...host, provider: model.slice(0, separator), model: model.slice(separator + 1),
      harness: "pi", effort, thinking, fast: false };
  } else profile = { ...host, provider, model, harness: decision.harness, effort, fast: false };
  return { ...decision, profile };
}
