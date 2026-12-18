import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { archive, minimalArchive, checksums, digest, github, manifestFile, nextVersion, readiness, shaPattern, snapshot, versionPattern } from './controller.mjs';

const assetNames = [archive, minimalArchive, 'SHA256SUMS', manifestFile];

export async function download(api, { repo, runId, sha, version }) {
  if (!/^[1-9]\d*$/.test(runId) || !shaPattern.test(sha) || !versionPattern.test(version)) {
    throw new Error('Enter the preview ID, full commit and version from the summary');
  }
  const run = await api('actions/runs/' + runId);
  if (run.repository.full_name !== repo || run.head_repository?.full_name !== repo ||
      run.path !== '.github/workflows/release-preview.yml' || run.event !== 'workflow_dispatch' ||
      run.head_branch !== 'main' || run.head_sha !== sha || run.run_attempt !== 1 || run.conclusion !== 'success') {
    throw new Error('Expected a successful preview for this main commit');
  }
  const { artifacts } = await api(`actions/runs/${runId}/artifacts?name=coffee-bean-preview`);
  const [item] = artifacts;
  if (artifacts.length !== 1 || item.name !== 'coffee-bean-preview' || item.expired ||
      !(Date.parse(item.expires_at) > Date.now()) || Date.now() - Date.parse(item.created_at) >= 7 * 86400000) {
    throw new Error('Missing or expired artifact. Start a new preview');
  }
  const zip = await api(`actions/artifacts/${item.id}/zip`, { binary: true });
  if (item.digest !== 'sha256:' + digest(zip)) throw new Error('Preview artifact digest mismatch');
  // Read the expected files as data. Never extract or execute the package here.
  const dir = mkdtempSync(join(tmpdir(), 'bean-publish-'));
  try {
    const path = join(dir, 'preview.zip');
    writeFileSync(path, zip);
    return Object.fromEntries([...assetNames, 'notes.md'].map(name =>
      [name, execFileSync('unzip', ['-p', path, name], { maxBuffer: 128 * 1024 * 1024 })]));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function verifyAssets(api, release, files, resume = false) {
  const seen = new Set();
  for (const asset of release.assets) {
    if (!assetNames.includes(asset.name) || seen.has(asset.name)) throw new Error('Unexpected release asset');
    const endpoint = 'releases/assets/' + asset.id;
    if (resume && asset.state === 'starter' && asset.size === 0) {
      await api(endpoint, { method: 'DELETE' });
      continue;
    }
    const bytes = await api(endpoint, { binary: true });
    if (asset.state !== 'uploaded' || !bytes.equals(files[asset.name])) {
      throw new Error('Conflicting release asset ' + asset.name);
    }
    seen.add(asset.name);
  }
  const missing = assetNames.filter(name => !seen.has(name));
  if (missing.length && !resume) throw new Error('Missing release assets');
  for (const name of missing) {
    await api(`releases/${release.id}/assets?name=${name}`, { method: 'POST', data: files[name] });
  }
}

export async function publish(api, approval, files) {
  const { repo, runId, sha, version } = approval;
  const m = JSON.parse(files[manifestFile]);
  const hash = digest(files[archive]);
  const minimalHash = digest(files[minimalArchive]);
  if (m.repo !== repo || m.runId !== runId || m.sha !== sha || m.version !== version ||
      m.sha256 !== hash || m.minimalSha256 !== minimalHash || m.notesSha256 !== digest(files['notes.md']) ||
      files.SHA256SUMS.toString() !== checksums(hash, minimalHash) ||
      nextVersion(m.current, m.bump) !== version) throw new Error('Preview data does not match approval');

  const body = files['notes.md'].toString().trimEnd() + `\n\n<!-- preview ${runId} ${digest(files[manifestFile])} -->`;
  function checkIdentity(release) {
    if (release.tag_name !== version || release.target_commitish !== sha || release.prerelease ||
        release.body !== body) throw new Error('Conflicting release for ' + version);
  }
  async function inspect() {
    await readiness(api, sha);
    const { previous, releases } = await snapshot(api);
    const matches = releases.filter(r => r.tag_name === version);
    if (matches.length > 1) throw new Error('Multiple releases for ' + version);
    const [release] = matches;
    if (release) checkIdentity(release);
    if (release && !release.draft) {
      await verifyAssets(api, release, files);
    } else if ((previous?.tag_name ?? null) !== m.current) {
      throw new Error('Release baseline changed. Start a new preview');
    }
    return release;
  }

  let release = await inspect();
  if (release && !release.draft) return release;
  if (!release) {
    release = await api('releases', { method: 'POST', data: {
      tag_name: version, name: version, body, target_commitish: sha, draft: true,
    } });
    checkIdentity(release);
    if (!release.draft) throw new Error('Expected a draft release');
  }
  await verifyAssets(api, release, files, true);
  const draft = await inspect();
  if (!draft?.draft || draft.id !== release.id) throw new Error('Draft changed before publication');
  await verifyAssets(api, draft, files);
  // GitHub creates the tag at target_commitish when the draft becomes public.
  await api('releases/' + draft.id, { method: 'PATCH', data: { draft: false } });
  const result = await inspect();
  if (!result || result.draft || result.id !== draft.id) throw new Error('Publication unconfirmed. Retry the same preview');
  return result;
}

if (import.meta.main) {
  const { GITHUB_REPOSITORY: repo, PREVIEW: runId, COMMIT: sha, VERSION: version, GH_TOKEN } = process.env;
  if (process.env.GITHUB_REF !== 'refs/heads/main' || sha !== process.env.GITHUB_SHA) {
    throw new Error('Approval must match the main commit being run');
  }
  const api = github(repo, GH_TOKEN);
  const approval = { repo, runId, sha, version };
  const release = await publish(api, approval, await download(api, approval));
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, `Verified [${version}](${release.html_url}) at ${sha}\n`);
}
