import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { resolveLocalConfig } from "../src/intake-task/repo-config.ts";
import {
  resolveWorkerSkills,
  type WorkerSkillResolution,
} from "../src/intake-task/worker-skills.ts";

const project = ".caffeine";
const plainFactory =
  'schemaVersion: "0.1"\nname: test\nrepositories: []\nworkerDefaults: {model: auto}\n';
const content = (name: string, description: string, body = "Body of skill.") =>
  `---\nname: ${name}\ndescription: ${description}\n---\n${body}\n`;

function fixture() {
  const directory = mkdtempSync(join(tmpdir(), "caffeine-worker-skills-"));
  const repo = join(directory, "repo");
  const home = join(directory, "home");
  const env = {
    ...process.env,
    HOME: home,
    CODEX_HOME: join(home, "codex"),
    CLAUDE_CONFIG_DIR: join(home, "claude"),
    PI_CODING_AGENT_DIR: join(home, "pi"),
  };
  const put = (path: string, bytes: string | Buffer, mode?: number) => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, bytes, { mode });
  };
  const putProject = (path: string, bytes: string | Buffer, mode?: number) =>
    put(join(repo, project, path), bytes, mode);
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", repo, ...args], { encoding: "utf8" }).trim();
  mkdirSync(repo);
  git("init", "-q");
  git("config", "user.email", "worker-skills@example.invalid");
  git("config", "user.name", "Fixture");
  putProject("factory.yaml", plainFactory);
  putProject("workers/coordinator-long/worker.md", "---\nworkerRole: foreman\n---\n");
  return {
    home,
    env,
    repo,
    put,
    putProject,
    commit: () => {
      git("add", ".");
      git("commit", "--quiet", "--allow-empty", "-m", "Fixture");
      return git("rev-parse", "HEAD");
    },
    preview: (base: string, json = true, trigger?: string) => {
      const result = Bun.spawnSync(
        [
          process.execPath,
          join(import.meta.dir, "../src/workflow/blueprint-main.ts"),
          "preview",
          "delivery",
          "--repo",
          repo,
          "--base",
          base,
          ...(json ? ["--json"] : []),
          ...(trigger ? ["--trigger", trigger] : []),
        ],
        { env },
      );
      expect(result.stderr.toString()).toBe("");
      expect(result.exitCode).toBe(0);
      return result.stdout.toString();
    },
    clean: () => rmSync(directory, { recursive: true, force: true }),
  };
}

