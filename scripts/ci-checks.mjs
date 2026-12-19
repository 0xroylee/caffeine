import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";

const fullJobs = [{ shard: "1/3" }, { shard: "2/3" }, { shard: "3/3" }, { suite: "parity" }];

function full(reason) {
  return { mode: "full", jobs: fullJobs, reason };
}

function isGuide(path) {
  return (
    path === "CONTRIBUTING.md" ||
    path.startsWith("examples/") ||
    (path.startsWith("docs/") && path.endsWith(".md")) ||
    /^((apps|packages|plugins)\/[^/]+\/)?(README|AGENTS|CLAUDE)\.md$/.test(path) ||
    /^(brand(\/sources)?|runtime\/lark|scripts\/npm)\/README\.md$/.test(path)
  );
}

export function selectChecks(diff) {
  if (!diff.endsWith("\0")) return full("Empty or incomplete diff");
  const fields = diff.slice(0, -1).split("\0");
  const tests = new Set();
  const reasons = new Set();
  let slack = false;
  let reporting = false;
  for (let i = 0; i < fields.length; i += 2) {
    const status = fields[i];
    const path = fields[i + 1];
    if (!path || !["A", "M", "D"].includes(status)) return full("Unexpected diff record");
    if (isGuide(path)) {
      reasons.add("documentation or examples");
    } else if (status === "D") {
      return full("Deleted or renamed code or test");
    } else if (path === "tests/readme.test.mjs") {
      reasons.add("README tests");
    } else if (/^tests\/runtime\/(?!.*\bfixtures\/)[\w/-]+\.test\.ts$/.test(path)) {
      // Only simple, space-free paths are passed to Bun through the job output.
      reasons.add("changed runtime tests");
      tests.add("./" + path);
    } else if (/^plugins\/slack\/src\/[\w/-]+\.ts$/.test(path)) {
      reasons.add("Slack source");
      slack = true;
    } else if (/^packages\/reporting\/src\/[\w/-]+\.ts$/.test(path)) {
      reasons.add("reporting source");
      reporting = true;
    } else {
      return full("Shared or unclassified files");
    }
  }

  if (slack || reporting) {
    tests.add("./tests/runtime/plugin-contract.test.ts");
    tests.add("./tests/runtime/build-profiles.test.ts");
  }
  if (slack) {
    tests.add("./tests/runtime/plugins/slack.test.ts");
    tests.add("./tests/runtime/plugins/outbound.test.ts");
  }
  if (reporting) {
    tests.add("./tests/runtime/performance");
    tests.add("./tests/runtime/lark/board.test.ts");
    tests.add("./tests/runtime/lark/board-graph.test.ts");
    tests.add("./tests/runtime/lark/board-herdr.test.ts");
    tests.add("./tests/runtime/lark/board-layout.test.ts");
    tests.add("./tests/runtime/lark/board-performance.test.ts");
    tests.add("./tests/runtime/lark/checkpoints.test.ts");
    tests.add("./tests/runtime/workers/delivery.test.ts");
    tests.add("./tests/runtime/workflow/cli.test.ts");
    tests.add("./tests/runtime/workflow/engine.test.ts");
  }
  const mode = slack || reporting ? "source" : tests.size ? "tests" : "docs";
  return {
    mode,
    jobs: mode === "docs" ? [] : [{ suite: "focused" }],
    tests: [...tests],
    reason: [...reasons].join(", "),
  };
}

function plan(event) {
  if (event !== "pull_request") return full("Push to main");
  // Compare the entire merge result to the base, including both sides of moves.
  let diff;
  try {
    diff = execFileSync("git", ["diff", "--name-status", "-z", "--no-renames", "HEAD^1", "HEAD"], {
      encoding: "utf8",
    });
  } catch {
    return full("Could not read the PR diff");
  }
  return selectChecks(diff);
}

if (import.meta.main) {
  const { mode, jobs, reason, tests = [] } = plan(process.env.GITHUB_EVENT_NAME);
  const checks = {
    docs: "README checks",
    tests: "Lint, types, import boundaries, build and changed tests",
    source: "Static checks, build, bundles, focused tests and core isolation",
    full: "All four Ubuntu test jobs and core isolation",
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
