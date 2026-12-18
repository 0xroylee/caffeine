import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { scenarios } from "./scenarios.ts";
import type { Scenario } from "./scenarios.ts";

const packageRoot = resolve(fileURLToPath(new URL("../../..", import.meta.url)));
const goldens = join(packageRoot, "tests/runtime/parity/goldens");
const tree = "b".repeat(40);
const baseline = "e".repeat(40);

function repoArgs(scenario: Scenario, dir: string, root: string): string[] {
  const repo = join(dir, "repo");
  mkdirSync(repo);
  const env = { ...process.env, GIT_AUTHOR_DATE: "2000-01-01T00:00:00Z",
    GIT_COMMITTER_DATE: "2000-01-01T00:00:00Z" };
  for (const name of ["GIT_DIR", "GIT_WORK_TREE", "GIT_COMMON_DIR", "GIT_INDEX_FILE",
    "GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES"]) {
    delete env[name as keyof typeof env];
  }
  const git = (...args: string[]) => {
    const result = spawnSync("git", ["-C", repo, "-c", "user.name=Fixture", "-c",
      "user.email=fixture@example.invalid", "-c", "commit.gpgsign=false", ...args],
    { env, encoding: "utf8" });
    if (result.status !== 0) throw new Error(result.stderr);
    return result.stdout.trim();
  };
  git("init", "-q", "--template=");
  const kind = scenario.id.slice(5);
  if (kind === "parent-file") writeFileSync(join(repo, ".caffeine"), "file");
  else if (!["defaults", "bad-base"].includes(kind)) {
    mkdirSync(join(repo, ".caffeine"));
    const config = join(repo, ".caffeine/factory.yaml");
    if (kind === "legacy-config") writeFileSync(join(repo, ".caffeine/config.json"), "{}");
    else if (kind === "non-regular") symlinkSync("elsewhere", config);
    else {
      writeFileSync(config, `schemaVersion: "0.1"\nname: fixture\nrepositories: []\nworkerDefaults: {model: auto}\nx-caffeine: {requiredChecks: [unit]}\n${kind === "unknown-field" ? "extra: true\n" : ""}`);
      const lead = join(repo, ".caffeine/workers/coordinator-long");
      mkdirSync(lead, { recursive: true });
      writeFileSync(join(lead, "worker.md"), "---\nworkerRole: foreman\n---\n");
      if (kind === "bad-enum") {
        const build = join(repo, ".caffeine/workers/build");
        mkdirSync(build, {recursive: true});
        writeFileSync(join(build, "worker.md"), "---\nharness: {reasoningLevel: turbo}\n---\n");
      }
    }
  }
  git("add", "-A");
  git("commit", "-qm", "fixture", "--allow-empty");
  const sha = git("rev-parse", "HEAD");
  const task = join(dir, "task.json");
  writeFileSync(task, JSON.stringify({ requiredChecks: ["unit", "docs"],
    models: { build: { effort: kind === "resource-schema" ? "turbo" : "high" } } }));
  const out = kind === "inside" ? join(repo, "pin") : join(dir, "pin");
  const args = ["--repo", repo, "--base", kind === "bad-base" ? "bad" : sha, "--task", task];
  if (["pin", "repin", "conflict", "inside"].includes(kind)) args.push("--out", out);
  if (["repin", "conflict"].includes(kind)) {
    const first = spawnSync(process.execPath, [join(root, scenario.entry), ...args], {
      cwd: dir, encoding: "utf8", env,
    });
    if (first.status !== 0) throw new Error(first.stderr);
    if (kind === "conflict") writeFileSync(task, JSON.stringify({ requiredChecks: ["different"] }));
  }
  return args;
}

function setup(scenario: Scenario, dir: string): void {
  if (scenario.setup !== "gate") return;
  const verdict = scenario.id === "gate-review-fail" ? "NEEDS_CHANGES" : "PASS";
  const reviewTree = scenario.id === "gate-tree-mismatch" ? "d".repeat(40) : tree;
  writeFileSync(join(dir, "review.md"), `Reviewed-tree: ${reviewTree}\nVERDICT: ${verdict}\n`);
  writeFileSync(join(dir, "required.json"), JSON.stringify({
    baseline_commit: baseline,
    required_checks: ["cli.first-row"],
  }));
  if (scenario.id !== "gate-missing") {
    const receipt = [{
      required_check: "cli.first-row",
      baseline_commit: baseline,
      candidate_tree: tree,
      status: scenario.id === "gate-check-fail" ? "FAIL" : "PASS",
    }];
    writeFileSync(join(dir, "receipts.json"), scenario.id === "gate-unreadable" ? "{" : JSON.stringify(receipt));
  }
}

