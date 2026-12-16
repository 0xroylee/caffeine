import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createWorkflow, step } from '../automation/coffee-bean/src/workflow/engine.ts';

const root = new URL('../', import.meta.url);
const read = path => readFileSync(new URL(path, root), 'utf8');
const readme = read('README.md');
const repo = '0xroylee/coffee-bean-factory';

test('README places fixture limit alongside supported models', () => {
  const line = readme.split('\n').find(row => row.startsWith('| **Models**'));
  assert.ok(line);
  const cells = line.split('|');
  assert.ok(cells[2]?.includes('OpenCode route verification is tested on fixtures only.'));
  assert.equal(cells[3]?.trim(), '');
});

test('README local links, heading anchors and artwork resolve', () => {
  const links = readme.matchAll(/\]\(([^)\s]+)\)|\b(?:src|srcset|href)="([^"]+)"/g);
  for (const [, markdown, html] of links) {
    const target = markdown ?? html;
    if (/^(?:https?:|mailto:)/.test(target)) continue;
    const [path, fragment] = target.split('#');
    const file = path || 'README.md';
    assert.ok(existsSync(new URL(file, root)), `Missing README target: ${target}`);
    if (!fragment) continue;
    const source = read(file);
    if (source.includes(`id="${fragment}"`)) continue;
    const headings = [...source.matchAll(/^#{1,6} +(.+)$/gm)].map(([, title]) =>
      title.trim().toLowerCase().replace(/[^\p{L}\p{N} _-]/gu, '').replaceAll(' ', '-'));
    assert.ok(headings.includes(decodeURIComponent(fragment)), `Missing README anchor: ${target}`);
  }
});

test('quick start and installer use the canonical repository', () => {
  const install = read('install.sh');
  const url = `https://raw.githubusercontent.com/${repo}/main/install.sh`;
  const clone = `https://github.com/${repo}.git`;
  assert.ok(readme.includes(`curl -fsSL ${url} | sh`), 'Check the quick-start install URL');
  assert.ok(readme.includes(`git clone ${clone} && cd coffee-bean-factory`), 'Check clone instructions');
  assert.ok(install.includes(`COFFEE_BEAN_REPO:-${clone}`), 'Check the installer default');
});

test('README command names agree with bean help and the recovery script', () => {
  // Read the help once. Never run snippets supplied by a Markdown file.
  const help = execFileSync(fileURLToPath(new URL('scripts/bean', root)), ['--help'], { encoding: 'utf8' });
  const commands = [...help.matchAll(/^\s*(?:Usage: )?bean (\w+) (.*)$/gm)];
  for (const [, example] of readme.matchAll(/(?:^|`)bean ([^`\n]+)(?=`|$)/gm)) {
    if (example === '--help') continue;
    if (example === '--version') {
      assert.match(help, /^\s*bean --version$/m);
      continue;
    }
    const [command, ...args] = example.split(' ');
    const usage = commands.find(([, name]) => name === command)?.[2];
    assert.ok(usage, `Unknown README command: bean ${command}`);
    if (['workflow', 'runtime', 'route', 'delivery', 'performance', 'blueprint', 'checkpoint'].includes(command)) {
      // Help lists both "ls|verify|pick" and "import FILE | report ...".
      const names = usage.split(' | ').flatMap(part => part.split(' ')[0].split('|'));
      assert.ok(names.includes(args[0]), `Check README subcommand: bean ${example}`);
      if (command === 'workflow') {
        assert.ok(usage.split(' ')[1].split('|').includes(args[1]), `Check workflow action: bean ${example}`);
        for (const flag of ['--run', '--settings']) assert.ok(args.includes(flag), `Missing ${flag}: bean ${example}`);
      }
    }
  }
  assert.ok(readme.includes('`bun run test:recovery`'), 'Document the focused recovery command');
  assert.ok(JSON.parse(read('automation/coffee-bean/package.json')).scripts['test:recovery']);
});

test('README delivery diagram follows the default blueprint and checkpoint loop', () => {
  const [, diagram] = readme.match(/## How it works\n[\s\S]*?```mermaid\n([\s\S]*?)```/) ?? [];
  assert.ok(diagram, 'Missing delivery diagram');
  const edges = diagram.replace(/\["[^"]*"\]/g, '').split('\n')
    .map(line => line.trim()).filter(line => line.includes('-->'));
  const flow = createWorkflow({ checkpoints: ['one', 'two'], runtime: 'paseo', target: 'pr', requiredChecks: [] });
  const expected = [];
  for (const [stage, { next }] of Object.entries(flow.blueprint.stages)) {
    for (const [outcome, destination] of Object.entries(next)) {
      if (destination === 'end') continue;
      const label = stage === 'review' && outcome === 'pass' ? 'Final pass'
        : outcome === 'missing' ? 'Missing evidence' : outcome === 'fail' ? 'Fail' : 'Pass';
      const arrow = Object.keys(next).length === 1 ? '-->' : `-->|${label}|`;
      expected.push(`${stage} ${arrow} ${destination}`);
    }
  }
  let current = flow;
  for (const stage of ['plan', 'build', 'checks', 'review']) {
    assert.equal(current.stage, stage);
    current = step(current, 'pass', stage === 'plan' ? undefined : 'a'.repeat(40));
  }
  expected.push(`review -->|Next checkpoint| ${current.stage}`);
  assert.deepEqual(edges.sort(), expected.sort(), 'Update the default delivery diagram in README.md');
});
