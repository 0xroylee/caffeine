import "./state.mjs";
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { runtimeTools } from './runtime/fixtures/runtime-tools.ts';

const project = fileURLToPath(new URL('../', import.meta.url));
const checkout = join(project, 'scripts/caffeine');
const notice = 'caffeine benchmark is now caffeine bench. This alias will be removed in a later release.\n';

// Build a project with a three-case suite, saved baseline and candidate,
// a trusted runner, a policy and one set of evidence for `compare`.
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'caffeine bench alias '));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const home = join(dir, 'home');
  const bin = join(home, '.local/bin');
  mkdirSync(bin, { recursive: true });
  symlinkSync(checkout, join(bin, 'caffeine'));
  const tools = join(dir, 'tools');
  runtimeTools(tools, ['paseo']);
  symlinkSync(process.execPath, join(tools, 'node'));
  const env = { ...process.env, HOME: home, XDG_CONFIG_HOME: join(home, '.config'), PATH: [bin, tools, '/usr/bin', '/bin'].join(':') };
  const repo = join(dir, 'repo');
  const suite = join(repo, '.caffeine/benchmarks/cases');
  mkdirSync(join(suite, 'tasks'), { recursive: true });
  writeFileSync(join(suite, 'suite.yaml'), 'name: Cases\nscopeMode: task\ntasks: [one, two, three]\n');
  for (const id of ['one', 'two', 'three']) {
    writeFileSync(join(suite, 'tasks', `${id}.yaml`), `title: ${id}\nprompt: Fix\nsuccessCriteria: Works\n`);
  }
  const git = (...args) => execFileSync('git', ['-C', repo, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], { env, stdio: 'pipe' });
  git('init', '--quiet', '-b', 'main');
  git('add', '.');
  git('commit', '--quiet', '-m', 'Fixture');
  const runner = join(dir, 'runner');
  writeFileSync(runner, `#!${process.execPath}\nlet s='';process.stdin.on('data',c=>s+=c).on('end',()=>{const x=JSON.parse(s);console.log(JSON.stringify({score:90,defects:0,regressions:0,firstPass:true,freshTokens:x.blueprint.stages.build.prompt.includes('Check evidence.')?80:100,durationMs:100}))})\n`);
  chmodSync(runner, 0o700);
  const caffeine = (command, ...args) => spawnSync(command, args, { cwd: repo, env, encoding: 'utf8' });
  writeFileSync(join(dir, 'guidance.txt'), 'Check evidence.');
  const baseline = join(dir, 'baseline.json');
  const candidate = join(dir, 'candidate.json');
  writeFileSync(baseline, execFileSync(checkout, ['blueprint', 'preview', '--repo', repo, '--json'], { env, encoding: 'utf8' }));
  execFileSync(checkout, ['upgrade', 'propose', '--repo', repo, '--stage', 'build', '--prompt-file', join(dir, 'guidance.txt'), '--output', candidate], { env, stdio: 'pipe' });
  const policy = join(dir, 'policy.json');
  writeFileSync(policy, JSON.stringify({ repo, runner, suite: 'cases', autoPromote: false, minSamples: 2, goal: { metric: 'tokens', minimumImprovement: 0.1, minimumScore: 90 } }), { mode: 0o600 });
  const evidence = join(dir, 'evidence.json');
  const made = caffeine(checkout, 'bench', 'run', '--repo', repo, '--suite', 'cases', '--baseline', baseline, '--candidate', candidate, '--runner', runner, '--output', evidence);
  assert.equal(made.status, 0, made.stderr);
  return { dir, repo, env, caffeine, baseline, candidate, runner, policy, evidence };
}

// Every form the docs show for the old name, with the same arguments.
function forms(f) {
  return {
    help: ['--help'],
    'policy preview': ['preview', '--repo', f.repo, '--policy', f.policy, '--candidate', f.candidate],
    'policy preview --json': ['preview', '--repo', f.repo, '--policy', f.policy, '--candidate', f.candidate, '--json'],
    'standalone preview': ['preview', '--repo', f.repo, '--suite', 'cases', '--baseline', f.baseline, '--candidate', f.candidate, '--runner', f.runner],
    compare: ['compare', '--repo', f.repo, '--evidence', f.evidence, '--runner', f.runner],
  };
}

const entries = [
  ['a checkout', () => checkout],
  ['the installed link', () => 'caffeine'],
];

