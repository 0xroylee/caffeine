import { closeSync, existsSync, fsyncSync, openSync, readFileSync, ftruncateSync, writeSync } from "node:fs";
import { dirname, join } from "node:path";
import { billingFor, normalSpeed, workerRoles, roleIds, validateOverride } from "./resolve.ts";
import type { Candidate, Effort, ResolvedRoute, RoleId, Route } from "./resolve.ts";
import { supportsEffort, thinkingOptions } from "./catalog.ts";
import type { Paseo } from "./catalog.ts";

type Event = { recoveryToken?: string; role: RoleId; kind: string; agentId?: string; candidate?: number; route?: Route | undefined; reason?: string | undefined; result?: unknown; approval?: string | undefined };
type PickRequest = { escalation?: true; role?: RoleId; all?: true; failed?: true; failedKind?: string; failedAttempt?: string; reason?: string; approve?: number; approval?: string; decline?: true };
type PickOptions = { role?: RoleId | undefined; all?: boolean | undefined; failed?: boolean | undefined; failedKind?: string | undefined; failedAttempt?: string | undefined; reason?: string | undefined; approve?: number | undefined; approval?: string | undefined; decline?: boolean | undefined; attempt?: string | undefined };
type JournalLine = { seq: number; at: string; op: "pick" | "verify"; attempt?: string; request?: PickRequest; output?: PickResult; events: Event[] };
const requestFields = ["role", "all", "failed", "failedKind", "failedAttempt", "reason", "approve", "approval", "decline", "escalation"] as const;
function validRequest(value: unknown): value is PickRequest {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const v = value as Record<string, unknown>;
  if (v.escalation !== undefined) return v.escalation === true && Object.keys(v).every(key => ["escalation", "role", "reason"].includes(key)) && (v.role === "build" || v.role === "build-mechanical") && typeof v.reason === "string" && !!v.reason.trim();
  if (Object.keys(v).some((key) => !requestFields.includes(key as typeof requestFields[number]))) return false;
  if ((v.all === true) === (typeof v.role === "string" && workerRoles.includes(v.role as RoleId))) return false;
  if (v.all !== undefined && v.all !== true || v.role !== undefined && (typeof v.role !== "string" || !workerRoles.includes(v.role as RoleId))) return false;
  if (v.failed !== undefined && v.failed !== true || v.decline !== undefined && v.decline !== true) return false;
  if (v.failedAttempt !== undefined && (v.role !== "review" || !v.failed ||
      typeof v.failedAttempt !== "string" || !v.failedAttempt.trim())) return false;
  if (v.failed === true ? !["unavailable", "provider-error"].includes(v.failedKind as string) || typeof v.reason !== "string" || !v.reason.trim() : v.failedKind !== undefined || v.reason !== undefined) return false;
  if (v.approve !== undefined ? typeof v.approve !== "number" || !Number.isInteger(v.approve) || v.approve < 0 || typeof v.approval !== "string" || !v.approval.trim() : v.approval !== undefined) return false;
  if (v.failed && (v.approve !== undefined || v.decline) || v.approve !== undefined && v.decline || v.all && (v.failed || v.approve !== undefined || v.decline)) return false;
  return true;
}
function normalizeRequest(opts: PickOptions): PickRequest {
  return { ...(opts.all ? {all: true as const} : {role: opts.role!}), ...(opts.failed ? {failed: true as const, failedKind: opts.failedKind!, reason: opts.reason!, ...(opts.failedAttempt !== undefined ? {failedAttempt:opts.failedAttempt} : {})} : {}), ...(opts.approve !== undefined ? {approve: opts.approve, approval: opts.approval!} : {}), ...(opts.decline ? {decline: true as const} : {}) };
}
function sameRequest(a: PickRequest, b: PickRequest): boolean {
  return requestFields.every((key) => a[key] === b[key]);
}
export type PickResult = { status: "selected" | "needs-approval" | "blocked"; roles: Record<string, { status: string; candidate?: number; route?: Route; reason?: string }> };
const order: Effort[] = ["none", "low", "medium", "high", "xhigh", "max"];
const pathFor = (pin: string) => join(dirname(pin), "route-events.jsonl");
const kinds = ["selected", "skipped", "downgrade", "needs-approval", "approved", "declined", "failed", "blocked", "verified", "approval-lapsed", "ineffective", "warning"];
function readJournal(pin: string, routes: Record<RoleId, ResolvedRoute>): JournalLine[] {
  const path = pathFor(pin);
  if (!existsSync(path)) return [];
  const data = readFileSync(path, "utf8"), lines = data.split("\n");
  lines.pop(); // trailing empty line or torn operation
  return lines.map((line, index) => {
    try {
      const row = JSON.parse(line) as JournalLine;
      if (!row || typeof row !== "object" || row.seq !== index + 1 || !Number.isInteger(row.seq) || typeof row.at !== "string" || !row.at || !["pick", "verify"].includes(row.op) || !Array.isArray(row.events) || (row.attempt !== undefined && (typeof row.attempt !== "string" || !row.attempt.trim()))) throw new Error();
      if (row.output !== undefined && (!row.output || !["selected", "needs-approval", "blocked"].includes(row.output.status) || !row.output.roles || typeof row.output.roles !== "object" || Array.isArray(row.output.roles))) throw new Error();
      if (row.output) for (const [id, item] of Object.entries(row.output.roles)) {
        if (!roleIds.includes(id as RoleId) || !routes[id as RoleId] || !item || !["selected", "needs-approval", "blocked"].includes(item.status)) throw new Error();
        if (item.status === "blocked" && item.candidate !== undefined) {
          const count = routes[id as RoleId].candidates?.length || 1;
          if (!Number.isInteger(item.candidate) || item.candidate < 0 || item.candidate >= count || typeof item.reason !== "string" || !item.reason.trim()) throw new Error();
        }
        if (item.status !== "blocked") {
          const count = routes[id as RoleId].candidates?.length || 1;
          if (!Number.isInteger(item.candidate) || item.candidate! < 0 || item.candidate! >= count) throw new Error();
          validateOverride(item.route, "journal output route");
          if (!item.route?.provider || !item.route.model || !item.route.effort) throw new Error();
        }
      }
      if (row.attempt !== undefined && (row.op !== "pick" || row.output === undefined || !validRequest(row.request))) throw new Error();
      if (row.request !== undefined && (row.op !== "pick" || !validRequest(row.request))) throw new Error();
      for (const event of row.events) {
        if (!event || typeof event !== "object" || !kinds.includes(event.kind) || !roleIds.includes(event.role) || !routes[event.role]?.route || (row.op === "verify") !== (event.kind === "verified")) throw new Error();
        if (!["blocked", "verified"].includes(event.kind)) {
          const count = routes[event.role].candidates?.length || 1;
          if (!Number.isInteger(event.candidate) || event.candidate! < 0 || event.candidate! >= count) throw new Error();
        }
        const unavailableWithoutRoute = event.kind === "verified" && event.result === "unavailable" && event.reason === "no current selection" && event.route === undefined;
        if (event.kind !== "blocked" && !unavailableWithoutRoute) {
          validateOverride(event.route, "journal route");
          if (!event.route?.provider || !event.route.model || !event.route.effort) throw new Error();
        }
        if (event.agentId !== undefined && (event.kind !== "verified" || typeof event.agentId !== "string" || !event.agentId.trim())) throw new Error();
        if (event.kind === "verified" && !["match", "mismatch", "unavailable"].includes(event.result as string)) throw new Error();
        if (event.kind === "approved" && (typeof event.approval !== "string" || !event.approval.trim())) throw new Error();
        if (["skipped", "downgrade", "failed", "blocked", "approval-lapsed", "ineffective", "warning"].includes(event.kind) && (typeof event.reason !== "string" || !event.reason.trim())) throw new Error();
      }
      if (row.op === "verify" && row.events.length !== 1) throw new Error();
      return row;
    } catch { throw new Error(`Invalid event in ${path}.`); }
  });
}
export function readEvents(pin: string, routes: Record<RoleId, ResolvedRoute>): Event[] {
  return readJournal(pin, routes).flatMap((row) => row.events);
}
export function appendEvents(pin: string, routes: Record<RoleId, ResolvedRoute>, op: "pick" | "verify", events: Event[], attempt?: string, output?: PickResult, request?: PickRequest): void {
  const path = pathFor(pin), prior = readJournal(pin, routes);
  const fd = openSync(path, "a+");
  try {
    const data = readFileSync(path);
    if (data.length && data[data.length - 1] !== 10) ftruncateSync(fd, data.lastIndexOf(10) + 1);
    const line = JSON.stringify({ seq: prior.length + 1, at: new Date().toISOString(), op, ...(attempt !== undefined ? {attempt, request} : {}), ...(output !== undefined ? {output} : {}), events }) + "\n";
    if (writeSync(fd, line) !== Buffer.byteLength(line)) throw new Error(`Short write to ${path}.`);
    fsyncSync(fd);
  } finally { closeSync(fd); }
}
function sameRoute(a: Route | undefined, b: Route): boolean {
  return !!a && a.provider === b.provider && a.model === b.model && a.effort === b.effort && a.mode === b.mode && a.fast === b.fast;
}
type RoleState = { status: "unselected" | "selected" | "needs-approval" | "blocked" | "failed" | "declined" | "approval-lapsed"; candidate?: number | undefined; route?: Route | undefined };
function roleState(role: RoleId, events: Event[]): RoleState {
  const latest = [...events].reverse().find((e) => e.role === role && ["selected", "approved", "failed", "needs-approval", "declined", "blocked", "approval-lapsed"].includes(e.kind));
  if (!latest) return { status: "unselected" };
  return { status: latest.kind === "approved" ? "selected" : latest.kind as RoleState["status"], candidate: latest.candidate, route: latest.route };
}
// Earlier named pins marked API primaries with the billing baseline alone.
const isNamedPin = (item: ResolvedRoute) => item.namedBlueprint === true || item.billingBaseline !== undefined;

