import { settingsRoots } from "../shared/paths.ts";
import { activeBlueprint, validateWorkerChanges } from "../upgrade/state.ts";
import { defaultBlueprint } from "../workflow/blueprint.ts";
import {selectAdaptive,validateRouting,type Workload,type Routing} from "../routes/adaptive.ts";
import { mergeWorkflowPolicy, parseWorkflowPolicy, type WorkflowPolicy } from "../workflow/policy.ts";
import { deliveryRuntime, IncompatibleRuntime, selectRuntime, type MachineDefault, type RuntimeName } from "../shared/runtime-selection.ts";
import { loadHostSnapshot } from "../routes/host.ts";
import { billingFor, normalSpeed } from "../routes/resolve.ts";
import type { ResolvedRoute, RoleId, RouteSettings } from "../routes/resolve.ts";
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { Data, Effect } from "effect";
import { execFileSync } from "node:child_process";
import { pinSync } from "../shared/files.ts";
import { exec } from "../shared/process.ts";
import { runLegacy } from "./compat.ts";
import { intakeSkillDir } from "./resources.ts";
import { readFactorySettings, resolveFactoryRoutes, yaml } from "./factory-settings.ts";

import { effectiveRuntime, readPersonalBlueprints, selectBlueprint, type NamedBlueprint } from "../workflow/named-blueprints.ts";

type Rule = {
  $ref?: string;
  const?: unknown;
  enum?: unknown[];
  type?: string;
  pattern?: string;
  items?: Rule;
  minProperties?: number;
  minimum?: number;
  maximum?: number;
  required?: string[];
  properties?: Record<string, Rule>;
};
type Schema = Rule & { $defs: Record<string, Rule>; properties: Record<string, Rule> };
type Settings = RouteSettings & { schemaVersion?: number; requiredChecks?: string[] };
export type ReviewScope = {
  id: string;
  when: string;
  focus: string;
  mode: "required" | "advisory";
};
type ScopeOverride = {
  id: string;
  when?: string;
  focus?: string;
  mode?: ReviewScope["mode"] | "disabled";
};
export type Task = RouteSettings & { routing?: Routing; workload?: Workload; runtime?: RuntimeName; requiredChecks: string[]; reviewScopes?: ScopeOverride[]; workflowPolicy?: WorkflowPolicy };


function validate(value: unknown, rule: Rule, where: string, schema: Schema): void {
  if (rule.$ref?.startsWith("#/$defs/")) return validate(value, schema.$defs[rule.$ref.slice(8)]!, where, schema);
  if (Object.hasOwn(rule, "const") && value !== rule.const)
    throw new Error(`${where} must be ${rule.const}.`);
  if (rule.enum && !rule.enum.includes(value))
    throw new Error(`Invalid ${where}; expected ${rule.enum.join(", ")}.`);
  if (
    rule.type === "string" &&
    (typeof value !== "string" || !new RegExp(rule.pattern!, "u").test(value))
  ) {
    throw new Error(`Invalid identifier at ${where}.`);
  }
  if (rule.type === "integer" && (typeof value !== "number" || !Number.isInteger(value) || value < (rule.minimum ?? -Infinity) || value > (rule.maximum ?? Infinity))) throw new Error(`Invalid ${where}.`);
  if (rule.type === "boolean" && typeof value !== "boolean") throw new Error(`Invalid ${where}.`);
  if (rule.type === "array") {
    if (!Array.isArray(value) || new Set(value).size !== value.length) {
      throw new Error(`${where} must be a list of unique IDs.`);
    }
    value.forEach((item, index) => validate(item, rule.items!, `${where}[${index}]`, schema));
  }
  if (rule.type === "object") {
    if (!value || typeof value !== "object" || Array.isArray(value))
      throw new Error(`${where} must be an object.`);
    if (Object.keys(value).length < (rule.minProperties ?? 0))
      throw new Error(`${where} is empty.`);
    for (const key of rule.required ?? []) {
      if (!Object.hasOwn(value, key)) throw new Error(`Missing ${where}.${key}.`);
    }
    for (const [key, item] of Object.entries(value)) {
      if (!Object.hasOwn(rule.properties!, key)) throw new Error(`Unknown field ${where}.${key}.`);
      validate(item, rule.properties![key]!, `${where}.${key}`, schema);
    }
  }
}

