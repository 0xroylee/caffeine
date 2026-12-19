import { test, expect } from "bun:test";
import { createHash } from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Effect } from "effect";
import { DatabaseSync } from "node:sqlite";
import { createDeliveryQueue } from "@caffeine/messaging/delivery-queue";
import { HeadMismatch, openReviewedPr, openReviewedPrEffect, PublicationPending } from "@caffeine/publication/open-reviewed-pr";

const cli = join(import.meta.dirname, "../../skills/intake-task/scripts/open-reviewed-pr.mjs");
const caffeine = join(import.meta.dirname, "../../scripts/caffeine");
const repo = "org/product", base = "main", head = "delivery/17";
const sha = "a".repeat(40), tree = "b".repeat(40), legacyBaseline = "c".repeat(40);
const fileSetting = { plugin: "file-publication" };
const review = `Reviewed-tree: ${tree}\nVERDICT: PASS\n`;

function fixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "caffeine-publication-")));
  const home = join(root, "home"), config = join(root, "config"), checkout = join(root, "repo");
  const bin = join(root, "bin"), host = join(config, "caffeine", "host.json");
  const state = join(home, ".local", "state", "caffeine", "pr-publication");
  const records = join(state, "test-file-publication");
  for (const dir of [home, checkout, bin, join(config, "caffeine")]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(bin, "gh"), "#!/bin/sh\nprintf '%s\\n' 'Unexpected GitHub call' >&2\nexit 99\n", { mode: 0o700 });
  const env = { PATH: bin + ":" + process.env.PATH, HOME: home, XDG_CONFIG_HOME: config, XDG_STATE_HOME: join(root, "state") };
  const write = (name: string, value: string) => {
    const file = join(root, name);
    writeFileSync(file, value);
    return file;
  };
  const bind = (plugin = fileSetting.plugin, name = repo) => writeFileSync(host, JSON.stringify({
    schemaVersion: 1, publication: { bindings: [{ repo: name, plugin }] },
  }));
  const git = (...args: string[]) => execFileSync("git", [
    "-C", checkout, "-c", "user.name=Fixture", "-c", "user.email=test@example.invalid",
    "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", ...args,
  ], { env, encoding: "utf8" }).trim();
  const commit = (publication: string) => {
    const factory = join(checkout, ".caffeine");
    mkdirSync(join(factory, "workers", "coordinator-long"), { recursive: true });
    writeFileSync(join(factory, "workers", "coordinator-long", "worker.md"), "---\nworkerRole: foreman\n---\n");
    writeFileSync(join(factory, "factory.yaml"),
      'schemaVersion: "0.1"\nname: fixture\nrepositories: []\nworkerDefaults: {model: auto}\nx-caffeine:\n  requiredChecks: [unit]\n' + publication);
    git("add", ".");
    git("commit", "-qm", "Fixture", "--allow-empty");
    return git("rev-parse", "HEAD");
  };
  git("init", "-q", "--template=");
  const pinnedBaseline = commit("  publication: {plugin: file-publication}\n");
  const run = (...args: string[]) => spawnSync("node", [cli, ...args], { cwd: checkout, env, encoding: "utf8" });
  const settings = (baseline: string, options: object = {}) => ({
    baseline_commit: baseline, required_checks: ["unit"], ...options,
  });
  const inputs = (baseline = pinnedBaseline, options: object = { publication: fileSetting }) => {
    const pin = write("checks.json", JSON.stringify(settings(baseline, options)));
    const receipts = write("receipts.json", JSON.stringify([{
      baseline_commit: baseline, required_check: "unit", candidate_tree: tree, status: "PASS",
    }]));
    return { pin, baseline, args: ["--tree", tree, "--review", write("review", review), "--required-checks", pin, "--receipts", receipts] };
  };
  const publish = (args: string[], branch = head, commit = sha) => run(
    "--repo", repo, "--base", base, "--head", branch, "--sha", commit, "--title", "Reviewed candidate",
    "--body-file", write("body", "Run unit tests."), ...args,
  );
  const verify = (url: string, pin: string, baseline = pinnedBaseline, commit = sha, candidate = tree) =>
    run("--verify", "--repo", repo, "--base", base, "--head", head,
      "--sha", commit, "--tree", candidate, "--baseline", baseline, "--required-checks", pin, "--pr-url", url);
  return { root, checkout, bin, env, host, state, records, git, commit, run, inputs, publish, verify, bind, write,
    close: () => rmSync(root, { recursive: true, force: true }) };
}