function namedRouteAuthorized(item: ResolvedRoute, role: RoleId, route: Route, events: Event[], candidate?: number) {
  if (!isNamedPin(item)) return true;
  const isChoice = (e: Event) => e.role === role && (e.kind === "approved" || e.kind === "selected");
  const chosen = events.findLastIndex(e => isChoice(e) && sameRoute(e.route, route) &&
    (candidate === undefined || e.candidate === candidate));
  const billing = billingFor(route);
  if (chosen < 0)
    return billing === "subscription" && (candidate === undefined || candidate === 0) && sameRoute(item.route, route);

  const index = events[chosen]!.candidate!;
  const pinned = item.candidates?.length ? item.candidates[index]?.route : item.route;
  if (pinned?.provider !== route.provider || pinned.model !== route.model) return false;
  const sameChoice = (e: Event) => e.candidate === index && sameRoute(e.route, route);
  const previous = events.findLastIndex((e, i) => i < chosen && e.role === role && !sameChoice(e) &&
    (e.kind === "selected" || e.kind === "failed" || e.kind === "ineffective"));
  const first = events.findIndex((e, i) => i > previous && isChoice(e) && sameChoice(e));
  const previousRoute = events[previous]?.route;
  const previousBilling = previousRoute ? billingFor(previousRoute) : item.billingBaseline ?? billingFor(item.route);
  // A restore may record the same selection again. Keep the original approval
  // boundary, and match the effective route as well as the candidate index.
  const transition = events.slice(previous + 1, first + 1);
  const pending = transition.some(e => e.role === role && e.kind === "needs-approval" && e.candidate === index);
  return (billing !== "api" && billing === previousBilling && !pending) ||
    transition.some(e => e.role === role && e.kind === "approved" && sameChoice(e));
}

