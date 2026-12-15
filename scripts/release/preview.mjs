import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { archive, github, nextVersion, notes, readiness, savePreview, snapshot } from './controller.mjs';

const { GITHUB_REPOSITORY: repo, GITHUB_SHA: sha, GITHUB_RUN_ID: runId, GH_TOKEN,
  GITHUB_STEP_SUMMARY, RUNNER_TEMP, BUMP: bump, MIGRATION: migration } = process.env;
if (process.env.GITHUB_REF !== 'refs/heads/main' ||
    execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim() !== sha) {
  throw new Error('Run preview from main');
}
const api = github(repo, GH_TOKEN);
await readiness(api, sha);
const { previous } = await snapshot(api);
const current = previous?.tag_name ?? null;
const version = nextVersion(current, bump);
const text = notes('.', previous, sha, migration);
const dir = join(RUNNER_TEMP, 'preview');
mkdirSync(dir);
const file = join(dir, archive);
execFileSync('sh', ['automation/coffee-bean/scripts/package-runtime.sh', file, version], { stdio: 'inherit' });
execFileSync('sh', ['scripts/release/smoke.sh', file, version, sha], { stdio: 'inherit' });
const manifest = savePreview(dir, { repo, runId, current, version, bump, sha }, text);
appendFileSync(GITHUB_STEP_SUMMARY, `# Coffee Bean release preview

| Field | Value |
| --- | --- |
| Preview run | ${runId} |
| Current | ${current ?? 'No releases'} |
| Proposed | ${version} |
| Commit | ${sha} |
| SHA-256 | ${manifest.sha256} |
| CI and clean installation | Passed |
| Status | Awaiting publication |

${text}`);
