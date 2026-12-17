#!/usr/bin/env node
import { execFileSync, spawn } from 'node:child_process';
import { appendFileSync, chmodSync, mkdirSync, readFileSync, readdirSync, writeFileSync, rmSync, symlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
const spec = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'behavior.json'), 'utf8'));
const prompt = readFileSync(0, 'utf8'), thread = 'fake-thread';
const rollout = join(process.env.CODEX_HOME, 'sessions', '2026', '01', '01', `rollout-fake-${thread}.jsonl`);
mkdirSync(dirname(rollout), { recursive: true }); writeFileSync(rollout, '');
const emit = event => process.stdout.write(JSON.stringify(event) + '\n');
emit({ type: 'thread.started', thread_id: thread });
if (spec.background) {
  const program = `process.on('SIGTERM', () => {}); process.send('ready'); process.disconnect(); setTimeout(() => require('node:fs').writeFileSync(${JSON.stringify(spec.background.marker)}, 'late'), 4400); setTimeout(() => process.exit(), 5500); setInterval(() => {}, 1000);`;
  const child = spawn(process.execPath, ['-e', program], { detached: !!spec.background.detached, stdio: ['ignore', spec.background.pipes ? 'inherit' : 'ignore', spec.background.pipes ? 'inherit' : 'ignore', 'ipc'] });
  await new Promise(resolve => child.once('message', resolve)); child.unref();
  if (spec.background.pidRecord) writeFileSync(spec.background.pidRecord, String(child.pid));
}
appendFileSync(rollout, JSON.stringify({ type: 'turn_context', payload: { model: 'gpt-6.1-terra', effort: 'high', sandbox_policy: { type: 'workspace-write', network_access: false, exclude_tmpdir_env_var: true, exclude_slash_tmp: true }, ...spec.context } }) + '\n');
const usage = { input_tokens: spec.tokens ?? 10, cached_input_tokens: 2, output_tokens: 2 };
appendFileSync(rollout, JSON.stringify({ type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: usage } } }) + '\n');
if (spec.record) writeFileSync(spec.record, JSON.stringify({ args: process.argv.slice(2), prompt, cwd: process.cwd(), siblings: readdirSync('..').sort() }));
if (spec.write) for (const [path, value] of Object.entries(spec.write)) { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, value); }
if (spec.remove) for (const path of spec.remove) rmSync(path, { force: true });
if (spec.symlink) for (const [path, target] of Object.entries(spec.symlink)) symlinkSync(target, path);
if (spec.chmod) for (const [path, mode] of Object.entries(spec.chmod)) chmodSync(path, mode);
if (spec.acl) for (const path of spec.acl) execFileSync('/bin/chmod', ['+a', 'everyone deny delete', path]);
if (spec.uappnd) for (const path of spec.uappnd) execFileSync('/usr/bin/chflags', ['uappnd', path]);
if (spec.uchg) for (const path of spec.uchg) execFileSync('/usr/bin/chflags', ['uchg', path]);
if (spec.gitRecord) {
  const remote = execFileSync('/usr/bin/git', ['remote', '-v'], { encoding: 'utf8' });
  let push; try { execFileSync('/usr/bin/git', ['push', 'origin', 'HEAD'], { stdio: 'pipe' }); push = true; } catch { push = false; }
  const contents = dir => readdirSync(dir, { withFileTypes: true }).flatMap(e => e.name === '.git' ? [] : e.isDirectory() ? contents(join(dir, e.name)) : e.isFile() ? [readFileSync(join(dir, e.name), 'utf8')] : []).join('\n');
  writeFileSync(spec.gitRecord, JSON.stringify({ remote, push, log: execFileSync('/usr/bin/git', ['log', '--all', '-p'], { encoding: 'utf8' }), copy: contents(process.cwd()) }));
}
if (spec.denied) { let code = 'none'; try { writeFileSync(spec.denied.path, 'outside'); } catch (error) { code = error.code; } writeFileSync(spec.denied.record, code); }
if (spec.delay) await new Promise(resolve => setTimeout(resolve, prompt.includes('Before editing, find the existing test file') ? spec.delay : spec.delay * 2));
if (spec.hang) { if (spec.ignoreTerm !== false) process.on('SIGTERM', () => {}); await new Promise(() => setInterval(() => {}, 1000)); }
emit({ type: 'turn.completed', usage });
process.exit(spec.exit ?? 0);
