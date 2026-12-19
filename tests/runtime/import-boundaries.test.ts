import { isBuiltin } from "node:module";
import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const root = fileURLToPath(new URL("../../", import.meta.url));
const roots = new Set(["apps", "packages", "plugins"]);
const transports = new Set(["lark", "slack"]);
function workspace(name: string) {
  if (name === "cli") return "apps/cli";
  return (transports.has(name) ? "plugins/" : "packages/") + name;
}
const graph: Record<string, string[]> = {
  core: [],
  "plugin-contract": ["core"],
  runtimes: ["core", "plugin-contract"],
  delivery: ["core", "runtimes"],
  publication: ["core", "plugin-contract"],
  reporting: ["core", "plugin-contract"],
  messaging: ["core", "delivery", "plugin-contract"],
  cli: ["core", "delivery", "publication"],
  lark: ["core", "messaging", "plugin-contract", "reporting"],
  slack: ["core", "messaging", "plugin-contract"],
};
const workspaceManifests = new Map(
  Object.keys(graph).map((name) => {
    const pkg = JSON.parse(readFileSync(join(root, workspace(name), "package.json"), "utf8"));
    return [name, pkg];
  }),
);
const larkImports = new Set([
  "packages/messaging/src/config",
  "packages/messaging/src/contracts",
  "packages/messaging/src/delivery-queue",
  "packages/messaging/src/flow",
  "packages/messaging/src/github",
  "packages/messaging/src/host-delivery",
  "packages/messaging/src/outbound",
  "packages/messaging/src/paseo-delivery",
  "packages/messaging/src/run-paths",
  "packages/reporting/src/board-blueprint",
  "packages/reporting/src/board-view",
]);
const reportingPackages = new Set(["chalk", "string-width", "lovely-mermaid"]);
const messagingPackages = new Set([
  "@chat-adapter/slack",
  "@chat-adapter/state-memory",
  "@larksuite/channel",
  "@larksuite/vercel-chat-adapter",
  "@vercel/board",
  "chat",
  "postal-mime",
]);
const bindingFiles = [
  "packages/publication/src/github-publication.ts",
  "packages/publication/src/file-publication.ts",
  "plugins/lark/src/bridge.ts",
  "packages/messaging/src/github.ts",
  "packages/messaging/src/linear.ts",
  "plugins/slack/src/slack.ts",
  "packages/reporting/src/plugin.ts",
  "packages/runtimes/src/herdr-runtime.ts",
  "packages/runtimes/src/orca-runtime.ts",
  "packages/runtimes/src/paseo-runtime.ts",
].sort();

