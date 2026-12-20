import { readFileSync, realpathSync } from "node:fs";
import { IncompatibleRuntime, selectRuntime } from "@caffeine/core/shared/runtime-selection";
import { larkViews } from "@caffeine/core/shared/lark-views";
import { parseArgs } from "node:util";
import { listJobs, resumeJob, sendJob, startJob, statusJob } from "@caffeine/delivery/jobs";
import { Refused } from "@caffeine/core/jobs/runtime";
import type { JobView } from "@caffeine/core/jobs/store";
import { machineName } from "./machine-runtime.ts";

const usage = `Usage:
  caffeine job start --key KEY --brief FILE [--checkout DIR] [--backend paseo|herdr|orca] [--pane ID]
  caffeine job send JOB --key KEY PROMPT
  caffeine job status JOB
  caffeine job resume JOB
  caffeine job list [--checkout DIR] [--scope LARK_GROUP_DIRECTORY]
The optional Lark plugin reads group jobs only with --scope.
Add --json for structured output.`;

function display(view: JobView) {
  const op = view.operation;
  return [
    `${view.id}  ${view.owner}  ${view.target ?? "unbound"}  ${view.status}`,
    ...(op ? [`operation ${op.seq} ${op.state}${op.input ? " · receipt " + op.input : ""}`] : []),
    ...(op?.failure || view.reason ? [op?.failure ?? view.reason] : []),
    ...(view.observedAt ? ["observed " + view.observedAt] : []),
    ...(view.lastObservation
      ? [`last saved ${view.lastObservation.status} · ${view.lastObservation.at}`]
      : []),
    ["actions", ...view.actions].join(" "),
  ].join("\n");
}

const [action, ...args] = process.argv.slice(2);
const structured = args.includes("--json");
try {
  if (!action || action === "--help" || action === "-h") console.log(usage);
  else {
    const allowed = {
      start: ["key", "brief", "checkout", "backend", "pane"],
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
        if (id || !key || !brief) throw new Refused("Pass --key and --brief.");
        const selected = backend === undefined ? undefined : selectRuntime(backend, "job");
        view = await startJob({
          key,
          defaultBackend: machineName,
          content: readFileSync(brief, "utf8"),
          checkout: value("checkout") ?? process.cwd(),
          ...(selected ? { backend: selected } : {}),
          ...(pane ? { pane } : {}),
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
