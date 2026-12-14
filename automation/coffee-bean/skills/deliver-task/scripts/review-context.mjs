#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parseArgs, TextDecoder } from 'node:util';

const usage = 'node review-context.mjs PREVIOUS CURRENT --repo DIR --current-id SHA256 --report PREVIOUS.md --blocker TEXT --evidence PATH --out NEW_DIR [--ref LITERAL ...] [--previous-base SHA --current-base SHA]';
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const gitEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')));
function git(cwd, args, input) {
  return execFileSync('git', ['-C', cwd, ...args], {
    env: gitEnv, input, stdio: ['pipe', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024,
  });
}

function regular(file) {
  if (!fs.lstatSync(file).isFile()) throw new Error('Expected a regular file: ' + file);
  return fs.readFileSync(file);
}

function archiveFiles(root, dir = root) {
  if (!fs.lstatSync(dir).isDirectory()) throw new Error('Invalid archive directory: ' + dir);
  const files = [];
  for (const bytes of fs.readdirSync(dir, { encoding: 'buffer' })) {
    const name = utf8.decode(bytes);
    if (/[\r\n\\]/u.test(name) || name.toLowerCase() === '.git') throw new Error('Unsupported archive filename');
    const full = path.join(dir, name);
    const entry = fs.lstatSync(full);
    if (entry.isDirectory()) files.push(...archiveFiles(root, full));
    else if (entry.isFile()) files.push(path.relative(root, full).split(path.sep).join('/'));
    else throw new Error('Unsupported archive file type: ' + full);
  }
  return files;
}

function loadSnapshot(dir, recordedBase) {
  const baseFile = path.join(dir, 'base');
  const base = fs.existsSync(baseFile) ? regular(baseFile).toString().trim() : recordedBase;
  if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(base ?? '') || (recordedBase && recordedBase !== base))
    throw new Error('Missing or conflicting full base commit for ' + dir);
  const saved = regular(path.join(dir, 'sha256')).toString().trim();
  const sha = /^([a-f0-9]{64})(?:  -)?$/.exec(saved)?.[1];
  const patch = regular(path.join(dir, 'tracked.diff'));
  const hash = createHash('sha256').update(patch);
  const root = path.join(dir, 'untracked');
  const names = archiveFiles(root).sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
  const files = names.map(name => {
    const full = path.join(root, name);
    // The legacy freeze hashes bytes and names but does not bind executable or symlink modes.
    if (fs.lstatSync(full).mode & 0o111) throw new Error('Unverified executable mode: ' + name);
    const bytes = regular(full);
    const digest = createHash('sha256').update(bytes).digest('hex');
    hash.update(digest + '  ' + name + '\n');
    return { name, full, digest };
  });
  if (hash.digest('hex') !== sha) throw new Error('Snapshot identity mismatch: ' + dir);
  return { base, sha, patch, files };
}

function buildTree(scratch, snapshot) {
  git(scratch, ['read-tree', snapshot.base]);
  if (snapshot.patch.length) git(scratch, ['apply', '--cached', '--whitespace=nowarn', '-'], snapshot.patch);
  const indexed = new Set(utf8.decode(git(scratch, ['ls-files', '-z'])).split('\0'));
  const entries = [];
  for (const { name, full, digest } of snapshot.files) {
    if (indexed.has(name)) throw new Error('Conflicting tracked and untracked path: ' + name);
    const bytes = regular(full);
    if (createHash('sha256').update(bytes).digest('hex') !== digest) throw new Error('Archive changed during comparison: ' + name);
    const oid = git(scratch, ['hash-object', '-w', '--stdin'], bytes).toString().trim();
    entries.push('100644 ' + oid + '\t' + name + '\0');
  }
  if (entries.length) git(scratch, ['update-index', '-z', '--index-info'], entries.join(''));
  return git(scratch, ['write-tree']).toString().trim();
}

// Git matches are navigation hints. A hit may be a declaration, example or test.
function matchingFiles(scratch, tree, args, pathspecs = []) {
  try {
    const raw = git(scratch, ['grep', '-I', '-l', '-z', ...args, tree, '--', ...pathspecs]);
    return utf8.decode(raw).split('\0').filter(Boolean).map(p => p.slice(tree.length + 1));
  } catch (error) {
    if (error.status === 1) return [];
    throw error;
  }
}

function referenceLeads(scratch, tree, paths, requested) {
  const limit = 12;
  const named = [...new Set(requested)];
  if (named.some(s => !s.trim() || /[\r\n\0]/u.test(s) || s.length > 256))
    throw new Error('Use single-line --ref literals of 1 to 256 characters');
  const changed = new Set(paths);
  const search = [...named, ...paths.filter(p => !named.includes(p) && !/[\r\n]/u.test(p))].slice(0, limit);
  const hits = [];
  for (const [i, term] of search.entries()) {
    const matches = matchingFiles(scratch, tree, ['-F', '-e', term], [':(exclude,glob)**/.env*']).filter(file => file !== term);
    // Show unchanged consumers before files already visible in the delta.
    const examples = [...matches.filter(file => !changed.has(file)), ...matches.filter(file => changed.has(file))];
    if (i < named.length || matches.length)
      hits.push({ term, source: i < named.length ? 'requested' : 'changed-path', count: matches.length, examples: examples.slice(0, 6) });
  }
  const requestedScanned = Math.min(named.length, limit);
  return { requested: named.length, requestedScanned, pathsConsidered: search.length - requestedScanned, hits };
}