export function selection(item: ResolvedRoute, role: RoleId, events: Event[]): { route: Route; candidate: number } | undefined {
  const state = roleState(role, events);
  if (state.status === "unselected") {
    if (isNamedPin(item) && billingFor(item.route) === "api") return undefined;
    return { route: item.route, candidate: 0 };
  }
  if (state.status === "selected" && state.route && state.candidate !== undefined &&
      namedRouteAuthorized(item, role, state.route, events, state.candidate))
    return { route: state.route, candidate: state.candidate };
  return undefined;
}
function reviewerLaunch(journal: JournalLine[], item: ResolvedRoute, token: string) {
  const launch = journal.find(row => row.attempt === token && row.request?.role === "review");
  if (!launch) return undefined;
  const picked = launch.output?.roles.review;
  const selected = selection(item, "review", journal.slice(0, launch.seq).flatMap(row => row.events));
  if (picked?.status !== "selected" || !selected || picked.candidate !== selected.candidate ||
      !sameRoute(picked.route, selected.route)) return null;
  return selected;
}

// READY can arrive after a sibling has moved the role to another candidate.
// Look up the selection at this launch, without changing the route for future launches.
export function verificationRoute(
  pin: string, routes: Record<RoleId, ResolvedRoute>, role: RoleId, agentId: string, token: string,
): Route | undefined {
  const journal = readJournal(pin, routes);
  const events = journal.flatMap(row => row.events);
  if (role === "review") {
    const launch = reviewerLaunch(journal, routes.review, token);
    if (launch !== undefined) return launch?.route;
    // Recovery uses a fresh READY token on an already verified agent.
    const prior = events.find(e => e.kind === "verified" && e.role === role &&
      e.agentId === agentId && e.result === "match");
    if (prior?.route) {
      return namedRouteAuthorized(routes.review, role, prior.route, events.slice(0, events.indexOf(prior)))
        ? prior.route : undefined;
    }
  }
  return selection(routes[role], role, events)?.route;
}

