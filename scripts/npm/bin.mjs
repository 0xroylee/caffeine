#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const release = JSON.parse(
  readFileSync(new URL("./release-manifest.json", import.meta.url), "utf8"),
);
const archive = fileURLToPath(new URL("./caffeine-node-minimal.tar.gz", import.meta.url));
const marker = ".caffeine-npm";
const identity = release.version + " " + release.minimalSha256 + "\n";

function run(command, args) {
  const result = spawnSync(command, args, { stdio: "inherit" });
  if (result.error) throw result.error;
  if (result.signal) process.kill(process.pid, result.signal);
  return result.status ?? 1;
}

function verifyRuntime(directory) {
  const version = readFileSync(join(directory, ".caffeine-version"), "utf8").trim();
  const [revision, profile] = readFileSync(join(directory, ".node-runtime"), "utf8").split("\n");
  if (version !== release.version || revision !== release.sha || profile !== "profile=minimal") {
    throw new Error("The runtime does not match this npm package.");
  }
}

function prepareRuntime(directory) {
  mkdirSync(dirname(directory), { recursive: true });
  try {
    mkdirSync(directory, { mode: 0o700 });
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
    const installed =
      lstatSync(directory).isDirectory() &&
      lstatSync(join(directory, marker), { throwIfNoEntry: false })?.isFile() &&
      readFileSync(join(directory, marker), "utf8") === identity;
    if (!installed) throw new Error(`${directory} already exists. Choose another directory.`);
    verifyRuntime(directory);
    return;
  }

  try {
    const checksum = createHash("sha256").update(readFileSync(archive)).digest("hex");
    if (checksum !== release.minimalSha256)
      throw new Error("The bundled archive checksum is incorrect.");
    if (run("tar", ["-xzf", archive, "--strip-components=1", "-C", directory]) !== 0) {
      throw new Error("Could not extract the Caffeine runtime.");
    }
    verifyRuntime(directory);
    writeFileSync(join(directory, marker), identity, { flag: "wx" });
  } catch (error) {
    rmSync(directory, { recursive: true, force: true });
    throw error;
  }
}

function main(args) {
  if (Number(process.versions.node.split(".")[0]) < 24)
    throw new Error("Node.js 24 or later is required.");
  if (args[0] === "install") {
    const [, target = "all", backup, ...extra] = args;
    if (
      !["codex", "claude", "all"].includes(target) ||
      (backup !== undefined && backup !== "--backup-existing") ||
      extra.length
    ) {
      throw new Error("Usage: install [codex|claude|all] [--backup-existing]");
    }
    const directory = resolve(process.env.CAFFEINE_HOME || join(homedir(), ".caffeine"));
    prepareRuntime(directory);
    return run("sh", [join(directory, "install"), ...args.slice(1)]);
  }

  const cache = process.env.XDG_CACHE_HOME || join(homedir(), ".cache");
  const directory = resolve(
    cache,
    "caffeine",
    "npm",
    release.version + "-" + release.minimalSha256.slice(0, 12),
  );
  prepareRuntime(directory);
  return run("sh", [join(directory, "scripts", "caffeine"), ...args]);
}

try {
  process.exitCode = main(process.argv.slice(2));
} catch (error) {
  console.error("caffeine: " + error.message);
  process.exitCode = 1;
}
