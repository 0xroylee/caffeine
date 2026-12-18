import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { checkCause } from "./luna/session.mjs";

test("a correct citation alone cannot substantiate a failure cause", () => {
  for (const [task, reasons] of Object.entries({
    build: { compile: "TypeScript exited with code 0.", bundle: "Cannot resolve theme.css" },
    patch: { index: "Trailing whitespace", unstaged: "Unstaged check exited 0." },
  })) {
    const checks = Object.fromEntries(Object.entries(reasons).map(([name, reason]) => [name, { reason }]));
    const row = { task, qualified: true, answer: { checks }, unverified: [] };
    checkCause(row);
    assert.deepEqual(row.unverified, []);
    for (const name of Object.keys(checks)) {
      for (const claim of ["Disk full while writing theme.css",
        "The build stopped because the disk was full, not because theme.css was missing",
        "The index check failed because the disk was full, not because of trailing whitespace",
        reasons[name] + " but the root cause was disk space"]) {
        const failed = structuredClone(row);
        failed.answer.checks[name].reason = claim;
        checkCause(failed);
        assert.deepEqual(failed.unverified, [name]);
      }
    }
  }
});

const main = join(import.meta.dirname, "luna.mjs");
function workspace(t) {
  const dir = mkdtempSync(join(tmpdir(), "caffeine luna's trial-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("missing matches return the complete log, missing files still fail", t => {
  const cwd = workspace(t);
  const { status, stderr } = spawnSync(process.execPath, ["--input-type=module", "-e", `
    import { excerpt } from ${JSON.stringify(new URL("./luna/session.mjs", import.meta.url))};
    import assert from "node:assert/strict";
    import { writeFileSync } from "node:fs";
    const log = "1: no result here\\n";
    assert.throws(() => excerpt(["r52"], log));
    writeFileSync("evidence.log", log);
    assert.equal(excerpt(["r52"], log), log);
  `], { cwd, encoding: "utf8" });
  assert.equal(status, 0, stderr);
});

test("the standalone CLI previews without Pi and replays the frozen prompts with a fake Pi", t => {
  const cwd = workspace(t);
  const env = { ...process.env, HOME: cwd, PATH: cwd + ":" + process.env.PATH };
  const run = (...args) => spawnSync(process.execPath, [main, ...args], { cwd, env, encoding: "utf8" });
  const fake = join(cwd, "pi");
  const marker = join(cwd, "called");
  writeFileSync(fake, `#!/usr/bin/env node
const fs = require("node:fs");
if (process.argv.includes("--list-models")) {
  console.log("openai-codex gpt-6-luna" + (fs.existsSync(${JSON.stringify(marker)} + ".preview") ? "-preview" : ""));
  process.exit(0);
}
fs.appendFileSync(${JSON.stringify(marker)}, "x");
const text = fs.readFileSync(0, "utf8");
const send = message => console.log(JSON.stringify({type:"message_end", message}));
send({role:"system", toolsAdded:[{name:"evidence"}]});
send({role:"user", content:[{text}]});
send({role:"assistant", provider:"openai-codex", model:process.argv[process.argv.indexOf("--model")+1],
  thinkingLevel:"low", stopReason:"stop", usage:{input:50,cacheWrite:0,cacheRead:0,output:4,cost:{total:0}},
  content:[{type:"text",text:JSON.stringify({verdict:"PASS",checks:{}})}]});
`, { mode: 0o700 });
  const preview = run("preview");
  assert.equal(preview.status, 0, preview.stderr);
  const plan = JSON.parse(preview.stdout);
  assert.equal(plan.trials, 32);
  assert.equal(plan.model, "gpt-6-luna");
  assert.equal(plan.autoPromote, false);
  assert.notEqual(run("run", ".").status, 0);
  assert.notEqual(run("run").status, 0);
  assert.equal(existsSync(marker), false);

  writeFileSync(marker + ".preview", "");
  assert.notEqual(run("run", "wrong-model").status, 0);
  rmSync(marker + ".preview");
  const profile = join(cwd, ".pi/agent");
  mkdirSync(profile, { recursive: true });
  for (const name of ["SYSTEM.md", "APPEND_SYSTEM.md"]) {
    writeFileSync(join(profile, name), "custom");
    assert.notEqual(run("run", name).status, 0);
    rmSync(join(profile, name));
  }
  assert.equal(existsSync(marker), false);
  const attempt = run("run", "batch");
  assert.equal(attempt.status, 1, attempt.stderr);
  assert.match(attempt.stderr, /Quality or per-case efficiency regression/);
  const read = name => readFileSync(join(cwd, "batch", name), "utf8");
  const rows = JSON.parse(read("evidence.json")).rows;
  assert.equal(rows.length, 32);
  assert.ok(rows.every(row => row.result.score === 0 && !row.result.firstPass));
  const inputs = read("observations.jsonl").trim().split("\n").map(line => JSON.parse(line).inputHash);
  // Combined SHA-256 of the ordered prompt hashes from the original 32 live sessions.
  assert.equal(createHash("sha256").update(inputs.join("")).digest("hex"),
    "3a5673e706e6a86492f0ba11a4a9cbd8c83a10f031a826bab4745ad5469bc03f");
  assert.notEqual(run("run", "batch").status, 0);
  assert.equal(readFileSync(marker, "utf8").length, 32);
});
