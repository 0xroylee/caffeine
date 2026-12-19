import { test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import Ajv2020 from "ajv/dist/2020.js";
import { parse, parseDocument } from "yaml";
import { Effect } from "effect";
import { resolveRoutes } from "@caffeine/core/routes/resolve";
import { canonicalYamlFile, parseYamlDocument, sourceTokens, readFactorySettings, resolveFactoryRoutes } from "@caffeine/core/intake-task/factory-settings";

const here = dirname(fileURLToPath(import.meta.url));
const schemaDir = join(here, "fixtures/open-factory-spec/131a6e0/schemas");
const files = ["common", "factory", "worker", "scorer", "benchmark-suite", "benchmark-task", "component-exports", "import"] as const;
const hashes = [
  "e5cdc4afe10b01338bfb31b0d2f7479155bf660f2011f986f1b62698d7b7d9cb",
  "35a1481c3728e38fe1a992c96e1747617734665de0f481159f31d927e7d6566f",
  "22eedc037b23962d0a9cba5c6f4808b8d9f225da9e639e05b8abc77bfe822739",
  "99743180322765fb29278197bbcdff00376142a76ac8073533a48824a05a42d4",
  "e33fc1e0285d1647b41a851111d38237f71672ab731c2eb51afcabe297db8228",
  "c1b4746c396abc77f00bf6d7065925dfc06b9d8b92fd3576c84de488ecd159c7",
  "6028d673a68baf7b094ebb4093516fd67f7aaad9bdd6fedba7e49a91ed1386f3",
  "fc3f08d0489bc09923f376a92c7d7dca3eaaa4fb6933662c8ef8fe4a6d6f0f63",
];
const schemas = Object.fromEntries(files.map(name => [name, JSON.parse(readFileSync(join(schemaDir, name + ".schema.json"), "utf8"))]));
const ajv = new Ajv2020({allErrors:true, strict:true, strictRequired:false, strictTypes:false});
ajv.addSchema(schemas.common, "common.schema.json");
ajv.addSchema(schemas.import, "import.schema.json");
const validFactory = ajv.compile(schemas.factory);
const validWorker = ajv.compile(schemas.worker);
const factory = 'schemaVersion: "0.2.0"\nname: storefront\nrepositories: [{owner: acme, name: storefront}]\nworkerDefaults: {model: auto}\nx-caffeine: {requiredChecks: [unit-tests]}\n';
const lead = '---\nworkerRole: foreman\n---\n';
const build = '---\nharness: {type: opencode, model: opencode-go/deepseek-v4-pro, reasoningLevel: high}\n---\n';
const id = (n: number) => n.toString(16).padStart(40, "0");
function read(settings: Record<string, string> = {"factory.yaml":factory,"workers/coordinator-long/worker.md":lead,"workers/build/worker.md":build}, modes: Record<string, string> = {}) {
  const entries = new Map<string, string>([[".caffeine", `040000 tree ${id(1)}\t.caffeine`]]);
  const blobs = new Map<string,string>(); let n = 2;
  for (const [name, content] of Object.entries(settings)) {
    const parts = name.split("/");
    for (let i=1;i<parts.length;i++) { const p = ".caffeine/" + parts.slice(0,i).join("/"); entries.set(p, `040000 tree ${id(n++)}\t${p}`); }
    const p = ".caffeine/"+name; const blob=id(n++); entries.set(p, `${modes[name] ?? "100644"} blob ${blob}\t${p}`); blobs.set(blob,content);
  }
  return Effect.runSync(readFactorySettings(Effect.succeed([...entries.values()].join("\0")+"\0"), key => Effect.succeed(blobs.get(key)!)));
}
test("vendored hashes and documented examples match published schemas", () => {
  files.forEach((name,i) => expect(createHash("sha256").update(readFileSync(join(schemaDir, name+".schema.json"))).digest("hex")).toBe(hashes[i]!));
  const doc = readFileSync(join(here,"../../skills/intake-task/references/repo-config.md"),"utf8");
  const examples = [...doc.matchAll(/```(yaml factory|markdown worker)\n([\s\S]*?)```/g)];
  expect(examples.length).toBe(3);
  const factoryDoc = examples[0]![2]!;
  const leadDoc = examples[1]![2]!;
  const buildDoc = examples[2]![2]!;
  expect(validFactory(parse(factoryDoc))).toBe(true);
  for (const content of [leadDoc, buildDoc]) {
    const match = /^---\n([\s\S]*?)\n---\n$/.exec(content);
    expect(match).not.toBeNull();
    expect(validWorker(parse(match![1]!))).toBe(true);
  }
  expect(read({"factory.yaml": factoryDoc, "workers/coordinator-long/worker.md": leadDoc, "workers/build/worker.md": buildDoc})?.routes.build?.provider).toBe("opencode");
  expect(validFactory(parse(factory))).toBe(true); expect(validWorker(parse(build.split("---")[1]!))).toBe(true);
  expect(read()?.routes.build).toEqual({provider:"opencode",model:"opencode-go/deepseek-v4-pro",effort:"high"});
});
test("spec valid but unenforced fields and prompts stop", () => {
  const withSecrets = factory + 'secrets: [token]\n';
  expect(validFactory(parse(withSecrets))).toBe(true);
  expect(() => read({"factory.yaml":withSecrets,"workers/coordinator-long/worker.md":lead})).toThrow("does not act on secrets");
  expect(() => read({"factory.yaml":factory,"workers/coordinator-long/worker.md":lead+"prompt"})).toThrow("worker body");
});
test("spec invalid and Caffeine invalid inputs stop", () => {
  expect(validFactory(parse(factory+"unknown: true\n"))).toBe(false);
  expect(validWorker(parse("model: x\nharness: {type: codex, model: x}\n"))).toBe(false);
  expect(() => read({"factory.yaml":factory+"unknown: true\n","workers/coordinator-long/worker.md":lead})).toThrow("unknown field");
  expect(() => read({"factory.yaml":factory,"workers/coordinator-long/worker.md":lead,"workers/nope/worker.md":build})).toThrow("unknown worker");
  expect(() => read({"factory.yaml":factory,"workers/coordinator-long/worker.md":lead,"workers/build/worker.md":'---\nmodel: x\nharness: {type: codex, model: x}\n---\n'})).toThrow("mutually exclusive");
  expect(() => read({"factory.yaml":factory})).toThrow("missing lead");
  expect(() => read({"factory.yaml":factory,"workers/coordinator-long/worker.md":lead,"workers/build/worker.md":lead})).toThrow("second lead");
  expect(() => read({"factory.yaml":factory+"name: duplicate\n","workers/coordinator-long/worker.md":lead})).toThrow("invalid YAML");
  expect(() => read({"factory.yaml":factory.replace("model: auto", "model: literal"),"workers/coordinator-long/worker.md":lead})).toThrow("literal default");
  expect(() => read({"config.json":"{}"})).toThrow("factory.yaml");
});

test("symlink and non-regular settings files stop", () => {
  const docs = {"factory.yaml":factory,"workers/coordinator-long/worker.md":lead};
  expect(() => read(docs, {"factory.yaml":"120000"})).toThrow("regular file");
  expect(() => read(docs, {"workers/coordinator-long/worker.md":"160000"})).toThrow("regular file");
});
test("all unenforced fields stop at their source", () => {
  for (const key of ["secrets", "mcpServers", "networkPolicy", "cloudProviders", "integrations", "scorerDefaults"]) {
    expect(() => read({"factory.yaml":factory+`${key}: {}\n`,"workers/coordinator-long/worker.md":lead})).toThrow(`does not act on ${key}`);
  }
  for (const key of ["spawnableBy", "runner", "secrets", "mcpServers", "requiredRepos", "networkPolicy"]) {
    expect(() => read({"factory.yaml":factory,"workers/coordinator-long/worker.md":lead,"workers/build/worker.md":`---\n${key}: []\n---\n`})).toThrow(`does not act on ${key}`);
  }
  expect(() => read({"factory.yaml":factory,"workers/coordinator-long/worker.md":lead,"workers/build/worker.md":"---\nharness: {auth: {source: environment}}\n---\n"})).toThrow("does not act on auth");
});
test("unsupported spec paths and malformed role fields stop", () => {
  const valid = {"factory.yaml":factory,"workers/coordinator-long/worker.md":lead};
  for (const path of ["skills", "stages", "automations", "runners", "webhooks"]) {
    expect(() => read({...valid, [`${path}/file`]:"x"})).toThrow("does not act on");
    expect(() => read({[`${path}/file`]:"x"})).toThrow("factory.yaml");
  }
  expect(() => read({...valid, "workers/build/skills/file":"x", "workers/build/worker.md":build})).toThrow("does not act on skills");
  for (const value of ["harness: {}", "harness: {type: codex}", "harness: {type: null, model: foo}", "harness: {reasoningLevel: turbo}", "model: foo", "workerRole: implement", "x-caffeine: {fast: nope}", "x-caffeine: {other: true}", "harness: {reasoningLevel: high, x-caffeine: {}}", 'harness: {type: "foo bar", model: foo}']) {
    expect(() => read({...valid, "workers/build/worker.md":`---\n${value}\n---\n`})).toThrow();
  }
  for (const value of ["{harness: {type: codex, model: x}}", "{model: expensive}", "{model: auto, runner: local}", "{model: auto, secrets: []}", "{model: auto, mcpServers: {}}", "{model: auto, x-caffeine: {}}", "{}", "null"]) {
    expect(() => read({...valid, "factory.yaml": factory.replace("{model: auto}", value)})).toThrow();
  }
  expect(() => read({...valid, "workers/build/worker.md":"not frontmatter"})).toThrow("frontmatter");
  expect(() => read({...valid, "factory.yaml":factory+"---\nname: second\n"})).toThrow("invalid YAML");
  expect(() => read({...valid, "workers/build/worker.md":"---\nworkerRole: foreman\n---\n"})).toThrow("second lead");
});
test("null frontmatter and nested Caffeine namespaces stop", () => {
  const docs = {"factory.yaml":factory,"workers/coordinator-long/worker.md":lead};
  expect(() => read({...docs, "workers/build/worker.md":"---\nnull\n---\n"})).toThrow("expected a mapping");
  expect(() => read({...docs, "factory.yaml":factory+"x-other: {x-caffeine: {}}\n"})).toThrow("x-caffeine is not allowed here");
  const extension = factory+"x-other: {arbitrary: true}\n";
  expect(validFactory(parse(extension))).toBe(true);
  expect(read({...docs, "factory.yaml":extension})?.requiredChecks).toEqual(["unit-tests"]);
});

test("unlisted provider is passed through and attributed to the repo", () => {
  const worker = "---\nharness: {type: gemini, model: g-1}\n---\n";
  expect(validWorker(parse("harness: {type: gemini, model: g-1}\n"))).toBe(true);
  const settings = read({"factory.yaml":factory,"workers/coordinator-long/worker.md":lead,"workers/build/worker.md":worker});
  const resolved = resolveRoutes({repo:{routes:settings!.routes}}).build;
  expect(resolved.route.provider).toBe("gemini");
  expect(resolved.route.model).toBe("g-1");
  expect(resolved.sources.provider).toBe("repo");
  expect(resolved.sources.model).toBe("repo");
});

test("model-only workers inherit their provider while host and brief pairing remains strict", () => {
  const settings = read({"factory.yaml":factory,"workers/coordinator-long/worker.md":"---\nworkerRole: foreman\nharness: {model: claude-custom}\n---\n","workers/build/worker.md":"---\nharness: {model: alternate}\n---\n"});
  expect(validWorker(parse("harness: {model: alternate}\n"))).toBe(true);
  const resolved = resolveFactoryRoutes({ repo: {routes: settings!.routes} });
  expect(resolved.build.route.provider).toBe(resolveRoutes().build.route.provider);
  expect(resolved.build.sources.provider).toBe("default");
  expect(resolved.build.route.model).toBe("alternate");
  expect(resolved.build.sources.model).toBe("repo");
  expect(resolved["coordinator-long"].route.provider).toBe("claude");
  const inherited = resolveFactoryRoutes({host: {build: {provider: "gemini", model: "host"}}, repo: {routes: settings!.routes}});
  expect(inherited.build.route.provider).toBe("gemini");
  expect(inherited.build.sources.provider).toBe("host");
  expect(() => resolveRoutes({host: {build: {model: "alternate"}}})).toThrow();
  expect(() => resolveRoutes({brief: {routes: {build: {model: "alternate"}}}})).toThrow();
  expect(() => read({"factory.yaml":factory,"workers/coordinator-long/worker.md":lead,"workers/build/worker.md":"---\nharness: {type: codex}\n---\n"})).toThrow("set harness.type and harness.model together");
});
test("non-JSON YAML tags and multi-forge repositories stop", () => {
  const valid = {"factory.yaml":factory,"workers/coordinator-long/worker.md":lead};
  const workerSet = "---\n!!set {unexpected: null}\n---\n";
  expect(validWorker(parse("!!set {unexpected: null}\n"))).toBe(true);
  expect(() => read({...valid, "workers/build/worker.md":workerSet})).toThrow("YAML tag");
  for (const tag of ["!!set {entry: null}", "!!omap [{key: value}]", "!!binary SGVsbG8=", "!!timestamp 2020-01-01"]) {
    const text = factory+`x-other: ${tag}\n`;
    expect(validFactory(parse(text))).toBe(true);
    expect(() => read({...valid, "factory.yaml":text})).toThrow("YAML tag");
  }
  const multiple = factory+"codeForges: [github, gitlab]\n";
  expect(validFactory(parse(multiple))).toBe(true);
  expect(() => read({...valid, "factory.yaml":multiple})).toThrow("require codeForge");
  expect(read({...valid, "factory.yaml":multiple.replace("name: storefront}]", "name: storefront, codeForge: github}]")})?.requiredChecks).toEqual(["unit-tests"]);
});
test("repository uniqueness retains nested extension keys", () => {
  const entries = 'repositories: [{owner: acme, name: app, x-other: {nested: {id: 1}}}, {owner: acme, name: app, x-other: {nested: {id: 2}}}]';
  const text = factory.replace("repositories: [{owner: acme, name: storefront}]", entries);
  expect(validFactory(parse(text))).toBe(true);
  expect(read({"factory.yaml":text,"workers/coordinator-long/worker.md":lead})).not.toBeNull();
  const duplicate = text.replace("id: 2", "id: 1");
  expect(validFactory(parse(duplicate))).toBe(false);
  expect(() => read({"factory.yaml":duplicate,"workers/coordinator-long/worker.md":lead})).toThrow("unique");
});

test("scanner and parser receive identical canonical YAML text", () => {
  for (const input of ["x-note: value\n", "x-note: value\r\n", "x-note: value\r", "\uFEFFx-note: value\n"]) {
    const seen: string[] = [];
    const canonical = canonicalYamlFile(input, "fixture.yaml");
    const doc = parseYamlDocument(canonical, "fixture.yaml", (text, path) => { seen.push(text); sourceTokens(text, path); }, (text, options) => { seen.push(text); return parseDocument(text, options); });
    expect(seen).toEqual(["x-note: value\n", "x-note: value\n"]);
    expect(doc.errors).toEqual([]);
  }
});

test("parsed directives are rejected even if token scanning misses them", () => {
  for (const prefix of ["%YAML 1.1\n", "%YAML 1.2\n", "%TAG !e! tag:example.com,2020:\n", "# note\n\uFEFF%YAML 1.1\n"]) {
    expect(() => parseYamlDocument(`${prefix}---\nx-note: value\n`, "fixture.yaml", () => {})).toThrow("directives");
  }
});

test("scorer starters and documented benchmark examples match pinned schemas", () => {
  const validators = ["scorer", "benchmark-suite", "benchmark-task"].map(name => ajv.compile(schemas[name]));
  const doc = readFileSync(join(here, "../../skills/intake-task/references/repo-config.md"), "utf8");
  for (const slug of ["task-compliance", "review-quality"]) {
    const content = readFileSync(join(here, `../../scorers/${slug}/scorer.md`), "utf8");
    expect(validators[0]!(parse(content.split("---")[1]!))).toBe(true);
  }
  for (const [index, label] of [[1, "yaml suite"], [2, "yaml task"]] as const) {
    const content = doc.split(`\`\`\`${label}\n`)[1]!.split("```", 1)[0]!;
    expect(validators[index]!(parse(content))).toBe(true);
  }
});
test("intake ignores scorer and benchmark contents and preserves routes and checks", () => {
  const base = {"factory.yaml":factory,"workers/coordinator-long/worker.md":lead,"workers/build/worker.md":build};
  const before = read(base)!;
  const after = read({...base,"scorers/broken/scorer.md":"not yaml: [","benchmarks/broken/suite.yaml":"not yaml: ["}, {"scorers/broken/scorer.md":"120000"})!;
  expect(after.routes).toEqual(before.routes); expect(after.requiredChecks).toEqual(before.requiredChecks);
  expect(read({"scorers/broken/scorer.md":"bad", "benchmarks/broken/suite.yaml":"bad"})).toBeNull();
  expect(read({...base, "scorers":"bad"}, {"scorers":"120000"})?.routes).toEqual(before.routes);
});

test("flat executable blueprint conforms to the pinned schema and validates committed roles", () => {
  const graph = {
    worker: "coordinator-long", start: { to: "build" }, stages: {
      build: { worker: "build", prompt: "Build", to: "checks", "x-caffeine": { action: "build" } },
      checks: { worker: "coordinator-long", prompt: "Check", to: [{stage:"review",when:"pass"},{stage:"fix",when:"fail"}], "x-caffeine": {action:"checks"} },
      review: { worker: "review", prompt: "Review", to: [{stage:"deliver",when:"pass"},{stage:"fix",when:"fail"},{stage:"review",when:"missing"}], "x-caffeine": {action:"review"} },
      fix: { worker: "build", prompt: "Fix", to: "checks", "x-caffeine": {action:"fix"} },
      deliver: { worker: "coordinator-long", prompt: "Deliver", to: "end", "x-caffeine": {action:"deliver"} },
    },
  };
  const text = factory + "blueprint: " + JSON.stringify(graph) + "\n";
  expect(validFactory(parse(text))).toBe(true);
  const docs = {"factory.yaml":text,"workers/coordinator-long/worker.md":lead,"workers/build/worker.md":build,"workers/review/worker.md":"---\n---\n"};
  expect(read(docs)?.blueprint?.stages.review?.next.missing).toBe("review");
  expect(() => read({...docs, "factory.yaml":text.replace('"worker":"build"', '"worker":"plan"')})).toThrow("unknown worker");
  expect(() => read({...docs, "factory.yaml":factory + "blueprint: {}\n"})).toThrow("blueprint");
});

test("0.2.0 and legacy 0.1 projects resolve identical role settings and checks", () => {
  const legacy = new Ajv2020({strict: false});
  const old = (name: string) => JSON.parse(readFileSync(join(here, "fixtures/open-factory-spec/a2e08ab/schemas", name + ".schema.json"), "utf8"));
  legacy.addSchema(old("common"), "common.schema.json");
  const original = factory.replace('"0.2.0"', '"0.1"');
  expect(legacy.compile(old("factory"))(parse(original))).toBe(true);
  expect(validFactory(parse(original))).toBe(false);
  const load = (text: string) => read({"factory.yaml": text, "workers/coordinator-long/worker.md": lead, "workers/build/worker.md": build});
  expect(load(original)).toEqual(load(factory));
  expect(load(factory.replace("workerDefaults", "agentDefaults"))).toEqual(load(factory));
  expect(() => load(factory + "agentDefaults: {model: auto}\n")).toThrow("mutually exclusive");
  expect(() => load(original.replace("workerDefaults", "agentDefaults"))).toThrow();
  for (const version of ["0.1", '"0.2"', '"0.2.1"', 'null']) {
    expect(() => load(factory.replace('"0.2.0"', version))).toThrow("schemaVersion");
  }
});

test("unresolved components and unenforceable hooks stop intake", () => {
  const docs = {"factory.yaml": factory, "workers/coordinator-long/worker.md": lead};
  for (const line of ["hooks: [{format: custom, path: hooks}]", "extends: common/settings"]) {
    const text = factory + line + "\n";
    expect(validFactory(parse(text))).toBe(true);
    expect(() => read({...docs, "factory.yaml": text})).toThrow("does not act on");
  }
  expect(() => read({...docs, "factory.yaml": factory.replace("model: auto", "model: auto, hooks: []")})).toThrow("hooks");
  for (const line of ["hooks: []", "extends: warp/core/task-worker@1.0.0"]) {
    expect(() => read({...docs, "workers/build/worker.md": "---\n" + line + "\n---\n"})).toThrow("does not act on");
  }
  expect(() => read({...docs, "imports/team.yaml": "source: acme/team"})).toThrow("does not act on imports");
  expect(() => read({...docs, "factory.yaml": factory + "blueprint: {extends: team/review}\n"})).toThrow("extends");
});

test("shipped review exports resolve to complete 0.2.0 graphs with a single foreman", () => {
  const load = (path: string) => readFileSync(join(here, "../..", path), "utf8");
  const manifest = parse(load("warp-factory-component-exports.yaml"));
  expect(ajv.compile(schemas["component-exports"])(manifest)).toBe(true);
  const guide = load("docs/executable-blueprints.md");
  const example = (label: string) => parse(guide.split("```yaml " + label + "\n")[1]!.split("```")[0]!.replace("REVISION", id(1)));
  const selection = example("import");
  expect(ajv.compile(schemas.import)(selection)).toBe(true);
  expect(selection.bundles).toEqual(["reviews"]);
  const consumer = example("consumer");
  expect(validFactory(consumer)).toBe(true);
  const { blueprints, workers } = manifest.bundles.reviews;
  expect(consumer.blueprint.extends).toBe("caffeine/tla-review");
  expect(blueprints).toEqual(["tla-review", "agent-overbuilding-audit"]);
  const foremen = workers.filter((name: string) => {
    const worker = parse(load("workers/" + name + "/worker.md").split("---")[1]!);
    expect(validWorker(worker)).toBe(true);
    return worker.workerRole === "foreman";
  });
  expect(foremen).toEqual(["coordinator-long"]);
  const project = parse(load(".caffeine/factory.yaml"));
  expect(validFactory(project)).toBe(true);
  for (const name of ["coordinator-long", "build", "plan", "review"]) {
    expect(validWorker(parse(load(".caffeine/workers/" + name + "/worker.md").split("---")[1]!))).toBe(true);
  }
  expect(validFactory(parse(load("tests/runtime/workers/qa-factory.yaml")))).toBe(true);
  for (const name of blueprints) {
    const blueprint = parse(load("blueprints/" + name + ".yaml"));
    expect(validFactory({ ...project, blueprint })).toBe(true);
    expect(blueprint.worker).toBe(foremen[0]);
    const reached = new Set<string>([blueprint.start.to]);
    for (const id of reached) {
      if (id === "end") continue;
      const stage = blueprint.stages[id];
      expect(workers).toContain(stage.worker);
      expect(typeof stage.prompt).toBe("string");
      if (typeof stage.to === "string") reached.add(stage.to);
      else for (const edge of stage.to) reached.add(edge.stage);
    }
    expect(reached).toEqual(new Set([...Object.keys(blueprint.stages), "end"]));
    // Review jobs cannot substitute for a guarded delivery graph.
    expect(() => read({
      "factory.yaml": JSON.stringify({ ...project, blueprint }),
      "workers/coordinator-long/worker.md": lead,
      "workers/review/worker.md": "---\n---\n",
    })).toThrow("blueprint");
  }
});
