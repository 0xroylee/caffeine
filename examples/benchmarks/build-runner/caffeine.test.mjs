import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fixture } from './runner.test.mjs';

test('Caffeine preview, twelve stand-in trials and compare', { timeout: 120000 }, () => {
  const f = fixture(); try {
    const dir = join(f.suite, '.caffeine/benchmarks/demo'), tasks = join(dir, 'tasks');
    rmSync(join(tasks, 'passing.yaml')); rmSync(join(tasks, 'already-passes.yaml'));
    for (const id of ['second', 'third']) copyFileSync(join(tasks, 'valid.yaml'), join(tasks, id + '.yaml'));
    writeFileSync(join(dir, 'suite.yaml'), 'name: Demo\nscopeMode: task\ntasks: [valid, second, third]\n');
    const setup = spawnSync(process.execPath, [join(import.meta.dirname, 'setup.mjs'), '--suite-repo', f.suite, '--suite', 'demo', '--source', f.repo, '--out', f.out,
      '--codex', join(f.fake, 'fake-codex.mjs'), '--bun', '/usr/bin/true', '--layout', f.layout, '--codex-home', join(f.root, 'codex')], { encoding: 'utf8' });
    assert.equal(setup.status, 0, setup.stderr); assert.equal((setup.stdout.match(/accepted/g) ?? []).length, 3);
    writeFileSync(join(f.fake, 'behavior.json'), JSON.stringify({ write: { 'value.mjs': 'export const value = 1;\n' }, delay: 500 }));
    const cli = resolve(import.meta.dirname, '../../../scripts/caffeine'), baseline = join(f.root, 'baseline.json'), candidate = join(f.root, 'candidate.json'), evidence = join(f.root, 'evidence.json');
    const env = { ...process.env, XDG_STATE_HOME: join(f.root, 'state'), XDG_CONFIG_HOME: join(f.root, 'config'), CAFFEINE_WORKER_STATE: join(f.root, 'workers') };
    execFileSync('/usr/bin/git', ['init', '-q', f.suite], { env });
    execFileSync('/usr/bin/git', ['-C', f.suite, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '--allow-empty', '-qm', 'fixture'], { env });
    const caffeine = (...args) => execFileSync(cli, args, { cwd: resolve(import.meta.dirname, '../../..'), env, encoding: 'utf8', timeout: 110000 });
    writeFileSync(baseline, caffeine('blueprint', 'preview', '--repo', f.suite, '--json'));
    caffeine('upgrade', 'propose', '--repo', f.suite, '--stage', 'build', '--prompt-file', join(import.meta.dirname, 'guidance.txt'), '--output', candidate);
    const args = ['--repo', f.suite, '--suite', 'demo', '--baseline', baseline, '--candidate', candidate, '--runner', join(f.out, 'run'), '--samples', '2'];
    const preview = JSON.parse(caffeine('bench', 'preview', ...args, '--json')); assert.equal(preview.trials, 12);
    caffeine('bench', 'run', ...args, '--output', evidence);
    assert.equal(JSON.parse(readFileSync(evidence)).rows.length, 12);
    caffeine('bench', 'compare', '--repo', f.suite, '--runner', join(f.out, 'run'), '--evidence', evidence);
    writeFileSync(join(f.fake, 'behavior.json'), JSON.stringify({ write: { 'blocked/file': 'x', 'append': 'x', 'acl-file': 'x' }, chmod: { blocked: 0 }, acl: ['acl-file'], uappnd: ['append'], exit: 1 }));
    const failedEvidence = join(f.root, 'failed-evidence.json');
    caffeine('bench', 'run', ...args, '--output', failedEvidence);
    const failedRows = JSON.parse(readFileSync(failedEvidence)).rows; assert.equal(failedRows.length, 12); assert.ok(failedRows.every(row => !row.result.firstPass));
  } finally { f.clean(); }
});