export class ConfigInvalid extends Data.TaggedError("ConfigInvalid")<{
  message: string;
  cause: unknown;
}> {}
export class ConfigIO extends Data.TaggedError("ConfigIO")<{ message: string; cause: unknown }> {}
export class PinConflict extends Data.TaggedError("PinConflict")<{
  message: string;
  cause: unknown;
}> {}
const invalid = (cause: unknown) => new ConfigInvalid({ message: (cause as Error).message, cause });
const io = (cause: unknown) => new ConfigIO({ message: (cause as Error).message, cause });

// Preserve disabled IDs so automatic selection cannot silently restore them.
function mergeScopes(repo: ReviewScope[] = [], task: ScopeOverride[] = []) {
  const scopes = new Map<string, ScopeOverride>();
  for (const layer of [repo, task]) {
    const seen = new Set<string>();
    for (const scope of layer) {
      if (seen.has(scope.id)) throw new Error("Duplicate review scope: " + scope.id);
      seen.add(scope.id);
      const merged = { ...scopes.get(scope.id), ...scope };
      if (!scope.focus && !scope.when && !scope.mode)
        throw new Error("Empty review scope override: " + scope.id);
      // Automatic scopes are chosen after intake. Pin only explicit overrides.
      if (scope.id === "correctness") merged.mode ??= "required";
      if (scope.id === "correctness" && merged.mode !== "required")
        throw new Error("Correctness must remain required.");
      scopes.set(scope.id, merged);
    }
  }
  return [...scopes.values()];
}

export function gitEnv() {
  const env: NodeJS.ProcessEnv = { ...process.env, GIT_NO_REPLACE_OBJECTS: "1" };
  for (const key of [
    "GIT_DIR",
    "GIT_WORK_TREE",
    "GIT_COMMON_DIR",
    "GIT_INDEX_FILE",
    "GIT_OBJECT_DIRECTORY",
    "GIT_ALTERNATE_OBJECT_DIRECTORIES",
  ])
    delete env[key];
  return env;
}
function git(repo: string, ...args: string[]) {
  if (args[0] === "cat-file" && args[1] === "blob") return Effect.try({
    try: () => new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(execFileSync("git", ["-C", repo, ...args], { env: gitEnv() })),
    catch: io,
  });
  return exec("git", ["-C", repo, ...args], { env: gitEnv() }).pipe(
    Effect.map((value) => value.trimEnd()),
    Effect.mapError((error) => io(error.cause ?? error)),
  );
}
const factoryAt = (repo: string, base: string, runGit = git) => Effect.gen(function* () {
  const tree = yield* runGit(repo, "ls-tree", "-r", "-t", "-z", base, "--", ...settingsRoots);
  const settings = yield* readFactorySettings(
    Effect.succeed(tree),
    (id, path) => runGit(repo, "cat-file", "blob", id).pipe(Effect.mapError(error => io(new Error(`${path}: ${(error as Error).message}`)))),
  ).pipe(Effect.mapError(error => invalid(error)));
  return { tree, settings };
});

export function repositoryPublication(repo: string, base: string) {
  return runLegacy(factoryAt(repo, base)).settings?.publication;
}

export function repositoryRuntime(repo: string, base: string) {
  return runLegacy(factoryAt(repo, base)).settings?.runtime;
}

export function blueprintCatalog(repo?: string, base?: string) {
  const project = repo && base ? runLegacy(factoryAt(repo, base)).settings?.blueprints : undefined;
  return { project: project ?? {}, personal: readPersonalBlueprints(yaml) };
}

export function chooseBlueprint(repo: string, base: string, name: string) {
  if (name === "delivery" || name === "review" || name === "triage")
    return selectBlueprint(name, {}, { entries: {} });
  const { project, personal } = blueprintCatalog(repo, base);
  return selectBlueprint(name, project, personal);
}

