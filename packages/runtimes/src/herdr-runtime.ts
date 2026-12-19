import { deliveryHosts } from "./delivery-hosts.ts";
import type { PiRuntimeAdapter } from "./adapter.ts";
import type { Plugin, PluginManifest } from "@caffeine/plugin-contract";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import * as Schema from "effect/Schema";
import { command, herdrConfigRoot, json, Refused, workerAssets } from "@caffeine/core/jobs/runtime";
import type { Binding } from "@caffeine/core/jobs/runtime";
import type { Operation, SavedJob } from "@caffeine/core/jobs/store";
import { piHarness, SocketOffline } from "./pi-harness.ts";

// Preserve the former exports, including their Herdr environment guard.
export { SocketOffline, verifySavedSession } from "./pi-harness.ts";
export function piSettings(job: SavedJob) {
  const value = piHarness.settings(job);
  if (
    value.runtime.backend === "herdr" &&
    (process.env.HERDR_SOCKET_PATH || process.env.HERDR_CLIENT_SOCKET_PATH)
  )
    throw new Refused("Run local job commands outside a Herdr pane.");
  if (value.runtime.backend === "herdr" && value.runtime.configRoot !== herdrConfigRoot())
    throw new Refused("Use the Herdr config directory pinned for this job.");
  return value;
}
export function socketRequest(job: SavedJob, endpoint: string, request: Record<string, unknown>) {
  piSettings(job);
  return piHarness.request(job, endpoint, request);
}
export async function piReceipt(job: SavedJob, binding: Binding, prompt: string) {
  piSettings(job);
  return piHarness.receipt(job, binding, prompt);
}
export async function deliveryReply(job: SavedJob, operation: Operation) {
  piSettings(job);
  return piHarness.deliveryReply(job, operation);
}

const agent = Schema.Struct({
  name: Schema.optionalKey(Schema.String),
  pane_id: Schema.String,
  cwd: Schema.String,
  agent_status: Schema.String,
  agent_session: Schema.optionalKey(
    Schema.Struct({
      agent: Schema.String,
      kind: Schema.String,
      source: Schema.String,
      value: Schema.String,
    }),
  ),
});
const agents = Schema.decodeUnknownSync(
  Schema.Struct({
    result: Schema.Struct({ agents: Schema.Array(agent) }),
  }),
);
const paneInfo = Schema.decodeUnknownSync(
  Schema.Struct({
    result: Schema.Struct({
      pane: Schema.Struct({ cwd: Schema.String, foreground_cwd: Schema.String }),
    }),
  }),
);
const name = (job: SavedJob) => "cb-" + job.id.slice(2, 26);
function settings(job: SavedJob) {
  const value = piSettings(job);
  if (value.runtime.backend !== "herdr" || !value.pane)
    throw new Error("Incomplete Herdr job binding.");
  return { ...value, runtime: value.runtime, pane: value.pane };
}

function call(job: SavedJob, args: string[], timeout?: number) {
  return json(
    "herdr",
    ["--session", settings(job).runtime.session, ...args],
    job.checkout,
    timeout,
  );
}
function findAgent(job: SavedJob) {
  const { pane, session } = settings(job);
  const rows = agents(call(job, ["agent", "list"])).result.agents;
  const matches = rows.filter((item) => item.agent_session?.value === session);
  const match = matches[0];
  return matches.length === 1 &&
    match?.name === name(job) &&
    match.pane_id === pane &&
    match.cwd === job.checkout &&
    match.agent_session?.source === "herdr:pi" &&
    match.agent_session.kind === "path" &&
    match.agent_session.agent === "pi"
    ? match
    : null;
}

async function current(job: SavedJob) {
  const match = findAgent(job);
  if (!match) return null;
  settings(job);
  const discovered = piHarness.readLocator(job);
  if (!discovered) return null;
  if (!existsSync(discovered.endpoint)) return null;
  try {
    const data = await piHarness.request(job, discovered.endpoint, { kind: "identify" });
    const failure = piHarness.response(data).refused;
    if (failure) throw new Refused(failure);
    const result = piHarness.identify(data);
    if (settings(job).runtime.delivery && !result.verified)
      throw new Refused("The Pi extension did not verify the delivery profile.");
    if (result.session !== discovered.session || result.generation !== discovered.generation)
      throw new Refused("Pi socket identity differs from the locator.");
    return {
      binding: { target: match.pane_id, ...discovered },
      ready: result.ready,
      state: match.agent_status,
    };
  } catch (cause) {
    if (cause instanceof SocketOffline) return null;
    throw cause;
  }
}

