import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { advancePublication, type HostPublisher } from "@caffeine/delivery/host-publication";
import { freeze } from "@caffeine/delivery/delivery-git";
import type { Delivery } from "@caffeine/delivery/delivery";
import { nativeFixture } from "./native-harness-fixture.ts";

const issueUrl = "https://github.com/org/native/issues/42";
const approval = { repo: "org/native", issueUrl, base: "main",
  permissions: { commit: true, push: true, publish: true } };
function fixture() {
  const f = nativeFixture();
  f.env.XDG_STATE_HOME = join(f.root, "state");
  const remote = join(f.root, "remote.git"), origin = "https://github.com/org/native.git";
  execFileSync("/usr/bin/git", ["init", "--bare", "-q", "--template=", remote], { env: f.env });
  f.git("config", "user.name", "Fixture");
  f.git("config", "user.email", "fixture@example.com");
  f.git("remote", "add", "origin", origin);
  f.git("config", "url." + remote + ".insteadOf", origin);
  f.git("push", "-q", "origin", "HEAD:refs/heads/main");
  const handoff = join(f.root, "handoff.json");
  writeFileSync(handoff, JSON.stringify(approval));
  const branches = () => f.git("ls-remote", "--heads", "origin").split("\n").filter(line => !line.endsWith("refs/heads/main"));
  return { ...f, remote, handoff, branches };
}

