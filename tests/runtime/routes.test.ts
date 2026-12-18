import { describe, expect, test } from "bun:test";
import { coordinatorModel } from "../../packages/core/src/intake-task/coordinator-route.ts";
import { resolveRoutes, validateDefaults } from "../../packages/core/src/routes/resolve.ts";
import defaults from "../../skills/intake-task/references/routes.default.json";

describe("role routes", () => {
  test("default routes match the role table and grill", () => {
    const routes = Object.fromEntries(
      Object.entries(resolveRoutes()).map(([id, value]) => [id, value.route]),
    );
    expect(routes).toEqual({
      "coordinator-short": {
        provider: "claude",
        model: "claude-sonnet-5-5",
        effort: "high",
        mode: "auto",
      },
      "coordinator-long": {
        provider: "claude",
        model: "claude-opus-5-5",
        effort: "high",
        mode: "auto",
      },
      plan: { provider: "claude", model: "claude-opus-5-5", effort: "medium", mode: "plan" },
      "plan-specialist": {
        provider: "claude",
        model: "claude-fable-5-1",
        effort: "high",
        mode: "plan",
      },
      build: {
        provider: "codex",
        model: "gpt-6.1-terra",
        effort: "high",
        mode: "auto-review",
        fast: true,
      },
      "build-mechanical": {
        provider: "codex",
        model: "gpt-6-luna",
        effort: "high",
        mode: "auto-review",
        fast: true,
      },
      review: { provider: "pi", model: "openai-codex/gpt-6.2-sol", effort: "high" },
      grill: { provider: "pi", model: "openai-codex/gpt-6.2-sol", effort: "low" },
    });
  });
  test("repo overrides apply per field and identify their sources", () => {
    const routes = resolveRoutes({
      repo: { models: { coordinator: { effort: "low" }, build: { model: "custom" } } },
    });
    expect(routes["coordinator-short"]).toEqual({
      route: { provider: "claude", model: "claude-sonnet-5-5", effort: "low", mode: "auto" },
      sources: { provider: "default", model: "default", effort: "repo", mode: "default" },
    });
    expect(routes["coordinator-long"].route.effort).toBe("low");
    expect(routes.build).toEqual({
      route: {
        provider: "codex",
        model: "custom",
        effort: "high",
        mode: "auto-review",
        fast: true,
      },
      sources: {
        provider: "default",
        model: "repo",
        effort: "default",
        mode: "default",
        fast: "default",
      },
    });
    expect(routes["build-mechanical"].route.model).toBe("gpt-6-luna");
  });
  test("invalid run length keeps its error", () => {
    expect(() => coordinatorModel("other")).toThrow("--run-length must be short or long.");
  });
  test("malformed defaults are rejected", () => {
    expect(() => validateDefaults({ roles: {} })).toThrow(
      "Invalid route defaults for coordinator-short",
    );
    for (const route of [
      { provider: "", model: "x", effort: "high" },
      { provider: "pi", model: " ", effort: "high" },
      { provider: "pi", model: "x", effort: "bad" },
    ]) {
      const malformed = structuredClone(defaults);
      malformed.roles.grill.route = route;
      expect(() => validateDefaults(malformed)).toThrow("Invalid route defaults for grill");
    }
  });
});
test("the route settings shape of a config and a task has one owner (#96)", () => {
  // Structural check: it proves where the shape is declared, not how it validates.
  const { readFileSync } = require("node:fs") as typeof import("node:fs");
  const { join } = require("node:path") as typeof import("node:path");
  const root = join(import.meta.dir, "../..");
  const files = [...new Bun.Glob("{apps,packages,plugins}/*/src/**/*.ts").scanSync({ cwd: root })];
  const declares = (pattern: RegExp) =>
    files.filter((f) => pattern.test(readFileSync(join(root, f), "utf8"))).sort();
  expect(declares(/\bmodels\?: Record</)).toEqual(["packages/core/src/routes/resolve.ts"]);
  expect(declares(/\broutes\?: RouteLayer\b/)).toEqual(["packages/core/src/routes/resolve.ts"]);
  const config = readFileSync(join(root, "packages/core/src/intake-task/repo-config.ts"), "utf8");
  expect(config).toMatch(/export type Task = RouteSettings & /);
});
