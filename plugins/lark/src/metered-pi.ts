import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import type { TokenUsage } from "./intake-pilot.ts";

type Launch = {
  cwd: string;
  env: NodeJS.ProcessEnv;
  timeout: number;
  input: string;
  signal: AbortSignal;
};

// JSON mode includes streaming events and sometimes images. Consume it line by
// line and return only the final answer, as the normal text-mode launch does.
export async function meteredPi(
  args: string[],
  options: Launch,
  save: (usage: TokenUsage) => void,
) {
  const signal = AbortSignal.any([options.signal, AbortSignal.timeout(options.timeout)]);
  const child = spawn("pi", args, {
    cwd: options.cwd,
    env: options.env,
    signal,
    killSignal: "SIGKILL",
    stdio: ["pipe", "pipe", "pipe"],
  });
  const exited = new Promise<void>((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (code, sig) =>
      code === 0 ? resolve() : reject(new Error("Pi exited: " + (sig ?? code))),
    );
  });
  child.stderr.resume();
  child.stdin.on("error", () => {});
  child.stdin.end(options.input);
  let answer: string | undefined;
  async function consume() {
    for await (const line of createInterface({ input: child.stdout, crlfDelay: Infinity })) {
      if (!line.includes('"message_end"')) continue;
      const event = JSON.parse(line);
      if (event.type !== "message_end" || event.message?.role !== "assistant") continue;
      const { usage, content, stopReason } = event.message;
      if (
        usage &&
        ["input", "output", "cacheRead", "cacheWrite"].every(
          (k) => Number.isSafeInteger(usage[k]) && usage[k] >= 0,
        ) &&
        usage.input + usage.output + usage.cacheRead + usage.cacheWrite > 0
      )
        save(usage);
      if (stopReason !== "stop" || !Array.isArray(content))
        throw new Error("Incomplete Pi decision");
      answer = content
        .filter((p) => p.type === "text")
        .map((p) => p.text)
        .join("\n");
    }
  }
  try {
    await Promise.all([exited, consume()]);
    if (answer === undefined) throw new Error("Pi returned no completed decision");
    return answer;
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
  }
}