test("preview selects committed project scopes, ordered host names and missing skills", () => {
  const f = fixture();
  try {
    f.putProject(
      "factory.yaml",
      plainFactory + "x-caffeine: {skills: [orders, host-only, missing]}\n",
    );
    f.putProject("workers/build/worker.md", "---\nx-caffeine: {skills: [build-only]}\n---\n");
    f.putProject("skills/orders/SKILL.md", content("orders", "Shared order skills."));
    f.putProject("skills/catalog-only/SKILL.md", content("catalog-only", "Automatically shared."));
    f.putProject(
      "workers/build/skills/orders/SKILL.md",
      content("orders", "Build order skills.", "Committed body marker"),
    );
    f.putProject(
      "workers/build/skills/internal/SKILL.md",
      content("internal", "Automatically scoped."),
    );
    f.putProject("workers/build/skills/orders/scripts/check", Buffer.from([0xc3, 0, 0xfe]), 0o755);
    const sharedHost = join(f.home, ".agents/skills");
    const hostOnly = join(sharedHost, "host-only/SKILL.md");
    const codex = f.env.CODEX_HOME;
    f.put(hostOnly, content("host-only", "Shared host copy.", "Host body marker"));
    f.put(join(codex, "skills/host-only/SKILL.md"), content("host-only", "Codex copy."));
    f.put(
      join(f.env.CLAUDE_CONFIG_DIR, "skills/host-only/SKILL.md"),
      content("host-only", "Claude copy."),
    );
    f.put(
      join(f.env.PI_CODING_AGENT_DIR, "skills/host-only/SKILL.md"),
      content("host-only", "Pi copy."),
    );
    f.put(join(sharedHost, "orders/SKILL.md"), content("orders", "Shadowed host copy."));
    f.put(
      join(sharedHost, "catalog-only/SKILL.md"),
      content("catalog-only", "Host copy without a declaration."),
    );
    f.put(join(codex, "skills/build-only/SKILL.md"), content("build-only", "Only for build."));
    const base = f.commit();
    f.putProject("workers/build/skills/orders/SKILL.md", content("orders", "Dirty file."));
    f.putProject("skills/uncommitted/SKILL.md", content("uncommitted", "Dirty folder."));

    const output = f.preview(base);
    const preview = JSON.parse(output).worker_skills as WorkerSkillResolution;
    const builds = preview.build!;
    expect(builds.selected.map((skill) => [skill.name, skill.source.kind])).toEqual([
      ["orders", "worker-project"],
      ["host-only", "shared-host"],
      ["catalog-only", "shared-project"],
      ["build-only", "worker-host"],
      ["internal", "worker-project"],
    ]);
    expect(builds.selected[0]?.description).toBe("Build order skills.");
    expect(builds.selected[0]?.shadowed.map((source) => source.kind)).toEqual([
      "shared-project",
      "shared-host",
    ]);
    expect(builds.selected[1]?.shadowed.map((source) => source.path)).toEqual([
      join(codex, "skills/host-only/SKILL.md"),
      join(f.env.CLAUDE_CONFIG_DIR, "skills/host-only/SKILL.md"),
      join(f.env.PI_CODING_AGENT_DIR, "skills/host-only/SKILL.md"),
    ]);
    expect(builds.selected[2]?.searched.map((source) => source.kind)).toEqual([
      "worker-project",
      "shared-project",
    ]);
    expect(preview.review!.selected.map((skill) => skill.name)).toEqual([
      "orders",
      "host-only",
      "catalog-only",
    ]);
    expect(builds.missing[0]?.name).toBe("missing");
    expect(builds.missing[0]?.searched.at(-1)?.path).toBe(
      join(f.env.PI_CODING_AGENT_DIR, "skills/missing/SKILL.md"),
    );
    expect(output).not.toContain("body marker");
    expect(f.preview(base, false)).toContain("Missing skill build / missing");

    const pin = () => resolveLocalConfig(f.repo, base, { requiredChecks: [] });
    const settings = pin();
    const pinned = JSON.stringify(settings);
    expect(pinned).not.toContain(f.home);
    expect(pinned).not.toContain("Committed body marker");
    const snapshot = resolveWorkerSkills(f.repo, settings.worker_skills, ["build"], {
      env: f.env,
      includeContents: true,
      pinned: (source, name) => {
        if (name === "orders" && source.kind.endsWith("-host"))
          throw new Error("A project winner must skip shadowed host pins.");
        return undefined;
      },
    });
    expect(snapshot.build?.selected[0]?.files).toContainEqual({
      path: "scripts/check",
      mode: "100755",
      contents: Buffer.from([0xc3, 0, 0xfe]),
    });
    expect(snapshot.build?.selected[0]?.files?.[0]?.contents.toString()).toContain(
      "Committed body marker",
    );
    rmSync(hostOnly);
    expect(JSON.stringify(pin())).toBe(pinned);
  } finally {
    f.clean();
  }
});

test("host directory links resolve skills while nested links and malformed entries block fallback", () => {
  const f = fixture();
  try {
    f.putProject("factory.yaml", plainFactory + "x-caffeine: {skills: [linked, malformed]}\n");
    const shared = join(f.home, ".agents/skills");
    const linked = join(f.home, "installation", "linked");
    const pinnedPath = join(f.env.CODEX_HOME, "skills/linked/SKILL.md");
    f.put(join(linked, "SKILL.md"), content("linked", "Linked copy."));
    f.put(join(linked, "references/check.md"), "Companion");
    f.put(join(linked, ".env.local"), "Private");
    f.put(join(linked, "references/.Environment"), "Private");
    f.put(join(linked, ".env-config/secrets.txt"), "Private");
    f.put(join(linked, ".git/config"), "Private");
    f.put(join(shared, "malformed/SKILL.md"), content("wrong-name", "Wrong."));
    f.put(
      join(f.env.CODEX_HOME, "skills/malformed/SKILL.md"),
      content("malformed", "Valid fallback."),
    );
    symlinkSync(linked, join(shared, "linked"), "dir");
    const base = f.commit();
    const pin = resolveLocalConfig(f.repo, base, { requiredChecks: [] }).worker_skills;
    const resolve = (pinned?: (source: { path: string }) => { description: string } | undefined) =>
      resolveWorkerSkills(f.repo, pin, ["build"], {
        env: f.env,
        includeContents: true,
        ...(pinned ? { pinned } : {}),
      }).build!;
    expect(resolve().selected[0]?.files?.map((file) => file.path)).toEqual([
      "SKILL.md",
      "references/check.md",
    ]);
    expect(resolve().missing[0]?.invalid?.reason).toContain("must match");
    symlinkSync("/etc/passwd", join(linked, "references/escape.txt"), "file");
    f.put(pinnedPath, content("linked", "Valid lower priority."));
    expect(resolve().missing[0]?.invalid?.reason).toContain("regular file");
    expect(resolve().selected).toEqual([]);
    rmSync(pinnedPath);
    expect(
      resolve((source) =>
        source.path === pinnedPath ? { description: "Saved Codex copy." } : undefined,
      ).selected[0]?.description,
    ).toBe("Saved Codex copy.");
    const changedRoots = resolveWorkerSkills(f.repo, pin, ["review"], {
      env: { ...f.env, CODEX_HOME: join(f.home, "new-codex") },
      includeContents: true,
      pinnedHost: (name) =>
        name === "linked"
          ? { source: { kind: "worker-host", path: pinnedPath }, description: "Saved Codex copy." }
          : undefined,
    });
    expect(changedRoots.review?.selected[0]?.source).toEqual({
      kind: "shared-host",
      path: pinnedPath,
    });
  } finally {
    f.clean();
  }
});