test("committed publication settings control named and built-in preview without granting authority", () => {
  const f = fixture();
  try {
    f.git("init", "-q", "--template=");
    f.git("remote", "add", "origin", "https://github.com/" + repo + ".git");
    const revision = f.commit("  publication: {plugin: file-publication}\n  blueprints: {ship: {extends: delivery}}\n");
    f.commit("  publication: {plugin: github-publication}\n");
    const preview = (name: string, baseline = revision) => spawnSync(caffeine,
      ["blueprint", "preview", name, "--repo", f.checkout, "--base", baseline, "--json"],
      { env: f.env, encoding: "utf8" },
    );
    for (const name of ["ship", "delivery"]) {
      const refused = preview(name);
      expect(refused.status).toBe(0);
      expect(JSON.parse(refused.stdout).publication.blocked).toMatch(/host binding/);
      f.bind();
      const allowed = preview(name);
      expect(JSON.parse(allowed.stdout).publication).toEqual(fileSetting);
      rmSync(f.host);
    }
    expect(JSON.parse(preview("delivery", "HEAD").stdout).publication.plugin).toBe("github-publication");
    f.commit("  publication: {plugin: bogus}\n");
    const unknown = preview("delivery", "HEAD");
    expect(unknown.status).toBe(1);
    expect(unknown.stderr).toMatch(/factory.yaml.*x-caffeine.publication.*known publication plugin/);
    const github = f.commit("  publication: {plugin: github-publication}\n");
    f.bind();
    const forged = f.publish(f.inputs(github).args);
    expect(forged.status).toBe(1);
    expect(forged.stderr).toMatch(/differs from the committed repository setting/);
    expect(existsSync(f.state)).toBe(false);
  } finally { f.close(); }
});

test("the same gate refuses missing, mismatched and damaged bindings before a publication write", () => {
  const f = fixture();
  try {
    const request = f.inputs();
    expect(f.publish(request.args).stderr).toMatch(/host binding/);
    f.bind("github-publication");
    expect(f.publish(request.args).stderr).toMatch(/host binding/);
    f.bind();
    const legacy = f.inputs(legacyBaseline, {});
    expect(f.publish(legacy.args).stderr).toMatch(/host binding/);
    const damaged = "{torn";
    writeFileSync(f.host, damaged);
    const refused = f.publish(f.inputs().args);
    expect(refused.status).toBe(1);
    expect(refused.stderr).toContain(f.host);
    expect(readFileSync(f.host, "utf8")).toBe(damaged);
    const local = f.inputs(legacyBaseline, { publication: fileSetting, workflow_policy: { delivery: { target: "local" } } });
    expect(f.publish(local.args).status).toBe(2);
    const check = f.run("--check-only", ...f.inputs().args);
    expect(check.status).toBe(0);
    expect(JSON.parse(check.stdout).verdict).toBe("PASS");
    expect(existsSync(f.state)).toBe(false);
  } finally { f.close(); }
});

