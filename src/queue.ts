import { z } from 'zod';
import { defineTool } from './tool.js';
import type { SpotifyHandlerExtra } from './types.js';
import { formatDuration, spotifyFetch } from './utils.js';

const QUEUE_WINDOW = 20;
const MAX_ITEMS = 200;
const POLL_MS = 250;
const TIMEOUT_MS = 8000;
const MARKER_TIMEOUT_MS = 2000;

type RawItem = {
  uri?: string;
  name?: string;
  artists?: Array<{ name: string }>;
  show?: { name: string };
} | null;

type Item = { uri: string; label: string };
type QueueView = { current?: string; next: Item[] };
type Removal = { added: true } | { positions: number[] };

function toItem(raw: RawItem): Item {
  const name = raw?.name ?? 'Unknown';
  const by =
    raw?.artists?.map((artist) => artist.name).join(', ') ?? raw?.show?.name;
  return {
    uri: raw?.uri ?? '',
    label: by ? `"${name}" by ${by}` : `"${name}"`,
  };
}

const sleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

async function readPlayback() {
  const playback = await spotifyFetch<
    | { is_playing: boolean; progress_ms: number | null; item: RawItem }
    | undefined
  >('me/player', { query: { additional_types: 'track,episode' } });
  if (!playback?.item?.uri) {
    throw new Error('Nothing is playing on Spotify right now.');
  }
  return {
    item: toItem(playback.item),
    progressMs: playback.progress_ms ?? 0,
    isPlaying: playback.is_playing,
  };
}

async function readQueue(): Promise<QueueView> {
  const queue = await spotifyFetch<{
    currently_playing: RawItem;
    queue?: RawItem[];
  }>('me/player/queue');
  return {
    current: queue.currently_playing?.uri,
    next: (queue.queue ?? []).map(toItem),
  };
}

async function waitFor(
  check: (view: QueueView) => boolean,
  timeoutMs = TIMEOUT_MS,
): Promise<QueueView | undefined> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const view = await readQueue();
    if (check(view)) return view;
    if (Date.now() >= deadline) return undefined;
    await sleep(POLL_MS);
  }
}

function locateMarker(before: Item[], after: Item[], marker: string): number {
  for (let i = 0; i < after.length; i++) {
    if (i > 0 && after[i - 1].uri !== before[i - 1]?.uri) return -1;
    if (after[i].uri !== marker) continue;
    const rest = after.slice(i + 1);
    if (
      rest.every(
        (item, k) => i + k >= before.length || item.uri === before[i + k].uri,
      )
    ) {
      return i;
    }
  }
  return -1;
}

async function rewriteQueue(removal: Removal) {
  const start = await readPlayback();
  if (start.isPlaying) {
    await spotifyFetch('me/player/pause', { method: 'PUT' });
  }
  try {
    const { item: playing, progressMs } = start.isPlaying
      ? await readPlayback()
      : start;
    const marker = playing.uri;
    const before = await readQueue();

    if ('positions' in removal) {
      const missing = removal.positions.filter((p) => p > before.next.length);
      if (missing.length > 0) {
        throw new Error(
          `No item at position ${missing.join(', ')}: the queue shows ${before.next.length} upcoming items.`,
        );
      }
    }

    await spotifyFetch('me/player/queue', {
      method: 'POST',
      query: { uri: marker },
    });
    const truncated = before.next.length >= QUEUE_WINDOW;
    const seen = await waitFor(
      (view) => locateMarker(before.next, view.next, marker) !== -1,
      truncated ? MARKER_TIMEOUT_MS : TIMEOUT_MS,
    );
    if (!(seen || truncated)) {
      throw new Error(
        'Spotify did not show the track that was re-queued to find where the queue ends.',
      );
    }

    const known: Item[] = [...(seen ?? before).next];
    let added = seen ? locateMarker(before.next, seen.next, marker) : -1;
    let consumed = 0;

    const skipTo = async (target: number) => {
      while (consumed < target) {
        if (consumed >= known.length) {
          known.push(...(await readQueue()).next);
          if (consumed >= known.length) {
            throw new Error('The queue ran out before the rewrite finished.');
          }
        }
        const expected = known[consumed];
        const following = known[consumed + 1]?.uri;
        await spotifyFetch('me/player/next', { method: 'POST' });
        const moved = await waitFor(
          (view) =>
            view.current === expected.uri &&
            (following === undefined || view.next[0]?.uri === following),
        );
        if (!moved) {
          throw new Error(
            `Spotify did not move on to ${expected.label} after ${consumed} skips.`,
          );
        }
        consumed++;
      }
    };

    while (added === -1) {
      if (known.length > MAX_ITEMS) {
        throw new Error(
          `More than ${MAX_ITEMS} items were added to the queue; clear it in the Spotify app instead.`,
        );
      }
      await skipTo(known.length);
      known.push(...(await readQueue()).next);
      added = known.findIndex(
        (item, i) => i >= consumed && item.uri === marker,
      );
      if (added === -1 && consumed === known.length) {
        throw new Error('Lost track of the queue while skipping through it.');
      }
    }

    const removed = new Set(
      'added' in removal
        ? Array.from({ length: added }, (_, i) => i)
        : removal.positions.map((p) => (p - 1 < added ? p - 1 : p)),
    );
    const end = Math.max(added, ...[...removed].map((i) => i + 1));
    await skipTo(end);

    const requeue = [
      ...(end > added ? [playing] : []),
      ...known.slice(0, end).filter((_, i) => i !== added && !removed.has(i)),
    ];
    for (const item of requeue) {
      await spotifyFetch('me/player/queue', {
        method: 'POST',
        query: { uri: item.uri },
      });
    }
    await spotifyFetch('me/player/next', { method: 'POST' });
    if (!(await waitFor((view) => view.current === marker))) {
      throw new Error(`Spotify did not return to ${playing.label}.`);
    }
    if (progressMs > 0) {
      await spotifyFetch('me/player/seek', {
        method: 'PUT',
        query: { position_ms: progressMs },
      });
    }

    return {
      playing,
      progressMs,
      added,
      removed: known.filter((_, i) => removed.has(i)),
    };
  } finally {
    const restore = start.isPlaying ? 'play' : 'pause';
    await spotifyFetch(`me/player/${restore}`, { method: 'PUT' }).catch(
      () => undefined,
    );
  }
}