export function pinView(routes: Record<RoleId, ResolvedRoute>, events: Event[]) {
  return Object.fromEntries(Object.entries(routes).map(([id, item]) => {
    const role = id as RoleId, state = roleState(role, events), current = selection(item, role, events);
    return [id, { ...item, current: current?.route ?? null, state, events: events.filter((e) => e.role === role) }];
  }));
}
export type RouteEvaluator = (route: Route, downgrade: boolean) => { route?: Route; reason?: string; warning?: string | undefined };
function evaluateRoute(route: Route, downgrade: boolean, paseo: Paseo): ReturnType<RouteEvaluator> {
  const diagnostic = paseo(["provider", "diagnostic", route.provider, "--json"]) as Record<string, unknown>;
  if (diagnostic.available === false || diagnostic.status === "unavailable" || (typeof diagnostic.diagnostic === "string" && /(?:Status:\s*(?:Unavailable|Error|Loading)|Error:.*not configured)/i.test(diagnostic.diagnostic))) return { reason: "provider-unavailable" };
  const response = paseo(["provider", "models", route.provider, "--thinking", "--json"]) as any;
  const models = Array.isArray(response) ? response : response.models;
  if (!Array.isArray(models)) throw new Error("Invalid catalog response.");
  const model = models.find((m: any) => (typeof m === "string" ? m : m.id) === route.model);
  if (!model) return { reason: "model-not-in-catalog" };
  const thinking = thinkingOptions(model);
  if (supportsEffort(route.effort, thinking)) return { route };
  const lower = order.slice(0, order.indexOf(route.effort)).reverse().find((effort) => supportsEffort(effort, thinking));
  return downgrade && lower ? { route: { ...route, effort: lower } } : { reason: "effort-unsupported" };
}
function candidatesFor(item: ResolvedRoute): Candidate[] {
  return item.candidates?.length
    ? item.candidates.map(candidate => ({ ...candidate, billing: billingFor(candidate.route) }))
    : [{ route: item.route, billing: billingFor(item.route) }];
}

