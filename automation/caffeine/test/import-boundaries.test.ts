import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const root = fileURLToPath(new URL("../", import.meta.url));
const optional = new Set(["lark", "plugins", "reporting"]);
const larkImports = new Set([
  "src/plugins/config",
  "src/plugins/contracts",
  "src/plugins/delivery-queue",
  "src/plugins/flow",
  "src/plugins/github",
  "src/plugins/outbound",
  "src/plugins/paseo-delivery",
  "src/plugins/run-paths",
  "src/reporting/board-blueprint",
  "src/reporting/board-view",
]);
const reportingPackages = new Set(["chalk", "string-width"]);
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
  "src/intake-task/open-reviewed-pr.ts",
  "src/lark/bridge.ts",
  "src/plugins/github.ts",
  "src/plugins/linear.ts",
  "src/plugins/slack.ts",
  "src/reporting/plugin.ts",
  "src/workers/herdr-runtime.ts",
  "src/workers/orca-runtime.ts",
  "src/workers/paseo-runtime.ts",
];

function inspect(file: string, source: string, packageDir = root) {
  const syntax = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const [folder, sourceArea] = file.split("/");
  const area = folder === "src" ? sourceArea : undefined;
  const errors: string[] = [];
  const manifestTypes = new Set<string>();
  const contractNamespaces = new Set<string>();
  const manifestDeclarations: ts.TypeNode[] = [];

  function checkSpecifier(node: ts.Node | undefined, call?: ts.CallExpression) {
    if (!node || !ts.isStringLiteralLike(node)) {
      // The CLI resolves a fixed sibling module and checks the installed runtime manifest.
      if (call && !(file === "src/cli/lark.ts" && call.getText(syntax) === "import(entry.href)"))
        errors.push("computed module load");
      return undefined;
    }
    const specifier = node.text.split(/[?#]/, 1)[0]!;
    if (!/^\.{1,2}\//.test(specifier)) {
      const pkg = specifier.split("/").slice(0, specifier.startsWith("@") ? 2 : 1).join("/");
      if (
        (area !== "reporting" && reportingPackages.has(pkg)) ||
        (area !== "lark" && area !== "plugins" && messagingPackages.has(pkg))
      )
        errors.push(node.text);
      return undefined;
    }
    const target = relative(packageDir, resolve(packageDir, dirname(file), specifier))
      .split(sep).join("/")
      .replace(/\.[cm]?[jt]sx?$/, "");
    const [dir, targetArea] = target.split("/");
    if (
      dir === "src" &&
      targetArea &&
      optional.has(targetArea) &&
      targetArea !== area &&
      !(area === "lark" && larkImports.has(target)) &&
      !(file === "src/lark/board-main.ts" && target === "src/reporting/board-main")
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
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier) ||
      !["node:module", "module"].includes(statement.moduleSpecifier.text)) continue;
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
    return ts.isPropertyAccessExpression(callee) && callee.name.text === "createRequire" &&
      ts.isIdentifier(callee.expression) && nodeModules.has(callee.expression.text);
  }

  const localRequires = new Set(["require"]);
  const calls: ts.CallExpression[] = [];
  function visit(node: ts.Node) {
    if (ts.isImportDeclaration(node)) {
      const target = checkSpecifier(node.moduleSpecifier);
      const names = node.importClause?.namedBindings;
      if (target === "src/shared/plugin-contract" && names) {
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
    return ts.isIdentifier(name.left) && contractNamespaces.has(name.left.text) &&
      name.right.text === "PluginManifest";
  }).length;
  return { errors, manifests };
}

function inspectPackage(packageDir: string) {
  const files = ["src/**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}", "workers/*.ts"].flatMap((pattern) =>
    [...new Bun.Glob(pattern).scanSync({ cwd: packageDir })],
  );
  const violations: string[] = [];
  const bindings: string[] = [];
  for (const file of files) {
    const { errors, manifests } = inspect(file, readFileSync(join(packageDir, file), "utf8"), packageDir);
    violations.push(...errors.map((specifier) => file + " → " + specifier));
    for (let count = 0; count < manifests; count++) bindings.push(file);
  }
  return { violations: violations.sort(), bindings: bindings.sort() };
}

test("production source honors optional import boundaries and declares bindings in their public files", () => {
  expect(inspectPackage(root)).toEqual({ violations: [], bindings: bindingFiles });
});

test("checks paths that re-enter a renamed package and scans shipped worker scripts", () => {
  const parent = mkdtempSync(join(tmpdir(), "caffeine-boundaries-"));
  const packageDir = join(parent, "renamed caffeine");
  const files = {
    "src/cli/job-main.ts":
      'export type { BoardView } from "../../../renamed caffeine/src/reporting/board-view.ts";',
    "src/reporting/board-view.ts": "export type BoardView = {};",
    "workers/herdr-submit.ts": 'export type { BoardView } from "../src/reporting/board-view.ts";',
    "workers/compatible.ts": 'import type { DatabaseSync } from "node:sqlite";',
  };
  try {
    for (const [file, content] of Object.entries(files)) {
      const path = join(packageDir, file);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, content);
    }
    expect(inspectPackage(packageDir).violations).toEqual([
      "src/cli/job-main.ts → ../../../renamed caffeine/src/reporting/board-view.ts",
      "workers/herdr-submit.ts → ../src/reporting/board-view.ts",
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
    ['import { createRequire as factory } from "node:module"; const load = factory(import.meta.url);', "load"],
  ]) {
    expect(inspect("src/workflow/paseo.ts", `${setup} ${loader}("chalk"); ${loader}("node:sqlite");`).errors)
      .toEqual(["chalk"]);
    expect(inspect("workers/herdr-submit.ts", `${setup} ${loader}("../src/lark/views.ts");`).errors)
      .toEqual(["../src/lark/views.ts"]);
    expect(inspect("src/reporting/board-main.ts", `${setup} ${loader}("chalk");`).errors)
      .toEqual([]);
  }
});

test("rejects value and type edges into optional sources in each forbidden direction", () => {
  for (const [area, targets] of [
    ["cli", ["lark", "plugins", "reporting"]],
    ["plugins", ["lark", "reporting"]],
    ["reporting", ["lark", "plugins"]],
  ] as const) {
    for (const target of targets) {
      const path = "../shared/../" + target + "/module.ts";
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
        expect(inspect(`src/${area}/fixture.ts`, code).errors).toEqual([path]);
    }
  }
});

test("allows shared contracts and narrow readers, and rejects other optional loading", () => {
  expect(inspect("src/lark/fixture.ts", `
    import type { TicketTracker } from "../shared/integration-types.ts";
    import { createGithubPlugin } from "../plugins/github.ts";
    import { loadLocalProgress } from "../reporting/board-view.ts";
    import { parseBlueprint } from "../reporting/board-blueprint.ts";
  `).errors).toEqual([]);
  expect(inspect("src/lark/fixture.ts", 'import "../reporting/plugin.ts";').errors)
    .toEqual(["../reporting/plugin.ts"]);
  expect(inspect("src/cli/lark.ts", "import(entry.href);").errors).toEqual([]);
  expect(inspect("src/cli/lark.ts", "import(requestedPath);").errors).toEqual(["computed module load"]);
  expect(inspect("src/cli/fixture.ts", "import(entry.href);").errors).toEqual(["computed module load"]);
  expect(inspect("src/cli/lark.ts", 'type Module = typeof import("../lark/views.ts");').errors)
    .toEqual(["../lark/views.ts"]);
});

test("keeps optional dependencies and listener implementations inside their areas", () => {
  for (const [area, pkg] of [
    ["workflow", "chalk"],
    ["workers", "string-width"],
    ["cli", "@larksuite/channel"],
    ["reporting", "@vercel/board/backend-local"],
    ["reporting", "@chat-adapter/slack"],
    ["reporting", "chat"],
  ] as const) {
    expect(inspect(`src/${area}/fixture.ts`, `import type { T } from "${pkg}";`).errors)
      .toEqual([pkg]);
  }
  for (const file of ["slack", "slack-main", "delivery-worker-main"]) {
    const path = `../plugins/${file}.ts`;
    expect(inspect("src/lark/fixture.ts", `import "${path}";`).errors).toEqual([path]);
  }
});

test("recognizes manifest declarations without counting ordinary contract type usage", () => {
  const file = "src/cli/fixture.ts";
  const contract = 'import type { PluginManifest as Manifest } from "../shared/plugin-contract.ts";';
  expect(inspect(file, contract + "type Id = Manifest['id'];").manifests).toBe(0);
  expect(inspect(file, contract + "const manifest = {} as const satisfies Manifest;").manifests)
    .toBe(1);
});