type LocalSelection = {
  linked?: MachineDefault | undefined;
  named?: NamedBlueprint | undefined;
  preview?: boolean;
  managed?: boolean;
  prHandoff?: boolean;
};
export function nativeDeliveryRoutes(routes: Partial<Record<RoleId, ResolvedRoute>>, strict = true, blueprint = defaultBlueprint) {
  const buildRole = Object.values(blueprint.stages).find(stage => stage.action === "build")?.worker as RoleId | undefined;
  const planRole = Object.values(blueprint.stages).find(stage => stage.action === "plan")?.worker as RoleId | undefined;
  const fixRole = Object.values(blueprint.stages).find(stage => stage.action === "fix")?.worker as RoleId | undefined;
  const build = routes[buildRole ?? "build"];
  const review = routes.review;
  const plan = planRole ? routes[planRole] : undefined;
  const fix = routes[fixRole === "build-mechanical" ? fixRole : "build-mechanical"];
  const explicit = (item: ResolvedRoute) => item.sources?.provider !== "default" || item.sources?.model !== "default";
  const supportedProvider = (provider: string) => ["claude", "codex", "pi"].includes(provider);
  const supported = (item: ResolvedRoute | undefined): item is ResolvedRoute =>
    !!item?.route && (supportedProvider(item.route.provider) ||
      !!item.candidates?.some(candidate => supportedProvider(candidate.route.provider)));
  const configured = [build, review, plan, fix].some(item => supported(item) && explicit(item));
  if (!configured) return undefined;
  const fixRoute = fix && explicit(fix) ? fix : undefined;
  if (supported(build) && supported(review) && (!planRole || supported(plan)) && (!fixRoute || supported(fixRoute)))
    return { implementer: build, reviewer: review, plan, fix: fixRoute, buildRole: buildRole ?? "build", planRole };
  if (strict) throw new Error("Use Claude, Codex or Pi for each selected local delivery role.");
  return undefined;
}

