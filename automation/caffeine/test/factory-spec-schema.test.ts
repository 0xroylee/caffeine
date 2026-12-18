import { test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import Ajv2020 from "ajv/dist/2020.js";
import { parse, parseDocument } from "yaml";
import { Effect } from "effect";
import { resolveRoutes } from "../src/routes/resolve.ts";
import { canonicalYamlFile, parseYamlDocument, sourceTokens, readFactorySettings, resolveFactoryRoutes } from "../src/intake-task/factory-settings.ts";

const here = dirname(fileURLToPath(import.meta.url));
const schemaDir = join(here, "fixtures/open-factory-spec/a2e08ab/schemas");
const files = ["common", "factory", "worker", "scorer", "benchmark-suite", "benchmark-task"] as const;
const hashes = ["77ca7b0d4ea893adf5a063f88fcd2f35a5eb89abc5cca7331c205d61db6ea2eb", "836d74e5044362fec82924f6daa0a4f833989e32b9c1155ccd0ada5a6bc9f055", "02e9e1b3ddac777af89c391b5e7acb3e76c97611fd5ea49ef5ddc33855d19a85", "6af7ccd3c90ae26cfc002a3b8e54a2baf9638fca9b944e77eb78a15b6a1ef23a", "ef4b29f21bce74b49e14ec7ce99810e2ac2a72672034926edb502370004748ac", "1f8dc601132dfc98ed430d9947306998ddb8ba9ba062d7cd6c53d5f197fa6bde"];
const schemas = files.map(name => JSON.parse(readFileSync(join(schemaDir, name + ".schema.json"), "utf8")));
const ajv = new Ajv2020({allErrors:true, strict:true, strictRequired:false, strictTypes:false});
ajv.addSchema(schemas[0], "common.schema.json");
const validFactory = ajv.compile(schemas[1]);
const validWorker = ajv.compile(schemas[2]);
const factory = 'schemaVersion: "0.1"\nname: storefront\nrepositories: [{owner: acme, name: storefront}]\nworkerDefaults: {model: auto}\nx-caffeine: {requiredChecks: [unit-tests]}\n';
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
  const doc = readFileSync(join(here,"../skills/intake-task/references/repo-config.md"),"utf8");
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
  for (const path of ["stages", "automations", "runners", "webhooks"]) {
    expect(() => read({...valid, [`${path}/file`]:"x"})).toThrow("does not act on");
    expect(() => read({[`${path}/file`]:"x"})).toThrow("factory.yaml");
  }
  expect(() => read({"skills/file":"x"})).toThrow("factory.yaml");
  expect(() => read({...valid, "workers/build/skills/file":"x", "workers/build/worker.md":build})).toThrow("skill must be a directory");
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

test("skill declarations conform to extension schema and stay outside routes", () => {
  const text = factory.replace("[unit-tests]", "[unit-tests], skills: [shared-skill]");
  const worker = "---\nx-caffeine: {skills: [worker-skill]}\n---\n";
  const docs = {"factory.yaml":text, "workers/coordinator-long/worker.md":lead, "workers/build/worker.md":worker};
  expect(validFactory(parse(text))).toBe(true);
  expect(validWorker(parse(worker.split("---")[1]!))).toBe(true);
  const settings = read(docs)!;
  expect(settings.routes).toEqual({});
  expect(settings.workerSkills?.shared).toEqual(["shared-skill"]);
  expect(settings.workerSkills?.workers.build).toEqual(["worker-skill"]);
  for (const bad of ["null", "shared-skill", "[shared-skill, shared-skill]", "[../escape]", "[42]", "[Bad]"]) {
    expect(() => read({...docs, "factory.yaml":text.replace("[shared-skill]", bad)})).toThrow("x-caffeine.skills");
    expect(() => read({...docs, "workers/build/worker.md":worker.replace("[worker-skill]", bad)})).toThrow("x-caffeine.skills");
  }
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
  const validators = schemas.slice(3).map(schema => ajv.compile(schema));
  const doc = readFileSync(join(here, "../skills/intake-task/references/repo-config.md"), "utf8");
  for (const slug of ["task-compliance", "review-quality"]) {
    const content = readFileSync(join(here, `../scorers/${slug}/scorer.md`), "utf8");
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
