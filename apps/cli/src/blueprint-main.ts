import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { readHost } from "@caffeine/core/host/settings";
import { machine } from "./machine-runtime.ts";
import { runtimeName } from "@caffeine/core/shared/runtime-selection";
import { workerSettings } from "@caffeine/core/jobs/runtime";
import { normalSpeed, workerRoles, type RoleId } from "@caffeine/core/routes/resolve";
import { previewPick } from "@caffeine/core/routes/pick";
import { localPaseo } from "@caffeine/core/routes/catalog";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { blueprintCatalog, chooseBlueprint, defaultAdvisoryModel, gitEnv, nativeDeliveryRoutes, previewBlueprint, resolveAdvisoryBlueprint, resolveHostedAdvisory, resolveBaseline, resolveConfig, resolveLocalConfig, repositoryPublication } from "@caffeine/core/intake-task/repo-config";
import { hasNativeRunRequest, paseoControllerRoutes, paseoJobRouteError, previewHostRoute } from "@caffeine/delivery/native-route";
import { defaultBlueprint } from "@caffeine/core/workflow/blueprint";
import { advise, replayNamedAdvisory } from "@caffeine/core/workflow/advisory";
import { namedRunLookup, previewTrigger, triggeredRun } from "@caffeine/core/workflow/trigger";
import { selectBlueprint } from "@caffeine/core/workflow/named-blueprints";
import { selectPublisherId } from "@caffeine/publication/selection";
import { presets, ticketTask } from "@caffeine/core/workflow/presets";
import { deliveryArgs, invalidPrHandoffTrigger, workflowArgs } from "./delivery-options.ts";

function previewPublication(repo: string, setting?: { plugin: string }) {
  // The file publisher binds to the configured GitHub repository even when
  // the fixture rewrites origin to a local bare remote.
  const originArgs = setting?.plugin === "file-publication"
    ? ["config", "--get-all", "remote.origin.url"]
    : ["remote", "get-url", "origin"];
  const remote = spawnSync("git", ["-C", repo, ...originArgs], {
    encoding: "utf8", env: gitEnv(),
  }).stdout?.trim();
  const identity = /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([\w.-]+\/[\w.-]+)$/i
    .exec(remote?.replace(/\.git$/i, "") ?? "")?.[1];
  try {
    if (!identity && setting?.plugin === "file-publication")
      throw new Error("The GitHub origin is required to check the host publication binding.");
    return { plugin: selectPublisherId(identity ?? "", setting) };
  } catch (error) {
    return { plugin: setting?.plugin ?? "github-publication", blocked: (error as Error).message };
  }
}

function taskSettings(path?: string, runtime?: string, raw?: string) {
  const task = path ? JSON.parse(raw ?? readFileSync(path, "utf8")) : { requiredChecks: [] };
  if (runtime !== undefined) {
    if (!task || typeof task !== "object" || Array.isArray(task)) throw new Error("Expected task settings.");
    task.runtime = runtimeName(runtime);
  }
  return task;
}

function list(args: string[]) {
  const { values, positionals } = parseArgs({
    args, allowPositionals: true,
    options: { repo: { type: "string" }, base: { type: "string" }, json: { type: "boolean" } },
  });
  if (positionals.length > 1)
    throw new Error("Usage: caffeine blueprint list [NAME] [--repo DIR] [--base REV] [--json]");
  let baseline;
  if (values.repo || values.base) baseline = resolveBaseline(values.repo ?? process.cwd(), values.base);
  else {
    try { baseline = resolveBaseline(process.cwd()); } catch { /* Personal catalog outside a checkout. */ }
  }
  const { project, personal } = blueprintCatalog(baseline?.repo, baseline?.base);
  const entries = [
    ...presets,
    ...(["project", "personal"] as const).flatMap(origin =>
      Object.entries(origin === "project" ? project : personal.entries).map(([name, entry]) => ({
        name: `${origin}:${name}`, origin, ...entry,
        triggers: presets.find(preset => preset.name === entry.extends)!.triggers
          .filter(trigger => trigger !== "ticket.ready"),
      }))),
  ];
  const requested = positionals[0];
  const choice = requested ? selectBlueprint(requested, project, personal) : undefined;
  const filtered = choice ? entries.filter(entry => entry.name === (choice.named
    ? `${choice.named.pin.origin}:${choice.named.pin.name}`
    : choice.preset)) : entries;
  if (values.json) {
    console.log(JSON.stringify(personal.repair
      ? { blueprints: filtered, personal: { status: "needs-repair", ...personal.repair } }
      : filtered, null, 2));
  } else {
    for (const entry of filtered) {
      const triggers = entry.triggers.map(t => t === "ticket.ready" ? "ticket.ready (managed queue)" : t);
      console.log([entry.name, entry.description, triggers.join(", ")].filter(Boolean).join(" · "));
    }
    if (personal.repair)
      console.log(`Personal Blueprints need repair at ${personal.repair.path}: ${personal.repair.reason}`);
  }
}