const resolveSettingsEffect = (repo: string, base: string, task: Task, runGit = git, local = false, useUpgrade = true, selection: LocalSelection = {}) =>
  Effect.gen(function* () {
    const schema = yield* Effect.try({
      try: () =>
        JSON.parse(
          readFileSync(join(intakeSkillDir(), "references/task-settings.schema.json"), "utf8"),
        ) as Schema,
      catch: io,
    });
    if (
      !/^[0-9a-f]{40}$/.test(base) ||
      (yield* runGit(repo, "cat-file", "-t", base)) !== "commit"
    ) {
      return yield* Effect.fail(invalid(new Error("Supply the full baseline commit SHA.")));
    }
    const { tree: factoryTree, settings: factorySettings } = yield* factoryAt(repo, base, runGit);
    const { named, linked, preview } = selection;
    const config: Settings = factorySettings ? { routes: factorySettings.routes, requiredChecks: factorySettings.requiredChecks } : {};
    yield* Effect.try({
      try: () =>
        validate(task, schema, "task", schema),
      catch: invalid,
    });
    yield* Effect.try({
      try: () => {
        if (config.routes || task.routes || named?.routes) resolveFactoryRoutes({ repo: config, blueprint: named?.routes, brief: task });
      },
      catch: invalid,
    });
    const workflowPolicy = yield* Effect.try({
      try: () => mergeWorkflowPolicy(
        named?.target
          ? mergeWorkflowPolicy(factorySettings?.workflowPolicy, { delivery: { target: named.target } })
          : factorySettings?.workflowPolicy,
        Object.hasOwn(task, "workflowPolicy") ? parseWorkflowPolicy(task.workflowPolicy, "task.workflowPolicy") : undefined,
      ),
      catch: invalid,
    });
    if (selection.prHandoff && (factorySettings?.workflowPolicy?.delivery?.target === "local" || named?.target === "local"))
      return yield* Effect.fail(invalid(new IncompatibleRuntime("A local-only delivery target cannot use the publish path.")));
    const choice = yield* Effect.try({
      try: () => effectiveRuntime({ explicit: task.runtime, blueprint: named?.runtime, repo: factorySettings?.runtime, linked }),
      catch: invalid,
    });
    if (!preview && !selection.prHandoff && choice.name !== "paseo" && workflowPolicy?.delivery?.target === "pr")
      return yield* Effect.fail(invalid(new Error("Herdr and Orca do not support a PR delivery target.")));
    if (!local && workflowPolicy?.delivery?.target === "local")
      return yield* Effect.fail(invalid(new Error("A local-only delivery target cannot use the publish path.")));
    const runtime = yield* Effect.try({
      try: () => local ? selectRuntime(choice.name, "local") : deliveryRuntime(choice.name),
      catch: invalid,
    });
    if (!preview && runtime !== "paseo" && [config.routes, named?.routes, task.routes, task.models].some(layer => Object.keys(layer ?? {}).length))
      yield* Effect.try({
        try: () => {
          const routes = resolveFactoryRoutes({ repo: config, blueprint: named?.routes, brief: task });
          if (!nativeDeliveryRoutes(routes, true, factorySettings?.blueprint ?? defaultBlueprint))
            throw new Error("Local Pi delivery uses the host Pi profile. Remove conflicting role overrides.");
        },
        catch: invalid,
      });
    const adaptive = yield* Effect.try({
      try:()=> selectAdaptive(task.routing===undefined?factorySettings?.routing:validateRouting(task.routing),task.workload,config,named?.routes ? {...task, routes: {...named.routes,...task.routes}} : task),
      catch:invalid,
    });
    if (!preview && adaptive && runtime!=="paseo") return yield* Effect.fail(invalid(new Error("Adaptive role profiles require Paseo. Use fixed routing with the approved Pi host profile.")));
    if(adaptive)config.routes={...config.routes,...adaptive.routes};
    const scopes = yield* Effect.try({
      try: () => mergeScopes(factorySettings?.reviewScopes, task.reviewScopes),
      catch: invalid,
    });
    const models = { ...config.models };
    for (const [role, settings] of Object.entries(task.models ?? {}))
      models[role] = { ...models[role], ...settings };
    const requiredChecks = [...new Set([...(config.requiredChecks ?? []), ...task.requiredChecks])];
    const blueprint = yield* Effect.try({ try: () => useUpgrade ? activeBlueprint(repo, factorySettings?.blueprint, requiredChecks) : factorySettings?.blueprint, catch: invalid });
    if (blueprint) yield* Effect.try({ try: () => validateWorkerChanges(factoryTree, factorySettings?.blueprint ?? defaultBlueprint, blueprint, runtime), catch: invalid });
    if (blueprint) for (const stage of Object.values(blueprint.stages)) {
      if (stage.action === "qa" && (!stage.check || !requiredChecks.includes(stage.check)))
        return yield* Effect.fail(invalid(new Error(`blueprint: QA check ${stage.check} is not in effective required checks.`)));
    }
    return { pin: {
      ...(factorySettings ? { schemaVersion: 2, baseline_commit: base, settings_tree: factorySettings.settingsTree } : { schemaVersion: 1, baseline_commit: base, config_blob: null }),
      ...(choice.source === "legacy" && !named ? {} : { runtime }),
      ...(named ? { blueprint_selection: named.pin } : {}),
      ...(factorySettings?.publication ? { publication: factorySettings.publication } : {}),
      ...(factorySettings?.reviewScopes || task.reviewScopes ? { review_scopes: scopes } : {}),
      required_checks: requiredChecks,
      ...(adaptive?{adaptive}:{}),
      ...(blueprint ? { blueprint } : {}),
      ...(workflowPolicy === undefined ? {} : { workflow_policy: workflowPolicy }),
      models,
    }, config, choice, named };

  });

export function resolveBaseLocalConfig(repo: string, base: string, task: Task) {
  return runLegacy(resolveSettingsEffect(repo, base, task, git, true, false)).pin;
}

// Explicit local mode never grants permission to enter the managed PR route.
export function resolveLocalConfig(repo: string, base: string, task: Task, runGit = git, linked?: MachineDefault) {
  return runLegacy(resolveSettingsEffect(repo, base, task, runGit, true, true, { linked })).pin;
}

export function resolveDeliveryCapability(repo: string, base: string, task: Task, linked?: MachineDefault) {
  // A runtime check resolves supported settings without creating a run or handing off publication.
  return runLegacy(resolveSettingsEffect(repo, base, task, git, true, true, { prHandoff: true, linked })).pin;
}

