import { existsSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { claim, observation } from "./types.ts";
import { isReadyReply } from "./ready.ts";
import type { Context, Observation } from "./types.ts";
export function claudeEvidence(runId: string, token: string, model: string, effort: string) {
  const root = join(homedir(), ".paseo", "agents");
  const agents = [];
  for (const d of readdirSync(root, { withFileTypes: true })) {
    if (d.isDirectory()) {
      for (const f of readdirSync(join(root, d.name)))
        if (f === runId + ".json") agents.push(join(root, d.name, f));
    }
  }
  if (agents.length !== 1) {
    throw new Error("Coordinator session evidence unavailable");
  }
  const session = JSON.parse(readFileSync(agents[0]!, "utf8")).runtimeInfo?.sessionId;
  if (typeof session !== "string" || !/^[\w-]+$/.test(session)) {
    throw new Error("Invalid coordinator session");
  }
  const result = readClaude(session, token, homedir());
  if (result.kind === "transcript") throw new Error("Coordinator transcript unavailable");
  if (result.kind === "ready") throw new Error("Coordinator READY evidence unavailable");
  if (result.kind === "request" || result.model !== model || result.effort !== effort)
    throw new Error("Coordinator effective route is unverified");
}
export function readClaude(session: string, token: string, home: string, requireKey = false) {
  const projects = join(home, ".claude", "projects");
  const files: string[] = [];
  for (const d of readdirSync(projects, { withFileTypes: true })) {
    if (d.isDirectory()) {
      const f = join(projects, d.name, session + ".jsonl");
      if (existsSync(f)) files.push(f);
    }
  }
  if (files.length !== 1) return { kind: "transcript" as const };
  const data = readFileSync(files[0]!, "utf8")
    .trim()
    .split("\n")
    .map((line: string) => JSON.parse(line));
  const found = data.filter(
    (x: any) =>
      x.type === "assistant" &&
      !x.isSidechain &&
      Array.isArray(x.message?.content) &&
      isReadyReply(
        x.message.content
          .filter((c: any) => c.type === "text")
          .map((c: any) => c.text)
          .join(""),
        token,
      ),
  );
  if (found.length !== 1) return { kind: "ready" as const, file: files[0]! };
  if (requireKey && (typeof found[0].requestRef !== "string" || !found[0].requestRef.trim()))
    return { kind: "request" as const, file: files[0]! };
  const request = data.filter((x: any) => x.type === "api-request" && x.id === found[0].requestRef);
  if (request.length !== 1) return { kind: "request" as const, file: files[0]! };
  return {
    kind: "found" as const,
    model: found[0].message.model,
    effort: request[0].params?.output_config?.effort,
    file: files[0]!,
  };
}
export function observe(ctx: Context, token: string): Observation {
  const result = observation();
  let ready: any,
    request: any,
    reason = "transcript unavailable";
  try {
    const projects = join(ctx.home, ".claude", "projects");
    const files = readdirSync(projects, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => join(projects, d.name, ctx.sessionId + ".jsonl"))
      .filter(existsSync);
    result.sources.push(...files);
    if (files.length === 1) {
      const data = readFileSync(files[0]!, "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));
      const found = data.filter(
        (x) =>
          x.type === "assistant" &&
          !x.isSidechain &&
          Array.isArray(x.message?.content) &&
          isReadyReply(
            x.message.content
              .filter((c: any) => c.type === "text")
              .map((c: any) => c.text)
              .join(""),
            token,
          ),
      );
      reason = "READY evidence unavailable";
      if (found.length === 1) {
        const ref = found[0].requestRef;
        reason = "request key unavailable";
        if (typeof ref === "string" && ref.trim()) {
          ready = found[0];
          result.observed.provider = "claude";
          result.evidence.provider = "strong";
          const requests = data.filter((x) => x.type === "api-request" && x.id === ref);
          reason = "request evidence unavailable";
          if (requests.length === 1) request = requests[0];
        }
      }
    }
  } catch (error) {
    reason = (error as Error).message;
  }
  if (typeof ready?.message?.model === "string" && ready.message.model)
    claim(result, "model", ready.message.model, "Claude READY message");
  else result.missing.push({ field: "model", reason: ready ? "READY model unavailable" : reason });
  const effort = request?.params?.output_config?.effort;
  if (typeof effort === "string" && effort) claim(result, "effort", effort, "Claude api-request");
  else
    result.missing.push({
      field: "effort",
      reason: request ? "request effort unavailable" : reason,
    });
  return result;
}
