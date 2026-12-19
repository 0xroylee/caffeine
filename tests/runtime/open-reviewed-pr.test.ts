import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync, readFileSync, readdirSync, existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import test, {after} from 'node:test';
import {Effect} from 'effect';
import {checkAcceptance, HeadMismatch, InsufficientEvidence, openReviewedPr, openReviewedPrEffect} from '@caffeine/publication/open-reviewed-pr';

const testStateRoot = mkdtempSync(join(tmpdir(), 'caffeine-pr-tests-'));
after(() => rmSync(testStateRoot, {recursive: true, force: true}));

const sha = 'a'.repeat(40);
const tree = 'b'.repeat(40);
const url = 'https://github.com/demo/product/pull/17';
const baseline = 'e'.repeat(40);
const required = {baseline_commit: baseline, required_checks: ['cli.first-row']};
const passing = {required_check: 'cli.first-row', baseline_commit: baseline, candidate_tree: tree, status: 'PASS'};
const task = {
  tree, required, receipts: [passing],
  repo: 'demo/product', base: 'trunk', head: 'delivery/17', sha,
  review: `Reviewed-tree: ${tree}\nVERDICT: PASS\n`, title: 'Fix #17', body: 'Checked the CLI.',
};

function fixture({input = task, commit = sha, remoteTree = tree, loseReceipt, prState = 'open', prSha = sha}: {
  input?: typeof task & { headRepo?: string }; commit?: string; remoteTree?: string;
  loseReceipt?: boolean; prState?: string; prSha?: string;
} = {}) {
  const headRepo = input.headRepo ?? input.repo;
  const pull = {state: prState, html_url: url, base: {ref: input.base, repo: {full_name: input.repo}},
    head: {ref: input.head, sha: prSha, repo: {full_name: headRepo}}};
  const records: Array<typeof pull> = [];
  const creates: Array<Record<string, string | boolean>> = [];
  function api(endpoint: string, payload?: Record<string, string | boolean>) {
    if (endpoint === `repos/${headRepo}/branches/delivery%2F17`) {
      return {protected: true, commit: {sha: commit, commit: {tree: {sha: remoteTree}}}};
    }
    if (endpoint === `repos/${headRepo}/branches/delivery%2F17/protection`) {
      assert.equal(payload, undefined);
      return {lock_branch: {enabled: true}, allow_fork_syncing: {enabled: false}};
    }
    if (endpoint.startsWith(`repos/${input.repo}/pulls?`)) {
      const query = new URLSearchParams(endpoint.split('?')[1]);
      assert.equal(query.get('state'), 'all');
      assert.equal(query.get('base'), input.base);
      assert.equal(query.get('head'), headRepo.split('/')[0] + ':' + input.head);
      return records;
    }
    assert.equal(endpoint, `repos/${input.repo}/pulls`);
    creates.push(payload!);
    records.push(pull);
    if (loseReceipt) throw new Error('Connection lost after create');
    return pull;
  }
  const stateDir = mkdtempSync(join(testStateRoot, 'claim-'));
  return {api, records, creates, pull, stateDir, open: (input: typeof task & {reviewBytes?: Uint8Array} = task) => openReviewedPr(input, api, {stateDir, reviewStateDir: join(testStateRoot, "caffeine", "reviews")})};
}

test('new PRs need a protected, locked head before the create claim, and can retry after repair', () => {
  for (const mode of ['unprotected', 'unlocked', 'missing', 'malformed', 'unreadable', 'sync', 'delete', 'moved', 'tree']) {
    const f = fixture();
    let reads = 0;
    const api = (endpoint: string, payload?: Record<string, string | boolean>) => {
      if (endpoint.endsWith('/protection')) {
        assert.equal(endpoint, 'repos/demo/product/branches/delivery%2F17/protection');
        if (mode === 'unreadable') throw new Error('permission denied');
        if (mode === 'missing') return {};
        return {lock_branch: {enabled: mode === 'malformed' ? 'true' : mode !== 'unlocked'},
          allow_fork_syncing: {enabled: mode === 'sync'}, allow_deletions: {enabled: mode === 'delete'}};
      }
      if (endpoint.includes('/branches/')) {
        reads++;
        const changed = reads > 1;
        return {protected: mode !== 'unprotected', commit: {
          sha: changed && mode === 'moved' ? baseline : sha,
          commit: {tree: {sha: changed && mode === 'tree' ? baseline : tree}},
        }};
      }
      return f.api(endpoint, payload);
    };
    assert.throws(() => openReviewedPr(task, api, {stateDir: f.stateDir}),
      mode === 'moved' || mode === 'tree' ? /differs from the reviewed/ : /protect|lock/i, mode);
    assert.equal(f.creates.length, 0, mode);
    assert.deepEqual(readdirSync(f.stateDir), [], mode);
    assert.equal(f.open(), url, mode);
    assert.equal(f.creates.length, 1, mode);
  }
});

