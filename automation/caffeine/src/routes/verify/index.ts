import { existsSync, readFileSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Route } from "../resolve.ts";
import { observation } from "./types.ts";
import type { Context, Evidence, Observation, VerifyEnv } from "./types.ts";
import * as claude from "./claude.ts";
import * as codex from "./codex.ts";
import * as pi from "./pi.ts";
import * as opencode from "./opencode.ts";
export type VerifyResult = {
  status: "match" | "mismatch" | "unavailable";
  observed: Observation["observed"];
  evidence: Partial<Record<keyof Route, Evidence>>;
  sources: string[];
  reason?: string;
  missing?: Observation["missing"];
};
export function verifyRoute({
  agentId,
  token,
  expected,
  env,
}: {
  agentId: string;
  token: string;
  expected: Route;
  env?: VerifyEnv;
}): VerifyResult {
  const home = env ? env.home : homedir();
  const agents = env?.paseoAgentsDir ?? join(home, ".paseo", "agents");
  const ctx: Context = {
    home,
    paseoAgentsDir: agents,
    daemonLogDir: env?.daemonLogDir ?? join(home, ".paseo"),
    opencodeDbPath:
      env?.opencodeDbPath ??
      join(
        env ? home : process.env.XDG_DATA_HOME || join(home, ".local", "share"),
        env ? ".local/share/opencode/opencode.db" : "opencode/opencode.db",
      ),
    agentId,
    sessionId: "",
  };
  const empty = (reason: string): VerifyResult => ({
    status: "unavailable",
    observed: {},
    evidence: {},
    sources: [],
    reason,
  });
  if (!/^[\w-]+$/.test(agentId) || !token) return empty("invalid agent or token");
  try {
    const files = readdirSync(agents, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => join(agents, d.name, `${agentId}.json`))
      .filter(existsSync);
    if (files.length !== 1) return empty("agent record unavailable");
    const info = JSON.parse(readFileSync(files[0]!, "utf8")).runtimeInfo;
    const initial = observation();
    initial.sources = files;
    if (typeof info?.provider === "string") {
      initial.observed.provider = info.provider;
      initial.evidence.provider = "inspect-only";
    }
    if (typeof info?.provider !== "string" || !info.provider.trim())
      return { ...initial, status: "unavailable", reason: "agent provider unavailable" };
    if (info.provider !== expected.provider)
      return {
        ...initial,
        status: "mismatch",
        reason: `provider: agent record ${info.provider} ≠ expected ${expected.provider}`,
      };
    if (expected.mode !== undefined) {
      if (typeof info.modeId === "string") initial.observed.mode = info.modeId;
      initial.evidence.mode = "inspect-only";
    }
    const adapter =
      expected.provider === "claude"
        ? claude.observe
        : expected.provider === "codex"
          ? codex.observe
          : expected.provider === "pi"
            ? pi.observe
            : expected.provider === "opencode"
              ? opencode.observe
              : undefined;
    if (!adapter) return { ...initial, status: "unavailable", reason: "inspect-only" };
    if (expected.provider !== "codex" && expected.fast !== undefined)
      return {
        ...initial,
        status: "unavailable",
        reason: `fast unsupported for ${expected.provider}`,
      };
    if (typeof info.sessionId !== "string" || !/^[\w-]+$/.test(info.sessionId))
      return { ...initial, status: "unavailable", reason: "session unavailable" };
    ctx.sessionId = info.sessionId;
    const result = adapter(ctx, token);
    const observed = { ...initial.observed, ...result.observed },
      evidence = { ...initial.evidence, ...result.evidence },
      sources = [...initial.sources, ...result.sources];
    const mismatches = result.claims.filter((item) => {
      const target = item.field === "fast" ? (expected.fast ?? false) : expected[item.field];
      return (
        item.value !== target ||
        (item.field === "effort" &&
          item.evidence === "opencode-variant" &&
          target === "none" &&
          item.variantPresent === true)
      );
    });
    if (mismatches.length)
      return {
        status: "mismatch",
        observed,
        evidence,
        sources,
        // Each daemon log line yields its own claim; report each distinct reason once.
        reason: [...new Set(mismatches
          .map((item) =>
            item.field === "effort" &&
            item.evidence === "opencode-variant" &&
            item.variantPresent &&
            expected.effort === "none"
              ? `effort: ${item.record} ${JSON.stringify(item.value)} is present; expected absent`
              : `${item.field}: ${item.record} ${JSON.stringify(item.value)} ≠ expected ${JSON.stringify(item.field === "fast" ? (expected.fast ?? false) : expected[item.field])}`,
          ))]
          .join("; "),
      };
    const missing = result.missing.filter(
      (item) => item.field !== "fast" || expected.fast !== undefined || item.required,
    );
    if (missing.length)
      return {
        status: "unavailable",
        observed,
        evidence,
        sources,
        missing,
        reason: result.error ?? missing.map((item) => `${item.field}: ${item.reason}`).join("; "),
      };
    if (expected.mode !== undefined && observed.mode === undefined)
      return {
        status: "unavailable",
        observed,
        evidence,
        sources,
        reason: "mode: inspect evidence unavailable",
      };
    if (expected.mode !== undefined && observed.mode !== expected.mode)
      return {
        status: "mismatch",
        observed,
        evidence,
        sources,
        reason: `mode: agent record ${JSON.stringify(observed.mode)} ≠ expected ${JSON.stringify(expected.mode)}`,
      };
    return { status: "match", observed, evidence, sources };
  } catch (error) {
    return empty(`evidence unavailable: ${(error as Error).message}`);
  }
}
