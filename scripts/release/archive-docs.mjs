// Keep the shipped guides readable offline. Links to development files point
// to the source revision that supplied the guide, even after main advances.
import { execFileSync } from 'node:child_process';
import { existsSync, globSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const [, , release, revision] = process.argv;
const source = new Set(execFileSync('git', ['ls-tree', '--full-tree', '-r', '--name-only', '-z', revision],
  { cwd: import.meta.dirname, encoding: 'utf8' }).split('\0'));
const base = `https://github.com/0xroylee/coffee-bean-factory/blob/${revision}/`;
for (const file of globSync(['*.md', 'docs/**/*.md', 'examples/**/*.md',
  'automation/coffee-bean/README.md', 'automation/coffee-bean/lark/README.md'], { cwd: release })) {
  const path = join(release, file);
  const text = readFileSync(path, 'utf8');
  for (const [, asset] of text.matchAll(/\b(?:src|srcset)="([^":]+)"/g)) {
    if (!existsSync(join(release, dirname(file), asset))) throw new Error(`Missing archive artwork: ${asset}`);
  }
  const updated = text.replace(/\]\(([^)#\s:]+)(#[^)\s]*)?\)/g, (link, target, anchor = '') => {
    const relative = join(dirname(file), target);
    if (existsSync(join(release, relative))) return link;
    if (!source.has(relative)) throw new Error(`Missing archive link in ${file}: ${target}`);
    return `](${base}${relative}${anchor})`;
  });
  if (updated !== text) writeFileSync(path, updated);
}
