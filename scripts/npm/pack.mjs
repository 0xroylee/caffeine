import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  checksums,
  digest,
  manifestFile,
  minimalArchive,
  shaPattern,
  versionPattern,
} from "../release/controller.mjs";

const [, , assets, destination] = process.argv;
if (!assets || !destination || process.argv.length !== 4) {
  throw new Error("Usage: node scripts/npm/pack.mjs RELEASE_ASSET_DIRECTORY OUTPUT_DIRECTORY");
}
const manifestPath = join(assets, manifestFile);
const archive = join(assets, minimalArchive);
const release = JSON.parse(readFileSync(manifestPath, "utf8"));
if (
  release.repo !== "0xroylee/caffeine" ||
  !versionPattern.test(release.version) ||
  !shaPattern.test(release.sha) ||
  digest(readFileSync(archive)) !== release.minimalSha256 ||
  readFileSync(join(assets, "SHA256SUMS"), "utf8") !==
    checksums(release.sha256, release.minimalSha256)
) {
  throw new Error("The minimal archive and checksums must match the Caffeine release manifest.");
}

const output = resolve(destination);
mkdirSync(output, { recursive: true });
const stage = mkdtempSync(join(tmpdir(), "caffeine-npm-pack-"));
try {
  for (const [source, file] of [
    [manifestPath, manifestFile],
    [archive, minimalArchive],
    [join(import.meta.dirname, "bin.mjs"), "bin.mjs"],
    [join(import.meta.dirname, "README.md"), "README.md"],
  ])
    cpSync(source, join(stage, file));

  const pkg = {
    name: "@0xroylee/caffeine",
    version: release.version.slice(1),
    description: "Run the minimal Caffeine runtime or install it for Codex and Claude Code.",
    repository: { type: "git", url: "git+https://github.com/0xroylee/caffeine.git" },
    type: "module",
    bin: { "caffeine-run": "./bin.mjs" },
    files: ["bin.mjs", manifestFile, minimalArchive],
    engines: { node: ">=24" },
    os: ["darwin", "linux"],
    publishConfig: { access: "public", registry: "https://registry.npmjs.org/" },
  };
  writeFileSync(join(stage, "package.json"), JSON.stringify(pkg, null, 2) + "\n");
  execFileSync("npm", ["pack", "--ignore-scripts", "--pack-destination", output], {
    cwd: stage,
    stdio: "inherit",
  });
} finally {
  rmSync(stage, { recursive: true, force: true });
}
