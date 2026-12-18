import { settingsRoots } from "../shared/paths.ts";
import { activeBlueprint, validateWorkerChanges } from "../upgrade/state.ts";
import { defaultBlueprint } from "../workflow/blueprint.ts";
import {selectAdaptive,validateRouting,type Workload,type Routing} from "../routes/adaptive.ts";
import { mergeWorkflowPolicy, parseWorkflowPolicy, type WorkflowPolicy } from "../workflow/policy.ts";
import { deliveryRuntime, selectRuntime, type RuntimeName } from "../shared/runtime-selection.ts";
import { loadHostSnapshot } from "../routes/host.ts";
import { billingFor } from "../routes/resolve.ts";
import type { ResolvedRoute, RoleId, RouteSettings } from "../routes/resolve.ts";
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { Data, Effect } from "effect";
import { execFileSync } from "node:child_process";
import { pinSync } from "../shared/files.ts";
import { exec } from "../shared/process.ts";
import { runLegacy } from "./compat.ts";
import { intakeSkillDir } from "./resources.ts";
import { readFactorySettings, resolveFactoryRoutes } from "./factory-settings.ts";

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

export function readSkillBlob(repo: string, id: string): Buffer {
  if (!/^[0-9a-f]{40}$/u.test(id)) throw new Error("Invalid pinned skill blob ID.");
  return execFileSync("git", ["-C", repo, "cat-file", "blob", id], {
    env: { ...gitEnv(), GIT_NO_LAZY_FETCH: "1", GIT_ALLOW_PROTOCOL: "" },
    maxBuffer: Infinity,
  });
}

function git(repo: string, ...args: string[]) {
  if (args[0] === "cat-file" && args[1] === "blob") return Effect.try({
    try: () => new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(execFileSync("git", ["-C", repo, ...args], { env: gitEnv(), maxBuffer: Infinity })),
    catch: io,
  });
  return exec("git", ["-C", repo, ...args], { env: gitEnv() }).pipe(
    Effect.map((value) => value.trimEnd()),
    Effect.mapError((error) => io(error.cause ?? error)),
  );
}
const resolveSettingsEffect = (repo: string, base: string, task: Task, runGit = git, local = false, useUpgrade = true) =>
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
    const factoryTree = yield* runGit(repo, "ls-tree", "-r", "-t", "-z", base, "--", ...settingsRoots);
    const factorySettings = yield* readFactorySettings(
      Effect.succeed(factoryTree),
      (id, path) => runGit(repo, "cat-file", "blob", id).pipe(Effect.mapError((error) => io(new Error(`${path}: ${(error as Error).message}`)))),
    ).pipe(Effect.mapError((error) => invalid(error)));
    const config: Settings = factorySettings ? { routes: factorySettings.routes, requiredChecks: factorySettings.requiredChecks } : {};
    yield* Effect.try({
      try: () =>
        validate(task, schema, "task", schema),
      catch: invalid,
    });
    yield* Effect.try({
      try: () => {
        if (config.routes || task.routes) resolveFactoryRoutes({ repo: config, brief: task });
      },
      catch: invalid,
    });
    const workflowPolicy = yield* Effect.try({
      try: () => mergeWorkflowPolicy(factorySettings?.workflowPolicy, Object.hasOwn(task, "workflowPolicy") ? parseWorkflowPolicy(task.workflowPolicy, "task.workflowPolicy") : undefined),
      catch: invalid,
    });
    const requested = task.runtime ?? factorySettings?.runtime;
    if ((requested === "herdr" || requested === "orca") && workflowPolicy?.delivery?.target === "pr")
      return yield* Effect.fail(invalid(new Error("Herdr and Orca do not support a PR delivery target.")));
    if (!local && workflowPolicy?.delivery?.target === "local")
      return yield* Effect.fail(invalid(new Error("A local-only delivery target cannot use the publish path.")));
    const runtime = yield* Effect.try({
      try: () => local ? selectRuntime(requested ?? "paseo", "local") : deliveryRuntime(requested),
      catch: invalid,
    });
    if (runtime !== "paseo" && [config.routes, task.routes, task.models].some(layer => Object.keys(layer ?? {}).length))
      return yield* Effect.fail(invalid(new Error("Local Pi delivery uses the host Pi profile. Remove conflicting role overrides.")));
    const adaptive = yield* Effect.try({
      try:()=> selectAdaptive(task.routing===undefined?factorySettings?.routing:validateRouting(task.routing),task.workload,config,task),
      catch:invalid,
    });
    if (adaptive && runtime!=="paseo") return yield* Effect.fail(invalid(new Error("Adaptive role profiles require Paseo. Use fixed routing with the approved Pi host profile.")));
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
      ...(requested === undefined ? {} : { runtime }),
      ...(factorySettings?.reviewScopes || task.reviewScopes ? { review_scopes: scopes } : {}),
      required_checks: requiredChecks,
      ...(adaptive?{adaptive}:{}),
      ...(blueprint ? { blueprint } : {}),
      ...(workflowPolicy === undefined ? {} : { workflow_policy: workflowPolicy }),
      ...(factorySettings?.workerSkills === undefined ? {} : { worker_skills: factorySettings.workerSkills }),
      models,
    }, config };

  });

export function resolveBaseLocalConfig(repo: string, base: string, task: Task) {
  return runLegacy(resolveSettingsEffect(repo, base, task, git, true, false)).pin;
}

// Explicit local mode never grants permission to enter the managed PR route.
export function resolveLocalConfig(repo: string, base: string, task: Task, runGit = git) {
  return runLegacy(resolveSettingsEffect(repo, base, task, runGit, true)).pin;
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
export const resolveRouteSnapshotEffect = (repo: string, base: string, task: Task) =>
  resolveSettingsEffect(repo, base, task).pipe(Effect.flatMap(result => routeSnapshot(base, task, result)));

export function resolveLocalDelivery(repo: string, base: string, task: Task) {
  const result = runLegacy(resolveSettingsEffect(repo, base, task, git, true));
  // A Herdr run owns its host profile. Never load Paseo host preferences for it.
  const routes = result.pin.runtime === "herdr" || result.pin.runtime === "orca" ? undefined : runLegacy(routeSnapshot(base, task, result));
  return { settings: result.pin, routes };
}

const routeSnapshot = (base: string, task: Task, result: Effect.Success<ReturnType<typeof resolveSettingsEffect>>) =>
  Effect.gen(function* () {
    const { pin: config, config: settings } = result;
    const host = yield* Effect.try({ try: () => loadHostSnapshot(), catch: invalid });
    const routes = yield* Effect.try({
      try: () => resolveFactoryRoutes({ host: host?.roles, repo: settings, brief: task }),
      catch: invalid,
    });
    return {
      ...("settings_tree" in config ? { schemaVersion: 2, baseline_commit: base, settings_tree: config.settings_tree } : { schemaVersion: 1, baseline_commit: base, config_blob: null }),
      ...(config.runtime ? { runtime: config.runtime } : {}),
      ...(config.adaptive?{adaptive:config.adaptive}:{}),
      host_file: host ? { path: host.path, sha256: host.sha256 } : null,
      routes: Object.fromEntries(Object.entries(routes).map(([id, item]) => [id, { ...item, candidates: item.candidates ?? [{route: item.route, billing: billingFor(item.route)}], effortDowngrade: item.effortDowngrade ?? false }])) as Record<RoleId, ResolvedRoute>,
    };
  });
