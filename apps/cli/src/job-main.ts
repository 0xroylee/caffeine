import { readFileSync, realpathSync } from "node:fs";
import { IncompatibleRuntime, selectRuntime } from "@caffeine/core/shared/runtime-selection";
import { larkViews } from "@caffeine/core/shared/lark-views";
import { parseArgs } from "node:util";
import { listJobs, resumeJob, sendJob, startJob, statusJob } from "@caffeine/delivery/jobs";
import { Refused, workerSettings } from "@caffeine/core/jobs/runtime";
import type { JobView } from "@caffeine/core/jobs/store";
import { localPaseo } from "@caffeine/core/routes/catalog";
import { loadHostRoutes } from "@caffeine/core/routes/host";
import { pick } from "@caffeine/core/routes/pick";
import { resolveRoutes, workerRoles, type RoleId } from "@caffeine/core/routes/resolve";
import { paseoJobProfile, readRoutesPin } from "@caffeine/delivery/native-route";
import { machineName } from "./machine-runtime.ts";

const usage = `Usage:
  caffeine job start --key KEY --brief FILE [--checkout DIR] [--backend paseo|herdr|orca] [--pane ID]
  caffeine job start --role ROLE --key KEY --brief FILE [--routes PIN] [--checkout DIR] [--backend paseo]
  caffeine job send JOB --key KEY PROMPT
  caffeine job status JOB
  caffeine job resume JOB
  caffeine job list [--checkout DIR] [--scope LARK_GROUP_DIRECTORY]
The optional Lark plugin reads group jobs only with --scope.
Add --json for structured output.`;

function display(view: JobView) {
  const op = view.operation;
  const route = view.route;
  return [
    `${view.id}  ${view.owner}  ${view.target ?? "unbound"}  ${view.status}`,
    ...(route ? [[`route ${route.role}`, [route.provider, route.model].filter(Boolean).join(" "), route.effort, route.mode]
      .filter(Boolean).join(" · ")] : []),
    ...(op ? [`operation ${op.seq} ${op.state}${op.input ? " · receipt " + op.input : ""}`] : []),
    ...(op?.failure || view.reason ? [op?.failure ?? view.reason] : []),
    ...(view.observedAt ? ["observed " + view.observedAt] : []),
    ...(view.lastObservation
      ? [`last saved ${view.lastObservation.status} · ${view.lastObservation.at}`]
      : []),
    ["actions", ...view.actions].join(" "),
  ].join("\n");
}

function profileForRole(role: RoleId, pin?: string) {
  const host = workerSettings(undefined, "paseo").paseo;
  if (pin === undefined)
    return paseoJobProfile(host, resolveRoutes({ host: loadHostRoutes() })[role].route, role);
  const { routes, evaluate } = readRoutesPin(pin);
  if (evaluate) throw new Refused("Paseo job roles require a Paseo routes pin.");
  const selected = pick(pin, routes, { role }, localPaseo).roles[role];
  if (selected?.status !== "selected" || !selected.route)
    throw new Refused(selected?.reason ?? `No authorized route for ${role}. Use caffeine route pick to inspect the pin.`);
  return paseoJobProfile(host, selected.route, role);
}

const [action, ...args] = process.argv.slice(2);
const structured = args.includes("--json");
try {
  if (!action || action === "--help" || action === "-h") console.log(usage);
  else {
    const allowed = {
      start: ["key", "brief", "checkout", "backend", "pane", "role", "routes"],
      send: ["key"],
      status: [],
      resume: [],
      list: ["checkout", "scope"],
    } as const;
    if (!(action in allowed) || !Object.hasOwn(allowed, action))
      throw new Refused("Unknown job command.");
    const options = Object.fromEntries(
      allowed[action as keyof typeof allowed].map((name) => [name, { type: "string" as const }]),
    );
    const { values, positionals } = parseArgs({
      args,
      options: { ...options, json: { type: "boolean" }, help: { type: "boolean", short: "h" } },
      allowPositionals: true,
    });
    const [id, message] = positionals;
    const value = (key: string) => {
      const entry = Object.getOwnPropertyDescriptor(values, key)?.value;
      return typeof entry === "string" ? entry : undefined;
    };
    if (values.help) console.log(usage);
    else if (action === "list") {
      if (id) throw new Refused("Use job list --checkout DIR to filter jobs.");
      const scope = value("scope");
      const managed = scope ? (await larkViews()).managedJobs(scope) : [];
      const result = { ...listJobs(), managed };
      const checkout = value("checkout");
      const path = checkout && realpathSync(checkout);
      if (path) result.jobs = result.jobs.filter((row) => row.checkout === path);
      console.log(
        structured
          ? JSON.stringify(result)
          : [
              ...result.notices,
              ...result.jobs.map(display),
              ...result.managed.map(
                (row) =>
                  `${row.id}  ${row.owner}  ${row.target ?? "unbound"}  ${row.status} · ${row.actions.join(" ")}`,
              ),
            ].join("\n") || "No local jobs.",
      );
    } else {
      if (id?.startsWith("lark:")) throw new Refused("This job is managed in its Lark thread.");
      let view: JobView;
      if (action === "start") {
        const key = value("key");
        const brief = value("brief");
        const pane = value("pane");
        const backend = value("backend");
        const role = value("role") as RoleId | undefined;
        const routes = value("routes");
        if (id || !key || !brief) throw new Refused("Pass --key and --brief.");
        const selected = backend === undefined ? undefined : selectRuntime(backend, "job");
        if (role !== undefined && !workerRoles.includes(role)) throw new Refused("Choose a worker role: " + workerRoles.join(", ") + ".");
        if (role !== undefined && (pane !== undefined || (selected && selected !== "paseo")))
          throw new Refused("--role uses Paseo and cannot be combined with --pane or a non-Paseo --backend.");
        if (routes !== undefined && role === undefined) throw new Refused("--routes requires --role.");
        const managed = role === undefined ? undefined : profileForRole(role, routes);
        view = await startJob({
          key,
          defaultBackend: machineName,
          content: readFileSync(brief, "utf8"),
          checkout: value("checkout") ?? process.cwd(),
          ...(selected ? { backend: selected } : {}),
          ...(pane ? { pane } : {}),
          ...(managed ? { managed } : {}),
        });
      } else if (action === "send") {
        const key = value("key");
        if (!id || !key || !message || positionals.length !== 2)
          throw new Refused("Pass JOB, --key and PROMPT.");
        view = await sendJob(id, key, message);
      } else {
        if (!id || positionals.length !== 1) throw new Refused("Pass a job ID.");
        view = await (action === "status" ? statusJob(id) : resumeJob(id));
      }
      console.log(structured ? JSON.stringify(view) : display(view));
      if (view.status === "refused" || view.operation?.state === "refused") process.exitCode = 3;
      else if (view.operation && view.operation.state !== "completed") process.exitCode = 2;
    }
  }
} catch (cause) {
  const reason = cause instanceof Error ? cause.message : "Local worker operation failed.";
  if (structured) console.log(JSON.stringify({ error: reason }));
  else
    console.error(
      Array.from(reason, (ch) =>
        ch.charCodeAt(0) < 32 || ch.charCodeAt(0) === 127 ? " " : ch,
      ).join(""),
    );
  process.exitCode = cause instanceof Refused || cause instanceof IncompatibleRuntime ? 3 : 1;
}