function describe(result: Awaited<ReturnType<typeof rewriteQueue>>) {
  const list = result.removed.map((item) => `- ${item.label}`).join('\n');
  const still = `Still playing ${result.playing.label} from ${formatDuration(result.progressMs)}.`;
  return { list, still };
}

function failure(action: string, error: unknown) {
  return {
    content: [
      {
        type: 'text' as const,
        text: `Error ${action}: ${error instanceof Error ? error.message : String(error)}`,
      },
    ],
    isError: true,
  };
}

const clearQueue = defineTool({
  name: 'clearQueue',
  description:
    'Clear the playback queue, like the Spotify app\'s "Clear queue": removes every item added to the queue ' +
    '(by addToQueue or by hand) and keeps the current track playing at its position. ' +
    'The playing playlist or album continues after it. The Web API has no clear endpoint, so this skips through ' +
    'the added items and briefly restarts the current track. Cannot be undone.',
  schema: {},
  handler: async (_args, _extra: SpotifyHandlerExtra) => {
    try {
      const result = await rewriteQueue({ added: true });
      const { list, still } = describe(result);
      const text =
        result.removed.length === 0
          ? `Nothing had been added to the queue. ${still}`
          : `Cleared ${result.removed.length} item${result.removed.length === 1 ? '' : 's'} from the queue:\n${list}\n\n${still}`;
      return { content: [{ type: 'text', text }] };
    } catch (error) {
      return failure('clearing the queue', error);
    }
  },
});

const removeFromQueue = defineTool({
  name: 'removeFromQueue',
  description:
    'Remove items from the playback queue by their position as getQueue lists them (1 = next up). ' +
    'Works on added items and on the upcoming tracks of the playing playlist or album alike; ' +
    'the rest keep their order and the current track keeps playing at its position. ' +
    'Call getQueue first: positions refer to the queue as it is now.',
  schema: {
    positions: z
      .array(z.number().int().min(1).max(QUEUE_WINDOW))
      .min(1)
      .describe('1-based positions from getQueue to remove'),
  },
  handler: async (args, _extra: SpotifyHandlerExtra) => {
    try {
      const positions = [...new Set(args.positions)].sort((a, b) => a - b);
      const result = await rewriteQueue({ positions });
      const { list, still } = describe(result);
      return {
        content: [
          {
            type: 'text',
            text: `Removed ${result.removed.length} item${result.removed.length === 1 ? '' : 's'} from the queue:\n${list}\n\n${still}`,
          },
        ],
      };
    } catch (error) {
      return failure('removing from the queue', error);
    }
  },
});

export const queueTools = [clearQueue, removeFromQueue];