// Decide from the catalog and the current billing boundary without writing a journal.
function decideCandidate(
  candidate: Candidate,
  item: ResolvedRoute,
  boundary: { billing: Candidate["billing"]; provider?: string | undefined; approved?: boolean },
  paseo: Paseo,
  evaluate?: RouteEvaluator,
) {
  let evaluated: ReturnType<typeof evaluateRoute>;
  try { evaluated = evaluate ? evaluate(candidate.route, item.effortDowngrade === true) : evaluateRoute(candidate.route, item.effortDowngrade === true, paseo); }
  catch (error) { throw new CatalogFailure((error as Error).message); }
  if (!evaluated.route)
    return { status: "blocked", reason: evaluated.reason ?? "no usable candidate" } as const;
  const route = evaluated.route;
  // Billing approval covers the proposed candidate, including when the
  // currently selected candidate already uses the same API billing type.
  const providerChange = boundary.provider !== undefined && route.provider !== boundary.provider;
  const approval = !boundary.approved &&
    (candidate.billing === "api" || candidate.billing !== boundary.billing || providerChange);
  return {
    status: approval ? "needs-approval" as const : "selected" as const,
    route,
    warning: evaluated.warning ?? candidate.warning,
    downgrade: route.effort === candidate.route.effort ? undefined : `${candidate.route.effort} -> ${route.effort}`,
  };
}

export function previewPick(item: ResolvedRoute, paseo: Paseo, protectApiPrimary: boolean, evaluate?: RouteEvaluator) {
  const candidates = candidatesFor(item);
  const billing = item.billingBaseline ?? (protectApiPrimary ? "subscription" : candidates[0]!.billing);
  const reasons: string[] = [];
  for (const [candidate, requested] of candidates.entries()) {
    const adjusted = protectApiPrimary ? { ...requested, ...normalSpeed(requested.route) } : requested;
    const decision = decideCandidate(adjusted, item, { billing }, paseo, evaluate);
    if (decision.status !== "blocked") return { ...decision, candidate };
    reasons.push(decision.reason);
  }
  return { status: "blocked", reason: reasons.join(", ") || "no usable candidate" } as const;
}
function checkMismatch(ids: readonly RoleId[], routes: Record<RoleId, ResolvedRoute>, events: Event[]): void {
  // A mismatch must win over retries too, so a stopped run cannot resume by replaying an attempt.
  for (const role of ids) {
    const item = routes[role]; if (!item?.route) throw new Error(`Missing route ${role}.`);
    // Concurrent reviewers can still be running on an earlier candidate.
    if (role === "review" && events.some(e => e.role === role && e.kind === "verified" && e.result === "mismatch"))
      throw new Error("route mismatch recorded; stop and report");
    const prior = [...events].reverse().find((e) => e.role === role && (e.kind === "selected" || e.kind === "approved"));
    const checkedRoute = prior?.route ?? item.route;
    const selectionIndex = events.findLastIndex((e) => e.role === role && (e.kind === "selected" || e.kind === "approved"));
    const mismatch = events.slice(selectionIndex + 1).some((e) => e.role === role && e.kind === "verified" && e.result === "mismatch" && sameRoute(e.route, checkedRoute));
    if (mismatch) throw new Error("route mismatch recorded; stop and report");
  }
}
function replaySelection(row: JournalLine, routes: Record<RoleId, ResolvedRoute>, journal: JournalLine[]) {
  const output = row.output!;
  const events = journal.slice(0, row.seq).flatMap(entry => entry.events);
  for (const [id, choice] of Object.entries(output.roles)) {
    const role = id as RoleId;
    if (choice.status === "selected" && choice.route &&
        !namedRouteAuthorized(routes[role], role, choice.route, events, choice.candidate))
      throw new Error("The previous selection requires recorded approval.");
  }
  return output;
}

