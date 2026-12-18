import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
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
  const env = { ...process.env, HOME: home, PATH: [bin, tools, '/usr/bin', '/bin'].join(':'), CODEX_HOME: join(dir, 'codex'), CLAUDE_CONFIG_DIR: join(dir, 'claude') };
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

test('installed board uses the caller directory for relative paths', t => {
  const f = fixture(t);
  const pkg = join(f.clone, 'automation/caffeine');
  mkdirSync(join(pkg, 'workflow'), { recursive: true });
  mkdirSync(join(pkg, 'workers'), { recursive: true });
  const bundles = ['workflow/board.mjs', 'workflow/checkpoint.mjs', 'workers/job.mjs'];
  for (const bundle of bundles) {
    copyFileSync(join(project, 'automation/caffeine', bundle), join(pkg, bundle));
  }
  writeFileSync(join(pkg, '.node-runtime'), f.git(f.clone, 'rev-parse', 'HEAD').toString() + bundles.join('\n') + '\n');
  mkdirSync(join(pkg, 'scripts'));
  writeFileSync(join(pkg, 'scripts/build-runtime.sh'), 'exit 97\n');
  const installed = f.run();
  assert.equal(installed.status, 0, installed.stderr);
  const caller = join(f.dir, 'product checkout');
  mkdirSync(caller);
  const env = { PATH: f.env.PATH, HOME: f.env.HOME };
  const run = (cmd, args) => spawnSync(cmd, args, { cwd: caller, env, encoding: 'utf8' });
  writeFileSync(join(caller, 'custom board.yaml'), [
    'schemaVersion: 1', 'roles: {operator: Operator}', 'stages:',
    '  done: {label: Delivered, roles: [operator], summary: Caller blueprint}', ''
  ].join('\n'));
  for (const flags of [[], ['--blueprint', 'custom board.yaml']]) {
    const args = [...flags, '--snapshot'];
    const direct = run(process.execPath, [join(pkg, 'workflow/board.mjs'), ...args]);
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
  assert.doesNotMatch(preview.stdout, /Lark|開始實作/);
  assert.match(preview.stdout, /Plan.*Build.*Checks.*Review.*Next checkpoint.*Build/s);
  const checkpoint = run('caffeine', ['checkpoint', '--help']);
  assert.equal(checkpoint.status, 0, checkpoint.stderr);
  assert.match(checkpoint.stdout, /caffeine checkpoint save/);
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
  const script = 'automation/caffeine/scripts/build-runtime.sh';
  const builder = version => [
    '#!/bin/sh',
    'set -eu',
    'cd "$(dirname "$0")/.."',
    'mkdir -p workers',
    `printf "build ${version}\\n" > workers/job.mjs`,
    'git rev-parse HEAD > .node-runtime',
    'printf "workers/job.mjs\\n" >> .node-runtime',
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
  assert.equal(readFileSync(join(f.clone, 'automation/caffeine/workers/job.mjs'), 'utf8'), 'build 2\n');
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
  mkdirSync(join(f.clone, 'automation/caffeine'), { recursive: true });
  writeFileSync(join(f.clone, 'automation/caffeine/.node-runtime'), head + '\n');
  writeFileSync(join(f.clone, '.caffeine-version'), 'v0.1.0\n');
  assert.equal(version(), `Caffeine v0.1.0 (${head.slice(0, 7)})`);
});
