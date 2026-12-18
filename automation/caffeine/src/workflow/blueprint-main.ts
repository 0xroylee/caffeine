import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { resolveBaseline, resolveConfig, resolveLocalConfig } from "../intake-task/repo-config.ts";
import { resolveWorkerSkills } from "../intake-task/worker-skills.ts";
import { roleIds } from "../routes/resolve.ts";
import { defaultBlueprint } from "./blueprint.ts";
import { advise } from "./advisory.ts";
import { previewTrigger, triggeredRun } from "./trigger.ts";
import { presets, ticketTask } from "./presets.ts";

try {
  const [command, ...args] = process.argv.slice(2);
  if (command === "list") {
    if (args.length > 1 || (args.length === 1 && args[0] !== "--json"))
      throw new Error("Usage: caffeine blueprint list [--json]");
    console.log(
      args[0] === "--json"
        ? JSON.stringify(presets, null, 2)
        : presets
            .map((p) => {
              const triggers = p.triggers.map((t) =>
                t === "ticket.ready" ? "ticket.ready (managed queue)" : t,
              );
              return [p.name, p.description, triggers.join(", ")].join(" · ");
            })
            .join("\n"),
    );
  } else if (command === "run") {
    const { values: v, positionals: n } = parseArgs({
      args,
      allowPositionals: true,
      options: {
        repo: { type: "string" },
        base: { type: "string" },
        run: { type: "string" },
        brief: { type: "string" },
        trigger: { type: "string" },
        schedule: { type: "string" },
        "event-id": { type: "string" },
        model: { type: "string" },
        json: { type: "boolean" },
      },
    });
    if (n.length !== 1 || !v.repo || !v.brief || !v.run)
      throw new Error(
        "Usage: caffeine blueprint run review|triage --repo DIR --brief FILE --run DIR [--base REV] [--schedule CRON | --trigger EVENT --event-id ID] [--json]",
      );
    const entry = triggeredRun(n[0]!, {
      repo: v.repo,
      run: v.run,
      trigger: v.trigger,
      schedule: v.schedule,
      eventId: v["event-id"],
    });
    if (!entry) console.log(v.json ? '{"status":"not-due"}' : "Not due");
    else {
      const result = advise({
        ...entry,
        repo: v.repo,
        base: v.base ?? "HEAD",
        brief: v.brief,
        model: v.model ?? "claude-haiku-5-5",
      });
      console.log(v.json ? JSON.stringify({ ...result, run: entry.run }) : result.report);
    }
  } else {
    if (command !== "preview")
      throw new Error(
        "Usage: caffeine blueprint list | preview [delivery|review|triage] --repo DIR [--schedule EXPR | --trigger EVENT [--event-id ID]] [--base REV] [--task FILE] [--json]",
      );
    const { values: options, positionals } = parseArgs({
      args,
      options: {
        repo: { type: "string" },
        base: { type: "string" },
        task: { type: "string" },
        json: { type: "boolean" },
        trigger: { type: "string" },
        schedule: { type: "string" },
        "event-id": { type: "string" },
      },
      allowPositionals: true,
    });
    if (!options.repo || positionals.length > 1)
      throw new Error(
        "Usage: caffeine blueprint preview [delivery|review|triage] --repo DIR [--schedule EXPR | --trigger EVENT [--event-id ID]] [--base REV] [--task FILE] [--json]",
      );
    const { selection, schedule } = previewTrigger(positionals[0] ?? "delivery", {
      trigger: options.trigger,
      schedule: options.schedule,
      eventId: options["event-id"],
    });
    const scheduleText = schedule
      ? `${schedule.expression} · ${schedule.timezone} · ${schedule.due ? "due now" : "not due now"}`
      : undefined;
    const { repo, base } = resolveBaseline(options.repo, options.base);
    if (selection.name !== "delivery") {
      if (options.task) throw new Error("Only delivery accepts task settings.");
      const preset = presets.find((p) => p.name === selection.name)!;
      console.log(
        options.json
          ? JSON.stringify({
              selection,
              base,
              description: preset.description,
              ...(schedule ? { schedule } : {}),
            })
          : [selection.name, selection.trigger, preset.description, base, scheduleText]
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
          : resolveLocalConfig(repo, base, task);
      const blueprint = pin.blueprint ?? defaultBlueprint;
      const active = new Set(Object.values(blueprint.stages).map((stage) => stage.worker));
      if (selection.trigger === "ticket.ready") active.add("coordinator-short");
      const workers = roleIds.filter(
        (role) => active.has(role) || Object.hasOwn(pin.worker_skills?.workers ?? {}, role),
      );
      const skills = resolveWorkerSkills(repo, pin.worker_skills, workers);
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
              ...(pin.worker_skills ? { worker_skills: skills } : {}),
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
        for (const [worker, report] of Object.entries(skills)) {
          for (const skill of report.selected) {
            process.stdout.write(
              `Skill ${worker} / ${skill.name} · ${skill.source.kind} · ${skill.source.path}\n`,
            );
            for (const shadowed of skill.shadowed)
              process.stdout.write(`  Shadowed ${shadowed.kind} · ${shadowed.path}\n`);
            for (const invalid of skill.invalid ?? [])
              process.stdout.write(
                `  Invalid ${invalid.source.kind} · ${invalid.source.path} · ${invalid.reason}\n`,
              );
          }
          for (const skill of report.missing) {
            process.stdout.write(
              `Missing skill ${worker} / ${skill.name} · searched ${skill.searched.map((source) => source.path).join(", ")}\n`,
            );
            if (skill.invalid)
              process.stdout.write(
                `  Invalid ${skill.invalid.source.kind} · ${skill.invalid.source.path} · ${skill.invalid.reason}\n`,
              );
          }
        }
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
