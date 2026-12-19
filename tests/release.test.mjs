import "./state.mjs";
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { gzipSync } from 'node:zlib';
import { baseline, nextVersion, notes, readiness } from '../scripts/release/controller.mjs';

test('versions start at 0.1.0, compare numerically and reset smaller components', () => {
  assert.equal(nextVersion(null, 'major'), 'v0.1.0');
  assert.equal(nextVersion('v0.1.9', 'patch'), 'v0.1.10');
  assert.equal(nextVersion('v0.1.9', 'minor'), 'v0.2.0');
  assert.equal(nextVersion('v0.3.2', 'major'), 'v1.0.0');
  assert.equal(nextVersion('v1.9.9', 'major'), 'v2.0.0');
  assert.throws(() => nextVersion('v01.0.0', 'minor'));
  assert.throws(() => nextVersion(null, 'fix'));
  const releases = ['v0.9.3', 'v0.10.0'].map(tag_name => ({ tag_name, target_commitish: 'a' }));
  const tags = releases.map(r => ({ name: r.tag_name, commit: { sha: 'a' } }));
  assert.equal(baseline(releases, tags).tag_name, 'v0.10.0');
  assert.throws(() => baseline(releases, []), /Missing/);
  assert.throws(() => baseline([], tags), /without a release/);
  tags[0].commit.sha = 'b';
  assert.throws(() => baseline(releases, tags), /moved/);
});

test('release notes use merged PR titles and direct commits only since the previous release', t => {
  const cwd = mkdtempSync(join(tmpdir(), 'caffeine-notes-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], { cwd, encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'main');
  git('commit', '--allow-empty', '-qm', 'Old change');
  const previous = { tag_name: 'v0.1.0', target_commitish: git('rev-parse', 'HEAD') };
  assert.throws(() => notes(cwd, previous, 'HEAD'), /No new commits/);
  git('switch', '-qc', 'topic');
  git('commit', '--allow-empty', '-qm', 'Internal change');
  git('switch', '-q', 'main');
  git('merge', '--no-ff', '-qm', 'Merge pull request #42 from example/topic\n\nImprove setup', 'topic');
  git('commit', '--allow-empty', '-qm', 'Direct fix');
  const text = notes(cwd, previous, 'HEAD', 'Rerun install.');
  assert.match(text, /Improve setup \(#42\)/);
  assert.match(text, /Direct fix/);
  assert.match(text, /## Migration\n\nRerun install/);
  assert.doesNotMatch(text, /Internal change|Old change/);
});

test('readiness requires current main, a green push run and its required job', async () => {
  const sha = 'a'.repeat(40);
  const state = { commit: { sha }, workflow_runs: [{ id: 42, head_sha: sha, conclusion: 'success' }],
    jobs: [{ name: 'required', conclusion: 'success' }] };
  const api = async () => state;
  await readiness(api, sha);
  await assert.rejects(readiness(api, 'b'.repeat(40)), /main/);
  state.jobs[0].conclusion = 'skipped';
  await assert.rejects(readiness(api, sha), /required/);
  state.workflow_runs[0].conclusion = 'failure';
  await assert.rejects(readiness(api, sha), /CI/);
});

test('release smoke check limits downloads and expanded tar bytes independently', t => {
  const dir = mkdtempSync(join(tmpdir(), 'caffeine-archive-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const archive = join(dir, 'caffeine-node.tar.gz');
  for (const [data, reason, ...flags] of [
    [Buffer.alloc(576 * 1024 + 1), /Compressed release archive .* over 576 KiB/, '--minimal'],
    [gzipSync(Buffer.alloc(1920 * 1024 + 1)), /Expanded release archive .* over 1920 KiB/, '--minimal'],
    [Buffer.alloc(768 * 1024 + 1), /Compressed release archive .* over 768 KiB/],
    [gzipSync(Buffer.alloc(2560 * 1024 + 1)), /Expanded release archive .* over 2560 KiB/],
  ]) {
    writeFileSync(archive, data);
    const result = spawnSync('sh', [join(import.meta.dirname, '../scripts/release/smoke.sh'), ...flags, archive],
      { encoding: 'utf8', cwd: dir });
    assert.equal(result.status, 1);
    assert.match(result.stderr, reason);
  }
});

test('CI checks archive sizes without trying to install the archive', t => {
  const dir = mkdtempSync(join(tmpdir(), 'caffeine-size-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const archive = join(dir, 'size-only.gz');
  const smoke = join(import.meta.dirname, '../scripts/release/smoke.sh');
  for (const [profile, flags] of [['full', []], ['minimal', ['--minimal']]]) {
    // A valid gzip stream without a tar or installer can only pass the size check.
    writeFileSync(archive, gzipSync('size check'));
    const result = spawnSync('sh', [smoke, ...flags, '--size-only', archive], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    assert.ok(result.stdout.includes('(' + profile + ')'));
    writeFileSync(archive, 'broken gzip');
    assert.equal(spawnSync('sh', [smoke, ...flags, '--size-only', archive]).status, 1);
    writeFileSync(archive, gzipSync(Buffer.alloc(2560 * 1024 + 1)));
    assert.equal(spawnSync('sh', [smoke, ...flags, '--size-only', archive]).status, 1);
  }
});