export const resolveConfigEffect = (repo: string, base: string, task: Task, runGit = git) =>
  resolveSettingsEffect(repo, base, task, runGit).pipe(Effect.map(({ pin }) => pin));

export const resolveConfigAsyncEffect = (repo: string, base: string, task: Task) =>
  resolveConfigEffect(repo, base, task);

export function resolveConfig(repo: string, base: string, task: Task) {
  return runLegacy(resolveConfigEffect(repo, base, task));
}

export const pinConfigEffect = (file: string, bytes: string, repo: string) =>
  Effect.scoped(
    Effect.gen(function* () {
      const parent = yield* Effect.try({
        try: () => realpathSync(dirname(resolve(file))),
        catch: io,
      });
      const dest = join(parent, basename(file));
      const rel = relative(repo, dest);
      if (rel !== ".." && !rel.startsWith(".." + sep)) {
        return yield* Effect.fail(
          invalid(new Error("Save the run snapshot outside the product checkout.")),
        );
      }
      const temp = yield* Effect.acquireRelease(
        Effect.try({ try: () => mkdtempSync(join(parent, ".caffeine-")), catch: io }),
        (path) => Effect.sync(() => rmSync(path, { recursive: true, force: true })),
      );
      const ready = join(temp, "snapshot");
      yield* Effect.try({ try: () => writeFileSync(ready, bytes, { mode: 0o600 }), catch: io });
      yield* pinSync(ready, dest, bytes).pipe(
        Effect.mapError((error) => {
          const cause = error.cause;
          if (
            (cause as Error).message === "A different run configuration is already pinned here."
          ) {
            return new PinConflict({ message: (cause as Error).message, cause });
          }
          return io(cause);
        }),
      );
    }),
  );

export const repoRootEffect = (repo: string) =>
  Effect.gen(function* () {
    const root = yield* git(repo, "rev-parse", "--show-toplevel");
    return yield* Effect.try({ try: () => realpathSync(root), catch: io });
  });

// Resolve the root and commit with the same isolated Git environment as the settings blobs.
export function resolveBaseline(directory: string, revision = "HEAD") {
  const repo = runLegacy(repoRootEffect(directory));
  const base = runLegacy(git(repo, "rev-parse", "--verify", "--end-of-options", revision + "^{commit}"));
  return { repo, base };
}

// Route snapshots share the same committed-blob validation as repo-config.
export const resolveRouteSnapshotEffect = (
  repo: string,
  base: string,
  task: Task,
  named?: NamedBlueprint,
  linked?: MachineDefault,
) => resolveSettingsEffect(repo, base, task, git, !!named, true, { named, linked }).pipe(
  Effect.flatMap(result => Effect.try({
    try: () => deliveryRuntime(result.pin.runtime),
    catch: invalid,
  }).pipe(Effect.flatMap(() => routeSnapshot(base, task, result)))),
);

export function resolveLocalDelivery(repo: string, base: string, task: Task, linked?: MachineDefault, named?: NamedBlueprint, prHandoff?: boolean) {
  const result = runLegacy(resolveSettingsEffect(repo, base, task, git, true, true, { linked, named, ...(prHandoff ? { prHandoff } : {}) }));
  // A Herdr run owns its host profile. Never load Paseo host preferences for it.
  const local = result.pin.runtime === "herdr" || result.pin.runtime === "orca";
  const native = local ? nativeDeliveryRoutes(runLegacy(resolvedRoutes(task, result, false)).routes, true, result.pin.blueprint ?? defaultBlueprint) : undefined;
  const routes = !local || native ? runLegacy(routeSnapshot(base, task, result, !local)) : undefined;
  return { settings: result.pin, routes, native };
}

export function previewBlueprint(repo: string, base: string, task: Task, options: LocalSelection) {
  const result = runLegacy(resolveSettingsEffect(repo, base, task, git, !options.managed, true, { ...options, preview: true }));
  return { ...result, routes: runLegacy(resolvedRoutes(task, result, result.choice.name === "paseo")).routes };
}

export const defaultAdvisoryModel = "claude-haiku-5-5";