for (const runtime of ["herdr", "orca", "paseo"] as const) {
  test(`${runtime} CLI double publishes only the final reviewed tree to a fresh same-repo branch`, () => {
    const f = fixture();
    try {
      const config = join(f.repo, ".caffeine");
      mkdirSync(config);
      const internalChecks = join(config, "checks.json");
      const internalWorkerConfig = join(config, "workers.yaml");
      writeFileSync(internalChecks, readFileSync(f.checks));
      writeFileSync(internalWorkerConfig, readFileSync(f.env.CAFFEINE_WORKER_CONFIG));
      writeFileSync(join(config, "factory.yaml"), `schemaVersion: "0.1"
name: fixture
repositories: []
workerDefaults: {model: auto}
x-caffeine:
  publication: {plugin: file-publication}
  blueprints:
    ship: {extends: delivery, target: pr}
    local: {extends: delivery, target: local}
`);
      for (const role of ["coordinator-long", "build", "plan", "review"]) {
        const dir = join(config, "workers", role);
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, "worker.md"), role === "coordinator-long" ? "---\nworkerRole: foreman\n---\n" : "---\n---\n");
      }
      f.git("add", ".");
      f.git("commit", "-qm", "fixture factory");
      const baseline = f.git("rev-parse", "HEAD");
      const host = join(f.host, "host.json");
      const publication = { bindings: [{ repo: "org/native", plugin: "file-publication" }] };
      writeFileSync(host, JSON.stringify({ ...f.trusted, publication }));
      writeFileSync(f.task, JSON.stringify({ requiredChecks: ["unit"], ...(runtime === "paseo" ? {} : { routes: {
        build: { provider: "codex", model: "codex-fixture", effort: "low" },
        review: { provider: "claude", model: "claude-fixture", effort: "low" },
      } }) }));
      expect(f.run("runtime", "link", runtime, "--json").status).toBe(0);
      for (const target of [undefined, "pr", "local"]) {
        const task = JSON.parse(readFileSync(f.task, "utf8"));
        const file = join(f.root, `check-${target}.json`);
        writeFileSync(file, JSON.stringify({ ...task,
          ...(target ? { workflowPolicy: { delivery: { target } } } : {}) }));
        const check = f.run("runtime", "check", "--repo", f.repo, "--base", baseline, "--task", file, "--json");
        expect(check.status).toBe(target === "local" ? 3 : 0);
        if (target !== "local") expect(JSON.parse(check.stdout).runtime).toBe(runtime);
      }
      const run = join(f.root, "run");
      const args = ["blueprint", "run", "ship", "--run", run, "--repo", f.repo, "--task", f.task,
        "--brief", f.brief, "--runtime", runtime, "--json", "--wait-ms", "12000"];
      const start = (...extra: string[]) => f.run(...args, "--pr-handoff", f.handoff, ...extra);
      const resume = (...extra: string[]) => f.run("delivery", "resume", "--run", run, "--json", ...extra);
      const refuse = (pattern: RegExp, ...extra: string[]) => {
        const result = start(...extra);
        expect(result.status, result.stdout + result.stderr).toBe(3);
        expect(JSON.parse(result.stdout).error).toMatch(pattern);
      };
      expect(f.run(...args).status).toBe(3);
      // February 31 is never due. Authorization constraints still apply.
      const inactive = ["--schedule", "0 0 31 2 *"];
      expect(JSON.parse(f.run(...args.with(2, "local"), ...inactive).stdout)).toEqual({ status: "not-due" });
      const builtin = f.run(...args.with(2, "delivery"), ...inactive, "--pr-handoff", f.handoff);
      expect(builtin.status).toBe(3);
      expect(JSON.parse(builtin.stdout).error).toContain("--pr-handoff");
      expect(f.run(...args, ...inactive, "--pr-handoff", f.handoff).status).toBe(3);
      expect(f.run(...args, "--schedule", "* * * * *", "--pr-handoff", f.handoff).status).toBe(3);
      expect(f.run(...args, "--trigger", "ticket.ready", "--pr-handoff", f.handoff).status).toBe(3);
      for (const wrong of [
        { ...approval, repo: "org/other", issueUrl: "https://github.com/org/other/issues/42" },
        { ...approval, headRepo: "fork/native" },
        { ...approval, issueUrl: "https://github.com/org/other/issues/42" },
        { ...approval, permissions: { ...approval.permissions, push: false } },
      ]) {
        writeFileSync(f.handoff, JSON.stringify(wrong));
        expect(f.run(...args, "--pr-handoff", f.handoff).status).toBe(3);
      }
      writeFileSync(f.handoff, JSON.stringify(approval));
      const localTask = join(f.root, "check-local.json");
      const wrongChecks = join(f.root, "unregistered-checks.json");
      writeFileSync(wrongChecks, readFileSync(f.checks));
      refuse(/delivery target conflicts/, "--task", localTask);
      refuse(/controller coordination/, "--coordination", "agent");
      refuse(/registered for this checkout/, "--checks", wrongChecks);
      writeFileSync(host, JSON.stringify({ schemaVersion: 1, publication }));
      refuse(/Register the checkout/);
      writeFileSync(host, JSON.stringify({ ...f.trusted, publication, repos: {
        "org/native": { ...f.trusted.repos["org/native"], checksFile: internalChecks },
      } }));
      refuse(/Keep host settings and trusted checks outside the checkout/);
      writeFileSync(host, JSON.stringify({ ...f.trusted, publication }));
      const internal = join(f.repo, "handoff.json");
      writeFileSync(internal, JSON.stringify(approval));
      const link = join(f.root, "handoff-link.json");
      symlinkSync(internal, link);
      refuse(/handoff outside the checkout/, "--pr-handoff", internal);
      refuse(/handoff outside the checkout/, "--pr-handoff", link);
      const caseAlias = join(f.root, "REPO");
      if (existsSync(caseAlias)) {
        refuse(/handoff outside the checkout/, "--pr-handoff", join(caseAlias, "handoff.json"));
        refuse(/run evidence outside the checkout/, "--run", join(caseAlias, "missing-run"));
      }
      rmSync(internal);
      const workerConfig = f.env.CAFFEINE_WORKER_CONFIG;
      f.env.CAFFEINE_WORKER_CONFIG = internalWorkerConfig;
      refuse(/Keep host settings and trusted checks outside the checkout/);
      if (existsSync(caseAlias)) {
        f.env.CAFFEINE_WORKER_CONFIG = join(caseAlias, ".caffeine", "workers.yaml");
        refuse(/Keep host settings and trusted checks outside the checkout/);
        f.env.CAFFEINE_WORKER_CONFIG = workerConfig;
        writeFileSync(host, JSON.stringify({ ...f.trusted, publication, repos: {
          "org/native": { ...f.trusted.repos["org/native"], checksFile: join(caseAlias, ".caffeine", "checks.json") },
        } }));
        refuse(/Keep host settings and trusted checks outside the checkout/);
        writeFileSync(host, JSON.stringify({ ...f.trusted, publication }));
        const workerState = f.env.CAFFEINE_WORKER_STATE;
        const insideState = join(caseAlias, "missing-state", "jobs");
        f.env.CAFFEINE_WORKER_STATE = insideState;
        refuse(/Keep worker state outside the checkout/);
        expect(existsSync(join(caseAlias, "missing-state"))).toBe(false);
        f.env.CAFFEINE_WORKER_STATE = workerState;
      }
      f.env.CAFFEINE_WORKER_CONFIG = workerConfig;
      const localArgs = args.with(2, "local").with(args.indexOf(f.task), join(f.root, "check-pr.json"));
      expect(f.run(...localArgs, "--pr-handoff", f.handoff).status).toBe(3);
      if (runtime === "paseo") refuse(/without pane assignments/, "--implementer-pane", "w1:p1");
      expect(f.branches()).toEqual([]);
      expect(existsSync(run)).toBe(false);
      expect(f.calls()).toEqual([]);
      expect(existsSync(join(f.home, "paseo-launches"))).toBe(false);

      if (runtime === "herdr") writeFileSync(join(f.home, "reject-native-review"), "once");
      if (runtime === "paseo") {
        const managedSettings = (name: string) => {
          const directory = join(f.root, name);
          mkdirSync(directory);
          const settings = join(directory, "settings.json");
          writeFileSync(settings, JSON.stringify({
            runtime: "paseo", baseline_commit: baseline, required_checks: ["unit"],
          }));
          return settings;
        };
        const checkpoints = join(f.root, "checkpoints.json");
        writeFileSync(checkpoints, '["CP1"]');
        const initManaged = (directory: string, settings: string) => f.run("workflow", "paseo", "init", "--run", directory,
          "--settings", settings, "--checkpoints", checkpoints);
        const control = join(f.root, "managed-run");
        const controlSettings = managedSettings("managed-control");
        expect(initManaged(control, controlSettings).status).toBe(0);
        expect(initManaged(control, controlSettings).status).toBe(0);
        const alternate = managedSettings("managed-alternate");
        const catalog = join(f.home, "paseo-catalog.json");
        const savedCatalog = readFileSync(catalog);
        const blockedRun = join(f.root, "blocked-route");
        writeFileSync(catalog, "{}");
        expect(start("--run", blockedRun).status).toBe(3);
        expect(existsSync(join(blockedRun, "native-request.json"))).toBe(true);
        const claimed = initManaged(blockedRun, alternate);
        expect(claimed.status).toBe(1);
        expect(claimed.stderr).toContain("Use caffeine delivery for controller coordination");
        expect(existsSync(join(blockedRun, "paseo-state.json"))).toBe(false);
        writeFileSync(catalog, savedCatalog);
        writeFileSync(f.handoff, JSON.stringify({ ...approval, issueUrl: issueUrl.replace(/42$/, "43") }));
        refuse(/belongs to another assignment/, "--run", blockedRun);
        expect(existsSync(join(f.home, "paseo-launches"))).toBe(false);
        writeFileSync(f.handoff, JSON.stringify(approval));
        const preview = f.run("blueprint", "preview", "ship", "--repo", f.repo, "--runtime", runtime, "--json");
        expect(preview.status).toBe(0);
        expect(JSON.parse(preview.stdout)).toMatchObject({
          target: "pr", roles: { build: { effective: { fast: false } } },
          warnings: expect.arrayContaining([expect.stringContaining("requires a confirmed PR handoff")]),
          publication: { plugin: "file-publication" },
        });
        expect(JSON.parse(preview.stdout).publication.blocked).toBeUndefined();
        const otherRemote = join(f.root, "other.git");
        f.git("remote", "set-url", "--push", "origin", otherRemote);
        refuse(/does not match the checkout's push remote/);
        f.git("config", "--unset", "remote.origin.pushurl");
        writeFileSync(join(f.home, "paseo-omit-footer"), "once");

        const first = start();
        expect(first.status, first.stdout + first.stderr).toBe(2);
        const pending = JSON.parse(first.stdout);
        expect(pending).toMatchObject({
          coordination: "controller", verdict: "INSUFFICIENT_EVIDENCE",
          workflow: { coordination: "controller", target: "pr" }, publication: { state: "pending" },
        });
        expect(f.branches()).toEqual([]);
        expect(existsSync(join(run, "publication"))).toBe(false);
        const managed = f.run("workflow", "paseo", "init", "--run", run,
          "--settings", join(run, "required-checks.json"), "--checkpoints", checkpoints);
        expect(managed.status).toBe(1);
        expect(managed.stderr).toContain("Use caffeine delivery for controller coordination");
        const workflow = readFileSync(join(run, "workflow.json"));
        const overwrite = initManaged(run, alternate);
        expect(overwrite.status, overwrite.stderr).toBe(1);
        expect(overwrite.stderr).toContain("Use caffeine delivery for controller coordination");
        expect(readFileSync(join(run, "workflow.json")).equals(workflow)).toBe(true);
        expect(existsSync(join(run, "paseo-state.json"))).toBe(false);
        expect(start().status).toBe(3);

        // Lose the push reply after the local bare remote has the reviewed commit.
        writeFileSync(join(f.root, "bin/git"), `#!/bin/sh
if [ "$3" = push ]; then
  printf 'push\n' >> "$HOME/pushes"
  /usr/bin/git "$@" || exit $?
  exit 1
fi
exec /usr/bin/git "$@"
`, { mode: 0o700 });
        const interrupted = resume("--wait-ms", "12000");
        expect(interrupted.status, interrupted.stdout + interrupted.stderr).toBe(3);
        expect(existsSync(join(run, "publication/push.intent.json"))).toBe(true);
        expect(existsSync(join(run, "publication/push.receipt.json"))).toBe(false);
        expect(existsSync(join(run, "publication/publish.receipt.json"))).toBe(false);
        expect(f.branches()).toHaveLength(1);
        const code = join(f.repo, "code.txt");
        const reviewed = readFileSync(code);
        writeFileSync(code, "changed after review\n");
        const drift = resume();
        expect(drift.status).toBe(3);
        expect(JSON.parse(drift.stdout).error).toMatch(/Candidate changed after freeze/);
        expect(existsSync(join(run, "publication/push.receipt.json"))).toBe(false);
        writeFileSync(code, reviewed);
        rmSync(f.handoff);
      }
      const done = runtime === "paseo" ? resume("--wait-ms", "12000") : start();
      expect([done.status, done.status === 0 ? "" : done.stdout + done.stderr]).toEqual([0, ""]);
      const result = JSON.parse(done.stdout);
      expect(result.publication).toMatchObject({ state: "published", plugin: "file-publication" });
      expect(result.reviewer.session).not.toBe(result.implementer.session);
      expect(result.workflow.history).toContainEqual(expect.objectContaining({ stage: "checks", outcome: "pass" }));
      expect(result.workflow.history.filter((event: { outcome: string }) => event.outcome === "fail")).toHaveLength(runtime === "herdr" ? 1 : 0);
      expect(f.branches()).toHaveLength(1);
      const sha = f.branches()[0]!.split("\t")[0]!;
      expect(f.git("show", "-s", "--format=%T %P", sha)).toBe(result.tree + " " + baseline);
      const jobs = () => {
        const list = f.run("job", "list", "--checkout", f.repo, "--json");
        expect(list.status, list.stdout + list.stderr).toBe(0);
        return JSON.parse(list.stdout).jobs.map((job: { id: string }) => job.id).sort();
      };
      const assigned = jobs();
      expect(assigned.length).toBeGreaterThanOrEqual(3);
      const receipt = join(run, "publication/publish.receipt.json");
      const saved = readFileSync(receipt, "utf8");
      const verified = f.run("delivery", "status", "--run", run, "--verify-publication", "--json");
      expect(verified.status).toBe(0);
      const replay = resume();
      expect(replay.status).toBe(0);
      expect(JSON.parse(replay.stdout)).toEqual(result);
      expect(jobs()).toEqual(assigned);
      expect(readFileSync(receipt, "utf8")).toBe(saved);
      expect(f.branches()).toHaveLength(1);
      expect(f.git("rev-parse", "HEAD")).toBe(baseline);
      expect(readdirSync(join(f.home, ".local/state/caffeine/pr-publication/test-file-publication"))).toHaveLength(1);
      if (runtime === "paseo") {
        expect(readFileSync(join(f.home, "pushes"), "utf8").trim().split("\n")).toHaveLength(1);
        expect(readFileSync(join(f.home, "paseo-launches"), "utf8").trim().split("\n")).toHaveLength(3);
        const reviews = readFileSync(join(f.home, "paseo-sends"), "utf8").trim().split("\n")
          .map(line => JSON.parse(line)).filter(send => send.kind === "review");
        expect(reviews).toHaveLength(2);
        expect(reviews.every(send => send.text.includes("Reviewed-tree: " + result.tree))).toBe(true);
      }
    } finally { f.close(); }
  }, 60000);
}

