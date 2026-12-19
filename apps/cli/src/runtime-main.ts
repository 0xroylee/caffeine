import { spawnSync } from "node:child_process";
import { createInterface } from "node:readline";
import { linkedRuntime, readHost, writeHost } from "@caffeine/core/host/settings";
import { resolveBaseline, resolveDeliveryCapability, resolveLocalConfig, resolveLocalDelivery, nativeDeliveryRoutes } from "@caffeine/core/intake-task/repo-config";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import {
  capabilities,
  checkTarget,
  deliveryRuntime,
  IncompatibleRuntime,
  selectRuntime,
  runtimeName,
  type RuntimeName,
} from "@caffeine/core/shared/runtime-selection";
import { workerSettings, localProfile, nativeWorkerProfile, Refused } from "@caffeine/core/jobs/runtime";

const usage = `Usage: caffeine runtime list [--json]
       caffeine runtime link [paseo|herdr|orca|later] [--json]
       caffeine runtime check [--for delivery|local|job] [--runtime NAME] [--json]
       caffeine runtime check --repo DIR [--base COMMIT] [--task FILE | --runtime NAME] [--json]
       caffeine runtime check --pin FILE [--json]
Check Caffeine adapter support and local job settings without contacting a host.
Use --for local for a reviewed local diff. Delivery defaults to Paseo when no runtime is selected.
Herdr and Orca support same-repository PR delivery with a confirmed handoff. Saved delivery pins take precedence on resume.`;

const names = Object.keys(capabilities) as RuntimeName[];
const hint = "Runtime not linked. Run caffeine runtime link.";

