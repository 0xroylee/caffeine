import { join } from "node:path";
import { filesUnder, rows } from "./files.ts";
import { claim, observation } from "./types.ts";
import { isReadyReply } from "./ready.ts";
import type { Context, Observation } from "./types.ts";
export function observe(ctx: Context, token: string): Observation {
  const result = observation();
  const files = filesUnder(join(ctx.home, ".pi", "agent", "sessions")).filter((f) =>
    f.endsWith(`_${ctx.sessionId}.jsonl`),
  );
  result.sources.push(...files);
  let message: any,
    mc: any,
    tc: any,
    reason = "session unavailable";
  if (files.length === 1) {
    try {
      const data = rows(files[0]!);
      const indexes = data.flatMap((x, i) =>
        x.type === "message" &&
        x.message?.role === "assistant" &&
        Array.isArray(x.message.content) &&
        isReadyReply(
          x.message.content
            .filter((c: any) => c.type === "text")
            .map((c: any) => c.text)
            .join(""),
          token,
        )
          ? [i]
          : [],
      );
      reason = "READY evidence unavailable";
      if (indexes.length === 1) {
        const i = indexes[0]!;
        message = data[i].message;
        result.observed.provider = "pi";
        result.evidence.provider = "strong";
        // A matching historical turn cannot certify a session that changed since READY.
        const later = data.slice(i + 1);
        const model = later.findLast(x => x.type === "model_change");
        const effort = later.findLast(x => x.type === "thinking_level_change");
        if (model) claim(result, "model", `${model.provider}/${model.modelId}`, "Pi current model_change");
        if (effort) claim(result, "effort", effort.thinkingLevel, "Pi current thinking_level_change");
        mc = data
          .slice(0, i)
          .filter((x) => x.type === "model_change")
          .at(-1);
        tc = data
          .slice(0, i)
          .filter((x) => x.type === "thinking_level_change")
          .at(-1);
      }
    } catch (error) {
      reason = (error as Error).message;
    }
  }
  if (
    typeof message?.provider === "string" &&
    message.provider &&
    typeof message.model === "string" &&
    message.model
  )
    claim(result, "model", `${message.provider}/${message.model}`, "Pi READY message");
  else
    result.missing.push({ field: "model", reason: message ? "READY model unavailable" : reason });
  if (typeof message?.thinkingLevel === "string" && message.thinkingLevel)
    claim(result, "effort", message.thinkingLevel, "Pi READY message");
  else
    result.missing.push({ field: "effort", reason: message ? "READY effort unavailable" : reason });
  if (
    typeof mc?.provider === "string" &&
    mc.provider &&
    typeof mc.modelId === "string" &&
    mc.modelId
  )
    claim(result, "model", `${mc.provider}/${mc.modelId}`, "Pi model_change");
  else
    result.missing.push({ field: "model", reason: message ? "model_change unavailable" : reason });
  if (typeof tc?.thinkingLevel === "string" && tc.thinkingLevel)
    claim(result, "effort", tc.thinkingLevel, "Pi thinking_level_change");
  else
    result.missing.push({
      field: "effort",
      reason: message ? "thinking_level_change unavailable" : reason,
    });
  return result;
}
