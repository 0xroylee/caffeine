import {spawnSync} from 'node:child_process';
import {existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {isAbsolute, join, relative, resolve, sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createInterface} from 'node:readline/promises';
import {parseArgs} from 'node:util';

const checkout = fileURLToPath(new URL('../', import.meta.url));

function run(command, args, cwd, capture = false) {
  const result = spawnSync(command, args, {cwd, encoding: 'utf8',
    stdio: ['ignore', capture ? 'pipe' : 'inherit', 'inherit']});
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} failed (${result.signal ?? result.status}).`);
  return result.stdout?.trim();
}

function updateMap(project) {
  const scratch = mkdtempSync(join(tmpdir(), 'caffeine-map-'));
  try {
    const schema = join(scratch, 'schema.json');
    const receipt = join(scratch, 'receipt.json');
    writeFileSync(schema, JSON.stringify({type: 'object', properties: {map_path: {type: 'string'}},
      required: ['map_path'], additionalProperties: false}));
    const prompt = [
      'Use $create-product-feature-map. Read its SKILL.md from ' + join(checkout, 'skills/create-product-feature-map/SKILL.md') + '.',
      'Inspect this target project. Create a source-backed product feature map if missing,',
      'using docs/feature-map.md by default. If the project already has a canonical map, sync it in place and preserve its IDs and unrelated edits.',
      'Verify its relative links and report its project-relative Markdown path in map_path. Only edit the map pages. Do not commit or push.',
    ].join('\n');
    run('codex', ['exec', '--ephemeral', '--sandbox', 'workspace-write', '--skip-git-repo-check',
      '--cd', project, '--output-schema', schema, '--output-last-message', receipt, prompt], project);
    const {map_path: mapPath} = JSON.parse(readFileSync(receipt, 'utf8'));
    if (typeof mapPath !== 'string' || isAbsolute(mapPath) || !/\.md$/i.test(mapPath)) {
      throw new Error('Codex did not return a project-relative Markdown map.');
    }
    const file = realpathSync(resolve(project, mapPath));
    const rel = relative(project, file);
    if (rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel) || !statSync(file).isFile() || !readFileSync(file, 'utf8').trim()) {
      throw new Error('The reported feature map is outside the project or empty.');
    }
    console.log(`Feature map: ${file}`);
  } finally {
    rmSync(scratch, {recursive: true, force: true});
  }
}

function initAgents(project) {
  const prompt = [
    'Use $init-agents. Read its SKILL.md from ' + join(checkout, 'skills/init-agents/SKILL.md') + '.',
    'Create the repository instruction files if missing; otherwise enhance them in place and preserve existing instructions and wording.',
    'Only edit AGENTS.md and CLAUDE.md files. Do not commit or push.',
  ].join('\n');
  run('codex', ['exec', '--ephemeral', '--sandbox', 'workspace-write', '--skip-git-repo-check', '--cd', project, prompt], project);
  const file = join(project, 'AGENTS.md');
  if (!existsSync(file) || !readFileSync(file, 'utf8').trim()) throw new Error('init-agents did not leave a non-empty AGENTS.md.');
  console.log(`Instruction files: ${file}`);
}

async function offerInitAgents(project, requested) {
  const exists = existsSync(join(project, 'AGENTS.md'));
  let yes = requested;
  if (!requested && process.stdin.isTTY && process.stdout.isTTY) {
    const rl = createInterface({input: process.stdin, output: process.stdout});
    try {
      const answer = await rl.question(exists ? 'Enhance the existing AGENTS.md with init-agents? [y/N] ' : 'Create AGENTS.md with init-agents? [y/N] ');
      yes = /^(y|yes)$/i.test(answer.trim());
    } finally { rl.close(); }
  } else if (!requested) {
    console.log(exists ? 'Instruction files: AGENTS.md found. Ask for init-agents to enhance it.'
      : 'Instruction files: no AGENTS.md yet. Ask for init-agents to create it.');
  }
  if (yes) initAgents(project);
}

async function setup() {
  const {values, positionals} = parseArgs({allowPositionals: true, options: {
    'backup-existing': {type: 'boolean'}, 'init-agents': {type: 'boolean'}, help: {type: 'boolean', short: 'h'},
  }});
  if (values.help || positionals.length > 1) {
    console.log('Usage: node scripts/setup-project.mjs [--backup-existing] [--init-agents] [PROJECT_DIRECTORY]');
    if (!values.help) process.exitCode = 2;
    return;
  }
  const target = realpathSync(positionals[0] ?? '.');
  const root = spawnSync('git', ['rev-parse', '--show-toplevel'], {cwd: target, encoding: 'utf8'});
  if (root.error) throw root.error;
  const project = root.status === 0 ? realpathSync(root.stdout.trimEnd()) : target;
  console.log(`Setting up project: ${project}`);
  run('codex', ['--version'], project);
  const options = values['backup-existing'] ? ['--backup-existing'] : [];
  run(join(checkout, 'scripts/install-skills.sh'), ['all', ...options], project);
  updateMap(project);
  await offerInitAgents(project, values['init-agents']);
}

try { await setup(); } catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
