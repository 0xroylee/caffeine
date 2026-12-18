import { test, expect } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { advise } from "../../../packages/core/src/workflow/advisory.ts";
import { previewTrigger, triggeredRun } from "../../../packages/core/src/workflow/trigger.ts";
import { selectDelivery } from "../../../packages/core/src/workflow/presets.ts";

test("a scheduled run is scoped to the UTC minute and stable across retries", () => {
  const options = { repo: ".", run: "runs", schedule: "5 10 * * 1" };
  const first = triggeredRun("triage", options, new Date("2026-12-14T10:05:01Z"));
  expect(first?.trigger).toBe("schedule");
  expect(triggeredRun("triage", options, new Date("2026-12-14T10:05:59Z"))).toEqual(first);
  expect(triggeredRun("triage", options, new Date("2026-12-14T10:06:00Z"))).toBeNull();
  expect(triggeredRun("delivery", options, new Date("2026-12-14T10:05:00Z"))?.run).not.toEqual(
    first?.run,
  );
  expect(() => triggeredRun("triage", { ...options, schedule: "invalid" })).toThrow();
  expect(() => triggeredRun("triage", { ...options, trigger: "ticket.created" })).toThrow();
  expect(() => selectDelivery("triage", "manual")).toThrow();
});

test("preview and run use the same UTC minute for every preset", () => {
  const options = { repo: ".", run: "runs", schedule: "5 10 * * 1" };
  for (const name of ["delivery", "review", "triage"] as const) {
    for (const due of [true, false]) {
      const now = new Date(due ? "2026-12-14T10:05:59Z" : "2026-12-14T10:06:00Z");
      expect(previewTrigger(name, options, now)).toEqual({
        selection: { name, trigger: "schedule" },
        schedule: { expression: options.schedule, timezone: "UTC", due },
      });
      expect(Boolean(triggeredRun(name, options, now))).toBe(due);
    }
  }
});

test("inspecting a trigger grants no authority to run a managed ticket", () => {
  const local = { repo: ".", run: "runs", trigger: "ticket.ready" };
  expect(previewTrigger("delivery", local).selection.trigger).toBe("ticket.ready");
  for (const input of [local, { ...local, eventId: "github:1" }])
    expect(() => triggeredRun("delivery", input)).toThrow(/queue/);
  expect(() => previewTrigger("delivery", { ...local, eventId: "github:1" })).toThrow(/queue/);
});

test("event previews keep IDs private and reject the same conflicts as runs", () => {
  const event = { trigger: "ticket.created", eventId: "linear:team/1" };
  expect(previewTrigger("triage", event)).toEqual({
    selection: { name: "triage", trigger: event.trigger },
  });
  for (const flags of [
    { ...event, eventId: " " },
    { ...event, schedule: "* * * * *" },
    { ...event, trigger: "schedule" },
    { ...event, trigger: "manual" },
    { eventId: event.eventId },
    { schedule: "" },
    { schedule: "61 * * * *" },
    { trigger: "manual", schedule: "* * * * *" },
  ]) {
    expect(() => previewTrigger("triage", flags)).toThrow();
    expect(() => triggeredRun("triage", { ...flags, repo: ".", run: "runs" })).toThrow();
  }
});

test("ticket and review events reuse completed reports and never count as delivery approval", () => {
  const root = mkdtempSync(join(tmpdir(), "caffeine-reports-"));
  try {
    const repo = join(root, "repo"),
      brief = join(root, "brief");
    mkdirSync(repo);
    const git = (...a: string[]) =>
      execFileSync(
        "git",
        [
          "-C",
          repo,
          "-c",
          "user.name=Caffeine",
          "-c",
          "user.email=fixture@example.invalid",
          "-c",
          "core.hooksPath=/dev/null",
          "-c",
          "commit.gpgsign=false",
          ...a,
        ],
        { encoding: "utf8" },
      );
    git("init", "--quiet", "--template=");
    const file = join(repo, "code.txt");
    writeFileSync(file, "previous\n");
    git("add", ".");
    git("commit", "-qm", "before");
    const subdir = join(repo, "package");
    mkdirSync(subdir);
    const tick = new Date("2026-12-14T10:05:00Z");
    const schedule = { run: root, schedule: "5 10 * * 1" };
    expect(triggeredRun("delivery", { ...schedule, repo: subdir }, tick)).toEqual(
      triggeredRun("delivery", { ...schedule, repo }, tick),
    );
    writeFileSync(file, "current\n");
    writeFileSync(brief, "Verify greeting");
    const prompts: string[] = [];
    const judge = {
      call: (p: string) => {
        prompts.push(p);
        return {
          text: "Report",
          tokens: { input: 1, output: 1, total: 2, cacheRead: 0, cacheCreation: 0 },
        };
      },
    };
    for (const [name, trigger] of [
      ["review", "pull_request.opened"],
      ["triage", "ticket.created"],
    ] as const) {
      const entry = triggeredRun(name, { repo, run: root, trigger, eventId: "team/repo/123" })!;
      expect(
        triggeredRun(name, { repo: subdir, run: root, trigger, eventId: "team/repo/123" }),
      ).toEqual(entry);
      const input = { ...entry, brief, repo, model: "haiku" };
      const result = advise(input, judge);
      expect(result.report).toBe("Report");
      expect(advise(input, judge)).toEqual(result);
      expect(readFileSync(join(entry.run, "report.json"), "utf8")).not.toContain("Verify greeting");
      expect(() => advise({ ...input, model: "sonnet" }, judge)).toThrow(/another/);
    }
    expect(prompts).toHaveLength(2);
    expect(prompts[0]).toContain("+current");
    expect(prompts[1]).not.toContain("+current");
    expect(git("status", "--porcelain")).toBe(" M code.txt\n");
    const failing = {
      name: "triage",
      trigger: "manual",
      brief,
      repo,
      run: join(root, "interrupted"),
      model: "haiku",
    };
    expect(() =>
      advise(failing, {
        call() {
          throw Error("lost reply");
        },
      }),
    ).toThrow("lost reply");
    expect(() => advise(failing, judge)).toThrow(/previous attempt/);
    expect(prompts).toHaveLength(2);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
