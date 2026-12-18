import { expect, test } from "bun:test";
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const cases = {
  silent: "exit 7",
  stderr: "printf fixture >&2; exit 7",
  newline: "printf 'fixture\\n' >&2; exit 7",
  stdout: "exec /usr/bin/head -c 34603008 /dev/zero",
  stderrOverflow: "exec /usr/bin/head -c 34603008 /dev/zero >&2",
  missing: null,
  signal: "kill -TERM $$",
  externalKill: "echo $$ > \"$HOME/kill-pid\"; exec /bin/sleep 30",
  timeout: "exec /bin/sleep 5",
};

type Site = "gh" | "git" | "paseo" | "tracker";

async function runFixture(site: Site, kind: keyof typeof cases, runtime: string) {
  const dir = mkdtempSync(join(tmpdir(), "caffeine-process-parity-"));
  const bin = join(dir, "bin");
  mkdirSync(bin);
  const fake = (name: string, script: string | null) => {
    if (script) writeFileSync(join(bin, name), `#!/bin/sh\n${script}\n`, { mode: 0o700 });
  };
  if (site === "git" || site === "paseo") {
    const jobDir = join(dir, "owner/repo/9");
    const checkout = join(jobDir, "checkout");
    mkdirSync(checkout, { recursive: true });
    const revision = createHash("sha256").update(JSON.stringify(["r", "r", "a"])).digest("hex");
    writeFileSync(join(jobDir, "job.json"), JSON.stringify({
      repo: "owner/repo",
      number: "9",
      revision,
      base: "main",
      baseline: "a".repeat(40),
      branch: "codex/caffeine-issue-9",
    }) + "\n");
    fake("gh", "echo '{\"default_branch\":\"main\"}'");
    if (site === "paseo") {
      fake("git", `if [ "$1" = rev-parse ]; then echo '${realpathSync(checkout)}';
        elif [ "$1" = remote ]; then echo https://github.com/owner/repo.git;
        elif [ "$1" = branch ]; then echo codex/caffeine-issue-9;
        elif [ "$1" = -C ] && [ "$3" = cat-file ]; then echo commit;
        elif [ "$1" = -C ] && [ "$3" = ls-tree ]; then :;
        else echo aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa; fi`);
    }
  }
  fake(site === "tracker" ? "gh" : site, cases[kind]);
  const moduleUrl = import.meta.resolve(
    site === "tracker" ? "@caffeine/messaging/github" : "@caffeine/messaging/paseo-delivery",
  );
  const invoke = site !== "tracker"
    ? `await m.createPaseoDelivery({repo:'owner/repo',stateDir:process.argv[1]}).advance({
        root:'r',issueUrl:'https://github.com/owner/repo/issues/9',request:'r',accepted:'a'})`
    : "await m.githubTracker('owner/repo').find('fixture')";
  const preload = join(import.meta.dirname, "../fixtures/short-timeout.mjs");
  const workerTimeout = kind === "timeout" && site !== "tracker";
  if (workerTimeout) {
    // Delivery starts a separate worker with a restricted environment. Load
    // the timeout fixture in that worker, leaving its entry and stdin intact.
    symlinkSync(runtime, join(bin, "host"));
    symlinkSync(preload, join(bin, "short-timeout.mjs"));
    fake("worker", `export TEST_TIMEOUT_COMMAND=${site} TEST_TIMEOUT_MS=60000
      exec "$HOME/bin/host" --import "$HOME/bin/short-timeout.mjs" "$@"`);
  }
  const code = `import * as m from ${JSON.stringify(moduleUrl)};
    ${workerTimeout ? 'process.execPath = process.argv[1] + "/bin/worker";' : ""}
    try { ${invoke}; console.log('unexpected success'); }
    catch (error) { console.log(error.message); }`;
  try {
    return await new Promise<string>((resolve, reject) => {
      const args = ["--input-type=module", "-e", code, dir];
      const env: NodeJS.ProcessEnv = {
        ...process.env,
        HOME: dir,
        // A runner may have gh, git or paseo on the system PATH.
        PATH: kind === "missing" ? bin : `${bin}:/usr/bin:/bin`,
      };
      if (kind === "timeout" && site === "tracker") {
        args.unshift("--import", preload);
        env.TEST_TIMEOUT_COMMAND = "gh";
        env.TEST_TIMEOUT_MS = "60000";
      }
      const child = spawn(runtime, args, { env });
      let stdout = "";
      let stderr = "";
      const timer = kind === "externalKill" ? setInterval(() => {
        const file = join(dir, "kill-pid");
        if (!existsSync(file)) return;
        clearInterval(timer);
        process.kill(Number(readFileSync(file, "utf8")), "SIGKILL");
      }, 20) : undefined;
      child.stdout.on("data", (chunk) => { stdout += chunk; });
      child.stderr.on("data", (chunk) => { stderr += chunk; });
      child.on("error", reject);
      child.on("close", (status) => {
        if (timer) clearInterval(timer);
        if (status !== 0) reject(new Error(stderr));
        else resolve(stdout);
      });
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("Node and Bun delivery and tracker preserve baseline diagnostics", async () => {
  const kinds = Object.keys(cases) as Array<keyof typeof cases>;
  const node = execFileSync("node", ["-p", "process.execPath"], { encoding: "utf8" }).trim();
  const sites: Site[] = ["gh", "git", "paseo", "tracker"];
  const casesToRun = kinds.flatMap((kind) => sites.filter((site) =>
    kind !== "externalKill" || site === "paseo").flatMap((site) =>
    [node, process.execPath].map((runtime) => ({ kind, site, runtime }))));
  const timeoutCases = casesToRun.filter((item) => item.kind === "timeout");
  const otherCases = casesToRun.filter((item) => item.kind !== "timeout");
  const execute = async ({ kind, site, runtime }: (typeof casesToRun)[number]) => ({
    kind,
    site,
    output: await runFixture(site, kind, runtime),
  });
  const otherResults = [];
  for (let i = 0; i < otherCases.length; i += 8) {
    otherResults.push(...await Promise.all(otherCases.slice(i, i + 8).map(execute)));
  }
  const results = [...otherResults, ...await Promise.all(timeoutCases.map(execute))];
  for (const { kind, site, output } of results) {
    if (site === "tracker") {
      const code = kind === "missing" ? "ENOENT"
        : kind === "stdout" || kind === "stderrOverflow" ? "ERR_CHILD_PROCESS_STDIO_MAXBUFFER"
        : kind === "signal" || kind === "timeout" ? "unknown" : "7";
      expect(output).toBe(`GitHub CLI failed (${code}).\n`);
      continue;
    }
    const command = site === "gh" ? "gh api repos/owner/repo"
      : site === "git" ? "git rev-parse --show-toplevel"
      : "paseo workspace ls --background --json";
    const error = kind === "missing" ? `spawnSync ${site} ENOENT`
      : kind === "stdout" || kind === "stderrOverflow" ? `spawnSync ${site} ENOBUFS`
      : kind === "timeout" ? `spawnSync ${site} ETIMEDOUT`
      : kind === "stderr" || kind === "newline" ? `Command failed: ${command}\nfixture`
      : `Command failed: ${command}`;
    expect(output).toBe(`Delivery worker failed: ${error}\n`);
  }
}, 150000);
