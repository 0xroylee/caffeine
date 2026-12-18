// Standalone Caffeine comparison. No team policy or promotion authority.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { fixtures, model } from "./luna/session.mjs";

const [action = "preview", folder, ...extra] = process.argv.slice(2);
if (extra.length || !(action === "preview" && !folder || action === "run" && folder))
  throw Error("Usage: node luna.mjs [preview | run NEW_DIRECTORY]");
const base = import.meta.dirname, repo = resolve(base, "../../..");
const cli = join(repo, "scripts/caffeine");
const root = folder ? resolve(folder) : mkdtempSync(join(tmpdir(), "caffeine-luna-"));
if (folder) mkdirSync(root, { mode: 0o700 }); // Never overwrite a previous batch.
const file = name => join(root, name);
const env = { ...process.env, XDG_STATE_HOME: file("state"), XDG_CONFIG_HOME: file("config"),
  CAFFEINE_WORKER_STATE: file("workers") };
const caffeine = (...args) => execFileSync(cli, args, { cwd: repo, env, encoding: "utf8" });
try {
  const suite = "review-holdout", tasks = fixtures();
  const dir = file(".caffeine/benchmarks/" + suite);
  mkdirSync(join(dir, "tasks"), { recursive: true });
  writeFileSync(join(dir, "suite.yaml"),
    "name: Review holdout\nscopeMode: task\ntasks: [" + Object.keys(tasks).join(", ") + "]\n");
  for (const [id, task] of Object.entries(tasks)) {
    writeFileSync(join(dir, "tasks", id + ".yaml"), "title: " + id + "\nprompt: " + JSON.stringify(task.brief)
      + "\nsuccessCriteria: Identify the final outcome and support each check with the decisive line without adding unsupported blockers.\n");
  }
  const baseline = file("baseline.json"), candidate = file("candidate.json");
  writeFileSync(baseline, caffeine("blueprint", "preview", "--repo", repo, "--json"));
  caffeine("upgrade", "propose", "--stage", "review", "--prompt-file", join(base, "luna/guidance.txt"), "--output", candidate);

  // Caffeine clears the runner environment. Restore only the locations needed by Pi and rg.
  const runner = file("runner");
  const quote = s => "'" + s.replaceAll("'", "'\\''") + "'";
  const path = process.env.PATH.split(":").filter(isAbsolute).join(":");
  const run = [process.execPath, join(base, "luna/session.mjs"), root].map(quote).join(" ");
  writeFileSync(runner, "#!/bin/sh\nexport HOME=" + quote(process.env.HOME) + " PATH=" + quote(path)
    + " PI_SKIP_VERSION_CHECK=1 DO_NOT_TRACK=1 LANG=en_US.UTF-8\nexec " + run + "\n", { mode: 0o700 });
  const args = ["--repo", root, "--suite", suite, "--baseline", baseline, "--candidate", candidate,
    "--runner", runner, "--samples", "4"];
  const plan = JSON.parse(caffeine("benchmark", "preview", ...args, "--json"));
  if (plan.trials !== 32 || plan.autoPromote !== false ||
      plan.baseline !== "6bd571be3e496eb82ec3aeca55431c7794d0d4c21d33840af4b27b782920541e" ||
      plan.candidate !== "ce1e6912d7636c8ea4e768f57592d687cb795f95aa244915da96ee3143adbe20")
    throw Error("Unexpected Blueprint or benchmark settings");
  console.log(JSON.stringify({ model, trials: plan.trials, autoPromote: plan.autoPromote,
    baseline: plan.baseline, candidate: plan.candidate }));
  if (action === "run") {
    const output = file("evidence.json");
    console.log(caffeine("benchmark", "run", ...args, "--output", output).trim());
    const result = spawnSync(cli, ["benchmark", "compare", "--repo", root, "--runner", runner,
      "--evidence", output], { cwd: repo, env, stdio: "inherit" });
    if (result.error) throw result.error;
    process.exitCode = result.status ?? 1;
  }
} finally {
  if (!folder) rmSync(root, { recursive: true, force: true });
}
