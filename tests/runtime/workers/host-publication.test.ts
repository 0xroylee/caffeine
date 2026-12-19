import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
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

for (const runtime of ["herdr", "orca"] as const) {
  test(`${runtime} CLI double publishes only the final reviewed tree to a fresh same-repo branch`, () => {
    const f = fixture();
    try {
      const config = join(f.repo, ".caffeine");
      mkdirSync(config);
      writeFileSync(join(config, "factory.yaml"), `schemaVersion: "0.1"
name: fixture
repositories: []
workerDefaults: {model: auto}
x-caffeine:
  publication: {plugin: file-publication}
  blueprints: {ship: {extends: delivery, target: pr}}
`);
      for (const role of ["coordinator-long", "build", "plan", "review"]) {
        const dir = join(config, "workers", role);
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, "worker.md"), role === "coordinator-long" ? "---\nworkerRole: foreman\n---\n" : "---\n---\n");
      }
      f.git("add", ".");
      f.git("commit", "-qm", "fixture factory");
      const baseline = f.git("rev-parse", "HEAD");
      writeFileSync(join(f.host, "host.json"), JSON.stringify({ ...f.trusted,
        publication: { bindings: [{ repo: "org/native", plugin: "file-publication" }] } }));
      writeFileSync(f.task, JSON.stringify({ requiredChecks: ["unit"], routes: {
        build: { provider: "codex", model: "codex-fixture", effort: "low" },
        review: { provider: "claude", model: "claude-fixture", effort: "low" },
      } }));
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
        "--brief", f.brief, "--json", "--wait-ms", "12000"];
      expect(f.run(...args).status).toBe(3);
      expect(f.run(...args, "--schedule", "* * * * *", "--pr-handoff", f.handoff).status).toBe(3);
      for (const wrong of [
        { ...approval, repo: "org/other", issueUrl: "https://github.com/org/other/issues/42" },
        { ...approval, permissions: { ...approval.permissions, push: false } },
      ]) {
        writeFileSync(f.handoff, JSON.stringify(wrong));
        expect(f.run(...args, "--pr-handoff", f.handoff).status).toBe(3);
      }
      expect(f.branches()).toEqual([]);
      expect(existsSync(run)).toBe(false);
      writeFileSync(f.handoff, JSON.stringify(approval));
      if (runtime === "herdr") writeFileSync(join(f.home, "reject-native-review"), "once");
      const done = f.run(...args, "--pr-handoff", f.handoff);
      expect([done.status, done.status === 0 ? "" : done.stdout + done.stderr]).toEqual([0, ""]);
      const result = JSON.parse(done.stdout);
      expect(result.publication).toMatchObject({ state: "published", plugin: "file-publication" });
      expect(result.workflow.history.filter((event: { outcome: string }) => event.outcome === "fail")).toHaveLength(runtime === "herdr" ? 1 : 0);
      expect(f.branches()).toHaveLength(1);
      const sha = f.branches()[0]!.split("\t")[0]!;
      expect(f.git("show", "-s", "--format=%T %P", sha)).toBe(result.tree + " " + baseline);
      const verified = f.run("delivery", "status", "--run", run, "--verify-publication", "--json");
      expect(verified.status).toBe(0);
      expect(f.run("delivery", "resume", "--run", run, "--json").status).toBe(0);
      expect(f.branches()).toHaveLength(1);
    } finally { f.close(); }
  }, 30000);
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
