import assert from 'node:assert/strict';
import test from 'node:test';
import { connect, mockConfig, mockHttp, resultText } from './helpers.js';

const track = (id) => ({
  uri: `spotify:track:${id}`,
  name: id,
  artists: [{ name: 'Artist' }],
});
const player = (isPlaying, progress) => ({
  url: 'me/player?additional_types=track%2Cepisode',
  response: { is_playing: isPlaying, progress_ms: progress, item: track('T') },
});
const queue = (current, next) => ({
  url: 'me/player/queue',
  response: { currently_playing: track(current), queue: next.map(track) },
});
const enqueue = (id) => ({
  url: `me/player/queue?uri=${encodeURIComponent(`spotify:track:${id}`)}`,
  method: 'POST',
});
const next = { url: 'me/player/next', method: 'POST' };
const put = (url) => ({ url, method: 'PUT' });

test('clearQueue skips the added items and resumes the current track where it was', async (t) => {
  mockConfig(t);
  mockHttp(t, [
    player(true, 61000),
    put('me/player/pause'),
    player(false, 61000),
    queue('T', ['A', 'B', 'C1', 'C2']),
    enqueue('T'),
    queue('T', ['A', 'B', 'T', 'C1', 'C2']),
    next,
    queue('A', ['B', 'T', 'C1', 'C2']),
    next,
    queue('B', ['T', 'C1', 'C2']),
    next,
    queue('T', ['C1', 'C2']),
    put('me/player/seek?position_ms=61000'),
    put('me/player/play'),
  ]);
  const client = await connect(t);
  const result = await client.callTool({ name: 'clearQueue', arguments: {} });
  const text = resultText(result);
  assert.match(text, /Cleared 2 items from the queue/);
  assert.match(text, /- "A" by Artist\n- "B" by Artist/);
  assert.doesNotMatch(text, /C1/);
  assert.match(text, /Still playing "T" by Artist from 1:01/);
});

test('removeFromQueue drops added and context items and re-queues the rest in order', async (t) => {
  mockConfig(t);
  mockHttp(t, [
    player(false, 0),
    queue('T', ['A', 'C1', 'C2', 'C3']),
    enqueue('T'),
    queue('T', ['A', 'T', 'C1', 'C2', 'C3']),
    next,
    queue('A', ['T', 'C1', 'C2', 'C3']),
    next,
    queue('T', ['C1', 'C2', 'C3']),
    next,
    queue('C1', ['C2', 'C3']),
    next,
    queue('C2', ['C3']),
    enqueue('T'),
    enqueue('C1'),
    next,
    queue('T', ['C1', 'C3']),
    put('me/player/pause'),
  ]);
  const client = await connect(t);
  const result = await client.callTool({
    name: 'removeFromQueue',
    arguments: { positions: [3, 1] },
  });
  const text = resultText(result);
  assert.match(
    text,
    /Removed 2 items from the queue:\n- "A" by Artist\n- "C2" by Artist/,
  );
});

test('removeFromQueue rejects positions past the end of the queue before touching it', async (t) => {
  mockConfig(t);
  mockHttp(t, [player(false, 1000), queue('T', ['A']), put('me/player/pause')]);
  const client = await connect(t);
  const result = await client.callTool({
    name: 'removeFromQueue',
    arguments: { positions: [5] },
  });
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /No item at position 5/);
});

test('clearQueue reports when nothing is playing', async (t) => {
  mockConfig(t);
  mockHttp(t, [{ url: 'me/player?additional_types=track%2Cepisode' }]);
  const client = await connect(t);
  const result = await client.callTool({ name: 'clearQueue', arguments: {} });
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /Nothing is playing/);
});