function normalize(text: string, root: string, dir: string): string {
  // Node warning PIDs and generated UUIDs vary; delivery hashes include the random token.
  return text.split(realpathSync(dir)).join("<TMP>").split(dir).join("<TMP>").split(root).join("<ROOT>")
    .replace(/\(node:\d+\)/g, "(node:<PID>)")
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, "<UUID>")
    .replace(/("sha256":")[0-9a-f]{64}("\})/g, "$1<DIGEST>$2");
}

export function execute(
  scenario: Scenario, root: string, record: boolean, bunSource = false,
) {
  const dir = mkdtempSync(join(tmpdir(), "caffeine-parity-"));
  try {
    setup(scenario, dir);
    const path = (process.env.PATH ?? "").split(delimiter)
      .filter(part => part && !existsSync(join(part, "bun"))).join(delimiter);
    const env: NodeJS.ProcessEnv = { ...process.env, HOME: dir, PATH: path, ...scenario.env };
    delete env.LARK_APP_ID;
    delete env.LARK_APP_SECRET;
    delete env.CAFFEINE_LARK_CHAT_ID;
    env.XDG_STATE_HOME = join(dir, "host-state");
    env.CAFFEINE_LARK_STATE = join(dir, "lark-state");
    delete env.CAFFEINE_DELIVERY_STATE;
    let args = scenario.args;
    let entryPath = join(root, scenario.entry);
    if (scenario.setup === "scope-checkout") {
      const bin = join(dir, "bin");
      const checkout = join(dir, "checkout");
      mkdirSync(bin);
      mkdirSync(checkout);
      const output = scenario.id.endsWith("success") ? "printf 'fixture skill instructions\\n'" :
        "exit 7";
      writeFileSync(join(bin, "git"),
        `#!/bin/sh\nprintf 'fixture git warning\\n' >&2\n${output}\n`, { mode: 0o700 });
      env.PATH = `${bin}${delimiter}${path}`;
      if (scenario.id === "scope-checkout-missing-git") {
        rmSync(join(bin, "git"));
        env.PATH = bin;
      }
      if (scenario.id === "scope-checkout-nonzero") {
        writeFileSync(join(bin, "git"), "#!/bin/sh\nexit 7\n", { mode: 0o700 });
      }
      const checkoutFailures: Record<string, string> = {
        "scope-checkout-stdout-enobufs": "/usr/bin/yes x | /usr/bin/head -c 1250000",
        "scope-checkout-stderr-enobufs": "/usr/bin/yes x | /usr/bin/head -c 1250000 >&2",
        "scope-checkout-stderr-no-newline-failure": "printf 'fixture git error' >&2; exit 7",
        "scope-checkout-signal-failure": "kill -TERM $$",
      };
      const checkoutFailure = checkoutFailures[scenario.id];
      if (checkoutFailure) {
        writeFileSync(join(bin, "git"), `#!/bin/sh\n${checkoutFailure}\n`, { mode: 0o700 });
      }
      args = ["planner", "--need", "pstack-prototype", "--checkout", `pstack=${checkout}`];
    }
    if (scenario.setup === "resources") {
      const copy = join(dir, "skill");
      cpSync(join(root, "skills/intake-task"), copy, { recursive: true });
      const policyFile = join(copy, "references/skill-policy.json");
      const policy = JSON.parse(readFileSync(policyFile, "utf8"));
      policy.sources["skill-mono"].files["fixture-skill"] = "skills/fixture-skill/SKILL.md";
      policy.defaults.builder.push("fixture-skill");
      writeFileSync(policyFile, JSON.stringify(policy));
      const schemaFile = join(copy, "references/task-settings.schema.json");
      const schema = JSON.parse(readFileSync(schemaFile, "utf8"));
      schema.$defs.role.properties.effort.enum.push("turbo");
      writeFileSync(schemaFile, JSON.stringify(schema));
      const skillDir = scenario.id.includes("-symlink-") ? join(dir, "linked-skill") : copy;
      if (skillDir !== copy) symlinkSync(copy, skillDir, "dir");
      entryPath = join(skillDir, "scripts", scenario.entry.split("/").at(-1)!);
      if (scenario.id.endsWith("-schema")) {
        args = repoArgs({ ...scenario, id: "repo-resource-schema" }, dir, root);
      }
    }
    if (scenario.setup === "repo") {
      args = repoArgs(scenario, dir, root);
      if (scenario.id === "repo-config-missing-git") {
        const bin = join(dir, "empty-bin");
        mkdirSync(bin);
        env.PATH = bin;
      }
      if (["repo-config-silent-failure", "repo-config-stderr-failure",
        "repo-config-bad-object"].includes(scenario.id)) {
        const bin = join(dir, "failure-bin");
        mkdirSync(bin);
        const script = scenario.id === "repo-config-bad-object"
          ? "[ \"$3\" = rev-parse ] && { printf '%s\\n' \"$2\"; exit 0; }; " +
            "printf 'fatal: bad object\\n' >&2; exit 128"
          : scenario.id === "repo-config-stderr-failure"
            ? "printf 'fixture git error\\n' >&2; exit 7" : "exit 7";
        writeFileSync(join(bin, "git"), `#!/bin/sh\n${script}\n`, { mode: 0o700 });
        env.PATH = `${bin}${delimiter}${path}`;
      }
      const repoFailures: Record<string, string> = {
        "repo-config-stdout-enobufs": "/usr/bin/yes x | /usr/bin/head -c 1250000",
        "repo-config-stderr-enobufs": "/usr/bin/yes x | /usr/bin/head -c 1250000 >&2",
        "repo-config-stderr-no-newline-failure": "printf 'fixture git error' >&2; exit 7",
        "repo-config-signal-failure": "kill -TERM $$",
      };
      const repoFailure = repoFailures[scenario.id];
      if (repoFailure) {
        const bin = join(dir, "failure-bin");
        mkdirSync(bin);
        writeFileSync(join(bin, "git"), `#!/bin/sh\n${repoFailure}\n`, { mode: 0o700 });
        env.PATH = `${bin}${delimiter}${path}`;
      }
    }
    if (scenario.setup === "publish" || scenario.setup === "dispatch") {
      const bin = join(dir, "bin");
      mkdirSync(bin);
      env.PATH = `${bin}${delimiter}${path}`;
      if (scenario.setup === "publish") {
        setup({ ...scenario, setup: "gate" }, dir);
        env.FAKE_GH_DIR = dir;
        env.FAKE_GH_MODE = scenario.id.slice("publish-".length);
        writeFileSync(join(bin, "gh"), `#!/bin/sh\nexec "${process.execPath}" "${join(packageRoot, "tests/runtime/parity/fake-gh.ts")}" "$@"\n`, { mode: 0o700 });
        if (scenario.id === "publish-missing-gh") {
          rmSync(join(bin, "gh"));
          env.PATH = bin;
        }
        if (scenario.id === "publish-enobufs") {
          writeFileSync(join(bin, "gh"), "#!/bin/sh\nexec /usr/bin/head -c 2097152 /dev/zero\n", {
            mode: 0o700,
          });
        }
        const failures: Record<string, string> = {
          "publish-silent-failure": "exit 7",
          "publish-stderr-failure": "printf 'fixture error\\n' >&2; exit 7",
          "publish-stderr-no-newline-failure": "printf 'fixture error' >&2; exit 7",
          "publish-stderr-enobufs": "exec /usr/bin/head -c 2097152 /dev/zero >&2",
          "publish-signal-failure": "kill -TERM $$",
          "publish-timeout": record ? "exec /bin/sleep 65" : "exec /bin/sleep 5",
        };
        const failure = failures[scenario.id];
        if (failure) {
          writeFileSync(join(bin, "gh"), `#!/bin/sh\n${failure}\n`, { mode: 0o700 });
        }
        writeFileSync(join(dir, "body.md"), "Checked the CLI.\n");
        args = ["--repo", "demo/product", "--base", "trunk", "--head", "delivery/17",
          "--sha", "a".repeat(40), "--tree", tree, "--review", "review.md",
          "--required-checks", "required.json", "--receipts", "receipts.json",
          "--title", "Fix #17", "--body-file", "body.md"];
        if (scenario.id === "publish-fork") args.push("--head-repo", "dev/product-fork");
        if (scenario.id === "publish-pending") {
          spawnSync(process.execPath, [join(root, scenario.entry), ...args], { cwd: dir, env });
        }
      } else {
        const fixture = join(packageRoot, "tests/runtime/fixtures/dispatch-paseo.ts");
        writeFileSync(join(bin, "paseo"), `#!/bin/sh\nexec "${process.execPath}" "${fixture}" "$@"\n`, {
          mode: 0o700,
        });
        if (scenario.id === "dispatch-silent-failure" || scenario.id === "dispatch-stderr-failure") {
          const output = scenario.id === "dispatch-stderr-failure" ? "printf 'fixture error\\n' >&2\n" : "";
          writeFileSync(join(bin, "paseo"), `#!/bin/sh\n${output}exit 7\n`, { mode: 0o700 });
        }
        if (scenario.id === "dispatch-signal-failure" ||
          scenario.id === "dispatch-stderr-no-newline-failure") {
          const script = scenario.id === "dispatch-signal-failure" ? "kill -TERM $$" :
            "printf 'fixture error' >&2; exit 7";
          writeFileSync(join(bin, "paseo"), `#!/bin/sh\n${script}\n`, { mode: 0o700 });
        }
        if (scenario.id === "dispatch-missing-binary") {
          rmSync(join(bin, "paseo"));
          env.PATH = bin;
        }
        if (scenario.id.startsWith("dispatch-enobufs-")) {
          const redirect = scenario.id.endsWith("stderr") ? " >&2" : "";
          writeFileSync(join(bin, "paseo"),
            `#!/bin/sh\nexec /usr/bin/head -c 34603008 /dev/zero${redirect}\n`,
            { mode: 0o700 });
        }
        if (scenario.id === "dispatch-timeout") {
          writeFileSync(
            join(bin, "paseo"),
            `#!/bin/sh\n[ "$1" = run ] && exit 7\nexec /bin/sleep ${record ? 35 : 5}\n`,
            { mode: 0o700 },
          );
        }
        env.MOCK_DISPATCH_DIR = dir;
        env.MOCK_OUTCOME = "normal";
        args = ["--repo", "fixture/product", "--issue", "17", "--revision", "v1", "--route",
          "implementation-to-pr", "--workspace", "fixture-workspace", "--model", "fixture-coordinator",
          "--effort", "high", "--state", join(dir, "state"), "--wait-ms", "0"];
        if (scenario.id === "dispatch-concurrent") env.MOCK_OUTCOME = "overlap";
        if (scenario.id !== "dispatch-owner" && scenario.id !== "dispatch-concurrent" &&
          !scenario.id.endsWith("-failure") &&
          !["dispatch-missing-binary", "dispatch-timeout"].includes(scenario.id) &&
          !scenario.id.startsWith("dispatch-enobufs-")) {
          const first = spawnSync(process.execPath, [join(root, scenario.entry), ...args], {
            cwd: dir, env, encoding: "utf8",
          });
          if (first.status !== 0) throw new Error(first.stderr);
          const runId = (JSON.parse(first.stdout) as { runId: string }).runId;
          writeFileSync(join(dir, "brief.md"), "Fix the fixture README.\n");
          const send = [...args, "--assignment", join(dir, "brief.md"), "--verified-run", runId];
          if (scenario.id === "dispatch-send") args = send;
          if (scenario.id === "dispatch-lost-send") { args = send; env.MOCK_OUTCOME = "lost-send"; }
          if (["dispatch-pending", "dispatch-recovery", "dispatch-cached"].includes(scenario.id)) {
            const sent = spawnSync(process.execPath, [join(root, scenario.entry), ...send], {
              cwd: dir, env: { ...env, MOCK_OUTCOME: "lost-hidden" }, encoding: "utf8",
            });
            if (sent.status !== 2) throw new Error(`Unexpected dispatch setup: ${sent.stderr}`);
            args = [...args, "--check-delivery"];
            env.MOCK_OUTCOME = scenario.id === "dispatch-pending" ? "hidden" : "normal";
            if (scenario.id === "dispatch-cached") {
              const recovered = spawnSync(process.execPath, [join(root, scenario.entry), ...args], {
                cwd: dir, env, encoding: "utf8",
              });
              if (recovered.status !== 0) throw new Error(recovered.stderr);
              env.MOCK_OUTCOME = "unavailable";
            }
          }
        }
      }
    }
    if (scenario.setup === "lark") {
      env.LARK_APP_ID = "fixture-app";
      env.LARK_APP_SECRET = "fixture-secret";
      env.CAFFEINE_LARK_CHAT_ID = "fixture-chat";
      if (scenario.id === "lark-reply-null") {
        const hash = createHash("sha256")
          .update(JSON.stringify(["fixture-app", "fixture-chat"])).digest("hex");
        const state = join(dir, "lark-state", hash);
        const snapshot = join(packageRoot, "tests/runtime/parity/lark-reply-state.json");
        if (record) {
          const seed = `
            import { openBridge } from ${JSON.stringify(pathToFileURL(join(root, "lark/bridge.mjs")).href)};
            import { DatabaseSync } from "node:sqlite";
            import { createHash } from "node:crypto";
            import { join } from "node:path";
            const bridge = openBridge({ appId: "fixture-app", appSecret: "fixture-secret",
              chatId: "fixture-chat", stateDir: process.env.CAFFEINE_LARK_STATE });
            const message = await bridge.team.post("requests", { id: "root", text: "request", noSync: true });
            const hash = createHash("sha256").update(JSON.stringify(["fixture-app", "fixture-chat"])).digest("hex");
            const db = new DatabaseSync(join(process.env.CAFFEINE_LARK_STATE, hash, "receipts.sqlite"));
            db.prepare("INSERT INTO threads VALUES (?, ?)").run("ROOT", message.id);
            db.close();
            await bridge.close();`;
          const seeded = spawnSync(process.execPath, ["--input-type=module", "-e", seed], {
            cwd: dir, env, encoding: "utf8",
          });
          if (seeded.status !== 0) throw new Error(seeded.stderr);
          const databases = ["receipts.sqlite", "board/local.db"].map(name => {
            const db = new DatabaseSync(join(state, name));
            const schema = db.prepare("SELECT type, name, sql FROM sqlite_master " +
              "WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' ORDER BY type DESC, name").all();
            const tables = schema.filter(entry => entry.type === "table").map(entry => ({
              name: entry.name,
              rows: db.prepare(`SELECT * FROM "${String(entry.name)}"`).all(),
            }));
            db.close();
            return { name, schema, tables };
          });
          writeFileSync(snapshot, `${JSON.stringify(databases, null, 2)}\n`);
        } else {
          const databases = JSON.parse(readFileSync(snapshot, "utf8")) as Array<{
            name: string;
            schema: Array<{ type: string; sql: string }>;
            tables: Array<{ name: string; rows: Array<Record<string, string | number | null>> }>;
          }>;
          for (const database of databases) {
            const file = join(state, database.name);
            mkdirSync(resolve(file, ".."), { recursive: true });
            const db = new DatabaseSync(file);
            for (const entry of database.schema.filter(entry => entry.type === "table")) db.exec(entry.sql);
            for (const table of database.tables) {
              for (const row of table.rows) {
                const columns = Object.keys(row);
                const names = columns.map(column => `"${column}"`).join(",");
                const placeholders = columns.map(() => "?").join(",");
                db.prepare(`INSERT INTO "${table.name}" (${names}) VALUES (${placeholders})`)
                  .run(...Object.values(row));
              }
            }
            for (const entry of database.schema.filter(entry => entry.type !== "table")) db.exec(entry.sql);
            db.close();
          }
        }
        const preload = join(dir, "preload.mjs");
        writeFileSync(preload, `globalThis.fetch = async (request) => {
          const url = typeof request === "string" ? request : request.url;
          return Response.json(url.includes("tenant_access_token")
            ? { code: 0, tenant_access_token: "fixture-token" } : null);
        };`);
        env.NODE_OPTIONS = `--import=${preload}`;
      }
      if (scenario.id === "lark-list" || scenario.id === "lark-status") {
        env.CAFFEINE_DELIVERY_STATE = join(dir, "delivery-state");
        env.CAFFEINE_GITHUB_REPO = "demo/product";
        const seed = `
          import { openBridge } from ${JSON.stringify(pathToFileURL(join(root, "lark/bridge.mjs")).href)};
          import { DatabaseSync } from "node:sqlite";
          import { createHash } from "node:crypto";
          import { join } from "node:path";
          const stateDir = process.env.CAFFEINE_LARK_STATE;
          const bridge = openBridge({ appId: "fixture-app", appSecret: "fixture-secret",
            chatId: "fixture-chat", stateDir, deliveryStateDir: process.env.CAFFEINE_DELIVERY_STATE,
            deliveryBackend: { repo: "demo/product", advance: () => { throw new Error("unexpected network"); } },
            request: () => { throw new Error("unexpected network"); } });
          await bridge.close();
          const hash = createHash("sha256").update(JSON.stringify(["fixture-app", "fixture-chat"])).digest("hex");
          const db = new DatabaseSync(join(stateDir, hash, "receipts.sqlite"));
          db.prepare("INSERT INTO threads VALUES (?, ?)").run("ROOT", "board-id");
          db.prepare("INSERT INTO github_intake(root,repo,title,request,url) VALUES (?,?,?,?,?)")
            .run("ROOT", "demo/product", "Title", "Request", "https://github.com/demo/product/issues/17");
          db.prepare("INSERT INTO implementation_jobs(root,issue_url,request,accepted,state) VALUES (?,?,?,?,?)")
            .run("ROOT", "https://github.com/demo/product/issues/17", "Request", "Accepted", "queued");
          db.close();`;
        const hash = createHash("sha256").update(JSON.stringify(["fixture-app", "fixture-chat"])).digest("hex");
        const state = join(dir, "lark-state", hash);
        const snapshot = join(packageRoot, "tests/runtime/parity/lark-state.json");
        if (record) {
          const seeded = spawnSync(process.execPath, ["--input-type=module", "-e", seed], {
            cwd: dir, env, encoding: "utf8",
          });
          if (seeded.status !== 0) throw new Error(seeded.stderr);
          const db = new DatabaseSync(join(state, "receipts.sqlite"));
          const tables = db.prepare("SELECT name, sql FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all();
          const rows = tables.map(table => ({ name: table.name, sql: table.sql,
            rows: db.prepare(`SELECT * FROM "${String(table.name)}"`).all() }));
          db.close();
          writeFileSync(snapshot, `${JSON.stringify(rows, null, 2)}\n`);
        } else {
          mkdirSync(state, { recursive: true });
          const db = new DatabaseSync(join(state, "receipts.sqlite"));
          const tables = JSON.parse(readFileSync(snapshot, "utf8")) as Array<{
            name: string; sql: string; rows: Array<Record<string, string | number | null>>;
          }>;
          for (const table of tables) {
            db.exec(table.sql);
            for (const row of table.rows) {
              const columns = Object.keys(row);
              const names = columns.map(column => `"${column}"`).join(",");
              const placeholders = columns.map(() => "?").join(",");
              db.prepare(`INSERT INTO "${table.name}" (${names}) VALUES (${placeholders})`)
                .run(...Object.values(row));
            }
          }
          db.close();
        }
      }
    }
    const concurrent = `
      const { spawn } = require("node:child_process");
      const run = () => new Promise((resolve, reject) => {
        const child = spawn(process.execPath, process.argv.slice(1));
        let stdout = "", stderr = "";
        child.stdout.on("data", chunk => stdout += chunk);
        child.stderr.on("data", chunk => stderr += chunk);
        child.on("error", reject);
        child.on("close", code => resolve({ code, stdout, stderr }));
      });
      Promise.all([run(), run()]).then(results => {
        const values = results.map(result => {
          if (result.code !== 0) throw new Error(result.stderr);
          return JSON.parse(result.stdout);
        });
        if (values[0].runId !== values[1].runId || values[0].token !== values[1].token)
          throw new Error("concurrent handoffs differ");
        values.sort((a, b) => a.action.localeCompare(b.action));
        console.log(JSON.stringify(values));
      }).catch(error => { console.error(error); process.exitCode = 1; });`;
    if (bunSource) {
      const name = scenario.entry.split("/").at(-1)!.replace(".mjs", "-main");
      entryPath = fileURLToPath(import.meta.resolve("@caffeine/cli/" + name));
    }
    const invocation = scenario.id === "dispatch-concurrent"
      ? ["-e", concurrent, join(root, scenario.entry), ...args]
      : [entryPath, ...args];
    if (!record && (scenario.id === "publish-timeout" || scenario.id === "dispatch-timeout")) {
      const publish = scenario.id === "publish-timeout";
      env.TEST_TIMEOUT_COMMAND = publish ? "gh" : "paseo";
      env.TEST_TIMEOUT_MS = publish ? "60000" : "30000";
      invocation.unshift("--import", join(packageRoot, "tests/runtime/fixtures/short-timeout.mjs"));
    }
    const result = spawnSync(process.execPath, invocation, {
      cwd: dir,
      env,
      encoding: "utf8",
      maxBuffer: 8 * 1024 * 1024,
      timeout: record && scenario.id === "publish-timeout" ? 70000 :
        record && scenario.id === "dispatch-timeout" ? 40000 : 10000,
    });
    if (result.error) throw result.error;
    if (["publish-existing", "publish-create", "publish-fork"].includes(scenario.id) && result.status === 0 &&
        !existsSync(join(dir, "host-state/caffeine/reviews/demo/product/pr-17/review.md"))) {
      throw new Error("Verified review copy did not stay in the temporary state directory");
    }
    if (scenario.setup === "dispatch" && result.status === 0 && scenario.id !== "dispatch-concurrent") {
      const response = JSON.parse(result.stdout) as { runId: string; sha256?: string };
      if (response.sha256) {
        const messages = readFileSync(join(dir, `${response.runId}.messages`), "utf8").trim().split("\n");
        const message = JSON.parse(messages[0]!) as { text: string };
        const digest = createHash("sha256").update(message.text).digest("hex");
        if (digest !== response.sha256) throw new Error("Delivery digest does not match the message");
      }
    }
    return {
      stdout: normalize(result.stdout, root, dir),
      exitCode: result.status,
      stderr: normalize(result.stderr, root, dir),
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// Some Node 24 builds omit this runtime notice. Preserve every CLI diagnostic.
const sqliteWarning = "(node:<PID>) ExperimentalWarning: SQLite is an experimental feature and might change at any time\n" +
  "(Use `node --trace-warnings ...` to show where the warning was created)\n";

function stderrComparable(stderr: string): string {
  if (stderr === sqliteWarning) return "";
  if (!/^\s+at /m.test(stderr)) return stderr;
  return stderr.split("\n").filter(line => /^(?:\w*Error): /.test(line)).join("\n");
}

export function main(args: string[]): void {
  const record = args[0] === "--record";
  if (record && !args[1]) throw new Error("--record requires a baseline root");
  // Recording uses the historical, unbundled Node listener as the reference.
  const root = record ? realpathSync(join(resolve(args[1]!), "automation/caffeine")) : packageRoot;
  let failures = 0;
  for (const scenario of scenarios) {
    const entry = record ? scenario.entry.replace(/^runtime\//, "") : scenario.entry;
    const result = execute({ ...scenario, entry }, root, record);
    const path = join(goldens, `${scenario.id}.json`);
    if (record) {
      writeFileSync(path, `${JSON.stringify(result, null, 2)}\n`);
      console.log(`RECORDED ${scenario.id}`);
      continue;
    }
    const expected = JSON.parse(readFileSync(path, "utf8")) as typeof result;
    const pass = result.stdout === expected.stdout && result.exitCode === expected.exitCode &&
      stderrComparable(result.stderr) === stderrComparable(expected.stderr);
    console.log(`${pass ? "PASS" : "FAIL"} ${scenario.id}`);
    if (!pass) {
      failures++;
      console.error(JSON.stringify({ expected, actual: result }, null, 2));
    }
  }
  console.log(`${scenarios.length - failures}/${scenarios.length} passed`);
  if (failures) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main(process.argv.slice(2));
}
