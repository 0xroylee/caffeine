import { planningGuidance } from "../workflow/blueprint.ts";
import { selectDelivery, ticketTask } from "../workflow/presets.ts";
import { deliveryRuntime, IncompatibleRuntime } from "../shared/runtime-selection.ts";
import { readReports, type ReviewPlan } from "../intake-task/checkpoint-review.ts";
import { claudeEvidence } from "../routes/verify/claude.ts";
import { matchesGitHubRepo } from "../shared/github-repo.ts";
import { Data, Effect } from "effect";
import { exec, runSpawn } from "../shared/process.ts";
import { once as fileOnce, claim as fileClaim, exclusiveCreate } from "../shared/files.ts";
import { packageRoot } from "../shared/paths.ts";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
  realpathSync,
  statSync,
  unlinkSync,
} from "node:fs";
import { runsRoot, runDirName } from "./run-paths.ts";
import { REVIEW_UNVERIFIED, WORKER_UNVERIFIED, WORKER_SKILLS_REQUIRED } from "./delivery-queue.ts";
export { runDirName } from "./run-paths.ts";
import { join, resolve } from "node:path";
import { checkAcceptance } from "../intake-task/open-reviewed-pr.ts";
import {
  hasPaseoWorkerSkillIssue,
  managedMarker,
  paseoWorkerSkills,
  pinPaseoWorkerSkillEnvironment,
  validatePaseoPublication,
} from "../workflow/paseo.ts";
import { assignmentMessage } from "../intake-task/initial-delivery.ts";
import {
  MissingWorkerSkillsError,
  workerSkillGuidance,
  type WorkerSkillEnvironment,
} from "../workflow/worker-skills.ts";

// Compare a saved report with the latest reviewer message without changing evidence.
export function matchesReviewerReport(latest: string, report: string, attempt?: string): boolean {
  if (attempt === undefined) return ("\n" + latest.trim() + "\n").includes("\n" + report.trim() + "\n");
  // checkAcceptance has already verified the saved report's metadata. Validate
  // marker-bearing text on both sides before accepting equality.
  const fields = ["Review-assignment", "Review-attempt", "Review-scopes", "Reviewed-tree", "VERDICT"];
  const parseFrame = (text: string): { framed: boolean; plain: string } | undefined => {
    // Keep each original newline with its line for byte-for-byte comparison.
    const parts = text.trim().split(/(?<=\n)/);
    const lines = parts.map((part) => part.replace(/\r?\n$/, ""));
    const marker = /^\s*=+\s*(BEGIN|END)\s+REVIEW\s+REPORT\b/i;
    if (!lines.some((line) => marker.test(line))) return { framed: false, plain: text.trim() };
    if (lines[0] !== `=====BEGIN REVIEW REPORT ${attempt}=====`) return undefined;
    const endIndex = lines.indexOf(`=====END REVIEW REPORT ${attempt}=====`);
    if (endIndex < 1) return undefined;
    if (lines.some((line, i) => i !== 0 && i !== endIndex && marker.test(line))) return undefined;
    // A findings-only frame must end immediately before the metadata. A
    // whole-report frame preserves the accepted report's own trailing space.
    const trailer = lines.slice(endIndex + 1);
    if (trailer.length && (
      trailer.length !== fields.length ||
      !fields.every((field, i) => trailer[i]?.startsWith(field + ": ")) ||
      trailer[1] !== "Review-attempt: " + attempt ||
      trailer.at(-1) !== "VERDICT: PASS"
    )) return undefined;
    parts.splice(endIndex, 1);
    return { framed: true, plain: parts.slice(1).join("").trim() };
  };
  const actual = parseFrame(latest), saved = parseFrame(report);
  if (!actual || !saved) return false;
  if (latest.trim() === report.trim()) return true;
  return actual.framed && !saved.framed && actual.plain === saved.plain;
}

const root = packageRoot(import.meta.url);
const skill = resolve(root, "skills/deliver-task/SKILL.md");
const guide = resolve(root, "skills/intake-task/references/review-to-pr.md");
const helper = resolve(root, "skills/intake-task/scripts/dispatch-once.mjs");
const publisher = resolve(root, "skills/intake-task/scripts/open-reviewed-pr.mjs");
class DeliveryError extends Data.TaggedError("DeliveryError")<{
  message: string;
  cause: unknown;
  status?: number;
  stdout?: string;
}> {}
const failure = (cause: unknown) => new DeliveryError({ message: (cause as Error).message, cause });
type Job = {
  root: string;
  issueUrl: string;
  request: string;
  accepted: string;
  blueprint?: string;
  expectedRunId?: string;
  verifyOnly?: true;
};
type Config = { repo: string; stateDir: string; base?: string | undefined };
const route = "paseo-review-ready-pr-v1";
const env = () =>
  Object.fromEntries(
    [
      "PATH",
      "HOME",
      "TMPDIR",
      "XDG_CONFIG_HOME",
      "XDG_STATE_HOME",
      "GH_CONFIG_DIR",
      "GH_TOKEN",
      "GITHUB_TOKEN",
      "PASEO_HOST",
      "PASEO_HOME",
      "LANG",
    ]
      .filter((k) => process.env[k])
      .map((k) => [k, process.env[k]]),
  );
