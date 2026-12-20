import { runtimeTools } from "./fixtures/runtime-tools.ts";
import assert from "node:assert/strict";
import { CST, Lexer } from "yaml";
import { execFile, execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const cli = fileURLToPath(
  new URL("../../skills/intake-task/scripts/repo-config.mjs", import.meta.url),
);
const gate = fileURLToPath(
  new URL("../../skills/intake-task/scripts/open-reviewed-pr.mjs", import.meta.url),
);
const runtimes = [process.execPath, "node"];
for (const runtime of runtimes) {
  function fixture(t: import("node:test").TestContext) {
    const dir = mkdtempSync(join(tmpdir(), "caffeine-test-"));
    t.after(() => rmSync(dir, { force: true, recursive: true }));
    const repo = join(dir, "product");
    mkdirSync(repo);
    const git = (...args: string[]) =>
      execFileSync(
        "git",
        [
          "-C",
          repo,
          "-c",
          "user.name=Fixture",
          "-c",
          "user.email=fixture@example.invalid",
          "-c",
          "commit.gpgsign=false",
          "-c",
          "core.hooksPath=/dev/null",
          ...args,
        ],
        { encoding: "utf8" },
      ).trim();
    git("init", "-q", "--template=");
    function commit() {
      git("add", "-A");
      git("commit", "-qm", "Fixture checkpoint", "--allow-empty");
      return git("rev-parse", "HEAD");
    }
    const folder = join(repo, ".caffeine");
    mkdirSync(folder);
    const config = join(folder, "config.json");
    const factory = (checks: string[] = []) => {
      writeFileSync(join(folder, "factory.yaml"), `schemaVersion: "0.1"\nname: fixture\nrepositories: []\nworkerDefaults: {model: auto}\nx-caffeine: {requiredChecks: ${JSON.stringify(checks)}}\n`);
      const lead = join(folder, "workers/coordinator-long");
      mkdirSync(lead, {recursive: true});
      writeFileSync(join(lead, "worker.md"), "---\nworkerRole: foreman\n---\n");
    };
    const task = join(dir, "task.json");
    const out = join(dir, "required-checks.json");
    const json = (path: string, data: unknown) => writeFileSync(path, JSON.stringify(data));
    json(task, { requiredChecks: [] });
    const args = (base: string) => [
      cli,
      "--repo",
      folder,
      "--base",
      base,
      "--task",
      task,
      "--out",
      out,
    ];
    const run = (...args: string[]) => spawnSync(runtime, args, { encoding: "utf8" });
    return { dir, repo, git, commit, folder, config, task, out, json, args, run, factory };
  }

  test("pre-rename settings retain their checks and ambiguous roots stop intake", (t) => {
    const f = fixture(t);
    f.factory(["legacy-test"]);
    const file = join(f.folder, "factory.yaml");
    const original = readFileSync(file, "utf8").replace("x-caffeine:", "x-coffee-bean:");
    writeFileSync(file, original);
    renameSync(f.folder, join(f.repo, ".coffee-bean"));
    const preview = () => f.run(cli, "--repo", f.repo, "--base", f.commit(), "--task", f.task);
    const result = preview();
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout).required_checks, ["legacy-test"]);
    mkdirSync(f.folder);
    f.factory();
    assert.match(preview().stderr, /only one project settings directory/);
    rmSync(join(f.repo, ".coffee-bean"), { recursive: true });
    writeFileSync(file, original + "x-caffeine: {}\n");
    assert.match(preview().stderr, /duplicate mapping key/);
  });

  test("runtime and route checks honor --repo under a foreign Git hook", {timeout:30000}, (t) => {
    const caller = fixture(t);
    caller.commit();
    const target = fixture(t);
    target.factory();
    const file = join(target.folder, "factory.yaml");
    writeFileSync(file, readFileSync(file, "utf8").replace("requiredChecks:", "runtime: herdr, requiredChecks:"));
    target.commit();
    const env = {
      ...process.env,
      GIT_DIR: join(caller.repo, ".git"),
      GIT_WORK_TREE: caller.repo,
      XDG_CONFIG_HOME: join(target.dir, "config"),
    };
    const pin = join(target.dir, "routes.json");
    const attempts = [
      [join(dirname(cli), "../../../runtime/workers/runtime.mjs"), "check"],
      [join(dirname(cli), "routes.mjs"), "ls"],
      [join(dirname(cli), "routes.mjs"), "pin", "--out", pin],
    ].map((args) => spawnSync(runtime, [...args, "--repo", target.folder], { env, encoding: "utf8" }));
    assert.deepEqual(attempts.map(r => r.status), [0, 1, 1]);
    assert.match(attempts[0]!.stdout, /herdr supports same-repository PR delivery/);
    for (const result of attempts.slice(1)) assert.match(result.stderr, /PR delivery requires Paseo/);
    assert.equal(existsSync(pin), false);
  });

  test("runtime selection uses the confirmed baseline and pins an explicit task override", {timeout: 30000}, t => {
    const f = fixture(t);
    f.factory();
    const path = join(f.folder, "factory.yaml");
    const original = readFileSync(path, "utf8");
    const configure = (name: string) =>
      writeFileSync(path, original.replace("requiredChecks:", "runtime: " + name + ", requiredChecks:"));
    const tools = join(f.dir, "bin");
    runtimeTools(tools, ["paseo"]);
    f.commit();
    const check = [join(dirname(cli), "../../../runtime/workers/runtime.mjs"), "check", "--repo", f.repo, "--task", f.task];
    const env = { ...process.env, HOME: f.dir, XDG_CONFIG_HOME: join(f.dir, "config"),
      PATH: `${tools}:${process.env.PATH}` };
    const checkRuntime = (...args: string[]) => spawnSync(runtime, [...check, ...args], { env, encoding: "utf8" });
    const installed = checkRuntime("--json");
    assert.equal(installed.status, 0, installed.stdout + installed.stderr);
    assert.equal(JSON.parse(installed.stdout).runtime, "paseo");

    configure("herdr");
    const base = f.commit();
    configure("paseo");
    const routes = join(f.dir, "routes.json");
    const commands = [
      f.args(base),
      [join(dirname(cli), "routes.mjs"), "pin", "--repo", f.repo, "--base", base, "--task", f.task, "--out", routes],
    ];
    const capability = checkRuntime("--base", base);
    assert.equal(capability.status, 0);
    assert.match(capability.stdout, /herdr supports same-repository PR delivery/);
    for (const args of commands) {
      const refused = f.run(...args);
      assert.notEqual(refused.status, 0);
      assert.match(refused.stderr, /PR delivery requires Paseo/);
      assert.equal(existsSync(args.at(-1)!), false);
    }
    f.json(f.task, {requiredChecks: [], runtime: "paseo"});
    assert.equal(checkRuntime().status, 0);
    for (const args of commands) {
      const first = f.run(...args);
      assert.equal(first.status, 0, first.stderr);
      assert.equal(JSON.parse(first.stdout).runtime, "paseo");
      assert.equal(f.run(...args).stdout, first.stdout);
    }
    for (const runtime of ["orca", "unknown", null]) {
      f.json(f.task, {requiredChecks: [], runtime});
      for (const args of commands) {
        assert.notEqual(f.run(...args).status, 0);
        assert.equal(JSON.parse(readFileSync(args.at(-1)!, "utf8")).runtime, "paseo");
      }
    }
    f.json(f.task, {requiredChecks: []});
    assert.equal(JSON.parse(f.run(...f.args(f.commit()).slice(0,-2)).stdout).runtime, "paseo");
  });

  test("review scopes merge by ID, preserve disabled selections and protect correctness", {
    timeout: 30000,
  }, (t) => {
    const f = fixture(t);
    const scope = { id: "compat", when: "API", focus: "callers", mode: "advisory" };
    const overrides = [{id:"correctness",focus:"Check saved runs"},{id:"architecture",mode:"required"}];
    f.json(f.task,{requiredChecks:[],reviewScopes:overrides});
    const auto = f.run(...f.args(f.commit()).slice(0,-2));
    assert.equal(auto.status,0,auto.stderr);
    assert.deepEqual(JSON.parse(auto.stdout).review_scopes,[{...overrides[0],mode:"required"},overrides[1]]);
    f.json(f.task,{requiredChecks:[]});
    f.factory();
    const file = join(f.folder, "factory.yaml");
    const factory = readFileSync(file, "utf8").split("x-caffeine:")[0]!;
    for (const bad of [[scope,scope], [{...scope,mode:"disabled"}], [{...scope,id:"correctness"}], [{...scope,when:""}], [{...scope,bogus:1}]]) {
      writeFileSync(file, factory + "x-caffeine: " + JSON.stringify({reviewScopes:bad}));
      assert.equal(f.run(...f.args(f.commit())).status,1);
    }
    writeFileSync(file, factory + "x-caffeine: " + JSON.stringify({reviewScopes:[scope]}));
    const base = f.commit();
    const preview = f.args(base).slice(0, -2);
    f.json(f.task, {
      requiredChecks: [],
      reviewScopes: [
        { id: "compat", mode: "required" },
        { id: "style", mode: "disabled" },
        { ...scope, id: "ui" },
      ],
    });
    const saved = f.run(...preview);
    assert.equal(saved.status, 0, saved.stderr);
    assert.deepEqual(JSON.parse(saved.stdout).review_scopes, [
      { ...scope, mode: "required" },
      { id: "style", mode: "disabled" },
      { ...scope, id: "ui" },
    ]);
    for (const reviewScopes of [
      [{ id: "correctness", mode: "disabled" }],
      [{ ...scope, id: "correctness" }],
      [scope, scope],
      [{ id: "new" }],
      [{ ...scope, mode: "optional" }],
    ]) {
      f.json(f.task, { requiredChecks: [], reviewScopes });
      assert.equal(f.run(...preview).status, 1);
    }
  });

  const yamlCases: Record<string, string> = {
    "int/string collapse": '1: a\n"1": b',
    "bool/string collapse": 'true: a\n"true": b',
    "null keys": 'null: a\n~: b',
    "complex key": '? [a]\n: b',
    "merge key": '<<: {a: b}',
    "value anchors": 'a: &v x\nb: *v',
  };
  for (const [name, block] of Object.entries(yamlCases)) {
    test(`rejects ${name} in factory and worker YAML`, { timeout: 30000 }, (t) => {
      const f = fixture(t);
      f.factory();
      const factoryPath = join(f.folder, "factory.yaml");
      const factory = readFileSync(factoryPath, "utf8");
      const nested = block.split("\n").map(line => `  ${line}\n`).join("");
      writeFileSync(factoryPath, `${factory}x-test:\n${nested}`);
      let result = f.run(...f.args(f.commit()));
      assert.notEqual(result.status, 0, result.stdout);
      assert.match(result.stderr, /\.caffeine\/factory\.yaml/);
      writeFileSync(factoryPath, factory);
      const dir = join(f.folder, "workers/build");
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "worker.md"), `---\nx-test:\n${nested}---\n`);
      result = f.run(...f.args(f.commit()));
      assert.notEqual(result.status, 0, result.stdout);
      assert.match(result.stderr, /\.caffeine\/workers\/build\/worker\.md/);
    });
  }

  test("YAML allowlist matrix in factory and worker", { timeout: 180000 }, (t) => {
    const f = fixture(t);
    f.factory();
    const factoryPath = join(f.folder, "factory.yaml");
    const factoryBase = readFileSync(factoryPath, "utf8");
    const dir = join(f.folder, "workers/build");
    mkdirSync(dir, { recursive: true });
    const workerPath = join(dir, "worker.md");
    type Case = { name: string; source: string; ok: boolean; prefix?: string; suffix?: string; crlf?: boolean; bareCR?: boolean; bom?: boolean; doubleBom?: boolean; effective?: boolean };
    const cases: Case[] = [];
    const add = (name: string, source: string, ok = false, extra: Partial<Case> = {}) => cases.push({ name, source, ok, ...extra });
    for (const [tag, value] of Object.entries({ "!!str": "value", "!!int": "1", "!!map": "{a: b}", "!!seq": "[a]", "!!set": "{a: null}", "!!omap": "[{a: b}]", "!!pairs": "[{a: b}]", "!!binary": "QQ==", "!!timestamp": "2001-01-01", "!!null": "null", "!custom": "value", "!<tag:yaml.org,2002:str>": "value", "!": "value" })) add(`tag ${tag}`, `${tag} ${value}`);
    add("TAG shorthand", "!e!str value", false, { prefix: "%TAG !e! tag:yaml.org,2002:\n---\n" });
    for (const [name, source] of Object.entries({ "scalar anchor": "&v value", "map anchor": "&v {a: b}", "seq anchor": "&v [a]", "key anchor": "{&v a: b}", "value alias": "[&v value, *v]", "key alias": "{&v a: b, *v : c}", "seq alias": "[&v x, [*v]]", "int key": "{1: a}", "float key": "{1.2: a}", "bool key": "{true: a}", "null key": "{null: a}", "tilde key": "{~: a}", "timestamp key": "{2001-01-01: a}", "complex seq key": "{? [a]: b}", "complex map key": "{? {a: 1}: b}", "merge key": "{<<: {a: b}}", "duplicate literal": "{a: b, a: c}", "duplicate mixed": '{a: b, "a": c}', "duplicate alias": "{&v a: b, *v : c}", "infinity": ".inf", "nan": ".nan", "C1 pairs alias": "!!pairs [{item: {&k x: first, *k : second}}]", "C1 pairs collision": '!!pairs [{item: {1: first, "1": second}}]', "C1 pairs anchor": "!!pairs [{some: &flag value}]" })) add(name, source);
    for (const version of ["1.1", "1.2"]) add(`YAML ${version}`, "value", false, { prefix: `%YAML ${version}\n---\n` });
    for (const directive of ["%YAML 1.1", "%YAML 1.2", "%TAG !e! tag:example.com,2020:"]) add(`BOM directive ${directive}`, "value", false, { prefix: `# note\n\uFEFF${directive}\n--- # document start\n` });
    for (const source of ["!<> hello", "!<> {a: b}", "!<> [a, b]", "a\uFEFFb", "|\n  a\uFEFFb", ">\n  a\uFEFFb", "value # a\uFEFFb"]) add(`hidden ${source}`, source);
    add("second BOM", "value", false, { prefix: "# note\n\uFEFF", bom: true });
    add("quoted BOM single", "'a\uFEFFb'", true);
    add("quoted BOM double", '"a\uFEFFb"', true);
    for (const separator of ["\u2028", "\u2029"]) add(`separator ${separator}`, `"a${separator}%YAML 1.1"`, true);
    for (const directive of ["%YAML 1.1", "%YAML 1.2", "%TAG !e! tag:example.com,2020:"]) add(`bare CR ${directive}`, "value", false, { prefix: `# note\n${directive}\n--- # document start\n`, bareCR: true });
    add("bare CR hidden tag", "# note\n  !<> value", false, { bareCR: true });
    add("two leading BOMs", "value", false, { doubleBom: true });
    add("unindented flow sequence end", "[\n  a\n]");
    add("unindented flow map end", "{\n  a: b\n}");
    add("indented flow end", "[\n  a\n  ]", true);
    add("flow own line", "\n  [a,\n  b]", true);
    add("nested flow", "\n  nested: [\n    a\n    ]", true);
    add("one line flow", "{a: [b, c]}", true);
    add("multiline explicit flow key", "{? a\n  b : c}", true);
    add("CRLF directive comment", "value # %YAML 1.1", true, { crlf: true });
    add("bare CR effective settings", "value", false, { prefix: "# note\n%YAML 1.1\n--- # document start\n", bareCR: true, effective: true });
    add("bare CR ordinary", "value", true, { bareCR: true });
    add("multiple documents", "value", false, { suffix: "---\nx: y\n" });
    for (const n of [0, 1, 8, 11, 12, 27, 127, 128, 129, 130, 131, 132, 0xfffe, 0xffff]) add(n === 0 ? "C2 raw NUL" : n === 1 ? "C2 raw SOH" : `control ${n.toString(16)}`, `"a${String.fromCodePoint(n)}b"`);
    for (const [name, source] of Object.entries({ plain: "hello", single: "'hello'", double: '"hello"', literal: "|\n  hello\n", folded: ">\n  hello\n", flow: "{a: [b, {c: d}]}", block: "\n  a:\n    - b\n    - c: d", "quoted keys": "{'a': b, \"c\": d}", comments: "value # comment", "NUL escape": '"\\0"', "hex escape": '"\\x41"', tab: '"a\tb"', unicode: '"é 中文 😀"', numbers: "[1, 1.2, true, false, null]" })) add(name, source, true);
    add("CRLF", "value", true, { crlf: true });
    add("BOM", "value", true, { bom: true });
    add("document marker", "value", true, { prefix: "---\n" });
    add("effective required checks", "value", false, { prefix: "# note\n\uFEFF%YAML 1.1\n--- # document start\n", effective: true });
    for (const item of cases) for (const location of ["factory", "worker"] as const) {
      const line = `x-note: ${item.source}\n`;
      let content = location === "factory" ? `${item.prefix ?? ""}${factoryBase}${line}${item.suffix ?? ""}` : `---\n${item.name === "document marker" ? "" : item.prefix ?? ""}${line}${item.suffix ?? ""}---\n`;
      if (item.effective) content = location === "factory" ? `${item.prefix}${factoryBase.replace("requiredChecks: []", "requiredChecks: [0o10]")}` : `---\n${item.prefix}x-caffeine: {fast: yes}\n---\n`;
      if (item.crlf) content = content.replace(/\n/g, "\r\n");
      if (item.bareCR) content = content.replace(/\n/g, "\r");
      if (item.doubleBom) content = `\uFEFF\uFEFF${content}`;
      if (item.bom) content = `\uFEFF${content}`;
      writeFileSync(factoryPath, location === "factory" ? content : factoryBase);
      writeFileSync(workerPath, location === "worker" ? content : "---\n---\n");
      rmSync(f.out, { force: true });
      const result = f.run(...f.args(f.commit()));
      if (item.ok) assert.equal(result.status, 0, `${runtime} ${location} ${item.name}: ${result.stderr}`);
      else {
        assert.notEqual(result.status, 0, `${runtime} ${location} ${item.name}: accepted`);
        assert.ok(result.stderr.includes(location === "factory" ? ".caffeine/factory.yaml" : ".caffeine/workers/build/worker.md"), `${item.name}: ${result.stderr}`);
      }
    }
    const fenceCases: { name: string; content: string; ok: boolean }[] = [];
    for (const [name, character] of Object.entries({ LS: "\u2028", PS: "\u2029", NEL: "\u0085", BOM: "\uFEFF" })) {
      fenceCases.push({ name: `${name} false fence`, content: `---\nx-caffeine: {fast: true}\n# note${character}---\n`, ok: false });
      fenceCases.push({ name: `${name} quoted fence`, content: `---\nx-note: "a${character}---\n  b"\n---\n`, ok: true });
      fenceCases.push({ name: `${name} body`, content: `---\n---\n${character}`, ok: false });
    }
    writeFileSync(factoryPath, factoryBase);
    for (const item of fenceCases) {
      writeFileSync(workerPath, item.content);
      rmSync(f.out, { force: true });
      const result = f.run(...f.args(f.commit()));
      if (item.ok) assert.equal(result.status, 0, `${runtime} ${item.name}: ${result.stderr}`);
      else {
        assert.notEqual(result.status, 0, `${runtime} ${item.name}: accepted`);
        assert.match(result.stderr, /\.caffeine\/workers\/build\/worker\.md/);
      }
    }
    t.diagnostic(`${fenceCases.length} worker fence cases`);
    t.diagnostic(`${cases.length} cases x 2 locations; empty worker frontmatter used in factory cases`);
  });

  test("composed Unicode escapes in effective settings", { timeout: 120000 }, (t) => {
    const f = fixture(t);
    f.factory();
    const factoryPath = join(f.folder, "factory.yaml");
    const factoryBase = readFileSync(factoryPath, "utf8").replace("x-caffeine: {requiredChecks: []}\n", "");
    const workerDir = join(f.folder, "workers/build");
    mkdirSync(workerDir, { recursive: true });
    const workerPath = join(workerDir, "worker.md");
    const routes = fileURLToPath(new URL("../../skills/intake-task/scripts/routes.mjs", import.meta.url));
    const cases = [
      { name: "high", source: '"a\\uD800b"', ok: false },
      { name: "low", source: '"a\\uDC00b"', ok: false },
      { name: "reversed", source: '"a\\uDC00\\uD800b"', ok: false },
      { name: "eight digit", source: '"a\\U0000D800b"', ok: false },
      { name: "key", source: '"x-\\uD800": 1', ok: false, key: true },
      { name: "paired", source: '"a\\uD83D\\uDE00b"', ok: true, value: "a😀b" },
      { name: "supplementary", source: '"a\\U0001F600b"', ok: true, value: "a😀b" },
      { name: "nul", source: '"\\0"', ok: true, value: "\0" },
      { name: "hex", source: '"\\x41"', ok: true, value: "A" },
      { name: "replacement", source: '"\\uFFFD"', ok: true, value: "�" },
      { name: "raw", source: '"a😀b"', ok: true, value: "a😀b" },
      { name: "escaped LF with empty line", source: '"a\\\n\n b"', ok: false },
      { name: "escaped LF with two empty lines", source: '"a\\\n\n\n b"', ok: false },
      { name: "escaped CRLF with empty line", source: '"a\\\r\n\r\n b"', ok: false },
      { name: "escaped LF", source: '"a\\\n b"', ok: false },
      { name: "escaped backslash and fold", source: '"a\\\\\n b"', ok: true, value: "a\\ b" },
      { name: "ordinary fold", source: '"a\n b"', ok: true, value: "a b" },
      { name: "fold with empty line", source: '"a\n\n b"', ok: true, value: "a\nb" },
    ];
    for (const item of cases) for (const location of ["factory", "worker"] as const) {
      const factoryLine = item.key ? `${item.source}\n` : `x-caffeine: {requiredChecks: [${item.source}]}\n`;
      const workerLine = item.key ? `${item.source}\n` : `harness: {model: ${item.source}}\n`;
      writeFileSync(factoryPath, factoryBase + (location === "factory" ? factoryLine : ""));
      writeFileSync(workerPath, `---\n${location === "worker" ? workerLine : ""}---\n`);
      const base = f.commit();
      rmSync(f.out, { force: true });
      const pin = f.run(...f.args(base));
      const route = f.run(routes, "ls", "--repo", f.repo, "--base", base, "--json");
      const label = `${runtime} ${location} ${item.name}`;
      if (!item.ok) {
        const path = location === "factory" ? ".caffeine/factory.yaml" : ".caffeine/workers/build/worker.md";
        for (const result of [pin, route]) {
          assert.notEqual(result.status, 0, `${label} was accepted`);
          assert.ok(result.stderr.includes(path), `${label}: ${result.stderr}`);
          assert.equal(result.stdout.trim(), "", `${label} produced output`);
        }
        assert.throws(() => readFileSync(f.out), `${label} produced a pin`);
      } else {
        assert.equal(pin.status, 0, `${label}: ${pin.stderr}`);
        assert.equal(route.status, 0, `${label}: ${route.stderr}`);
        const pinData = JSON.parse(readFileSync(f.out, "utf8"));
        const routeData = JSON.parse(route.stdout).build;
        assert.deepEqual(pinData.required_checks, location === "factory" ? [item.value] : [], label);
        if (location === "worker") {
          assert.equal(routeData.route.model, item.value, label);
          assert.equal(routeData.sources.model, "repo", label);
        } else assert.notEqual(routeData.sources.model, "repo", label);
      }
    }
    t.diagnostic(`${cases.length} cases x 2 locations; 9 refused and 9 accepted per location`);
  });

  test("false worker fence cannot override the host route", { timeout: 30000 }, (t) => {
    const f = fixture(t);
    f.factory();
    const configDir = join(f.dir, "config/caffeine");
    mkdirSync(configDir, { recursive: true });
    writeFileSync(join(configDir, "routes.json"), JSON.stringify({ schemaVersion: 1, roles: { build: { fast: false } } }));
    const workerDir = join(f.folder, "workers/build");
    mkdirSync(workerDir, { recursive: true });
    const workerPath = join(workerDir, "worker.md");
    const routes = fileURLToPath(new URL("../../skills/intake-task/scripts/routes.mjs", import.meta.url));
    const runRoutes = (base: string) => spawnSync(runtime, [routes, "ls", "--repo", f.repo, "--base", base, "--json"], { encoding: "utf8", env: { ...process.env, XDG_CONFIG_HOME: join(f.dir, "config") } });
    writeFileSync(workerPath, "---\n---\n");
    const control = runRoutes(f.commit());
    assert.equal(control.status, 0, control.stderr);
    assert.equal(JSON.parse(control.stdout).build.route.fast, false);
    for (const separator of ["\u2028", "\u2029"]) {
      writeFileSync(workerPath, `---\nx-caffeine: {fast: true}\n# note${separator}---\n`);
      const result = runRoutes(f.commit());
      assert.notEqual(result.status, 0, result.stdout);
      assert.match(result.stderr, /\.caffeine\/workers\/build\/worker\.md/);
    }
  });

  test("lexer token kinds have reader verdicts", { timeout: 120000 }, (t) => {
    const f = fixture(t);
    f.factory();
    const path = join(f.folder, "factory.yaml");
    const base = readFileSync(path, "utf8");
    const examples: [string | null, string, boolean][] = [
      ["byte-order-mark", "\uFEFF", true], ["doc-mode", "", true], ["flow-error-end", "x-note: [a\nx-b: b\n", false],
      ["scalar", "x-note: value\n", true], ["doc-start", "---\n", true], ["doc-end", "...\n", true],
      ["newline", "\n", true], ["seq-item-ind", "x-note:\n  - a\n", true], ["explicit-key-ind", "? x-note\n: value\n", true],
      ["map-value-ind", "x-note: value\n", true], ["flow-map-start", "x-note: {a: b}\n", true], ["flow-map-end", "x-note: {a: b}\n", true],
      ["flow-seq-start", "x-note: [a, b]\n", true], ["flow-seq-end", "x-note: [a, b]\n", true], ["comma", "x-note: [a, b]\n", true],
      ["space", "x-note: value\n", true], ["comment", "# note\n", true], ["directive-line", "%YAML 1.2\n---\n", false],
      ["alias", "x-note: *a\n", false], ["anchor", "x-note: &a value\n", false], ["tag", "x-note: !<> value\n", false],
      ["single-quoted-scalar", "x-note: 'value'\n", true], ["double-quoted-scalar", 'x-note: "value"\n', true],
      ["block-scalar-header", "x-note: |\n  value\n", true], [null, "x-note: value\n", true],
    ];
    for (const [kind, example, ok] of examples) {
      const source = kind === "doc-end" ? base + example : ["byte-order-mark", "doc-start", "directive-line"].includes(kind ?? "") ? example + base : base + example;
      assert.ok([...new Lexer().lex(source)].some(token => CST.tokenType(token) === kind), `lexer did not emit ${kind}`);
      writeFileSync(path, source);
      rmSync(f.out, { force: true });
      const result = f.run(...f.args(f.commit()));
      assert.equal(result.status === 0, ok, `${runtime} ${kind}: ${result.stderr}`);
      t.diagnostic(`${kind ?? "null"} → ${JSON.stringify(example)} → ${ok ? "accept" : "refuse"}`);
    }
  });

  const sourceCases: Record<string, string> = {
    "pairs alias": 'x-note: !!pairs [{item: {&k x: first, *k : second}}]',
    "pairs collision": 'x-note: !!pairs [{item: {1: first, "1": second}}]',
    "pairs anchor": 'x-note: !!pairs [{some: &flag value}]',
    "string tag": 'x-note: !!str value',
    "custom tag": 'x-note: !foo value',
    "raw NUL": 'x-note: "a\x00b"',
    "raw SOH": 'x-note: "a\x01b"',
  };
  for (const [name, line] of Object.entries(sourceCases)) {
    for (const location of ["factory", "worker"]) {
      test(`rejects ${name} in ${location}`, { timeout: 30000 }, (t) => {
        const f = fixture(t);
        f.factory();
        const path = location === "factory" ? join(f.folder, "factory.yaml") : join(f.folder, "workers/build/worker.md");
        if (location === "factory") {
          writeFileSync(path, `${readFileSync(path, "utf8")}${line}\n`);
        } else {
          mkdirSync(join(f.folder, "workers/build"), { recursive: true });
          writeFileSync(path, `---\n${line}\n---\n`);
        }
        const result = f.run(...f.args(f.commit()));
        assert.notEqual(result.status, 0, result.stdout);
        assert.ok(result.stderr.includes(location === "factory" ? ".caffeine/factory.yaml" : ".caffeine/workers/build/worker.md"), result.stderr);
      });
    }
  }

  test("accepts escaped NUL in both settings files", { timeout: 30000 }, (t) => {
    const f = fixture(t);
    f.factory();
    const path = join(f.folder, "factory.yaml");
    writeFileSync(path, `${readFileSync(path, "utf8")}x-note: "a\\0b"\n`);
    const dir = join(f.folder, "workers/build");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "worker.md"), '---\nx-note: "a\\0b"\n---\n');
    const result = f.run(...f.args(f.commit()));
    assert.equal(result.status, 0, result.stderr);
  });

  test("rejects raw control in worker body", { timeout: 30000 }, (t) => {
    const f = fixture(t);
    f.factory();
    const dir = join(f.folder, "workers/build");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "worker.md"), "---\n---\n\x00");
    const result = f.run(...f.args(f.commit()));
    assert.notEqual(result.status, 0, result.stdout);
    assert.match(result.stderr, /invalid YAML source character/);
  });

  test("rejects alias key in factory required checks", { timeout: 30000 }, (t) => {
    const f = fixture(t);
    f.factory();
    const path = join(f.folder, "factory.yaml");
    writeFileSync(path, readFileSync(path, "utf8").replace("x-caffeine: {requiredChecks: []}", "x-caffeine:\n  &checks requiredChecks: [unit-tests]\n  *checks : []"));
    const result = f.run(...f.args(f.commit()));
    assert.notEqual(result.status, 0, result.stdout);
    assert.match(result.stderr, /\.caffeine\/factory\.yaml.*(?:checks|requiredChecks)/s);
    assert.match(result.stderr, /anchor/);
  });

  test("rejects alias key in worker harness model", { timeout: 30000 }, (t) => {
    const f = fixture(t);
    f.factory();
    const dir = join(f.folder, "workers/build");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "worker.md"), "---\nharness:\n  &model model: first\n  *model : second\n---\n");
    const result = f.run(...f.args(f.commit()));
    assert.notEqual(result.status, 0, result.stdout);
    assert.match(result.stderr, /\.caffeine\/workers\/build\/worker\.md.*model/s);
    assert.match(result.stderr, /anchor/);
  });

  test("accepts quoted string keys in worker frontmatter", { timeout: 30000 }, (t) => {
    const f = fixture(t);
    f.factory();
    const dir = join(f.folder, "workers/build");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "worker.md"), '---\n{"harness": {"model": "example"}, \'x-note\': {"value": true}}\n---\n');
    const result = f.run(...f.args(f.commit()));
    assert.equal(result.status, 0, result.stderr);
    assert.equal(JSON.parse(result.stdout).schemaVersion, 2);
  });

  test("rejects mixed-style duplicate string keys", { timeout: 30000 }, (t) => {
    const f = fixture(t);
    f.factory();
    const dir = join(f.folder, "workers/build");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "worker.md"), '---\nharness: {model: first}\n"harness": {model: second}\n---\n');
    const result = f.run(...f.args(f.commit()));
    assert.notEqual(result.status, 0, result.stdout);
    assert.match(result.stderr, /\.caffeine\/workers\/build\/worker\.md.*(?:harness|Map keys)/s);
  });

  test("a repo without settings can explicitly confirm zero checks", { timeout: 30000 }, (t) => {
    const f = fixture(t);
    const base = f.commit();
    const result = f.run(...f.args(base));
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), {
      schemaVersion: 1,
      baseline_commit: base,
      config_blob: null,
      required_checks: [],
      models: {},
    });
    assert.equal(result.stdout, readFileSync(f.out, "utf8"));
  });

  test(
    "pin merges role fields and required checks, and survives a config change and retry",
    { timeout: 30000 },
    async (t) => {
      const f = fixture(t);
      f.factory(["unit (linux)", "cli"]);
      const base = f.commit();
      f.json(f.task, { requiredChecks: ["cli", "docs"], models: { build: { effort: "high" } } });
      f.factory(["different"]);
      const [a, b] = await Promise.all(
        [0, 1].map(() => promisify(execFile)(runtime, f.args(base))),
      );
      assert.equal(a!.stdout, b!.stdout);
      const newer = f.commit();
      assert.equal(f.run(...f.args(base)).stdout, a!.stdout);
      const conflict = f.run(...f.args(newer));
      assert.equal(conflict.status, 1);
      assert.match(conflict.stderr, /already pinned/);
      assert.deepEqual(JSON.parse(readFileSync(f.out, "utf8")), {
        schemaVersion: 2,
        baseline_commit: base,
        settings_tree: f.git("rev-parse", base + ":.caffeine"),
        required_checks: ["unit (linux)", "cli", "docs"],
        models: {
          build: { effort: "high" },
        },
      });
    },
  );

  test(
    "malformed, unsupported and unconfirmed settings fail before any pin",
    { timeout: 30000 },
    (t) => {
      const f = fixture(t);
      for (const config of [
        "{",
        "{}",
        '{"schemaVersion":2}',
        '{"schemaVersion":1,"steps":[]}',
        '{"schemaVersion":1,"models":{"review":{"effort":"turbo"}}}',
        '{"schemaVersion":1,"models":{"build":{"permissions":"all"}}}',
        '{"schemaVersion":1,"models":{"__proto__":{}}}',
        '{"schemaVersion":1,"requiredChecks":[" a"]}',
        '{"schemaVersion":1,"requiredChecks":["unit","unit"]}',
      ]) {
        writeFileSync(f.config, config);
        assert.equal(f.run(...f.args(f.commit())).status, 1, config);
      }
      unlinkSync(f.config);
      f.factory();
      const base = f.commit();
      f.json(f.task, {});
      assert.match(f.run(...f.args(base)).stderr, /Missing task.requiredChecks/);
      assert.throws(() => readFileSync(f.out), { code: "ENOENT" });
    },
  );

  test(
    "config and snapshot paths respect the product checkout boundary",
    { timeout: 30000 },
    (t) => {
      const f = fixture(t);
      symlinkSync(f.task, f.config);
      assert.match(f.run(...f.args(f.commit())).stderr, /regular file/);
      unlinkSync(f.config);
      const base = f.commit();
      const inside = f.args(base);
      inside[inside.length - 1] = join(f.repo, "receipt");
      assert.match(f.run(...inside).stderr, /outside/);
      symlinkSync(f.task, f.out);
      assert.equal(f.run(...f.args(base)).status, 1);
      assert.deepEqual(JSON.parse(readFileSync(f.task, "utf8")), { requiredChecks: [] });
    },
  );

  test("settings tree covers a changed ignored file", { timeout: 30000 }, (t) => {
    const f = fixture(t);
    f.factory();
    const first = f.commit();
    const preview = (base: string) => {
      const args = f.args(base).slice(0, -2);
      const result = f.run(...args);
      assert.equal(result.status, 0, result.stderr);
      return JSON.parse(result.stdout);
    };
    const before = preview(first);
    writeFileSync(join(f.folder, "README.md"), "notes\n");
    const second = f.commit();
    const after = preview(second);
    assert.notEqual(before.settings_tree, after.settings_tree);
    assert.equal(before.settings_tree, f.git("rev-parse", first + ":.caffeine"));
    assert.equal(after.settings_tree, f.git("rev-parse", second + ":.caffeine"));
  });

  test("newlines and tabs in ignored paths keep pins valid", { timeout: 30000 }, (t) => {
    const f = fixture(t);
    writeFileSync(join(f.folder, "notes\narchive.md"), "one\n");
    writeFileSync(join(f.folder, "notes\tarchive.md"), "two\n");
    const plain = f.commit();
    const preview = (base: string) => {
      const result = f.run(...f.args(base).slice(0, -2));
      assert.equal(result.status, 0, result.stderr);
      return JSON.parse(result.stdout);
    };
    const expected = { schemaVersion: 1, baseline_commit: plain, config_blob: null, required_checks: [], models: {} };
    assert.deepEqual(preview(plain), expected);
    assert.equal(f.run(...f.args(plain).slice(0, -2)).stdout, JSON.stringify(expected, null, 2) + "\n");
    f.factory();
    const configured = f.commit();
    assert.equal(preview(configured).settings_tree, f.git("rev-parse", configured + ":.caffeine"));
    writeFileSync(join(f.folder, "notes\narchive.md"), "changed\n");
    const changed = f.commit();
    assert.notEqual(preview(configured).settings_tree, preview(changed).settings_tree);
  });
  test("newline in an unknown worker folder is still rejected", { timeout: 30000 }, (t) => {
    const f = fixture(t); f.factory();
    mkdirSync(join(f.folder, "workers", "bad\nname"));
    writeFileSync(join(f.folder, "workers", "bad\nname", "worker.md"), "---\n---\n");
    const result = f.run(...f.args(f.commit()));
    assert.equal(result.status, 1);
    assert.match(result.stderr, /unknown worker/);
  });

  test("rejects invalid UTF-8 from the baseline Git blob", { timeout: 30000 }, (t) => {
    const f = fixture(t);
    f.factory();
    writeFileSync(join(f.folder, "factory.yaml"), Buffer.from([0xff]));
    const result = f.run(...f.args(f.commit()));
    assert.equal(result.status, 1);
    assert.match(result.stderr, /^\.caffeine\/factory\.yaml:/);
  });

  test("publication gates on repo and task checks from the same frozen candidate", {
    timeout: 30000,
  }, (t) => {
    const f = fixture(t);
    f.factory(["unit"]);
    const base = f.commit();
    f.json(f.task, { requiredChecks: ["docs"], reviewScopes: [] });
    assert.equal(f.run(...f.args(base)).status, 0);
    const tree = f.git("write-tree");
    const review = join(f.dir, "review.txt");
    const receipts = join(f.dir, "receipts.json");
    const plan = join(f.dir, "review-plan.json");
    f.json(plan, {
      checkpoint: "final",
      round: 1,
      baseline_commit: base,
      tree,
      implementerRunId: "builder",
      assignments: [
        {
          reviewerRunId: "r1",
          attempt: "first",
          mode: "required",
          scopes: [{ id: "correctness", focus: "integration" }],
        },
      ],
    });
    f.json(review, {
      first:
        "Review-assignment: final 1 r1 required\nReview-attempt: first\nReview-scopes: correctness\nReviewed-tree: " +
        tree +
        "\nVERDICT: PASS\n",
    });
    const receipt = (id: string, status: string) => ({
      required_check: id,
      baseline_commit: base,
      candidate_tree: tree,
      status,
    });
    const docs = receipt("docs", "PASS");
    for (const [results, status, verdict] of [
      [[docs], 2, "INSUFFICIENT_EVIDENCE"],
      [[docs, { ...receipt("unit", "PASS"), candidate_tree: base }], 2, "INSUFFICIENT_EVIDENCE"],
      [[docs, receipt("unit", "FAIL")], 1, "NEEDS_CHANGES"],
      [[docs, receipt("unit", "PASS")], 0, "PASS"],
    ]) {
      f.json(receipts, results);
      const result = f.run(
        gate,
        "--check-only",
        "--tree",
        tree,
        "--review",
        review,
        "--review-plan",
        plan,
        "--required-checks",
        f.out,
        "--receipts",
        receipts,
      );
      assert.equal(result.status, status, result.stderr);
      assert.equal(JSON.parse(result.stdout).verdict, verdict);
    }
  });
}