export function isAdvisoryModel(model: unknown): model is string {
  return typeof model === "string" && /^(claude-[a-z0-9.-]+|sonnet|opus|haiku)$/.test(model);
}

export function resolveAdvisoryBlueprint(
  repo: string,
  base: string,
  task: Task,
  named?: NamedBlueprint,
  explicitModel?: string,
  linked?: MachineDefault,
) {
  const result = runLegacy(resolveSettingsEffect(repo, base, task, git, true, true, { named, linked, preview: true }));
  let { routes } = runLegacy(resolvedRoutes(task, result, false));
  const override = routes.review.sources.model === "blueprint" || routes.review.sources.model === "brief";
  // A legacy model-only override may inherit its provider from the host. A
  // paired override or direct Claude model already determines the judge.
  if (explicitModel === undefined && override && routes.review.sources.provider === "default")
    routes = runLegacy(resolvedRoutes(task, result)).routes;

  const review = routes.review.route;
  const model = explicitModel ?? (override
    ? review.provider === "claude" ? review.model : undefined
    : defaultAdvisoryModel);
  if (model !== undefined && !isAdvisoryModel(model))
    throw new Error("Use an approved Claude model for advisory work.");
  return { ...result, routes, model };
}

export function resolveHostedAdvisory(repo: string, base: string, task: Task, named?: NamedBlueprint, linked?: MachineDefault) {
  const result = runLegacy(resolveSettingsEffect(repo, base, task, git, true, true, { named, linked, preview: true }));
  const { routes } = runLegacy(resolvedRoutes(task, result, result.choice.name === "paseo"));
  const review = routes.review;
  const route = review.sources.provider === "default" && review.sources.model === "default"
    ? { ...review, route: { ...review.route, provider: "claude", model: defaultAdvisoryModel, effort: review.sources.effort === "default" ? "low" as const : review.route.effort } } : review;
  const effective = route.candidates ? { ...route,
    candidates: [{ route: route.route, billing: billingFor(route.route) }, ...route.candidates.slice(1)],
  } : route;
  return { pin: result.pin, runtime: result.choice.name, choice: result.choice, route: effective, routes: { ...routes, review: effective } };
}

const resolvedRoutes = (
  task: Task,
  result: Effect.Success<ReturnType<typeof resolveSettingsEffect>>,
  useHost = true,
) => Effect.gen(function* () {
  const host = yield* Effect.try({ try: () => useHost ? loadHostSnapshot() : undefined, catch: invalid });
  const routes = yield* Effect.try({
    try: () => resolveFactoryRoutes({ host: host?.roles, repo: result.config, blueprint: result.named?.routes, brief: task }),
    catch: invalid,
  });
  return { host, routes };
});

const routeSnapshot = (base: string, task: Task, result: Effect.Success<ReturnType<typeof resolveSettingsEffect>>, useHost = true) =>
  Effect.gen(function* () {
    const { pin: config, named } = result;
    const { host, routes } = yield* resolvedRoutes(task, result, useHost);
    return {
      ...("settings_tree" in config ? { schemaVersion: 2, baseline_commit: base, settings_tree: config.settings_tree } : { schemaVersion: 1, baseline_commit: base, config_blob: null }),
      ...(config.runtime ? { runtime: config.runtime } : {}),
      ...(config.blueprint_selection ? { blueprint_selection: config.blueprint_selection } : {}),
      ...(config.adaptive?{adaptive:config.adaptive}:{}),
      host_file: host ? { path: host.path, sha256: host.sha256 } : null,
      routes: Object.fromEntries(Object.entries(routes).map(([id, item]) => {
        const candidates = item.candidates ?? [{route: item.route, billing: billingFor(item.route)}];
        if (!named) return [id, { ...item, candidates, effortDowngrade: item.effortDowngrade ?? false }];
        return [id, {
          ...item,
          namedBlueprint: true as const,
          route: normalSpeed(item.route).route,
          candidates: candidates.map(candidate => ({ ...candidate, ...normalSpeed(candidate.route) })),
          effortDowngrade: item.effortDowngrade ?? false,
          ...(candidates[0]?.billing === "api" ? { billingBaseline: "subscription" } : {}),
        }];
      })) as Record<RoleId, ResolvedRoute>,
    };
  });
