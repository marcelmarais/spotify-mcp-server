import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseRetryAfter } from './retry-after.js';

/*
 * Client-side guard for the Spotify Web API. Spotify publishes no numbers: the
 * rate limit is counted over a rolling 30 s window (community measurements put
 * development mode around 180 requests/min), and development mode adds quotas
 * per developer account, shared by all of its apps, that answer 429 with
 * reason QUOTA_EXCEEDED. Bursts of playlist requests have locked the whole account out of
 * playlist endpoints for ~22 h. So every api.spotify.com request is paced
 * against budgets kept in a state file shared by all server processes, and a
 * 429 is remembered there so no process keeps hammering during a lockout.
 */

export type BucketName = 'general' | 'playlist';

export interface Bucket {
  minGapMs: number;
  windows: { ms: number; max: number }[];
}

type Fetch = (
  input: RequestInfo | URL,
  init?: RequestInit,
) => Promise<Response>;

export interface RateLimiterOptions {
  stateFile: string;
  buckets: Record<BucketName, Bucket>;
  /** Longer waits are refused with RateLimitGuardError instead of blocking. */
  maxWaitMs: number;
  /** false: only honour recorded 429 blocks, no pacing. */
  pacing?: boolean;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  fetch?: Fetch;
}

interface State {
  events: Record<BucketName, number[]>;
  blockedUntil: Record<BucketName, number>;
  blockReason: Partial<Record<BucketName, string>>;
}

export class RateLimitGuardError extends Error {}

export const DEFAULT_BUCKETS: Record<BucketName, Bucket> = {
  // About a third of the observed ceiling, leaving room for other apps on the
  // same developer account.
  general: { minGapMs: 50, windows: [{ ms: 30_000, max: 30 }] },
  playlist: {
    minGapMs: 1_000,
    windows: [
      { ms: 60_000, max: 20 },
      { ms: 3_600_000, max: 100 },
      { ms: 86_400_000, max: 500 },
    ],
  },
};

const LOCK_STALE_MS = 10_000;
// QUOTA_EXCEEDED usually comes without Retry-After and does not clear within
// seconds; retrying early only keeps the quota exhausted.
const QUOTA_COOLDOWN_S = 3_600;

export function classifyRequest(input: string): BucketName | undefined {
  const url = URL.parse(input);
  if (url?.hostname !== 'api.spotify.com') return undefined;
  const p = url.pathname.replace(/^\/v1\//, '');
  return /^(me\/playlists|playlists\/|users\/[^/]+\/playlists)/.test(p)
    ? 'playlist'
    : 'general';
}

const emptyState = (): State => ({
  events: { general: [], playlist: [] },
  blockedUntil: { general: 0, playlist: 0 },
  blockReason: {},
});

function readState(file: string): State {
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    const state = emptyState();
    for (const b of ['general', 'playlist'] as const) {
      if (Array.isArray(raw?.events?.[b]))
        state.events[b] = raw.events[b].filter(Number.isFinite);
      if (Number.isFinite(raw?.blockedUntil?.[b]))
        state.blockedUntil[b] = raw.blockedUntil[b];
      if (typeof raw?.blockReason?.[b] === 'string')
        state.blockReason[b] = raw.blockReason[b];
    }
    return state;
  } catch {
    return emptyState();
  }
}

function writeState(file: string, state: State) {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(state));
  fs.renameSync(tmp, file);
}

const pause = new Int32Array(new SharedArrayBuffer(4));

// mkdir is atomic, so it serves as a cross-process mutex. The critical section
// is a few sync fs calls; a lock older than LOCK_STALE_MS was left by a crash.
function withLock<T>(file: string, fn: () => T): T {
  const lock = `${file}.lock`;
  for (let i = 0; ; i++) {
    try {
      fs.mkdirSync(lock);
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      try {
        if (Date.now() - fs.statSync(lock).mtimeMs > LOCK_STALE_MS)
          fs.rmdirSync(lock);
      } catch {}
      if (i > 2_000) throw new Error(`Rate-limit lock ${lock} is stuck`);
      Atomics.wait(pause, 0, 0, 5);
    }
  }
  try {
    return fn();
  } finally {
    fs.rmdirSync(lock);
  }
}

function formatUntil(ms: number) {
  return new Date(ms).toLocaleString('de-DE');
}

