import { test } from "bun:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { escalate, pick, readEvents, selection, appendEvents } from "../../../packages/core/src/routes/pick.ts";
import { billingFor, resolveRoutes } from "../../../packages/core/src/routes/resolve.ts";
import type { Route } from "../../../packages/core/src/routes/resolve.ts";
import type { Paseo } from "../../../packages/core/src/routes/catalog.ts";

const route = (provider: string, model: string): Route => ({ provider, model, effort: "high" });
const paseo: Paseo = (args) =>
  args[1] === "diagnostic"
    ? { available: true }
    : { models: ["a", "b", "c"].map((id) => ({ id, thinkingOptionIds: ["high"] })) };
function fixture(candidates: Route[]) {
  const dir = mkdtempSync(join(tmpdir(), "escalation-")),
    pin = join(dir, "pin.json"),
    routes = resolveRoutes();
  routes.build = {
    ...routes.build,
    route: candidates[0]!,
    candidates: candidates.map((r) => ({ route: r, billing: billingFor(r) })),
  };
  return { dir, pin, routes, done: () => rmSync(dir, { recursive: true, force: true }) };
}

test("quality escalation replays, rejects conflicting attempts and uses same-provider fallback", () => {
  const f = fixture([route("codex", "a"), route("codex", "b")]);
  try {
    pick(f.pin, f.routes, { role: "build", attempt: "launch" }, paseo);
    const result = escalate(f.pin, f.routes, "build", "quality-1", "correction ineffective", paseo);
    assert.equal(result.status, "selected");
    assert.equal(result.roles.build?.candidate, 1);
    const log = readFileSync(join(f.dir, "route-events.jsonl"), "utf8");
    assert.deepEqual(
      escalate(f.pin, f.routes, "build", "quality-1", "correction ineffective", paseo),
      result,
    );
    assert.equal(readFileSync(join(f.dir, "route-events.jsonl"), "utf8"), log);
    assert.throws(
      () => escalate(f.pin, f.routes, "build", "quality-1", "different", paseo),
      /already used/,
    );
    assert.throws(
      () => pick(f.pin, f.routes, { role: "build", attempt: "quality-1" }, paseo),
      /already used/,
    );
    assert.throws(() => escalate(f.pin, f.routes, "build", " ", "reason", paseo), /Invalid/);
    assert.throws(
      () =>
        pick(
          f.pin,
          f.routes,
          { role: "build", failed: true, failedKind: "quality", reason: "bad" },
          paseo,
        ),
      /Invalid/,
    );
    assert.ok(readEvents(f.pin, f.routes).some((e) => e.kind === "ineffective"));
  } finally {
    f.done();
  }
});

test("provider change requires approval even with matching billing, including after decline", () => {
  const f = fixture([route("codex", "a"), route("claude", "b"), route("claude", "c")]);
  try {
    assert.equal(
      billingFor(f.routes.build.candidates![0]!.route),
      billingFor(f.routes.build.candidates![1]!.route),
    );
    pick(f.pin, f.routes, { role: "build" }, paseo);
    assert.equal(
      escalate(f.pin, f.routes, "build", "q", "not fixed", paseo).status,
      "needs-approval",
    );
    const next = pick(f.pin, f.routes, { role: "build", decline: true }, paseo);
    assert.equal(next.status, "needs-approval");
    assert.equal(next.roles.build?.candidate, 2);
    assert.equal(
      pick(f.pin, f.routes, { role: "build", approve: 2, approval: "approved" }, paseo).status,
      "selected",
    );
  } finally {
    f.done();
  }
});

test("exhaustion and catalog failure preserve current selection; mismatch blocks replay", () => {
  const f = fixture([route("codex", "a")]);
  try {
    pick(f.pin, f.routes, { role: "build" }, paseo);
    assert.throws(
      () => escalate(f.pin, f.routes, "build", "q", "not fixed", paseo),
      /no usable fallback/,
    );
    assert.equal(selection(f.routes.build, "build", readEvents(f.pin, f.routes))?.candidate, 0);
    appendEvents(f.pin, f.routes, "verify", [
      { role: "build", kind: "verified", route: f.routes.build.route, result: "mismatch" },
    ]);
    assert.throws(() => escalate(f.pin, f.routes, "build", "q", "not fixed", paseo), /mismatch/);
  } finally {
    f.done();
  }
});

test("billing change requires approval and catalog failure does not alter journal", () => {
  const f = fixture([route("codex", "a"), route("unknown-provider", "b")]);
  try {
    pick(f.pin, f.routes, { role: "build" }, paseo);
    const before = readFileSync(join(f.dir, "route-events.jsonl"), "utf8");
    assert.throws(
      () =>
        escalate(f.pin, f.routes, "build", "q", "not fixed", (() => {
          throw new Error("catalog down");
        }) as Paseo),
      /catalog down/,
    );
    assert.equal(readFileSync(join(f.dir, "route-events.jsonl"), "utf8"), before);
    assert.equal(
      escalate(f.pin, f.routes, "build", "q", "not fixed", paseo).status,
      "needs-approval",
    );
  } finally {
    f.done();
  }
});

test("legacy journal replays and infrastructure failures retain their behavior", () => {
  const f = fixture([route("codex", "a"), route("claude", "b")]);
  try {
    appendEvents(f.pin, f.routes, "pick", [
      { role: "build", kind: "selected", candidate: 0, route: f.routes.build.route },
    ]);
    assert.equal(selection(f.routes.build, "build", readEvents(f.pin, f.routes))?.candidate, 0);
    const result = pick(
      f.pin,
      f.routes,
      { role: "build", failed: true, failedKind: "provider-error", reason: "offline" },
      paseo,
    );
    assert.equal(result.status, "selected");
    assert.equal(result.roles.build?.candidate, 1);
  } finally {
    f.done();
  }
});

test("unavailable fallback does not invalidate current worker", () => {
  const f = fixture([route("codex", "a"), route("codex", "b")]);
  try {
    pick(f.pin, f.routes, { role: "build" }, paseo);
    const before = readFileSync(join(f.dir, "route-events.jsonl"), "utf8");
    const unavailable: Paseo = (args) =>
      args[1] === "diagnostic" ? { available: false } : { models: [] };
    assert.throws(
      () => escalate(f.pin, f.routes, "build", "q", "not fixed", unavailable),
      /no usable fallback/,
    );
    assert.equal(readFileSync(join(f.dir, "route-events.jsonl"), "utf8"), before);
    assert.equal(selection(f.routes.build, "build", readEvents(f.pin, f.routes))?.candidate, 0);
  } finally {
    f.done();
  }
});

test("same-provider new billing category still needs approval", () => {
  const f = fixture([route("pi", "openai-codex/a"), route("pi", "api/b")]);
  try {
    const catalog: Paseo = (args) =>
      args[1] === "diagnostic"
        ? { available: true }
        : {
            models: ["openai-codex/a", "api/b"].map((id) => ({ id, thinkingOptionIds: ["high"] })),
          };
    pick(f.pin, f.routes, { role: "build" }, catalog);
    assert.equal(
      escalate(f.pin, f.routes, "build", "q", "not fixed", catalog).status,
      "needs-approval",
    );
  } finally {
    f.done();
  }
});
