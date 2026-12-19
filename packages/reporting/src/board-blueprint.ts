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

export function parseBlueprint(text: string, source: string) {
  try {
    const document = parseDocument(text, { stringKeys: true, prettyErrors: false });
    const error = document.errors[0] ?? document.warnings[0];
    if (error) throw error;
    const config = decode(document.toJS());
    if (!Object.keys(config.stages).length) throw new Error("Declare at least one stage.");
    for (const [id, stage] of Object.entries(config.stages)) {
      for (const role of stage.roles) {
        if (!Object.hasOwn(config.roles, role))
          throw new Error(`Stage "${id}" uses unknown role "${role}".`);
      }
      for (const target of Object.keys(stage.next ?? {})) {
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