export const herdrRuntime: PiRuntimeAdapter = {
  delivery: { ...deliveryHosts.herdr, readReply: deliveryReply },
  async launch(job) {
    const { runtime, pane, socket, session, token } = settings(job);
    piHarness.verifySavedSession(job, session);
    if (
      command("herdr", ["--version"], job.checkout).trim() !== "herdr 0.9.0" ||
      !["1.7.0", ...(runtime.delivery ? ["1.10.0"] : [])].includes(
        command("pi", ["--version"], job.checkout).trim(),
      )
    )
      throw new Refused(
        runtime.delivery
          ? "Local delivery requires Herdr 0.9.0 and Pi 1.7.0 or 1.10.0."
          : "Herdr jobs require Herdr 0.9.0 and Pi 1.7.0.",
      );
    const running = agents(call(job, ["agent", "list"])).result.agents;
    if (running.some((item) => item.agent_session?.value === session))
      throw new Refused(
        "Pi already occupies the saved session. Exit the unmanaged restored worker in Herdr before resuming.",
      );
    if (running.some((item) => item.pane_id === pane))
      throw new Refused("The recorded Herdr pane already contains another worker.");
    const view = paneInfo(call(job, ["pane", "get", pane])).result.pane;
    if (view.cwd !== job.checkout || view.foreground_cwd !== job.checkout)
      throw new Refused("Herdr pane checkout does not match the requested checkout.");
    const extension = join(workerAssets(), "herdr-submit.ts");
    if (!existsSync(extension)) throw new Refused("The Caffeine Pi extension is missing.");
    const integration = join(
      process.env.PI_CODING_AGENT_DIR ?? join(homedir(), ".pi/agent"),
      "extensions/herdr-agent-state.ts",
    );
    if (!existsSync(integration))
      throw new Refused("Install Herdr's bundled Pi integration first.");
    command(
      "herdr",
      [
        "--session", runtime.session,
        "agent",
        "start",
        name(job),
        "--kind",
        "pi",
        "--pane",
        pane,
        "--timeout",
        String(runtime.startTimeoutMs),
        "--",
        "--provider",
        runtime.provider,
        "--model",
        runtime.model,
        ...(runtime.delivery
          ? ["--no-context-files", "--no-prompt-templates", "--thinking", runtime.harness === "pi" ? runtime.thinking ?? "off" : "off"]
          : []),
        "--no-mcp",
        "--no-extensions",
        "--no-skills",
        ...(runtime.tools.length ? ["--tools", runtime.tools.join(",")] : ["--no-tools"]),
        "--session",
        session,
        "-e",
        integration,
        "-e",
        extension,
        "--caffeine-worker-socket",
        socket,
        "--caffeine-worker-token",
        token,
        "--caffeine-worker-session",
        session,
      ],
      job.checkout, runtime.startTimeoutMs + 2000,
    );
  },
  async find(job) {
    return (await current(job))?.binding ?? null;
  },
  async observe(job, binding) {
    const observed = await current(job);
    const agrees = observed?.binding.session === binding.session;
    const matches = agrees && observed?.binding.generation === binding.generation;
    const status = observed?.state ?? "unavailable";
    const settled = status === "idle" || status === "done";
    return {
      status: matches
        ? settled && !observed?.ready
          ? "working"
          : status
        : agrees
          ? "needs resume"
          : "unavailable",
      at: new Date().toISOString(),
      send: matches && settled && observed?.ready === true,
    };
  },
  async submit(job, binding, prompt) {
    if (!findAgent(job))
      throw new Refused("Original Herdr Pi session is unavailable or ambiguous.");
    if (!binding.endpoint) throw new Refused("Pi socket binding is missing.");
    const result = piHarness.response(
      await piHarness.request(job, binding.endpoint, { kind: "submit", ...binding, text: prompt }),
    );
    if (result.refused) throw new Refused(result.refused);
    if (!result.submitted) throw new Error("Pi submission has no receipt.");
  },
  receipt: piReceipt,
};

export const herdrManifest = {
  id: "herdr",
  version: "1.0.0",
  apiVersion: 1,
  capabilities: ["runtime"],
} as const satisfies PluginManifest;

export const herdrPlugin = {
  manifest: herdrManifest,
  implementations: { runtime: herdrRuntime },
} satisfies Plugin<typeof herdrManifest>;
