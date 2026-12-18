import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

test('the GitHub issue template matches the Caffeine intake form', () => {
  const source = new URL('../issue-template/task.yml', import.meta.url);
  const published = new URL('../../../.github/ISSUE_TEMPLATE/task.yml', import.meta.url);
  assert.equal(readFileSync(published, 'utf8'), readFileSync(source, 'utf8'));
});
