import { linkedRuntime } from "@caffeine/core/host/settings";
import { deliveryRuntime, runtimeName } from "@caffeine/core/shared/runtime-selection";
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { Effect } from "effect";
import { chooseBlueprint, pinConfigEffect, resolveBaseline, resolveRouteSnapshotEffect } from "@caffeine/core/intake-task/repo-config";
import { checkRoutes, localPaseo } from "@caffeine/core/routes/catalog";
import { validateOverride, roleIds } from "@caffeine/core/routes/resolve";
import { appendEvents, CatalogFailure, pick, pinView, readEvents, selection, verificationRoute } from "@caffeine/core/routes/pick";
import { verifyRoute } from "@caffeine/core/routes/verify/index";
import type { Route, ResolvedRoute, RoleId } from "@caffeine/core/routes/resolve";

import { hostRouteEvaluator } from "@caffeine/delivery/native-route";

function readPin(path: string, mode?: "check" | "verify") {
  const pin = JSON.parse(readFileSync(path, "utf8"));
  const routes = pin.routes as Record<RoleId, ResolvedRoute>;
  if (!routes || typeof routes !== "object" || Array.isArray(routes)) throw new Error("Invalid routes pin.");
  if (pin.nativePolicy !== undefined) {
    const host = runtimeName(pin.nativePolicy);
    if (host !== runtimeName(pin.runtime)) throw new Error("Invalid native routes pin.");
    if (mode) throw new Error(`Route ${mode} is unavailable for native pins. Inspect the run's native worker evidence.`);
    return { routes, evaluate: hostRouteEvaluator(host) };
  }
  deliveryRuntime(pin.runtime);
  return { routes };
}

