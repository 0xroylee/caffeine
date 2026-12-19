import "./state.mjs";
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { archive, minimalArchive, digest, github, savePreview } from '../scripts/release/controller.mjs';
import { download, publish } from '../scripts/release/publish.mjs';

const approval = { repo: 'example/caffeine', runId: '31', sha: 'a'.repeat(40), version: 'v0.1.0' };

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'caffeine-release-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, archive), 'test archive');
  writeFileSync(join(dir, minimalArchive), 'test minimal archive');
  savePreview(dir, { ...approval, current: null, bump: 'patch' }, '# Notes\n');
  execFileSync('zip', ['-q', 'artifact.zip', archive, minimalArchive, 'release-manifest.json', 'SHA256SUMS', 'notes.md'], { cwd: dir });
  const zip = readFileSync(join(dir, 'artifact.zip'));
  const repository = { full_name: approval.repo };
  const state = {
    preview: { repository, head_repository: repository, path: '.github/workflows/release-preview.yml',
      event: 'workflow_dispatch', head_branch: 'main', head_sha: approval.sha, run_attempt: 1, conclusion: 'success' },
    item: { id: 12, name: 'caffeine-preview', digest: 'sha256:' + digest(zip),
      expires_at: new Date(Date.now() + 3600000), created_at: new Date() },
    head: approval.sha, releases: [], tags: [], assets: new Map(), writes: [],
  };
  async function api(path, { method = 'GET', data } = {}) {
    const [endpoint, query] = path.split('?');
    if (method !== 'GET') state.writes.push([method, endpoint]);
    switch (endpoint) {
      case 'actions/runs/31': return state.preview;
      case 'actions/runs/31/artifacts': return { artifacts: [state.item] };
      case 'actions/artifacts/12/zip': return zip;
      case 'branches/main': return { commit: { sha: state.head } };
      case 'actions/workflows/ci.yml/runs':
        return { workflow_runs: [{ id: 7, head_sha: approval.sha, conclusion: 'success' }] };
      case 'actions/runs/7/jobs': return { jobs: [{ name: 'required', conclusion: 'success' }] };
      case 'tags': return state.tags;
      case 'releases':
        if (method === 'GET') return structuredClone(state.releases);
        state.releases.push({ ...data, id: 9, assets: [] });
        return structuredClone(state.releases[0]);
      case 'releases/9/assets': {
        const name = new URLSearchParams(query).get('name');
        if (state.failAt === name) throw new Error('Interrupted');
        const id = state.assets.size + 1;
        state.releases[0].assets.push({ id, name, state: 'uploaded' });
        state.assets.set(id, data);
        if (state.moved) state.head = 'b'.repeat(40);
        return;
      }
      case 'releases/9':
        assert.equal(data.draft, false);
        assert.equal(state.assets.size, 4);
        state.releases[0].draft = false;
        state.tags.push({ name: approval.version, commit: { sha: approval.sha } });
        return;
      default:
        if (endpoint.startsWith('releases/assets/')) return state.assets.get(Number(endpoint.split('/').at(-1)));
        throw new Error('Unexpected request ' + path);
    }
  }
  return { api, state };
}

test('only accepts the matching successful main preview with an unexpired verified artifact', async t => {
  const { api, state } = fixture(t);
  for (const change of [{ head_branch: 'topic' }, { event: 'pull_request' }, { conclusion: 'failure' },
    { run_attempt: 2 }, { path: 'other.yml' }, { head_repository: { full_name: 'foreign/repo' } }]) {
    const original = state.preview;
    state.preview = { ...original, ...change };
    await assert.rejects(download(api, approval), /successful preview/);
    state.preview = original;
  }
  state.item.expired = true;
  await assert.rejects(download(api, approval), /expired/);
  state.item.expired = false;
  state.item.digest = 'bad';
  await assert.rejects(download(api, approval), /digest/);
  assert.deepEqual(state.writes, []);
});

test('approval, baseline, tag and file mismatches prevent all writes', async t => {
  const { api, state } = fixture(t);
  const files = await download(api, approval);
  for (const key of [archive, minimalArchive, 'SHA256SUMS', 'notes.md']) {
    await assert.rejects(publish(api, approval, { ...files, [key]: Buffer.from('changed') }), /approval/);
  }
  await assert.rejects(publish(api, { ...approval, version: 'v0.2.0' }, files), /approval/);
  state.tags.push({ name: 'v0.0.9', commit: { sha: 'c'.repeat(40) } });
  await assert.rejects(publish(api, approval, files), /without a release/);
  state.releases.push({ tag_name: 'v0.0.9', target_commitish: 'c'.repeat(40) });
  await assert.rejects(publish(api, approval, files), /baseline changed/);
  assert.deepEqual(state.writes, []);
});

test('resume a partial draft, publish tested bytes once and verify a retry without writes', async t => {
  const { api, state } = fixture(t);
  const files = await download(api, approval);
  assert.equal(files.SHA256SUMS.toString(),
    `${digest(files[archive])}  ${archive}\n${digest(files[minimalArchive])}  ${minimalArchive}\n`);
  state.failAt = minimalArchive;
  await assert.rejects(publish(api, approval, files), /Interrupted/);
  assert.equal(state.releases[0].draft, true);
  assert.equal(state.assets.size, 1);
  state.failAt = null;
  await publish(api, approval, files);
  assert.equal(state.releases[0].draft, false);
  assert.equal(state.tags.length, 1);
  assert.deepEqual(state.assets.get(1), files[archive]);
  assert.deepEqual(state.assets.get(2), files[minimalArchive]);
  const count = state.writes.length;
  await publish(api, approval, files);
  assert.equal(state.writes.length, count);
  assert.deepEqual(state.writes.map(([method]) => method), [
    'POST', 'POST', 'POST', // Create draft, upload full, attempt minimal.
    'POST', 'POST', 'POST', 'PATCH', // Retry minimal, upload checksums and manifest, publish once.
  ]);
});

test('changed main or conflicting draft bytes block final publication', async t => {
  const { api, state } = fixture(t);
  const files = await download(api, approval);
  state.moved = true;
  await assert.rejects(publish(api, approval, files), /current main/);
  state.head = approval.sha;
  state.assets.set(1, Buffer.from('wrong bytes'));
  await assert.rejects(publish(api, approval, files), /Conflicting release asset/);
  assert.equal(state.releases[0].draft, true);
  assert.equal(state.tags.length, 0);
});

test('artifact redirects and release asset downloads use their respective API media types', async t => {
  const bytes = Buffer.from([0xff, 0, 1]);
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (url, { headers }) => {
    requests.push([new URL(url).pathname, headers.Accept]);
    return new Response(bytes);
  });
  const api = github('example/caffeine', 'fixture');
  for (const path of ['actions/artifacts/12/zip', 'releases/assets/9']) {
    assert.deepEqual(await api(path, { binary: true }), bytes);
  }
  assert.deepEqual(requests, [
    ['/repos/example/caffeine/actions/artifacts/12/zip', 'application/vnd.github+json'],
    ['/repos/example/caffeine/releases/assets/9', 'application/octet-stream'],
  ]);
});