export class CatalogFailure extends Error {}
export function pick(pin: string, routes: Record<RoleId, ResolvedRoute>, opts: PickOptions, paseo: Paseo, evaluate?: RouteEvaluator): PickResult {
  const ids = opts.all ? workerRoles : opts.role && workerRoles.includes(opts.role) ? [opts.role] : [];
  if (!ids.length || (opts.all && opts.role) || (opts.all && (opts.failed || opts.approve !== undefined || opts.decline)) || (opts.failed && (opts.approve !== undefined || opts.decline)) || (opts.approve !== undefined && opts.decline) || (opts.failed && (!opts.reason?.trim() || !["unavailable", "provider-error"].includes(opts.failedKind ?? ""))) || (!opts.failed && (opts.failedKind !== undefined || opts.reason !== undefined)) || (opts.approve !== undefined && (!Number.isInteger(opts.approve) || opts.approve < 0 || !opts.approval?.trim())) || (opts.approve === undefined && opts.approval !== undefined) || (opts.attempt !== undefined && !opts.attempt.trim())) throw new Error("Invalid pick options.");
  const request = normalizeRequest(opts);
  if (opts.failedAttempt !== undefined && (!opts.failed || !validRequest(request))) throw new Error("Invalid failed reviewer attempt.");
  const journal = readJournal(pin, routes);
  const events = journal.flatMap((row) => row.events);
  checkMismatch(ids, routes, events);
  const replay = opts.attempt && [...journal].reverse().find((row) => row.attempt === opts.attempt);
  if (replay) {
    if (!sameRequest(replay.request!, request)) throw new Error(`attempt ${opts.attempt} was already used for a different request`);
    return replaySelection(replay, routes, journal);
  }
  const pending: Event[] = [], results: PickResult["roles"] = {};
  for (const role of ids) {
    const item = routes[role]!;
    const candidates = candidatesFor(item);
    const current = selection(item, role, events);
    const state = roleState(role, events);
    const latest = [...events].reverse().find((e) => e.role === role && ["needs-approval", "declined", "selected", "approved", "failed", "blocked", "approval-lapsed"].includes(e.kind));
    const failedLaunch = opts.failedAttempt === undefined ? undefined
      : reviewerLaunch(journal, item, opts.failedAttempt);
    if (opts.failedAttempt !== undefined && !failedLaunch)
      throw new Error("Unknown or unselected failed reviewer attempt.");
    // A sibling already moved the active selection. Preserve any pending billing
    // decision or exhaustion instead of failing a candidate this worker never used.
    const moved = failedLaunch && (!current || current.candidate !== failedLaunch.candidate ||
      !sameRoute(failedLaunch.route, current.route));
    if ((!opts.failed || moved) && opts.approve === undefined && !opts.decline && state.status !== "unselected" && state.status !== "approval-lapsed") {
      if (state.status === "selected" && current) results[role] = {status: "selected", candidate: current.candidate, route: current.route};
      else if (state.status === "needs-approval" && state.route && state.candidate !== undefined) results[role] = {status: "needs-approval", candidate: state.candidate, route: state.route};
      else {
        const previous = [...journal].reverse().find((row) => row.events.some((e) => e.role === role && (e.kind === "failed" || e.kind === "declined")))?.output?.roles[role];
        results[role] = state.status === "blocked" || !previous || previous.status === "selected" ? {status: "blocked"} : previous;
      }
      continue;
    }
    if (moved) {
      results[role] = {status:"blocked"};
      continue;
    }
    if (opts.failed && !current) throw new Error("no current selection");
    let start = opts.failed ? current!.candidate + 1 : state.status === "approval-lapsed" ? state.candidate! + 1 : 0;
    if (opts.failed) pending.push({ role, kind: "failed", candidate: current!.candidate, route: current!.route, reason: `${opts.failedKind}: ${opts.reason}` });
    if (opts.approve !== undefined || opts.decline) {
      if (latest?.kind !== "needs-approval" || latest.candidate === undefined || (opts.approve !== undefined && latest.candidate !== opts.approve)) throw new Error("No matching approval pending.");
      start = latest.candidate + (opts.decline ? 1 : 0);
      if (opts.decline) pending.push({ role, kind: "declined", candidate: latest.candidate, route: latest.route });
    }
    let outcome: PickResult["roles"][string] | undefined;
    const previous = events.findLast(e => e.role === role && ["selected", "approved"].includes(e.kind));
    const priorRoute = previous?.route ?? (opts.failed ? current?.route : undefined);
    const billing = priorRoute ? billingFor(priorRoute) : item.billingBaseline ?? candidates[0]!.billing;
    const quality = events.findLast(e => e.role === role && ["ineffective", "selected", "approved"].includes(e.kind));
    const provider = quality?.kind === "ineffective" ? quality.route?.provider : undefined;
    const indexes = candidates.map((_, index) => index).filter((index) => index >= start && (opts.approve === undefined || index === opts.approve));
    if (opts.decline) indexes.sort((a, b) => Number(candidates[b]!.billing === billing) - Number(candidates[a]!.billing === billing));
    for (const index of indexes) {
      const candidate = candidates[index]!;
      const decision = decideCandidate(candidate, item, {
        billing, provider, approved: opts.approve === index,
      }, paseo, evaluate);
      if (decision.status === "blocked") {
        if (opts.approve !== undefined) {
          pending.push({ role, kind: "approval-lapsed", candidate: index, route: candidate.route, reason: decision.reason });
          outcome = { status: "blocked", candidate: index, reason: `approved candidate ${index} is no longer usable` };
          continue;
        }
        pending.push({ role, kind: "skipped", candidate: index, route: candidate.route, reason: decision.reason }); continue;
      }
      const { route, warning, downgrade } = decision;
      if (decision.status === "needs-approval") {
        pending.push({ role, kind: "needs-approval", candidate: index, route });
        outcome = { status: "needs-approval", candidate: index, route }; break;
      }
      if (warning) pending.push({ role, kind: "warning", candidate: index, route, reason: warning });
      if (downgrade) pending.push({ role, kind: "downgrade", candidate: index, route, reason: downgrade });
      if (opts.approve === index) pending.push({ role, kind: "approved", candidate: index, route, approval: opts.approval });
      pending.push({ role, kind: "selected", candidate: index, route });
      outcome = { status: "selected", candidate: index, route }; break;
    }
    if (!outcome && (opts.decline || state.status === "approval-lapsed")) {
      // A declined or lapsed quality switch leaves a usable worker route. An unavailable
      // provider, by contrast, must never be silently selected again.
      const index = events.findLastIndex(e => e.role === role && ["ineffective", "failed", "selected", "approved"].includes(e.kind) &&
        (isNamedPin(item) || e.kind !== "approved"));
      const prior = events[index];
      if (prior?.kind === "ineffective" && prior.route && prior.candidate !== undefined) {
        const earlier = isNamedPin(item) ? selection(item, role, events.slice(0, index)) : undefined;
        if (!isNamedPin(item) ||
            (earlier?.candidate === prior.candidate && sameRoute(earlier.route, prior.route))) {
          pending.push({ role, kind: "selected", candidate: prior.candidate, route: prior.route });
          outcome = { status: "selected", candidate: prior.candidate, route: prior.route };
        }
      }
    }
    if (!outcome) { pending.push({ role, kind: "blocked", reason: "no usable candidate" }); outcome = { status: "blocked" }; }
    results[role] = outcome;
  }
  const status = Object.values(results).some((x) => x.status === "needs-approval") ? "needs-approval" : Object.values(results).some((x) => x.status === "blocked") ? "blocked" : "selected";
  const result: PickResult = { status, roles: results };
  // An attempt key still needs its line, so a later different request with that key fails.
  if (pending.length || opts.attempt !== undefined) appendEvents(pin, routes, "pick", pending, opts.attempt, result, request);
  return result;
}

