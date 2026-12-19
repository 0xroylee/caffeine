import { join } from "node:path";
import { existsSync, readdirSync } from "node:fs";
import { filesUnder, logRows, rows } from "./files.ts";
import { claim, observation } from "./types.ts";
import { isReadyReply } from "./ready.ts";
import type { Context, Observation } from "./types.ts";
export function observe(ctx: Context, token: string): Observation {
  const result = observation();
  const files = [
    join(ctx.home, ".codex", "sessions"),
    join(ctx.home, ".codex", "archived_sessions"),
  ]
    .flatMap(filesUnder)
    .filter((f) => /rollout-.*\.jsonl$/.test(f) && f.endsWith(`-${ctx.sessionId}.jsonl`));
  result.sources.push(...files);
  let context: any;
  let reason = "rollout unavailable";
  if (files.length === 1) {
    try {
      const data = rows(files[0]!);
      const completed = data.filter(
        (x) =>
          x.type === "event_msg" &&
          x.payload?.type === "task_complete" &&
          isReadyReply(x.payload.last_agent_message, token),
      );
      reason = "READY evidence unavailable";
      if (completed.length === 1) {
        const turn = completed[0].payload.turn_id;
        reason = "turn key unavailable";
        if (typeof turn === "string" && turn.trim()) {
          const contexts = data.filter(
            (x) => x.type === "turn_context" && x.payload?.turn_id === turn,
          );
          reason = "turn context unavailable";
          if (contexts.length === 1) {
            context = contexts[0].payload;
            result.observed.provider = "codex";
            result.evidence.provider = "strong";
          }
        }
      }
    } catch (error) {
      reason = (error as Error).message;
    }
  }
  for (const field of ["model", "effort"] as const) {
    if (typeof context?.[field] === "string" && context[field])
      claim(result, field, context[field], "Codex READY turn_context");
    else
      result.missing.push({
        field,
        reason: context ? `turn context ${field} unavailable` : reason,
      });
  }
  let logs: string[] = [];
  try {
    logs = (existsSync(ctx.daemonLogDir) ? readdirSync(ctx.daemonLogDir) : [])
      .map((f) => join(ctx.daemonLogDir, f))
      .filter((f) => /(?:^|\/)(?:daemon|.*-daemon)\.log$/.test(f));
  } catch {
    result.missing.push({
      field: "fast",
      reason: "daemon log directory unavailable",
      required: true,
    });
  }
  let matches = 0;
  for (const file of logs) {
    try {
      for (const row of logRows(file)) {
        if (
          row.msg === "Starting Codex app-server turn" &&
          row.agentId === ctx.agentId &&
          row.threadId === ctx.sessionId
        ) {
          result.observed.provider = "codex";
          result.evidence.provider = "strong";
          matches++;
          claim(
            result,
            "fast",
            row.serviceTier === "priority" || row.serviceTier === "fast",
            `Codex daemon turn (serviceTier ${String(row.serviceTier)})`,
          );
          if (!result.sources.includes(file)) result.sources.push(file);
        }
      }
    } catch {
      result.missing.push({
        field: "fast",
        reason: `daemon log unavailable: ${file}`,
        required: true,
      });
    }
  }
  if (!matches) result.missing.push({ field: "fast", reason: "Fast evidence unavailable" });
  return result;
}