test("recovery case: the file publisher reconciles one record, verifies its tree and isolates damaged records", () => {
  const f = fixture();
  try {
    f.bind();
    const request = f.inputs();
    const first = f.publish(request.args);
    expect(first.status).toBe(0);
    const url = first.stdout.trim();
    expect(url).toMatch(/^https:\/\/publication\.test\.invalid\/org\/product\/pull\/[a-f0-9]{64}$/);
    const recovered = f.publish([...request.args, "--json"]);
    expect(JSON.parse(recovered.stdout)).toEqual({ prUrl: url });
    const files = readdirSync(f.records);
    expect(files).toHaveLength(1);
    expect(JSON.parse(f.verify(url, request.pin).stdout)).toEqual({ status: "verified" });
    writeFileSync(f.host, "{torn");
    expect(JSON.parse(f.verify(url, request.pin).stdout)).toEqual({ status: "verified" });
    expect(f.publish(request.args, "delivery/19").stderr).toContain(f.host);
    f.bind();
    expect(JSON.parse(f.verify(url, request.pin, request.baseline, sha, "d".repeat(40)).stdout).status).toBe("blocked");
    expect(JSON.parse(f.verify(url.replace("/product/", "/other/"), request.pin).stdout).status).toBe("blocked");
    expect(f.publish(request.args, head, "d".repeat(40)).stderr).toMatch(/published head differs/i);
    const broken = join(f.records, files[0]!);
    writeFileSync(broken, '{"sha":');
    const pending = f.publish(request.args);
    expect(pending.status).toBe(1);
    expect(pending.stderr).toContain(broken);
    expect(JSON.parse(f.verify(url, request.pin).stdout).reason).toContain(broken);
    expect(readFileSync(broken, "utf8")).toBe('{"sha":');
    expect(f.publish(request.args, "delivery/18").status).toBe(0);
    expect(readdirSync(f.records)).toHaveLength(2);
  } finally { f.close(); }
});

test("recovery case: file verification distinguishes a missing receipt parent from a missing receipt", () => {
  const f = fixture();
  try {
    f.bind();
    const request = f.inputs();
    const published = f.publish(request.args);
    expect(published.status).toBe(0);
    const url = published.stdout.trim();
    const record = join(f.records, readdirSync(f.records)[0]!);
    renameSync(record, record + ".saved");
    expect(JSON.parse(f.verify(url, request.pin).stdout)).toMatchObject({
      status: "blocked", reason: "Published PR does not match the reviewed branch and tree.",
    });
    expect(JSON.parse(f.verify(url, request.pin).stdout).repairable).toBeUndefined();
    renameSync(record + ".saved", record);
    renameSync(f.state, f.state + ".saved");
    expect(JSON.parse(f.verify(url, request.pin).stdout)).toMatchObject({
      status: "blocked", repairable: true, reason: expect.stringMatching(/Test publication needs repair/),
    });
    renameSync(f.state + ".saved", f.state);
    expect(JSON.parse(f.verify(url, request.pin).stdout)).toEqual({ status: "verified" });
  } finally { f.close(); }
});

test("GitHub verification handles fork refs, draft, foreign URL and remote evidence without writes", () => {
  const f = fixture();
  try {
    const args = ["--verify", "--repo", repo, "--base", base, "--head-repo", "dev/fork", "--head", head,
      "--sha", sha, "--tree", tree, "--baseline", legacyBaseline];
    const url = "https://github.com/" + repo + "/pull/17";
    const log = f.write("calls", "");
    const mode = f.write("mode", "open");
    writeFileSync(join(f.bin, "gh"), `#!/usr/bin/env node
const fs = require("fs"), a = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(log)}, a.join(" ") + "\\n");
const mode = fs.readFileSync(${JSON.stringify(mode)}, "utf8");
if (a.length !== 2 || a[0] !== "api") throw Error("Unexpected write");
const [pr, branch, compare] = ${JSON.stringify([
      "repos/" + repo + "/pulls/17", "repos/dev/fork/branches/delivery%2F17", "repos/" + repo + "/compare/" + legacyBaseline + "..." + sha,
    ])};
if (a[1] === pr) console.log(JSON.stringify({state: "open", draft: mode === "draft", html_url: ${JSON.stringify(url)},
base: { ref: ${JSON.stringify(base)}, repo: {full_name: ${JSON.stringify(repo)}} },
head: { ref: ${JSON.stringify(head)}, sha: ${JSON.stringify(sha)}, repo: {full_name: "dev/fork"} }}));
else if (a[1] === branch) console.log(JSON.stringify({commit: {sha: ${JSON.stringify(sha)}, commit: {tree: {sha: mode === "tree" ? "d".repeat(40) : ${JSON.stringify(tree)}}}}}));
else if (a[1] === compare) console.log(JSON.stringify({status: mode === "baseline" ? "behind" : "ahead"}));
else throw Error(a);
`, { mode: 0o700 });
    const check = (receipt = url) => JSON.parse(f.run(...args, "--pr-url", receipt).stdout);
    expect(check(url.replace("github.com", "elsewhere.test.invalid")).status).toBe("blocked");
    expect(readFileSync(log, "utf8")).toBe("");
    expect(check()).toEqual({ status: "verified" });
    for (const condition of ["draft", "tree", "baseline"]) {
      writeFileSync(mode, condition);
      expect(check().status).toBe("blocked");
    }
  } finally { f.close(); }
});