// Escalation records a quality outcome separately from infrastructure failure.
export function escalate(pin: string, routes: Record<RoleId, ResolvedRoute>, role: "build" | "build-mechanical", attempt: string, reason: string, paseo: Paseo): PickResult {
  if ((role !== "build" && role !== "build-mechanical") || typeof attempt !== "string" || !attempt.trim() || typeof reason !== "string" || !reason.trim()) throw new Error("Invalid escalation options.");
  const journal = readJournal(pin, routes), events = journal.flatMap(row => row.events);
  checkMismatch([role], routes, events);
  const request: PickRequest = { escalation: true, role, reason };
  const replay = journal.find(row => row.attempt === attempt);
  if (replay) {
    if (!sameRequest(replay.request!, request)) throw new Error(`attempt ${attempt} was already used for a different request`);
    return replaySelection(replay, routes, journal);
  }
  const item = routes[role], current = selection(item, role, events);
  if (!current) throw new Error("no current selection");
  const candidates = candidatesFor(item);
  const pending: Event[] = [{ role, kind: "ineffective", candidate: current.candidate, route: current.route, reason }];
  for (let index = current.candidate + 1; index < candidates.length; index++) {
    const candidate = candidates[index]!;
    const decision = decideCandidate(candidate, item, {
      billing: billingFor(current.route), provider: current.route.provider,
    }, paseo);
    if (decision.status === "blocked") { pending.push({ role, kind: "skipped", candidate: index, route: candidate.route, reason: decision.reason }); continue; }
    const { route, status, warning, downgrade } = decision;
    if (status === "needs-approval") pending.push({ role, kind: "needs-approval", candidate: index, route });
    else {
      if (warning) pending.push({ role, kind: "warning", candidate: index, route, reason: warning });
      if (downgrade) pending.push({ role, kind: "downgrade", candidate: index, route, reason: downgrade });
      pending.push({ role, kind: "selected", candidate: index, route });
    }
    const result: PickResult = { status, roles: { [role]: { status, candidate: index, route } } };
    appendEvents(pin, routes, "pick", pending, attempt, result, request);
    return result;
  }
  throw new Error("no usable fallback candidate");
}

