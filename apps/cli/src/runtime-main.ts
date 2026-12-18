import { resolveBaseline, resolveConfig, resolveLocalConfig } from "@caffeine/core/intake-task/repo-config";
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import {
  checkTarget,
  deliveryRuntime,
  IncompatibleRuntime,
  selectRuntime,
} from "@caffeine/core/shared/runtime-selection";
import { workerSettings, localProfile, Refused } from "@caffeine/core/jobs/runtime";

const usage = `Usage: caffeine runtime check [--for delivery|local|job] [--runtime NAME] [--json]
       caffeine runtime check --repo DIR [--base COMMIT] [--task FILE | --runtime NAME] [--json]
       caffeine runtime check --pin FILE [--json]
Check Caffeine adapter support and local job settings without contacting a host.
Use --for local for a reviewed local diff. Delivery defaults to Paseo. A saved delivery pin takes precedence on resume.`;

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
      help: { type: "boolean", short: "h" },
    },
  });
  if (values.help || process.argv.length === 2) console.log(usage);
  else {
    const purpose = values.for ?? "delivery";
    if (
      positionals.length !== 1 ||
      positionals[0] !== "check" ||
      (purpose !== "delivery" && purpose !== "job" && purpose !== "local")
    )
      throw new Error(usage);
    if ((values.base !== undefined || values.task !== undefined) && !values.repo)
      throw new Error("--base and --task require --repo.");
    const select = (value: unknown = "paseo") =>
      purpose === "local" ? selectRuntime(value, "local") : deliveryRuntime(value);
    let runtime;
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
      runtime = select(pin.runtime);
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
      const resolve = purpose === "local" ? resolveLocalConfig : resolveConfig;
      const settings = resolve(repo, base, task);
      checkTarget(purpose, settings.workflow_policy?.delivery?.target);
      runtime = select(settings.runtime);
    } else if (purpose !== "job") {
      runtime = select(values.runtime);
    } else {
      const settings = workerSettings();
      runtime = selectRuntime(values.runtime ?? settings.selected, "job");
      if (!settings[runtime].enabled)
        throw new IncompatibleRuntime(runtime + " is disabled in workers.yaml.");
    }
    if (purpose === "local" && runtime !== "paseo") localProfile(runtime);
    const operation =
      purpose === "delivery"
        ? "managed delivery"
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
