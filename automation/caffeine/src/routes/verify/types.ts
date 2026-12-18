import type { Route } from "../resolve.ts";
export type VerifyEnv = {
  home: string;
  paseoAgentsDir?: string;
  daemonLogDir?: string;
  opencodeDbPath?: string;
};
export type Evidence = "strong" | "opencode-variant" | "inspect-only";
export type Claim = {
  field: "model" | "effort" | "fast";
  value: string | boolean;
  record: string;
  evidence: "strong" | "opencode-variant";
  variantPresent?: boolean;
};
export type Missing = { field: "model" | "effort" | "fast"; reason: string; required?: boolean };
export type Observation = {
  observed: Partial<Omit<Route, "effort"> & { effort: string }>;
  evidence: Partial<Record<keyof Route, Evidence>>;
  sources: string[];
  claims: Claim[];
  missing: Missing[];
  error?: string;
};
export function observation(): Observation {
  return { observed: {}, evidence: {}, sources: [], claims: [], missing: [] };
}
export function claim(
  o: Observation,
  field: Claim["field"],
  value: string | boolean,
  record: string,
  evidence: Claim["evidence"] = "strong",
  variantPresent?: boolean,
) {
  o.claims.push({
    field,
    value,
    record,
    evidence,
    ...(variantPresent !== undefined ? { variantPresent } : {}),
  });
  if (field === "fast" && typeof value === "boolean")
    o.observed.fast = (o.observed.fast ?? false) || value;
  if (field === "model" && typeof value === "string") o.observed.model ??= value;
  if (field === "effort" && typeof value === "string") o.observed.effort ??= value;
  o.evidence[field] = evidence;
}
export type Context = {
  home: string;
  paseoAgentsDir: string;
  daemonLogDir: string;
  opencodeDbPath: string;
  agentId: string;
  sessionId: string;
};