test("ticket.ready previews the default short coordinator's shared skills", () => {
  const f = fixture();
  try {
    f.putProject("skills/orders/SKILL.md", content("orders", "Useful for kickoff."));
    const base = f.commit();
    const parsed = JSON.parse(f.preview(base, true, "ticket.ready"));
    const skills = parsed.worker_skills as WorkerSkillResolution;
    expect(skills["coordinator-short"]?.selected.map((skill) => skill.name)).toEqual(["orders"]);
    expect(skills["coordinator-long"]?.selected.map((skill) => skill.name)).toEqual(["orders"]);
  } finally {
    f.clean();
  }
});

test("large committed blobs reach the skill snapshot and environment companions stay out", () => {
  const f = fixture();
  try {
    const body = "Use the sample data to check order totals.\n".repeat(27_000);
    const entry = content("orders", "An extended order appendix.", body);
    const companion = Buffer.alloc(1024 * 1024 + 1, 0xff);
    f.putProject("skills/orders/SKILL.md", entry);
    f.putProject("skills/orders/references/example.pdf", companion);
    f.putProject("skills/orders/.env.local", "Private credential");
    f.putProject("skills/orders/references/.EnvProduction", "Private credential");
    f.putProject("skills/orders/.env-config/subdir/key.txt", "Private credential");
    const base = f.commit();
    const pin = resolveLocalConfig(f.repo, base, { requiredChecks: [] }).worker_skills;
    expect(
      pin?.project[".caffeine/skills/orders/SKILL.md"]?.files.map((file) => file.path),
    ).toEqual(["SKILL.md", "references/example.pdf"]);
    const files = resolveWorkerSkills(f.repo, pin, ["build"], { includeContents: true }).build
      ?.selected[0]?.files;
    expect(files?.[0]?.contents.toString()).toBe(entry);
    expect(files?.[1]?.contents.equals(companion)).toBe(true);
  } finally {
    f.clean();
  }
});

test("committed skill validation rejects symlinks, missing entry points and mismatched frontmatter", () => {
  const f = fixture();
  try {
    const p = "skills/orders/SKILL.md";
    f.putProject(p, content("other", "Incorrect folder name."));
    const mismatched = f.commit();
    const pin = (base: string) => resolveLocalConfig(f.repo, base, { requiredChecks: [] });
    expect(() => pin(mismatched)).toThrow("must match its folder name");
    f.putProject(p, "---\nname: orders\n---\n");
    expect(() => pin(f.commit())).toThrow("description must be a non-empty string");
    rmSync(join(f.repo, project, p));
    f.putProject("skills/orders/reference.md", "Skill entry is missing.");
    expect(() => pin(f.commit())).toThrow("missing SKILL.md");
    f.putProject(p, content("orders", "Correct skill."));
    symlinkSync("../outside", join(f.repo, project, "skills/orders/.env-escape"));
    expect(() => pin(f.commit())).toThrow("regular file at the baseline");
    rmSync(join(f.repo, project, "skills/orders/.env-escape"));
    symlinkSync("../outside", join(f.repo, project, "skills/orders/escape"));
    expect(() => pin(f.commit())).toThrow("regular file at the baseline");
  } finally {
    f.clean();
  }
});
