import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";

const fullJobs = [{ suite: "runtime" }, { suite: "parity" }];

function full(reason) {
  return { mode: "full", jobs: fullJobs, reason };
}

function isGuide(path) {
  return (
    path === "CONTRIBUTING.md" ||
    path.startsWith("examples/") ||
    path.startsWith("brand/demo/") ||
    path.startsWith("brand/scripts/tour-voice/") ||
    (path.startsWith("docs/") && path.endsWith(".md")) ||
    /^((apps|packages|plugins)\/[^/]+\/)?(README|AGENTS|CLAUDE)\.md$/.test(path) ||
    /^(brand(\/sources)?|runtime\/lark|scripts\/npm)\/README\.md$/.test(path)
  );
}

export function selectChecks(diff) {
  if (diff && !diff.endsWith("\0")) throw new Error("Incomplete PR diff");
  const fields = diff ? diff.slice(0, -1).split("\0") : [];
  const tests = new Set();
  const reasons = new Set();
  let shared = !diff;
  let slack = false;
  let reporting = false;
  let lark = false;
  let parity = false;
  for (let i = 0; i < fields.length; i += 2) {
    const status = fields[i];
    const path = fields[i + 1];
    if (!path || !status) throw new Error("Incomplete PR diff record");
    if (status === "T") {
      shared = true;
    } else if (!["A", "M", "D"].includes(status)) {
      throw new Error("Unexpected PR diff record");
    } else if (isGuide(path)) {
      reasons.add("documentation, examples or tour");
    } else if (status === "D") {
      shared = true;
    } else if (path === "tests/readme.test.mjs") {
      reasons.add("README tests");
    } else if (
      path === ".caffeine/factory.yaml" ||
      /^\.caffeine\/workers\/(build|coordinator-long|plan|review)\/worker\.md$/.test(path)
    ) {
      reasons.add("project factory settings");
      tests.add("./tests/runtime/factory-spec-schema.test.ts");
    } else if (/^skills\/[\w-]+\/(SKILL|references\/[\w-]+)\.md$/.test(path)) {
      reasons.add("bundled skill instructions");
      parity = true;
      tests.add("./tests/runtime/skill-scope.test.ts");
      tests.add("./tests/runtime/runtime-resources.test.ts");
      tests.add("./tests/runtime/factory-spec-schema.test.ts");
      tests.add("./tests/runtime/lark/grill-model.test.ts");
      tests.add("./tests/runtime/workers/runtime-selection.test.ts");
    } else if (
      path === "scripts/package-runtime.sh" ||
      /^scripts\/(npm|release)\/[\w-]+\.(mjs|sh)$/.test(path) ||
      /^brand\/(logo|social)\/[\w-]+\.svg$/.test(path)
    ) {
      reasons.add("release tooling or artwork");
      parity = true;
    } else if (/^tests\/runtime\/(?!.*\bfixtures\/)[\w/-]+\.test\.ts$/.test(path)) {
      // Only simple, space-free paths are passed to Bun through the job output.
      reasons.add("changed runtime tests");
      tests.add("./" + path);
    } else if (/^plugins\/slack\/src\/[\w/-]+\.ts$/.test(path)) {
      reasons.add("Slack source");
      slack = true;
    } else if (path.startsWith("packages/messaging/src/")) {
      reasons.add("shared messaging");
      tests.add("./tests/runtime/plugins");
      lark = true;
      parity = true;
    } else if (/^plugins\/lark\/src\/[\w/-]+\.ts$/.test(path) || path === "runtime/lark/blueprint.yaml") {
      reasons.add("Lark source or board blueprint");
      lark = true;
      parity = true;
    } else if (/^packages\/reporting\/src\/[\w/-]+\.ts$/.test(path)) {
      reasons.add("reporting source");
      reporting = true;
    } else {
      shared = true;
    }
  }

  if (shared) {
    reasons.add("shared or unclassified changes");
    parity = true;
    tests.add("./tests/runtime/shared.test.ts");
    tests.add("./tests/runtime/workflow/engine.test.ts");
  }
  if (shared || slack || reporting || lark) {
    tests.add("./tests/runtime/plugin-contract.test.ts");
    tests.add("./tests/runtime/build-profiles.test.ts");
  }
  if (lark) {
    tests.add("./tests/runtime/lark");
    tests.add("./tests/runtime/old-state");
    tests.add("./tests/runtime/route-listener-p2b.test.ts");
    tests.add("./tests/runtime/routes-correction.test.ts");
  }
  if (slack) {
    tests.add("./tests/runtime/plugins/slack.test.ts");
    tests.add("./tests/runtime/plugins/outbound.test.ts");
  }
  if (reporting) {
    tests.add("./tests/runtime/performance");
    tests.add("./tests/runtime/lark/board.test.ts");
    tests.add("./tests/runtime/lark/board-cards.test.ts");
    tests.add("./tests/runtime/lark/board-design.test.ts");
    tests.add("./tests/runtime/lark/board-pages.test.ts");
    tests.add("./tests/runtime/lark/board-graph.test.ts");
    tests.add("./tests/runtime/lark/board-herdr.test.ts");
    tests.add("./tests/runtime/lark/board-layout.test.ts");
    tests.add("./tests/runtime/lark/board-performance.test.ts");
    tests.add("./tests/runtime/lark/checkpoints.test.ts");
    tests.add("./tests/runtime/workers/delivery.test.ts");
    tests.add("./tests/runtime/workflow/cli.test.ts");
    tests.add("./tests/runtime/workflow/engine.test.ts");
  }
  const mode = slack || reporting || parity ? "source" : tests.size ? "tests" : "docs";
  return {
    mode,
    jobs: mode === "docs" ? [] : [{ suite: parity ? "parity" : "focused" }],
    tests: [...tests].filter((path) => !tests.has(path.slice(0, path.lastIndexOf("/")))),
    reason: [...reasons].join(", "),
  };
}

function plan(event, base) {
  if (event !== "pull_request") return full("Push to main");
  if (base === "main") return full("Promotion to main");
  if (base !== "develop") return full("Unrecognized PR base");
  // A missing merge parent must fail selection before any checks can be skipped.
  const diff = execFileSync("git", ["diff", "--name-status", "-z", "--no-renames", "HEAD^1", "HEAD"], {
    encoding: "utf8",
  });
  return selectChecks(diff);
}

if (import.meta.main) {
  const { mode, jobs, reason, tests = [] } = plan(process.env.GITHUB_EVENT_NAME, process.env.GITHUB_BASE_REF);
  const checks = {
    docs: "README checks",
    tests: "Lint, types, import boundaries, build and selected tests",
    source: jobs[0]?.suite === "parity"
      ? "Parity, repository and archive checks, core isolation and any selected runtime tests"
      : "Static checks, build, bundles, focused tests and core isolation",
    full: "Runtime tests, parity and core isolation",
  };
  const summary = [
    "## CI selection",
    "",
    `**${checks[mode]}** (${reason})`,
    ...tests.map((path) => `- \`${path}\``),
    "",
  ].join("\n");
  console.log(summary);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary);
  if (process.env.GITHUB_OUTPUT) {
    appendFileSync(
      process.env.GITHUB_OUTPUT,
      `mode=${mode}\njobs=${JSON.stringify(jobs)}\ntests=${tests.join(" ")}\n`,
    );
  }
}
