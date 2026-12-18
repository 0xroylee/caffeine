import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, cpSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, readlinkSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { hiddenPaths, isTest, parseJunit } from './score.mjs';

export const hash = data => createHash('sha256').update(data).digest('hex');
export const gitEnv = config => ({ HOME: config.home, PATH: config.path, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'Benchmark', GIT_AUTHOR_EMAIL: 'bench@example.invalid', GIT_COMMITTER_NAME: 'Benchmark', GIT_COMMITTER_EMAIL: 'bench@example.invalid' });
export function git(config, cwd, args, options = {}) {
  return execFileSync(config.git, args, { cwd, env: gitEnv(config), maxBuffer: 128 * 1024 * 1024, ...options });
}
export function extract(config, rev, dir) {
  mkdirSync(dir, { recursive: true });
  const archive = git(config, config.source, ['archive', rev]);
  execFileSync('/usr/bin/tar', ['-xf', '-', '-C', dir], { input: archive, env: gitEnv(config) });
}
export async function processCommand(config, cwd, args, { deadline = Infinity, input, log, tmpDir = join(cwd, '.bench-tmp') } = {}) {
  const timeout = Math.min(240000, Math.floor(deadline - performance.now()));
  if (timeout <= 0) return { ok: false, timedOut: true, stdout: Buffer.alloc(0) };
  const child = spawn(args[0], args.slice(1), { cwd, env: { ...gitEnv(config), TMPDIR: tmpDir }, detached: true, stdio: ['pipe', 'pipe', 'pipe'] });
  const output = [], errors = []; let timedOut = false;
  child.stdout.on('data', chunk => output.push(chunk)); child.stderr.on('data', chunk => errors.push(chunk));
  child.stdin.on('error', () => {}); child.stdin.end(input);
  const timer = setTimeout(() => { timedOut = true; try { process.kill(-child.pid, 'SIGKILL'); } catch {} }, timeout);
  const code = await new Promise(resolve => { child.on('error', () => resolve(null)); child.on('close', resolve); });
  clearTimeout(timer);
  const stdout = Buffer.concat(output);
  if (log) writeFileSync(log, Buffer.concat([stdout, ...errors]));
  return { ok: code === 0 && !timedOut, timedOut, stdout };
}
export async function unpackArchive(config, tree, archive, deadline) {
  mkdirSync(tree, { recursive: true });
  const unpack = await processCommand(config, tree, ['/usr/bin/tar', '-xf', '-', '-C', tree], { input: archive, deadline });
  if (!unpack.ok && !unpack.timedOut) throw Error('archive extraction failed');
  return unpack;
}
// A harvested case can predate the workspace move. Explicit layouts keep their own cwd.
function buildDirectory(layout, tree) {
  return layout.legacyCwd && !existsSync(join(tree, 'bun.lock')) ? layout.legacyCwd : layout.cwd;
}
export async function prepare(config, tree, rev, { archive, deadline = Infinity, startingTests = null } = {}) {
  if (archive) {
    const unpack = await unpackArchive(config, tree, archive, deadline);
    if (unpack.timedOut) return { timedOut: true };
  } else extract(config, rev, tree);
  // Setup may extract the merged tree; its preparatory build must still see
  // the starting test inputs, before any merged test bytes are overlaid.
  if (startingTests) restoreTests(tree, startingTests);
  mkdirSync(join(tree, '.bench-tmp'), { recursive: true });
  for (const args of config.layout.setup) {
    const result = await processCommand(config, join(tree, buildDirectory(config.layout, tree)), args, { deadline, tmpDir: join(tree, '.bench-tmp') });
    if (result.timedOut) return { timedOut: true };
    if (!result.ok) throw Error('setup command failed: ' + args.join(' '));
  }
  return { timedOut: false };
}
export function initialize(config, tree) {
  git(config, tree, ['init', '-q']); git(config, tree, ['add', '--all']);
  git(config, tree, ['commit', '-qm', 'Starting tree', '--allow-empty']);
}
export function mergedHidden(config, start, merged) {
  const changed = git(config, config.source, ['diff', '--name-only', '-z', start, merged]).toString().split('\0').filter(Boolean);
  return Object.fromEntries(hiddenPaths(changed).map(path => [path, git(config, config.source, ['show', `${merged}:${path}`]).toString('base64')]));
}
const testInput = path => isTest(path) || /(^|\/)bunfig\.toml$/.test(path);