// The current catalog choice alone cannot establish why a correction changed
// models. Require the exact recovery operation and any subsequent approval.
export function assertRecoverySelection(
  pin: string, routes: Record<RoleId, ResolvedRoute>, role: RoleId,
  attempt: string, previous: Route, chosen: Route,
) {
  if (sameRoute(previous, chosen)) return;
  const journal = readJournal(pin, routes);
  const index = journal.findIndex(row => row.attempt === attempt &&
    row.request?.escalation && row.request.role === role &&
    row.events.some(e => e.role === role && e.kind === "ineffective" && sameRoute(e.route, previous)));
  const events = journal.slice(index).flatMap(row => row.events).filter(e => e.role === role);
  const selections = events.filter(e => e.kind === "selected");
  if (index < 0 || events.some(e => e.kind === "failed") || selections.length !== 1 ||
      !sameRoute(selections[0]?.route, chosen))
    throw new Error("A changed correction route requires a tree-bound escalation.");
  const named = isNamedPin(routes[role]);
  const selected = selections[0]!;
  const approvalEvents = named ? events.slice(0, events.indexOf(selected)) : events;
  if ((chosen.provider !== previous.provider || billingFor(chosen) !== billingFor(previous) ||
      (named && billingFor(chosen) === "api")) &&
      !approvalEvents.some(e => e.kind === "approved" && sameRoute(e.route, chosen) &&
        (!named || e.candidate === selected.candidate)))
    throw new Error("The changed correction route requires recorded approval.");
}
