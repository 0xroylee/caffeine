import { expect, test } from "bun:test";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const cases = ["nonzero", "timeout", "missing", "selector", "selector-buffer",
  "selector-stderr-buffer", "selector-timeout", "selector-missing", "selector-signal",
  "selector-stderr-no-newline"] as const;
type Failure = (typeof cases)[number];
const retry = "I couldn’t prepare the brief. Your details were saved. Mention me in this thread and reply “retry” or add more details.";
const expectedState = {
  error: "Pi intake request failed.",
  returned: { state: "sent", sentAt: 10, messageId: "receipt" },
  sent: [{ root: "root", event: "grill-turn-retry", text: retry }],
  turn: { id: "turn", answer: null, decision: null, failed: 1, sent_at: null, receipt: null },
  term: false,
};
const expectedSelector = {
  error: "Command failed: <EXEC> <SELECTOR> intake --need not-an-intake-skill " +
    "--from <PATH> --from <PATH> --from <PATH>\n" +
    "No on-demand rule for not-an-intake-skill on intake.\n",
};

async function observe(kind: Failure, baselineRoot?: string) {
  const dir = mkdtempSync(join(tmpdir(), "caffeine-grill-failure-"));
  const bin = join(dir, "bin");
  mkdirSync(bin);
  const config = join(dir, "settings.json");
  const settings = kind === "selector" ? { skills: ["not-an-intake-skill"] }
    : ["selector-buffer", "selector-stderr-buffer", "selector-timeout", "selector-signal",
      "selector-stderr-no-newline"].includes(kind)
      ? { skills: ["grilling"], skillCheckouts: { mattpocock: dir } } : {};
  writeFileSync(config, JSON.stringify(settings));
  if (kind === "nonzero") {
    writeFileSync(join(bin, "pi"), "#!/bin/sh\nexit 7\n", { mode: 0o700 });
  }
  if (kind === "timeout") {
    const script = `#!/bin/sh\ntrap 'echo term > "${join(dir, "term")}"; exit 9' TERM\n` +
      "while :; do /bin/sleep 1 & wait $!; done\n";
    writeFileSync(join(bin, "pi"), script, { mode: 0o700 });
  }
  if (["selector-buffer", "selector-stderr-buffer", "selector-timeout", "selector-signal",
    "selector-stderr-no-newline"].includes(kind)) {
    const script = kind === "selector-buffer" ? "/usr/bin/yes x | /usr/bin/head -c 300000"
      : kind === "selector-stderr-buffer" ? "/usr/bin/yes x | /usr/bin/head -c 300000 >&2"
      : kind === "selector-signal" ? "kill -TERM $PPID; exit 7"
      : kind === "selector-stderr-no-newline" ? "printf 'fixture error' >&2; exit 7"
      : "exec /bin/sleep 11";
    writeFileSync(join(bin, "git"), `#!/bin/sh\n${script}\n`, { mode: 0o700 });
  }
  const moduleName = (name: string) => baselineRoot
    ? pathToFileURL(join(baselineRoot, "automation/caffeine/lark", name + ".mjs")).href
    : import.meta.resolve("@caffeine/lark/" + name);
  const code = `
    import { DatabaseSync } from 'node:sqlite';
    import { existsSync } from 'node:fs';
    import { createGrill } from ${JSON.stringify(moduleName("grill-model"))};
    import { createGrillFlow } from ${JSON.stringify(moduleName("grill-flow"))};
    import { createIssueFlow } from ${JSON.stringify(moduleName("github"))};
    const normalize = value => value
      .replace(/^spawnSync \\S+ (ENOBUFS|ETIMEDOUT|ENOENT)$/, 'spawnSync <EXEC> $1')
      .replace(/^Command failed: \\S+ \\S+\\/skills\\/intake-task\\/scripts\\/skill-scope.mjs/,
        'Command failed: <EXEC> <SELECTOR>')
      .replace(/--from \\S+/g, '--from <PATH>')
      .replace(/--checkout mattpocock=\\S+/g, '--checkout mattpocock=<PATH>')
      .replace(/ -C \\S+ cat-file blob/g, ' -C <PATH> cat-file blob');
    async function run() {
      let grill;
      try {
        if (${kind === "selector-missing"}) {
          process.execPath = process.argv[2] + '-missing-executable';
        }
        grill = createGrill(process.argv[1], undefined, {piTimeout: 300});
      } catch (error) {
        console.log(JSON.stringify({error: normalize(error.message)}));
        // Natural exit lets the runtime finish writing buffered diagnostics.
        return;
      }
      const db = new DatabaseSync(':memory:');
      const sent = [];
      const send = (root, event, text) => {
        sent.push({root, event, text});
        return {state:'sent',sentAt:10,messageId:'receipt'};
      };
      const issues = createIssueFlow(db, send, undefined, undefined, 'fixture');
      let message;
      const flow = createGrillFlow(db, send, issues, async input => {
        try { return await grill(input); } catch (error) { message = error.message; throw error; }
      });
      flow.begin('root', 'request');
      const returned = await flow.turn('root', 'board', {
        id:'turn',text:'answer',author:{userId:'owner'},raw:{createTime:1}
      }, null);
      const turn = db.prepare('SELECT id,answer,decision,failed,sent_at,receipt ' +
        'FROM grill_turns').get();
      const term = existsSync(process.argv[2]);
      console.log(JSON.stringify({error:message, returned, sent, turn, term}));
      db.close();
    }
    await run();`;
  const runtime = baselineRoot
    ? execFileSync("node", ["-p", "process.execPath"], { encoding: "utf8" }).trim()
    : process.execPath;
  try {
    const result = await new Promise<{ code: number | null; out: string; err: string }>(resolve => {
      const args = ["--input-type=module", "-e", code, config, join(dir, "term")];
      const env: NodeJS.ProcessEnv = { ...process.env, HOME: dir, PATH: bin };
      if (kind === "selector-timeout" && !baselineRoot) {
        args.unshift("--import", join(import.meta.dirname, "../fixtures/short-timeout.mjs"));
        env.TEST_TIMEOUT_COMMAND = runtime;
        env.TEST_TIMEOUT_MS = "10000";
      }
      const child = spawn(runtime, args, { env });
      let out = "", err = "";
      child.stdout.on("data", chunk => { out += chunk; });
      child.stderr.on("data", chunk => { err += chunk; });
      child.on("close", code => resolve({ code, out, err }));
    });
    expect(result.code).toBe(0);
    expect(existsSync(join(dir, "term"))).toBe(false);
    const stderr = result.err.replace(/^\(node:\d+\).*\n/gm, "")
      .replace(/^\(Use `node --trace-warnings.*\n/gm, "");
    const normalizedStderr = stderr.replace(/ -C \S+ cat-file blob/g, " -C <PATH> cat-file blob");
    if (kind === "selector-stderr-buffer") {
      expect(normalizedStderr.length).toBeGreaterThanOrEqual(256 * 1024);
      expect(normalizedStderr.replaceAll("x\n", "")).toBe("");
    } else if (kind === "selector-stderr-no-newline") {
      expect(normalizedStderr).toContain("fixture errorCommand failed: git ");
      expect(normalizedStderr.endsWith("\nfixture error\n")).toBe(true);
    } else if (!baselineRoot && ["nonzero", "timeout", "missing"].includes(kind)) {
      // The host log contains only the fixed failure category and the root and turn IDs.
      expect(normalizedStderr).toBe("Grill turn failed root turn\n");
    } else {
      expect(normalizedStderr).toBe(kind === "selector" ?
        "No on-demand rule for not-an-intake-skill on intake.\n" : "");
    }
    return JSON.parse(result.out);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

for (const kind of cases) {
  test(`grill ${kind} preserves baseline refusal and state`, async () => {
    const expected = kind === "selector" ? expectedSelector
      : kind === "selector-buffer" || kind === "selector-stderr-buffer"
        ? { error: "spawnSync <EXEC> ENOBUFS" }
      : kind === "selector-timeout" ? { error: "spawnSync <EXEC> ETIMEDOUT" }
      : kind === "selector-missing" ? { error: "spawnSync <EXEC> ENOENT" }
      : kind === "selector-signal" ? { error: "Command failed: <EXEC> <SELECTOR> intake " +
        "--need grilling --from <PATH> --from <PATH> --from <PATH> " +
        "--checkout mattpocock=<PATH>" }
      : kind === "selector-stderr-no-newline" ? { error: "Command failed: <EXEC> <SELECTOR> " +
        "intake --need grilling --from <PATH> --from <PATH> --from <PATH> " +
        "--checkout mattpocock=<PATH>\nfixture errorCommand failed: git --no-replace-objects " +
        "-C <PATH> cat-file blob fe3b143d813e0d9f0b22531e4e4c5f239745d643:" +
        "skills/productivity/grilling/SKILL.md\nfixture error\n" } : expectedState;
    expect(await observe(kind)).toEqual(expected);
    if (process.env.CAFFEINE_BASELINE) {
      expect(await observe(kind, process.env.CAFFEINE_BASELINE)).toEqual(expected);
    }
  }, kind === "timeout" ? 100000 : kind === "selector-timeout" ? 30000 : 10000);
}
