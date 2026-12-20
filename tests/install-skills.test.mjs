import "./state.mjs";
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const project = fileURLToPath(new URL('../', import.meta.url));

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'caffeine install '));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const upstream = join(dir, 'upstream');
  const clone = join(dir, 'caffeine');
  const home = join(dir, 'home');
  const bin = join(home, '.local/bin');
  const tools = join(dir, 'tools');
  mkdirSync(tools);
  symlinkSync(process.execPath, join(tools, 'node'));
  const env = { ...process.env, HOME: home, PATH: [bin, tools, '/usr/bin', '/bin'].join(':'), XDG_CONFIG_HOME: join(dir, 'config'), CODEX_HOME: join(dir, 'codex'), CLAUDE_CONFIG_DIR: join(dir, 'claude') };
  const git = (cwd, ...args) => execFileSync('git', args, { cwd, env, stdio: 'pipe' });
  git(dir, 'init', '--quiet', '-b', 'main', upstream);
  function write(relative, contents) {
    const path = join(upstream, relative);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, contents);
  }
  function commit(message) {
    git(upstream, 'add', '.');
    git(upstream, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '--quiet', '-m', message);
  }
  for (const file of ['install', 'scripts/install-skills.sh', 'scripts/caffeine', 'scripts/skill-mono']) {
    const dest = join(upstream, file);
    mkdirSync(dirname(dest), { recursive: true });
    copyFileSync(join(project, file), dest);
    chmodSync(dest, 0o755);
  }
  write('skills/one/SKILL.md', 'first');
  write('agents/codex/worker.toml', 'test worker');
  write('agents/claude/worker.md', 'test worker');
  commit('Initial skills');
  git(dir, 'clone', '--quiet', upstream, clone);
  const run = (...args) => spawnSync(join(clone, 'install'), args, { cwd: dir, env, encoding: 'utf8' });
  return { upstream, clone, env, bin, dir, git, write, commit, run };
}