function directLinkedRuntime() {
  const state = readHost();
  return state.status === "ok" ? state.value.runtime?.default ?? undefined : undefined;
}

const advisoryArgs = {
  base: { type: "string" },
  model: { type: "string" },
  direct: { type: "boolean" },
  hosted: { type: "boolean" },
} as const;

function runDelivery(args: string[]) {
  const child = spawnSync(process.execPath, [
    fileURLToPath(new URL("../workers/delivery.mjs", import.meta.url)), "run", ...args,
  ], { stdio: "inherit" });
  if (child.error) throw child.error;
  process.exitCode = child.status ?? 3;
}

async function run(args: string[]) {
  const { values: v, positionals: n } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      ...deliveryArgs,
      ...advisoryArgs,
    },
  });
  if (n.length !== 1 || !v.repo || !v.brief || !v.run)
    throw new Error(
      "Usage: caffeine blueprint run review|triage --repo DIR --brief FILE --run DIR [--base REV] [--schedule CRON | --trigger EVENT --event-id ID] [--json]",
    );
  const requested = n[0]!;
  // Delivery refuses these arguments before it can look up a schedule or dispatch work.
  if (requested !== "delivery" && (invalidPrHandoffTrigger(v) || (v["pr-handoff"] && v["event-id"] !== undefined)))
    return runDelivery(args);
  const now = new Date();
  if (v.hosted && (v.direct || v.model)) throw new Error("Choose hosted advisory or the direct Claude judge.");
  const builtin = presets.some(entry => entry.name === requested);
  const implicitHosted = requested !== "delivery" && !v.direct && !v.model && (() => {
    if (!builtin) return true;
    if (v.runtime || v.hosted) return false;
    const entry = triggeredRun(requested, { repo: v.repo!, run: v.run!, trigger: v.trigger, schedule: v.schedule, eventId: v["event-id"] }, now);
    if (entry && (existsSync(join(entry.run, "hosted-advisory.json")) || hasNativeRunRequest(entry.run))) return true;
    if (entry && existsSync(join(entry.run, "assignment.json"))) return false;
    const host = readHost();
    if (host.status === "needs-repair") throw new Error(`Host settings need repair at ${host.path}: ${host.reason}`);
    return host.status === "ok" && !!host.value.runtime?.default;
  })();
  const hosted = requested !== "delivery" && !v.direct && !v.model && (v.hosted || v.runtime !== undefined || implicitHosted);
  const baseline = builtin && !hosted ? undefined : resolveBaseline(v.repo, v.base);
  const triggerOptions = { repo: baseline?.repo ?? v.repo, run: v.run, trigger: v.trigger, schedule: v.schedule, eventId: v["event-id"] };
  const rawTask = baseline && v.task ? readFileSync(v.task, "utf8") : undefined;
  const deliveryOptions = [v.checks, v["implementer-pane"], v["reviewer-pane"], v.checkpoints, v["max-attempts"], v["wait-ms"],
    ...(v["pr-handoff"] === undefined ? [] : [v["pr-handoff"]]),
    ...(v.coordination === undefined ? [] : [v.coordination])];
  const requestHash = baseline && createHash("sha256").update(
    JSON.stringify([v.base, v.model, v.runtime, rawTask, v.schedule, v["event-id"], ...deliveryOptions]),
  ).digest("hex");
  const present = (report: { report: string; run: string }) => console.log(v.json ? JSON.stringify(report) : report.report);
  const notDue = () => console.log(v.json ? '{"status":"not-due"}' : "Not due");

  if (hosted && baseline && requestHash) {
    const { hostedAdvisory, hostedClaim } = await import("@caffeine/delivery/hosted-advisory");
    const approve = (preset: string) => {
      if (preset !== "review" && preset !== "triage") throw new Error("Use --hosted only with review or triage.");
      return preset;
    };
    const lookup = builtin
      ? (() => {
        const entry = triggeredRun(requested, triggerOptions, now);
        return entry && { directories: [entry.run], trigger: entry.trigger };
      })()
      : namedRunLookup(requested, triggerOptions, now);
    if (!lookup?.directories.length) return notDue();
    const saved = lookup.directories.flatMap(path => {
      const claim = hostedClaim(baseline.repo, path);
      return claim ? [claim] : [];
    });
    if (saved.length > 1) throw new Error("Use the original qualified Blueprint name and run directory.");
    const pending = lookup.directories.some(hasNativeRunRequest);
    if (saved[0]) {
      const { run, pin } = saved[0];
      return present(await hostedAdvisory({ ...baseline, name: approve(pin.preset), trigger: lookup.trigger,
        run, brief: v.brief, requestHash }, requested, { requiredChecks: [] }, undefined, pin));
    }
    if (!pending && implicitHosted && !v.runtime && !v.hosted) {
      if (builtin) {
        const claim = join(lookup.directories[0]!, "assignment.json");
        if (existsSync(claim)) {
          const entry = triggeredRun(requested, triggerOptions, now)!;
          const report = advise({ ...entry, repo: v.repo, base: v.base ?? "HEAD", brief: v.brief, model: defaultAdvisoryModel });
          return present({ ...report, run: entry.run });
        }
      } else {
        const prior = replayNamedAdvisory({
          repo: baseline.repo, ...lookup, requested, brief: v.brief, model: v.model, requestHash,
        });
        if (prior) return present(prior);
      }
    }
    const { preset, named } = chooseBlueprint(baseline.repo, baseline.base, requested);
    if (preset !== "delivery" || v.hosted) {
      const name = approve(preset);
      if (deliveryOptions.some(value => value !== undefined)) throw new Error("These options require a delivery Blueprint.");
      const entry = triggeredRun(name, { ...triggerOptions, blueprintId: named && `${named.pin.origin}:${named.pin.name}` }, now);
      if (!entry) return notDue();
      return present(await hostedAdvisory({ ...baseline, ...entry, name, brief: v.brief, requestHash },
        requested, taskSettings(v.task, v.runtime, rawTask), named, undefined, machine));
    }
  }
  if (baseline && requestHash) {
    const lookup = namedRunLookup(requested, triggerOptions, now);
    if (!lookup) return notDue();
    const saved = hosted && lookup.directories.some(hasNativeRunRequest) ? undefined : replayNamedAdvisory({
      repo: baseline.repo, ...lookup, requested, brief: v.brief, model: v.model, requestHash,
    });
    if (saved) {
      if (deliveryOptions.some(value => value !== undefined)) throw new Error("These options require a delivery Blueprint.");
      return present(saved);
    }
  }
  const choice = baseline ? chooseBlueprint(baseline.repo, baseline.base, requested) : undefined;
  const preset = choice?.preset ?? requested;
  const named = choice?.named;
  if (preset === "delivery") return runDelivery(args);
  if (deliveryOptions.some(value => value !== undefined) || (!named && (v.task || (v.runtime && !v.direct && !v.model))))
    throw new Error("These options require a delivery or named Blueprint.");
  if (named?.target === "pr") throw new Error("This Blueprint requests PR delivery. A confirmed PR handoff is required.");
  const entry = triggeredRun(preset, {
    ...triggerOptions, blueprintId: named && `${named.pin.origin}:${named.pin.name}`,
  }, now);
  if (!entry) return notDue();
  let model = v.model;
  if (named && baseline) {
    const advisory = resolveAdvisoryBlueprint(
      baseline.repo, baseline.base, taskSettings(v.task, v.runtime, rawTask), named, v.model, directLinkedRuntime,
    );
    const { pin } = advisory;
    if (pin.workflow_policy?.delivery?.target === "pr")
      throw new Error("This Blueprint requests PR delivery. A confirmed PR handoff is required.");
    model = advisory.model;
    if (!model) throw new Error("Advisory runs use the direct Claude judge. Supply a Claude --model.");
  }
  const result = advise({
    ...entry,
    repo: v.repo,
    base: baseline?.base ?? v.base ?? "HEAD",
    brief: v.brief,
    model: model ?? defaultAdvisoryModel,
    blueprint: named?.pin,
    requestHash,
  });
  present({ ...result, run: entry.run });
}