try {
  const [command, ...args] = process.argv.slice(2);
  if (command !== "ls" && command !== "pin" && command !== "verify" && command !== "pick")
    throw new Error("Usage: routes.mjs ls|pin|verify|pick [options]");
  const v = parseArgs({
    args,
    options: {
      repo: { type: "string" },
      base: { type: "string" },
      blueprint: { type: "string" },
      task: { type: "string" },
      pin: { type: "string" },
      out: { type: "string" },
      json: { type: "boolean" },
      check: { type: "boolean" },
      agent: { type: "string" },
      token: { type: "string" },
      role: { type: "string" },
      provider: { type: "string" },
      model: { type: "string" },
      effort: { type: "string" },
      mode: { type: "string" },
      fast: { type: "boolean" },
      all: { type: "boolean" },
      failed: { type: "boolean" },
      "failed-kind": { type: "string" },
      "failed-attempt": { type: "string" },
      reason: { type: "string" },
      approve: { type: "string" },
      approval: { type: "string" },
      decline: { type: "boolean" },
      attempt: { type: "string" },
    },
  }).values;
  if (v.blueprint !== undefined && (v.pin || (command !== "ls" && command !== "pin")))
    throw new Error("--blueprint applies only to new route settings.");
  if (v["failed-attempt"] !== undefined && command !== "pick") throw new Error("Invalid failed reviewer attempt.");
  if (command === "pick") {
    if (!v.pin || v.repo || v.base || v.task || v.out || v.check || v.agent || v.token || v.provider || v.model || v.effort || v.mode || v.fast || (v.approve !== undefined && !/^\d+$/.test(v.approve))) throw new Error("Invalid pick options.");
    const { routes, evaluate } = readPin(v.pin);
    const result = pick(v.pin, routes, { role: v.role as RoleId | undefined, all: v.all, failed: v.failed, failedKind: v["failed-kind"], failedAttempt: v["failed-attempt"], reason: v.reason, approve: v.approve === undefined ? undefined : Number(v.approve), approval: v.approval, decline: v.decline, attempt: v.attempt }, localPaseo,
      evaluate);
    process.stdout.write(v.json ? JSON.stringify(result, null, 2) + "\n" : JSON.stringify(result) + "\n");
    process.exitCode = result.status === "selected" ? 0 : result.status === "needs-approval" ? 5 : 6;
  } else if (command === "verify") {
    const explicit =
      v.provider !== undefined ||
      v.model !== undefined ||
      v.effort !== undefined ||
      v.mode !== undefined ||
      v.fast !== undefined;
    if (
      !v.agent ||
      !v.token ||
      v.repo ||
      v.base ||
      v.task ||
      v.out ||
      v.check ||
      ((v.pin !== undefined || v.role !== undefined) && explicit) ||
      (v.pin !== undefined || v.role !== undefined
        ? !v.pin || !v.role
        : !v.provider || !v.model || !v.effort)
    )
      throw new Error("Invalid verify options.");
    let expected: Route | undefined;
    let pinned: Record<RoleId, ResolvedRoute> | undefined;
    if (v.pin) {
      if (!roleIds.includes(v.role as RoleId)) throw new Error("Invalid route role.");
      pinned = readPin(v.pin, "verify").routes;
      expected = verificationRoute(v.pin, pinned, v.role as RoleId, v.agent, v.token);
    } else
      expected = {
        provider: v.provider!,
        model: v.model!,
        effort: v.effort!,
        ...(v.mode !== undefined ? { mode: v.mode } : {}),
        ...(v.fast !== undefined ? { fast: v.fast } : {}),
      } as Route;
    if (expected) {
      validateOverride(expected, "route");
      if (!expected.provider || !expected.model || !expected.effort) throw new Error("Invalid route.");
    }
    const result = expected ? verifyRoute({ agentId: v.agent, token: v.token, expected }) : { status: "unavailable" as const, observed: {}, evidence: {}, sources: [], reason: "no current selection", missing: [] };
    if (v.pin && pinned) appendEvents(v.pin, pinned, "verify", [{ role: v.role as RoleId, kind: "verified", agentId: v.agent, result: result.status,
      ...((v.role === "build" || v.role === "build-mechanical") && /^recovery-[0-9a-f-]{36}$/.test(v.token) ? { recoveryToken: v.token } : {}), ...(expected ? {route: expected} : {reason: "no current selection"}) }]);
    process.stdout.write(
      v.json
        ? JSON.stringify(result, null, 2) + "\n"
        : `${result.status}${result.reason ? `: ${result.reason}` : ""}${result.missing?.length ? ` (missing: ${[...new Set(result.missing.map((x) => x.field))].join(", ")})` : ""}\n`,
    );
    process.exitCode = result.status === "match" ? 0 : result.status === "mismatch" ? 4 : 2;
  } else {
    if (
      (v.task && v.pin) ||
      (command === "pin" && (!v.out || v.pin || v.check)) ||
      (command === "ls" && v.out)
    )
      throw new Error("Invalid route options.");
    let routes: Record<RoleId, ResolvedRoute>;
    if (v.pin) {
      routes = readPin(v.pin, v.check ? "check" : undefined).routes;
    } else {
      const { repo, base } = resolveBaseline(v.repo ?? process.cwd(), v.base);
      const task = v.task ? JSON.parse(readFileSync(v.task, "utf8")) : { requiredChecks: [] };
      const choice = v.blueprint === undefined ? undefined : chooseBlueprint(repo, base, v.blueprint);
      if (choice && choice.preset !== "delivery") throw new Error("Route pins require a delivery Blueprint.");
      const snapshot = Effect.runSync(resolveRouteSnapshotEffect(repo, base, task, choice?.named, choice?.named ? linkedRuntime : undefined));
      routes = snapshot.routes;
      if (command === "ls") {
        routes = Object.fromEntries(Object.entries(routes).map(([id, item]) => {
          const { candidates, effortDowngrade, ...baseItem } = item;
          return [id, { ...baseItem, ...(candidates && candidates.length > 1 ? { candidates } : {}), ...(effortDowngrade ? { effortDowngrade } : {}) }];
        })) as Record<RoleId, ResolvedRoute>;
      }
      if (command === "pin") {
        const bytes = JSON.stringify(snapshot, null, 2) + "\n";
        Effect.runSync(pinConfigEffect(v.out!, bytes, repo));
        process.stdout.write(bytes);
      }
    }
    if (command === "ls") {
      const events = v.pin ? readEvents(v.pin, routes) : undefined;
      const available = events ? roleIds.filter((id) => selection(routes[id], id, events)) : roleIds;
      const checkedRoutes = events ? Object.fromEntries(Object.entries(routes).map(([id, item]) => [id, {...item, route: selection(item, id as RoleId, events)?.route ?? item.route}])) as Record<RoleId, ResolvedRoute> : routes;
      const statuses: Partial<Record<RoleId, string>> | undefined = v.check ? checkRoutes(checkedRoutes, localPaseo, available) : undefined;
      if (statuses) for (const id of roleIds) if (!available.includes(id)) statuses[id] = "no-current-selection";
      const displayed = events ? pinView(routes, events) : routes;
      const output = statuses
        ? Object.fromEntries(
            Object.entries(displayed).map(([id, item]) => [
              id,
              { ...item, status: statuses[id as RoleId] },
            ]),
          )
        : displayed;
      if (v.json) process.stdout.write(JSON.stringify(output, null, 2) + "\n");
      else
        for (const [id, item] of Object.entries(output))
          process.stdout.write(`${id} ${JSON.stringify(item)}\n`);
      if (statuses && Object.values(statuses).some((s) => s !== "ok")) process.exitCode = 3;
    }
  }
} catch (error) {
  console.error((error as Error).message);
  process.exitCode = error instanceof CatalogFailure ? 2 : 1;
}