test('both hosts expose deliver-task and resolve old handoffs to the same workflow', t => {
  const f = fixture(t);
  const legacy = 'run-paseo-workflow';
  for (const host of [f.env.CODEX_HOME, f.env.CLAUDE_CONFIG_DIR]) {
    mkdirSync(join(host, 'skills'), { recursive: true });
    symlinkSync(join(project, 'skills', legacy), join(host, 'skills', legacy));
  }
  const install = spawnSync(join(project, 'install'), ['all'], { cwd: f.dir, env: f.env, encoding: 'utf8' });
  assert.equal(install.status, 0, install.stderr);
  for (const host of [f.env.CODEX_HOME, f.env.CLAUDE_CONFIG_DIR]) {
    const skills = join(host, 'skills');
    const old = join(skills, legacy);
    const current = join(skills, 'deliver-task');
    const redirect = readFileSync(join(old, 'SKILL.md'), 'utf8');
    assert.match(redirect, /^name: run-paseo-workflow$/m);
    assert.match(redirect, /^## Bounded output$/m);
    const target = redirect.match(/\[deliver-task\]\(([^)]+)\)/)[1];
    assert.equal(realpathSync(join(old, target)), realpathSync(join(current, 'SKILL.md')));
    const sourceTarget = join(realpathSync(old), target);
    assert.ok(lstatSync(dirname(sourceTarget)).isDirectory(), 'repository link avoids symlink traversal');
    assert.match(readFileSync(join(current, 'SKILL.md'), 'utf8'), /^name: deliver-task$/m);
    // Hosts normalize the installed path before opening it, without resolving symlinks first.
    for (const entry of [old, current]) {
      const implementation = readFileSync(join(entry, 'references/implement.md'), 'utf8');
      const mapRules = implementation.match(/`(create-product-feature-map\/references\/reconcile.md)`/);
      assert.ok(mapRules && existsSync(join(skills, mapRules[1])), 'installed map evidence rules');
    }
    for (const name of ['author-skill', 'review-skill']) {
      const text = readFileSync(join(skills, name, 'SKILL.md'), 'utf8');
      const comparison = text.match(/`(deliver-task\/references\/compare-runs.md)`/);
      assert.ok(comparison && existsSync(join(skills, comparison[1])), 'installed comparison guide');
    }
    for (const entry of [old, current]) {
      const guide = join(entry, 'references/acceptance.md');
      assert.equal(realpathSync(guide), realpathSync(join(current, 'references/acceptance.md')));
      const planning = readFileSync(join(entry, 'references/plan.md'), 'utf8');
      assert.match(planning, /^### Compare approaches$/m);
      assert.ok(planning.includes('(acceptance.md#test-filesystem-effects)'));
      assert.match(readFileSync(guide, 'utf8'), /^## Test filesystem effects$/m);
      assert.match(readFileSync(guide, 'utf8'), /^## Test recovery before review$/m);
      assert.ok(planning.includes('(acceptance.md#test-recovery-before-review)'));
      for (const stage of ['plan', 'implement', 'review']) {
        const source = readFileSync(join(entry, 'references', stage + '.md'), 'utf8');
        const reference = source.match(/\]\((acceptance\.md)(?:#[^)]+)?\)/);
        assert.ok(reference, stage + ' must link to the shared acceptance guide');
        assert.equal(realpathSync(join(entry, 'references', reference[1])), realpathSync(guide));
      }
    }
    for (const file of ['references/kickoff.md', 'references/review.md', 'scripts/review-context.mjs']) {
      assert.equal(realpathSync(join(old, file)), realpathSync(join(current, file)));
    }
  }
});

test('installed command updates its own checkout from another repository', t => {
  const f = fixture(t);
  const caller = join(f.dir, 'another project');
  f.git(f.dir, 'clone', '--quiet', f.upstream, caller);
  const callerHead = f.git(caller, 'rev-parse', 'HEAD');
  assert.equal(f.run('codex').status, 0);
  assert.equal(f.run('codex').status, 0);
  f.write('skills/two/SKILL.md', 'new');
  f.commit('Add a skill');
  const env = { ...f.env, GIT_DIR: join(caller, '.git'), GIT_WORK_TREE: caller };
  const update = spawnSync('caffeine', ['update', 'codex'], { cwd: caller, env, encoding: 'utf8' });
  assert.equal(update.status, 0, update.error?.message || update.stderr);
  assert.deepEqual(f.git(caller, 'rev-parse', 'HEAD'), callerHead);
  assert.ok(existsSync(join(f.env.CODEX_HOME, 'skills/two/SKILL.md')));
  assert.equal(existsSync(f.env.CLAUDE_CONFIG_DIR), false);
  assert.equal(f.git(caller, 'status', '--porcelain').toString(), '');
  assert.deepEqual(f.git(f.clone, 'rev-parse', 'HEAD'), f.git(f.upstream, 'rev-parse', 'HEAD'));
});

test('installer explains PATH setup and preserves a foreign command', t => {
  const f = fixture(t);
  const outsidePath = { ...f.env, PATH: '/usr/bin:/bin' };
  const install = () => spawnSync(join(f.clone, 'install'), [], { env: outsidePath, encoding: 'utf8' });
  assert.match(install().stdout, /export PATH="\$HOME\/\.local\/bin:\$PATH"/);
  const command = join(f.bin, 'caffeine');
  rmSync(command);
  writeFileSync(command, 'my command', { mode: 0o755 });
  const conflict = f.run('all', '--backup-existing');
  assert.notEqual(conflict.status, 0);
  assert.match(conflict.stderr, /caffeine/);
  assert.equal(readFileSync(command, 'utf8'), 'my command');
});

test('installed CLI uses the caller directory for board paths or offers checkpoints on minimal builds', t => {
  const f = fixture(t);
  const pkg = f.clone;
  mkdirSync(join(pkg, 'runtime/workflow'), { recursive: true });
  mkdirSync(join(pkg, 'runtime/workers'), { recursive: true });
  const manifest = readFileSync(join(project, '.node-runtime'), 'utf8').split('\n');
  const minimal = manifest[1] === 'profile=minimal';
  const chunks = manifest.filter(path => /^(runtime\/chunks\/|skills\/intake-task\/scripts\/caffeine-)/.test(path));
  assert.ok(chunks.length);
  mkdirSync(join(pkg, 'runtime/chunks'));
  const bundles = ['runtime/workflow/checkpoint.mjs', 'runtime/workers/job.mjs', ...chunks];
  if (!minimal) bundles.push('runtime/workflow/board.mjs');
  for (const bundle of bundles) {
    mkdirSync(dirname(join(pkg, bundle)), { recursive: true });
    copyFileSync(join(project, bundle), join(pkg, bundle));
  }
  const revision = f.git(f.clone, 'rev-parse', 'HEAD').toString();
  const profile = minimal ? 'profile=minimal\n' : ''; // Also exercise legacy path-only manifests.
  writeFileSync(join(pkg, '.node-runtime'), revision + profile + bundles.join('\n') + '\n');

  writeFileSync(join(pkg, 'scripts/build-runtime.sh'), 'exit 97\n');
  const installed = f.run();
  assert.equal(installed.status, 0, installed.stderr);
  const caller = join(f.dir, 'product checkout');
  mkdirSync(caller);
  const env = { PATH: f.env.PATH, HOME: f.env.HOME };
  const run = (cmd, args) => spawnSync(cmd, args, { cwd: caller, env, encoding: 'utf8' });
  const checkpoint = run('caffeine', ['checkpoint', '--help']);
  assert.equal(checkpoint.status, 0, checkpoint.stderr);
  assert.match(checkpoint.stdout, /caffeine checkpoint save/);
  if (minimal) {
    const board = run('caffeine', ['board', '--run', 'missing run']);
    assert.notEqual(board.status, 0);
    assert.match(board.stderr, /caffeine checkpoint show --run DIR/);
    assert.equal(existsSync(join(caller, 'missing run')), false);
    return;
  }
  writeFileSync(join(caller, 'custom board.yaml'), [
    'schemaVersion: 1', 'roles: {operator: Operator}', 'stages:',
    '  done: {label: Delivered, roles: [operator], summary: Caller blueprint}', ''
  ].join('\n'));
  for (const flags of [[], ['--blueprint', 'custom board.yaml']]) {
    const args = [...flags, '--snapshot'];
    const direct = run(process.execPath, [join(pkg, 'runtime/workflow/board.mjs'), ...args]);
    const actual = run('caffeine', ['board', ...args]);
    assert.equal(direct.status, 0, direct.stderr);
    assert.equal(actual.status, 0, actual.stderr);
    assert.equal(actual.stdout, direct.stdout);
    assert.match(actual.stdout, flags.length ? /Caller blueprint/ : /Blueprint only/);
  }
  // Only the core bundles are present, even when a caller has partial chat settings.
  env.LARK_APP_ID = 'partial';
  const preview = run('caffeine', ['board', '--view', 'blueprint', '--snapshot']);
  assert.equal(preview.status, 0, preview.stderr);
  assert.doesNotMatch(preview.stdout, /Lark|start delivery/);
  assert.match(preview.stdout, /Plan.*Build.*Checks.*Review.*Next checkpoint.*Build/s);
  const list = run('caffeine', ['job', 'list', '--json']);
  assert.equal(list.status, 0, list.stderr);
  assert.deepEqual(JSON.parse(list.stdout).managed, []);
  const job = run('caffeine', ['job', '--help']);
  assert.equal(job.status, 0, job.stderr);
  assert.match(job.stdout, /caffeine job start/);
  const missing = run('caffeine', ['board', '--scope', 'missing group', '--thread', 'om_missing']);
  assert.notEqual(missing.status, 0);
  assert.match(missing.stderr, /optional Lark plugin/);
  assert.equal(existsSync(join(caller, 'missing group')), false);
});

test('source installs build bundles before linking and rebuild on update', t => {
  const f = fixture(t);
  const script = 'scripts/build-runtime.sh';
  const builder = version => [
    '#!/bin/sh',
    'set -eu',
    'cd "$(dirname "$0")/.."',
    'mkdir -p runtime/workers',
    `printf "build ${version}\\n" > runtime/workers/job.mjs`,
    'git rev-parse HEAD > .node-runtime',
    'printf "runtime/workers/job.mjs\\n" >> .node-runtime',
    `printf "build ${version}\\n"`,
    '',
  ].join('\n');
  f.write(script, builder(1));
  f.commit('Add runtime builder');
  const install = f.run('--update');
  assert.equal(install.status, 0, install.stderr);
  assert.match(install.stdout, /build 1/);
  const repeat = f.run();
  assert.equal(repeat.status, 0, repeat.stderr);
  assert.doesNotMatch(repeat.stdout, /build 1/);
  f.write(script, builder(2));
  f.commit('Update runtime builder');
  const update = spawnSync('caffeine', ['update'], { cwd: f.dir, env: f.env, encoding: 'utf8' });
  assert.equal(update.status, 0, update.stderr);
  assert.match(update.stdout, /build 2/);
  assert.equal(readFileSync(join(f.clone, 'runtime/workers/job.mjs'), 'utf8'), 'build 2\n');
});

test('updates reuse the selected build, including after a same-revision switch', t => {
  const f = fixture(t);
  const pkg = f.clone;
  f.write('scripts/build-runtime.sh', [
    'set -eu',
    'cd "$(dirname "$0")/.."',
    'git rev-parse HEAD > .node-runtime',
    'echo "profile=$1" >> .node-runtime',
    'echo "built $1"',
  ].join('\n'));
  for (const profile of ['full', 'minimal', 'core-only', 'full']) {
    if (existsSync(join(pkg, ".node-runtime"))) {
      const revision = f.git(f.clone, 'rev-parse', 'HEAD').toString();
      writeFileSync(join(pkg, '.node-runtime'), revision + 'profile=' + profile + '\n');
      const install = f.run();
      assert.equal(install.status, 0, install.stderr);
      assert.doesNotMatch(install.stdout, /built /);
    }
    f.write('skills/one/SKILL.md', 'Update ' + profile);
    f.commit('Update ' + profile);
    const update = f.run('--update');
    assert.equal(update.status, 0, update.stderr);
    assert.match(update.stdout, new RegExp('built ' + profile));
  }
});

test('short commands install both hosts and link new entries after a fast-forward', t => {
  const f = fixture(t);
  const installed = f.run();
  assert.equal(installed.status, 0, installed.stderr);
  for (const host of [f.env.CODEX_HOME, f.env.CLAUDE_CONFIG_DIR]) {
    assert.equal(realpathSync(join(host, 'skills/one')), realpathSync(join(f.clone, 'skills/one')));
  }
  assert.ok(existsSync(join(f.env.CODEX_HOME, 'agents/worker.toml')));
  assert.ok(existsSync(join(f.env.CLAUDE_CONFIG_DIR, 'agents/worker.md')));
  f.write('skills/one/SKILL.md', 'updated');
  f.write('skills/two/SKILL.md', 'new');
  f.write('agents/claude/new-worker.md', 'new worker');
  f.commit('Update skills and worker profiles');
  const updated = f.run('--update');
  assert.equal(updated.status, 0, updated.stderr);
  for (const host of [f.env.CODEX_HOME, f.env.CLAUDE_CONFIG_DIR]) {
    assert.equal(readFileSync(join(host, 'skills/one/SKILL.md'), 'utf8'), 'updated');
    assert.ok(existsSync(join(host, 'skills/two/SKILL.md')));
  }
  assert.ok(existsSync(join(f.env.CLAUDE_CONFIG_DIR, 'agents/new-worker.md')));
});

test('single-host update keeps host selection and stops before linking if Git cannot update', t => {
  const f = fixture(t);
  assert.equal(f.run('codex').status, 0);
  f.write('skills/two/SKILL.md', 'new');
  f.commit('Add a skill');
  const update = f.run('--update', 'codex');
  assert.equal(update.status, 0, update.stderr);
  assert.ok(existsSync(join(f.env.CODEX_HOME, 'skills/two/SKILL.md')));
  assert.equal(existsSync(f.env.CLAUDE_CONFIG_DIR), false);

  writeFileSync(join(f.clone, 'skills/one/SKILL.md'), 'my local edit');
  f.write('skills/one/SKILL.md', 'incoming edit');
  f.commit('Edit the same file upstream');
  const blocked = f.run('--update', 'claude');
  assert.notEqual(blocked.status, 0);
  assert.equal(readFileSync(join(f.clone, 'skills/one/SKILL.md'), 'utf8'), 'my local edit');
  assert.equal(existsSync(f.env.CLAUDE_CONFIG_DIR), false);
});

test('removes the retired skill link owned by this checkout and preserves a foreign link', t => {
  const f = fixture(t);
  const name = 'pr-review-with-screenshots';
  const codexLink = join(f.env.CODEX_HOME, 'skills', name);
  const claudeLink = join(f.env.CLAUDE_CONFIG_DIR, 'skills', name);
  assert.equal(f.run().status, 0);
  symlinkSync(join(realpathSync(f.clone), 'skills', name), codexLink);
  symlinkSync(join(f.upstream, 'skills', name), claudeLink);
  assert.equal(f.run().status, 0);
  assert.equal(lstatSync(codexLink, { throwIfNoEntry: false }), undefined);
  assert.ok(lstatSync(claudeLink).isSymbolicLink());
});

test('a previous bean launcher works after update and fresh installs only link caffeine', t => {
  const f = fixture(t);
  const installed = f.run('codex');
  assert.equal(installed.status, 0, installed.stderr);
  const legacy = join(f.bin, 'bean');
  assert.equal(existsSync(legacy), false);
  symlinkSync(join(project, 'scripts/bean'), legacy);
  const old = spawnSync(legacy, ['where'], { env: f.env, encoding: 'utf8' });
  assert.equal(old.status, 0, old.stderr);
  assert.equal(old.stdout.trim(), realpathSync(project));
  assert.equal(realpathSync(legacy), realpathSync(join(project, 'scripts/caffeine')));
});

test('a pre-rename skill-mono link keeps working and update installs caffeine', t => {
  const f = fixture(t);
  mkdirSync(f.bin, { recursive: true });
  symlinkSync(join(f.clone, 'scripts/skill-mono'), join(f.bin, 'skill-mono'));
  const update = spawnSync('skill-mono', ['update', 'codex'], { cwd: f.dir, env: f.env, encoding: 'utf8' });
  assert.equal(update.status, 0, update.stderr);
  assert.match(update.stderr, /now called caffeine/);
  assert.equal(realpathSync(join(f.bin, 'caffeine')), realpathSync(join(f.clone, 'scripts/caffeine')));
  assert.equal(spawnSync('caffeine', ['where'], { env: f.env, encoding: 'utf8' }).stdout.trim(), realpathSync(f.clone));
});

test('caffeine --version follows its own Git checkout or the extracted archive', t => {
  const f = fixture(t);
  assert.equal(f.run('all').status, 0);
  const version = () => execFileSync('caffeine', ['--version'], { env: f.env, cwd: f.dir, encoding: 'utf8' }).trim();
  const head = f.git(f.clone, 'rev-parse', 'HEAD').toString().trim();
  assert.equal(version(), `Caffeine dev (${head.slice(0, 7)})`);
  rmSync(join(f.clone, '.git'), { recursive: true });
  writeFileSync(join(f.clone, '.node-runtime'), head + '\n');
  writeFileSync(join(f.clone, '.caffeine-version'), 'v0.1.0\n');
  assert.equal(version(), `Caffeine v0.1.0 (${head.slice(0, 7)})`);
});

test('a prebuilt archive needs its manifest and every listed chunk before linking', t => {
  const f = fixture(t);
  const pkg = f.clone;
  rmSync(join(f.clone, '.git'), { recursive: true });
  mkdirSync(join(pkg, 'runtime/chunks'), { recursive: true });
  writeFileSync(join(pkg, 'package.json'), '{"name":"caffeine"}');
  const incomplete = () => {
    const result = f.run('all');
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /runtime is incomplete/);
    assert.equal(existsSync(join(f.bin, 'caffeine')), false);
  };
  incomplete();
  writeFileSync(join(pkg, '.node-runtime'), 'abc123\nprofile=full\nruntime/chunks/caffeine-abcd1234.mjs\n');
  incomplete();
  writeFileSync(join(pkg, 'runtime/chunks/caffeine-abcd1234.mjs'), '');
  assert.equal(f.run('all').status, 0);
});

function copyRuntimeCommand(destination) {
  const manifest = readFileSync(join(project, '.node-runtime'), 'utf8').split('\n');
  const bundles = ['runtime/workers/runtime.mjs', ...manifest.filter(path => /^(runtime\/chunks\/|skills\/intake-task\/scripts\/caffeine-)/.test(path))];
  for (const file of bundles) {
    mkdirSync(dirname(join(destination, file)), { recursive: true });
    copyFileSync(join(project, file), join(destination, file));
  }
  return bundles;
}

test('fresh piped source install gives a runtime link hint without opening a prompt or writing settings', t => {
  const f = fixture(t);
  const bundles = copyRuntimeCommand(f.upstream);
  f.write('scripts/build-runtime.sh', [
    'set -eu', 'cd "$(dirname "$0")/.."', 'git rev-parse HEAD > .node-runtime',
    'printf "%s\\n" profile=full ' + bundles.join(' ') + ' >> .node-runtime',
  ].join('\n'));
  f.commit('Add the built runtime fixture');
  const upstream = { ...f.env, CAFFEINE_REPO: f.upstream };
  delete upstream.CAFFEINE_RUNTIME;
  const bootstrap = readFileSync(join(project, 'install.sh'));
  const path = join(f.env.XDG_CONFIG_HOME, 'caffeine', 'host.json');
  const install = (caffeineHome, overrides = {}) => spawnSync('sh', ['-s', '--', 'codex'], {
    input: bootstrap, cwd: f.dir, env: { ...upstream, CAFFEINE_HOME: caffeineHome, ...overrides },
    encoding: 'utf8', timeout: 10000,
  });
  const checkout = join(f.dir, 'installed');
  const fresh = install(checkout);
  assert.equal(fresh.status, 0, fresh.stderr);
  assert.match(fresh.stdout, /Runtime not linked\. Run caffeine runtime link\./);
  assert.doesNotMatch(fresh.stdout, /Default runtime/);
  assert.equal(existsSync(path), false);
  // Bootstrap upgrades take the update path even if the caller supplies an answer.
  const updateBeforeLink = install(checkout, { CAFFEINE_RUNTIME: 'herdr' });
  assert.equal(updateBeforeLink.status, 0, updateBeforeLink.stderr);
  assert.doesNotMatch(updateBeforeLink.stdout, /Default runtime|Runtime not linked/);
  assert.equal(existsSync(path), false);

  const direct = (args = [], overrides = {}) => spawnSync(join(checkout, 'install'), args, {
    env: { ...upstream, ...overrides }, cwd: f.dir, encoding: 'utf8', timeout: 10000,
  });
  const repeat = direct(['codex'], { CAFFEINE_RUNTIME: 'later' });
  assert.equal(repeat.status, 0, repeat.stderr);
  assert.doesNotMatch(repeat.stdout, /Default runtime|Runtime not linked|Deferred runtime setup/);
  assert.equal(existsSync(path), false);

  const runtimeLink = name => spawnSync(join(checkout, 'scripts/caffeine'), ['runtime', 'link', name], {
    env: upstream, cwd: f.dir, encoding: 'utf8', timeout: 10000,
  });
  const later = runtimeLink('later');
  assert.equal(later.status, 0, later.stderr);
  assert.match(later.stdout, /Deferred runtime setup/);
  const bytes = readFileSync(path);
  assert.deepEqual(JSON.parse(bytes), { schemaVersion: 1, runtime: { default: null, decided: true } });
  const again = direct(['codex'], { CAFFEINE_RUNTIME: 'herdr' });
  assert.equal(again.status, 0, again.stderr);
  assert.doesNotMatch(again.stdout, /Default runtime|Runtime not linked|Linked herdr/);
  assert.deepEqual(readFileSync(path), bytes);

  const link = runtimeLink('paseo');
  assert.equal(link.status, 0, link.stderr);
  const hash = () => createHash('sha256').update(readFileSync(path)).digest('hex');
  const before = hash();
  const updateAfterLink = direct(['--update', 'codex'], { CAFFEINE_RUNTIME: 'herdr' });
  assert.equal(updateAfterLink.status, 0, updateAfterLink.stderr);
  assert.doesNotMatch(updateAfterLink.stdout, /Default runtime|Runtime not linked|Linked herdr/);
  assert.equal(hash(), before);
});

function runInstaller(runner, env, terminal, cwd) {
  const options = { cwd, env: { ...env, SHELL: '/bin/sh', CP1_RUNNER: runner }, encoding: 'utf8',
    timeout: 5000, stdio: ['ignore', 'pipe', 'pipe'] };
  if (!terminal) return spawnSync(runner, [], options);
  const args = process.platform === 'darwin'
    ? ['-q', '/dev/null', runner]
    : ['-q', '-e', '-c', 'exec "$CP1_RUNNER"', '/dev/null'];
  return spawnSync('/usr/bin/script', args, options);
}

test('older upgrades skip runtime setup through every installer entry point', async t => {
  const git = '/usr/bin/git';
  const versions = [
    ['48e1f7a', 'caffeine', '.caffeine'],
    ['fd1f944', 'bean', '.coffee-bean'],
    ['4fc7ccf', 'skill-mono', '.skill-mono'],
  ];
  const upgradedFiles = ['install', 'scripts/install-skills.sh', 'scripts/caffeine', 'scripts/bean', 'scripts/skill-mono'];
  for (const [revision, launcher, directory] of versions) {
    const original = Object.fromEntries(['install', `scripts/${launcher}`, 'scripts/install-skills.sh'].map(path =>
      [path, execFileSync(git, ['show', `${revision}:${path}`], { cwd: project })]));
    for (const [entry, installed] of [
      ['launcher', true], ['direct', true], ['direct', false], ['bootstrap', true], ['bootstrap', false],
    ]) {
      for (const terminal of [true, false]) {
        const name = `${revision} ${entry} ${installed ? 'installed' : 'unlinked'} ${terminal ? 'PTY' : 'closed stdin'}`;
        await t.test(name, subtest => {
          const f = fixture(subtest);
          const checkout = join(f.env.HOME, directory);
          mkdirSync(f.env.HOME, { recursive: true });
          renameSync(f.clone, checkout);
          const env = { ...f.env, CP1_CHECKOUT: checkout, CP1_UPGRADE_ENTRY: entry, CP1_LAUNCHER: launcher };
          for (const key of ['CI', 'CAFFEINE_FIRST_INSTALL', 'CAFFEINE_SKIP_RUNTIME_SETUP', 'CAFFEINE_RUNTIME', 'COFFEE_BEAN_HOME'])
            delete env[key];
          // Exercise the documented default-directory migration for the installed bean.
          if (launcher === 'bean' && installed) delete env.CAFFEINE_HOME;
          else env.CAFFEINE_HOME = checkout;

          for (const [path, bytes] of Object.entries(original))
            writeFileSync(join(checkout, path), bytes, { mode: 0o755 });
          if (installed) {
            const first = spawnSync(join(checkout, 'install'), ['codex'], { cwd: f.dir, env, encoding: 'utf8' });
            assert.equal(first.status, 0, first.stderr);
            assert.ok(lstatSync(join(f.bin, launcher)).isSymbolicLink());
          }

          const afterPull = join(f.dir, 'after-pull');
          for (const path of upgradedFiles) {
            mkdirSync(dirname(join(afterPull, path)), { recursive: true });
            copyFileSync(join(project, path), join(afterPull, path));
          }
          copyFileSync(join(project, 'install.sh'), join(f.dir, 'bootstrap.sh'));
          const bundles = copyRuntimeCommand(checkout);
          const head = f.git(checkout, 'rev-parse', 'HEAD').toString().trim();
          writeFileSync(join(checkout, '.node-runtime'), [head, 'profile=full', ...bundles, ''].join('\n'));

          env.CP1_AFTER_PULL = afterPull;
          env.CP1_PULLED = join(f.dir, 'pulled');
          env.CP1_BOOTSTRAP = join(f.dir, 'bootstrap.sh');
          if (!terminal) env.CAFFEINE_RUNTIME = 'later';
          // The real older updater consumes --update and execs the replacement.
          writeFileSync(join(f.dir, 'tools/git'), [
            '#!/bin/sh', 'set -eu',
            'if [ "$#" -eq 4 ] && [ "$1" = -C ] && [ "$3" = pull ] && [ "$4" = --ff-only ]; then',
            '    cp "$CP1_AFTER_PULL/install" "$2/install"',
            '    cp "$CP1_AFTER_PULL"/scripts/* "$2/scripts/"',
            '    touch "$CP1_PULLED"',
            'else',
            `    exec ${git} "$@"`,
            'fi',
          ].join('\n'), { mode: 0o755 });

          const runner = join(f.dir, 'run-upgrade');
          writeFileSync(runner, [
            '#!/bin/sh', 'set -eu',
            'if [ -t 0 ] && [ -t 1 ] && { true </dev/tty; } 2>/dev/null; then echo "PTY ready"; fi',
            'case "$CP1_UPGRADE_ENTRY" in',
            '    direct) cd "$CP1_CHECKOUT"; exec ./install --update codex ;;',
            '    launcher) exec "$CP1_LAUNCHER" update codex ;;',
            '    bootstrap) exec sh "$CP1_BOOTSTRAP" codex ;;',
            'esac',
          ].join('\n'), { mode: 0o755 });
          const result = runInstaller(runner, env, terminal, f.dir);
          const output = result.stdout + result.stderr;
          assert.equal(result.status, 0, String(result.error ?? output));
          assert.equal(existsSync(env.CP1_PULLED), true, output);
          assert.ok(existsSync(join(env.CODEX_HOME, 'skills/one/SKILL.md')), output);
          assert.equal(realpathSync(join(f.bin, 'caffeine')), realpathSync(join(checkout, 'scripts/caffeine')));
          if (terminal) assert.match(output, /PTY ready/);
          assert.deepEqual({
            runtimeSetup: /Default runtime|Runtime not linked|Deferred runtime setup|Linked (paseo|herdr|orca) in/.test(output),
            hostSettings: existsSync(join(env.XDG_CONFIG_HOME, 'caffeine', 'host.json')),
          }, { runtimeSetup: false, hostSettings: false }, output);
        });
      }
    }
  }
});

test('only a fresh public install can offer runtime setup', async t => {
  for (const [name, terminal, prior, allowed] of [
    ['fresh public PTY', true, undefined, true],
    ['fresh public with answer', false, undefined, true],
    ['internal linker with answer', false, 'internal', false],
    ['public with legacy launcher', false, 'bean', false],
    ['public with existing checkout', false, 'checkout', false],
  ]) {
    await t.test(name, subtest => {
      const f = fixture(subtest);
      const bundles = copyRuntimeCommand(f.clone);
      const head = f.git(f.clone, 'rev-parse', 'HEAD').toString().trim();
      writeFileSync(join(f.clone, '.node-runtime'), [head, 'profile=full', ...bundles, ''].join('\n'));
      const env = { ...f.env, CP1_CHECKOUT: f.clone, CP1_INSTALL_ENTRY: prior === 'internal' ? 'scripts/install-skills.sh' : 'install' };
      for (const key of ['CI', 'CAFFEINE_FIRST_INSTALL', 'CAFFEINE_RUNTIME', 'CAFFEINE_HOME', 'COFFEE_BEAN_HOME'])
        delete env[key];
      if (!terminal) env.CAFFEINE_RUNTIME = 'later';
      if (prior === 'bean') {
        mkdirSync(f.bin, { recursive: true });
        symlinkSync(join(f.env.HOME, '.coffee-bean/scripts/bean'), join(f.bin, 'bean'));
      } else if (prior === 'checkout') {
        mkdirSync(join(f.env.HOME, '.coffee-bean/.git'), { recursive: true });
      }
      const runner = join(f.dir, 'run-install');
      writeFileSync(runner, [
        '#!/bin/sh', 'set -eu',
        'if [ -t 0 ] && [ -t 1 ] && { true </dev/tty; } 2>/dev/null; then echo "PTY ready"; fi',
        'exec "$CP1_CHECKOUT/$CP1_INSTALL_ENTRY" codex',
      ].join('\n'), { mode: 0o755 });
      const result = runInstaller(runner, env, terminal, f.dir);
      const output = result.stdout + result.stderr;
      assert.equal(result.status, 0, String(result.error ?? output));
      const host = join(env.XDG_CONFIG_HOME, 'caffeine', 'host.json');
      if (terminal) {
        assert.match(output, /PTY ready/);
        assert.match(output, /Default runtime.*Set up later/);
        assert.equal(existsSync(host), false, output);
      } else if (allowed) {
        assert.match(output, /Deferred runtime setup/);
        assert.deepEqual(JSON.parse(readFileSync(host, 'utf8')), {
          schemaVersion: 1, runtime: { default: null, decided: true },
        });
      } else {
        assert.doesNotMatch(output, /Default runtime|Runtime not linked|Deferred runtime setup/);
        assert.equal(existsSync(host), false, output);
      }
    });
  }
});

test('minimal bootstrap verifies the selected release before installing without Git, Bun or npm', t => {
  const f = fixture(t);
  const tools = join(f.dir, 'tools');
  const home = join(f.dir, 'custom minimal home');
  const name = 'caffeine-node-minimal.tar.gz';
  const source = f.clone;
  // Reuse the fixture checkout as an extracted runtime with the runtime command and a test job command.
  rmSync(join(source, '.git'), { recursive: true });
  const pkg = source;
  mkdirSync(join(pkg, 'runtime/workers'), { recursive: true });
  writeFileSync(join(pkg, 'runtime/workers/job.mjs'), 'console.log("minimal jobs")');
  const runtime = copyRuntimeCommand(pkg);
  writeFileSync(join(source, '.caffeine-version'), 'v1.2.3\n');
  const checksums = join(f.dir, 'SHA256SUMS');
  const pack = profile => {
    writeFileSync(join(pkg, '.node-runtime'), 'abcdef123\nprofile=' + profile + '\nruntime/workers/job.mjs\n' + runtime.join('\n') + '\n');
    execFileSync('tar', ['-czf', name, 'caffeine'], { cwd: f.dir });
    const sha = createHash('sha256').update(readFileSync(join(f.dir, name))).digest('hex');
    writeFileSync(checksums, '0'.repeat(64) + '  caffeine-node.tar.gz\n' + sha + '  ' + name + '\n');
  };
  for (const tool of ['git', 'bun', 'npm']) {
    writeFileSync(join(tools, tool), '#!/bin/sh\ntouch "$STUB_DIR/unexpected"\nexit 99\n', { mode: 0o755 });
  }
  writeFileSync(join(tools, 'curl'), [
    '#!/bin/sh', 'set -eu',
    'case "$4" in https://github.com/0xroylee/caffeine/releases/latest/download/*) ;; *) exit 22 ;; esac',
    'cp "$STUB_DIR/${4##*/}" "$6"',
  ].join('\n'), { mode: 0o755 });
  const env = { ...f.env, CAFFEINE_HOME: home, STUB_DIR: f.dir };
  delete env.CAFFEINE_REPO;
  delete env.COFFEE_BEAN_REPO;
  delete env.CAFFEINE_RUNTIME;
  const install = (overrides = {}) => spawnSync('sh', ['-s', '--', '--minimal', 'codex'], {
    input: readFileSync(join(project, 'install.sh')), cwd: f.dir, env: { ...env, ...overrides },
    encoding: 'utf8', timeout: 10000,
  });
  const rejected = reason => {
    const result = install();
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, reason);
    assert.equal(existsSync(home), false);
    assert.equal(existsSync(join(f.bin, 'caffeine')), false);
  };
  pack('full');
  rejected(/Expected a minimal/);
  pack('minimal');
  const valid = readFileSync(checksums, 'utf8');
  writeFileSync(checksums, valid + valid);
  rejected(/checksum mismatch/);
  writeFileSync(checksums, valid.replace(/^[0-9a-f]{64}  caffeine-node-minimal/m, '0'.repeat(64) + '  caffeine-node-minimal'));
  rejected(/checksum mismatch/);
  writeFileSync(checksums, valid);
  const result = install({ CAFFEINE_RUNTIME: 'later' });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Deferred runtime setup/);
  const list = JSON.parse(execFileSync('caffeine', ['runtime', 'list', '--json'], { env, encoding: 'utf8' }));
  assert.equal(list.decided, true);
  assert.equal(list.default, null);
  assert.deepEqual(list.runtimes.map(({ runtime, detected, reason }) => [runtime, detected, reason]), [
    ['paseo', false, 'paseo was not found on PATH.'],
    ['herdr', false, 'herdr was not found on PATH.'],
    ['orca', false, 'orca was not found on PATH.'],
  ]);
  assert.equal(execFileSync('caffeine', ['job', 'list'], { env, encoding: 'utf8' }).trim(), 'minimal jobs');
  assert.equal(existsSync(join(env.CODEX_HOME, 'skills/one/SKILL.md')), true);
  assert.equal(existsSync(env.CLAUDE_CONFIG_DIR), false);
  assert.match(install().stderr, /already exists/);
  assert.equal(existsSync(join(f.dir, 'unexpected')), false);
});

for (const [layout, profile] of [['coffee-bean', 'core-only'], ['caffeine', 'minimal']]) {
  test(`upgrading a pre-rename checkout keeps automation/${layout} outputs and listener state out of Git`, t => {
    const f = fixture(t);
    const automation = join(f.clone, 'automation');
    mkdirSync(automation);
    copyFileSync(join(project, '.gitignore'), join(f.clone, '.gitignore'));
    const left = ['node_modules/effect/index.js', '.node-runtime', 'lark/cli.mjs',
      'lark/node_modules/chat/index.js', 'lark/.env', 'lark/.env.local', 'lark/.state/run',
      'lark/.local/session', 'skills/intake-task/scripts/skill-scope.mjs', 'workers/job.mjs'];
    for (const file of [...left, 'src/custom.ts', 'lark/.env.example']) {
      const path = join(automation, layout, file);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, 'fixture');
    }
    const visible = f.git(f.clone, 'ls-files', '--others', '--exclude-standard', '--',
      `automation/${layout}`).toString().trim().split('\n');
    assert.deepEqual(visible, [`automation/${layout}/lark/.env.example`, `automation/${layout}/src/custom.ts`]);
  });

  test(`the first workspace update migrates the ${layout} ${profile} build once`, t => {
    const f = fixture(t);
    const legacy = join(f.clone, 'automation', layout);
    mkdirSync(legacy, { recursive: true });
    const previous = f.git(f.clone, 'rev-parse', 'HEAD').toString() +
      (layout === 'caffeine' ? 'profile=minimal\nworkers/job.mjs\n' : 'workflow/board.mjs\nworkers/job.mjs\n');
    writeFileSync(join(legacy, '.node-runtime'), previous);
    f.write('scripts/build-runtime.sh', [
      'set -eu',
      'cd "$(dirname "$0")/.."',
      'git rev-parse HEAD > .node-runtime',
      'echo "profile=$1" >> .node-runtime',
      'echo "built $1"',
    ].join('\n'));
    f.commit('Move the runtime to the workspace root');
    const upgrade = f.run('--update', 'codex');
    assert.equal(upgrade.status, 0, upgrade.stderr);
    assert.match(upgrade.stdout, new RegExp('built ' + profile));
    assert.equal(readFileSync(join(legacy, '.node-runtime'), 'utf8'), previous);

    const revision = f.git(f.clone, 'rev-parse', 'HEAD').toString();
    writeFileSync(join(f.clone, '.node-runtime'), revision + 'profile=full\n');
    f.write('skills/one/SKILL.md', 'new version');
    f.commit('Update after switching to full');
    const next = f.run('--update', 'codex');
    assert.equal(next.status, 0, next.stderr);
    assert.match(next.stdout, /built full/);
  });
}

test('existing handoffs keep their pinned skill paths across a workspace update', t => {
  const f = fixture(t);
  const skills = join(f.clone, 'automation/caffeine/skills');
  const intake = join(skills, 'intake-task');
  const publisher = join(intake, 'scripts/open-reviewed-pr.mjs');
  const files = ['deliver-task/SKILL.md', 'intake-task/SKILL.md', 'intake-task/references/review-to-pr.md'];
  for (const file of files) f.write('skills/' + file, file);
  f.commit('Move skills to the workspace root');
  assert.equal(f.run('--update').status, 0);
  assert.equal(existsSync(skills), false);

  mkdirSync(dirname(publisher), { recursive: true });
  writeFileSync(publisher, 'original');
  writeFileSync(join(skills, '../.node-runtime'), 'previous\nprofile=full\n');
  for (let i = 0; i < 2; i++) {
    const result = f.run();
    assert.equal(result.status, 0, result.stderr);
    for (const file of files)
      assert.equal(realpathSync(join(skills, file)), realpathSync(join(f.clone, 'skills', file)));
    assert.equal(readFileSync(publisher, 'utf8'), 'original');
  }
  unlinkSync(join(skills, 'deliver-task'));
  writeFileSync(join(skills, 'deliver-task'), 'local');
  assert.equal(f.run().status, 0);
  assert.equal(readFileSync(join(skills, 'deliver-task'), 'utf8'), 'local');
});
