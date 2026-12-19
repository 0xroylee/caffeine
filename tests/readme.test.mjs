import "./state.mjs";
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
// The docs-only CI job runs this file before any workspace dependencies are installed.
import { createWorkflow, step } from '../packages/core/src/workflow/engine.ts';
import { capabilities } from '../packages/core/src/shared/runtime-selection.ts';
import { presets } from '../packages/core/src/workflow/presets.ts';

const root = new URL('../', import.meta.url);
const read = path => readFileSync(new URL(path, root), 'utf8');
const readme = read('README.md');
const reference = read('docs/cli-reference.md');
const repo = '0xroylee/caffeine';

test('README lists supported runtimes, harnesses, model examples and built-in presets', () => {
  const section = readme.slice(readme.indexOf('## Supported runtimes'), readme.indexOf('## Commands'));
  const rows = [...section.matchAll(/^\| <img src="[^"]+"[^>]*> \[([^\]]+)\]\([^)]+\) \| ([^|]+) \| ([^|]+) \|$/gm)];
  const hosts = rows.slice(0, Object.keys(capabilities).length);
  assert.deepEqual(hosts.map(([, name]) => name.toLowerCase()), Object.keys(capabilities));
  for (const [, name, , scope] of hosts) {
    assert.ok(capabilities[name.toLowerCase()].local && capabilities[name.toLowerCase()].delivery);
    assert.match(scope, name === 'Paseo' ? /fork/ : /fresh branch in the issue's repository/i);
  }
  const harnesses = rows.slice(hosts.length);
  assert.deepEqual(harnesses.map(([, name]) => name), ['Claude Code', 'Codex', 'Pi']);
  for (const [, , models] of harnesses) assert.match(models, /<img .*?> (Claude|GPT)/);
  assert.match(section, /Use Sonnet for native Claude Code review/);
  const table = readme.slice(readme.indexOf('### Built-in Blueprint presets'), readme.indexOf('## Benchmark'));
  assert.match(table, /^\| Name \| Description \| Purpose \|$/m);
  const names = [...table.matchAll(/^\| `(\w+)` \| [^|]+ \| [^|]+ \|$/gm)].map(([, name]) => name);
  assert.deepEqual(names, presets.map(preset => preset.name));
});

test('the runtime guide distinguishes live and simulated verification for each preset', () => {
  const guide = read('docs/runtime-adapter-plan.md');
  const presetRows = [...guide.matchAll(/^\| `(delivery|review|triage)` \| [^|]+\| (.*) \| (.*) \| (.*) \|$/gm)];
  assert.deepEqual(presetRows.map(([, name]) => name), presets.map(preset => preset.name));
  for (const [, preset, paseo, herdr, orca] of presetRows) {
    assert.match(orca, /tested with a controlled double/i);
    assert.doesNotMatch(orca, /\blive\b/i);
    if (preset === 'delivery') {
      assert.match(paseo, /live github PR.*local delivery.*simulated host/i);
      assert.match(herdr, /live local delivery.*local Git remote and file publisher/i);
      assert.match(herdr, /GitHub tested with a controlled double/i);
      assert.doesNotMatch(herdr, /GitHub.*\blive\b/i);
    } else {
      assert.match(paseo, /tested with simulated hosts/i);
      assert.match(herdr, /tested live through a linked default/i);
    }
  }
});

for (const path of ['README.md', 'docs/cli-reference.md', 'docs/install-workdesk.md', 'docs/executable-blueprints.md']) {
  test(`${path} links, heading anchors and artwork resolve`, () => checkLinks(path));
}

function checkLinks(path) {
  const page = new URL(path, root);
  const links = read(path).matchAll(/\]\(([^)\s]+)\)|\b(?:src|srcset|href)="([^"]+)"/g);
  for (const [, markdown, html] of links) {
    const target = markdown ?? html;
    if (/^(?:https?:|mailto:)/.test(target)) continue;
    const [relative, fragment] = target.split('#');
    const file = new URL(relative, page);
    assert.ok(existsSync(file), `Missing target: ${target}`);
    if (!fragment) continue;
    const source = readFileSync(file, 'utf8');
    if (source.includes(`id="${fragment}"`)) continue;
    const headings = [...source.matchAll(/^#{1,6} +(.+)$/gm)].map(([, title]) =>
      title.trim().toLowerCase().replace(/[^\p{L}\p{N} _-]/gu, '').replaceAll(' ', '-'));
    assert.ok(headings.includes(decodeURIComponent(fragment)), `Missing README anchor: ${target}`);
  }
}

test('quick start and installer use the canonical repository', () => {
  const install = read('install.sh');
  const url = `https://raw.githubusercontent.com/${repo}/main/install.sh`;
  const clone = `https://github.com/${repo}.git`;
  assert.ok(readme.includes(`curl -fsSL ${url} | sh`), 'Check the quick-start install URL');
  assert.ok(reference.includes(`curl -fsSL ${url} | sh`), 'Check the CLI reference install URL');
  assert.ok(reference.includes(`git clone ${clone} && cd caffeine`), 'Check clone instructions');
  assert.ok(install.includes(`COFFEE_BEAN_REPO:-${clone}`), 'Check the installer default');
});

test('the README and setup guide offer the same copyable chat prompt', () => {
  const path = 'docs/install-workdesk.md';
  const url = `https://github.com/${repo}/raw/main/${path}`;
  function setupPrompt(source) {
    const blocks = [...source.matchAll(/^```text\r?\n([\s\S]*?)^```/gm)];
    const prompts = blocks.map(([, body]) => body.trim()).filter(body => body.includes(url));
    assert.equal(prompts.length, 1, `Expected one text block with ${url}`);
    return prompts[0];
  }
  const quickStart = readme.slice(readme.indexOf('## Quick start'), readme.indexOf('## Blueprint'));
  assert.equal(setupPrompt(quickStart), setupPrompt(read(path)));
  const prompts = [...quickStart.matchAll(/^```text\r?\n([\s\S]*?)^```/gm)];
  assert.equal(prompts.length, 2);
  assert.match(prompts[1][1], /intake-task.*intake-only/);
});

