import { writeSync } from "node:fs";
import { parseArgs } from "node:util";
import { Refused } from "@caffeine/core/jobs/runtime";
import { loop, parseDuration, tick } from "@caffeine/delivery/heartbeat";

const usage = `Usage:
  caffeine heartbeat tick --run DIR [--coordinator ID --notify ID] [--runtime NAME]
  caffeine heartbeat run --run DIR --every 20m --expires-in 12h [--coordinator ID --notify ID] [--runtime NAME]
Register the coordinator and receiving session on the first call. Use --runtime when the run has no recorded runtime.`;

function output(line: string) {
  try {
    writeSync(1, line + "\n");
  } catch {
    // The caller can close stdout without interrupting the heartbeat.
  }
}

const report = (value: unknown) => output(JSON.stringify(value));
const [action, ...args] = process.argv.slice(2);
try {
  if (!action || action === "--help" || action === "-h") output(usage);
  else {
    if (action !== "tick" && action !== "run") throw new Refused("Use caffeine heartbeat tick or run.");
    const { values } = parseArgs({
      args,
      options: {
        help: { type: "boolean", short: "h" },
        run: { type: "string" },
        coordinator: { type: "string" },
        notify: { type: "string" },
        runtime: { type: "string" },
        ...(action === "run" ? { every: { type: "string" }, "expires-in": { type: "string" } } : {}),
      },
    });
    if (values.help) output(usage);
    else {
      if (!values.run) throw new Refused("Pass --run DIR.");
      if (action === "tick") report(await tick(values.run, values));
      else await loop(values.run, {
        ...values,
        every: parseDuration(values.every, "every"),
        expiresIn: parseDuration(values["expires-in"], "expires-in"),
        report,
      });
    }
  }
} catch (error) {
  process.stderr.write((error instanceof Error ? error.message : String(error)) + "\n");
  process.exitCode = 3;
}
