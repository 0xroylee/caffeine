import { expect, test } from "bun:test";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { selectAdaptive, validateRouting } from "../../../packages/core/src/routes/adaptive.ts";
const caffeine = join(import.meta.dirname, "../../../scripts/caffeine");
const config = validateRouting({
  strategy: "adaptive",
  planning: { default: "astra", exploration: "fable" },
  implementation: { routine: "terra", complex: "opus", mechanical: "luna" },
  review: { correctness: "sol", architecture: "opus" },
  recovery: { ineffectiveCorrection: "escalate" },
});
test("adaptive selection responds to risk and budget without replacing explicit routes", () => {
  expect(selectAdaptive(undefined)).toBeUndefined();
  expect(selectAdaptive({ strategy: "fixed" })).toBeUndefined();
  expect(selectAdaptive(config)?.routes.build?.model).toBe("gpt-6.1-terra");
  expect(selectAdaptive(config, { complexity: "mechanical" })?.routes.build?.model).toBe(
    "gpt-6-luna",
  );
  const choice = selectAdaptive(config, { risks: ["architecture"], exploration: true });
  expect(choice?.routes.plan?.model).toBe("claude-fable-5-2");
  expect(choice?.routes.review?.model).toBe("claude-opus-5-5");
  expect(choice?.routes.build?.provider).toBe("claude");
  expect(selectAdaptive(config, { previousFailures: 1 })?.recovery).toBe("same-worker");
  expect(selectAdaptive(config, { previousFailures: 2 })?.recovery).toBe("replan");
  expect(
    selectAdaptive(config, { previousFailures: 2, budget: "constrained" })?.routes.build,
  ).toBeUndefined();
  expect(
    selectAdaptive(config, { previousFailures: 2 }, {}, { models: { build: { model: "manual" } } })
      ?.routes.build,
  ).toBeUndefined();
  expect(() =>
    validateRouting({ strategy: "adaptive", implementation: { routine: "nonexistent" } }),
  ).toThrow();
  expect(() =>
    validateRouting({ strategy: "adaptive", coordinator: { model: "other" } }),
  ).toThrow();
});
test("Astra building requires an explicit task route", () => {
  for (const key of ["routine", "mechanical", "complex"])
    expect(() =>
      validateRouting({ strategy: "adaptive", implementation: { [key]: "astra" } }),
    ).toThrow("Invalid profile");
});
test("adaptive factory selection reaches real route pins, keeps the default and rejects unsupported runtime changes", () => {
  const dir = mkdtempSync(join(tmpdir(), "adaptive-routes-"));
  try {
    const repo = join(dir, "repo"),
      factory = join(repo, ".caffeine"),
      lead = join(factory, "workers", "coordinator-long"),
      task = join(dir, "task.json"),
      pin = join(dir, "routes.json");
    mkdirSync(lead, { recursive: true });
    writeFileSync(join(lead, "worker.md"), "---\nworkerRole: foreman\n---\n");
    writeFileSync(
      join(factory, "factory.yaml"),
      'schemaVersion: "0.1"\nname: spec\nrepositories: []\nworkerDefaults: {model: auto}\nx-caffeine:\n  routing: ' +
        JSON.stringify(config) +
        "\n",
    );
    const git = (...args: string[]) =>
      execFileSync("git", [
        "-C",
        repo,
        "-c",
        "user.name=test",
        "-c",
        "user.email=test@example.org",
        "-c",
        "commit.gpgsign=false",
        "-c",
        "core.hooksPath=/dev/null",
        ...args,
      ]);
    git("init", "--quiet", "--template=");
    git("add", ".");
    git("commit", "-qm", "base");
    const run = (...args: string[]) =>
      spawnSync(caffeine, args, {
        encoding: "utf8",
        env: { HOME: dir, PATH: process.env.PATH, XDG_CONFIG_HOME: dir },
      });
    const request = (extra: object) =>
      writeFileSync(task, JSON.stringify({ requiredChecks: [], ...extra }));
    request({ workload: { complexity: "complex" } });
    const res = run("route", "pin", "--repo", repo, "--task", task, "--out", pin);
    expect(res.stderr.includes("Invalid")).toBe(false);
    expect(res.status).toBe(0);
    const snapshot = JSON.parse(readFileSync(pin, "utf8"));
    expect(snapshot.routes.build.route.model).toBe("claude-opus-5-5");
    expect(snapshot.routes.build.route.fast).toBeUndefined();
    expect(snapshot.adaptive.complexity).toBe("complex");
    request({
      routes: { build: { provider: "claude", model: "claude-sonnet-5-5", mode: "auto" } },
    });
    const args = ["route", "ls", "--repo", repo, "--task", task, "--json"];
    expect(JSON.parse(run(...args).stdout).build.route.model).toBe("claude-sonnet-5-5");
    expect(JSON.parse(run("route", "ls", "--pin", pin, "--json").stdout).build.route.model).toBe(
      "claude-opus-5-5",
    );
    request({ routing: { strategy: "fixed" } });
    expect(JSON.parse(run(...args).stdout).build.route.model).toBe("gpt-6.1-terra");
    request({ workload: { risks: ["made-up"] } });
    expect(run(...args).status).not.toBe(0);
    request({ runtime: "herdr" });
    expect(run("blueprint", "preview", "--repo", repo, "--task", task).status).not.toBe(0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 20000);
test("CLI validates the entire trial batch, refuses conflicts and avoids duplicate imports", () => {
  const dir = mkdtempSync(join(tmpdir(), "import-performance-"));
  try {
    const input = join(dir, "input.json");
    const run = (...args: string[]) =>
      spawnSync(caffeine, ["performance", ...args, "--json"], {
        encoding: "utf8",
        env: { HOME: dir, XDG_STATE_HOME: dir, PATH: process.env.PATH },
      });
    const manifest = { suite: "t", cases: ["a", "b", "c"], models: ["x", "y"], minRuns: 2 };
    const s = {
      version: 1,
      id: "s1",
      source: "trial",
      runtime: "paseo",
      role: "build",
      category: "code",
      complexity: "small",
      model: "x",
      provider: "codex",
      effort: "high",
      suite: "t",
      caseId: "a",
      at: new Date().toISOString(),
      status: "passed",
      retries: 0,
    };
    const load = (...samples: unknown[]) => {
      writeFileSync(input, JSON.stringify({ manifest, samples }));
      return run("import", input);
    };
    expect(load(s, { ...s, id: "s2", score: 101 }).status).not.toBe(0);
    expect(JSON.parse(run("report").stdout).samples).toBe(0);
    expect(JSON.parse(load(s).stdout).inserted).toBe(1);
    expect(JSON.parse(load(s).stdout).existing).toBe(1);
    expect(load({ ...s, retries: 1 }).status).not.toBe(0);
    expect(JSON.parse(run("report", "--suite", "t").stdout).samples).toBe(1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 15000);