for (const [setup, command] of entries) {
  test(`caffeine benchmark matches caffeine bench and adds one stderr notice through ${setup}`, t => {
    const f = fixture(t);
    const entry = command();
    for (const [name, args] of Object.entries(forms(f))) {
      const current = f.caffeine(entry, 'bench', ...args);
      const old = f.caffeine(entry, 'benchmark', ...args);
      assert.equal(old.stdout, current.stdout, `${name}: stdout`);
      assert.equal(old.status, current.status, `${name}: exit code`);
      assert.equal(old.stderr, current.stderr + notice, `${name}: stderr`);
      assert.doesNotMatch(current.stderr, /caffeine benchmark/, `${name}: caffeine bench stays quiet`);
      assert.doesNotMatch(old.stdout, /caffeine benchmark/, `${name}: stdout`);
    }
    assert.equal(f.caffeine(entry, 'bench', ...forms(f).help).status, 0);
  });
}

test('an unwritable stderr does not change what caffeine benchmark does', async t => {
  const f = fixture(t);
  // The notice is a courtesy: whatever state fd 2 is in, the command must still run like caffeine bench.
  const closed = (name, ...args) => spawnSync('/bin/sh', ['-c', 'exec "$@" 2>&-', 'sh', checkout, name, ...args], { cwd: f.repo, env: f.env, encoding: 'utf8' });
  // The reading end of the stderr pipe is gone, so writing to it raises SIGPIPE.
  const orphaned = (name, ...args) => new Promise((resolve, reject) => {
    const child = spawn('/bin/sh', ['-c', 'sleep 0.3; exec "$@"', 'sh', checkout, name, ...args], { cwd: f.repo, env: f.env, stdio: ['ignore', 'pipe', 'pipe'] });
    child.stderr.destroy();
    let stdout = '';
    child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
    child.on('error', reject).on('close', (status, signal) => resolve({ stdout, status, signal }));
  });
  for (const [name, args] of Object.entries(forms(f))) {
    const current = closed('bench', ...args);
    const old = closed('benchmark', ...args);
    assert.equal(old.stdout, current.stdout, `${name}: stdout with closed stderr`);
    assert.equal(old.status, current.status, `${name}: exit code with closed stderr`);
    const orphanCurrent = await orphaned('bench', ...args);
    const orphanOld = await orphaned('benchmark', ...args);
    assert.equal(orphanOld.stdout, orphanCurrent.stdout, `${name}: stdout without a stderr reader`);
    assert.deepEqual([orphanOld.status, orphanOld.signal], [orphanCurrent.status, orphanCurrent.signal], `${name}: exit without a stderr reader`);
  }
  assert.equal((await orphaned('benchmark', '--help')).status, 0);
});

test('caffeine benchmark writes the same files as caffeine bench', t => {
  const f = fixture(t);
  // Observed wall time varies between runs; everything else must match.
  const stable = text => text.replaceAll('benchmark.json', 'bench.json').replace(/"observedWallMs":[0-9.e+-]+/g, '"observedWallMs":0').replace(/"wallMs": [0-9.e+-]+/g, '"wallMs": 0');
  const run = (name, output) => f.caffeine(checkout, name, 'run', '--repo', f.repo, '--policy', f.policy, '--candidate', f.candidate, '--output', output);
  const current = run('bench', join(f.dir, 'bench.json'));
  const old = run('benchmark', join(f.dir, 'benchmark.json'));
  assert.equal(old.status, current.status, old.stderr);
  assert.equal(stable(old.stdout), stable(current.stdout));
  assert.equal(stable(readFileSync(join(f.dir, 'benchmark.json'), 'utf8')), stable(readFileSync(join(f.dir, 'bench.json'), 'utf8')));
  // Node may add its own warnings (with a process ID) to stderr; the alias adds the notice once, first.
  assert.equal(old.stderr.split(notice).length, 2);
  assert.ok(old.stderr.startsWith(notice));
  assert.equal(old.stderr.slice(notice.length).replace(/\(node:\d+\)/g, '(node)'), current.stderr.replace(/\(node:\d+\)/g, '(node)'));
});

test('help shows one benchmark command and caffeine upgrade is unchanged', t => {
  const f = fixture(t);
  for (const [args, compare] of [[['--help'], /caffeine bench preview\|run\|compare/], [['bench', '--help'], /caffeine bench compare --evidence FILE/]]) {
    const help = f.caffeine(checkout, ...args);
    assert.equal(help.status, 0, help.stderr);
    assert.match(help.stdout, /caffeine bench preview --policy FILE --candidate FILE/);
    assert.match(help.stdout, compare);
    assert.doesNotMatch(help.stdout, /caffeine benchmark/);
  }
  const upgrade = f.caffeine(checkout, 'upgrade', 'status', '--repo', f.repo);
  assert.equal(upgrade.status, 0, upgrade.stderr);
  assert.equal(upgrade.stderr, '');
});
