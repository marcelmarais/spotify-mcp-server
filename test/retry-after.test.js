import assert from 'node:assert/strict';
import test from 'node:test';
import { parseRetryAfter } from '../build/retry-after.js';

const now = Date.parse('2026-12-04T20:00:00Z');

test('parses delay-seconds', () => {
  assert.equal(parseRetryAfter('120', now), 120_000);
  assert.equal(parseRetryAfter('0', now), 0);
  assert.equal(parseRetryAfter(' 5 ', now), 5_000);
});

test('parses an HTTP-date relative to now', () => {
  assert.equal(parseRetryAfter('Fri, 04 Dec 2026 20:02:00 GMT', now), 120_000);
  assert.equal(
    parseRetryAfter('Fri, 04 Dec 2026 19:59:00 GMT', now),
    0,
    'a date in the past means retry now',
  );
});

test('ignores missing or malformed values', () => {
  for (const value of [
    null,
    undefined,
    '',
    'soon',
    '-3',
    '1.5e400',
    'Fri, 99 Foo',
  ])
    assert.equal(parseRetryAfter(value, now), undefined, String(value));
});