export function createRateLimiter(options: RateLimiterOptions) {
  const {
    stateFile,
    buckets,
    maxWaitMs,
    pacing = true,
    now = Date.now,
    sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms)),
  } = options;
  const doFetch: Fetch = (input, init) =>
    (options.fetch ?? globalThis.fetch)(input, init);
  const horizon = Math.max(
    ...Object.values(buckets).flatMap((b) => b.windows.map((w) => w.ms)),
  );
  fs.mkdirSync(path.dirname(stateFile), { recursive: true });

  // Returns 0 and records the request when it may go out now, otherwise how
  // long to wait plus why (for the refusal message).
  function tryAcquire(kind: BucketName): { wait: number; reason: string } {
    return withLock(stateFile, () => {
      const t = now();
      const state = readState(stateFile);
      const involved: BucketName[] =
        kind === 'playlist' ? ['general', 'playlist'] : ['general'];
      let wait = 0;
      let reason = '';
      const need = (ms: number, why: string) => {
        if (ms > wait) [wait, reason] = [ms, why];
      };
      for (const b of involved) {
        const blocked = state.blockedUntil[b] - t;
        if (blocked > 0)
          need(
            blocked,
            `Spotify answered 429${state.blockReason[b] === 'QUOTA_EXCEEDED' ? ' (development mode quota exceeded)' : ''} for ${b} requests; blocked until ${formatUntil(state.blockedUntil[b])}`,
          );
        if (!pacing) continue;
        const events = state.events[b].filter((e) => e > t - horizon);
        state.events[b] = events;
        const last = events.at(-1);
        if (last !== undefined) need(last + buckets[b].minGapMs - t, 'gap');
        for (const w of buckets[b].windows) {
          const inWindow = events.filter((e) => e > t - w.ms);
          if (inWindow.length >= w.max) {
            const freeAt = inWindow[inWindow.length - w.max] + w.ms;
            need(
              freeAt - t,
              `self-imposed ${b} budget of ${w.max} requests per ${Math.round(w.ms / 60_000)} min is used up; next slot at ${formatUntil(freeAt)}`,
            );
          }
        }
      }
      if (wait <= 0) {
        if (pacing) for (const b of involved) state.events[b].push(t);
        writeState(stateFile, state);
      }
      return { wait: Math.max(wait, 0), reason };
    });
  }

  async function recordBlock(kind: BucketName, response: Response) {
    let reason: string | undefined;
    try {
      reason = (await response.clone().json())?.error?.reason;
    } catch {}
    const retryAfter = parseRetryAfter(
      response.headers.get('retry-after'),
      now(),
    );
    const waitMs =
      retryAfter ?? (reason === 'QUOTA_EXCEEDED' ? QUOTA_COOLDOWN_S * 1000 : 0);
    // A plain 429 without Retry-After is left to the caller's own backoff.
    if (waitMs === 0) return;
    withLock(stateFile, () => {
      const state = readState(stateFile);
      const until = now() + waitMs;
      if (until > state.blockedUntil[kind]) {
        state.blockedUntil[kind] = until;
        state.blockReason[kind] = reason ?? 'RATE_LIMIT';
      }
      writeState(stateFile, state);
    });
  }

  const fetch: Fetch = async (input, init) => {
    const url =
      input instanceof Request ? input.url : String(input as string | URL);
    const kind = classifyRequest(url);
    if (!kind) return doFetch(input, init);
    for (;;) {
      const { wait, reason } = tryAcquire(kind);
      if (wait === 0) break;
      if (wait > maxWaitMs)
        throw new RateLimitGuardError(
          `Request not sent to protect the Spotify account: ${reason}.`,
        );
      await sleep(wait);
    }
    const response = await doFetch(input, init);
    if (response.status === 429) await recordBlock(kind, response);
    return response;
  };

  return { fetch };
}

export function defaultStateFile(env: NodeJS.ProcessEnv = process.env) {
  if (env.SPOTIFY_RATE_STATE) return env.SPOTIFY_RATE_STATE;
  const base = env.XDG_STATE_HOME || path.join(os.homedir(), '.local/state');
  return path.join(base, 'spotify-mcp', 'rate-limit.json');
}

/**
 * Process-wide limiter. Configuration is read per request so tests (and
 * operators) can redirect the state file or switch pacing off via env:
 * SPOTIFY_RATE_STATE=<file>, SPOTIFY_RATE_PACING=off.
 */
export const rateLimitedFetch: Fetch = (input, init) =>
  createRateLimiter({
    stateFile: defaultStateFile(),
    buckets: DEFAULT_BUCKETS,
    maxWaitMs: 60_000,
    pacing: process.env.SPOTIFY_RATE_PACING !== 'off',
  }).fetch(input, init);
