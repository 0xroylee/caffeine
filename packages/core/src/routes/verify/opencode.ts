import { existsSync } from "node:fs";
import { openReadOnlyDatabase } from "../../shared/sqlite.ts";
import { claim, observation } from "./types.ts";
import { isReadyReply } from "./ready.ts";
import type { Context, Observation } from "./types.ts";
export function observe(ctx: Context, token: string): Observation {
  const result = observation(),
    file = ctx.opencodeDbPath;
  let message: any,
    reason = "database unavailable";
  if (existsSync(file)) {
    result.sources.push(file);
    try {
      const db = openReadOnlyDatabase(file);
      try {
        const parts = db
          .prepare(
            "SELECT p.data AS part, m.data AS message FROM part p JOIN message m ON m.id = p.message_id AND m.session_id = p.session_id WHERE p.session_id = ?",
          )
          .all(ctx.sessionId);
        const matches = parts
          .map((row) => ({
            part: JSON.parse(String(row.part)),
            message: JSON.parse(String(row.message)),
          }))
          .filter(
            (x) =>
              x.part.type === "text" &&
              isReadyReply(x.part.text, token) &&
              x.message.role === "assistant",
          );
        reason = "READY evidence unavailable";
        if (matches.length === 1) {
          message = matches[0]!.message;
        }
      } finally {
        db.close();
      }
    } catch (error) {
      reason = (error as Error).message;
    }
  }
  const errored = message?.error !== null && typeof message?.error === "object";
  if (errored) {
    result.error = String(message.error.name || "OpenCode error");
    result.missing.push(
      { field: "model", reason: result.error },
      { field: "effort", reason: result.error },
    );
  }
  if (message && !errored) {
    result.observed.provider = "opencode";
    result.evidence.provider = "strong";
  }
  if (
    !errored &&
    typeof message?.providerID === "string" &&
    message.providerID &&
    typeof message.modelID === "string" &&
    message.modelID
  )
    claim(result, "model", `${message.providerID}/${message.modelID}`, "OpenCode READY message");
  else if (!errored)
    result.missing.push({ field: "model", reason: message ? "message model unavailable" : reason });
  if (message && !errored) {
    const present = Object.hasOwn(message, "variant");
    if (!present || typeof message.variant === "string")
      claim(
        result,
        "effort",
        present ? message.variant : "none",
        "OpenCode READY variant",
        "opencode-variant",
        present,
      );
    else result.missing.push({ field: "effort", reason: "message variant unavailable" });
  } else if (!errored) result.missing.push({ field: "effort", reason });
  return result;
}
