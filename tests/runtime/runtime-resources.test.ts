import { expect, test } from "bun:test";
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

for (const linked of [false, true]) {
  test(`runtime reference edits in ${linked ? "symlinked" : "copied"} skill`, () => {
    const dir = mkdtempSync(join(tmpdir(), "caffeine-runtime-reference-"));
    try {
      const copy = join(dir, "skill");
      cpSync(join(import.meta.dir, "../../skills/intake-task"), copy, { recursive: true });
      const skill = linked ? join(dir, "link") : copy;
      if (linked) symlinkSync(copy, skill, "dir");
      const policyFile = join(copy, "references/skill-policy.json");
      const policy = JSON.parse(readFileSync(policyFile, "utf8"));
      policy.sources["skill-mono"].files["fixture-skill"] = "skills/fixture-skill/SKILL.md";
      policy.defaults.builder.push("fixture-skill");
      writeFileSync(policyFile, JSON.stringify(policy));
      const scope = join(skill, "scripts/skill-scope.mjs");
      const catalog = spawnSync(process.execPath, [scope, "--catalog"], { encoding: "utf8" });
      expect(catalog.status).toBe(0);
      expect(JSON.parse(catalog.stdout).some((item: { name: string }) => item.name === "fixture-skill"))
        .toBe(true);
      const role = spawnSync(process.execPath, [scope, "builder"], { encoding: "utf8" });
      expect(role.status).toBe(0);
      expect(JSON.parse(role.stdout)).toContain("fixture-skill");
      const schemaFile = join(copy, "references/task-settings.schema.json");
      const schema = JSON.parse(readFileSync(schemaFile, "utf8"));
      schema.$defs.role.properties.effort.enum.push("turbo");
      writeFileSync(schemaFile, JSON.stringify(schema));
      const repo = join(dir, "repo");
      mkdirSync(join(repo, ".caffeine"), { recursive: true });
      const env = { ...process.env, GIT_DIR: undefined, GIT_WORK_TREE: undefined,
        GIT_COMMON_DIR: undefined, GIT_INDEX_FILE: undefined, GIT_OBJECT_DIRECTORY: undefined,
        GIT_ALTERNATE_OBJECT_DIRECTORIES: undefined };
      const git = (...args: string[]) => execFileSync("git", ["-C", repo,
        "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid",
        "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", ...args],
      { env, encoding: "utf8" }).trim();
      git("init", "-q", "--template=");
      git("add", "-A");
      git("commit", "-qm", "fixture", "--allow-empty");
      const sha = git("rev-parse", "HEAD");
      const task = join(dir, "task.json");
      writeFileSync(task, JSON.stringify({ requiredChecks: [], models: { build: { effort: "turbo" } } }));
      const result = spawnSync(process.execPath, [join(skill, "scripts/repo-config.mjs"),
        "--repo", repo, "--base", sha, "--task", task], { env, encoding: "utf8" });
      expect(result.status).toBe(0);
      expect(JSON.parse(result.stdout).models.build.effort).toBe("turbo");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
}