function command(bin: string, args: string[], cwd?: string) {
  const executable = bin === "node" ? process.execPath : bin;
  return exec(executable, args, {
    ...(cwd ? { cwd } : {}),
    env: { ...env(), GH_PROMPT_DISABLED: "1" },
    timeout: 60000,
    maxBuffer: 32 * 1024 * 1024,
  }).pipe(
    Effect.map((value) => value.trim()),
    Effect.mapError((error) => {
      const cause = error.cause as Error & { status?: number; stdout?: string };
      return new DeliveryError({
        message: cause.message,
        cause,
        ...(cause.status == null ? {} : { status: cause.status }),
        ...(cause.stdout == null ? {} : { stdout: cause.stdout }),
      });
    }),
  );
}
function json(bin: string, args: string[], cwd?: string) {
  return command(bin, args, cwd).pipe(
    Effect.match({
      onFailure: (error) => ({ ok: false as const, error }),
      onSuccess: (output) => ({ ok: true as const, output }),
    }),
    Effect.flatMap((result) => {
      if (!result.ok) {
        const error = result.error;
        if (bin !== "node" || error.status !== 2 || !error.stdout) return Effect.fail(error);
        return Effect.try({ try: () => JSON.parse(error.stdout!.trim()), catch: failure });
      }
      return Effect.try({
        try: () => JSON.parse(result.output.replace(/^Using workspace [^\r\n]+\r?\n/, "")),
        catch: failure,
      });
    }),
  );
}
const once = (file: string, text: string) =>
  fileOnce(file, text).pipe(Effect.mapError((error) => failure(error.cause)));
const claim = (file: string) =>
  fileClaim(file).pipe(Effect.mapError((error) => failure(error.cause)));
