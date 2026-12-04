import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { collectPages } from './paging.js';
import { defaultStateFile } from './ratelimit.js';
import { spotifyFetch } from './utils.js';

const SPOTIFY_ID = /^[A-Za-z0-9]{22}$/;

export interface PlaylistRef {
  id: string;
  name: string;
}

export const looksLikeSpotifyId = (value: string) => SPOTIFY_ID.test(value);

async function listAllPlaylists(): Promise<PlaylistRef[]> {
  const { results } = await collectPages<PlaylistRef, PlaylistRef>({
    fetchPage: (offset, limit) =>
      spotifyFetch('me/playlists', { query: { limit, offset } }),
    select: (playlist) =>
      playlist ? { id: playlist.id, name: playlist.name } : null,
    startOffset: 0,
    maxItems: Number.MAX_SAFE_INTEGER,
  });
  return results;
}

// Paging /me/playlists for every name lookup is the burst pattern that got the
// account locked out, so the name list is cached across processes. A name
// missing from the cache triggers one refresh; created, renamed and
// unfollowed playlists are patched in so the cache stays accurate meanwhile.
const CACHE_TTL_MS = 60 * 60_000;
const cacheFile = () => `${defaultStateFile()}.playlists.json`;

interface Cache {
  at: number;
  playlists: PlaylistRef[];
}

function readCache(): Cache | undefined {
  try {
    const cache = JSON.parse(fs.readFileSync(cacheFile(), 'utf8'));
    if (Date.now() - cache.at < CACHE_TTL_MS && Array.isArray(cache.playlists))
      return cache;
  } catch {}
  return undefined;
}

function writeCache(cache: Cache) {
  try {
    const file = cacheFile();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(cache));
    fs.renameSync(tmp, file);
  } catch {}
}

async function refreshCache(): Promise<PlaylistRef[]> {
  const playlists = await listAllPlaylists();
  writeCache({ at: Date.now(), playlists });
  return playlists;
}

/** Adds or renames a playlist in the name cache. */
export function rememberPlaylist(ref: PlaylistRef) {
  const cache = readCache();
  if (!cache) return;
  cache.playlists = [...cache.playlists.filter((p) => p.id !== ref.id), ref];
  writeCache(cache);
}

export function forgetPlaylist(id: string) {
  const cache = readCache();
  if (!cache) return;
  cache.playlists = cache.playlists.filter((p) => p.id !== id);
  writeCache(cache);
}

/**
 * Resolves a playlist given by Spotify ID or by name. Names match
 * case-insensitively: exact first, then (unless exactOnly) as a unique
 * substring. Returns null when nothing matches, throws when ambiguous.
 */
export async function resolvePlaylist(
  nameOrId: string,
  options: { exactOnly?: boolean } = {},
): Promise<PlaylistRef | null> {
  if (looksLikeSpotifyId(nameOrId)) {
    return { id: nameOrId, name: nameOrId };
  }
  const wanted = nameOrId.trim().toLowerCase();
  const pick = (candidates: PlaylistRef[]) => {
    if (candidates.length <= 1) return candidates[0] ?? null;
    const names = candidates.map((c) => `"${c.name}" [${c.id}]`).join(', ');
    throw new Error(
      `"${nameOrId}" matches several playlists: ${names}. Use the exact name or the ID.`,
    );
  };
  const match = (all: PlaylistRef[]) => {
    const exact = pick(all.filter((p) => p.name.toLowerCase() === wanted));
    if (exact || options.exactOnly) return exact;
    return pick(all.filter((p) => p.name.toLowerCase().includes(wanted)));
  };
  const cached = readCache();
  if (cached) {
    const hit = match(cached.playlists);
    if (hit) return hit;
  }
  return match(await refreshCache());
}

/** Like resolvePlaylist, but throws when no playlist matches. Returns the playlist ID. */
export async function playlistIdFrom(nameOrId: string): Promise<string> {
  const playlist = await resolvePlaylist(nameOrId);
  if (!playlist) {
    throw new Error(`No playlist matching "${nameOrId}" found`);
  }
  return playlist.id;
}

export const playlistParam = z
  .string()
  .describe('The playlist, by Spotify ID or by name (case-insensitive)');
