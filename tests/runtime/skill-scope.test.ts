import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const scope = fileURLToPath(
  new URL("../../skills/intake-task/scripts/skill-scope.mjs", import.meta.url),
);
const repoSkills = fileURLToPath(new URL("../../skills/", import.meta.url));
for (const runtime of [process.execPath, "node"]) {
  const run = (...args: string[]) => spawnSync(runtime, [scope, ...args], { encoding: "utf8" });
  function selected(...args: string[]) {
    const result = run(...args);
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  }

  test(
    "each entry reads its own default; general workers receive no skill body at startup",
    { timeout: 30000 },
    () => {
      for (const [role, name] of [
        ["intake", "intake-task"],
        ["coordinator", "deliver-task"],
        ["map-worker", "create-product-feature-map"],
      ] as const) {
        const [skill] = selected(role, "--from", repoSkills);
        assert.equal(skill.name, name);
        assert.ok(skill.instructions.includes("name: " + name));
        assert.deepEqual(selected(role), [name]);
      }
      for (const role of ["planner", "builder", "fixer", "reviewer"]) {
        assert.deepEqual(selected(role, "--from", "/missing-skill-root"), []);
      }
    },
  );

  test("the legacy delivery name selects the same coordinator body exactly once", () => {
    const legacy = "run-paseo-workflow";
    const args = ["coordinator", "--need", legacy];
    assert.deepEqual(selected(...args), ["deliver-task"]);
    for (const name of [legacy, "deliver-task"]) {
      assert.deepEqual(selected(...args, "--loaded", name, "--from", "/missing"), []);
    }
    assert.notEqual(run("builder", "--need", legacy).status, 0);
  });

  test(
    "Codex Capture provides screenshots and video on demand",
    { timeout: 30000 },
    (t) => {
      const root = scratch(t);
      for (const name of ["capture-screenshot", "capture-demo-video"]) {
        mkdirSync(join(root, name));
        writeFileSync(join(root, name, "SKILL.md"), `fixture for ${name}`);
        for (const role of ["coordinator", "builder", "fixer", "reviewer"]) {
          const need = [role, "--need", name];
          assert.ok(selected(...need).includes(name));
          assert.ok(!selected(role).includes(name));
        }
        const need = ["reviewer", "--need", name];
        const [skill] = selected(...need, "--need", name, "--from", root);
        assert.equal(skill.name, name);
        assert.equal(skill.path, join(root, name, "SKILL.md"));
        assert.equal(skill.instructions, `fixture for ${name}`);
        assert.deepEqual(selected(...need, "--loaded", name, "--from", "/missing"), []);
        assert.notEqual(run(...need, "--from", "/missing").status, 0);
      }
      assert.deepEqual(selected("reviewer"), []);
      assert.notEqual(run("reviewer", "--need", "pr-review-with-screenshots").status, 0);
    },
  );

  test(
    "skill edits select author-skill for writers while explicit reviews select review-skill",
    { timeout: 30000 },
    () => {
      for (const role of ["builder", "fixer"]) {
        const [guide] = selected(role, "--need", "author-skill", "--from", repoSkills);
        assert.equal(guide.name, "author-skill");
        assert.ok(guide.instructions.includes("name: author-skill"));
        assert.deepEqual(selected(role, "--loaded", "author-skill", "--need", "author-skill"), []);
      }
      assert.deepEqual(selected("reviewer", "--need", "review-skill"), ["review-skill"]);
      assert.notEqual(run("reviewer", "--need", "author-skill").status, 0);
    },
  );

  test("README edits load update-readme only for writers who request it", () => {
    for (const role of ["builder", "fixer"]) {
      const [guide] = selected(role, "--need", "update-readme", "--from", repoSkills);
      assert.equal(guide.name, "update-readme");
      assert.match(guide.instructions, /^name: update-readme$/m);
      assert.ok(!selected(role).includes(guide.name));
    }
    assert.notEqual(run("reviewer", "--need", "update-readme").status, 0);
  });

  test(
    "external on-demand skills resolve in host root order; missing skills emit no partial packet",
    { timeout: 30000 },
    (t) => {
      const root = mkdtempSync(join(tmpdir(), "caffeine-skills-"));
      t.after(() => rmSync(root, { recursive: true, force: true }));
      mkdirSync(join(root, "grilling"));
      writeFileSync(join(root, "grilling/SKILL.md"), "Ask the unresolved question.");
      const args = ["intake", "--need", "grilling", "--from", repoSkills];
      const missing = run(...args);
      assert.equal(missing.status, 1);
      assert.equal(missing.stdout, "");
      assert.match(missing.stderr, /Missing grilling/);
      const result = selected(...args, "--from", root, "--loaded", "intake-task");
      assert.deepEqual(result, [
        {
          name: "grilling",
          path: join(root, "grilling/SKILL.md"),
          instructions: "Ask the unresolved question.",
        },
      ]);
    },
  );

  test(
    "unknown roles, unlisted skills and needs assigned to the wrong role are rejected",
    { timeout: 30000 },
    () => {
      for (const args of [
        ["toString"],
        ["planner", "--need", "../unlisted"],
        ["reviewer", "--need", "grilling"],
      ]) {
        const result = run(...args);
        assert.equal(result.status, 1);
        assert.equal(result.stdout, "");
      }
    },
  );

  test(
    "catalog covers every bundled skill and maps local and remote needs to exact files",
    { timeout: 30000 },
    () => {
      const all = selected("--catalog");
      const installed = readdirSync(repoSkills)
        .filter((name) => existsSync(join(repoSkills, name, "SKILL.md")))
        .sort();
      assert.deepEqual(
        all
          .filter(
            (row: {
              name: string;
              source: string;
              defaults: string[];
              onDemand?: { roles: string[] };
              url?: string;
              installedPath?: string;
            }) => row.source === "skill-mono",
          )
          .map(
            (row: {
              name: string;
              source: string;
              defaults: string[];
              onDemand?: { roles: string[] };
              url?: string;
              installedPath?: string;
            }) => row.name,
          )
          .sort(),
        installed,
      );
      for (const item of all) {
        assert.ok(item.defaults.length || item.onDemand?.roles.length, item.name);
        if (item.source === "codex-capture") {
          assert.equal(item.installedPath, `${item.name}/SKILL.md`);
          assert.equal(item.url, undefined);
        } else if (item.source !== "skill-mono") {
          assert.match(item.url, /\/blob\/[0-9a-f]{40}\/.+\.md$/);
        }
      }
      assert.ok(
        all.find(
          (row: {
            name: string;
            source: string;
            defaults: string[];
            onDemand?: { roles: string[] };
            url?: string;
            installedPath?: string;
          }) => row.name === "grilling",
        ).installedPath,
      );
      const prototype = all.find(
        (row: {
          name: string;
          source: string;
          defaults: string[];
          onDemand?: { roles: string[] };
          url?: string;
          installedPath?: string;
        }) => row.name === "pstack-prototype",
      );
      assert.match(prototype.url, /\/poteto-mode\/playbooks\/prototype\.md$/);
      assert.equal(prototype.installedPath, undefined);
      assert.deepEqual(selected("builder", "--need", "init-agents"), ["init-agents"]);
    },
  );

  function scratch(t: import("node:test").TestContext) {
    const dir = mkdtempSync(join(tmpdir(), "caffeine-source-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    return dir;
  }

  test(
    "pinned checkout loads the committed playbook even if the working copy has changed",
    { timeout: 30000 },
    (t) => {
      const root = scratch(t);
      const git = (...args: string[]) =>
        execFileSync("git", ["-C", root, ...args], { encoding: "utf8" }).trim();
      git("init", "-q");
      const policyURL = new URL(
        "../../skills/intake-task/references/skill-policy.json",
        import.meta.url,
      );
      const policy = JSON.parse(readFileSync(policyURL, "utf8"));
      const file = policy.sources.pstack.files["pstack-prototype"];
      const path = join(root, file);
      mkdirSync(join(path, ".."), { recursive: true });
      writeFileSync(path, "Committed prototype.");
      git("add", file);
      git(
        "-c",
        "user.name=Fixture",
        "-c",
        "user.email=fixture@example.invalid",
        "-c",
        "commit.gpgsign=false",
        "commit",
        "-qm",
        "fixture",
      );
      policy.sources.pstack.revision = git("rev-parse", "HEAD");
      writeFileSync(path, "Unreviewed local edit.");
      mkdirSync(join(root, "references"));
      cpSync(dirname(scope), join(root, "scripts"), { recursive: true });
      writeFileSync(join(root, "references/skill-policy.json"), JSON.stringify(policy));
      const script = join(root, "scripts/skill-scope.mjs");
      const args = [
        script,
        "planner",
        "--need",
        "pstack-prototype",
        "--checkout",
        "pstack=" + root,
      ];
      const [receipt] = JSON.parse(execFileSync(runtime, args, { encoding: "utf8" }));
      assert.equal(receipt.instructions, "Committed prototype.");
      assert.equal(receipt.checkout, root);
      assert.ok(receipt.path.includes(policy.sources.pstack.revision));
    },
  );

  test(
    "pstack skips same-named local skills and fetches only the selected pinned file with opt-in",
    { timeout: 30000 },
    (t) => {
      const root = scratch(t);
      mkdirSync(join(root, "pstack-prototype"));
      writeFileSync(join(root, "pstack-prototype/SKILL.md"), "Local lookalike.");
      const args = ["planner", "--need", "pstack-prototype", "--from", root];
      assert.equal(run(...args).status, 1);
      const [entry] = selected("--catalog").filter(
        (row: {
          name: string;
          source: string;
          defaults: string[];
          onDemand?: { roles: string[] };
          url?: string;
          installedPath?: string;
        }) => row.name === "pstack-prototype",
      );
      const raw = entry.url
        .replace("github.com/", "raw.githubusercontent.com/")
        .replace("/blob/", "/");
      const mock = join(root, "mock.mjs");
      writeFileSync(
        mock,
        `globalThis.fetch = async (url, opts) => {
    if (url !== ${JSON.stringify(raw)} || opts.redirect !== 'error') {
      throw new Error('unexpected request');
    }
    return new Response('Upstream fixture.');
  };`,
      );
      const fetchResult = spawnSync(runtime, ["--import", mock, scope, ...args, "--remote"], {
        encoding: "utf8",
      });
      assert.equal(fetchResult.status, 0, fetchResult.stderr);
      assert.deepEqual(JSON.parse(fetchResult.stdout), [
        { name: entry.name, path: entry.url, instructions: "Upstream fixture." },
      ]);
    },
  );
}
