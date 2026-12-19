import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { Refused } from "@caffeine/core/jobs/runtime";
import { readClaude } from "@caffeine/core/routes/verify/claude";
import type { TurnHarness } from "./turn-harness.ts";
import { nativeRows, nativePlanning, requestedReads, readMatch, routeMismatch } from "./turn-harness.ts";

function sessionId(id: string) {
  const raw = id.slice(2);
  return [raw.slice(0, 8), raw.slice(8, 12), raw.slice(12, 16), raw.slice(16, 20), raw.slice(20)].join("-");
}

export const claudeHarness: TurnHarness = {
  command(profile, job, session, prompt, ready) {
    const review = profile.delivery?.role === "reviewer" || nativePlanning(prompt);
    const tools = ready ? "" : review ? "Read,Glob,Grep" : "Read,Glob,Grep,Edit,Write";
    return ["claude", "-p", ...(session ? ["--resume", session] : ["--session-id", sessionId(job.id)]),
      "--model", profile.model, "--effort", profile.effort!, "--safe-mode", ...(review ? ["--restricted"] : []),
      "--strict-mcp-config",
      "--mcp-config", '{"mcpServers":{}}', "--tools", tools,
      "--permission-mode", review || ready ? "dontAsk" : "acceptEdits",
      ...(profile.delivery && review && !ready ? ["--add-dir", profile.delivery.run] : []), "--", prompt];
  },
  ready(profile, job, token) {
    const session = sessionId(job.id);
    const observed = readClaude(session, token, homedir(), true);
    if (observed.kind !== "found") return;
    routeMismatch(profile, observed.model, observed.effort);
    return { session, file: observed.file };
  },
  readyAccepted(job, token, _output, prompt) {
    const session = sessionId(job.id);
    const transcript = readClaude(session, token, homedir(), true);
    if (!("file" in transcript)) return false;
    return nativeRows(transcript.file).filter(row => row.type === "user" && !row.isSidechain &&
      row.sessionId === session && row.cwd === job.checkout && row.message?.content === prompt).length === 1;
  },
  reply(profile, job, session, file, prompt) {
    const data = nativeRows(file);
    const indices = data.flatMap((row, i) => row.type === "user" && !row.isSidechain &&
      row.sessionId === session && row.cwd === job.checkout && row.message?.content === prompt ? [i] : []);
    if (indices.length !== 1) return;
    const tail = data.slice(indices[0]! + 1);
    const end = tail.findIndex(row => row.type === "user" && typeof row.message?.content === "string");
    const turn = tail.slice(0, end < 0 ? undefined : end).filter(row =>
      row.type === "assistant" && !row.isSidechain && row.cwd === job.checkout && row.sessionId === session);
    const last = turn.at(-1);
    if (!last || last.message?.stop_reason === "tool_use" || !last.requestRef) return { accepted: true };
    const requests = data.filter(row => row.type === "api-request" && row.id === last.requestRef && row.sessionId === session);
    if (requests.length !== 1) return { accepted: true };
    routeMismatch(profile, last.message.model, requests[0].params?.output_config?.effort);
    const input = data[indices[0]!]!;
    const ancestors = new Map(tail.slice(0, end < 0 ? undefined : end)
      .filter(row => typeof row.uuid === "string").map(row => [row.uuid, row]));
    const branch: any[] = [];
    const visited = new Set<string>();
    let parent = last.parentUuid;
    if (typeof input.uuid !== "string") throw new Refused("Missing native Claude prompt identity.");
    while (typeof parent === "string" && parent !== input.uuid && !visited.has(parent)) {
      visited.add(parent);
      const row = ancestors.get(parent);
      if (!row || row.isSidechain || row.cwd !== job.checkout || row.sessionId !== session) break;
      branch.push(row);
      parent = row.parentUuid;
    }
    if (parent !== input.uuid) throw new Refused("Claude reply does not descend from the exact saved prompt.");
    const blocks = (row: any) => Array.isArray(row.message?.content) ? row.message.content : [];
    const calls = [last, ...branch].filter(row => row.type === "assistant").flatMap(blocks)
      .filter(block => block.type === "tool_use");
    if ((profile.delivery?.role === "reviewer" || nativePlanning(prompt)) && calls.some(call => !["Read", "Glob", "Grep"].includes(call.name)))
      throw new Refused("The Claude reviewer used a tool outside the read-only allowlist.");
    const successful = new Set(branch.filter(row => row.type === "user").flatMap(blocks)
      .filter(block => block.type === "tool_result" && block.is_error !== true && typeof block.tool_use_id === "string")
      .map(block => block.tool_use_id));
    const reads = calls.filter(call => call.name === "Read" && successful.has(call.id)).map(call => call.input?.file_path);
    const text = (last.message?.content ?? []).filter((block: { type: string }) => block.type === "text")
      .map((block: { text: string }) => block.text).join("");
    if (!text.trim()) return { accepted: true };
    return { accepted: true, reply: text, missingRead: requestedReads(prompt).some(path => !readMatch(reads, path)) };
  },
  output(file) {
    return existsSync(file) ? readFileSync(file, "utf8").trim() : undefined;
  },
};
