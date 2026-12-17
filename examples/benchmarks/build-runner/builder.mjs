import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const fresh = u => Math.max(0, (u?.input_tokens ?? 0) - (u?.cached_input_tokens ?? 0) + (u?.output_tokens ?? 0));
function rollouts(dir, thread) {
  if (!thread || !existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap(e => e.isDirectory() ? rollouts(join(dir, e.name), thread) : e.name.endsWith(`-${thread}.jsonl`) ? [join(dir, e.name)] : []);
}
export function codexArgs({ model, effort, cwd, scratch }) {
  return ['exec', '--json', '--ignore-user-config', '--ignore-rules', '--skip-git-repo-check', '--sandbox', 'workspace-write',
    '-c', 'approval_policy="never"', '-c', 'sandbox_workspace_write.network_access=false',
    '-c', 'sandbox_workspace_write.exclude_slash_tmp=true', '-c', 'sandbox_workspace_write.exclude_tmpdir_env_var=true',
    '-m', model, '-c', `model_reasoning_effort=${effort}`, '-C', cwd, '--add-dir', scratch];
}
export async function runBuilder({ codex, args, cwd, env, prompt, codexHome, tokenCap, deadlineMs, events, stderr, model, effort, inspectProcesses }) {
  writeFileSync(events, ''); writeFileSync(stderr, '');
  if (deadlineMs <= 0) return { status: 'timeout', exitCode: null, freshTokens: 0, durationMs: 1 };
  const started = performance.now();
  let threadId, usage = 0, reported = false, status, stdout = '', context, contextMismatch, exitCode = null;
  const callId = randomUUID();
  const child = spawn(codex, args, { cwd, env: { ...env, BENCH_CALL_ID: callId }, detached: true, stdio: ['pipe', 'pipe', 'pipe'] });
  let beginShutdown;
  const triggered = new Promise(resolve => { beginShutdown = resolve; });
  const stop = why => {
    if (status) return;
    status = why;
    beginShutdown();
  };
  function scan() {
    for (const file of rollouts(join(codexHome, 'sessions'), threadId)) {
      for (const line of readFileSync(file, 'utf8').split('\n')) {
        try {
          const event = JSON.parse(line);
          if (event.type === 'turn_context') {
            const { model: observedModel, effort: observedEffort, sandbox_policy: sandbox } = event.payload ?? {};
            context = { model: observedModel, effort: observedEffort, sandbox };
            if (observedModel !== model) contextMismatch = 'model';
            else if (observedEffort !== effort) contextMismatch = 'effort';
            else if (sandbox?.type !== 'workspace-write' || sandbox.network_access !== false || sandbox.exclude_tmpdir_env_var !== true || sandbox.exclude_slash_tmp !== true) contextMismatch = 'sandbox';
          }
          const u = event.type === 'event_msg' && event.payload?.type === 'token_count' && event.payload.info?.total_token_usage;
          if (u) { usage = Math.max(usage, fresh(u)); reported = true; }
        } catch {}
      }
    }
    if (usage > tokenCap) stop('cap');
  }
  child.stdout.on('data', data => {
    appendFileSync(events, data); stdout += data.toString();
    let at;
    while ((at = stdout.indexOf('\n')) >= 0) {
      const line = stdout.slice(0, at); stdout = stdout.slice(at + 1);
      try { const event = JSON.parse(line); if (event.type === 'thread.started') threadId = event.thread_id;
        if (event.type === 'turn.completed' && event.usage) { usage = Math.max(usage, fresh(event.usage)); reported = true; }
      } catch {}
    }
    scan();
  });
  child.stderr.on('data', data => appendFileSync(stderr, data));
  child.stdin.on('error', () => {}); child.stdin.end(prompt);
  const interval = setInterval(scan, 50);
  const deadline = setTimeout(() => stop('timeout'), Math.max(0, deadlineMs));
  child.on('exit', code => { exitCode = code; clearTimeout(deadline); beginShutdown(); });
  child.on('error', () => { clearTimeout(deadline); beginShutdown(); });
  await triggered;
  // The leader can exit while children remain, including children in another
  // process group. Never inspect the copy until both sets have stopped.
  const group = () => { if (!child.pid) return false; try { process.kill(-child.pid, 0); return true; } catch (e) { return e.code !== 'ESRCH'; } };
  const marked = () => {
    if (inspectProcesses) return inspectProcesses();
    const ps = spawnSync('/bin/ps', ['-axww', '-E', '-o', 'uid=,pid=,command='], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: 2000, env: { PATH: '/usr/bin:/bin' } });
    if (ps.status !== 0) throw Error('cannot inspect builder processes');
    return ps.stdout.split('\n').flatMap(line => {
      const match = line.match(/^\s*(\d+)\s+(\d+)\s+(.*)$/);
      return match && Number(match[1]) === process.getuid() && match[3].split(/\s+/).includes('BENCH_CALL_ID=' + callId) ? [Number(match[2])] : [];
    });
  };
  let cleanupFailed = false;
  const startCleanup = performance.now();
  if (group()) try { process.kill(-child.pid, 'SIGTERM'); } catch {}
  try {
    let consecutiveEmpty = 0;
    for (;;) {
      const members = marked(), activeGroup = group();
      if (!members.length && !activeGroup) { if (++consecutiveEmpty === 2) break; }
      else consecutiveEmpty = 0;
      const signal = performance.now() - startCleanup >= 3000 ? 'SIGKILL' : 'SIGTERM';
      if (activeGroup) try { process.kill(-child.pid, signal); } catch {}
      for (const pid of members) try { process.kill(pid, signal); } catch {}
      if (performance.now() - startCleanup >= 5000) { cleanupFailed = true; break; }
      await new Promise(resolve => setTimeout(resolve, 100));
    }
  } catch {
    cleanupFailed = true;
    // Even if process inspection is unavailable, do not leave the original
    // group running. Detached descendants cannot be verified in this case.
    if (group()) {
      await new Promise(resolve => setTimeout(resolve, Math.max(0, 3000 - (performance.now() - startCleanup))));
      try { process.kill(-child.pid, 'SIGKILL'); } catch {}
    }
  }
  clearInterval(interval); clearTimeout(deadline); scan();
  child.stdin.destroy(); child.stdout.destroy(); child.stderr.destroy();
  return { status: status ?? (exitCode === 0 ? 'exited' : 'failed'), exitCode, freshTokens: reported ? usage : 0,
    durationMs: Math.max(1, Math.ceil(performance.now() - started)), threadId, context, contextMismatch, cleanupFailed };
}