function parse(file: string): any {
  return JSON.parse(readFileSync(file, "utf8"));
}
function issueNumber(repo: string, value: string) {
  let u;
  try {
    u = new URL(value);
  } catch {
    throw new Error("Invalid issue URL");
  }
  const p = u.pathname.split("/");
  if (
    u.origin !== "https://github.com" ||
    u.username ||
    u.password ||
    u.search ||
    u.hash ||
    p.length !== 5 ||
    p.slice(1, 3).join("/").toLowerCase() !== repo.toLowerCase() ||
    p[3] !== "issues" ||
    !/^[1-9]\d*$/.test(p[4]!)
  )
    throw new Error("Issue URL does not match configured repository");
  return p[4]!;
}
function validBase(base: unknown) {
  return (
    base === undefined ||
    (typeof base === "string" &&
      /^[\w./-]+$/.test(base) &&
      !base.startsWith("-") &&
      !base.includes("..") &&
      !base.endsWith("/") &&
      !base.endsWith(".lock"))
  );
}
type RunEndLookup = {
  runId: string;
  attempt: string;
  // The run directory named in the assignment; older runs are found by agent ID or attempt.
  name?: string | undefined;
  // Only run records changed at or after this time can belong to this coordinator.
  since?: number | undefined;
  root?: string | undefined;
};
// Reads the deliver-task end marker (finish.md "Mark the run's end") for this
// coordinator. Returns the blocked reason for a current waiting or finished marker.
export function runEndReason({ runId, attempt, name, since = 0, root = runsRoot() }: RunEndLookup) {
  const recordOf = (dir: string) => {
    try {
      return { dir, mtime: statSync(join(dir, "run-record.md")).mtimeMs };
    } catch {
      return undefined;
    }
  };
  let run = name ? recordOf(join(root, name)) : undefined;
  if (!run) {
    let entries;
    try {
      entries = readdirSync(root, { withFileTypes: true });
    } catch {
      return undefined;
    }
    run = entries
      .filter((entry) => entry.isDirectory())
      .map((entry) => recordOf(join(root, entry.name)))
      .filter((found) => found !== undefined && found.mtime >= since)
      .sort((a, b) => b!.mtime - a!.mtime)
      .find((found) => {
        const text = readFileSync(join(found!.dir, "run-record.md"), "utf8");
        return text.includes(runId) || text.includes(attempt);
      });
  }
  if (!run) return undefined;
  let marker;
  try {
    const file = join(run.dir, "run-end.json");
    // A run record updated after the marker means the run resumed.
    if (run.mtime > statSync(file).mtimeMs) return undefined;
    marker = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return undefined;
  }
  const reason =
    typeof marker?.reason === "string" && marker.reason.trim()
      ? marker.reason.trim().slice(0, 500)
      : "（未說明原因）";
  if (marker?.status === "waiting") return "等待決定：" + reason;
  if (marker?.status === "finished") return "已結束，未開 PR：" + reason;
  return undefined;
}
export function createPaseoDeliveryWorker(
  { repo, stateDir, base: configuredBase }: Config,
  skillEnv?: WorkerSkillEnvironment,
) {
  if (
    !/^[a-z\d][a-z\d-]*\/[a-z\d_.-]+$/i.test(repo) ||
    [".", ".."].includes(repo.split("/")[1]!) ||
    typeof stateDir !== "string" ||
    !stateDir ||
    !validBase(configuredBase)
  )
    throw new Error("Invalid delivery configuration");
  const [owner, name] = repo.split("/") as [string, string];
  return {
    advance(job: Job) {
      return Effect.gen(function* () {
        selectDelivery(job.blueprint ?? "delivery", "ticket.ready");
        const number = issueNumber(repo, job?.issueUrl);
        if (![job.root, job.request, job.accepted].every((x) => typeof x === "string" && x.trim()))
          throw new Error("Missing confirmed job");
        const dir = resolve(stateDir, owner, name, number),
          checkout = join(dir, "checkout");
        const revision = createHash("sha256")
          .update(JSON.stringify([job.root, job.request, job.accepted]))
          .digest("hex");
        const key = [repo.toLowerCase(), number, revision, route];
        const hash = createHash("sha256").update(JSON.stringify(key)).digest("hex");
        const claimFile = join(dir, "handoffs", hash + ".json");
        const receiptFile = join(dir, "handoffs", hash + ".receipt.json");
        // Replays use their saved settings. Only parse a runtime request for new work.
        const preferences = job.expectedRunId !== undefined || existsSync(claimFile) ||
          existsSync(join(dir, "settings.json")) || existsSync(join(dir, "required-checks.json"))
          ? [] : [...job.accepted.matchAll(/^Delivery runtime:[ \t]*(.*)$/gim)];
        if (preferences.length > 1)
          return { state: "blocked", reason: "Specify a single delivery runtime." };
        const requested = preferences[0]?.[1]?.trim().toLowerCase();
        const runtime = requested === undefined ? undefined : deliveryRuntime(requested);
        function existingRunValid() {
          if (job.expectedRunId === undefined) return true;
          try {
            const pinned = parse(claimFile),
              receipt = parse(receiptFile);
            return (
              typeof job.expectedRunId === "string" &&
              !!job.expectedRunId.trim() &&
              job.expectedRunId === job.expectedRunId.trim() &&
              pinned &&
              JSON.stringify(pinned.key) === JSON.stringify(key) &&
              typeof pinned.workspace === "string" &&
              !!pinned.workspace.trim() &&
              pinned.workspace === pinned.workspace.trim() &&
              pinned.host === (process.env.PASEO_HOST || null) &&
              typeof pinned.model === "string" &&
              !!pinned.model.trim() &&
              typeof pinned.effort === "string" &&
              !!pinned.effort.trim() &&
              typeof pinned.attempt === "string" &&
              /^[0-9a-f-]{36}$/.test(pinned.attempt) &&
              receipt &&
              receipt.attempt === pinned.attempt &&
              receipt.runId === job.expectedRunId
            );
          } catch {
            return false;
          }
        }
        if ((job.verifyOnly && !job.expectedRunId) || !existingRunValid()) {
          return {
            state: "blocked",
            reason: "Existing coordinator claim or receipt is unavailable or mismatched.",
          };
        }
        if (job.expectedRunId !== undefined && !existsSync(checkout)) {
          return {
            state: "blocked",
            reason: "Existing coordinator checkout is unavailable.",
          };
        }
        // A review retry can inspect an existing release, never prepare or dispatch a job.
        if (job.verifyOnly && !["job.json", "settings.json", "required-checks.json", "release.json"]
          .every((file) => existsSync(join(dir, file)))) {
          return { state: "blocked", reason: "Pinned release evidence is unavailable." };
        }
        // An ended run may have archived its agents and workspace, so read its end marker
        // before any Paseo call. A published PR is still verified below.
        if (job.expectedRunId !== undefined && !existsSync(join(dir, "release.json"))) {
          const attempt = parse(claimFile).attempt;
          const name = runDirName(repo, number, attempt);
          const ended = runEndReason({
            runId: job.expectedRunId,
            attempt,
            name,
            since: statSync(receiptFile).mtimeMs,
          });
          if (ended && !hasPaseoWorkerSkillIssue(join(runsRoot(), name)))
            return { state: "blocked", reason: ended, runId: job.expectedRunId };
        }
        mkdirSync(dir, { recursive: true, mode: 0o700 });
        const jobFile = join(dir, "job.json");
        // A job keeps the base it was pinned with; CAFFEINE_GITHUB_BASE applies to new jobs.
        const savedJob = existsSync(jobFile) ? parse(jobFile) : undefined;
        const legacyBranch = "codex/coffee-bean-issue-" + number;
        const branch = savedJob?.branch === legacyBranch ? legacyBranch : "codex/caffeine-issue-" + number;
        const base = savedJob
          ? savedJob.base
          : (configuredBase ?? (yield* json("gh", ["api", "repos/" + repo])).default_branch);
        if (typeof base !== "string" || !base || base === branch)
          throw new Error("Cannot determine the target base branch");
        const cloneClaim = join(dir, "clone.claim");
        if (!existsSync(checkout)) {
          const owner = yield* claim(cloneClaim);
          if (!owner) return { state: "running" };
          const cloned = yield* command("gh", [
            "repo",
            "clone",
            repo,
            checkout,
            "--",
            "--branch",
            base,
            "--single-branch",
          ]).pipe(Effect.match({ onFailure: () => false, onSuccess: () => true }));
          if (!cloned && !existsSync(checkout)) {
            throw new Error("Checkout creation outcome is unknown; reconcile the clone claim.");
          }
        }
        if (
          realpathSync(yield* command("git", ["rev-parse", "--show-toplevel"], checkout)) !==
            realpathSync(checkout) ||
          !matchesGitHubRepo(yield* command("git", ["remote", "get-url", "origin"], checkout), repo)
        ) {
          return {
            state: "blocked",
            reason: "Checkout repository does not match this job.",
          };
        }
        let current = yield* command("git", ["branch", "--show-current"], checkout);
        if (!job.verifyOnly && current === base && existsSync(cloneClaim)) {
          if (yield* command("git", ["status", "--porcelain"], checkout)) {
            return {
              state: "blocked",
              reason: "New checkout is not clean.",
            };
          }
          yield* command("git", ["switch", "-c", branch], checkout);
          current = branch;
        }
        if (current !== branch) {
          return {
            state: "blocked",
            reason: "Checkout branch does not match this job.",
          };
        }
        const baseline = existsSync(jobFile)
          ? parse(jobFile).baseline
          : yield* command("git", ["rev-parse", "refs/remotes/origin/" + base], checkout);
        const config = { repo, number, revision, base, baseline, branch };
        yield* once(join(dir, "job.json"), JSON.stringify(config) + "\n");
        const routesFile = join(dir, "routes.json");
        const settingsFile = join(dir, "settings.json");
        const requiredFile = join(dir, "required-checks.json");
        const markerFile = join(dir, managedMarker);
        const newManagedRun = !existsSync(settingsFile) && !existsSync(requiredFile) &&
          !existsSync(claimFile) && !existsSync(join(dir, "assignment.md"));
        if (newManagedRun) yield* once(markerFile, JSON.stringify({ version: 1 }) + "\n");
        let settings;
        if (existsSync(settingsFile)) settings = parse(settingsFile);
        else if (existsSync(requiredFile)) settings = parse(requiredFile);
        else {
          const { resolveConfigAsyncEffect } = yield* Effect.promise(
            () => import("../intake-task/repo-config.ts"),
          );
          // A previously dispatched plain-report assignment cannot produce a checkpoint bundle.
          const legacyAssignment = existsSync(join(dir, "assignment.md")) ||
            (existsSync(claimFile) && !existsSync(routesFile));
          const taskScopes = /^Review scopes:[ \t]*(.*)$/m.exec(job.accepted);
          const reviewScopes = yield* Effect.try({
            try: () => (!legacyAssignment && taskScopes ? JSON.parse(taskScopes[1]!) : []),
            catch: failure,
          });
          settings = yield* resolveConfigAsyncEffect(checkout, baseline, ticketTask({
            ...(legacyAssignment ? {} : { reviewScopes }),
            ...(runtime ? { runtime } : {}),
            requiredChecks: ["confirmed-acceptance"],
          })).pipe(Effect.mapError((error) => failure(error.cause)));
        }
        deliveryRuntime(settings.runtime);
        if (settings.baseline_commit !== baseline) return { state: "blocked", reason: "Pinned project checks differ from the baseline configuration." };
        if (!existsSync(settingsFile)) yield* once(settingsFile, JSON.stringify(settings) + "\n");
        if (existsSync(requiredFile)) {
          const required = parse(requiredFile);
          deliveryRuntime(required.runtime);
          if (
            required.baseline_commit !== baseline ||
            JSON.stringify(required.review_scopes) !== JSON.stringify(settings.review_scopes) ||
            required.settings_tree !== settings.settings_tree ||
            JSON.stringify(required.required_checks) !== JSON.stringify(settings.required_checks) ||
            JSON.stringify(required.worker_skills) !== JSON.stringify(settings.worker_skills) ||
            (required.config_blob !== undefined && required.config_blob !== settings.config_blob) ||
            (existsSync(markerFile) && (JSON.stringify(required.blueprint) !== JSON.stringify(settings.blueprint) ||
              JSON.stringify(required.adaptive) !== JSON.stringify(settings.adaptive) ||
              JSON.stringify(required.workflow_policy) !== JSON.stringify(settings.workflow_policy)))
          ) {
            return { state: "blocked", reason: "Pinned project checks differ from the baseline configuration." };
          }
          if (required.models === undefined && Object.keys(settings.models ?? {}).length) {
            return { state: "blocked", reason: "Pinned project role settings need reconciliation." };
          }
          if (required.models !== undefined && JSON.stringify(required.models) !== JSON.stringify(settings.models)) {
            return { state: "blocked", reason: "Pinned project role settings differ from the baseline configuration." };
          }

        } else yield* once(requiredFile, JSON.stringify(settings) + "\n");
        const pinned = existsSync(claimFile) ? parse(claimFile) : undefined;
        if (job.verifyOnly && !pinned) throw new Error("Missing pinned coordinator claim.");
        deliveryRuntime(pinned?.runtime);
        // Replay old launch arguments when resuming a claim from before run-length routing.
        const confirmedLength = /(?:^|\n)Run length: (short|long)\s*$/.exec(job.accepted)?.[1];
        const runLength = pinned && pinned.runLength === undefined ? undefined : confirmedLength;
        const { resolveRoutes } = yield* Effect.promise(() => import("../routes/resolve.ts"));
        function pinnedRoutes() {
          const pin = parse(routesFile);
          deliveryRuntime(pin.runtime);
          return pin.routes;
        }
        let routes;
        if (existsSync(routesFile)) routes = pinnedRoutes();
        else if (pinned) routes = resolveRoutes({ repo: { models: settings.models ?? {} } });
        else {
          const { resolveRouteSnapshotEffect } = yield* Effect.promise(
            () => import("../intake-task/repo-config.ts"),
          );
          const snapshot = yield* resolveRouteSnapshotEffect(checkout, baseline, {
            ...(settings.runtime ? {runtime: settings.runtime} : {}),
            requiredChecks: ["confirmed-acceptance"],
          }).pipe(Effect.mapError((error) => failure(error.cause)));
          yield* once(routesFile, JSON.stringify(snapshot) + "\n");
          routes = pinnedRoutes();
        }
        const coordinatorId = runLength === "long" ? "coordinator-long" : "coordinator-short";
        const coordinatorRoute = routes[coordinatorId].route;
        if (existsSync(routesFile)) {
          for (const id of ["coordinator-short", "coordinator-long"] as const) {
            const saved = routes[id]?.route;
            if (saved?.fast !== undefined) resolveRoutes({ host: { [id]: saved } });
          }
        }
        const { model, effort } = coordinatorRoute;
        if (!model.startsWith("claude-")) {
          return {
            state: "blocked",
            reason: "The configured coordinator model is unavailable on this route.",
          };
        }
        // dispatch-once owns the claim format. Its key is stable across workspace
        // aliases, so inspect that exact claim before provisioning anything.
        if (existsSync(claimFile)) {
          const expected = {
            key,
            host: process.env.PASEO_HOST || null,
            model,
            effort,
          };
          if (
            !pinned ||
            typeof pinned !== "object" ||
            !Object.entries(expected).every(
              ([k, value]) => JSON.stringify(pinned[k]) === JSON.stringify(value),
            ) ||
            typeof pinned.workspace !== "string" ||
            !pinned.workspace.trim() ||
            pinned.workspace !== pinned.workspace.trim() ||
            typeof pinned.attempt !== "string" ||
            !/^[0-9a-f-]{36}$/.test(pinned.attempt)
          ) {
            return {
              state: "blocked",
              reason: "Invalid or mismatched coordinator claim.",
            };
          }
        }
        function workspaceList() {
          return Effect.gen(function* () {
            const workspaces = yield* json("paseo", ["workspace", "ls", "--background", "--json"]);
            const list = Array.isArray(workspaces) ? workspaces : workspaces?.workspaces;
            if (!Array.isArray(list)) throw new Error("Workspace list unavailable");
            return list;
          });
        }
        const isLocalCheckout = (w: any) =>
          w &&
          typeof w === "object" &&
          typeof w.cwd === "string" &&
          resolve(w.cwd) === checkout &&
          w.isolation === "local";
        let list = yield* workspaceList();
        let workspace;
        if (pinned) {
          const records = list.filter((w: any) => w && w.workspaceId === pinned.workspace);
          if (!records.length) return { state: "running" };
          if (records.length !== 1 || !isLocalCheckout(records[0])) {
            return {
              state: "blocked",
              reason: "Pinned Paseo workspace does not match the isolated checkout.",
            };
          }
          workspace = pinned.workspace;
        } else {
          let matches = list.filter(isLocalCheckout);
          if (matches.length === 0) {
            const owner = yield* claim(join(dir, "workspace.claim"));
            if (owner) {
              yield* json("paseo", [
                "workspace",
                "create",
                "--isolation",
                "local",
                "--path",
                checkout,
                "--background",
                "--json",
              ]).pipe(Effect.catch(() => Effect.void));
            }
            list = yield* workspaceList();
            matches = list.filter(isLocalCheckout);
            if (matches.length === 0) return { state: "running" };
          }
          if (
            matches.length !== 1 ||
            typeof matches[0].workspaceId !== "string" ||
            !matches[0].workspaceId.trim() ||
            matches[0].workspaceId !== matches[0].workspaceId.trim()
          ) {
            return {
              state: "blocked",
              reason: "Expected exactly one local Paseo workspace for the isolated checkout.",
            };
          }
          workspace = matches[0].workspaceId;
        }
        const args = [
          helper,
          "--repo",
          repo,
          "--issue",
          number,
          "--revision",
          revision,
          "--route",
          route,
          "--workspace",
          workspace,
          ...(runLength ? ["--run-length", runLength] : []),
          ...(existsSync(routesFile) ? ["--route-pin", routesFile] : []),
          "--model",
          model,
          "--effort",
          effort,
          "--state",
          join(dir, "handoffs"),
          "--wait-ms",
          "0",
          ...(job.verifyOnly ? ["--check-delivery"] : []),
        ];
        if (!existingRunValid()) {
          return {
            state: "blocked",
            reason: "Existing coordinator claim or receipt is unavailable or mismatched.",
          };
        }
        let handoff = yield* json("node", args);
        const runId = handoff.runId;
        if (job.verifyOnly && (runId !== job.expectedRunId || handoff.delivery !== "received"))
          throw new Error("Cannot verify the existing handoff.");
        const runDirectory = join(runsRoot(), runDirName(repo, number, parse(claimFile).attempt));
        if (existsSync(markerFile)) {
          const run = runDirectory;
          const marker = parse(markerFile);
          if (marker.version !== 1 || ((job.verifyOnly || marker.run !== undefined) && marker.run !== run))
            return { state: "blocked", reason: "Managed workflow run identity differs from the handoff." };
          if (!marker.run) {
            const temp = markerFile + "." + process.pid + ".tmp";
            writeFileSync(temp, JSON.stringify({ version: 1, run }) + "\n", { mode: 0o600 });
            renameSync(temp, markerFile);
          }
        }
        if (typeof runId !== "string" || !runId || !handoff.token)
          throw new Error("Missing handoff identity");
        if (handoff.delivery !== "received") {
          const info = yield* json("paseo", ["inspect", runId, "--json"]);
          const logs = yield* json("paseo", ["logs", runId, "--tail", "100", "--json"]);
          const agent = info.agent ?? info;
          if (
            resolve(agent.Cwd ?? agent.cwd ?? "") !== checkout ||
            (agent.Provider ?? agent.provider) !== "claude" ||
            (agent.Model ?? agent.model) !== model ||
            (agent.Thinking ?? agent.thinking ?? agent.thinkingOptionId) !== effort ||
            (agent.Mode ?? agent.mode ?? agent.modeId) !== "auto"
          )
            throw new Error("Coordinator route or workspace is unverified");
          if (
            (logs.agentId && logs.agentId !== runId) ||
            !Array.isArray(logs.items) ||
            !logs.items.some(
              (x: any) => x.type === "assistant_message" && x.text === "READY " + handoff.token,
            )
          ) {
            return { state: "running", runId };
          }
          claudeEvidence(runId, handoff.token, model, effort);
          const skillsResult = yield* Effect.try({
            try: () => {
              if (settings.worker_skills && skillEnv)
                pinPaseoWorkerSkillEnvironment(checkout, runDirectory, skillEnv);
              return paseoWorkerSkills(checkout, runDirectory, settings, coordinatorId);
            },
            catch: failure,
          }).pipe(Effect.match({
            onFailure: (error) => ({ ok: false as const, error }),
            onSuccess: (value) => ({ ok: true as const, value }),
          }));
          if (!skillsResult.ok) {
            if (skillsResult.error.cause instanceof MissingWorkerSkillsError)
              return { state: "blocked", reason: WORKER_SKILLS_REQUIRED, runId };
            return yield* Effect.fail(skillsResult.error);
          }
          const workerSkills = skillsResult.value;
          const planning = runLength
            ? "Confirmed run length: " + runLength + "."
            : "Classify the confirmed brief at kickoff. If long, apply the in-session model " +
              "change before detailed planning.";
          const scoped = existsSync(markerFile) || settings.review_scopes !== undefined;
          const packet = [
            "Read ",
            skill,
            " now and follow its stage references. Follow ",
            guide,
            " and use ",
            publisher,
            " to publish. ",
            planning,
            "\n\nConfirmed issue: ",
            job.issueUrl,
            "\nRequest: ",
            job.request,
            "\nAcceptance: ",
            job.accepted,
            "\n\nAuthorization: implement, test, commit, push the isolate",
            "d task branch and file the GitHub PR yourself for this con",
            "firmed issue; non-merge GitHub writes within that scope ar",
            "e allowed. Do not merge, deploy, change shared branches, o",
            "r perform live-system calls. Use workspace ",
            checkout,
            "; base ",
            base,
            " at ",
            baseline,
            "; head ",
            branch,
            "; repository ",
            repo,
            ". Open the PR with --base ",
            base,
            ". Keep the run record and run-end.json in ",
            runDirectory,
            ".",
            scoped
              ? " Follow checkpoint review and automatic in-scope replanning in the review guide." +
                " Pick each reviewer with --attempt set to its READY token and verify that agent against the same pin before dispatch." +
                " Save the final checkpoint assignments before review in " + join(dir, "review-plan.json") +
                ". Use --review-plan for acceptance and publication. Pinned checks and scopes: "
              : " Keep the legacy single-reviewer format. Verify the independent reviewer and frozen tree. Pinned checks: ",
            join(dir, "required-checks.json"),
            ". Save receipts in ",
            join(dir, "receipts.json"),
            scoped ? " and the JSON object of exact reports keyed by attempt in " : " and the exact plain review in ",
            join(dir, "review.txt"),
            ". Save ",
            join(dir, "release.json"),
            scoped ? " as JSON with prUrl, sha, tree and implementerRunId once published."
              : " as JSON with prUrl, sha, tree, reviewerRunId and implementerRunId once published.",
            " Do not report ready without all required evidence.\n",
            existsSync(markerFile)
              ? planningGuidance + "\nThis is a managed workflow: use caffeine workflow paseo init --run " + parse(markerFile).run +
                " --settings " + requiredFile + " --checkpoints FILE with a JSON array of actual checkpoint IDs " +
                (settings.worker_skills ? "before dispatching any blueprint worker. " : "after planning. ") +
                "Before each action use caffeine workflow paseo current --run " + parse(markerFile).run + " --settings " + requiredFile +
                "; dispatch the displayed stage worker and follow its prompt. Honor maxReviewers and parallel. Pass flow.policy.acceptance as criteria to each role when present. Test its invariants and distinguish demonstrated violations from optional hardening. If nextAction is return-to-fix, advance with the supplied returnToFix decision and reread current before dispatch. Use correctionContext as historical data for fixes and re-review. Pass buildGuidance to new build and fix assignments when present. Check the relevant cases before review. Pass reviewFocus to each new reviewer. Verify the correction diff and expand to full review if coverage is uncertain. Require fresh verdicts. Reproduce the failed rule and a related case before requesting another review. Stop before a fix when nextAction is stop, recovery.remaining is zero or recovery.reviewRoundsRemaining is zero. Preserve the frozen evidence and continue independent work. Investigate and replan when recovery.investigate is true. Follow nextAction, using the pinned fix role for configured-fixer. When requiresWorkerIdentity is true, use current.recoveryToken for the READY reply and route verification after each failure before dispatch and include verified workerRunId on every build and fix. For replan actions include correction {failedTree, cause, plan}. Use workflow paseo escalate only on replan-and-escalate, honor approval and verify the replacement before work. For a disputed blocker follow the adjudication procedure in deliver-task/references/review.md. Preserve completedReviews and include retainedReviews from current unchanged in supplements and adjudication decisions when present. Include measured model, provider, freshTokens and cacheRead under measurement on build and fix decisions when verified. After each action use caffeine workflow paseo advance with the same --run and --settings plus --decision FILE. " +
                "The decision JSON contains stage, checkpoint, round, outcome and, from build onward, tree. " +
                "For checks and qa include receipts; for review include receipts, reviewPlan and the exact review string. " +
                "Use actual pinned-baseline check receipts and the saved checkpoint review plan and reports. " +
                "Only publish at the final deliver stage, then advance deliver on the published tree.\n"
              : "",
            settings.worker_skills && existsSync(markerFile)
              ? "Use caffeine workflow paseo current in the task checkout, including for the plan worker. " +
                "Pass workerSkills and workerSkillInstructions from current to the active worker when present. " +
                "If this command reports a missing skill, ask the operator to read worker-skills-blocked.json in the private run directory and retry that assignment after installation. Keep its paths out of the chat thread.\n"
              : "",
            workerSkillGuidance(workerSkills),
          ].join("");
          const packetFile = join(dir, "assignment.md");
          if (!existsSync(packetFile)) {
            yield* once(
              packetFile,
              packet +
                "\nFollow all required check IDs and role model/effort overrides pinned in " +
                settingsFile +
                "; map each required check to project evidence before implementation.\n" +
                (existsSync(routesFile)
                  ? "Use the existing pinned routes in " +
                    routesFile +
                    " for role selection; do not repin.\n"
                  : "Legacy handoff: derive routes from the pinned models in " +
                    settingsFile +
                    " and defaults, without host settings or a new pin.\n"),
            );
          }
          const delivery = yield* json("node", [
            ...args,
            "--verified-run",
            runId,
            "--assignment",
            join(dir, "assignment.md"),
          ]).pipe(
            Effect.match({
              onFailure: () => ({ ok: false as const }),
              onSuccess: (value) => ({ ok: true as const, value }),
            }),
          );
          if (!delivery.ok) return { state: "running", runId };
          handoff = delivery.value;
          if (handoff.delivery !== "received") {
            return { state: "running", runId };
          }
        }
        const releaseFile = join(dir, "release.json");
        if (!existsSync(releaseFile)) {
          if (job.verifyOnly) throw new Error("Missing pinned release.");
          if (settings.worker_skills && hasPaseoWorkerSkillIssue(runDirectory)) {
            const idleFile = join(dir, "idle-since");
            if (existsSync(idleFile)) unlinkSync(idleFile);
            return { state: "blocked", reason: WORKER_SKILLS_REQUIRED, runId };
          }
          const info = yield* json("paseo", ["inspect", runId, "--json"]);
          const agent = info.agent ?? info;
          const status = String(agent.Status ?? agent.status ?? "").toLowerCase();
          if ((agent.PendingPermissions ?? agent.pendingPermissions ?? []).length) {
            try {
              unlinkSync(join(dir, "idle-since"));
            } catch (e) {
              if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
            }
            return { state: "running", runId };
          }
          if (["error", "errored", "failed"].includes(status)) {
            return {
              state: "blocked",
              reason: "Coordinator ended with an error.",
              runId,
            };
          }
          if (status === "idle") {
            const log = yield* json("paseo", ["logs", runId, "--tail", "100", "--json"]);
            const items = log.items ?? [];
            const index = items.findIndex((item: any) => {
              const message = assignmentMessage(item);
              return message?.messageId === handoff.messageId &&
                typeof message?.text === "string" &&
                (message.text.startsWith("Caffeine initial assignment " + handoff.token + "\n") ||
                  message.text.startsWith("Coffee Bean initial assignment " + handoff.token + "\n"));
            });
            if (
              index >= 0 &&
              items
                .slice(index + 1)
                .some((x: any) => x.type === "assistant_message" && x.text?.trim())
            ) {
              const idleFile = join(dir, "idle-since");
              yield* exclusiveCreate(idleFile, String(Date.now())).pipe(
                Effect.catchTag("AlreadyExists", () => Effect.void),
                Effect.mapError((error) => failure(error.cause)),
              );
              const since = Number(readFileSync(idleFile, "utf8"));
              if (Number.isFinite(since) && Date.now() - since >= 60_000) {
                return {
                  state: "blocked",
                  reason:
                    "Coordinator finished without review-ready evidence; inspect its final report.",
                  runId,
                };
              }
            }
          } else {
            try {
              unlinkSync(join(dir, "idle-since"));
            } catch (e) {
              if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
            }
          }
          return { state: "running", runId };
        }
        if (!["review.txt", "receipts.json"].every((f) => existsSync(join(dir, f)))) {
          return {
            state: "blocked",
            reason: "Release review or check receipts are missing.",
            runId,
          };
        }
        const planPath = join(dir, "review-plan.json");
        let reviewPlan: ReviewPlan | undefined;
        if (existsSync(planPath)) {
          try {
            reviewPlan = parse(planPath);
          } catch {
            return { state: "blocked", reason: "Unreadable review plan.", runId };
          }
        }
        if (existsSync(markerFile) && !reviewPlan) {
          return { state: "blocked", reason: "Managed workflow requires a checkpoint review plan.", runId };
        }
        const release = parse(releaseFile),
          review = readFileSync(join(dir, "review.txt"), "utf8"),
          receipts = parse(join(dir, "receipts.json"));
        let authorRole = "build";
        try {
          authorRole = validatePaseoPublication(requiredFile, release.tree, {reviewPlan, review, receipts}) ?? "build";
        } catch (error) {
          return { state: "blocked", reason: (error as Error).message, runId };
        }
        if (
          checkAcceptance({
            tree: release.tree,
            reviewPlan,
            review,
            required: parse(join(dir, "required-checks.json")),
            receipts,
          }).verdict !== "PASS"
        ) {
          return {
            state: "blocked",
            reason: "Review or required check evidence does not pass.",
            runId,
          };
        }
        const reports = readReports(review);
        const reviewers = reviewPlan
          ? reviewPlan.assignments
              .filter((a) => a.mode === "required")
              .map((a) => ({ id: a.reviewerRunId, report: reports![a.attempt]!, attempt: a.attempt }))
          : [{ id: release.reviewerRunId as string, report: review, attempt: undefined }];
        if (
          !/^[0-9a-f]{40}$/.test(release.sha) ||
          typeof release.implementerRunId !== "string" ||
          !release.implementerRunId ||
          (reviewPlan &&
            (reviewPlan.implementerRunId !== release.implementerRunId ||
              reviewPlan.assignments.some((a) => a.reviewerRunId === runId) ||
              release.reviewerRunId !== undefined)) ||
          reviewers.some(
            ({ id }) =>
              typeof id !== "string" || !id || id === runId || id === release.implementerRunId,
          )
        ) {
          return {
            state: "blocked",
            reason: "Independent review identity is missing.",
            runId,
          };
        }
        const savedRoutes = existsSync(routesFile) ? pinnedRoutes() : undefined;
        const routeEvents = savedRoutes
          ? (yield* Effect.promise(() => import("../routes/pick.ts"))).readEvents(routesFile, savedRoutes)
          : undefined;
        if (reviewPlan && routeEvents?.some(e => e.role === "review" && e.kind === "verified" && e.result === "mismatch"))
          return { state: "blocked", reason: "Reviewer route mismatch recorded.", runId };
        const { selection } = yield* Effect.promise(() => import("../routes/pick.ts"));
        for (const [id, role, namePattern] of [
          ...reviewers.map(
            ({ id }) => [id, "review", /(?:^|[\s/_-])review(?:er)?(?:[\s/_-]|$)/i] as const,
          ),
          [
            release.implementerRunId,
            authorRole,
            /(?:^|[\s/_-])(?:build(?:er)?|implement(?:er)?|fix(?:er)?)(?:[\s/_-]|$)/i,
          ],
        ]) {
          const response = yield* json("paseo", ["inspect", id, "--json"]);
          const actor = response.agent ?? response;
          const title = actor.Name ?? actor.name ?? actor.title ?? "";
          const actualId = actor.Id ?? actor.id ?? actor.agentId;
          const roleSettings = settings.models?.[role] ?? {};
          const pinnedRole = savedRoutes?.[role];
          // Accept "builder: task" only with a matching verification for this
          // agent and role. Legacy titles still follow the original contract.
          const named = id === runId || namePattern.test(title);
          const verification = reviewPlan && (role === "review" || !named)
            ? routeEvents?.findLast(e => e.kind === "verified" && e.role === role && e.agentId === id)
            : undefined;
          const applicable = verification ? verification.route
            : pinnedRole && routeEvents
              ? selection(pinnedRole, role as "build" | "build-mechanical" | "review", routeEvents)?.route
              : pinnedRole?.route;
          if (
            actualId !== id ||
            (reviewPlan && role === "review" && !verification) ||
            (verification && (verification.result !== "match" ||
              (actor.Provider ?? actor.provider) !== verification.route?.provider ||
              (actor.Model ?? actor.model) !== verification.route?.model ||
              (actor.Thinking ?? actor.thinking ?? actor.thinkingOptionId) !== verification.route?.effort)) ||
            resolve(actor.Cwd ?? actor.cwd ?? "") !== checkout ||
            (!named && (!verification || typeof title !== "string" ||
              !namePattern.test(title.replace(/:(?=\s|$)/g, " ")))) ||
            (roleSettings.model && (actor.Model ?? actor.model) !== roleSettings.model) ||
            (roleSettings.effort &&
              (actor.Thinking ?? actor.thinking ?? actor.thinkingOptionId) !== roleSettings.effort) ||
            (pinnedRole?.sources?.model === "repo" && (!applicable || (actor.Model ?? actor.model) !== applicable.model)) ||
            (pinnedRole?.sources?.effort === "repo" && (!applicable || (actor.Thinking ?? actor.thinking ?? actor.thinkingOptionId) !== applicable.effort))
          ) {
            return {
              state: "blocked",
              reason: WORKER_UNVERIFIED,
              runId,
            };
          }
        }
        for (const { id, report, attempt } of reviewers) {
          const reviewLog = yield* json("paseo", ["logs", id, "--tail", "100", "--json"]);
          const relevant = Array.isArray(reviewLog.items)
            ? reviewLog.items.filter((item: any) => {
                if (item.type !== "assistant_message" || typeof item.text !== "string")
                  return false;
                return /^VERDICT:/m.test(item.text);
              })
            : [];
          const latest = relevant.at(-1)?.text;
          const verdicts =
            typeof latest === "string"
              ? [...latest.matchAll(/^VERDICT:\s*(\S+)\s*$/gm)].map((match) => match[1])
              : [];
          const trees =
            typeof latest === "string"
              ? [...latest.matchAll(/^Reviewed-tree:\s*(\S+)\s*$/gm)].map((match) => match[1])
              : [];
          if (
            (reviewLog.agentId && reviewLog.agentId !== id) ||
            typeof latest !== "string" ||
            trees.length !== 1 ||
            trees[0] !== release.tree ||
            verdicts.length !== 1 ||
            verdicts[0] !== "PASS" ||
            !matchesReviewerReport(latest, report, attempt)
          ) {
            return {
              state: "blocked",
              reason: REVIEW_UNVERIFIED,
              runId,
            };
          }
        }
        let url;
        try {
          url = new URL(release.prUrl);
        } catch {
          return { state: "blocked", reason: "Invalid pull request URL.", runId };
        }
        const parts = url.pathname.split("/");
        if (
          url.origin !== "https://github.com" ||
          url.search ||
          url.hash ||
          parts.length !== 5 ||
          parts.slice(1, 3).join("/").toLowerCase() !== repo.toLowerCase() ||
          parts[3] !== "pull" ||
          !/^[1-9]\d*$/.test(parts[4]!)
        ) {
          return {
            state: "blocked",
            reason: "Pull request URL is outside the configured repository.",
            runId,
          };
        }
        const pr = yield* json("gh", ["api", "repos/" + repo + "/pulls/" + parts[4]]),
          remote = yield* json("gh", [
            "api",
            "repos/" + repo + "/branches/" + encodeURIComponent(branch),
          ]);
        if (
          pr.state !== "open" ||
          pr.draft !== false ||
          pr.html_url !== release.prUrl ||
          pr.base.ref !== base ||
          pr.base.repo?.full_name?.toLowerCase() !== repo.toLowerCase() ||
          pr.head.ref !== branch ||
          pr.head.repo?.full_name?.toLowerCase() !== repo.toLowerCase() ||
          pr.head.sha !== release.sha ||
          remote.commit?.sha !== release.sha ||
          remote.commit?.commit?.tree?.sha !== release.tree
        ) {
          return {
            state: "blocked",
            reason: "Published PR does not match the reviewed branch and tree.",
            runId,
          };
        }
        const comparison = yield* json("gh", [
          "api",
          "repos/" + repo + "/compare/" + baseline + "..." + release.sha,
        ]);
        if (comparison.status !== "ahead") {
          return {
            state: "blocked",
            reason: "Published commit is not based on the pinned baseline.",
            runId,
          };
        }
        return { state: "review-ready", prUrl: release.prUrl, runId };
      }).pipe(
        Effect.catchDefect((cause) => Effect.fail(failure(cause))),
        Effect.catchIf(
          (error) => error.cause instanceof IncompatibleRuntime,
          (error) => Effect.succeed({ state: "blocked", reason: error.message }),
        ),
      );
    },
  };
}