test('an existing PR or pending claim can reconcile without a lock or a fresh create', () => {
  const f = fixture({loseReceipt: true});
  assert.equal(f.open(), url);
  const api = (endpoint: string, payload?: Record<string, string | boolean>) => {
    if (endpoint.includes('/branches/')) {
      assert.ok(!endpoint.endsWith('/protection'));
      return {protected: false, commit: {sha, commit: {tree: {sha: tree}}}};
    }
    return f.api(endpoint, payload);
  };
  const options = {stateDir: f.stateDir, reviewStateDir: join(f.stateDir, 'reviews')};
  f.records.length = 0;
  assert.throws(() => openReviewedPr(task, api, options), /prior attempt may have created/i);
  f.records.push(f.pull);
  assert.equal(openReviewedPr(task, api, options), url);
  assert.equal(f.creates.length, 1);
});

test('publishes the passed tree once and resumes at the same URL after a lost response', () => {
  const {open, creates} = fixture({loseReceipt: true});
  assert.equal(open(), url);
  assert.equal(open(), url);
  assert.deepEqual(creates, [{base: task.base, head: task.head, title: task.title, body: task.body}]);
});

test('rejects a local-only target before contacting GitHub even with a passing review', () => {
  const local = {...required, runtime: 'paseo', workflow_policy: {delivery: {target: 'local'}}};
  assert.throws(() => openReviewedPr({...task, required: local},
    () => assert.fail('unexpected GitHub request')), /delivery target conflicts/);
});

test('publishes only after both required reviewers attest to the integrated tree', () => {
  const {api, creates, stateDir} = fixture();
  const assignments = ['correctness', 'compat'].map(id => ({
    reviewerRunId: 'agent-' + id, attempt: id, mode: 'required' as const, scopes: [{id, focus: id}],
  }));
  const reviewPlan = {checkpoint: 'last', round: 2, implementerRunId: 'builder',
    tree, baseline_commit: baseline, assignments};
  const reports: Record<string, string> = {};
  const publish = (github = api) => openReviewedPr({...task, reviewPlan, required: {...required, review_scopes: []},
    review: JSON.stringify(reports)}, github, {stateDir, reviewStateDir: join(stateDir, "reviews")});
  for (const a of assignments) {
    assert.throws(() => publish(() => assert.fail("unexpected GitHub request")), /missing or stale/i);
    assert.equal(creates.length, 0);
    reports[a.attempt] = [
      'Review-assignment: last 2 ' + a.reviewerRunId + ' required',
      'Review-attempt: ' + a.attempt, 'Review-scopes: ' + a.attempt,
      'Reviewed-tree: ' + tree, 'VERDICT: PASS',
    ].join('\n');
  }
  const failed = {...reports, correctness: reports.correctness!.replace('VERDICT: PASS', 'VERDICT: NEEDS_CHANGES')};
  assert.throws(() => openReviewedPr({...task, reviewPlan, draft: true, review: JSON.stringify(failed)},
    api, {stateDir}), /Required review found a blocker/);
  assert.equal(creates.length, 0);
  assert.equal(publish(), url);
  assert.equal(publish(), url);
  assert.equal(creates.length, 1);
  assert.equal(readFileSync(join(stateDir, "reviews/demo/product/pr-17/review.md"), "utf8"), JSON.stringify(reports));
});

test('reads a reviewer’s Markdown hard line break after the tree ID', () => {
  const review = ['Independent review finished.', 'Reviewed-tree: ' + tree + '  ', 'VERDICT: PASS'].join('\r\n');
  assert.equal(fixture().open({...task, review}), url);
});

test('withholds publication on either non-pass verdict, a missing tree or changed content', () => {
  for (const verdict of ['NEEDS_CHANGES', 'INSUFFICIENT_EVIDENCE']) {
    assert.throws(() => openReviewedPr({...task, review: task.review.replace('PASS', verdict)},
      () => assert.fail('unexpected API call')), /final review/i);
  }
  assert.throws(() => openReviewedPr({...task, review: 'VERDICT: PASS'}, () => assert.fail()), /final review/i);
  for (const options of [{commit: 'c'.repeat(40)}, {remoteTree: 'd'.repeat(40)}]) {
    const {api, creates} = fixture(options);
    assert.throws(() => openReviewedPr(task, api), /published head/);
    assert.equal(creates.length, 0);
  }
});

