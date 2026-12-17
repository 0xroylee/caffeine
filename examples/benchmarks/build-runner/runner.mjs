import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { codexArgs, runBuilder } from './builder.mjs';
import { applyChanges, entries, git, gitEnv, hash, initialize, mergedHidden, prepare, processCommand, runHidden, treeFingerprint, trustedTestBlobs, unpackArchive } from './cases.mjs';
import { outcome, targetCounts } from './score.mjs';

async function main() {
  const started = performance.now(), configFile = resolve(process.argv[2]);
  const config = JSON.parse(readFileSync(configFile, 'utf8'));
  const { task, blueprint, sample } = JSON.parse(readFileSync(0, 'utf8'));
  const caseFile = join(config.cases, task.id + '.json'), item = JSON.parse(readFileSync(caseFile, 'utf8'));
  const start = task.startingRepoRefs?.[0]?.split('@').at(-1), merged = task['x-coffee-bean']?.mergedCommit;
  if (start !== item.start || merged !== item.merged) throw Error('case commits changed');
  const passedAtStart = new Set(item.passedAtStart), expectedTargets = item.total.filter(id => !passedAtStart.has(id));
  if (!Array.isArray(item.targets) || !item.targets.length || JSON.stringify(item.targets) !== JSON.stringify(expectedTargets)) throw Error('case targets missing or stale; rerun setup');
  if (config.spendLimit) {
    let total = 0;
    try { total = readFileSync(config.ledger, 'utf8').trim().split('\n').filter(Boolean).reduce((n, line) => { const row = JSON.parse(line); return n + (row.phase === 'scored' ? 0 : row.freshTokens); }, 0); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    if (total + config.tokenCap > config.spendLimit) throw Error('spend limit reached');
  }
  const hidden = mergedHidden(config, start, merged);
  const trusted = trustedTestBlobs(config, start);
  if (JSON.stringify(Object.fromEntries(Object.entries(hidden).map(([k,v]) => [k, hash(Buffer.from(v, 'base64'))]))) !== JSON.stringify(item.hiddenHashes)) throw Error('hidden tests changed');
  const log = mkdtempSync(join(config.logs, `${task.id}-${sample}-`));
  const root = process.cwd(), workRoot = join(root, 'work'), work = join(workRoot, 'repo'), original = join(workRoot, 'original'), scoring = join(workRoot, 'scoring'), scratch = join(workRoot, 'scratch');
  mkdirSync(scratch, { recursive: true });
  let finalResult, finalBuilder, finalTargets;
  try {
  const archive = git(config, config.source, ['archive', start]);
  await prepare(config, work, start); initialize(config, work);
  const gitDir = resolve(config.source, git(config, config.source, ['rev-parse', '--git-dir']).toString().trim());
  const commonDir = resolve(config.source, git(config, config.source, ['rev-parse', '--git-common-dir']).toString().trim());
  const outside = () => JSON.stringify([treeFingerprint(configFile), treeFingerprint(caseFile), treeFingerprint(join(gitDir, 'HEAD')),
    treeFingerprint(join(commonDir, 'refs')), treeFingerprint(join(commonDir, 'packed-refs')),
    readdirSync(root).filter(n => n !== 'work').sort().map(n => [n, treeFingerprint(join(root, n))]),
    readdirSync(workRoot).filter(n => n !== 'repo' && n !== 'scratch').sort().map(n => [n, treeFingerprint(join(workRoot, n))])]);
  const before = outside();
  const seconds = Math.max(0, Math.floor((config.hardStopMs - item.reserveMs - (performance.now() - started)) / 1000));
  const prompt = `${task.prompt}\n\nSuccess criteria:\n${Array.isArray(task.successCriteria) ? task.successCriteria.join('\n') : task.successCriteria}\n\n${blueprint.stages.build.prompt}\n\nWork in the current folder. Do not use the network. Time limit: ${seconds} seconds. Use the project's own test and build commands.\n`;
  writeFileSync(join(log, 'prompt.txt'), prompt);
  const env = { ...gitEnv(config), CODEX_HOME: config.codexHome, TMPDIR: scratch, LANG: 'en_US.UTF-8' };
  const builder = await runBuilder({ codex: config.codex, args: codexArgs({ ...config, cwd: work, scratch }), cwd: work, env, prompt,
    codexHome: config.codexHome, tokenCap: config.tokenCap, deadlineMs: config.hardStopMs - item.reserveMs - (performance.now() - started),
    events: join(log, 'events.jsonl'), stderr: join(log, 'stderr.txt'), model: config.model, effort: config.effort });
  const call = { case: task.id, sample, blueprint: blueprint.digest ?? hash(JSON.stringify(blueprint)),
    freshTokens: Math.max(1, builder.freshTokens), capHit: builder.status === 'cap', status: builder.status, durationMs: builder.durationMs, log };
  appendFileSync(config.ledger, JSON.stringify({ phase: 'builder', ...call }) + '\n');
  writeFileSync(join(log, 'result.json'), JSON.stringify({ builder }, null, 2) + '\n');
  finalBuilder = builder;
  if (builder.contextMismatch) throw Error(`builder ${builder.contextMismatch} differs from configured ${builder.contextMismatch}`);
  const deadline = started + config.hardStopMs - Math.min(5000, config.hardStopMs * 0.1);
  let scoringTimeout = false, wroteOutside = false, passedNow = new Map(), scoringIssue;
  try {
    if (builder.cleanupFailed) throw Error('builder process cleanup failed');
    wroteOutside = before !== outside();
    rmSync(original, { recursive: true, force: true }); rmSync(scoring, { recursive: true, force: true });
    scoringTimeout = (await unpackArchive(config, original, archive, deadline)).timedOut;
    if (!scoringTimeout) {
      // Do not invoke git in the builder's repository: its local config is untrusted.
      const beforeFiles = entries(original, config.layout.exclude), afterFiles = entries(work, config.layout.exclude), chunks = [];
      for (const path of new Set([...beforeFiles.keys(), ...afterFiles.keys()])) {
        if (beforeFiles.get(path) === afterFiles.get(path)) continue;
        const diff = await processCommand(config, root, ['/usr/bin/diff', '-u', beforeFiles.has(path) ? join(original, path) : '/dev/null', afterFiles.has(path) ? join(work, path) : '/dev/null'], { deadline });
        if (diff.timedOut) { scoringTimeout = true; break; }
        chunks.push(diff.stdout);
      }
      writeFileSync(join(log, 'builder.diff'), Buffer.concat(chunks));
    }
    if (!scoringTimeout) scoringTimeout = (await prepare(config, scoring, start, { archive, deadline })).timedOut;
    if (!scoringTimeout) {
      applyChanges(config, original, work, scoring);
      const report = join(log, 'report'); mkdirSync(report);
      const hiddenResult = await runHidden(config, scoring, hidden, join(report, 'junit.xml'), join(log, 'tests.log'), deadline, true, trusted);
      passedNow = hiddenResult.tests; scoringTimeout = hiddenResult.timedOut;
      if (hiddenResult.tampered) scoringIssue = 'test files changed during scoring';
      else if (hiddenResult.buildFailed && !scoringTimeout) scoringIssue = 'scoring build failed or hidden tests changed during scoring';
    }
  } catch (error) { scoringIssue = 'builder file processing failed: ' + error.message; }
  finalTargets = targetCounts(item.targets, passedNow);
  const result = outcome({ total: item.total, targets: item.targets, passedNow, passedAtStart: item.passedAtStart, builderStatus: builder.status,
    outsideWrite: wroteOutside, freshTokens: builder.freshTokens, durationMs: builder.durationMs });
  if (scoringTimeout || scoringIssue) { result.score = 0; result.firstPass = false; result.reason = [result.reason, scoringTimeout ? 'scoring timeout' : scoringIssue].filter(Boolean).join('; '); }
  finalResult = result;
  } finally {
    // Physical recursion does not follow builder-created symlinks. Retry after
    // restoring directory access, then report any remaining path explicitly.
    const workRemains = () => readdirSync(root).includes('work');
    for (let attempt = 0; attempt < 2 && workRemains(); attempt++) {
      for (const [bin, args] of [['/usr/bin/chflags', ['-R', '-P', '0', workRoot]], ['/bin/chmod', ['-R', '-P', '-N', workRoot]], ['/bin/chmod', ['-R', '-P', 'u+rwX', workRoot]]])
        spawnSync(bin, args, { env: gitEnv(config), stdio: 'ignore', timeout: 5000 });
      try { rmSync(workRoot, { recursive: true, force: true, maxRetries: 3 }); } catch {}
    }
    if (workRemains() && finalResult) { finalResult.score = 0; finalResult.firstPass = false; finalResult.reason = [finalResult.reason, 'cleanup failed: ' + workRoot].filter(Boolean).join('; '); }
  }
  writeFileSync(join(log, 'result.json'), JSON.stringify({ ...finalResult, ...finalTargets, builder: finalBuilder }, null, 2) + '\n');
  appendFileSync(config.ledger, JSON.stringify({ phase: 'scored', case: task.id, sample, score: finalResult.score, ...finalTargets, regressions: finalResult.regressions, log }) + '\n');
  process.stdout.write(JSON.stringify(finalResult) + '\n');
}
main().catch(error => { process.stderr.write(error.message + '\n'); process.exitCode = 1; });