export function createPaseoDelivery({ repo, stateDir, base }: Config) {
  if (
    !/^[a-z\d][a-z\d-]*\/[a-z\d_.-]+$/i.test(repo) ||
    [".", ".."].includes(repo.split("/")[1]!) ||
    typeof stateDir !== "string" ||
    !stateDir ||
    !validBase(base)
  ) {
    throw new Error("Invalid delivery configuration");
  }
  return {
    repo,
    async advance(job: Job) {
      selectDelivery(job.blueprint ?? "delivery", "ticket.ready");
      const path = process.versions.bun
        ? resolve(root, "src/lark/delivery-worker-main.ts")
        : resolve(root, "lark/delivery-worker.mjs");
      const worker = runSpawn(process.execPath, [path], {
        env: env(),
        input: JSON.stringify({
          repo, stateDir, ...(base ? { base } : {}), job,
          skillEnv: {
            HOME: process.env.HOME,
            CODEX_HOME: process.env.CODEX_HOME,
            CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR,
            PI_CODING_AGENT_DIR: process.env.PI_CODING_AGENT_DIR,
          },
        }),
      }).pipe(
        Effect.match({
          onFailure: (error) => ({ ok: false as const, error }),
          onSuccess: (value) => ({ ok: true as const, value }),
        }),
      );
      const result = await Effect.runPromise(worker);
      if (!result.ok && result.error.cause) throw result.error.cause;
      if (!result.ok)
        throw new Error("Delivery worker failed: " + (result.error.stderr ?? "").trim());
      return JSON.parse(result.value.stdout);
    },
  };
}
