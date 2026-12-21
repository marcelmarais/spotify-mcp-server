import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  classifyRequest,
  createRateLimiter,
  RateLimitGuardError,
} from '../build/ratelimit.js';

const API = 'https://api.spotify.com/v1/';

function setup(t, overrides = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'spotify-rl-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const clock = { now: 1_000_000 };
  const calls = [];
  const sleeps = [];
  const responses = [];
  const options = {
    stateFile: path.join(dir, 'state.json'),
    maxWaitMs: 60_000,
    buckets: {
      general: { minGapMs: 0, windows: [{ ms: 30_000, max: 3 }] },
      playlist: {
        minGapMs: 1_000,
        windows: [
          { ms: 60_000, max: 2 },
          { ms: 3_600_000, max: 4 },
        ],
      },
    },
    now: () => clock.now,
    sleep: async (ms) => {
      sleeps.push(ms);
      clock.now += ms;
    },
    fetch: async (url) => {
      calls.push({ url: String(url), at: clock.now });
      return responses.shift() ?? new Response('{}', { status: 200 });
    },
    ...overrides,
  };
  const make = () => createRateLimiter(options);
  return { clock, calls, sleeps, responses, make, options };
}

test('classifies playlist endpoints separately', () => {
  assert.equal(classifyRequest(`${API}me/playlists`), 'playlist');
  assert.equal(classifyRequest(`${API}playlists/abc/items?x=1`), 'playlist');
  assert.equal(classifyRequest(`${API}users/tom/playlists`), 'playlist');
  assert.equal(classifyRequest(`${API}me/tracks`), 'general');
  assert.equal(classifyRequest(`${API}search?q=playlists`), 'general');
  assert.equal(
    classifyRequest('https://accounts.spotify.com/api/token'),
    undefined,
  );
});

test('requests outside the Web API are not throttled', async (t) => {
  const { make, calls, sleeps } = setup(t);
  const limiter = make();
  for (let i = 0; i < 10; i++)
    await limiter.fetch('https://accounts.spotify.com/api/token');
  assert.equal(calls.length, 10);
  assert.deepEqual(sleeps, []);
});

test('waits when the rolling general window is full', async (t) => {
  const { make, calls, sleeps } = setup(t);
  const limiter = make();
  for (let i = 0; i < 4; i++) await limiter.fetch(`${API}me/tracks`);
  assert.equal(calls.length, 4);
  assert.equal(sleeps.length, 1);
  assert.equal(calls[3].at - calls[0].at, 30_000);
});

test('keeps a minimum gap between playlist requests', async (t) => {
  const { make, calls } = setup(t);
  const limiter = make();
  await limiter.fetch(`${API}me/playlists`);
  await limiter.fetch(`${API}playlists/x/items`);
  assert.equal(calls[1].at - calls[0].at, 1_000);
});

test('refuses without calling Spotify when a long playlist budget is used up', async (t) => {
  const { make, calls, clock } = setup(t);
  const limiter = make();
  for (let i = 0; i < 4; i++) {
    await limiter.fetch(`${API}me/playlists`);
    clock.now += 61_000;
  }
  await assert.rejects(
    limiter.fetch(`${API}me/playlists`),
    (error) =>
      error instanceof RateLimitGuardError && /playlist/i.test(error.message),
  );
  assert.equal(calls.length, 4);
  // Non-playlist calls keep working.
  await limiter.fetch(`${API}me/tracks`);
  assert.equal(calls.length, 5);
});

test('budget is shared through the state file across limiter instances', async (t) => {
  const { make, calls, clock } = setup(t);
  for (let i = 0; i < 4; i++) {
    await make().fetch(`${API}me/playlists`);
    clock.now += 61_000;
  }
  await assert.rejects(make().fetch(`${API}me/playlists`), RateLimitGuardError);
  assert.equal(calls.length, 4);
});

test('a 429 with a long Retry-After blocks every process until it expires', async (t) => {
  const { make, calls, clock, responses } = setup(t);
  responses.push(
    new Response('', { status: 429, headers: { 'Retry-After': '79200' } }),
  );
  const res = await make().fetch(`${API}playlists/x/items`);
  assert.equal(res.status, 429);
  await assert.rejects(
    make().fetch(`${API}me/playlists`),
    (error) =>
      error instanceof RateLimitGuardError && /429/.test(error.message),
  );
  assert.equal(calls.length, 1);
  await make().fetch(`${API}me/tracks`);
  assert.equal(calls.length, 2, 'a playlist block does not stop other calls');
  clock.now += 79_200_000;
  await make().fetch(`${API}me/playlists`);
  assert.equal(calls.length, 3);
});

test('a 429 on a general endpoint blocks all endpoints, short blocks are waited out', async (t) => {
  const { make, calls, sleeps, responses } = setup(t);
  responses.push(
    new Response('', { status: 429, headers: { 'Retry-After': '5' } }),
  );
  const limiter = make();
  await limiter.fetch(`${API}me/tracks`);
  await limiter.fetch(`${API}me/playlists`);
  assert.equal(calls.length, 2);
  assert.deepEqual(sleeps, [5_000]);
});

test('pacing can be switched off, recorded blocks still apply', async (t) => {
  const { make, calls, responses, options } = setup(t);
  options.pacing = false;
  const limiter = make();
  for (let i = 0; i < 10; i++) await limiter.fetch(`${API}me/playlists`);
  assert.equal(calls.length, 10);
  responses.push(
    new Response('', { status: 429, headers: { 'Retry-After': '3600' } }),
  );
  await limiter.fetch(`${API}me/tracks`);
  await assert.rejects(limiter.fetch(`${API}me/tracks`), RateLimitGuardError);
});

test('a corrupt state file is ignored instead of breaking every call', async (t) => {
  const { make, calls, options } = setup(t);
  fs.writeFileSync(options.stateFile, '{not json');
  await make().fetch(`${API}me/tracks`);
  assert.equal(calls.length, 1);
});

test('QUOTA_EXCEEDED without Retry-After blocks for the quota cooldown', async (t) => {
  const { make, calls, clock, responses } = setup(t);
  responses.push(
    new Response(
      JSON.stringify({
        error: {
          status: 429,
          message: 'Too many requests',
          reason: 'QUOTA_EXCEEDED',
        },
      }),
      { status: 429 },
    ),
  );
  const res = await make().fetch(`${API}me/tracks`);
  assert.equal(res.status, 429);
  assert.equal(
    (await res.json()).error.reason,
    'QUOTA_EXCEEDED',
    'the caller still sees the original body',
  );
  await assert.rejects(
    make().fetch(`${API}me/tracks`),
    (error) =>
      error instanceof RateLimitGuardError && /quota/i.test(error.message),
  );
  assert.equal(calls.length, 1);
  clock.now += 3_600_000;
  await make().fetch(`${API}me/tracks`);
  assert.equal(calls.length, 2);
});

test('a 429 with an HTTP-date Retry-After is persisted like delay-seconds', async (t) => {
  const { make, calls, clock, responses } = setup(t);
  const until = new Date(clock.now + 7_200_000).toUTCString();
  responses.push(
    new Response('', { status: 429, headers: { 'Retry-After': until } }),
  );
  await make().fetch(`${API}playlists/x/items`);
  await assert.rejects(make().fetch(`${API}me/playlists`), RateLimitGuardError);
  assert.equal(calls.length, 1);
  clock.now += 7_200_000;
  await make().fetch(`${API}me/playlists`);
  assert.equal(calls.length, 2);
});