test.each(["invalid runtime", "unreadable settings", "torn JSON"])(
  "legacy publication refuses %s before any GitHub call and retries after repair",
  damage => {
    const f = fixture();
    const config = process.env.XDG_CONFIG_HOME;
    try {
      process.env.XDG_CONFIG_HOME = f.env.XDG_CONFIG_HOME;
      const candidate = {
        repo, base, head, sha, tree, title: "Reviewed", body: "Checked", review,
        required: { baseline_commit: legacyBaseline, required_checks: ["unit"] },
        receipts: [{ baseline_commit: legacyBaseline, candidate_tree: tree, required_check: "unit", status: "PASS" }],
      };
      const calls: string[] = [];
      const url = `https://github.com/${repo}/pull/17`;
      const pull = { state: "open", html_url: url, base: { ref: base, repo: { full_name: repo } },
        head: { ref: head, sha, repo: { full_name: repo } } };
      const pulls: Array<typeof pull> = [];
      const api = (request: string, payload?: unknown) => {
        calls.push(request);
        if (request.endsWith("/protection")) return { lock_branch: { enabled: true } };
        if (request.includes("/branches/")) return { protected: true, commit: { sha, commit: { tree: { sha: tree } } } };
        if (request === `repos/${repo}/pulls` && payload) {
          pulls.push(pull);
          return pull;
        }
        if (request.startsWith(`repos/${repo}/pulls?`)) return pulls;
        throw new Error(`Unexpected GitHub request: ${request}`);
      };
      const options = { stateDir: f.state, reviewStateDir: join(f.root, "reviews") };
      const open = () => openReviewedPr(candidate, api, options);
      const bindRuntime = (runtime: string) => JSON.stringify({
        schemaVersion: 1, runtime: { default: runtime, decided: true },
        publication: { bindings: [{ repo, plugin: fileSetting.plugin }] },
      });
      const bytes = damage === "torn JSON" ? "{torn" : bindRuntime(damage === "invalid runtime" ? "incorrect" : "paseo");
      writeFileSync(f.host, bytes, { mode: 0o600 });
      if (damage === "unreadable settings") {
        chmodSync(f.host, 0);
        expect(() => readFileSync(f.host)).toThrow(/EACCES/);
      }
      try {
        expect(open).toThrow(damage === "invalid runtime" ? /host binding/ : f.host);
        expect(calls).toEqual([]);
        expect(existsSync(f.state)).toBe(false);
      } finally {
        chmodSync(f.host, 0o600);
      }
      expect(readFileSync(f.host, "utf8")).toBe(bytes);

      writeFileSync(f.host, bindRuntime("paseo"));
      expect(open).toThrow(/host binding/);
      expect(openReviewedPr({
        ...candidate, required: { ...candidate.required, publication: fileSetting },
      }, api, options)).toMatch(/^https:\/\/publication\.test\.invalid\//);
      expect(calls).toEqual([]);

      rmSync(f.host);
      expect(open()).toBe(url);
      expect(pulls).toHaveLength(1);
    } finally {
      if (config === undefined) delete process.env.XDG_CONFIG_HOME;
      else process.env.XDG_CONFIG_HOME = config;
      f.close();
    }
  },
);

test("recovery case: a legacy GitHub claim preserves pending lookup failures and damaged bytes", async () => {
  const f = fixture();
  try {
    const candidate = {
      repo, base, head, sha, tree, title: "Reviewed", body: "Checked", review,
      required: { baseline_commit: legacyBaseline, required_checks: ["unit"] },
      receipts: [{ baseline_commit: legacyBaseline, candidate_tree: tree, required_check: "unit", status: "PASS" }],
    };
    mkdirSync(f.state, { recursive: true });
    const hash = createHash("sha256").update(JSON.stringify([repo, base, repo, head])).digest("hex");
    const claim = join(f.state, hash + ".claim");
    const api = (request: string, payload?: unknown) => {
      if (payload) throw new Error("Unexpected write");
      if (request.includes("/branches/")) return { commit: { sha, commit: { tree: { sha: tree } } } };
      throw new Error("Lookup unreachable");
    };
    writeFileSync(claim, "");
    await expect(Effect.runPromise(openReviewedPrEffect(candidate, api, { stateDir: f.state }))).rejects.toBeInstanceOf(PublicationPending);
    expect(() => openReviewedPr(candidate, api, { stateDir: f.state })).toThrow(claim);
    writeFileSync(claim, "torn claim");
    expect(() => openReviewedPr(candidate, api, { stateDir: f.state })).toThrow("repair Claim");
    expect(readFileSync(claim, "utf8")).toBe("torn claim");
    const mismatch = () => Effect.runPromise(openReviewedPrEffect(candidate, () => ({
      commit: { sha: "d".repeat(40), commit: { tree: { sha: tree } } },
    }), { stateDir: f.state }));
    await expect(mismatch()).rejects.toBeInstanceOf(HeadMismatch);
  } finally { f.close(); }
});


test("recovery case: shared delivery queue resumes an unsent file publication after record repair", async () => {
  const f = fixture();
  const db = new DatabaseSync(":memory:");
  const original = { HOME: process.env.HOME, XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME };
  const notices: string[] = [];
  let savedReceipt: string | null = null;
  let backendCalls = 0;
  let close: (() => Promise<void>) | undefined;
  try {
    f.bind();
    const publication = f.publish(f.inputs().args);
    expect(publication.status).toBe(0);
    const prUrl = publication.stdout.trim();
    const file = join(f.records, readdirSync(f.records)[0]!);
    const bytes = readFileSync(file);
    writeFileSync(file, "{torn");
    Object.assign(process.env, { HOME: f.env.HOME, XDG_CONFIG_HOME: f.env.XDG_CONFIG_HOME });
    const open = () => createDeliveryQueue({
      db, stateDir: f.root, issues: { enabledFor: () => false, row: () => undefined },
      receipt: root => root === "completed" ? "old-notice" : savedReceipt,
      send: async (root, event) => {
        notices.push(root + "/" + event);
        savedReceipt = "sent";
        return { state: "sent", sentAt: 100 };
      },
      backend: { repo, advance: async job => {
        expect(job.verifyOnly).toBe(true);
        expect(job.expectedRunId).toBe("original");
        backendCalls++;
        return { state: "review-ready", runId: "original", prUrl, publicationPlugin: "file-publication" };
      } },
    })!;
    let queue = open();
    close = queue.close;
    db.exec(`INSERT INTO implementation_jobs(root,issue_url,request,accepted,state,run_id,pr_url)
      VALUES('pending','https://github.com/org/product/issues/1','q','a','review-ready','original','${prUrl}'),
      ('completed','https://github.com/org/product/issues/2','q','a','review-ready','old','${prUrl}')`);
    await queue.reconcile();
    expect(notices).toEqual([]);
    expect(readFileSync(file, "utf8")).toBe("{torn");
    expect(queue.status("completed")?.finalNotification).toBe("old-notice");
    await queue.close();
    writeFileSync(file, bytes);
    queue = open();
    close = queue.close;
    db.exec("UPDATE implementation_jobs SET next_at=0");
    await queue.reconcile();
    await queue.reconcile();
    expect(notices).toEqual(["pending/implementation-pr-v1"]);
    expect(backendCalls).toBe(2);
    expect(queue.status("pending")?.prUrl).toBe(prUrl);
    expect(readdirSync(f.records)).toHaveLength(1);
  } finally {
    await close?.();
    db.close();
    for (const [key, value] of Object.entries(original)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    f.close();
  }
});
