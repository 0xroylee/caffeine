import { billingFor, type Route, type RouteLayer, type RouteSettings } from "./resolve.ts";

// Profiles only select existing subscription routes. Coordinator and publication
// authority are outside this policy. Explicit route configuration stays binding.
const models = {
  luna: "gpt-6-luna",
  terra: "gpt-6.1-terra",
  astra: "gpt-6.3-astra",
  sol: "gpt-6.2-sol",
  opus: "claude-opus-5-5",
  sonnet: "claude-sonnet-5-5",
  fable: "claude-fable-5-2",
} as const;
type Profile = keyof typeof models;
type Complexity = "mechanical" | "routine" | "complex";
export type Workload = {
  complexity?: Complexity;
  exploration?: boolean;
  risks?: string[];
  previousFailures?: number;
  budget?: "normal" | "constrained";
};
export type Routing = {
  strategy: "adaptive" | "fixed";
  planning?: { default?: Profile; exploration?: Profile };
  implementation?: Partial<Record<Complexity, Exclude<Profile, "astra">>>;
  review?: { correctness?: Profile; architecture?: Profile };
  recovery?: {
    firstFailure?: "same-worker";
    repeatedFailure?: "replan";
    ineffectiveCorrection?: "escalate";
  };
};
const keys = {
  planning: ["default", "exploration"],
  implementation: ["mechanical", "routine", "complex"],
  review: ["correctness", "architecture"],
  recovery: ["firstFailure", "repeatedFailure", "ineffectiveCorrection"],
};
const profiles = {
  planning: ["astra", "opus", "sonnet", "fable"],
  implementation: ["luna", "terra", "sonnet", "opus"],
  review: ["sol", "astra", "opus", "sonnet"],
};
function plain(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}
export function validateRouting(raw: unknown): Routing {
  if (
    !plain(raw) ||
    !["adaptive", "fixed"].includes(String(raw.strategy)) ||
    typeof raw.strategy !== "string"
  )
    throw new Error("routing.strategy must be adaptive or fixed.");
  for (const [section, part] of Object.entries(raw)) {
    if (section === "strategy") continue;
    if (!Object.hasOwn(keys, section) || !plain(part))
      throw new Error("Unexpected routing section " + section);
    for (const [name, value] of Object.entries(part)) {
      const valid =
        section === "recovery"
          ? {
              firstFailure: "same-worker",
              repeatedFailure: "replan",
              ineffectiveCorrection: "escalate",
            }[name] === value
          : profiles[section as keyof typeof profiles].includes(value as string);
      if (!keys[section as keyof typeof keys].includes(name) || !valid)
        throw new Error("Invalid profile for routing." + section + "." + name);
    }
  }
  return raw as Routing;
}
function profile(name: Profile, builder: boolean): Route {
  const model = models[name];
  if (model.startsWith("claude-"))
    return { provider: "claude", model, effort: "high", mode: builder ? "auto" : "plan" };
  if (builder)
    return {
      provider: "codex",
      model,
      effort: "high",
      mode: "auto-review",
      fast: name === "terra" || name === "luna",
    };
  return { provider: "pi", model: "openai-codex/" + model, effort: "high" };
}
export function selectAdaptive(
  config: Routing | undefined,
  work: Workload = {},
  repo: RouteSettings = {},
  task: RouteSettings = {},
) {
  if (!config || config.strategy === "fixed") return;
  const repeat = (work.previousFailures ?? 0) >= 2;
  const complex = repeat || !!work.risks?.length || work.complexity === "complex";
  const complexity = complex ? "complex" : (work.complexity ?? "routine");
  const routes: RouteLayer = {};
  const decisions: string[] = [];
  const choose = (role: "plan" | "review" | "build" | "build-mechanical", name?: Profile) => {
    if (!name) return;
    if (task.routes?.[role] || task.models?.[role] || repo.routes?.[role] || repo.models?.[role]) {
      decisions.push(role + " keeps its explicit route");
      return;
    }
    const route = profile(name, role === "build" || role === "build-mechanical");
    if (billingFor(route) !== "subscription")
      throw new Error("Adaptive profile needs a subscription route.");
    routes[role] = route;
    decisions.push(role + " → " + name);
  };
  choose(
    "plan",
    work.exploration
      ? (config.planning?.exploration ?? config.planning?.default)
      : config.planning?.default,
  );
  const selected = config.implementation?.[complexity];
  if (work.budget === "constrained" && complex)
    decisions.push(
      "Constrained budget: retain the current build route and replan before escalation",
    );
  else {
    choose("build", selected);
    if (complexity === "mechanical" || complex) choose("build-mechanical", selected);
  }
  choose(
    "review",
    work.risks?.includes("architecture")
      ? (config.review?.architecture ?? config.review?.correctness)
      : config.review?.correctness,
  );
  return {
    complexity,
    decisions,
    routes,
    workload: work,
    recovery: repeat ? "replan" : work.previousFailures ? "same-worker" : "none",
    ...(config.recovery ? { recoveryPolicy: config.recovery } : {}),
  };
}