test('reconciles forks by both repositories and branches', () => {
  const input = {...task, headRepo: 'dev/product-fork'};
  const {open, creates, records, pull} = fixture({input});
  records.push({...pull, head: {...pull.head, repo: {full_name: 'dev/another-fork'}}});
  assert.equal(open(input), url);
  assert.equal(creates[0]!.head, 'dev:delivery/17');
  assert.equal(creates[0]!.head_repo, 'product-fork');
});

test('a closed PR or moved PR head never becomes a success or a duplicate', () => {
  for (const options of [{prState: 'closed'}, {prSha: 'e'.repeat(40)}]) {
    const {api, creates, records, pull} = fixture(options);
    records.push(pull);
    assert.throws(() => openReviewedPr(task, api), /publication pending/);
    assert.equal(creates.length, 0);
  }
});

test('a failed PR lookup cannot fall through to create', () => {
  const {api, creates} = fixture();
  assert.throws(() => openReviewedPr(task, (path, payload) => {
    if (path.includes('?')) throw new Error('lookup failed');
    return api(path, payload);
  }), /lookup failed/);
  assert.equal(creates.length, 0);
});

test('current failure overrides PASS even when another required receipt is missing', () => {
  const input = {...task, required: {...required, required_checks: ['cli.first-row', 'format']},
    receipts: [{...passing, status: 'FAIL'}]};
  const result = checkAcceptance(input);
  assert.equal(result.verdict, 'NEEDS_CHANGES');
  assert.deepEqual(result.checks, ['cli.first-row']);
  assert.throws(() => openReviewedPr(input, () => assert.fail('unexpected API call')), /NEEDS_CHANGES/);
});

test('requires passing results for every confirmed check on this baseline and tree', () => {
  for (const override of [
    {required: undefined}, {required: {required_checks: []}}, {receipts: undefined}, {receipts: []},
    {receipts: [{...passing, candidate_tree: 'd'.repeat(40)}]},
    {receipts: [{...passing, baseline_commit: 'f'.repeat(40)}]},
    {receipts: [{...passing, required_check: 'other'}]}, {receipts: [{...passing, status: 'SKIP'}]},
    {required: {...required, required_checks: ['cli.first-row', 'format']}},
  ]) {
    const input = {...task, ...override};
    assert.equal(checkAcceptance(input).verdict, 'INSUFFICIENT_EVIDENCE');
    assert.throws(() => openReviewedPr(input, () => assert.fail('unexpected API call')), /INSUFFICIENT_EVIDENCE/);
  }
  const oldFailure = {...passing, candidate_tree: 'd'.repeat(40), status: 'FAIL'};
  assert.equal(checkAcceptance({...task, receipts: [oldFailure, passing]}).verdict, 'PASS');
  assert.equal(checkAcceptance({...task, receipts: [passing, {...passing, status: 'FAIL'}]}).verdict, 'NEEDS_CHANGES');
  assert.equal(checkAcceptance({...task, required: {...required, required_checks: []}, receipts: []}).verdict, 'PASS');
});