// Literal template references are leads for the reviewer. Dynamic and inherited styles need source tracing.
function cssLeads(scratch, trees, paths) {
  if (!paths.some(name => name.endsWith('.css'))) return undefined;
  const delta = git(scratch, ['diff', '--no-ext-diff', '--no-textconv', '--no-color',
    '--unified=0', ...trees, '--', '*.css']).toString('utf8');
  const selectors = new Set();
  for (const line of delta.split('\n')) {
    if (!/^[+-][^+-]/.test(line) || !line.includes('{')) continue;
    for (const match of line.slice(1).split('{')[0].matchAll(/\.([a-zA-Z_][\w-]*)/g)) selectors.add(match[1]);
  }
  const samples = [];
  const current = trees[1];
  for (const cls of [...selectors].slice(0, 24)) {
    const pattern = '(^|[^[:alnum:]_-])' + cls + '([^[:alnum:]_-]|$)';
    const files = matchingFiles(scratch, current, ['-E', '-e', pattern],
      ['*.tsx', '*.jsx', '*.html', '*.vue', '*.svelte', '*.astro', '*.hbs', '*.erb', '*.razor']);
    if (!files.length) continue;
    samples.push({ class: cls, count: files.length, examples: files.slice(0, 6) });
  }
  return { classesFound: selectors.size, scanned: Math.min(selectors.size, 24), literalTemplateMatches: samples };
}

function within(dir, target) {
  const rel = path.relative(dir, target);
  return rel === '' || !(rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel));
}

function main() {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: {
    repo: { type: 'string' }, 'current-id': { type: 'string' }, report: { type: 'string' }, out: { type: 'string' },
    ref: { type: 'string', multiple: true }, blocker: { type: 'string', multiple: true }, evidence: { type: 'string', multiple: true },
    'previous-base': { type: 'string' }, 'current-base': { type: 'string' }, help: { type: 'boolean' },
  } });
  if (values.help) { console.log(usage); return; }
  if (positionals.length !== 2 || !values.repo || !values['current-id'] || !values.report || !values.out ||
      !values.blocker?.every(s => s.trim()) || !values.evidence?.length) throw new Error(usage);
  const [previousDir, currentDir] = positionals.map(p => fs.realpathSync(p));
  const source = fs.realpathSync(values.repo);
  const worktree = git(source, ['rev-parse', '--show-toplevel']).toString().trim();
  const report = fs.realpathSync(values.report);
  const evidence = values.evidence.map(p => fs.realpathSync(p));
  const requested = path.resolve(values.out);
  const out = path.join(fs.realpathSync(path.dirname(requested)), path.basename(requested));
  if ([worktree, previousDir, currentDir].some(dir => within(dir, out)))
    throw new Error('Output must be outside the candidate checkout and frozen copies');

  const previous = loadSnapshot(previousDir, values['previous-base']);
  const current = loadSnapshot(currentDir, values['current-base']);
  if (current.sha !== values['current-id']) throw new Error('Current freeze does not match the run record');
  if (previous.base !== current.base) throw new Error('Snapshots use different bases');
  if (!regular(report).toString('utf8').includes(previous.sha)) throw new Error('Prior report does not identify the previous freeze');
  const base = git(source, ['rev-parse', '--verify', current.base + '^{commit}']).toString().trim();
  if (base !== current.base) throw new Error('Unavailable base commit');

  const scratch = fs.mkdtempSync(path.join(tmpdir(), 'review-context-'));
  let ownsOutput = false;
  try {
    const format = git(source, ['rev-parse', '--show-object-format']).toString().trim();
    git(scratch, ['init', '--quiet', '--bare', '--template=', '--object-format=' + format]);
    const objects = git(source, ['rev-parse', '--path-format=absolute', '--git-path', 'objects']).toString().trim();
    fs.writeFileSync(path.join(scratch, 'objects/info/alternates'), objects + '\n');
    const trees = [buildTree(scratch, previous), buildTree(scratch, current)];
    const diff = ['diff', '--no-ext-diff', '--no-textconv', '--no-renames', '--no-color'];
    const paths = utf8.decode(git(scratch, [...diff, '--name-only', '-z', ...trees])).split('\0').filter(Boolean);
    fs.mkdirSync(out, { mode: 0o700 });
    ownsOutput = true;
    const patchFile = path.join(out, 'correction.diff');
    git(scratch, [...diff, '--binary', '--full-index', '--output=' + patchFile, ...trees]);
    const pathFile = path.join(out, 'paths.json');
    fs.writeFileSync(pathFile, JSON.stringify(paths, null, 2) + '\n');
    const packet = {
      mode: 'correction', base, previous: previous.sha, current: current.sha,
      blockers: values.blocker, changedCount: paths.length, changedPaths: paths.slice(0, 30),
      allPaths: pathFile, diff: patchFile, priorReport: report, evidence,
      referenceLeads: referenceLeads(scratch, trees[1], paths, values.ref ?? []),
      cssLeads: cssLeads(scratch, trees, paths),
    };
    console.log(JSON.stringify(packet));
  } catch (error) {
    if (ownsOutput) fs.rmSync(out, { recursive: true, force: true });
    throw error;
  } finally { fs.rmSync(scratch, { recursive: true, force: true }); }
}

try { main(); } catch (error) {
  // Never echo patch input, report contents or a Git subprocess's raw stderr to the reviewer.
  const reason = error.cmd ? 'Git could not reconstruct the comparison' : error.message;
  console.error(JSON.stringify({ mode: 'full-review', reason }));
  process.exitCode = 1;
}
