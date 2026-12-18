import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const archive = 'coffee-bean-node.tar.gz';
export const minimalArchive = 'coffee-bean-node-minimal.tar.gz';
export const checksums = (full, minimal) => full + '  ' + archive + '\n' + minimal + '  ' + minimalArchive + '\n';
export const manifestFile = 'release-manifest.json';
export const versionPattern = /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
export const shaPattern = /^[a-f0-9]{40}$/;
export const digest = data => createHash('sha256').update(data).digest('hex');

export function nextVersion(current, bump) {
  const index = ['major', 'minor', 'patch'].indexOf(bump);
  if (index < 0) throw new Error('Choose major, minor or patch');
  if (current === null) return 'v0.1.0';
  const parts = current.match(versionPattern)?.slice(1).map(BigInt);
  if (!parts) throw new Error('Invalid previous version');
  return 'v' + parts.map((n, i) => i < index ? n : i === index ? n + 1n : 0n).join('.');
}

// Compare every published version with the commit recorded at publication.
// Ignore other tag namespaces and pre-releases. Drafts are handled by publish.
export function baseline(releases, tags) {
  const commits = new Map(tags.filter(t => versionPattern.test(t.name)).map(t => [t.name, t.commit.sha]));
  const published = releases.filter(r => !r.draft && !r.prerelease && versionPattern.test(r.tag_name));
  for (const release of published) {
    const sha = commits.get(release.tag_name);
    if (!sha || sha !== release.target_commitish) throw new Error('Missing or moved release tag ' + release.tag_name);
    commits.delete(release.tag_name);
  }
  if (commits.size) throw new Error('Tag without a release: ' + [...commits.keys()].join(', '));
  return published.sort((a, b) => b.tag_name.localeCompare(a.tag_name, 'en', { numeric: true }))[0] ?? null;
}

export function github(repo, token) {
  return async (path, { method = 'GET', data, binary = false } = {}) => {
    const upload = Buffer.isBuffer(data);
    const host = upload ? 'uploads.github.com' : 'api.github.com';
    const response = await fetch(`https://${host}/repos/${repo}/${path}`, {
      method,
      headers: {
        Authorization: 'Bearer ' + token,
        // Actions redirects to a zip from its JSON endpoint. Only release assets need a binary Accept.
        Accept: binary && path.startsWith('releases/assets/') ? 'application/octet-stream' : 'application/vnd.github+json',
        'Content-Type': upload ? 'application/octet-stream' : 'application/json',
      },
      body: upload ? data : JSON.stringify(data),
    });
    if (!response.ok) throw new Error(`${method} ${path} failed (${response.status}): ${await response.text()}`);
    if (response.status === 204) return;
    return binary ? Buffer.from(await response.arrayBuffer()) : response.json();
  };
}

async function pages(api, path) {
  const rows = [];
  for (let page = 1; ; page++) {
    const batch = await api(`${path}?per_page=100&page=${page}`);
    rows.push(...batch);
    if (batch.length < 100) return rows;
  }
}

export async function readiness(api, sha) {
  if (!shaPattern.test(sha) || (await api('branches/main')).commit.sha !== sha) {
    throw new Error('Preview the current main head');
  }
  const { workflow_runs: [run] } = await api(
    `actions/workflows/ci.yml/runs?branch=main&event=push&head_sha=${sha}&per_page=1`);
  if (!run || run.head_sha !== sha || run.conclusion !== 'success') throw new Error('Main CI has not passed');
  const { jobs } = await api(`actions/runs/${run.id}/jobs?filter=latest`);
  if (!jobs.some(j => j.name === 'required' && j.conclusion === 'success')) throw new Error('Missing required check');
}

export async function snapshot(api) {
  const [releases, tags] = await Promise.all([pages(api, 'releases'), pages(api, 'tags')]);
  return { releases, tags, previous: baseline(releases, tags) };
}

export function notes(cwd, previous, sha, migration = '') {
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8' });
  const base = previous?.target_commitish;
  if (base) git('merge-base', '--is-ancestor', base, sha);
  const log = git('log', '--first-parent', '--format=%h%x00%s%x00%b%x00', base ? base + '..' + sha : sha);
  if (!log) throw new Error('No new commits to release');
  const fields = log.trimEnd().split('\0');
  const entries = [];
  for (let i = 0; i + 2 < fields.length; i += 3) {
    const [hash, subject, body] = fields.slice(i, i + 3);
    const pr = subject.match(/^Merge pull request (#\d+) /);
    const title = pr && body.trim() ? body.trim().split('\n')[0] + ' (' + pr[1] + ')' : subject;
    entries.push(`- ${title} · ${hash.trim()}`);
  }
  const headline = previous ? 'Changes since ' + previous.tag_name : 'Initial release';
  return '## ' + headline + '\n\n' + entries.join('\n') + '\n' +
    (migration.trim() ? '\n## Migration\n\n' + migration.trim() + '\n' : '');
}

export function savePreview(dir, info, text) {
  const sha256 = digest(readFileSync(join(dir, archive)));
  const minimalSha256 = digest(readFileSync(join(dir, minimalArchive)));
  const manifest = { ...info, sha256, minimalSha256, notesSha256: digest(text) };
  writeFileSync(join(dir, 'notes.md'), text);
  writeFileSync(join(dir, 'SHA256SUMS'), checksums(sha256, minimalSha256));
  writeFileSync(join(dir, manifestFile), JSON.stringify(manifest, null, 2) + '\n');
  return manifest;
}
