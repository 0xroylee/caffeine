import "./state.mjs";
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../skills/deliver-task/scripts/review-context.mjs', import.meta.url));
const hash = bytes => createHash('sha256').update(bytes).digest('hex');

test('reconstructs tracked and untracked changes, surfaces unchanged consumers and refuses unverified input', t => {
  const temp = fs.mkdtempSync(path.join(tmpdir(), 'packet-test-'));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const repo = path.join(temp, 'repo');
  fs.mkdirSync(repo);
  const git = (...args) => execFileSync('git', ['-C', repo, ...args]);
  const write = (name, data) => fs.writeFileSync(path.join(repo, name), data);
  git('init', '-q', '--template=');
  write('layout.css', '.card { width: 50%; }\n');
  write('player.tsx', '<main className="card" />\n');
  write('parent.tsx', '<section className="card" />\n');
  write('data.bin', Buffer.from([0, 1, 2]));
  git('add', '.');
  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'Base');
  const base = git('rev-parse', 'HEAD').toString().trim();

  function freeze(label) {
    const dir = path.join(temp, label);
    const untracked = path.join(dir, 'untracked');
    fs.mkdirSync(untracked, { recursive: true });
    const diff = git('diff', '--binary', base);
    const sha = createHash('sha256').update(diff);
    const names = git('ls-files', '--others', '--exclude-standard', '-z').toString().split('\0').filter(Boolean).sort();
    for (const name of names) {
      const bytes = fs.readFileSync(path.join(repo, name));
      fs.writeFileSync(path.join(untracked, name), bytes);
      sha.update(hash(bytes) + '  ' + name + '\n');
    }
    const id = sha.digest('hex');
    for (const [name, data] of Object.entries({ base, sha256: id, 'tracked.diff': diff }))
      fs.writeFileSync(path.join(dir, name), data);
    return { dir, id };
  }
  write('temporary case', 'remove this\n');
  const prev = freeze('previous');
  fs.unlinkSync(path.join(repo, 'temporary case'));
  write('new case', 'added by fix\n');
  write('data.bin', Buffer.from([0, 255, 1]));
  write('layout.css', '.card > section { width: 100%; }\n');
  const curr = freeze('current');
  const report = path.join(temp, 'review.md');
  fs.writeFileSync(report, 'Verified previous candidate ' + prev.id);
  const out = path.join(temp, 'packet');
  function run(dest, id = curr.id) {
    return spawnSync(process.execPath, [cli, prev.dir, curr.dir, '--repo', repo, '--current-id', id,
      '--report', report, '--blocker', 'Verify width', '--evidence', report, '--out', dest], { encoding: 'utf8' });
  }

  const cleanIndex = git('ls-files', '--stage');
  const result = run(out);
  assert.equal(result.status, 0, result.stderr);
  const packet = JSON.parse(result.stdout);
  assert.deepEqual(packet.changedPaths, ['data.bin', 'layout.css', 'new case', 'temporary case']);
  const card = packet.cssLeads.literalTemplateMatches.find(hit => hit.class === 'card');
  assert.deepEqual(card.examples, ['parent.tsx', 'player.tsx']);
  git('apply', '--check', '--reverse', packet.diff);
  assert.deepEqual(git('ls-files', '--stage'), cleanIndex);
  assert.equal(hash(fs.readFileSync(path.join(repo, 'data.bin'))), hash(Buffer.from([0, 255, 1])));
  assert.equal(run(out).status, 1);
  assert.ok(fs.statSync(packet.diff).isFile());

  const reject = () => {
    const dest = path.join(temp, 'invalid');
    const r = run(dest);
    assert.equal(r.status, 1);
    assert.equal(JSON.parse(r.stderr).mode, 'full-review');
    assert.equal(fs.existsSync(dest), false);
  };
  assert.equal(run(path.join(repo, 'in-worktree')).status, 1);
  assert.equal(run(path.join(temp, 'wrong-id'), prev.id).status, 1);
  fs.writeFileSync(report, 'Different review'); reject();
  fs.writeFileSync(report, prev.id);
  fs.writeFileSync(path.join(curr.dir, 'base'), '0'.repeat(40)); reject();
  fs.writeFileSync(path.join(curr.dir, 'base'), base);
  fs.appendFileSync(path.join(curr.dir, 'untracked/new case'), 'unfrozen'); reject();
});