test('README command names agree with caffeine help and the recovery script', () => {
  // Read the help once. Never run snippets supplied by a Markdown file.
  const help = execFileSync(fileURLToPath(new URL('scripts/caffeine', root)), ['--help'], { encoding: 'utf8' });
  const commands = [...help.matchAll(/^\s*(?:Usage: )?caffeine (\w+) (.*)$/gm)];
  const catalog = readme.slice(readme.indexOf('## Commands'), readme.indexOf('## Documentation'));
  const listed = new Set([...catalog.matchAll(/^\| `caffeine ([^`]+)` \| [^|]+ \|$/gm)].map(([, name]) => name));
  for (const [, command] of commands) {
    assert.ok([...listed].some(entry => entry.split(' ')[0] === command), 'Missing command: ' + command);
  }
  for (const [, group, actions] of help.matchAll(/^\s*caffeine (route|delivery|checkpoint|blueprint|runtime|bench|upgrade|performance|workflow paseo) (.+)$/gm)) {
    for (const action of actions.split(' [')[0].split(' | ').flatMap(part => part.split(' ')[0].split('|'))) {
      assert.ok(listed.has(group + ' ' + action), 'Missing action: ' + group + ' ' + action);
    }
  }
  // The docs job runs before the compiled job command exists.
  const jobHelp = read('apps/cli/src/job-main.ts');
  for (const [, action] of jobHelp.matchAll(/^  caffeine job (\w+)/gm)) assert.ok(listed.has('job ' + action));
  for (const name of ['--help', '--version', 'plugin slack listen', 'plugin lark listen', 'score --pr N', 'score report']) assert.ok(listed.has(name));
  for (const [, example] of [readme, reference].join('\n').matchAll(/(?:^|`)caffeine ([^`\n]+)(?=`|$)/gm)) {
    if (example === '--help') continue;
    if (example === '--version') {
      assert.match(help, /^\s*caffeine --version$/m);
      continue;
    }
    const [command, ...args] = example.split(' ');
    const usage = commands.find(([, name]) => name === command)?.[2];
    assert.ok(usage, `Unknown README command: caffeine ${command}`);
    if (['workflow', 'runtime', 'route', 'delivery', 'performance', 'blueprint', 'checkpoint'].includes(command)) {
      // Help lists both "ls|verify|pick" and "import FILE | report ...".
      const names = usage.split(' | ').flatMap(part => part.split(' ')[0].split('|'));
      assert.ok(names.includes(args[0]), `Check README subcommand: caffeine ${example}`);
      if (command === 'workflow') {
        assert.ok(usage.split(' ')[1].split('|').includes(args[1]), `Check workflow action: caffeine ${example}`);
        for (const flag of ['--run', '--settings']) {
          assert.ok(args.includes(flag) || (listed.has(example) && catalog.includes(flag + ' ')), `Missing ${flag}: caffeine ${example}`);
        }
      }
    }
  }
  assert.ok(readme.includes('`bun run test:recovery`'), 'Document the focused recovery command');
  assert.ok(JSON.parse(read('package.json')).scripts['test:recovery']);
});

test('README shows the core before setup and both illustrated loops in light and dark themes', () => {
  const visible = readme.replace(/<details>[\s\S]*?<\/details>/g, '');
  for (const [name, start, end] of [
    ['core-workflow', '<h1', '## Quick start'],
    ['delivery-loop', '## Blueprint', '## Benchmark'],
    ['benchmark-upgrade-loop', '## Benchmark', '## Supported runtimes'],
  ]) {
    const section = visible.slice(visible.indexOf(start), visible.indexOf(end));
    assert.ok(section.includes(`srcset="brand/social/${name}-dark.svg"`), name);
    assert.ok(section.includes(`src="brand/social/${name}.svg" alt="`), name);
  }
});

test('README delivery diagram follows the default blueprint and checkpoint loop', () => {
  const flow = createWorkflow({ checkpoints: ['one', 'two'], runtime: 'paseo', target: 'pr', requiredChecks: [] });
  const expected = [];
  for (const [stage, { next }] of Object.entries(flow.blueprint.stages)) {
    for (const [outcome, destination] of Object.entries(next)) {
      if (destination === 'end') continue;
      const label = stage === 'review' && outcome === 'pass' ? 'Final pass'
        : outcome === 'missing' ? 'Missing evidence' : outcome === 'fail' ? 'Fail' : 'Pass';
      expected.push([stage, destination, label]);
    }
  }
  let current = flow;
  for (const stage of ['plan', 'build', 'checks', 'review']) {
    assert.equal(current.stage, stage);
    current = step(current, 'pass', stage === 'plan' ? undefined : 'a'.repeat(40));
  }
  expected.push(['review', current.stage, 'Next checkpoint']);
  for (const suffix of ['', '-dark']) {
    const diagram = read(`brand/social/delivery-loop${suffix}.svg`);
    const arrows = diagram.matchAll(/<g data-from="(\w+)" data-to="(\w+)" aria-label="([^"]+)"><path /g);
    const edges = Array.from(arrows, match => match.slice(1));
    assert.deepEqual(edges.sort(), expected.sort(), 'Update the delivery arrows in brand/scripts/build.mjs');
  }
});