test("recovery case: host publication reconciles mixed push and publication intents and isolates damaged evidence", async () => {
  const f = fixture();
  const path = process.env.PATH;
  try {
    const pushes = join(f.root, "pushes");
    process.env.PATH = f.env.PATH;
    writeFileSync(join(f.root, "bin/git"), `#!/bin/sh
if [ "$3" = push ]; then printf '%s\\n' "$*" >> '${pushes}'; fi
exec /usr/bin/git "$@"
`, { mode: 0o700 });
    const baseline = f.git("rev-parse", "HEAD");
    const stages = (id: string) => {
      const run = join(f.root, id);
      mkdirSync(run);
      const tree = freeze({ repo: f.repo, baseline, run });
      const assignment = { reviewerRunId: "reviewer", attempt: "attempt", mode: "required",
        scopes: [{ id: "correctness", focus: "correctness" }] };
      return {
        id, repo: f.repo, baseline, run, tree, prHandoff: approval, workflow: { target: "pr" },
        result: { verdict: "PASS" }, settings: { runtime: "herdr", baseline_commit: baseline,
          publication: { plugin: "file-publication" }, workflow_policy: { delivery: { target: "pr" } }, required_checks: ["unit"] },
        receipts: [{ required_check: "unit", baseline_commit: baseline, candidate_tree: tree, status: "PASS" }],
        plan: { checkpoint: "CP1", round: 1, baseline_commit: baseline, tree, implementerRunId: "builder", assignments: [assignment] },
        reports: { attempt: `Review-assignment: CP1 1 reviewer required\nReview-attempt: attempt\nReview-scopes: correctness\nReviewed-tree: ${tree}\nVERDICT: PASS` },
      } as unknown as Delivery;
    };
    const created = new Set<string>();
    let lose = true;
    const publisher: HostPublisher = {
      select: () => "file-publication",
      async publish({ head }) {
        const fresh = !created.has(head);
        created.add(head);
        if (fresh && lose) throw new Error("Lost create response");
        return "https://github.com/org/native/pull/" + created.size;
      },
      async verify() { return { status: "verified" }; },
    };
    writeFileSync(join(f.repo, "code.txt"), "reviewed\n");
    const a = stages("a"), b = stages("b");
    const move = async (s: Delivery, wanted: string) =>
      expect((await advancePublication(s, publisher)).state).toBe(wanted);
    for (const run of [a, b]) {
      await move(run, "authorized");
      await move(run, "committed");
      await move(run, "pushing");
    }
    // A stopped before push. B's push landed before the controller could save a receipt.
    const pushed = JSON.parse(readFileSync(join(b.run, "publication/push.intent.json"), "utf8"));
    f.git("push", "origin", pushed.sha + ":refs/heads/" + pushed.branch);
    await move(b, "pushed");
    await expect(advancePublication(b, publisher)).rejects.toThrow("Lost create response");
    await move(b, "published");
    const receipt = join(b.run, "publication/publish.receipt.json");
    const bytes = readFileSync(receipt, "utf8");
    await move(a, "pushed");
    await expect(advancePublication(a, publisher)).rejects.toThrow("Lost create response");
    await move(a, "published");
    expect(readFileSync(pushes, "utf8").trim().split("\n")).toHaveLength(1);
    expect(readFileSync(receipt, "utf8")).toBe(bytes);
    expect(created.size).toBe(2);

    const damaged = stages("damaged"), wrong = stages("wrong");
    for (const run of [damaged, wrong]) {
      await move(run, "authorized");
      await move(run, "committed");
      await move(run, "pushing");
    }
    const intent = join(damaged.run, "publication/push.intent.json");
    const original = readFileSync(intent, "utf8");
    chmodSync(intent, 0);
    try { await expect(advancePublication(damaged, publisher)).rejects.toThrow(intent); }
    finally { chmodSync(intent, 0o600); }
    expect(readFileSync(intent, "utf8")).toBe(original);
    writeFileSync(intent, "{partial");
    await expect(advancePublication(damaged, publisher)).rejects.toThrow(intent);
    expect(readFileSync(intent, "utf8")).toBe("{partial");
    f.git("push", "origin", baseline + ":refs/heads/caffeine-wrong");
    await move(wrong, "blocked");
    expect(f.git("ls-remote", "origin", "refs/heads/caffeine-wrong")).toStartWith(baseline);
    expect(created.size).toBe(2);
    const control = stages("control");
    lose = false;
    const failedCheck = stages("failed-check");
    failedCheck.receipts[0]!.status = "FAIL";
    await move(failedCheck, "blocked");
    expect(existsSync(join(failedCheck.run, "publication"))).toBe(false);
    for (const wanted of ["authorized", "committed", "pushing", "pushed", "published"]) await move(control, wanted);
    expect(readFileSync(intent, "utf8")).toBe("{partial");
    const drift = stages("drift");
    await move(drift, "authorized");
    writeFileSync(join(f.repo, "code.txt"), "changed after review\n");
    await expect(advancePublication(drift, publisher)).rejects.toThrow("Candidate changed after freeze");
    expect(existsSync(join(drift.run, "publication/commit.receipt.json"))).toBe(false);
  } finally {
    if (path === undefined) delete process.env.PATH;
    else process.env.PATH = path;
    f.close();
  }
}, 20000);

test("README runtime override previews Herdr for a fixture checkout", () => {
  const f = nativeFixture();
  try {
    const readme = readFileSync(join(import.meta.dirname, "../../../README.md"), "utf8");
    const example = readme.match(/^caffeine (blueprint preview delivery --repo \. --runtime herdr)$/m)?.[1];
    expect(example).toBeString();
    const result = f.run(...example!.split(" "));
    expect(result.status).toBe(0);
    expect(result.stdout).toMatch(/herdr/);
  } finally { f.close(); }
});
