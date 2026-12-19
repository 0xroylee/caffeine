import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { observe } from "@caffeine/core/routes/verify/codex";
import { Refused } from "@caffeine/core/jobs/runtime";
import { nativeRows, nativePlanning, requestedReads, routeMismatch } from "./turn-harness.ts";
import type { TurnHarness } from "./turn-harness.ts";
import { quote } from "./turn-host.ts";

function text(row: any): string {
  return (Array.isArray(row?.content) ? row.content : []).map((block: any) => block.text ?? "").join("");
}

function readCommand(commands: any[], path: string) {
  // Only a successful whole-file read of the exact requested path counts.
  return commands.some(item => item.type === "command_execution" && item.exit_code === 0 &&
    [path, quote(path), JSON.stringify(path)].some(arg =>
      [`cat ${arg}`, `cat -- ${arg}`].some(read =>
        item.command === read || item.command === "/bin/zsh -lc " + quote(read) ||
        item.command === "/bin/bash -lc " + quote(read))));
}

export const codexHarness: TurnHarness = {
  command(profile, _job, session, prompt, ready) {
    const sandbox = ready || profile.delivery?.role === "reviewer" || nativePlanning(prompt) ? "read-only" : "workspace-write";
    // resume does not accept --sandbox. Apply the same sandbox using the config override.
    return ["codex", "exec", ...(session ? ["resume"] : ["--sandbox", sandbox]),
      "--json", "--ignore-user-config", "--ignore-rules", "-m", profile.model,
      "-c", `model_reasoning_effort=${profile.effort}`, "-c", `sandbox_mode="${sandbox}"`,
      "-c", 'approval_policy="never"', "-c", "sandbox_workspace_write.network_access=false",
      "-c", "features.hooks=false",
      "-c", "sandbox_workspace_write.exclude_tmpdir_env_var=true", "-c", "sandbox_workspace_write.exclude_slash_tmp=true", ...(session ? [session] : []), "--", prompt];
  },
  ready(profile, job, token, output) {
    if (!existsSync(output)) return;
    const stream = nativeRows(output);
    const started = stream.filter(row => row.type === "thread.started");
    const session = started[0]?.thread_id;
    if (started.length !== 1 || typeof session !== "string" || !/^[a-f0-9-]{36}$/.test(session)) return;
    const observed = observe({
      home: homedir(), paseoAgentsDir: "", opencodeDbPath: "", agentId: job.id, sessionId: session, daemonLogDir: join(output, "absent"),
    }, token);
    if (!observed.observed.model || !observed.observed.effort || observed.sources.length !== 1) return;
    routeMismatch(profile, observed.observed.model, observed.observed.effort);
    return { session, file: observed.sources[0]! };
  },
  readyAccepted(job, token, output, prompt) {
    if (!existsSync(output)) return false;
    const started = nativeRows(output).filter(row => row.type === "thread.started");
    const session = started[0]?.thread_id;
    if (started.length !== 1 || typeof session !== "string" || !/^[a-f0-9-]{36}$/.test(session)) return false;
    const { sources } = observe({
      home: homedir(), paseoAgentsDir: "", opencodeDbPath: "", agentId: job.id, sessionId: session,
      daemonLogDir: join(output, "absent"),
    }, token);
    if (sources.length !== 1) return false;
    const rows = nativeRows(sources[0]!);
    return rows.filter(row => row.type === "session_meta" && row.payload?.id === session && row.payload?.cwd === job.checkout).length === 1 &&
      rows.filter(row => row.type === "response_item" && row.payload?.role === "user" && text(row.payload) === prompt).length === 1;
  },
  reply(profile, job, session, file, prompt, output) {
    const data = nativeRows(file);
    const metadata = data.filter(row => row.type === "session_meta");
    if (metadata.length !== 1 || metadata[0].payload?.id !== session || metadata[0].payload?.cwd !== job.checkout)
      throw new Refused("Codex rollout does not match the pinned session and checkout.");
    const matches = data.flatMap((row, i) => row.type === "response_item" && row.payload?.role === "user" &&
      text(row.payload) === prompt ? [i] : []);
    if (matches.length !== 1) return;
    const match = matches[0]!;
    const start = data.findLastIndex((row, index) => index < match && row.type === "event_msg" && row.payload?.type === "task_started");
    if (start < 0) return { accepted: true };
    const turnId = data[start]?.payload?.turn_id;
    if (!turnId) return { accepted: true };
    const tail = data.slice(start + 1);
    const next = tail.findIndex(row => row.type === "event_msg" && row.payload?.type === "task_started");
    const turn = tail.slice(0, next < 0 ? undefined : next);
    const context = turn.filter(row => row.type === "turn_context" && row.payload?.turn_id === turnId);
    if (context.length !== 1) return { accepted: true };
    const observed = context[0].payload;
    routeMismatch(profile, observed.model, observed.effort);
    if (observed.cwd !== job.checkout || observed.approval_policy !== "never" ||
        ((profile.delivery?.role === "reviewer" || nativePlanning(prompt)) && observed.sandbox_policy?.type !== "read-only"))
      throw new Refused("Codex turn did not use the pinned checkout and reviewer sandbox.");
    const complete = turn.filter(row => row.type === "event_msg" && row.payload?.type === "task_complete" && row.payload.turn_id === turnId);
    const answers = turn.filter(row => row.type === "response_item" && row.payload?.role === "assistant" && row.payload.phase === "final_answer");
    if (complete.length !== 1 || answers.length !== 1 || !existsSync(output)) return { accepted: true };
    const reply = text(answers[0].payload);
    if (!reply || complete[0].payload.last_agent_message !== reply) return { accepted: true };
    const stream = nativeRows(output);
    const items = stream.filter(row => row.type === "item.completed").map(row => row.item);
    const reads = requestedReads(prompt);
    return { accepted: true, reply, missingRead: reads.some(path => !readCommand(items, path)) };
  },
  output(file) {
    if (!existsSync(file)) return;
    const stream = nativeRows(file);
    if (stream.filter(row => row.type === "turn.completed").length !== 1) return;
    const items = stream.filter(row => row.type === "item.completed" && row.item?.type === "agent_message");
    const answer = items.filter(row => row.item.phase === "final_answer");
    const last = answer.length ? answer : items;
    if (last.length === 1 && typeof last[0].item.text === "string") return last[0].item.text.trim();
  },
};