// Read only Git objects, before the builder can change anything. One batched
// cat-file call keeps setup practical for repositories with many test files.
export function trustedTestBlobs(config, rev) {
  const listing = git(config, config.source, ['ls-tree', '-r', '-z', '--full-tree', rev]).toString().split('\0').filter(Boolean);
  const rows = listing.flatMap(line => {
    const tab = line.indexOf('\t'), [mode, kind, oid] = line.slice(0, tab).split(' '), path = line.slice(tab + 1);
    return kind === 'blob' && testInput(path) ? [{ mode, oid, path }] : [];
  });
  if (!rows.length) return new Map();
  const data = git(config, config.source, ['cat-file', '--batch'], { input: rows.map(row => row.oid).join('\n') + '\n' });
  let pos = 0;
  return new Map(rows.map(row => {
    const end = data.indexOf(10, pos), header = data.subarray(pos, end).toString(), size = Number(header.split(' ').at(-1));
    if (end < 0 || !Number.isSafeInteger(size)) throw Error('invalid Git blob response');
    pos = end + 1; const bytes = Buffer.from(data.subarray(pos, pos + size)); pos += size + 1;
    return [row.path, { bytes, mode: row.mode, symlink: row.mode === '120000' }];
  }));
}

function testPaths(root, prefix = '', dirs = null) {
  const result = [];
  for (const e of readdirSync(join(root, prefix), { withFileTypes: true })) {
    const path = prefix ? `${prefix}/${e.name}` : e.name;
    if (path === '.git' || path === '.bench-tmp') continue;
    if (e.isDirectory()) { if (dirs && isTest(path)) dirs.push(path); result.push(...testPaths(root, path, dirs)); }
    else if (testInput(path)) result.push(path);
  }
  return result;
}
function trustedTestDirs(trusted) {
  const dirs = new Set();
  for (const path of trusted.keys()) for (let dir = dirname(path); dir !== '.'; dir = dirname(dir)) if (isTest(dir)) dirs.add(dir);
  return dirs;
}
function safeParent(root, path) {
  let dir = root;
  for (const part of dirname(path).split('/').filter(p => p && p !== '.')) {
    dir = join(dir, part);
    if (existsSync(dir) || lstatExists(dir)) {
      const info = lstatSync(dir);
      if (!info.isDirectory() || info.isSymbolicLink()) { rmSync(dir, { recursive: true, force: true }); mkdirSync(dir); }
    } else mkdirSync(dir);
  }
}
function lstatExists(path) { try { lstatSync(path); return true; } catch (e) { if (e.code === 'ENOENT') return false; throw e; } }
function restoreTests(tree, trusted) {
  const dirs = [], files = testPaths(tree, '', dirs), allowedDirs = trustedTestDirs(trusted);
  for (const path of files) if (!trusted.has(path)) rmSync(join(tree, path), { force: true, recursive: true });
  for (const dir of dirs.reverse()) if (!allowedDirs.has(dir)) rmSync(join(tree, dir), { force: true, recursive: true });
  for (const [path, entry] of trusted) {
    safeParent(tree, path);
    const dest = join(tree, path); rmSync(dest, { recursive: true, force: true });
    if (entry.symlink) symlinkSync(entry.bytes.toString(), dest);
    else { writeFileSync(dest, entry.bytes); chmodSync(dest, parseInt(entry.mode, 8) & 0o777); }
  }
}
function testsUnchanged(tree, trusted) {
  const dirs = [], current = testPaths(tree, '', dirs), allowedDirs = trustedTestDirs(trusted);
  if (dirs.some(dir => !allowedDirs.has(dir))) return false;
  if (current.length !== trusted.size || current.some(path => !trusted.has(path))) return false;
  return [...trusted].every(([path, entry]) => {
    const dest = join(tree, path), info = lstatSync(dest);
    return info.isSymbolicLink() === entry.symlink && hash(entry.symlink ? Buffer.from(readlinkSync(dest)) : readFileSync(dest)) === hash(entry.bytes);
  });
}
export function scoringProfile(tree, reportDir, protectedPaths, allowReport, testGuard = false) {
  const quote = s => JSON.stringify(s);
  const devices = ['/dev/null', '/dev/zero', '/dev/tty', '/dev/dtracehelper', '/dev/stdout', '/dev/stderr'];
  const writes = [`(subpath ${quote(realpathSync(tree))})`, ...(allowReport ? [`(subpath ${quote(realpathSync(reportDir))})`] : []),
    ...devices.map(path => `(literal ${quote(path)})`), '(subpath "/dev/fd")'].join(' ');
  const denied = protectedPaths.map(path => `(literal ${quote(path)})`).join(' ');
  const testRule = testGuard ? `(deny file-write* (require-all (subpath ${quote(realpathSync(tree))}) (require-not (subpath ${quote(join(realpathSync(tree), '.bench-tmp'))})) (regex #"/(test|tests|__tests__)(/|$)|[.](test|spec)[.][^/]+$|/bunfig[.]toml$")))` : '';
  return `(version 1) (allow default) (deny network*) (deny file-write*) (allow file-write* ${writes}) ${denied ? `(deny file-write* ${denied})` : ''} ${testRule}`;
}
export async function runHidden(config, tree, hidden, xml, log, deadline = Infinity, sandbox = false, trusted = null) {
  if (!trusted) trusted = new Map(testPaths(tree).map(path => { const p = join(tree, path), info = lstatSync(p); return [path, { bytes: info.isSymbolicLink() ? Buffer.from(readlinkSync(p)) : readFileSync(p), mode: info.isSymbolicLink() ? '120000' : (info.mode & 0o777).toString(8), symlink: info.isSymbolicLink() }]; }));
  restoreTests(tree, trusted);
  const reportDir = dirname(xml);
  const cwd = buildDirectory(config.layout, tree);
  const run = (args, allowReport) => processCommand(config, join(tree, cwd), sandbox ? ['/usr/bin/sandbox-exec', '-p', scoringProfile(tree, reportDir, [], allowReport, allowReport), ...args] : args,
    { deadline, log, tmpDir: join(tree, '.bench-tmp') });
  let built = true, timedOut = false;
  for (const args of config.layout.build) {
    const result = await run(args, false);
    if (!result.ok) { built = false; timedOut = result.timedOut; break; }
  }
  let tampered = false;
  rmSync(xml, { force: true });
  if (built) {
    const scoringTests = new Map(trusted);
    for (const [path, bytes] of Object.entries(hidden)) scoringTests.set(path, { bytes: Buffer.from(bytes, 'base64'), mode: trusted.get(path)?.mode ?? '100644', symlink: false });
    restoreTests(tree, scoringTests);
    const files = Object.keys(hidden).map(path => path.startsWith(cwd + '/') ? path.slice(cwd.length + 1) : path);
    const args = config.layout.test.flatMap(arg => arg === '{files}' ? files : [arg.replaceAll('{xml}', xml)]);
    const result = await run(args, true);
    timedOut = result.timedOut;
    tampered = !testsUnchanged(tree, scoringTests);
  }
  return { tests: !tampered && existsSync(xml) ? parseJunit(readFileSync(xml, 'utf8')) : new Map(), timedOut, tampered, buildFailed: !built };
}
export function entries(root, excluded, prefix = '') {
  const result = new Map();
  for (const e of readdirSync(join(root, prefix), { withFileTypes: true })) {
    const path = prefix ? `${prefix}/${e.name}` : e.name;
    if (path === '.git' || path === '.bench-tmp' || path.split('/').includes('node_modules') || path === 'bunfig.toml' || path.endsWith('/bunfig.toml') || isTest(path) || excluded.some(x => path === x || path.startsWith(x + '/'))) continue;
    if (e.isDirectory()) for (const [k, v] of entries(root, excluded, path)) result.set(k, v);
    else if (e.isFile()) result.set(path, hash(readFileSync(join(root, path))));
    // Never follow builder-created symlinks into another tree.
  }
  return result;
}
export function applyChanges(config, original, work, scoring) {
  const before = entries(original, config.layout.exclude), after = entries(work, config.layout.exclude);
  for (const path of new Set([...before.keys(), ...after.keys()])) {
    if (before.get(path) === after.get(path)) continue;
    const dest = join(scoring, path); rmSync(dest, { force: true, recursive: true });
    if (after.has(path)) { mkdirSync(dirname(dest), { recursive: true }); cpSync(join(work, path), dest); }
  }
}
export function taskRefs(text) {
  // Harvest writes unindented top-level keys; indented block-scalar content
  // must never be mistaken for either structured field.
  const section = key => text.match(new RegExp(`^${key}:[^\\n]*(?:\\n(?:[ \\t]+[^\\n]*|[ \\t]*)?)*(?=\\n[^ \\t\\n]|$)`, 'm'))?.[0] ?? '';
  const refs = section('startingRepoRefs'), metadata = section('x-caffeine');
  const start = refs.match(/github\.com:[^@\s"'\],]+@([a-f\d]{40})/i)?.[1];
  const merged = metadata.match(/^[ \t]+mergedCommit:\s*["']?([a-f\d]{40})/mi)?.[1];
  if (!start || !merged) throw Error('missing starting or merged commit');
  return { start, merged };
}
export function treeFingerprint(path) {
  if (!existsSync(path)) return '';
  const info = lstatSync(path);
  if (info.isSymbolicLink()) return 'symlink';
  if (!info.isDirectory()) return hash(readFileSync(path));
  return hash(readdirSync(path).sort().map(name => name + ':' + treeFingerprint(join(path, name))).join('\n'));
}
