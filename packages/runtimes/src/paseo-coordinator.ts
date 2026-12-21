import { Effect } from "effect";
import { exec } from "@caffeine/core/shared/process";
import type { CoordinatorActions } from "@caffeine/core/intake-task/dispatch-once";
import type { Activity } from "@caffeine/core/intake-task/initial-delivery";

function paseo<A>(args: string[]) {
  return exec("paseo", args, { timeout: 30_000, maxBuffer: 32 * 1024 * 1024 }).pipe(
    Effect.mapError(error => error.cause ?? error),
    Effect.flatMap(stdout => Effect.try({
      try: () => JSON.parse(stdout.replace(/^Using workspace [^\r\n]+\r?\n/, "")) as A,
      catch: cause => cause,
    })),
  );
}

const hostArgs = (host: string | null) => host ? ["--host", host] : [];

export const paseoCoordinator: CoordinatorActions = {
  find(titles, host) {
    return paseo<Array<{ title?: string; name?: string; id?: unknown; agentId?: unknown; workspaceId?: string }>>(
      ["ls", "--all", "--global", "--json", ...hostArgs(host)],
    ).pipe(Effect.flatMap(agents => Effect.try({
      try: () => agents.filter(agent => titles.includes(agent.title ?? agent.name ?? "")),
      catch: cause => cause,
    })));
  },
  launch({ workspace, title, provider, model, effort, token }, host) {
    return paseo<{ agentId?: unknown }>([
      "run",
      "--no-wait",
      "--json",
      ...hostArgs(host),
      "--workspace",
      workspace,
      "--title",
      title,
      "--provider",
      provider,
      "--model",
      model,
      ...(effort === "none" ? [] : ["--thinking", effort]),
      "--mode",
      "auto",
      "Coordinator preflight. Reply exactly READY " + token + ". Use zero tools. Wait for the assignment.",
    ]).pipe(Effect.map(response => response?.agentId));
  },
  send(runId, packet, host) {
    return paseo([
      "send", runId, "--behavior", "queue", "--prompt-file", packet, "--no-wait", "--json", ...hostArgs(host),
    ]);
  },
  activity(runId, host) {
    return paseo<Activity>(["logs", runId, "--tail", "100", "--json", ...hostArgs(host)]);
  },
};