const portabilityCases = [
  {
    name: 'service contract across languages',
    files: { 'price.py': 'def quote_total(amount):\n    return amount\n\nroutes = {"/quote-total": quote_total}\n', 'consumer.rs': 'const ENDPOINT: &str = "/quote-total";\n', 'contract.yaml': 'route: /quote-total\n' },
    changed: { 'price.py': 'def quote_total(amount):\n    return round(amount, 2)\n\nroutes = {"/quote-total": quote_total}\n' },
    term: '/quote-total', consumers: ['consumer.rs', 'contract.yaml', 'price.py'],
  },
  {
    name: 'CLI flag in a shell automation',
    files: { 'cli.go': 'package main\nimport "flag"\nfunc main() { flag.Bool("dry-run", false, "preview"); flag.Parse() }\n', 'automation.sh': 'widget --dry-run input\n' },
    changed: { 'cli.go': 'package main\nimport "flag"\nfunc main() { flag.Bool("dry-run", false, "preview without writing"); flag.Parse() }\n' },
    term: '--dry-run', consumers: ['automation.sh'],
  },
  {
    name: 'documentation with a changed guide',
    files: { 'README.md': '[How to export](guide.md)\n', 'guide.md': '# Export\nRun export.\n' },
    changed: { 'guide.md': '# Export\nRun export once.\n' },
    consumers: ['README.md'],
  },
  {
    name: 'configuration shared by two jobs',
    files: { 'policy.toml': 'retry_limit = 1\n', 'queue.sql': 'SELECT retry_limit FROM policy;\n', 'worker.hcl': 'limit = local.retry_limit\n' },
    changed: { 'policy.toml': 'retry_limit = 2\n' },
    term: 'retry_limit', consumers: ['queue.sql', 'worker.hcl', 'policy.toml'],
  },
  {
    name: 'binary-only asset',
    files: { 'icons.bin': Buffer.from([0, 1, 2]) },
    changed: { 'icons.bin': Buffer.from([0, 1, 3]) },
    consumers: [],
  },
];

for (const spec of portabilityCases) {
  test('summarizes ' + spec.name + ' without UI files or project dependencies', t => {
    const root = fs.mkdtempSync(path.join(tmpdir(), 'review-portability-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const repo = path.join(root, 'worktree');
    fs.mkdirSync(repo);
    const git = (...args) => execFileSync('git', ['-C', repo, ...args]);
    const writeFiles = files => {
      for (const [name, data] of Object.entries(files)) fs.writeFileSync(path.join(repo, name), data);
    };
    git('init', '-q', '--template=');
    writeFiles(spec.files);
    git('add', '.');
    git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'Baseline');
    const base = git('rev-parse', 'HEAD').toString().trim();
    const freezeTracked = name => {
      const dest = path.join(root, name);
      fs.mkdirSync(path.join(dest, 'untracked'), { recursive: true });
      const patch = git('diff', '--binary', base);
      fs.writeFileSync(path.join(dest, 'tracked.diff'), patch);
      fs.writeFileSync(path.join(dest, 'base'), base);
      fs.writeFileSync(path.join(dest, 'sha256'), hash(patch));
      return hash(patch);
    };
    const prior = freezeTracked('before');
    writeFiles(spec.changed);
    const current = freezeTracked('after');
    // A live consumer edited after the freeze must never leak into the packet.
    writeFiles({ 'unrelated.txt': spec.term || Object.keys(spec.changed)[0] });
    const report = path.join(root, 'report');
    fs.writeFileSync(report, 'Previous candidate ' + prior);
    const args = [cli, path.join(root, 'before'), path.join(root, 'after'), '--repo', repo, '--current-id', current,
      '--report', report, '--blocker', 'Preserve the supported outcome', '--evidence', report, '--out', path.join(root, 'out')];
    if (spec.term) args.push('--ref=' + spec.term, '--ref=missing.literal[1]');
    const run = spawnSync(process.execPath, args, { encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr);
    const packet = JSON.parse(run.stdout);
    assert.equal(packet.mode, 'correction');
    assert.deepEqual(packet.changedPaths, Object.keys(spec.changed));
    assert.equal(packet.cssLeads, undefined);
    const term = spec.term || Object.keys(spec.changed)[0];
    const hit = packet.referenceLeads.hits.find(h => h.term === term);
    assert.deepEqual(hit?.examples ?? [], spec.consumers);
    if (spec.term) assert.equal(packet.referenceLeads.hits.find(h => h.term === 'missing.literal[1]').count, 0);
    git('apply', '--reverse', '--check', packet.diff);
  });
}
