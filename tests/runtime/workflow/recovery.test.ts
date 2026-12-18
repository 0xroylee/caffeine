import { execFileSync } from "node:child_process";
import { test, expect, afterEach } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  advancePaseo,
  initPaseo,
  validatePaseoPublication,
  showPaseo,
  type Settings,
  type Decision,
} from "../../../packages/delivery/src/paseo.ts";
import { switchRoute } from "../../../packages/delivery/src/recovery.ts";
import { resolveRoutes, billingFor } from "../../../packages/core/src/routes/resolve.ts";
import { appendEvents, pick } from "../../../packages/core/src/routes/pick.ts";
import type { Paseo } from "../../../packages/core/src/routes/catalog.ts";

const roots: string[] = [];
afterEach(() => {
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const base = "a".repeat(40),
  tree = "b".repeat(40);
const correction = {
  failedTree: tree,
  cause: "The snapshot still touches the store",
  plan: "Move the private copy outside the store",
};
function setup(pin = false, constrained = false, cross = false) {
  const dir = mkdtempSync(join(tmpdir(), "recovery-"));
  roots.push(dir);
  const run = join(dir, "run"),
    routesFile = join(dir, "routes.json"),
    settingsFile = join(dir, "required-checks.json");
  const settings: Settings = {
    baseline_commit: base,
    required_checks: ["unit"],
    workflow_policy: { recovery: { maxAttempts: 4 } },
    adaptive: {
      complexity: "routine",
      workload: { budget: constrained ? "constrained" : "normal" },
      recoveryPolicy: { ineffectiveCorrection: "escalate" },
    },
  };
  const routes = resolveRoutes();
  const a = routes.build.route,
    b = cross
      ? { provider: "claude", model: "claude-opus-5-5", effort: "high" as const, mode: "auto" }
      : { ...a, model: "gpt-6-luna" };
  routes.build.candidates = [a, b].map((route) => ({ route, billing: billingFor(route) }));
  const verify = (agentId: string, route = a, challenge?: string) =>
    appendEvents(routesFile, routes, "verify", [
      {
        kind: "verified",
        role: "build",
        agentId,
        route,
        result: "match",
        ...(challenge || agentId !== "initial" || route !== a
          ? { recoveryToken: challenge ?? current().recoveryToken! }
          : {}),
      },
    ]);
  const catalog: Paseo = (args) =>
    args[1] === "diagnostic"
      ? { available: true }
      : { models: [a, b].map((r) => ({ id: r.model, thinkingOptionIds: [r.effort] })) };
  if (pin) {
    writeFileSync(
      routesFile,
      JSON.stringify({ baseline_commit: base, adaptive: settings.adaptive, routes }),
    );
    pick(routesFile, routes, { role: "build" }, catalog);
    verify("initial");
  }
  writeFileSync(settingsFile, JSON.stringify(settings));
  initPaseo(run, settings, ["x"], settingsFile);
  const current = () => showPaseo(run, settings);
  const send = (data: Partial<Decision>) => {
    const { flow } = current();
    return advancePaseo(run, settings, {
      stage: flow.stage,
      checkpoint: "x",
      round: flow.round,
      outcome: "pass",
      ...data,
    });
  };
  const fail = () =>
    send({
      tree,
      outcome: "fail",
      receipts: [
        { candidate_tree: tree, baseline_commit: base, status: "FAIL", required_check: "unit" },
      ],
    });
  const fix = (id = "initial") => send({ tree, workerRunId: id, correction });
  const state = () => JSON.parse(readFileSync(join(run, "paseo-state.json"), "utf8"));
  const change = (candidate = tree, reason = "same defect after revised plan") =>
    switchRoute(state(), candidate, reason, catalog);
  send({});
  expect(() => send({ tree })).toThrow(/workerRunId/);
  send({ tree, workerRunId: "initial" });
  fail();
  expect(current().nextAction).toBe("same-worker");
  expect(() => send({ tree, workerRunId: "different" })).toThrow(/same worker/);
  expect(() => send({ tree, workerRunId: "initial" })).toThrow(/Verify/);
  const token = current().recoveryToken!;
  expect(token).toMatch(/^recovery-/);
  expect(current().recoveryToken).toBe(token);
  verify("initial", a, token);
  send({ tree, workerRunId: "initial" });
  fail();
  expect(current().nextAction).toBe("replan");
  expect(() => change()).toThrow(/eligible/);
  expect(() => send({ tree, workerRunId: "initial" })).toThrow(/root cause/);
  expect(() =>
    send({ tree, workerRunId: "initial", correction: { ...correction, failedTree: base } }),
  ).toThrow(/failed tree/);
  expect(() => fix()).toThrow(/Verify/);
  expect(current().recoveryToken).not.toBe(token);
  // An old READY reply verified again after the failure gets a new journal entry.
  verify("initial", a, token);
  expect(() => fix()).toThrow(/Verify/);
  verify("initial", a, current().recoveryToken!);
  fix();
  fail();
  return {
    current,
    fix,
    fail,
    change,
    verify,
    a,
    b,
    routesFile,
    run,
    state,
    routes,
    catalog,
    send,
    settingsFile,
  };
}
test("replacement follows a failed replan, preserves the checkpoint budget and survives restart", () => {
  const f = setup(true);
  expect(f.current().nextAction).toBe("replan-and-escalate");
  expect(() => f.fix()).toThrow(/replacement/);
  f.verify("other");
  f.fix("other");
  f.fail();
  expect(f.current().nextAction).toBe("stop");
  expect(f.current().recovery.remaining).toBe(0);
  expect(() => f.fix("third")).toThrow(/exhausted/);
});
test("a constrained budget allows replanning but no model change", () => {
  const f = setup(true, true);
  expect(f.current().nextAction).toBe("replan");
  expect(() => f.change()).toThrow(/eligible/);
  expect(() => f.fix("another")).toThrow(/current worker/);
});
test("a pinned route switch is tree-bound, idempotent and requires fresh provider verification", () => {
  const f = setup(true);
  expect(() => f.change(base)).toThrow(/eligible/);
  const chosen = f.change();
  expect(chosen.roles.build?.route?.model).toBe(f.b.model);
  expect(f.change()).toEqual(chosen);
  expect(() => f.change(tree, "other")).toThrow(/different request/);
  expect(() => f.fix("alternate")).toThrow(/Verify/);
  f.verify("alternate", f.b);
  f.fix("alternate");
  expect(f.current().flow.stage).toBe("checks");
  expect(f.current().recovery.remaining).toBe(1);
});
test("route pin drift cannot authorize a different fallback", () => {
  const f = setup(true);
  writeFileSync(f.routesFile, "{}");
  expect(() => f.change()).toThrow(/changed/);
});

test("the installed workflow command resumes a pinned correction and switches only once", () => {
  const f = setup(true);
  const dir = join(f.run, "..");
  const cli = join(import.meta.dirname, "../../../scripts/caffeine");
  const stub = join(dir, "paseo");
  writeFileSync(
    stub,
    `#!/bin/sh
if [ "$2" = diagnostic ]; then echo '{"available":true}'; else echo '{"models":[{"id":"gpt-6-luna","thinkingOptionIds":["high"]}]}'; fi
`,
    { mode: 0o700 },
  );
  const command = (action: string, ...extra: string[]) =>
    JSON.parse(
      execFileSync(
        cli,
        [
          "workflow",
          "paseo",
          action,
          "--run",
          f.run,
          "--settings",
          join(dir, "required-checks.json"),
          ...extra,
        ],
        { encoding: "utf8", env: { ...process.env, PATH: dir + ":" + process.env.PATH } },
      ),
    );
  expect(command("current").nextAction).toBe("replan-and-escalate");
  const escalate = () =>
    command("escalate", "--tree", tree, "--reason", "The snapshot still touches the store");
  expect(escalate().roles.build.route.model).toBe(f.b.model);
  expect(escalate().roles.build.route.model).toBe(f.b.model);
  f.verify("other", f.b);
  f.fix("other");
  expect(command("current").flow.stage).toBe("checks");
});

test("ordinary provider fallback cannot authorize a quality switch", () => {
  const f = setup(true, false, true);
  pick(
    f.routesFile,
    f.routes,
    { role: "build", failed: true, failedKind: "provider-error", reason: "outage" },
    f.catalog,
  );
  f.verify("other", f.b);
  expect(() => f.fix("other")).toThrow(/tree-bound/);
});
test("declining a sole cross-provider recovery preserves the prior route for a fresh worker", () => {
  const f = setup(true, false, true);
  expect(f.change().status).toBe("needs-approval");
  const result = pick(f.routesFile, f.routes, { role: "build", decline: true }, f.catalog);
  expect(result.roles.build?.route).toEqual(f.a);
  f.verify("other");
  f.fix("other");
  expect(f.current().checks).toEqual(["unit"]);
});
test("an approved fallback stays tied to this failed correction", () => {
  const f = setup(true, false, true);
  expect(f.change().status).toBe("needs-approval");
  pick(
    f.routesFile,
    f.routes,
    { role: "build", approve: 1, approval: "explicit provider consent" },
    f.catalog,
  );
  f.verify("other", f.b);
  f.fix("other");
  expect(f.current().checks).toEqual(["unit"]);
});

test("adaptive recovery needs a route pin before any worker starts", () => {
  expect(() => setup(false)).toThrow(/routes.json/);
});
test("an expired quality approval restores the original route on the next pick", () => {
  const f = setup(true, false, true);
  expect(f.change().status).toBe("needs-approval");
  const gone: Paseo = (args) => (args[1] === "diagnostic" ? { available: true } : { models: [] });
  expect(
    pick(f.routesFile, f.routes, { role: "build", approve: 1, approval: "consent" }, gone).status,
  ).toBe("blocked");
  expect(pick(f.routesFile, f.routes, { role: "build" }, f.catalog).roles.build?.route).toEqual(
    f.a,
  );
  f.verify("fresh");
  f.fix("fresh");
  expect(f.current().checks).toEqual(["unit"]);
});
test("legacy unmanaged routing preferences do not require a workflow marker", () => {
  const dir = mkdtempSync(join(tmpdir(), "unmanaged-"));
  roots.push(dir);
  const pin = join(dir, "required.json");
  writeFileSync(
    pin,
    JSON.stringify({
      baseline_commit: base,
      required_checks: ["unit"],
      adaptive: { complexity: "routine", recoveryPolicy: { ineffectiveCorrection: "escalate" } },
    }),
  );
  expect(validatePaseoPublication(pin, tree)).toBeUndefined();
});
test("pinned recovery publishes only on the verified author's independent final evidence", () => {
  const f = setup(true);
  f.change();
  f.verify("other", f.b);
  f.fix("other");
  const receipts = [
    { baseline_commit: base, candidate_tree: tree, required_check: "unit", status: "PASS" },
  ];
  f.send({ tree, receipts });
  const bundle = (reviewer: string) => ({
    receipts,
    reviewPlan: {
      checkpoint: "x",
      round: 1,
      tree,
      baseline_commit: base,
      implementerRunId: "other",
      assignments: [
        {
          reviewerRunId: reviewer,
          attempt: "fresh",
          mode: "required",
          scopes: [{ id: "correctness", focus: "recovery" }],
        },
      ],
    },
    review: JSON.stringify({
      fresh: `Review-assignment: x 1 ${reviewer} required\nReview-attempt: fresh\nReview-scopes: correctness\nReviewed-tree: ${tree}\nVERDICT: PASS`,
    }),
  });
  expect(() => f.send({ tree, ...bundle("initial") })).toThrow(/earlier implementer/);
  f.send({ tree, ...bundle("independent") });
  expect(validatePaseoPublication(f.settingsFile, tree, bundle("independent"))).toBe("build");
  expect(() => validatePaseoPublication(f.settingsFile, tree, bundle("stale"))).toThrow(/differs/);
  writeFileSync(f.routesFile, "{}");
  expect(() => validatePaseoPublication(f.settingsFile, tree, bundle("independent"))).toThrow(
    /disagree/,
  );
});
