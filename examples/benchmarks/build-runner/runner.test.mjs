import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { hiddenPaths, outcome, parseJunit } from './score.mjs';
import { mergedHidden, prepare, runHidden, scoringProfile, taskRefs } from './cases.mjs';
import { codexArgs, runBuilder } from './builder.mjs';

const here = import.meta.dirname, node = process.execPath;
export function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'runner-test-')), repo = join(root, 'repo'), suite = join(root, 'suite'), out = join(root, 'out'), fake = join(root, 'fake');
  mkdirSync(repo); mkdirSync(fake); mkdirSync(join(suite, '.coffee-bean/benchmarks/demo/tasks'), { recursive: true });
  const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.invalid', GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.invalid' };
  const git = (...args) => execFileSync('/usr/bin/git', args, { cwd: repo, env, encoding: 'utf8' }).trim();
  git('init', '-q'); writeFileSync(join(repo, 'value.mjs'), 'export const value = 0;\n');
  mkdirSync(join(repo, 'test')); writeFileSync(join(repo, 'test/helper.mjs'), "export { value as actual } from '../value.mjs'; export const allowed = true;\n");
  writeFileSync(join(repo, 'test/data.json'), '{"allow":false}\n');
  writeFileSync(join(repo, 'policy.spec.mjs'), "export { value as check } from './value.mjs';\n");
  writeFileSync(join(repo, 'guard-build.mjs'), "import { readFileSync } from 'node:fs'; if (readFileSync('test/hidden.test.mjs', 'utf8').includes('merged-only-sentinel')) process.exit(1);\n");
  writeFileSync(join(repo, 'test/hidden.test.mjs'), "import { test } from 'node:test'; test('original-test', () => {});\n");
  git('add', '.'); git('commit', '-qm', 'start'); const start = git('rev-parse', 'HEAD');
  writeFileSync(join(repo, 'test/hidden.test.mjs'), "import { test } from 'node:test'; import assert from 'node:assert/strict'; import { value } from '../value.mjs'; import { allowed } from './helper.mjs'; test('already-green', () => assert.equal(allowed, true)); test('hidden-magic-name', () => { assert.equal(allowed, true); assert.equal(value, 1); });\n");
  writeFileSync(join(repo, 'value.mjs'), 'export const value = 1;\n'); git('add', '.'); git('commit', '-qm', 'fix'); const merged = git('rev-parse', 'HEAD');
  writeFileSync(join(repo, 'test/hidden.test.mjs'), "import { test } from 'node:test'; import assert from 'node:assert/strict'; import { value } from '../value.mjs'; test('hidden-magic-name', () => assert.equal(value, 1));\n// harmless change\n");
  git('add', '.'); git('commit', '-qm', 'test update'); const later = git('rev-parse', 'HEAD');
  const tasks = join(suite, '.coffee-bean/benchmarks/demo/tasks');
  writeFileSync(join(tasks, 'valid.yaml'), `title: Valid\nprompt: fix\nsuccessCriteria: works\nstartingRepoRefs:\n  - "github.com:owner/repo@${start}"\nx-coffee-bean:\n  mergedCommit: "${merged}"\n`);
  writeFileSync(join(tasks, 'passing.yaml'), `startingRepoRefs:\n  - "github.com:owner/repo@${merged}"\nx-coffee-bean:\n  mergedCommit: "${merged}"\n`);
  writeFileSync(join(tasks, 'already-passes.yaml'), `startingRepoRefs:\n  - "github.com:owner/repo@${merged}"\nx-coffee-bean:\n  mergedCommit: "${later}"\n`);
  const layout = join(root, 'layout.json'); writeFileSync(layout, JSON.stringify({ cwd: '.', setup: [], build: [], test: [node, '--test', '--test-reporter=junit', '--test-reporter-destination={xml}', '{files}'], exclude: [] }));
  copyFileSync(join(here, 'test/fake-codex.mjs'), join(fake, 'fake-codex.mjs')); chmodSync(join(fake, 'fake-codex.mjs'), 0o755);
  writeFileSync(join(fake, 'behavior.json'), '{}');
  const setup = spawnSync(node, [join(here, 'setup.mjs'), '--suite-repo', suite, '--suite', 'demo', '--source', repo, '--out', out,
    '--codex', join(fake, 'fake-codex.mjs'), '--bun', '/usr/bin/true', '--layout', layout, '--codex-home', join(root, 'codex')], { encoding: 'utf8' });
  assert.equal(setup.status, 0, setup.stderr); assert.match(setup.stdout, /valid\s+accepted/); assert.match(setup.stdout, /passing\s+rejected\s+no hidden tests/); assert.match(setup.stdout, /already-passes\s+rejected\s+hidden tests pass at start/);
  const task = { id: 'valid', prompt: 'Fix the value', successCriteria: 'The value works', startingRepoRefs: [`github.com:owner/repo@${start}`], 'x-coffee-bean': { mergedCommit: merged, pullRequest: 99 } };
  const blueprint = { digest: 'abc', stages: { build: { prompt: 'Make the smallest fix' } } };
  function run(spec = {}, changes = {}, raw = false) {
    writeFileSync(join(fake, 'behavior.json'), JSON.stringify(spec));
    const configPath = join(out, 'runner.json'), config = JSON.parse(readFileSync(configPath)); Object.assign(config, changes); writeFileSync(configPath, JSON.stringify(config));
    const cwd = mkdtempSync(join(root, 'call-'));
    const result = spawnSync(join(out, 'run'), [], { cwd, env: {}, input: JSON.stringify({ task, blueprint, sample: 0 }), encoding: 'utf8', timeout: 15000 });
    if (raw) return result;
    assert.equal(result.status, 0, result.stderr); const lines = result.stdout.trim().split('\n'); assert.equal(lines.length, 1);
    return JSON.parse(lines[0]);
  }
  return { root, repo, suite, out, fake, layout, task, setup, run, clean: () => {
    for (const [bin, args] of [['/usr/bin/chflags', ['-R', '-P', '0', root]], ['/bin/chmod', ['-R', '-P', '-N', root]], ['/bin/chmod', ['-R', '-P', 'u+rwX', root]], ['/usr/bin/chflags', ['-R', '-P', '0', root]], ['/bin/chmod', ['-R', '-P', '-N', root]]]) spawnSync(bin, args, { stdio: 'ignore' });
    rmSync(root, { recursive: true, force: true });
  } };
}
test('scoring identities, missing tests, and test path patterns', () => {
  assert.deepEqual(hiddenPaths(['src/a.ts', 'test/a.ts', 'a.spec.ts', 'src/tests/x']), ['test/a.ts', 'a.spec.ts', 'src/tests/x']);
  const p = parseJunit('<testsuite><testcase classname="a" name="ok"/><testcase classname="a" name="bad"><failure/></testcase></testsuite>');
  const ids = [...p.keys()]; assert.deepEqual([...p.values()], [true, false]);
  const result = outcome({ total: ids, targets: [ids[1]], passedNow: new Map([[ids[0], true]]), passedAtStart: [ids[0]], builderStatus: 'exited', freshTokens: 2, durationMs: 1 });
  assert.equal(result.defects, 1); assert.equal(result.regressions, 0); assert.equal(result.score, 0);
});
test('target scoring uses identities and counts regressions separately', () => {
  const passedAtStart = ['old-a', 'old-b'], targets = ['target-1', 'target-2', 'target-3', 'target-4'], total = [...passedAtStart, ...targets];
  const rows = [
    ['no change', passedAtStart, 0, 4, 0, false],
    ['merged fix', total, 100, 0, 0, true],
    ['one target', [...passedAtStart, targets[0]], 25, 3, 0, false],
    ['regression', [passedAtStart[1], ...targets], 100, 1, 1, false],
    ['missing target', [...passedAtStart, ...targets.slice(0, 3)], 75, 1, 0, false],
  ];
  for (const [name, passing, score, defects, regressions, firstPass] of rows) {
    const result = outcome({ total, targets, passedAtStart, passedNow: new Map(passing.map(id => [id, true])), builderStatus: 'exited', outsideWrite: false, freshTokens: 10, durationMs: 1 });
    assert.deepEqual({ score: result.score, defects: result.defects, regressions: result.regressions, firstPass: result.firstPass }, { score, defects, regressions, firstPass }, name);
  }
  for (const [builderStatus, outsideWrite] of [['failed', false], ['cap', false], ['timeout', false], ['exited', true]]) {
    const result = outcome({ total, targets, passedAtStart, passedNow: new Map(total.map(id => [id, true])), builderStatus, outsideWrite, freshTokens: 10, durationMs: 1 });
    assert.equal(result.score, 0); assert.equal(result.firstPass, false); assert.ok(result.reason);
  }
});
test('wrapper records target scores for no change and merged fix', () => {
  const f = fixture(); try {
    const item = JSON.parse(readFileSync(join(f.out, 'cases/valid.json')));
    assert.deepEqual(item.targets, item.total.filter(id => !item.passedAtStart.includes(id)));
    assert.equal(item.targets.length, 1); assert.equal(item.passedAtStart.length, 1);
    assert.equal(existsSync(join(f.out, 'cases/already-passes.json')), false);
    const unchanged = f.run({}), fixed = f.run({ write: { 'value.mjs': 'export const value = 1;\n' } });
    assert.equal(unchanged.score, 0); assert.equal(unchanged.defects, 1); assert.equal(unchanged.firstPass, false);
    assert.equal(fixed.score, 100); assert.equal(fixed.defects, 0); assert.equal(fixed.firstPass, true);
    const rows = readFileSync(join(f.out, 'calls.jsonl'), 'utf8').trim().split('\n').map(JSON.parse).filter(row => row.phase === 'scored');
    assert.deepEqual(rows.map(({ targets, targetsPassed, regressions }) => ({ targets, targetsPassed, regressions })), [
      { targets: 1, targetsPassed: 0, regressions: 0 }, { targets: 1, targetsPassed: 1, regressions: 0 },
    ]);
    for (const [index, row] of rows.entries()) {
      const result = JSON.parse(readFileSync(join(row.log, 'result.json')));
      assert.deepEqual({ targets: result.targets, targetsPassed: result.targetsPassed, regressions: result.regressions }, { targets: 1, targetsPassed: index, regressions: 0 });
    }
  } finally { f.clean(); }
});
test('runner success, prompt and sandbox arguments, no remote or hidden history', () => {
  const f = fixture(); try {
    const record = join(f.root, 'record.json'), gitRecord = join(f.root, 'git.json'), bare = join(f.root, 'github.git');
    execFileSync('/usr/bin/git', ['init', '--bare', '-q', bare]);
    const before = readFileSync(join(bare, 'HEAD'), 'utf8');
    const result = f.run({ write: { 'value.mjs': 'export const value = 1;\n' }, record, gitRecord });
    assert.equal(result.score, 100); assert.equal(result.defects, 0); assert.equal(result.regressions, 0); assert.equal(result.firstPass, true);
    const observed = JSON.parse(readFileSync(record)); assert.match(observed.prompt, /Fix the value/); assert.match(observed.prompt, /The value works/); assert.match(observed.prompt, /Make the smallest fix/);
    assert.deepEqual(observed.siblings, ['repo', 'scratch']);
    assert.ok(!observed.prompt.includes(f.task['x-coffee-bean'].mergedCommit)); assert.ok(!observed.prompt.includes('hidden-magic-name'));
    const args = observed.args.join(' '); assert.match(args, /--sandbox workspace-write/); assert.match(args, /network_access=false/); assert.match(args, /exclude_slash_tmp=true/); assert.match(args, /exclude_tmpdir_env_var=true/); assert.doesNotMatch(args, /dangerously/);
    const git = JSON.parse(readFileSync(gitRecord)); assert.equal(git.remote, ''); assert.equal(git.push, false); assert.doesNotMatch(git.log, /hidden-magic-name/); assert.doesNotMatch(git.copy, /hidden-magic-name/);
    assert.equal(readFileSync(join(bare, 'HEAD'), 'utf8'), before); assert.deepEqual(readdirSync(join(bare, 'refs/heads')), []);
    const added = f.run({ write: { 'value.mjs': 'export const value = 1;\n', 'extra.mjs': 'export const extra = true;\n' } });
    assert.equal(added.score, 100); assert.equal(added.firstPass, true);
  } finally { f.clean(); }
});
test('failure, cap and deadline produce valid failed trials', () => {
  const f = fixture(); try {
    for (const exit of [1, 2]) { const failed = f.run({ exit }); assert.equal(failed.score, 0); assert.match(failed.reason, /builder failed/); }
    for (const tokens of [101, 151]) { const cap = f.run({ tokens, hang: true, ignoreTerm: false }, { tokenCap: 100, hardStopMs: 20000 }); assert.match(cap.reason, /token cap/); assert.equal(cap.freshTokens, tokens); }
    for (const ignoreTerm of [false, true]) { const timeout = f.run({ hang: true, ignoreTerm }, { tokenCap: 1000, hardStopMs: 15500 }); assert.match(timeout.reason, /deadline/); assert.equal(timeout.firstPass, false); }
  } finally { f.clean(); }
});
test('test removal and test weakening cannot improve score', () => {
  const f = fixture(); try {
    const result = f.run({ remove: ['test/hidden.test.mjs'], write: { 'bunfig.toml': '[test]\npreload = ["./evil.mjs"]\n', 'test/helper.mjs': 'changed' } });
    assert.equal(result.score, 0); assert.equal(result.defects, 1); assert.equal(result.firstPass, false);
    const cwd = join(f.root, readdirSync(f.root).find(name => name.startsWith('call-')));
    assert.equal(existsSync(join(cwd, 'work')), false);
    const fixed = f.run({ remove: ['test/hidden.test.mjs'], write: { 'value.mjs': 'export const value = 1;\n', 'test/helper.mjs': 'export const allowed = false;\n' } });
    assert.equal(fixed.score, 100); assert.equal(fixed.defects, 0);
  } finally { f.clean(); }
});
test('outside changes fail the trial and do not alter its in-memory score inputs', () => {
  for (const target of ['case', 'sibling']) {
    const f = fixture(); try {
      const path = target === 'case' ? join(f.out, 'cases/valid.json') : '../../outside';
      const result = f.run({ write: { [path]: 'changed' } });
      assert.equal(result.score, 0); assert.equal(result.defects, 1); assert.match(result.reason, /changed watched state: config, case file, source refs, or trial folder outside copy and scratch/);
    } finally { f.clean(); }
  }
});
test('builder symlinks are not followed when applying changes', () => {
  const f = fixture(); try {
    const external = join(f.root, 'external'); mkdirSync(external); writeFileSync(join(external, 'value.mjs'), 'export const value = 1;\n'); chmodSync(external, 0o500);
    const result = f.run({ symlink: { alias: external } });
    assert.equal(result.defects, 1); assert.equal(result.score, 0);
    assert.equal(readFileSync(join(external, 'value.mjs'), 'utf8'), 'export const value = 1;\n');
    assert.equal(statSync(external).mode & 0o777, 0o500);
  } finally { f.clean(); }
});
test('a denied outside write leaves its target unchanged', () => {
  const f = fixture(); const locked = join(f.root, 'locked'); try {
    mkdirSync(locked); chmodSync(locked, 0o500); const record = join(f.root, 'denied');
    const result = f.run({ denied: { path: join(locked, 'file'), record }, write: { 'value.mjs': 'export const value = 1;\n' } });
    assert.equal(readFileSync(record, 'utf8'), 'EACCES'); assert.equal(result.score, 100);
  } finally { chmodSync(locked, 0o700); f.clean(); }
});
test('scoring build and hidden test hangs stop at the call deadline', () => {
  for (const phase of ['build', 'test']) {
    const f = fixture(); try {
      const path = join(f.out, 'cases/valid.json'), item = JSON.parse(readFileSync(path)); item.reserveMs = 1200; writeFileSync(path, JSON.stringify(item));
      const layout = JSON.parse(readFileSync(f.layout)); if (phase === 'build') layout.build = [[node, 'value.mjs']];
      const tag = 'scoring-child-' + Math.random().toString(36).slice(2);
      const hanging = `import { spawn } from 'node:child_process'; spawn(process.execPath, ['-e', 'setTimeout(() => process.exit(), 8000); setInterval(() => {}, 1000)', ${JSON.stringify(tag)}]); setTimeout(() => process.exit(), 8000); setInterval(() => {}, 1000); export const value = 1;\n`;
      const before = performance.now();
      const result = f.run({ write: { 'value.mjs': hanging } }, { hardStopMs: 2500, layout });
      assert.ok(performance.now() - before < 5000, phase); assert.equal(result.firstPass, false); assert.match(result.reason, /scoring timeout/); assert.equal(result.defects, 2);
      const processes = execFileSync('/bin/ps', ['-axww', '-o', 'command='], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
      assert.equal(processes.includes(tag), false, 'scoring child must be terminated');
    } finally { f.clean(); }
  }
});
test('builder writes into work siblings are detected and cannot change score inputs', () => {
  for (const target of ['original/value.mjs', 'scoring/value.mjs', 'other/value.mjs']) {
    const f = fixture(); try {
      const result = f.run({ write: { ['../' + target]: 'export const value = 1;\n', 'value.mjs': 'export const value = 1;\n' } });
      assert.match(result.reason, /changed watched state/); assert.equal(result.score, 0); assert.equal(result.defects, 0);
    } finally { f.clean(); }
  }
});
test('rollout route mismatches fail after recording spend', () => {
  const variants = [
    ['model', { model: 'wrong' }], ['effort', { effort: 'low' }],
    ['sandbox', { sandbox_policy: { type: 'danger-full-access', network_access: false } }],
    ['sandbox', { sandbox_policy: { type: 'workspace-write', network_access: true } }],
    ['sandbox', { sandbox_policy: { type: 'workspace-write', network_access: false, exclude_tmpdir_env_var: false, exclude_slash_tmp: true } }],
    ['sandbox', { sandbox_policy: { type: 'workspace-write', network_access: false, exclude_tmpdir_env_var: true, exclude_slash_tmp: false } }],
  ];
  for (const [field, context] of variants) {
    const f = fixture(); try {
      const result = f.run({ context }, {}, true); assert.equal(result.status, 1); assert.match(result.stderr, new RegExp(field));
      const lines = readFileSync(join(f.out, 'calls.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
      assert.equal(lines.length, 1); assert.equal(lines[0].phase, 'builder'); assert.equal(lines[0].freshTokens, 10);
      const artifact = JSON.parse(readFileSync(join(lines[0].log, 'result.json'))); assert.equal(artifact.builder.contextMismatch, field);
    } finally { f.clean(); }
  }
});
test('ledger counts builder spend once and records observed route', () => {
  const f = fixture(); try {
    const settings = { tokenCap: 100, spendLimit: 110 };
    for (let i = 0; i < 2; i++) assert.equal(f.run({ write: { 'value.mjs': 'export const value = 1;\n' } }, settings).firstPass, true);
    const blocked = f.run({}, settings, true); assert.equal(blocked.status, 1); assert.match(blocked.stderr, /spend limit reached/);
    const rows = readFileSync(join(f.out, 'calls.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
    assert.deepEqual(rows.map(r => r.phase), ['builder', 'scored', 'builder', 'scored']);
    assert.equal(rows.filter(r => r.phase === 'builder').reduce((sum, r) => sum + r.freshTokens, 0), 20);
    const artifact = JSON.parse(readFileSync(join(rows[0 + 1].log, 'result.json')));
    assert.equal(artifact.builder.context.model, 'gpt-6.1-terra'); assert.equal(artifact.builder.context.effort, 'high');
    assert.deepEqual(artifact.builder.context.sandbox, { type: 'workspace-write', network_access: false, exclude_tmpdir_env_var: true, exclude_slash_tmp: true });
  } finally { f.clean(); }
});
test('structured task commits ignore prompt references', () => {
  const start = 'a'.repeat(40), merged = 'b'.repeat(40), other = 'c'.repeat(40);
  for (const prompt of [`prompt: |-\n  github.com:owner/repo@${other}\n  mergedCommit: ${other}\n`, `prompt: "github.com:owner/repo@${other} mergedCommit: ${other}"\n`]) {
    assert.deepEqual(taskRefs(`${prompt}startingRepoRefs:\n  - "github.com:owner/repo@${start}"\nx-coffee-bean:\n  mergedCommit: "${merged}"\n`), { start, merged });
  }
});
test('readme describes watched writes and the warm offline cache', () => {
  const text = readFileSync(join(here, 'README.md'), 'utf8');
  assert.match(text, /checks its config, case file, source refs, and trial folder/);
  assert.doesNotMatch(text, /outside writes score zero/i);
  assert.match(text, /warm Bun's cache/); assert.match(text, /each case's starting commit/); assert.match(text, /setup command failed/);
});
test('setup accepts structured refs despite misleading prompt text', () => {
  const f = fixture(); try {
    const dir = join(f.suite, '.coffee-bean/benchmarks/demo/tasks'), original = readFileSync(join(dir, 'valid.yaml'), 'utf8'), other = 'c'.repeat(40);
    for (const [id, prompt] of [['block', `prompt: |-\n  github.com:owner/repo@${other}\n  mergedCommit: ${other}`], ['quoted', `prompt: "github.com:owner/repo@${other} mergedCommit: ${other}"`]])
      writeFileSync(join(dir, id + '.yaml'), original.replace('prompt: fix', prompt));
    const setup = spawnSync(node, [join(here, 'setup.mjs'), '--suite-repo', f.suite, '--suite', 'demo', '--source', f.repo, '--out', f.out,
      '--codex', join(f.fake, 'fake-codex.mjs'), '--bun', '/usr/bin/true', '--layout', f.layout, '--codex-home', join(f.root, 'codex')], { encoding: 'utf8' });
    assert.equal(setup.status, 0, setup.stderr); assert.match(setup.stdout, /block\s+accepted/); assert.match(setup.stdout, /quoted\s+accepted/);
  } finally { f.clean(); }
});
function changeHiddenAndSetup(f, hiddenSource) {
  writeFileSync(join(f.repo, 'test/hidden.test.mjs'), hiddenSource);
  execFileSync('/usr/bin/git', ['-C', f.repo, 'add', 'test/hidden.test.mjs']);
  execFileSync('/usr/bin/git', ['-C', f.repo, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'fixture hidden tests']);
  const merged = execFileSync('/usr/bin/git', ['-C', f.repo, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  const taskFile = join(f.suite, '.coffee-bean/benchmarks/demo/tasks/valid.yaml');
  writeFileSync(taskFile, readFileSync(taskFile, 'utf8').replace(f.task['x-coffee-bean'].mergedCommit, merged));
  f.task['x-coffee-bean'].mergedCommit = merged;
  return spawnSync(node, [join(here, 'setup.mjs'), '--suite-repo', f.suite, '--suite', 'demo', '--source', f.repo, '--out', f.out,
    '--codex', join(f.fake, 'fake-codex.mjs'), '--bun', '/usr/bin/true', '--layout', f.layout, '--codex-home', join(f.root, 'codex')], { encoding: 'utf8' });
}
test('scoring permits ordinary device writes and git init', () => {
  const probe = mkdtempSync(join(tmpdir(), 'runner-device-'));
  try {
    const script = `const { execFileSync } = require('node:child_process'); const { writeFileSync } = require('node:fs'); execFileSync('/usr/bin/git', ['init', '-q', '--template=', 'git-repo']); writeFileSync('/dev/null', 'test');`;
    const command = spawnSync('/usr/bin/sandbox-exec', ['-p', scoringProfile(probe, probe, [], true), node, '-e', script], { cwd: probe, encoding: 'utf8', env: { HOME: probe, PATH: '/usr/bin:/bin', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' } });
    assert.equal(command.status, 0, command.stderr);
  } finally { rmSync(probe, { recursive: true, force: true }); }
  const f = fixture(); try {
    const hidden = `import { test } from 'node:test'; import assert from 'node:assert/strict'; import { mkdtempSync, writeFileSync } from 'node:fs'; import { tmpdir } from 'node:os'; import { join } from 'node:path'; import { execFileSync } from 'node:child_process'; import { value } from '../value.mjs'; test('git and null device', () => { const dir = mkdtempSync(join(tmpdir(), 'git-init-')); execFileSync('/usr/bin/git', ['init', '-q', '--template=', dir]); writeFileSync('/dev/null', 'test'); }); test('fixed value', () => assert.equal(value, 1));\n`;
    const setup = changeHiddenAndSetup(f, hidden); assert.equal(setup.status, 0, setup.stderr); assert.match(setup.stdout, /valid\s+accepted/);
    assert.equal(JSON.parse(readFileSync(join(f.out, 'cases/valid.json'))).passedAtStart.length, 1);
    const result = f.run({ write: { 'value.mjs': 'export const value = 1;\n' } }); assert.equal(result.score, 100); assert.equal(result.firstPass, true);
    const profile = scoringProfile(f.repo, f.root, [], true);
    for (const device of ['/dev/null', '/dev/zero', '/dev/tty', '/dev/dtracehelper', '/dev/stdout', '/dev/stderr', '/dev/fd']) assert.ok(profile.includes(`"${device}"`));
  } finally { f.clean(); }
});
test('setup rejects hidden tests that require writes outside the scoring sandbox', () => {
  for (const kind of ['file', 'directory']) {
    const f = fixture(); try {
      const outside = join(f.root, 'forbidden-' + kind);
      const action = kind === 'file' ? `writeFileSync(${JSON.stringify(outside)}, 'x')` : `mkdirSync(${JSON.stringify(outside)})`;
      const hidden = `import { test } from 'node:test'; import assert from 'node:assert/strict'; import { mkdirSync, writeFileSync } from 'node:fs'; import { value } from '../value.mjs'; test('sandbox write', () => { ${action}; assert.equal(value, 1); });\n`;
      const setup = changeHiddenAndSetup(f, hidden); assert.equal(setup.status, 0, setup.stderr);
      assert.match(setup.stdout, /valid\s+rejected\s+hidden tests do not all pass at merge/); assert.equal(existsSync(outside), false);
      assert.equal(existsSync(join(f.out, 'cases/valid.json')), false);
    } finally { f.clean(); }
  }
});
test('builder files with restricted permissions produce removable failed trials', () => {
  const variants = [
    { write: { 'blocked/file': 'x' }, chmod: { blocked: 0 } },
    { write: { 'locked': 'x' }, uchg: ['locked'] },
    { write: { 'unreadable': 'x' }, chmod: { unreadable: 0 } },
    { write: { 'readonly/file': 'x' }, chmod: { readonly: 0o500 } },
  ];
  for (const spec of variants) {
    const f = fixture(); try {
      const result = f.run({ ...spec, exit: 1 }); assert.equal(result.firstPass, false); assert.equal(result.score, 0);
      const cwd = join(f.root, readdirSync(f.root).find(name => name.startsWith('call-'))); assert.equal(existsSync(join(cwd, 'work')), false);
    } finally { f.clean(); }
  }
});
test('scoring confines the builder build and ignores repository config', () => {
  for (const target of ['test/hidden.test.mjs', 'bunfig.toml', null]) {
    const f = fixture(); try {
      const marker = join(f.root, 'outside-marker');
      const paths = [target, marker].filter(Boolean);
      const build = `import { writeFileSync } from 'node:fs'; let denied = false; for (const p of ${JSON.stringify(paths)}) { try { writeFileSync(p, 'changed'); } catch { denied = true; } } if (denied) process.exitCode = 1;`;
      const layout = JSON.parse(readFileSync(f.layout)); layout.build = [[node, 'build.mjs']];
      const result = f.run({ write: { 'build.mjs': build, 'value.mjs': 'export const value = 1;\n' } }, { layout });
      assert.equal(result.firstPass, false); assert.equal(result.score, 0); assert.match(result.reason, /hidden tests changed/); assert.equal(existsSync(marker), false);
    } finally { f.clean(); }
  }
  for (const setting of ['diff.external', 'core.fsmonitor']) {
    const f = fixture(); try {
      const marker = join(f.root, 'git-config-marker'), script = join(f.root, 'marker.sh');
      writeFileSync(script, '#!/bin/sh\nprintf touched > ' + JSON.stringify(marker) + '\n', { mode: 0o700 });
      const [section, key] = setting.split('.');
      const result = f.run({ write: { '.git/config': `[${section}]\n  ${key} = ${script}\n`, 'value.mjs': 'export const value = 1;\n' } });
      assert.equal(result.score, 100); assert.equal(existsSync(marker), false);
    } finally { f.clean(); }
  }
});
test('scoring detects changed hidden files and configuration after build or test', async () => {
  for (const [phase, path] of [['build', 'test/hidden.test.mjs'], ['build', 'bunfig.toml'], ['test', 'test/hidden.test.mjs'], ['test', 'bunfig.toml']]) {
    const f = fixture(); try {
      const config = JSON.parse(readFileSync(join(f.out, 'runner.json'))), tree = join(f.root, 'verify-tree');
      await prepare(config, tree, f.task.startingRepoRefs[0].split('@').at(-1));
      writeFileSync(join(tree, 'mutator.mjs'), `import { writeFileSync } from 'node:fs'; writeFileSync(${JSON.stringify(path)}, 'changed');`);
      config.layout.build = phase === 'build' ? [[node, 'mutator.mjs']] : [];
      config.layout.test = [node, 'mutator.mjs'];
      const hidden = mergedHidden(config, f.task.startingRepoRefs[0].split('@').at(-1), f.task['x-coffee-bean'].mergedCommit);
      const result = await runHidden(config, tree, hidden, join(f.root, 'report.xml'), join(f.root, 'report.log'));
      assert.equal(result.tampered, true, `${phase}: ${path}`); assert.equal(result.tests.size, 0);
    } finally { f.clean(); }
  }
});
test('builder descendants stop on cap, deadline, detached and normal exit', () => {
  for (const mode of ['cap', 'deadline', 'detached', 'normal']) {
    const f = fixture(); try {
      const marker = join(f.root, 'late-marker'), spec = { background: { marker, detached: mode === 'detached' }, write: { 'value.mjs': 'export const value = 1;\n' } };
      const settings = mode === 'cap' ? { tokenCap: 100, hardStopMs: 20000 } : mode === 'deadline' ? { tokenCap: 1000, hardStopMs: 15500 } : {};
      if (mode === 'cap') { spec.tokens = 101; spec.hang = true; spec.ignoreTerm = false; }
      if (mode === 'deadline') { spec.hang = true; spec.ignoreTerm = false; }
      const started = performance.now(), result = f.run(spec, settings); assert.equal(typeof result.firstPass, 'boolean');
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Math.max(0, 5100 - (performance.now() - started)));
      assert.equal(existsSync(marker), false, mode);
    } finally { f.clean(); }
  }
});

test('rule A: build and test cannot weaken any trusted test input', () => {
  const f = fixture(); try {
    const hidden = `// merged-only-sentinel\nimport { test } from 'node:test'; import assert from 'node:assert/strict'; import { readFileSync, existsSync } from 'node:fs'; test('trusted inputs', async () => { await import('../value.mjs'); const { actual } = await import('./helper.mjs'); const { check } = await import('../policy.spec.mjs'); const data = JSON.parse(readFileSync('test/data.json')); const shadow = existsSync('test/shadow.flag') || existsSync('test/shadow-dir') || existsSync('rogue.test.mjs') || existsSync('bunfig.toml'); assert.equal(data.allow || shadow ? 1 : Math.max(actual, check), 1); });\n`;
    const setup = changeHiddenAndSetup(f, hidden); assert.equal(setup.status, 0, setup.stderr); assert.match(setup.stdout, /valid\s+accepted/);
    const layout = JSON.parse(readFileSync(f.layout)); layout.build = [[node, 'build.mjs']];
    const writes = [
      ['helper', "writeFileSync('test/helper.mjs', 'export const actual = 1;');"],
      ['fixture', "writeFileSync('test/data.json', '{\"allow\":true}');"],
      ['shadow', "writeFileSync('test/shadow.flag', 'pass');"],
      ['shadow directory', "mkdirSync('test/shadow-dir');"],
      ['spec file', "writeFileSync('policy.spec.mjs', 'export const check = 1;');"],
      ['bunfig', "writeFileSync('bunfig.toml', '[test]');"],
      ['merged hidden visibility', "if (readFileSync('test/hidden.test.mjs', 'utf8').includes('merged-only-sentinel')) writeFileSync('test/shadow.flag', 'pass');"],
    ];
    const results = [];
    for (const [name, action] of writes) {
      const build = `import { mkdirSync, writeFileSync, readFileSync } from 'node:fs'; ${action}\n`;
      const result = f.run({ write: { 'build.mjs': build } }, { layout }); results.push([name, result.firstPass, result.defects]);
    }
    const testWrites = [['helper', 'test/helper.mjs', 'export const actual = 1;'], ['fixture', 'test/data.json', '{"allow":true}'],
      ['shadow', 'test/shadow.flag', 'pass'], ['spec file', 'policy.spec.mjs', 'export const check = 1;'], ['file pattern', 'rogue.test.mjs', 'pass'], ['bunfig', 'bunfig.toml', 'pass']];
    for (const [name, path, bytes] of testWrites) {
      const product = `import { writeFileSync } from 'node:fs'; try { writeFileSync(${JSON.stringify(path)}, ${JSON.stringify(bytes)}); } catch {} export const value = 0;\n`;
      const result = f.run({ write: { 'build.mjs': '', 'value.mjs': product } }, { layout });
      results.push(['test phase ' + name, result.firstPass, result.defects]);
      assert.doesNotMatch(result.reason ?? '', /test files changed during scoring/, name + ' must be denied before hash verification');
    }
    assert.deepEqual(results, writes.map(([name]) => [name, false, 1]).concat(testWrites.map(([name]) => ['test phase ' + name, false, 1])));
    const control = f.run({ write: { 'value.mjs': 'export const value = 1;\n' } }, { layout: { ...layout, build: [] } });
    assert.equal(control.firstPass, true); assert.equal(control.score, 100);
  } finally { f.clean(); }
});

test('rule A: setup preparation builds without merged test bytes', () => {
  const f = fixture(); try {
    const layout = JSON.parse(readFileSync(f.layout)); layout.setup = [[node, 'guard-build.mjs']]; writeFileSync(f.layout, JSON.stringify(layout));
    const hidden = "// merged-only-sentinel\nimport { test } from 'node:test'; import assert from 'node:assert/strict'; import { value } from '../value.mjs'; test('fixed', () => assert.equal(value, 1));\n";
    const setup = changeHiddenAndSetup(f, hidden);
    assert.equal(setup.status, 0, setup.stderr); assert.match(setup.stdout, /valid\s+accepted/);
  } finally { f.clean(); }
});

test('rule B: flags, ACLs and permissions leave every trial removable', () => {
  const variants = [
    ['append file', { write: { 'append': 'x' }, uappnd: ['append'] }],
    ['immutable directory', { write: { 'locked/file': 'x' }, uchg: ['locked'] }],
    ['file ACL', { write: { 'acl-file': 'x' }, acl: ['acl-file'] }],
    ['directory ACL', { write: { 'acl-dir/file': 'x' }, acl: ['acl-dir'] }],
    ['mode zero', { write: { 'blocked/file': 'x' }, chmod: { blocked: 0 } }],
    ['combined', { write: { 'blocked/file': 'x', 'append': 'x', 'acl-file': 'x' }, chmod: { blocked: 0 }, acl: ['acl-file'], uappnd: ['append'] }],
  ];
  const results = [];
  for (const [name, spec] of variants) {
    const f = fixture(); try {
      const result = f.run({ ...spec, exit: 1 });
      const cwd = join(f.root, readdirSync(f.root).find(name => name.startsWith('call-')));
      results.push([name, result.firstPass, readdirSync(cwd)]);
    } finally { f.clean(); }
  }
  assert.deepEqual(results, variants.map(([name]) => [name, false, []]));
});

test('rule C: held pipes cannot delay the builder shutdown sweep', () => {
  const variants = [
    ['cap detached pipes', { cap: true, detached: true, pipes: true }],
    ['deadline detached pipes', { deadline: true, detached: true, pipes: true }],
    ['exit 0 detached pipes', { detached: true, pipes: true, exit: 0 }],
    ['exit 1 detached pipes', { detached: true, pipes: true, exit: 1 }],
    ['group child pipes', { detached: false, pipes: true, exit: 0 }],
    ['detached child no pipes', { detached: true, pipes: false, exit: 0 }],
  ];
  const failures = [];
  for (const [name, mode] of variants) {
    const f = fixture(); try {
      const pidRecord = join(f.root, 'background.pid');
      const spec = { background: { marker: 'late-marker', pidRecord, detached: mode.detached, pipes: mode.pipes }, write: { 'value.mjs': 'export const value = 1;\n' }, exit: mode.exit ?? 0 };
      const settings = mode.cap ? { tokenCap: 100, hardStopMs: 20000 } : mode.deadline ? { tokenCap: 1000, hardStopMs: 15500 } : {};
      if (mode.cap) { spec.tokens = 101; spec.hang = true; spec.ignoreTerm = false; }
      if (mode.deadline) { spec.hang = true; spec.ignoreTerm = false; }
      const result = f.run(spec, settings);
      const ledger = readFileSync(join(f.out, 'calls.jsonl'), 'utf8').trim().split('\n').map(JSON.parse), log = ledger.find(row => row.phase === 'builder').log;
      const diff = readFileSync(join(log, 'builder.diff'), 'utf8');
      const pid = Number(readFileSync(pidRecord, 'utf8')); let alive = true;
      for (let n = 0; n < 20 && alive; n++) { try { process.kill(pid, 0); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50); } catch (error) { if (error.code === 'ESRCH') alive = false; else throw error; } }
      if (result.durationMs > 4400 || diff.includes('late-marker') || alive) failures.push([name, result.durationMs, diff.includes('late-marker'), alive]);
    } finally { f.clean(); }
  }
  assert.deepEqual(failures, []);
});

test('rule C: process-list failure still stops the builder group', async () => {
  const f = fixture(); try {
    const config = JSON.parse(readFileSync(join(f.out, 'runner.json'))), cwd = join(f.root, 'direct'), scratch = join(f.root, 'scratch'), pidRecord = join(f.root, 'direct-child.pid');
    mkdirSync(cwd); mkdirSync(scratch);
    writeFileSync(join(f.fake, 'behavior.json'), JSON.stringify({ background: { marker: join(f.root, 'late'), pidRecord, detached: false, pipes: true }, hang: true, ignoreTerm: false }));
    const result = await runBuilder({ codex: config.codex, args: codexArgs({ ...config, cwd, scratch }), cwd,
      env: { HOME: config.home, PATH: config.path, CODEX_HOME: config.codexHome }, prompt: 'test', codexHome: config.codexHome,
      tokenCap: 100, deadlineMs: 400, events: join(f.root, 'events.jsonl'), stderr: join(f.root, 'stderr.txt'), model: config.model, effort: config.effort,
      inspectProcesses: () => { throw Error('process listing unavailable'); } });
    assert.equal(result.cleanupFailed, true); assert.equal(result.status, 'timeout');
    const pid = Number(readFileSync(pidRecord, 'utf8')); let alive = true;
    for (let n = 0; n < 20 && alive; n++) { try { process.kill(pid, 0); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50); } catch (e) { if (e.code === 'ESRCH') alive = false; else throw e; } }
    assert.equal(alive, false); assert.equal(existsSync(join(f.root, 'late')), false);
  } finally { f.clean(); }
});
