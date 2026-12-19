import "./state.mjs";
import assert from 'node:assert/strict';
import test from 'node:test';
import {labelPr} from '../skills/label-pr-by-area/scripts/label-pr.mjs';

const input = {repo: 'acme/shop', number: '14', head: 'a'.repeat(40),
  names: ['area: payments', 'feature:order.refund', 'Area: Payments']};

function fixture() {
  const labels = ['needs review'];
  const catalog = ['needs review', 'Area: Payments'];
  const writes = [];
  const state = {head: input.head};
  function api(path, {body, pages} = {}) {
    if (path === 'repos/acme/shop/pulls/14') {
      return {base: {repo: {full_name: input.repo}}, head: {sha: state.head, repo: {full_name: 'fork/shop'}},
        html_url: 'https://github.com/acme/shop/pull/14', labels: labels.map(name => ({name}))};
    }
    if (path === 'repos/acme/shop/labels?per_page=100') {
      assert.equal(pages, true);
      return catalog.map(name => ({name}));
    }
    writes.push({path, body});
    if (path === 'repos/acme/shop/labels') {
      assert.ok(!catalog.includes(body.name));
      catalog.push(body.name);
    } else {
      assert.equal(path, 'repos/acme/shop/issues/14/labels');
      for (const name of body.labels) {
        assert.ok(catalog.includes(name));
        if (!labels.includes(name)) labels.push(name);
      }
    }
  }
  return {api, labels, writes, state};
}

test('preview reuses catalog casing, deduplicates and identifies missing feature labels without writing', () => {
  const f = fixture();
  const result = labelPr(input, f.api);
  assert.deepEqual(result.wouldAdd, ['Area: Payments']);
  assert.deepEqual(result.missing, ['feature:order.refund']);
  assert.deepEqual(f.writes, []);
});

test('additive labeling on the base of a fork PR preserves manual labels and reports pending definitions', () => {
  const f = fixture();
  const result = labelPr({...input, apply: true}, f.api);
  assert.deepEqual(result.verified, ['Area: Payments']);
  assert.deepEqual(result.missing, ['feature:order.refund']);
  assert.deepEqual(f.labels, ['needs review', 'Area: Payments']);
  assert.equal(f.writes.length, 1);
});

test('retry after a lost add receipt verifies both labels without creating or adding them again', () => {
  const f = fixture();
  const options = {...input, apply: true, createMissing: true};
  assert.throws(() => labelPr(options, (path, args) => {
    const result = f.api(path, args);
    if (path.endsWith('/issues/14/labels')) throw new Error('response lost');
    return result;
  }), /response lost/);
  const retry = labelPr(options, f.api);
  assert.deepEqual(retry.verified, ['Area: Payments', 'feature:order.refund']);
  assert.deepEqual(retry.added, []);
  assert.deepEqual(f.labels, ['needs review', ...retry.verified]);
  assert.equal(f.writes.length, 2);
});

test('a moved head blocks creating or attaching labels selected from the older diff', () => {
  const f = fixture();
  assert.throws(() => labelPr({...input, apply: true, createMissing: true}, (path, args) => {
    const result = f.api(path, args);
    if (args?.pages) f.state.head = 'b'.repeat(40);
    return result;
  }), /head changed/);
  assert.deepEqual(f.writes, []);
});
