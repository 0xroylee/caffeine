import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { git, hash, mergedHidden, prepare, runHidden, taskRefs, trustedTestBlobs } from './cases.mjs';

const args = process.argv.slice(2), options = {};
for (let i = 0; i < args.length; i += 2) {
  if (!args[i].startsWith('--') || !args[i + 1]) throw Error('Expected --option value');
  options[args[i].slice(2)] = args[i + 1];
}
for (const key of ['suite-repo', 'suite', 'source', 'out']) if (!options[key]) throw Error('Missing --' + key);
const which = name => execFileSync('/usr/bin/which', [name], { encoding: 'utf8' }).trim();
const absolute = path => resolve(path);
const out = absolute(options.out), source = absolute(options.source), here = dirname(fileURLToPath(import.meta.url));
mkdirSync(join(out, 'cases'), { recursive: true });
const node = process.execPath, codex = absolute(options.codex ?? which('codex')), gitPath = absolute(options.git ?? which('git'));
const bun = absolute(options.bun ?? which('bun'));
const config = { node, codex, git: gitPath, bun, source, home: absolute(options.home ?? process.env.HOME),
  codexHome: absolute(options['codex-home'] ?? join(process.env.HOME, '.codex')),
  path: [...new Set([dirname(node), dirname(codex), dirname(bun), dirname(gitPath), '/usr/bin', '/bin'])].join(':'),
  model: 'gpt-6.1-terra', effort: 'high', tokenCap: 150000, hardStopMs: 270000,
  cases: join(out, 'cases'), logs: join(out, 'logs'), ledger: join(out, 'calls.jsonl'),
  layout: options.layout ? JSON.parse(readFileSync(absolute(options.layout), 'utf8')) : {
    cwd: '.', legacyCwd: 'automation/caffeine', setup: [[bun, 'install', '--offline', '--frozen-lockfile'], [bun, 'run', 'build']],
    build: [[bun, 'run', 'build']], test: [bun, 'test', '--reporter=junit', '--reporter-outfile={xml}', '{files}'],
    exclude: ['automation/caffeine/dist'] } };
if (options['spend-limit']) config.spendLimit = Number(options['spend-limit']);
const suiteDir = join(absolute(options['suite-repo']), '.caffeine', 'benchmarks', options.suite, 'tasks');
const temporary = mkdtempSync(join(tmpdir(), 'caffeine-cases-'));
try {
  for (const filename of readdirSync(suiteDir).filter(x => x.endsWith('.yaml')).sort()) {
    const id = filename.slice(0, -5), dest = join(config.cases, id + '.json');
    rmSync(dest, { force: true });
    try {
      const { start, merged } = taskRefs(readFileSync(join(suiteDir, filename), 'utf8'));
      const hidden = mergedHidden(config, start, merged);
      const trusted = trustedTestBlobs(config, start);
      if (!Object.keys(hidden).length) throw Error('no hidden tests');
      const results = [];
      for (const [index, rev] of [start, merged].entries()) {
        const tree = join(temporary, id + '-' + index); await prepare(config, tree, rev, { startingTests: trusted });
        const before = performance.now();
        const report = join(temporary, id + '-' + index + '-report'); mkdirSync(report);
        const result = await runHidden(config, tree, hidden, join(report, 'junit.xml'), join(temporary, id + '-' + index + '.log'), Infinity, true, trusted);
        results.push({ tests: result.tests, ms: Math.ceil(performance.now() - before) });
      }
      const [baseline, target] = results, total = [...target.tests.keys()];
      if (!total.length || [...target.tests.values()].some(p => !p)) throw Error('hidden tests do not all pass at merge');
      const passedAtStart = total.filter(k => baseline.tests.get(k) === true);
      const targets = total.filter(k => baseline.tests.get(k) !== true);
      if (!targets.length) throw Error('hidden tests pass at start');
      if (target.ms >= 60000) throw Error('hidden run takes at least 60 seconds');
      const row = { id, start, merged, hiddenHashes: Object.fromEntries(Object.entries(hidden).map(([k, v]) => [k, hash(Buffer.from(v, 'base64'))])),
        total, passedAtStart, targets, reserveMs: target.ms * 2 + 15000 };
      writeFileSync(dest, JSON.stringify(row, null, 2) + '\n');
      console.log(`${id}\taccepted\t${total.length} tests`);
    } catch (e) { console.log(`${id}\trejected\t${e.message}`); }
  }
} finally { rmSync(temporary, { recursive: true, force: true }); }
mkdirSync(config.logs, { recursive: true });
const configFile = join(out, 'runner.json');
writeFileSync(configFile, JSON.stringify(config, null, 2) + '\n', { mode: 0o600 });
const quote = s => "'" + s.replaceAll("'", "'\\''") + "'";
writeFileSync(join(out, 'run'), '#!/bin/sh\nexec ' + [node, join(here, 'runner.mjs'), configFile].map(quote).join(' ') + '\n', { mode: 0o700 });