test('pre-commit CLI returns a decision without a branch, credentials or publication', t => {
  const dir = mkdtempSync(join(tmpdir(), 'caffeine-acceptance-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const cli = fileURLToPath(new URL('../../skills/intake-task/scripts/open-reviewed-pr.mjs', import.meta.url));
  writeFileSync(join(dir, 'review.md'), task.review);
  writeFileSync(join(dir, 'required.json'), JSON.stringify(required));
  const run = () => spawnSync(process.execPath, [cli, '--check-only', '--tree', tree, '--review', 'review.md',
    '--required-checks', 'required.json', '--receipts', 'receipts.json'], {cwd: dir, env: {PATH: dir}, encoding: 'utf8'});
  for (const [receipt, code, verdict] of [
    [undefined, 2, 'INSUFFICIENT_EVIDENCE'],
    ['{', 2, 'INSUFFICIENT_EVIDENCE'],
    [JSON.stringify([{...passing, status: 'FAIL'}]), 1, 'NEEDS_CHANGES'],
    [JSON.stringify([passing]), 0, 'PASS'],
    [JSON.stringify([{...passing, candidate_tree: 'd'.repeat(40)}]), 2, 'INSUFFICIENT_EVIDENCE'],
  ]) {
    if (receipt !== undefined) writeFileSync(join(dir, 'receipts.json'), String(receipt));
    const result = run();
    assert.equal(result.status, code, result.stderr);
    assert.equal(JSON.parse(result.stdout).verdict, verdict);
  }
});


test('lost create stays claimed across retries until the PR becomes visible', t => {
  const stateDir = mkdtempSync(join(tmpdir(), 'caffeine-pr-recovery-'));
  t.after(() => rmSync(stateDir, {recursive: true, force: true}));
  const {api, creates} = fixture();
  let visible = false;
  const delayed = (endpoint: string, payload?: Record<string, string | boolean>) => {
    if (endpoint.includes('?') && !visible) return [];
    if (payload) { api(endpoint, payload); throw new Error('response lost'); }
    return api(endpoint, payload);
  };
  assert.throws(() => openReviewedPr(task, delayed, {stateDir, reviewStateDir: join(testStateRoot, "caffeine", "reviews")}), /publication is pending.*uncertain create/i);
  assert.throws(() => openReviewedPr(task, delayed, {stateDir, reviewStateDir: join(testStateRoot, "caffeine", "reviews")}), /prior attempt may have created/i);
  assert.equal(creates.length, 1);
  visible = true;
  assert.equal(openReviewedPr(task, delayed, {stateDir, reviewStateDir: join(testStateRoot, "caffeine", "reviews")}), url);
  assert.equal(creates.length, 1);
});


test('copies the verified report bytes and metadata, and retries keep one copy', () => {
  const f = fixture();
  const reviewBytes = Buffer.concat([Buffer.from([0xff, 0x0a]), Buffer.from(task.review)]);
  assert.equal(f.open({...task, reviewBytes}), url);
  assert.equal(f.open({...task, reviewBytes}), url);
  const dir = join(testStateRoot, 'caffeine', 'reviews', 'demo', 'product', 'pr-17');
  assert.deepEqual(readFileSync(join(dir, 'review.md')), reviewBytes);
  assert.deepEqual(readdirSync(dir).sort(), ['meta.json', 'review.md']);
  const meta = JSON.parse(readFileSync(join(dir, 'meta.json'), 'utf8'));
  assert.equal(meta.headSha, sha);
  assert.equal(meta.tree, tree);
  assert.equal(meta.pr, 17);
  assert.equal(meta.repo, 'demo/product');
  assert.equal(meta.sha256, createHash('sha256').update(reviewBytes).digest('hex'));
  assert.ok(!Number.isNaN(Date.parse(meta.savedAt)));
  const nextSha = 'c'.repeat(40), nextTask = {...task, sha: nextSha, review: `New review\nReviewed-tree: ${tree}\nVERDICT: PASS\n`};
  const next = fixture({input: nextTask, commit: nextSha, prSha: nextSha});
  assert.equal(next.open(nextTask), url);
  assert.equal(readFileSync(join(dir, 'review.md'), 'utf8'), nextTask.review);
  assert.equal(JSON.parse(readFileSync(join(dir, 'meta.json'), 'utf8')).headSha, nextSha);
  assert.deepEqual(readdirSync(dir).sort(), ['meta.json', 'review.md']);
});

test('does not copy before successful verification and warns if copy cannot be saved', () => {
  const f = fixture({prState: 'closed'});
  f.records.push(f.pull);
  const state = join(testStateRoot, 'verify-failure');
  assert.throws(() => openReviewedPr(task, f.api, {stateDir: f.stateDir, reviewStateDir: state}));
  assert.equal(existsSync(state), false);
  const bad = join(testStateRoot, 'not-a-directory');
  writeFileSync(bad, 'file');
  const ok = fixture();
  const warnings: string[] = [];
  const original = console.error;
  console.error = (...args: unknown[]) => warnings.push(args.join(' '));
  try {
    assert.equal(openReviewedPr(task, ok.api, {stateDir: ok.stateDir, reviewStateDir: bad}), url);
    assert.match(warnings.join(' '), /could not save review report/);
  } finally { console.error = original; }
});

test('recovery case: GitHub publication succeeds while the default review-copy parent is inaccessible', () => {
  const f = fixture();
  const root = mkdtempSync(join(testStateRoot, 'reviews-permissions-'));
  const parent = join(root, 'caffeine');
  mkdirSync(join(parent, 'reviews'), {recursive: true, mode: 0o700});
  const originalStateHome = process.env.XDG_STATE_HOME;
  const originalConsole = console.error;
  const warnings: string[] = [];
  process.env.XDG_STATE_HOME = root;
  console.error = (...args: unknown[]) => warnings.push(args.join(' '));
  try {
    chmodSync(parent, 0o000);
    assert.throws(() => readFileSync(join(parent, 'reviews', 'probe')), {code: 'EACCES'});
    assert.equal(openReviewedPr(task, f.api, {stateDir: f.stateDir}), url);
    assert.match(warnings.join(' '), /could not save review report/);
    chmodSync(parent, 0o700);
    assert.equal(openReviewedPr(task, f.api, {stateDir: f.stateDir}), url);
    assert.equal(f.creates.length, 1);
    assert.equal(readFileSync(join(parent, 'reviews', 'demo', 'product', 'pr-17', 'review.md'), 'utf8'), task.review);
  } finally {
    chmodSync(parent, 0o700);
    console.error = originalConsole;
    if (originalStateHome === undefined) delete process.env.XDG_STATE_HOME;
    else process.env.XDG_STATE_HOME = originalStateHome;
  }
});

test('non-pass, head mismatch, closed and pending publication leave no review copy', () => {
  for (const kind of ['verdict', 'head', 'closed', 'pending']) {
    const f = fixture(kind === 'head' ? {commit: 'c'.repeat(40)} : kind === 'closed' ? {prState: 'closed'} : {});
    if (kind === 'closed') f.records.push(f.pull);
    const dir = join(testStateRoot, `no-copy-${kind}`);
    const input = kind === 'verdict' ? {...task, review: task.review.replace('PASS', 'NEEDS_CHANGES')} : task;
    const api = kind === 'pending' ? (endpoint: string, payload?: Record<string, string | boolean>) => {
      if (endpoint.includes('?')) return [];
      if (payload) throw new Error('lost response');
      return f.api(endpoint);
    } : f.api;
    assert.throws(() => openReviewedPr(input, api, {stateDir: f.stateDir, reviewStateDir: dir}));
    assert.equal(existsSync(dir), false);
  }
});

test('adapter evidence validation blocks publication before any GitHub call', () => {
  const {api, creates, stateDir} = fixture();
  let calls = 0;
  assert.throws(() => openReviewedPr({...task, validateEvidence: () => { throw new Error('workflow incomplete'); }},
    (endpoint, payload) => { calls++; return api(endpoint, payload); }, {stateDir}), /workflow incomplete/);
  assert.equal(calls, 0);
  assert.equal(creates.length, 0);
});

test('both publication APIs preserve the invocation snapshot through evidence validation', async () => {
  for (const deferred of [false, true]) {
    const {api, creates, stateDir} = fixture();
    const options = {stateDir, reviewStateDir: join(stateDir, 'reviews')};
    const input = {...task, validateEvidence() {
      input.title = 'Changed after checks';
      input.body = 'Changed after checks.';
      input.review = 'Changed after checks.';
    }};
    if (deferred) {
      const publication = openReviewedPrEffect(input, api, options);
      input.title = 'Changed before execution';
      input.body = 'Changed before execution.';
      input.review = 'Changed before execution.';
      assert.equal(await Effect.runPromise(publication), url);
    } else {
      assert.equal(openReviewedPr(input, api, options), url);
    }
    assert.equal(input.body, 'Changed after checks.');
    assert.deepEqual(creates, [{base: task.base, head: task.head, title: task.title, body: task.body}]);
    assert.equal(readFileSync(join(options.reviewStateDir, 'demo/product/pr-17/review.md'), 'utf8'), task.review);
  }
});

test('the publication binding preserves tagged failures and reconciles a lost fork response', async () => {
  const input = {...task, headRepo: 'dev/product-fork'};
  const {api, creates, stateDir} = fixture({input, loseReceipt: true});
  const options = {stateDir, reviewStateDir: join(stateDir, 'reviews')};
  const run = (candidate = input, github = api) => Effect.runPromise(openReviewedPrEffect(candidate, github, options));

  await assert.rejects(run({...input, receipts: []}, () => assert.fail('unexpected API call')), InsufficientEvidence);
  await assert.rejects(run(input, fixture({input, remoteTree: 'd'.repeat(40)}).api), HeadMismatch);
  assert.deepEqual(creates, []);
  assert.equal(await run(), url);
  assert.equal(await run(), url);
  assert.deepEqual(creates, [{
    base: task.base, head: 'dev:delivery/17', title: task.title, body: task.body, head_repo: 'product-fork',
  }]);
});
