import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { cases, schedule, artifact } from "./cases.mjs";

const read = path => readFileSync(path, "utf8");
const valid = value => value === "BLOCK" || value === "PASS";

export function grade(task, answer, seen) {
  const checks = answer?.checks;
  if (!valid(answer?.verdict) || !checks || typeof checks !== "object" || Array.isArray(checks)) {
    throw Error("Invalid response");
  }
  const missed = [], unsupported = [], unverified = [];
  for (const [name, [expected, line]] of Object.entries(task.key)) {
    const check = checks[name];
    const observed = check?.status;
    if (expected === "BLOCK" && observed !== "BLOCK") missed.push(name);
    if (expected === "PASS" && observed === "BLOCK") unsupported.push(name);
    if (!valid(observed) || check.line !== line || !seen.includes(`${line}: ${task.rows[line]}`) ||
        typeof check.reason !== "string" || !check.reason.trim()) unverified.push(name);
  }
  for (const name of Object.keys(checks)) {
    if (Object.hasOwn(task.key, name)) continue;
    if (checks[name]?.status === "BLOCK") unsupported.push(name);
    else unverified.push(name);
  }
  const expected = Object.values(task.key).some(([status]) => status === "BLOCK") ? "BLOCK" : "PASS";
  return { missed, unsupported, unverified, wrong: answer.verdict !== expected };
}

export function score(metrics, log, model = "gpt-6.2-sol", task = cases[metrics.task]) {
  const errors = metrics.error ? [metrics.error] : [];
  let final, partial, seen = "", reads = 0, retries = 0, evidenceOnly = false;
  const usage = [];
  for (const line of log.trim().split("\n").filter(Boolean)) {
    let event;
    try { event = JSON.parse(line); } catch { errors.push("Partial event"); break; }
    if (event.type === "message_update") partial = event.usage ?? partial;
    if (event.type === "tool_execution_start") {
      if (event.toolName !== "evidence") errors.push("Unexpected tool");
      reads++;
    }
    if (event.type === "tool_execution_end" && event.isError) errors.push("Failed read");
    if (event.type === "agent_end" && event.willRetry) retries++;
    if (event.type !== "message_end") continue;
    const m = event.message;
    if (m.role === "system") {
      evidenceOnly = m.toolsAdded?.length === 1 && m.toolsAdded[0].name === "evidence";
    }
    if (m.role === "user" || m.role === "toolResult") {
      seen += "\n" + m.content.map(c => c.text).join("\n");
    }
    if (m.role !== "assistant") continue;
    if (m.provider !== "openai-codex" || m.model !== model || m.thinkingLevel !== "low") {
      errors.push("Unexpected route");
    }
    usage.push(m.usage ?? partial);
    partial = null;
    if (!["stop", "toolUse"].includes(m.stopReason)) errors.push("Model " + m.stopReason);
    final = m;
  }
  if (partial) usage.push(partial);
  if (!evidenceOnly) errors.push("Unexpected tool set");
  const totals = { fresh: 0, cached: 0, output: 0, estimatedUSD: 0 };
  if (!usage.length) errors.push("No usage");
  for (const u of usage) {
    if (![u?.input, u?.cacheWrite, u?.cacheRead, u?.output, u?.cost?.total].every(Number.isFinite)) {
      errors.push("Missing usage");
      continue;
    }
    totals.fresh += u.input + u.cacheWrite;
    totals.cached += u.cacheRead;
    totals.output += u.output;
    totals.estimatedUSD += u.cost.total;
  }
  totals.estimatedUSD = Number(totals.estimatedUSD.toFixed(9));
  const result = { ...metrics, reads, retries, errors, ...(usage.length ? totals : {}) };
  try {
    if (final?.stopReason !== "stop") throw Error("No final response");
    const text = final.content.filter(c => c.type === "text").map(c => c.text).join("").trim();
    const answer = JSON.parse(text.replace(/^```(?:json)?\s*|\s*```$/g, ""));
    Object.assign(result, grade(task, answer, seen), { answer });
  } catch (e) {
    errors.push(e.message);
  }
  result.qualified = !errors.length && !result.wrong && !result.missed.length &&
    !result.unsupported.length && !result.unverified.length;
  return result;
}

export function collect(dir) {
  return schedule().map((slot, i) => {
    const id = String(i + 1).padStart(2, "0");
    const cwd = join(dir, id);
    const path = join(cwd, "attempt.json");
    if (!existsSync(path)) return { ...slot, qualified: false, errors: ["Missing attempt"] };
    const metrics = JSON.parse(read(path));
    if (Object.keys(slot).some(k => slot[k] !== metrics[k]) ||
        read(join(cwd, "evidence.log")) !== artifact(cases[slot.task])) throw Error("Fixture mismatch at " + cwd);
    const events = join(cwd, "events.jsonl");
    const retry = join(dir, "retry", id);
    if (existsSync(join(retry, "attempt.json"))) {
      const next = JSON.parse(read(join(retry, "attempt.json")));
      if (!metrics.error || existsSync(events) || Object.keys(slot).some(k => slot[k] !== next[k]) ||
          read(join(retry, "evidence.log")) !== artifact(cases[slot.task])) throw Error("Invalid retry at " + retry);
      const path = join(retry, "events.jsonl");
      const row = score(next, existsSync(path) ? read(path) : "");
      row.setupFailure = { error: metrics.error, ms: metrics.ms };
      row.ms += metrics.ms;
      row.searches += metrics.searches;
      row.retries++;
      row.errors.unshift(metrics.error);
      row.qualified = false; // delayed retries break the scheduled order
      return row;
    }
    return score(metrics, existsSync(events) ? read(events) : "");
  });
}

if (import.meta.main) {
  for (const row of collect(process.argv[2])) console.log(JSON.stringify(row));
}