function inspect(file: string, source: string, packageDir = root) {
  const syntax = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const [folder = "", sourceArea] = file.split("/");
  const area = roots.has(folder) ? sourceArea : undefined;
  const errors: string[] = [];
  const manifestTypes = new Set<string>();
  const contractNamespaces = new Set<string>();
  const manifestDeclarations: ts.TypeNode[] = [];

  function checkSpecifier(node: ts.Node | undefined, call?: ts.CallExpression) {
    if (!node || !ts.isStringLiteralLike(node)) {
      // The CLI resolves a fixed sibling module and checks the installed runtime manifest.
      if (
        call &&
        !(
          (file === "packages/core/src/shared/lark-views.ts" ||
            file === "apps/cli/src/delivery-main.ts") &&
          call.getText(syntax) === "import(entry.href)"
        )
      )
        errors.push("computed module load");
      return undefined;
    }
    const specifier = node.text.split(/[?#]/, 1)[0]!;
    const local = /^\.{1,2}\//.test(specifier);
    const pkg = specifier
      .split("/")
      .slice(0, specifier.startsWith("@") ? 2 : 1)
      .join("/");
    if (!local && !specifier.startsWith("@caffeine/")) {
      const owner = workspaceManifests.get(area ?? "");
      if (
        (area !== "reporting" && reportingPackages.has(pkg)) ||
        (!transports.has(area ?? "") && messagingPackages.has(pkg)) ||
        (owner &&
          !isBuiltin(specifier) &&
          !owner.dependencies?.[pkg] &&
          !owner.optionalDependencies?.[pkg] &&
          !owner.devDependencies?.[pkg])
      )
        errors.push(node.text);
      return undefined;
    }
    const [, name, ...path] = specifier.split("/");
    const target = local
      ? relative(packageDir, resolve(packageDir, dirname(file), specifier))
          .split(sep)
          .join("/")
          .replace(/\.[cm]?[jt]sx?$/, "")
      : workspace(name!) + "/src/" + (path.join("/") || "index");
    const [dir = "", targetArea] = target.split("/");
    if (!local && targetArea === area) errors.push(node.text);
    if (
      roots.has(dir) &&
      targetArea &&
      targetArea !== area &&
      (local ||
        !area ||
        !graph[area]?.includes(targetArea) ||
        (area === "lark" &&
          ["messaging", "reporting"].includes(targetArea) &&
          !larkImports.has(target) &&
          !(
            file === "plugins/lark/src/board-main.ts" &&
            target === "packages/reporting/src/board-main"
          )))
    )
      errors.push(node.text);
    return target;
  }

  function isManifestLiteral(node: ts.Expression) {
    return ts.isObjectLiteralExpression(ts.isAsExpression(node) ? node.expression : node);
  }

  const requireFactories = new Set<string>();
  const nodeModules = new Set<string>();
  for (const statement of syntax.statements) {
    if (
      !ts.isImportDeclaration(statement) ||
      !ts.isStringLiteral(statement.moduleSpecifier) ||
      !["node:module", "module"].includes(statement.moduleSpecifier.text)
    )
      continue;
    const clause = statement.importClause;
    if (!clause || clause.isTypeOnly) continue;
    if (clause.name) nodeModules.add(clause.name.text);
    const names = clause.namedBindings;
    if (names && ts.isNamespaceImport(names)) nodeModules.add(names.name.text);
    else if (names)
      for (const name of names.elements)
        if (!name.isTypeOnly && (name.propertyName ?? name.name).text === "createRequire")
          requireFactories.add(name.name.text);
  }

  function isCreatedRequire(node: ts.Expression) {
    if (!ts.isCallExpression(node)) return false;
    const callee = node.expression;
    if (ts.isIdentifier(callee)) return requireFactories.has(callee.text);
    return (
      ts.isPropertyAccessExpression(callee) &&
      callee.name.text === "createRequire" &&
      ts.isIdentifier(callee.expression) &&
      nodeModules.has(callee.expression.text)
    );
  }

  const localRequires = new Set(["require"]);
  const calls: ts.CallExpression[] = [];
  function visit(node: ts.Node) {
    if (ts.isImportDeclaration(node)) {
      const target = checkSpecifier(node.moduleSpecifier);
      const names = node.importClause?.namedBindings;
      if (target === "packages/plugin-contract/src/index" && names) {
        if (ts.isNamespaceImport(names)) contractNamespaces.add(names.name.text);
        else
          for (const name of names.elements)
            if ((name.propertyName ?? name.name).text === "PluginManifest")
              manifestTypes.add(name.name.text);
      }
    } else if (ts.isExportDeclaration(node)) {
      checkSpecifier(node.moduleSpecifier);
    } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) {
      checkSpecifier(node.argument.literal);
    } else if (ts.isExternalModuleReference(node)) {
      checkSpecifier(node.expression);
    } else if (ts.isCallExpression(node)) {
      calls.push(node);
    } else if (ts.isSatisfiesExpression(node) && isManifestLiteral(node.expression)) {
      manifestDeclarations.push(node.type);
    } else if (ts.isVariableDeclaration(node) && node.initializer) {
      if (node.type && isManifestLiteral(node.initializer)) manifestDeclarations.push(node.type);
      if (ts.isIdentifier(node.name) && isCreatedRequire(node.initializer))
        localRequires.add(node.name.text);
    }
    ts.forEachChild(node, visit);
  }

  visit(syntax);
  for (const call of calls) {
    const callee = call.expression;
    if (
      callee.kind === ts.SyntaxKind.ImportKeyword ||
      (ts.isIdentifier(callee) && localRequires.has(callee.text)) ||
      isCreatedRequire(callee)
    )
      checkSpecifier(call.arguments[0], call);
  }
  const manifests = manifestDeclarations.filter((type) => {
    if (!ts.isTypeReferenceNode(type)) return false;
    const name = type.typeName;
    if (ts.isIdentifier(name)) return manifestTypes.has(name.text);
    return (
      ts.isIdentifier(name.left) &&
      contractNamespaces.has(name.left.text) &&
      name.right.text === "PluginManifest"
    );
  }).length;
  return { errors, manifests };
}

function inspectPackage(packageDir: string) {
  const files = [
    "{apps,packages,plugins}/*/src/**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}",
    "runtime/workers/*.ts",
  ].flatMap((pattern) => [...new Bun.Glob(pattern).scanSync({ cwd: packageDir })]);
  const violations: string[] = [];
  const bindings: string[] = [];
  for (const file of files) {
    const { errors, manifests } = inspect(
      file,
      readFileSync(join(packageDir, file), "utf8"),
      packageDir,
    );
    violations.push(...errors.map((specifier) => file + " → " + specifier));
    for (let count = 0; count < manifests; count++) bindings.push(file);
  }
  return { violations: violations.sort(), bindings: bindings.sort() };
}

test("workspace manifests declare the permitted dependency graph", () => {
  for (const [name, pkg] of workspaceManifests) {
    expect(pkg.name).toBe("@caffeine/" + name);
    const edges = Object.entries({
      ...pkg.dependencies,
      ...pkg.optionalDependencies,
      ...pkg.devDependencies,
    }).filter(([key]) => key.startsWith("@caffeine/"));
    expect(Object.fromEntries(edges)).toEqual(
      Object.fromEntries(graph[name]!.map((dep) => ["@caffeine/" + dep, "workspace:*"])),
    );
  }
});

test("production source honors optional import boundaries and declares bindings in their public files", () => {
  expect(inspectPackage(root)).toEqual({ violations: [], bindings: bindingFiles });
});

test("workspace imports use package names across boundaries and relative paths inside", () => {
  const file = "plugins/lark/src/fixture.ts";
  expect(
    inspect(file, 'import "./bridge.ts"; import "@caffeine/core/shared/sqlite";').errors,
  ).toEqual([]);
  expect(inspect(file, 'import "@caffeine/lark/bridge";').errors).toEqual([
    "@caffeine/lark/bridge",
  ]);
  const deep = "../../../packages/core/src/shared/sqlite.ts";
  expect(inspect(file, `import "${deep}";`).errors).toEqual([deep]);
});

test("runtime tests import workspace modules through package exports", () => {
  const violations: string[] = [];
  for (const file of new Bun.Glob("tests/runtime/**/*.ts").scanSync({ cwd: root })) {
    const source = readFileSync(join(root, file), "utf8");
    for (const { fileName } of ts.preProcessFile(source, true, true).importedFiles) {
      if (!fileName.startsWith(".")) continue;
      const target = relative(root, resolve(root, dirname(file), fileName));
      if (roots.has(target.split(sep)[0]!)) violations.push(file + " → " + fileName);
    }
  }
  expect(violations).toEqual([]);
});

test("checks paths that re-enter a renamed package and scans shipped worker scripts", () => {
  const parent = mkdtempSync(join(tmpdir(), "caffeine-boundaries-"));
  const packageDir = join(parent, "renamed caffeine");
  const files = {
    "apps/cli/src/job-main.ts":
      'export type { BoardView } from "../../../../renamed caffeine/packages/reporting/src/board-view.ts";',
    "packages/reporting/src/board-view.ts": "export type BoardView = {};",
    "runtime/workers/herdr-submit.ts":
      'export type { BoardView } from "../../packages/reporting/src/board-view.ts";',
    "runtime/workers/compatible.ts": 'import type { DatabaseSync } from "node:sqlite";',
  };
  try {
    for (const [file, content] of Object.entries(files)) {
      const path = join(packageDir, file);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, content);
    }
    expect(inspectPackage(packageDir).violations).toEqual([
      "apps/cli/src/job-main.ts → ../../../../renamed caffeine/packages/reporting/src/board-view.ts",
      "runtime/workers/herdr-submit.ts → ../../packages/reporting/src/board-view.ts",
    ]);
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
});

test("checks Node createRequire calls and permits SQLite loads", () => {
  for (const [setup, loader] of [
    ['import { createRequire } from "node:module";', "createRequire(import.meta.url)"],
    ['import { createRequire as factory } from "node:module";', "factory(import.meta.url)"],
    ['import * as Module from "module";', "Module.createRequire(import.meta.url)"],
    [
      'import { createRequire as factory } from "node:module"; const load = factory(import.meta.url);',
      "load",
    ],
  ]) {
    expect(
      inspect(
        "packages/delivery/src/paseo.ts",
        `${setup} ${loader}("chalk"); ${loader}("node:sqlite");`,
      ).errors,
    ).toEqual(["chalk"]);
    expect(
      inspect(
        "runtime/workers/herdr-submit.ts",
        `${setup} ${loader}("../../plugins/lark/src/views.ts");`,
      ).errors,
    ).toEqual(["../../plugins/lark/src/views.ts"]);
    expect(
      inspect("packages/reporting/src/board-main.ts", `${setup} ${loader}("chalk");`).errors,
    ).toEqual([]);
  }
});

test("rejects value and type edges into optional sources in each forbidden direction", () => {
  for (const [area, targets] of [
    ["cli", ["lark", "slack", "messaging", "reporting"]],
    ["lark", ["slack", "cli"]],
    ["slack", ["lark", "cli", "reporting"]],
    ["messaging", ["lark", "slack", "reporting"]],
    ["reporting", ["lark", "slack", "messaging"]],
  ] as const) {
    for (const target of targets) {
      for (const path of [
        "@caffeine/" + target + "/module",
        "../../../shared/../" + workspace(target) + "/src/module.ts",
      ])
        for (const code of [
          `import { value } from "${path}";`,
          `import type { Value } from "${path}";`,
          `export * from "${path}";`,
          `export type { Value } from "${path}";`,
          `void import(\`${path}\`);`,
          `type Value = import("${path}").Value;`,
          `type Module = typeof import("${path}");`,
          `import module = require("${path}");`,
          `require("${path}");`,
        ])
          expect(inspect(`${workspace(area)}/src/fixture.ts`, code).errors).toEqual([path]);
    }
  }
});

test("allows shared contracts and narrow readers, and rejects other optional loading", () => {
  expect(
    inspect(
      "plugins/lark/src/fixture.ts",
      `
    import type { TicketTracker } from "@caffeine/plugin-contract/integration-types";
    import { createGithubPlugin } from "@caffeine/messaging/github";
    import { loadLocalProgress } from "@caffeine/reporting/board-view";
    import { parseBlueprint } from "@caffeine/reporting/board-blueprint";
  `,
    ).errors,
  ).toEqual([]);
  expect(
    inspect("plugins/lark/src/fixture.ts", 'import "@caffeine/reporting/plugin";').errors,
  ).toEqual(["@caffeine/reporting/plugin"]);
  expect(inspect("packages/core/src/shared/lark-views.ts", "import(entry.href);").errors).toEqual(
    [],
  );
  expect(
    inspect("packages/core/src/shared/lark-views.ts", "import(requestedPath);").errors,
  ).toEqual(["computed module load"]);
  expect(inspect("apps/cli/src/fixture.ts", "import(entry.href);").errors).toEqual([
    "computed module load",
  ]);
  expect(
    inspect(
      "packages/core/src/shared/lark-views.ts",
      'type Module = typeof import("@caffeine/lark/views");',
    ).errors,
  ).toEqual(["@caffeine/lark/views"]);
});

test("keeps optional dependencies and listener implementations inside their areas", () => {
  for (const [area, pkg] of [
    ["core", "chalk"],
    ["runtimes", "string-width"],
    ["cli", "@larksuite/channel"],
    ["reporting", "@vercel/board/backend-local"],
    ["reporting", "@chat-adapter/slack"],
    ["reporting", "chat"],
  ] as const) {
    expect(
      inspect(`${workspace(area)}/src/fixture.ts`, `import type { T } from "${pkg}";`).errors,
    ).toEqual([pkg]);
  }
  for (const file of ["slack", "slack-main", "delivery-worker-main"]) {
    const path = `@caffeine/messaging/${file}`;
    expect(inspect("plugins/lark/src/fixture.ts", `import "${path}";`).errors).toEqual([path]);
  }
});

test("recognizes manifest declarations without counting ordinary contract type usage", () => {
  const file = "apps/cli/src/fixture.ts";
  const contract = 'import type { PluginManifest as Manifest } from "@caffeine/plugin-contract";';
  expect(inspect(file, contract + "type Id = Manifest['id'];").manifests).toBe(0);
  expect(
    inspect(file, contract + "const manifest = {} as const satisfies Manifest;").manifests,
  ).toBe(1);
});