try {
  const [command, ...args] = process.argv.slice(2);
  if (command === "list") list(args);
  else if (command === "run") await run(args);
  else {
    if (command !== "preview")
      throw new Error(
        "Usage: caffeine blueprint list | preview [delivery|review|triage] --repo DIR [--schedule EXPR | --trigger EVENT [--event-id ID]] [--base REV] [--task FILE] [--json]",
      );
    const { values: options, positionals } = parseArgs({
      args,
      options: {
        ...workflowArgs,
        ...advisoryArgs,
        check: { type: "boolean" },
      },
      allowPositionals: true,
    });
    if (!options.repo || positionals.length > 1)
      throw new Error(
        "Usage: caffeine blueprint preview [delivery|review|triage] --repo DIR [--schedule EXPR | --trigger EVENT [--event-id ID]] [--base REV] [--task FILE] [--json]",
      );
    const { repo, base } = resolveBaseline(options.repo, options.base);
    const { preset, named } = chooseBlueprint(repo, base, positionals[0] ?? "delivery");
    if (named && options.trigger === "ticket.ready")
      throw new Error("Managed tickets use built-in delivery.");
    const { selection, schedule } = previewTrigger(preset, {
      trigger: options.trigger,
      schedule: options.schedule,
      eventId: options["event-id"],
    });
    const scheduleText = schedule
      ? `${schedule.expression} · ${schedule.timezone} · ${schedule.due ? "due now" : "not due now"}`
      : undefined;
    if (preset === "delivery" && options.model !== undefined)
      throw new Error("The --model option selects the advisory judge. Use task routes for delivery.");
    if (options.hosted && (options.direct || options.model)) throw new Error("Choose hosted advisory or the direct Claude judge.");
    const host = preset !== "delivery" && !named && !options.direct && !options.model && !options.runtime && !options.hosted
      ? readHost() : undefined;
    if (host?.status === "needs-repair") throw new Error(`Host settings need repair at ${host.path}: ${host.reason}`);
    const hosted = preset !== "delivery" && !options.direct && !options.model &&
      (named || options.runtime || options.hosted || (host?.status === "ok" && host.value.runtime?.default));
    if (hosted || named || options.runtime !== undefined || options.check || options.model !== undefined || options.direct) {
      const task = taskSettings(options.task, options.runtime);
      const hostedPreview = hosted ? resolveHostedAdvisory(repo, base, task, named, machine) : undefined;
      const advisory = preset === "delivery" || hostedPreview ? undefined
        : resolveAdvisoryBlueprint(repo, base, task, named, options.model, named ? directLinkedRuntime : undefined);
      const { pin, choice, routes } = hostedPreview ?? advisory ?? previewBlueprint(repo, base,
        selection.trigger === "ticket.ready" ? ticketTask(task) : task,
        { named, managed: selection.trigger === "ticket.ready", linked: selection.trigger === "ticket.ready" ? undefined : machine });
      const graph = preset === "delivery" ? pin.blueprint ?? defaultBlueprint
        : { start: "judge", stages: { judge: { action: preset, worker: "review" } } };
      const warnings: string[] = [];
      const native = !advisory && !hostedPreview && choice.name !== "paseo" ? nativeDeliveryRoutes(routes, false, pin.blueprint ?? defaultBlueprint) : undefined;
      let piProfile: { provider: string; model: string; thinking?: string } | undefined;
      if (advisory) {
        warnings.push(advisory.model ? "Advisory runs use the direct Claude judge."
          : "Advisory runs use the direct Claude judge. Supply a Claude --model.");
      }
      else if (!hostedPreview && choice.name !== "paseo" && !native) {
        warnings.push("Local delivery on this runtime uses its Pi host profile. Per-role overrides require Paseo.");
        try {
          const profile = workerSettings()[choice.name];
          if (profile.enabled && profile.model) piProfile = profile;
        } catch (error) {
          warnings.push((error as Error).message);
        }
      }
      const controllerRoutes = preset === "delivery" && choice.name === "paseo" &&
        selection.trigger !== "ticket.ready"
        ? paseoControllerRoutes(routes) : undefined;
      const roles = Object.fromEntries(Object.entries(routes).filter(([id]) =>
        preset === "delivery" ? id !== "grill" : id === "review"
      ).map(([id, item]) => {
        const requested = { ...item.route, fast: item.route.fast ?? false };
        const choices = { sources: item.sources, requested, ...(item.candidates ? { candidates: item.candidates } : {}) };
        if (advisory) return [id, {
          ...choices,
          effective: advisory.model ? { provider: "claude", model: advisory.model, effort: null, fast: false } : null,
        }];
        if (hostedPreview || native) {
          const pinned = hostedPreview?.route ?? (id === native?.buildRole ? native.implementer
            : id === "review" ? native?.reviewer
            : id === native?.planRole ? native.plan
            : id === "build-mechanical" ? native?.fix : undefined);
          if (!pinned) return [id, { ...choices, effective: null }];
          const decision = previewHostRoute(pinned, choice.name);
          if (decision.status === "blocked") return [id, { ...choices, ...decision, effective: null }];
          if (decision.warning) warnings.push(`${id}: ${decision.warning}`);
          if (decision.downgrade) warnings.push(`${id}: ${decision.downgrade}.`);
          return [id, { ...choices, candidate: decision.candidate, status: decision.status,
            harness: decision.route.provider, ...(decision.status === "selected" ? { effective: decision.route }
              : { effective: null, pending: decision.route }) }];
        }
        if (choice.name !== "paseo") return [id, {
          ...choices,
          effective: piProfile ? { provider: piProfile.provider, model: piProfile.model, effort: piProfile.thinking ?? null, fast: false } : null,
        }];
        const role = id as RoleId;
        const controllerJob = controllerRoutes && workerRoles.includes(role);
        if (controllerRoutes && !controllerJob)
          return [id, { ...choices, status: "unused", effective: null }];
        const routeItem = controllerJob ? controllerRoutes[role] : item;
        if (options.check) {
          try {
            const checked = previewPick(routeItem, localPaseo, !!named);
            if (checked.status === "blocked") return [id, { ...choices, ...checked, effective: null }];
            if (checked.warning) warnings.push(`${id}: ${checked.warning}`);
            if (checked.downgrade) warnings.push(`${id}: effort ${checked.downgrade}.`);
            const route = { ...checked.route, fast: checked.route.fast ?? false };
            const reason = controllerJob && checked.status === "selected" && paseoJobRouteError(route, role);
            if (reason) return [id, { ...choices, status: "blocked", reason, effective: null }];
            return [id, {
              ...choices, status: checked.status, candidate: checked.candidate,
              ...(checked.status === "needs-approval" ? { effective: null, pending: route } : { effective: route }),
            }];
          } catch (error) {
            return [id, { ...choices, status: "provider-unavailable", reason: (error as Error).message, effective: null }];
          }
        }
        const preview = controllerJob && !named ? { route: routeItem.route } : normalSpeed(routeItem.route);
        const warning = preview.warning ?? (controllerJob ? routeItem.candidates?.[0]?.warning : undefined);
        if (warning) warnings.push(`${id}: ${warning}`);
        const reason = controllerJob && paseoJobRouteError(preview.route, role);
        return [id, reason ? { ...choices, status: "blocked", reason, effective: null }
          : { ...choices, status: "unchecked", effective: { ...preview.route, fast: preview.route.fast ?? false } }];
      }));
      if (selection.trigger !== "ticket.ready" && (named?.target === "pr" || pin.workflow_policy?.delivery?.target === "pr"))
        warnings.push("Run refused: this Blueprint requests PR delivery and requires a confirmed PR handoff.");
      const output = {
        selection: { ...selection, ...(named ? { blueprint: named.pin } : {}) },
        base, graph, runtime: choice,
        target: pin.workflow_policy?.delivery?.target ?? (selection.trigger === "ticket.ready" ? "pr" : "local"),
        roles, checks: pin.required_checks, publication: previewPublication(repo, pin.publication), warnings,
        ...(pin.workflow_policy ? { workflow_policy: pin.workflow_policy } : {}),
        ...(pin.adaptive ? { adaptive: pin.adaptive } : {}),
        ...(schedule ? { schedule } : {}),
      };
      if (options.json) console.log(JSON.stringify(output, null, 2));
      else {
        console.log(`Blueprint ${named?.pin.name ?? preset} (${selection.trigger})`);
        console.log(`Runtime ${choice.name} (${choice.source}) · ${output.target}`);
        for (const [id, stage] of Object.entries(graph.stages)) console.log(`${id} ${JSON.stringify(stage)}`);
        for (const [id, route] of Object.entries(roles)) console.log(`${id} ${JSON.stringify(route)}`);
        console.log(`Checks ${output.checks.join(", ")}`);
        console.log(`Publication plugin ${output.publication.plugin}`);
        if (output.publication.blocked) console.log(`Publication blocked: ${output.publication.blocked}`);
        if (scheduleText) console.log(`Schedule ${scheduleText}`);
        for (const warning of warnings) console.log(`Warning: ${warning}`);
      }
    } else if (selection.name !== "delivery") {
      if (options.task) throw new Error("Only delivery accepts task settings.");
      const preset = presets.find((p) => p.name === selection.name)!;
      const publication = repositoryPublication(repo, base);
      const effective = previewPublication(repo, publication);
      console.log(
        options.json
          ? JSON.stringify({
              selection,
              base,
              description: preset.description,
              ...(publication || effective.blocked ? { publication: effective } : {}),
              ...(schedule ? { schedule } : {}),
            })
          : [selection.name, selection.trigger, preset.description, base, scheduleText,
            publication || effective.blocked ? `Publication plugin ${effective.plugin}` : undefined, effective.blocked]
              .filter(Boolean)
              .join(" · "),
      );
    } else {
      const task = options.task
        ? JSON.parse(readFileSync(options.task, "utf8"))
        : { requiredChecks: [] };
      const pin =
        selection.trigger === "ticket.ready"
          ? resolveConfig(repo, base, ticketTask(task))
          : resolveLocalConfig(repo, base, task, undefined, machine);
      const blueprint = pin.blueprint ?? defaultBlueprint;
      const publication = previewPublication(repo, pin.publication);
      if (options.json)
        process.stdout.write(
          JSON.stringify(
            {
              ...blueprint,
              ...(positionals.length || options.trigger || options.schedule !== undefined
                ? { selection }
                : {}),
              ...(schedule ? { schedule } : {}),
              ...(pin.adaptive ? { adaptive: pin.adaptive } : {}),
              ...(pin.publication || publication.blocked ? { publication } : {}),
              ...(pin.workflow_policy === undefined
                ? {}
                : { workflow_policy: pin.workflow_policy }),
            },
            null,
            2,
          ) + "\n",
        );
      else {
        process.stdout.write(
          `Blueprint ${selection.name} (${selection.trigger}) ${blueprint.digest} (start: ${blueprint.start})\n`,
        );
        if (scheduleText) process.stdout.write(`Schedule ${scheduleText}\n`);
        if (pin.publication || publication.blocked) {
          process.stdout.write(`Publication plugin ${publication.plugin}\n`);
          if (publication.blocked) process.stdout.write(`Publication blocked: ${publication.blocked}\n`);
        }
        if (pin.workflow_policy?.acceptance)
          process.stdout.write(
            "Acceptance " + JSON.stringify(pin.workflow_policy.acceptance) + "\n",
          );
        if (pin.workflow_policy?.recovery?.maxReviewRounds !== undefined)
          process.stdout.write(
            "Review round limit per checkpoint " +
              pin.workflow_policy.recovery.maxReviewRounds +
              "\n",
          );
        if (pin.adaptive)
          process.stdout.write(
            "Routing " + pin.adaptive.complexity + " · " + pin.adaptive.decisions.join(", ") + "\n",
          );
        for (const [id, stage] of Object.entries(blueprint.stages))
          process.stdout.write(
            `${id} [${stage.action}] ${stage.label} · ${stage.worker}${stage.check ? ` · ${stage.check}` : ""} → ${Object.entries(
              stage.next,
            )
              .map(([outcome, target]) => `${outcome}: ${target}`)
              .join(", ")}\n`,
          );
      }
    }
  }
} catch (error) {
  console.error((error as Error).message);
  process.exitCode = process.argv[2] === "run" ? 3 : 1;
}
