import { readFileSync } from "node:fs";
import * as Schema from "effect/Schema";
import { parseDocument } from "yaml";
import { defaultBlueprint as workflow } from "@caffeine/core/workflow/blueprint";

const Id = Schema.String.check(Schema.isPattern(/^[a-z][a-z0-9-]*$/));
const Label = Schema.String.check(Schema.isPattern(/\S/u));
const Stage = Schema.Struct({
  label: Label,
  roles: Schema.NonEmptyArray(Id),
  tone: Schema.optionalKey(
    Schema.Literals(["accent", "running", "waiting", "blocked", "ready", "review"]),
  ),
  summary: Schema.optionalKey(Label),
  next: Schema.optionalKey(Schema.Record(Id, Label)),
});
const Config = Schema.Struct({
  schemaVersion: Schema.Literal(1),
  instructions: Schema.optionalKey(Label),
  roles: Schema.Record(Id, Label),
  stages: Schema.Record(Id, Stage),
});
const decode = Schema.decodeUnknownSync(Config, { onExcessProperty: "error" });

// A preview reads inline stages only. It never resolves imports or grants delivery actions.
const Leaf = Schema.Struct({
  worker: Id,
  displayName: Schema.optionalKey(Label),
  description: Schema.optionalKey(Label),
  prompt: Label,
  to: Schema.Union([Id, Schema.NonEmptyArray(Schema.Struct({ stage: Id, when: Label }))]),
  "x-caffeine": Schema.optionalKey(Schema.Struct({
    tone: Stage.fields.tone,
    action: Schema.optionalKey(Id),
    check: Schema.optionalKey(Label),
  })),
});
const decodeGraph = Schema.decodeUnknownSync(Schema.Struct({
  worker: Id,
  start: Schema.Struct({ to: Id }),
  stages: Schema.Record(Id, Leaf),
  "x-caffeine": Schema.optionalKey(Schema.Struct({ roles: Schema.Record(Id, Label) })),
}), { onExcessProperty: "error" });

function preview(raw: unknown) {
  if (raw && typeof raw === "object" && "blueprint" in raw) {
    if (!("schemaVersion" in raw) || (raw.schemaVersion !== "0.1" && raw.schemaVersion !== "0.2.0"))
      throw new Error("Unsupported factory schemaVersion.");
    raw = raw.blueprint;
  }
  const graph = decodeGraph(raw);
  const first = graph.start.to;
  if (!Object.hasOwn(graph.stages, first)) throw new Error(`Unknown start stage "${first}".`);
  const roles = { ...graph["x-caffeine"]?.roles };
  const stages: Record<string, typeof Stage.Type> = {};
  for (const id of new Set([first, ...Object.keys(graph.stages)])) {
    if (["start", "foreman", "end"].includes(id)) throw new Error(`Reserved stage name "${id}".`);
    const stage = graph.stages[id]!;
    if (!Object.hasOwn(roles, stage.worker)) roles[stage.worker] = stage.worker;
    const next: Record<string, string> = Object.create(null);
    const edges = typeof stage.to === "string" ? [{ stage: stage.to, when: "Next" }] : stage.to;
    for (const edge of edges) {
      const prior = next[edge.stage];
      next[edge.stage] = prior ? `${prior} / ${edge.when}` : edge.when;
    }
    stages[id] = {
      label: stage.displayName ?? id,
      roles: [stage.worker],
      ...(stage.description && { summary: stage.description }),
      ...(stage["x-caffeine"]?.tone && { tone: stage["x-caffeine"].tone }),
      next,
    };
  }
  return decode({ schemaVersion: 1, roles, stages });
}

export function parseBlueprint(text: string, source: string) {
  try {
    const document = parseDocument(text, { stringKeys: true, prettyErrors: false });
    const error = document.errors[0] ?? document.warnings[0];
    if (error) throw error;
    const raw = document.toJS();
    const legacy = raw?.schemaVersion === 1;
    const config = legacy ? decode(raw) : preview(raw);
    if (!Object.keys(config.stages).length) throw new Error("Declare at least one stage.");
    for (const [id, stage] of Object.entries(config.stages)) {
      for (const role of stage.roles) {
        if (!Object.hasOwn(config.roles, role))
          throw new Error(`Stage "${id}" uses unknown role "${role}".`);
      }
      for (const target of Object.keys(stage.next ?? {})) {
        if (!legacy && target === "end") continue;
        if (!Object.hasOwn(config.stages, target))
          throw new Error(`Stage "${id}" points to unknown stage "${target}".`);
      }
    }
    return config;
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : String(cause);
    throw new Error(`Blueprint ${source}: ${message}`);
  }
}

export type Blueprint = typeof Config.Type;
// The standalone board follows the same graph as a new delivery.
export const defaultBlueprint = decode({
  schemaVersion: 1,
  roles: {
    plan: "Planner",
    build: "Implementer",
    review: "Independent reviewers",
    "coordinator-long": "Coordinator",
  },
  stages: Object.fromEntries(
    Object.entries(workflow.stages).map(([id, stage]) => {
      const next = Object.fromEntries(
        Object.entries(stage.next)
          .filter(([, target]) => target !== "end")
          .map(([outcome, target]) => [
            target,
            stage.action === "review" && outcome === "pass" ? "Final pass" : outcome,
          ]),
      );
      if (stage.action === "review") next.build = "Next checkpoint";
      return [
        id,
        {
          label: stage.label,
          roles: [stage.worker],
          next,
          ...(stage.action === "deliver"
            ? { summary: "Reviewed local change or authorized PR" }
            : {}),
        },
      ];
    }),
  ),
});

export function readBlueprint(path?: string, fallback: Blueprint = defaultBlueprint): Blueprint {
  return path ? parseBlueprint(readFileSync(path, "utf8"), path) : fallback;
}