function detect(runtime: RuntimeName) {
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

function list(json: boolean) {
  const host = readHost();
  const decision = host.status === "ok" ? host.value.runtime : undefined;
  const runtimes = names.map(runtime => ({
    runtime,
    linked: decision?.default === runtime,
    operations: Object.keys(capabilities[runtime]).filter(operation =>
      capabilities[runtime][operation as keyof typeof capabilities.paseo]),
    ...detect(runtime),
  }));
  if (json) {
    console.log(JSON.stringify({
      status: host.status, path: host.path, decided: decision?.decided ?? false,
      default: decision?.default ?? null,
      ...(host.status === "needs-repair" ? { reason: host.reason } : {}),
      runtimes,
    }));
    return;
  }
  for (const item of runtimes)
    console.log(`${item.runtime}${item.linked ? " (linked)" : ""}: ${item.detected ? item.version : item.reason} [${item.operations.join(", ")}]`);
  if (host.status === "needs-repair")
    console.log(`Host settings need repair at ${host.path}: ${host.reason}`);
  else if (!decision?.decided) console.log(hint);
  else if (decision.default === null) console.log("Runtime setup deferred.");
}

async function link(request: string | undefined, json: boolean, install: boolean) {
  let choice = request;
  if (install || choice === undefined) {
    const host = readHost();
    if (host.status === "needs-repair")
      throw new IncompatibleRuntime(`Host settings need repair at ${host.path}: ${host.reason}`);
    if (install && host.status === "ok" && host.value.runtime?.decided) return;
    const configured = install ? process.env.CAFFEINE_RUNTIME : undefined;
    if (configured === "later" || names.some(name => name === configured)) choice = configured;
    else if (json || !process.stdin.isTTY || !process.stdout.isTTY || (install && process.env.CI !== undefined)) {
      console.log(json ? JSON.stringify({ message: hint }) : hint);
      return;
    } else {
      for (const name of names) {
        const tool = detect(name);
        console.log(tool.detected ? `${name}: ${tool.version}` : tool.reason);
      }
      const input = createInterface({ input: process.stdin, output: process.stdout, terminal: false });
      try {
        input.setPrompt("Default runtime [1 Paseo, 2 Herdr, 3 Orca, 4 Set up later]: ");
        input.prompt();
        for await (const line of input) {
          const answer = line.trim().toLowerCase();
          choice = names[Number(answer) - 1] ?? (answer === "4" || answer === "" ? "later" : answer);
          break;
        }
        if (choice === undefined) {
          console.log(hint);
          return;
        }
      } finally {
        input.close();
      }
    }
  }
  const runtime = choice === "later" ? null : runtimeName(choice);
  const { path } = writeHost(value => ({ ...value, runtime: { default: runtime, decided: true } }));
  const tool = runtime && detect(runtime);
  const warning = tool && !tool.detected ? tool.reason : undefined;
  if (json) console.log(JSON.stringify({ runtime, decided: true, path, warning }));
  else {
    console.log(runtime ? `Linked ${runtime} in ${path}.` : `Deferred runtime setup in ${path}.`);
    if (warning) console.error(`Warning: ${warning}`);
  }
}

const json = process.argv.slice(2).includes("--json");
try {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      for: { type: "string" },
      runtime: { type: "string" },
      repo: { type: "string" },
      base: { type: "string" },
      task: { type: "string" },
      pin: { type: "string" },
      json: { type: "boolean" },
      "install-setup": { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
  });
  if (values.help || process.argv.length === 2) console.log(usage);
  else if (positionals[0] === "list" || positionals[0] === "link") {
    const command = positionals[0];
    if (Object.keys(values).some(key => key !== "json" && !(command === "link" && key === "install-setup")))
      throw new Error(usage);
    if (command === "list" && positionals.length === 1) list(json);
    else if (command === "link" && positionals.length <= 2 && (!values["install-setup"] || positionals.length === 1))
      await link(positionals[1], json, !!values["install-setup"]);
    else throw new Error(usage);
  } else {
    const purpose = values.for ?? "delivery";
    if (
      positionals.length !== 1 ||
      positionals[0] !== "check" ||
      values["install-setup"] ||
      (purpose !== "delivery" && purpose !== "job" && purpose !== "local")
    )
      throw new Error(usage);
    if ((values.base !== undefined || values.task !== undefined) && !values.repo)
      throw new Error("--base and --task require --repo.");
    const select = (value: unknown = "paseo") =>
      purpose === "local" ? selectRuntime(value, "local") : deliveryRuntime(value);
    let runtime;
    let native = false;
    if (values.pin !== undefined) {
      if (purpose === "job" || values.runtime !== undefined || values.repo !== undefined)
        throw new Error("Use --pin alone to check an existing delivery.");
      const pin = JSON.parse(readFileSync(values.pin, "utf8"));
      if (
        !Array.isArray(pin?.required_checks) &&
        !(pin?.routes && typeof pin.routes === "object" && !Array.isArray(pin.routes))
      )
        throw new Error("Expected a saved delivery settings or routes pin.");
      checkTarget(purpose, pin.workflow_policy?.delivery?.target);
      const hostPr = purpose === "delivery" && pin.workflow_policy?.delivery?.target === "pr";
      runtime = hostPr ? selectRuntime(pin.runtime ?? "paseo", "delivery") : select(pin.runtime);
      if ((purpose === "local" || hostPr) && runtime !== "paseo") {
        const peer = join(dirname(values.pin), "routes.json");
        const routes = pin.routes ? pin : existsSync(peer) ? JSON.parse(readFileSync(peer, "utf8")) : undefined;
        native = !!routes?.routes && routes.runtime === runtime &&
          (routes.nativePolicy === runtime || (routes === pin && !!nativeDeliveryRoutes(routes.routes, false))) &&
          (routes === pin || (Array.isArray(pin.required_checks) && routes.baseline_commit === pin.baseline_commit));
      }
    } else if (values.repo !== undefined) {
      if (
        !values.repo ||
        purpose === "job" ||
        (values.task !== undefined && values.runtime !== undefined)
      )
        throw new Error(usage);
      const { repo, base } = resolveBaseline(values.repo, values.base);
      const task =
        values.task === undefined
          ? {
              requiredChecks: [],
              ...(values.runtime === undefined ? {} : { runtime: values.runtime }),
            }
          : JSON.parse(readFileSync(values.task, "utf8"));
      const settings = purpose === "local"
        ? resolveLocalConfig(repo, base, task, undefined, linkedRuntime)
        : resolveDeliveryCapability(repo, base, task, linkedRuntime);
      checkTarget(purpose, settings.workflow_policy?.delivery?.target);
      runtime = selectRuntime(settings.runtime ?? "paseo", purpose);
      native = purpose === "local" && runtime !== "paseo" && !!resolveLocalDelivery(repo, base, task, linkedRuntime).native;
    } else if (purpose !== "job") {
      runtime = selectRuntime(values.runtime ?? linkedRuntime() ?? "paseo", purpose);
    } else {
      const settings = workerSettings(undefined, values.runtime === undefined ? "default" : selectRuntime(values.runtime, "job"));
      runtime = selectRuntime(values.runtime ?? settings.selected, "job");
      if (!settings[runtime].enabled)
        throw new IncompatibleRuntime(runtime + " is disabled in workers.yaml.");
    }
    if (purpose === "local" && runtime !== "paseo") {
      if (native) nativeWorkerProfile(runtime);
      else localProfile(runtime);
      if (values.pin === undefined) {
        const tool = detect(runtime);
        if (!tool.detected) throw new IncompatibleRuntime(tool.reason);
      }
    }
    const operation =
      purpose === "delivery"
        ? runtime === "paseo" ? "managed delivery" : "same-repository PR delivery"
        : purpose === "local"
          ? "reviewed local delivery"
          : runtime === "herdr"
            ? "local Pi jobs"
            : "local jobs";
    console.log(
      json
        ? JSON.stringify({ runtime, purpose, compatible: true })
        : `${runtime} supports ${operation}.`,
    );
  }
} catch (cause) {
  const error = cause instanceof Error ? cause.message : "Cannot check runtime.";
  if (json) console.log(JSON.stringify({ compatible: false, error }));
  else console.error(error);
  process.exitCode = cause instanceof IncompatibleRuntime || cause instanceof Refused ? 3 : 1;
}
