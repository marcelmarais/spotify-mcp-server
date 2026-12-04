import assert from 'node:assert/strict';
import test from 'node:test';
import { connect, mockConfig, mockHttp, resultText } from './helpers.js';

process.env.SPOTIFY_RETRY_BASE_MS = '0';

const track = {
  id: 'track1',
  name: 'Test Track',
  type: 'track',
  duration_ms: 180000,
  artists: [{ name: 'Test Artist' }],
  album: { name: 'Test Album' },
};
const album = {
  id: 'album1',
  name: 'Test Album',
  artists: [{ name: 'Test Artist' }],
  release_date: '2026-01-01',
  total_tracks: 1,
  album_type: 'album',
};
const device = {
  id: 'device1',
  name: 'Test Speaker',
  type: 'Speaker',
  is_active: true,
  volume_percent: 50,
};
const devices = { url: 'me/player/devices', response: { devices: [device] } };
const cases = [
  {
    name: 'searchSpotify',
    args: { query: 'test', type: 'track', limit: 2, offset: 3 },
    http: [
      {
        url: 'search?q=test&type=track&limit=2&offset=3',
        response: { tracks: { items: [track] } },
      },
    ],
    text: /Test Track.*Test Artist.*3:00/,
  },
  {
    name: 'getNowPlaying',
    http: [{ url: 'me/player', status: 204 }],
    text: /Nothing is currently playing/,
  },
  {
    name: 'getMyPlaylists',
    args: { limit: 2, offset: 5 },
    http: [
      {
        url: 'me/playlists?limit=2&offset=5',
        response: {
          total: 8,
          items: [
            {
              id: 'LLLLLLLLLLLLLLLLLLLLLL',
              name: 'Test Playlist',
              items: { total: 12 },
            },
          ],
        },
      },
    ],
    text: /6\. "Test Playlist" \(12 tracks\)/,
  },
  {
    name: 'getPlaylistTracks',
    args: { playlistId: 'LLLLLLLLLLLLLLLLLLLLLL', limit: 2, offset: 1 },
    http: [
      {
        url: 'playlists/LLLLLLLLLLLLLLLLLLLLLL/items?limit=2&offset=1&additional_types=track%2Cepisode',
        response: { total: 3, items: [{ item: track }, { track: null }] },
      },
    ],
    text: /2\. "Test Track"[\s\S]*3\. \[Removed track\]/,
  },
  {
    name: 'getRecentlyPlayed',
    http: [
      { url: 'me/player/recently-played?limit=50', response: { items: [] } },
    ],
    text: /recently played/,
  },
  {
    name: 'getUsersSavedTracks',
    http: [{ url: 'me/tracks?limit=50&offset=0', response: { items: [] } }],
    text: /saved tracks/,
  },
  {
    name: 'getQueue',
    http: [
      {
        url: 'me/player/queue',
        response: { currently_playing: null, queue: [] },
      },
    ],
    text: /queue/i,
  },
  { name: 'getAvailableDevices', http: [devices], text: /Test Speaker/ },
  {
    name: 'removeUsersSavedTracks',
    args: { trackIds: ['track1'] },
    http: [
      { url: 'me/library?uris=spotify%3Atrack%3Atrack1', method: 'DELETE' },
    ],
    text: /Successfully removed 1 track/,
  },
  {
    name: 'getTopTracks',
    http: [
      {
        url: 'me/top/tracks?time_range=medium_term&limit=20',
        response: { items: [] },
      },
    ],
    text: /No top tracks/,
  },
  {
    name: 'getTopArtists',
    http: [
      {
        url: 'me/top/artists?time_range=medium_term&limit=20',
        response: { items: [] },
      },
    ],
    text: /No top artists/,
  },
  {
    name: 'getFollowedArtists',
    http: [
      {
        url: 'me/following?type=artist&limit=20',
        response: { artists: { items: [], next: null, total: 0 } },
      },
    ],
    text: /No followed artists/,
  },
  {
    name: 'playMusic',
    args: { type: 'track', id: 'track1' },
    http: [
      devices,
      {
        url: 'me/player/play?device_id=device1',
        method: 'PUT',
        body: { uris: ['spotify:track:track1'] },
      },
    ],
    text: /Now playing/,
  },
  {
    name: 'pausePlayback',
    http: [{ url: 'me/player/pause', method: 'PUT' }],
    text: /paused/,
  },
  {
    name: 'skipToNext',
    http: [{ url: 'me/player/next', method: 'POST' }],
    text: /next/,
  },
  {
    name: 'skipToPrevious',
    http: [{ url: 'me/player/previous', method: 'POST' }],
    text: /previous/,
  },
  {
    name: 'createPlaylist',
    args: { name: 'New Playlist' },
    http: [
      {
        url: 'me/playlists',
        method: 'POST',
        body: { name: 'New Playlist', public: false },
        response: {
          id: 'LLLLLLLLLLLLLLLLLLLLLL',
          external_urls: {
            spotify: 'https://open.spotify.com/playlist/LLLLLLLLLLLLLLLLLLLLLL',
          },
        },
      },
    ],
    text: /Successfully created playlist/,
  },
  {
    name: 'addTracksToPlaylist',
    args: {
      playlistId: 'LLLLLLLLLLLLLLLLLLLLLL',
      trackIds: ['track1', 'spotify:episode:episode1'],
      position: 0,
    },
    http: [
      {
        url: 'playlists/LLLLLLLLLLLLLLLLLLLLLL/items',
        method: 'POST',
        body: {
          uris: ['spotify:track:track1', 'spotify:episode:episode1'],
          position: 0,
        },
        response: { snapshot_id: 'snapshot1' },
      },
    ],
    text: /Successfully added 2 items/,
  },
  {
    name: 'resumePlayback',
    http: [devices, { url: 'me/player/play?device_id=device1', method: 'PUT' }],
    text: /resumed/,
  },
  {
    name: 'addToQueue',
    args: { uri: 'spotify:track:track1', deviceId: 'device1' },
    http: [
      {
        url: 'me/player/queue?uri=spotify%3Atrack%3Atrack1&device_id=device1',
        method: 'POST',
      },
    ],
    text: /queue/,
  },
  {
    name: 'setVolume',
    args: { volumePercent: 25, deviceId: 'device1' },
    http: [
      {
        url: 'me/player/volume?volume_percent=25&device_id=device1',
        method: 'PUT',
      },
    ],
    text: /25%/,
  },
  {
    name: 'adjustVolume',
    args: { adjustment: 80, deviceId: 'device1' },
    http: [
      { url: 'me/player', response: { device } },
      {
        url: 'me/player/volume?volume_percent=100&device_id=device1',
        method: 'PUT',
      },
    ],
    text: /from 50% to 100%/,
  },
  {
    name: 'getAlbums',
    args: { ids: 'album1' },
    http: [{ url: 'albums/album1', response: album }],
    text: /Test Album/,
  },
  {
    name: 'getAlbumTracks',
    args: { albumId: 'album1', limit: 2, offset: 0 },
    http: [
      { url: 'albums/album1/tracks?limit=2&offset=0', response: { items: [] } },
    ],
    text: /No tracks/,
  },
  {
    name: 'saveOrRemoveAlbumForUser',
    args: { albumIds: ['album1'], action: 'save' },
    http: [{ url: 'me/albums', method: 'PUT', body: ['album1'] }],
    text: /saved/,
  },
  {
    name: 'checkUsersSavedAlbums',
    args: { albumIds: ['album1'] },
    http: [{ url: 'me/albums/contains?ids=album1', response: [true] }],
    text: /album1: Saved/,
  },
  {
    name: 'getPlaylist',
    args: { playlistId: 'LLLLLLLLLLLLLLLLLLLLLL' },
    http: [
      {
        url: 'playlists/LLLLLLLLLLLLLLLLLLLLLL',
        response: {
          id: 'LLLLLLLLLLLLLLLLLLLLLL',
          name: 'Test Playlist',
          owner: { display_name: 'Test User' },
          tracks: { total: 3 },
        },
      },
    ],
    text: /Test Playlist[\s\S]*Test User[\s\S]*3/,
  },
  {
    name: 'updatePlaylist',
    args: {
      playlistId: 'LLLLLLLLLLLLLLLLLLLLLL',
      name: 'Renamed',
      public: false,
    },
    http: [
      {
        url: 'playlists/LLLLLLLLLLLLLLLLLLLLLL',
        method: 'PUT',
        body: { name: 'Renamed', public: false },
      },
    ],
    text: /Successfully updated/,
  },
  {
    name: 'removeTracksFromPlaylist',
    args: {
      playlistId: 'LLLLLLLLLLLLLLLLLLLLLL',
      trackIds: ['track1'],
      snapshotId: 'snapshot1',
    },
    http: [
      {
        url: 'playlists/LLLLLLLLLLLLLLLLLLLLLL/items',
        method: 'DELETE',
        body: {
          items: [{ uri: 'spotify:track:track1' }],
          snapshot_id: 'snapshot1',
        },
      },
    ],
    text: /Successfully removed/,
  },
  {
    name: 'reorderPlaylistItems',
    args: {
      playlistId: 'LLLLLLLLLLLLLLLLLLLLLL',
      rangeStart: 2,
      insertBefore: 0,
    },
    http: [
      {
        url: 'playlists/LLLLLLLLLLLLLLLLLLLLLL/items',
        method: 'PUT',
        body: { range_start: 2, insert_before: 0 },
      },
    ],
    text: /Successfully moved 1 track/,
  },
  {
    name: 'unfollowPlaylist',
    args: { playlistId: 'LLLLLLLLLLLLLLLLLLLLLL' },
    http: [
      { url: 'playlists/LLLLLLLLLLLLLLLLLLLLLL/followers', method: 'DELETE' },
    ],
    text: /Successfully unfollowed/,
  },
  {
    name: 'saveTracksToLibrary',
    args: { trackIds: ['track1', 'track2'] },
    http: [
      {
        url: 'me/library?uris=spotify%3Atrack%3Atrack1%2Cspotify%3Atrack%3Atrack2',
        method: 'PUT',
      },
    ],
    text: /Successfully saved 2 tracks/,
  },
  {
    name: 'checkUsersSavedTracks',
    args: { trackIds: ['track1', 'track2'] },
    http: [
      {
        url: 'me/library/contains?uris=spotify%3Atrack%3Atrack1%2Cspotify%3Atrack%3Atrack2',
        response: [true, false],
      },
    ],
    text: /track1: Saved[\s\S]*track2: Not saved/,
  },
  {
    name: 'setShuffle',
    args: { state: true, deviceId: 'device1' },
    http: [
      {
        url: 'me/player/shuffle?state=true&device_id=device1',
        method: 'PUT',
      },
    ],
    text: /Shuffle.*on/i,
  },
  {
    name: 'setRepeat',
    args: { state: 'track' },
    http: [{ url: 'me/player/repeat?state=track', method: 'PUT' }],
    text: /Repeat.*track/i,
  },
  {
    name: 'transferPlayback',
    args: { deviceId: 'device1', play: true },
    http: [
      {
        url: 'me/player',
        method: 'PUT',
        body: { device_ids: ['device1'], play: true },
      },
    ],
    text: /Transferred playback to device1/,
  },
  {
    name: 'seekToPosition',
    args: { positionMs: 90000, deviceId: 'device1' },
    http: [
      {
        url: 'me/player/seek?position_ms=90000&device_id=device1',
        method: 'PUT',
      },
    ],
    text: /1:30/,
  },
];

for (const mode of ['legacy', { pin: '2026-07-28' }]) {
  for (const scenario of cases) {
    test(`${scenario.name} sends the expected Spotify request (${JSON.stringify(mode)})`, async (t) => {
      mockConfig(t);
      mockHttp(t, scenario.http);
      const client = await connect(t, mode);
      const result = await client.callTool({
        name: scenario.name,
        arguments: scenario.args ?? {},
      });
      assert.match(resultText(result), scenario.text);
    });
  }
}

test('top items omit genres and popularity when Development Mode strips them', async (t) => {
  mockConfig(t);
  mockHttp(t, [
    {
      url: 'me/top/artists?time_range=medium_term&limit=20',
      response: { items: [{ id: 'artist1', name: 'Test Artist' }] },
    },
    {
      url: 'me/top/tracks?time_range=medium_term&limit=20',
      response: { items: [track] },
    },
  ]);
  const client = await connect(t);

  const artists = await client.callTool({
    name: 'getTopArtists',
    arguments: {},
  });
  assert.equal(artists.isError, undefined);
  assert.match(resultText(artists), /1\. Test Artist - ID: artist1/);

  const tracks = await client.callTool({ name: 'getTopTracks', arguments: {} });
  assert.doesNotMatch(resultText(tracks), /undefined/);
  assert.match(resultText(tracks), /"Test Track" by Test Artist \(3:00\) - ID/);
});

test('getFollowedArtists pages by cursor', async (t) => {
  mockConfig(t);
  mockHttp(t, [
    {
      url: 'me/following?type=artist&limit=2',
      response: {
        artists: {
          items: [
            { id: 'artist1', name: 'First Artist', genres: ['dubstep'] },
            { id: 'artist2', name: 'Second Artist', popularity: 40 },
          ],
          next: 'https://api.spotify.com/v1/me/following?type=artist&after=artist2&limit=2',
          cursors: { after: 'artist2' },
          total: 3,
        },
      },
    },
    {
      url: 'me/following?type=artist&limit=2&after=artist2',
      response: {
        artists: {
          items: [{ id: 'artist3', name: 'Third Artist' }],
          next: null,
          cursors: { after: null },
          total: 3,
        },
      },
    },
  ]);
  const client = await connect(t);

  const first = resultText(
    await client.callTool({
      name: 'getFollowedArtists',
      arguments: { limit: 2 },
    }),
  );
  assert.match(first, /# Followed Artists \(2 of 3\)/);
  assert.match(first, /1\. First Artist - Genres: dubstep - ID: artist1/);
  assert.match(first, /2\. Second Artist - Popularity: 40 - ID: artist2/);
  assert.match(first, /after: "artist2"/);

  const last = resultText(
    await client.callTool({
      name: 'getFollowedArtists',
      arguments: { limit: 2, after: 'artist2' },
    }),
  );
  assert.match(last, /1\. Third Artist - ID: artist3/);
  assert.doesNotMatch(last, /More available|undefined/);
});

const queuePost = (uri, deviceId) => ({
  url: `me/player/queue?uri=${encodeURIComponent(uri)}${deviceId ? `&device_id=${deviceId}` : ''}`,
  method: 'POST',
});

test('addToQueue queues a list of tracks and episodes in order', async (t) => {
  mockConfig(t);
  mockHttp(t, [
    queuePost('spotify:track:track1'),
    queuePost('spotify:episode:episode1'),
    queuePost('spotify:track:track2'),
  ]);
  const client = await connect(t);
  const result = await client.callTool({
    name: 'addToQueue',
    arguments: {
      trackIds: ['track1', 'spotify:episode:episode1', 'spotify:track:track2'],
    },
  });
  assert.equal(result.isError, undefined);
  assert.match(resultText(result), /Added 3 items to queue/);
});

test('addToQueue treats the queue endpoint’s non-JSON 200 body as success', async (t) => {
  mockConfig(t);
  mockHttp(t, [
    { ...queuePost('spotify:track:track1'), rawBody: 'o0mcsLwLby' },
    { ...queuePost('spotify:track:track2'), rawBody: 'o0mcsLwLbz' },
  ]);
  const client = await connect(t);
  const result = await client.callTool({
    name: 'addToQueue',
    arguments: { trackIds: ['track1', 'track2'] },
  });
  assert.match(resultText(result), /Added 2 items to queue/);
});

test('a non-JSON body on a GET is still an error', async (t) => {
  mockConfig(t);
  mockHttp(t, [
    {
      url: 'playlists/playlist1/items?limit=50&offset=0&additional_types=track%2Cepisode',
      rawBody: '<html>oops</html>',
    },
  ]);
  const client = await connect(t);
  const result = await client.callTool({
    name: 'addToQueue',
    arguments: { type: 'playlist', id: 'playlist1' },
  });
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /Error reading playlist/);
});

test('addToQueue expands a playlist into its tracks, skipping unqueueable ones', async (t) => {
  mockConfig(t);
  mockHttp(t, [
    {
      url: 'playlists/playlist1/items?limit=50&offset=0&additional_types=track%2Cepisode',
      response: {
        total: 4,
        items: [
          { item: { uri: 'spotify:track:track1' } },
          { item: null },
          { item: { uri: 'spotify:local:Artist:Album:Song:180' } },
          { track: { uri: 'spotify:episode:episode1' } },
        ],
      },
    },
    queuePost('spotify:track:track1'),
    queuePost('spotify:episode:episode1'),
  ]);
  const client = await connect(t);
  const result = await client.callTool({
    name: 'addToQueue',
    arguments: { uri: 'spotify:playlist:playlist1' },
  });
  const text = resultText(result);
  assert.match(text, /Added 2 items from playlist playlist1 to queue/);
  assert.match(text, /Skipped 2 removed or local tracks/);
  assert.doesNotMatch(text, /more; call again/);
});

test('addToQueue pages through an album from an offset and reports what is left', async (t) => {
  mockConfig(t);
  mockHttp(t, [
    {
      url: 'albums/album1/tracks?limit=2&offset=1',
      response: {
        total: 5,
        items: [{ uri: 'spotify:track:t2' }, { uri: 'spotify:track:t3' }],
      },
    },
    queuePost('spotify:track:t2', 'device1'),
    queuePost('spotify:track:t3', 'device1'),
  ]);
  const client = await connect(t);
  const result = await client.callTool({
    name: 'addToQueue',
    arguments: {
      type: 'album',
      id: 'album1',
      offset: 1,
      limit: 2,
      deviceId: 'device1',
    },
  });
  const text = resultText(result);
  assert.match(text, /Added 2 items from album album1 to queue/);
  assert.match(text, /has 2 more; call again with offset 3/);
});

test('addToQueue reports how far it got when Spotify fails mid-batch', async (t) => {
  mockConfig(t);
  mockHttp(t, [
    queuePost('spotify:track:track1'),
    {
      ...queuePost('spotify:track:track2'),
      status: 500,
      response: { error: { message: 'Server error' } },
    },
  ]);
  const client = await connect(t);
  const result = await client.callTool({
    name: 'addToQueue',
    arguments: { trackIds: ['track1', 'track2', 'track3'] },
  });
  assert.equal(result.isError, true);
  const text = result.content[0].text;
  assert.match(text, /Queued 1 of 3 items/);
  assert.match(text, /starting with: spotify:track:track2/);
});

test('addToQueue rejects artists and ambiguous input before any request', async (t) => {
  mockConfig(t);
  mockHttp(t, []);
  const client = await connect(t);
  for (const args of [
    { uri: 'spotify:artist:artist1' },
    {},
    { trackIds: ['track1'], uri: 'spotify:track:track2' },
    { type: 'album', id: 'album1/../me' },
  ]) {
    const result = await client
      .callTool({ name: 'addToQueue', arguments: args })
      .catch((error) => ({
        isError: true,
        content: [{ text: String(error) }],
      }));
    assert.equal(result.isError, true, JSON.stringify(args));
  }
});

test('Spotify HTTP failures become MCP tool errors', async (t) => {
  mockConfig(t);
  mockHttp(t, [
    {
      url: 'me/playlists?limit=50&offset=0',
      status: 403,
      response: { error: { message: 'Forbidden' } },
    },
  ]);
  const client = await connect(t, { pin: '2026-07-28' });
  const result = await client.callTool({
    name: 'getMyPlaylists',
    arguments: {},
  });
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /403|Forbidden/);
});

// Playlist arguments may also be names, so these are looked up in the playlist
// list; the point is that they never end up in a request path.
test('playlist IDs that could alter the API path never reach a request path', async (t) => {
  mockConfig(t);
  mockHttp(
    t,
    Array.from({ length: 5 }, () => playlistsPage()),
  );
  const client = await connect(t, { pin: '2026-07-28' });
  for (const playlistId of [
    '../me/player',
    'abc/followers',
    'abc?market=ES',
    'abc#',
    'a%2Fb',
  ]) {
    const result = await client
      .callTool({ name: 'unfollowPlaylist', arguments: { playlistId } })
      .catch((error) => ({
        isError: true,
        content: [{ text: String(error) }],
      }));
    assert.equal(result.isError, true, playlistId);
  }
});
for (const [name, args, url, method] of [
  [
    'saveTracksToLibrary',
    { trackIds: ['track1'] },
    'me/library?uris=spotify%3Atrack%3Atrack1',
    'PUT',
  ],
  [
    'checkUsersSavedTracks',
    { trackIds: ['track1'] },
    'me/library/contains?uris=spotify%3Atrack%3Atrack1',
    'GET',
  ],
  ['setShuffle', { state: false }, 'me/player/shuffle?state=false', 'PUT'],
  ['setRepeat', { state: 'off' }, 'me/player/repeat?state=off', 'PUT'],
  ['transferPlayback', { deviceId: 'device1' }, 'me/player', 'PUT'],
  ['seekToPosition', { positionMs: 0 }, 'me/player/seek?position_ms=0', 'PUT'],
]) {
  test(`${name} reports Spotify failures as MCP tool errors`, async (t) => {
    mockConfig(t);
    mockHttp(t, [
      {
        url,
        method,
        status: 404,
        response: { error: { message: 'NO_ACTIVE_DEVICE' } },
      },
    ]);
    const client = await connect(t, { pin: '2026-07-28' });
    const result = await client.callTool({ name, arguments: args });
    assert.equal(result.isError, true, JSON.stringify(result));
    assert.match(result.content[0].text, /404|NO_ACTIVE_DEVICE/);
  });
}

const P22 = 'P'.repeat(22);
const S22 = 'S'.repeat(22);
const ids = (n, from = 1) =>
  Array.from({ length: n }, (_, i) => `t${from + i}`);
const uris = (list) =>
  encodeURIComponent(list.map((id) => `spotify:track:${id}`).join(','));
const mkTrack = (n, artist = 'Artist A') => ({
  id: `t${n}`,
  name: `Track ${n}`,
  type: 'track',
  duration_ms: 180000,
  artists: [{ name: artist }],
  album: { name: 'Album X' },
});
const savedPage = (from, count, total, artist) => ({
  total,
  items: Array.from({ length: count }, (_, i) => ({
    added_at: '2026-01-01T00:00:00Z',
    track: mkTrack(from + i, artist),
  })),
});
const run = async (t, http, name, args) => {
  mockConfig(t);
  mockHttp(t, http);
  const client = await connect(t, { pin: '2026-07-28' });
  return client.callTool({ name, arguments: args });
};

test('getAllSavedTracks paginates through the whole library in one call', async (t) => {
  const result = await run(
    t,
    [
      { url: 'me/tracks?limit=50&offset=0', response: savedPage(1, 50, 120) },
      { url: 'me/tracks?limit=50&offset=50', response: savedPage(51, 50, 120) },
      {
        url: 'me/tracks?limit=50&offset=100',
        response: savedPage(101, 20, 120),
      },
    ],
    'getAllSavedTracks',
    {},
  );
  const text = resultText(result);
  assert.match(text, /120 of 120/);
  assert.match(text, /Track 1 — Artist A \[t1\]/);
  assert.match(text, /Track 120 — Artist A \[t120\]/);
  assert.doesNotMatch(text, /next offset/i);
});

test('getAllSavedTracks stops at maxItems and reports the next offset', async (t) => {
  const result = await run(
    t,
    [
      { url: 'me/tracks?limit=50&offset=0', response: savedPage(1, 50, 120) },
      { url: 'me/tracks?limit=50&offset=50', response: savedPage(51, 50, 120) },
    ],
    'getAllSavedTracks',
    { maxItems: 60 },
  );
  const text = resultText(result);
  assert.match(text, /60 of 120/);
  assert.match(text, /Track 60 —/);
  assert.doesNotMatch(text, /Track 61 —/);
  assert.match(text, /next offset: 60/i);
});

test('getAllSavedTracks filters by query across title, artist and album', async (t) => {
  const page = savedPage(1, 3, 3);
  page.items[1].track.artists = [{ name: 'Alligatoah' }];
  const result = await run(
    t,
    [{ url: 'me/tracks?limit=50&offset=0', response: page }],
    'getAllSavedTracks',
    { query: 'alligatoah' },
  );
  const text = resultText(result);
  assert.match(text, /1 of 3/);
  assert.match(text, /Track 2 — Alligatoah \[t2\]/);
  assert.doesNotMatch(text, /Track 1 —/);
});

test('getAllSavedTracks can return only comma-separated IDs', async (t) => {
  const result = await run(
    t,
    [{ url: 'me/tracks?limit=50&offset=0', response: savedPage(1, 3, 3) }],
    'getAllSavedTracks',
    { format: 'ids' },
  );
  const text = resultText(result);
  assert.match(text, /t1,t2,t3/);
  assert.doesNotMatch(text, /Track 1/);
});

test('getAllPlaylistTracks paginates and handles removed items and episodes', async (t) => {
  const first = {
    total: 70,
    items: [
      { item: mkTrack(1) },
      { track: null },
      ...ids(48, 3).map((id) => ({ item: mkTrack(Number(id.slice(1))) })),
    ],
  };
  const second = {
    total: 70,
    items: [
      {
        item: {
          id: 'ep1',
          name: 'Episode One',
          type: 'episode',
          duration_ms: 60000,
          description: '',
          release_date: '2026-01-01',
          show: { id: 's1', name: 'Show' },
        },
      },
      ...ids(19, 52).map((id) => ({ item: mkTrack(Number(id.slice(1))) })),
    ],
  };
  const result = await run(
    t,
    [
      {
        url: `playlists/${P22}/items?limit=50&offset=0&additional_types=track%2Cepisode`,
        response: first,
      },
      {
        url: `playlists/${P22}/items?limit=50&offset=50&additional_types=track%2Cepisode`,
        response: second,
      },
    ],
    'getAllPlaylistTracks',
    { playlistId: P22 },
  );
  const text = resultText(result);
  assert.match(text, /70 of 70/);
  assert.match(text, /\[Removed track\]/);
  assert.match(text, /Episode One/);
  assert.match(text, /Track 70 — Artist A \[t70\]/);
});

test('getAllMyPlaylists paginates through all playlists', async (t) => {
  const pl = (n) => ({
    id: `p${n}`,
    name: `Playlist ${n}`,
    items: { total: n },
  });
  const result = await run(
    t,
    [
      {
        url: 'me/playlists?limit=50&offset=0',
        response: {
          total: 55,
          items: Array.from({ length: 50 }, (_, i) => pl(i + 1)),
        },
      },
      {
        url: 'me/playlists?limit=50&offset=50',
        response: {
          total: 55,
          items: Array.from({ length: 5 }, (_, i) => pl(i + 51)),
        },
      },
    ],
    'getAllMyPlaylists',
    {},
  );
  const text = resultText(result);
  assert.match(text, /55 of 55/);
  assert.match(text, /Playlist 1 .*\[p1\]/);
  assert.match(text, /Playlist 55 .*\[p55\]/);
});

test('saveTracksToLibrary splits large requests into chunks of 40', async (t) => {
  const all = ids(41);
  const result = await run(
    t,
    [
      { url: `me/library?uris=${uris(all.slice(0, 40))}`, method: 'PUT' },
      { url: `me/library?uris=${uris(all.slice(40))}`, method: 'PUT' },
    ],
    'saveTracksToLibrary',
    { trackIds: all },
  );
  assert.match(resultText(result), /Successfully saved 41 tracks/);
});

test('removeUsersSavedTracks splits large requests into chunks of 40', async (t) => {
  const all = ids(41);
  const result = await run(
    t,
    [
      { url: `me/library?uris=${uris(all.slice(0, 40))}`, method: 'DELETE' },
      { url: `me/library?uris=${uris(all.slice(40))}`, method: 'DELETE' },
    ],
    'removeUsersSavedTracks',
    { trackIds: all },
  );
  assert.match(resultText(result), /Successfully removed 41 tracks/);
});

test('checkUsersSavedTracks merges chunked results in order', async (t) => {
  const all = ids(41);
  const result = await run(
    t,
    [
      {
        url: `me/library/contains?uris=${uris(all.slice(0, 40))}`,
        response: Array(40).fill(true),
      },
      {
        url: `me/library/contains?uris=${uris(all.slice(40))}`,
        response: [false],
      },
    ],
    'checkUsersSavedTracks',
    { trackIds: all },
  );
  const text = resultText(result);
  assert.match(text, /t1: Saved/);
  assert.match(text, /41\. t41: Not saved/);
});

test('bulk writes report partial progress when a later chunk fails', async (t) => {
  const all = ids(41);
  const result = await run(
    t,
    [
      { url: `me/library?uris=${uris(all.slice(0, 40))}`, method: 'PUT' },
      {
        url: `me/library?uris=${uris(all.slice(40))}`,
        method: 'PUT',
        status: 500,
        response: { error: { message: 'boom' } },
      },
    ],
    'saveTracksToLibrary',
    { trackIds: all },
  );
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /40 of 41/);
  assert.match(result.content[0].text, /500|boom/);
});

test('addTracksToPlaylist chunks by 100 and keeps the insert order', async (t) => {
  const all = ids(101);
  const asUris = (list) => list.map((id) => `spotify:track:${id}`);
  const result = await run(
    t,
    [
      {
        url: `playlists/${P22}/items`,
        method: 'POST',
        body: { uris: asUris(all.slice(0, 100)), position: 5 },
        response: { snapshot_id: 's1' },
      },
      {
        url: `playlists/${P22}/items`,
        method: 'POST',
        body: { uris: asUris(all.slice(100)), position: 105 },
        response: { snapshot_id: 's2' },
      },
    ],
    'addTracksToPlaylist',
    { playlistId: P22, trackIds: all, position: 5 },
  );
  assert.match(resultText(result), /Successfully added 101 items/);
});

test('removeTracksFromPlaylist chunks by 100 and only pins the snapshot on the first chunk', async (t) => {
  const all = ids(101);
  const items = (list) => list.map((id) => ({ uri: `spotify:track:${id}` }));
  const result = await run(
    t,
    [
      {
        url: `playlists/${P22}/items`,
        method: 'DELETE',
        body: { items: items(all.slice(0, 100)), snapshot_id: 'snap' },
        response: { snapshot_id: 's1' },
      },
      {
        url: `playlists/${P22}/items`,
        method: 'DELETE',
        body: { items: items(all.slice(100)) },
        response: { snapshot_id: 's2' },
      },
    ],
    'removeTracksFromPlaylist',
    { playlistId: P22, trackIds: all, snapshotId: 'snap' },
  );
  assert.match(resultText(result), /Successfully removed 101 tracks/);
});

const playlistsPage = (...playlists) => ({
  url: 'me/playlists?limit=50&offset=0',
  response: {
    total: playlists.length,
    items: playlists.map(([id, name]) => ({ id, name, items: { total: 1 } })),
  },
});
const itemsPage = (id, trackIds) => ({
  url: `playlists/${id}/items?limit=50&offset=0&additional_types=track%2Cepisode`,
  response: {
    total: trackIds.length,
    items: trackIds.map((n) => ({ item: mkTrack(Number(n.slice(1))) })),
  },
});
const likedThree = {
  url: 'me/tracks?limit=50&offset=0',
  response: savedPage(1, 3, 3),
};
const asItems = (list) => ({ uris: list.map((id) => `spotify:track:${id}`) });

test('getAllPlaylistTracks resolves a playlist by name', async (t) => {
  const result = await run(
    t,
    [
      playlistsPage([P22, 'My Mix'], ['Q'.repeat(22), 'Other']),
      itemsPage(P22, ['t1', 't2']),
    ],
    'getAllPlaylistTracks',
    { playlistId: 'my mix' },
  );
  assert.match(resultText(result), /Track 2 — Artist A \[t2\]/);
});

test('playlist name resolution reports ambiguous and unknown names', async (t) => {
  const ambiguous = await run(
    t,
    [
      playlistsPage(
        ['A'.repeat(22), 'Road Trip 1'],
        ['B'.repeat(22), 'Road Trip 2'],
      ),
    ],
    'getAllPlaylistTracks',
    { playlistId: 'road trip' },
  );
  assert.equal(ambiguous.isError, true);
  assert.match(ambiguous.content[0].text, /Road Trip 1[\s\S]*Road Trip 2/);
});

test('moveLikedSongsToPlaylist defaults to a dry run without any writes', async (t) => {
  const result = await run(
    t,
    [likedThree, playlistsPage([S22, 'storage']), itemsPage(S22, ['t2'])],
    'moveLikedSongsToPlaylist',
    { toPlaylist: 'storage', all: true },
  );
  const text = resultText(result);
  assert.match(text, /Dry run/);
  assert.match(text, /3 liked songs/);
  assert.match(text, /1 already there/);
  assert.match(text, /2 to add/);
});

test('moveLikedSongsToPlaylist moves songs, skips duplicates and removes them from Liked Songs', async (t) => {
  const result = await run(
    t,
    [
      likedThree,
      playlistsPage([S22, 'storage']),
      itemsPage(S22, ['t2']),
      {
        url: `playlists/${S22}/items`,
        method: 'POST',
        body: asItems(['t1', 't3']),
        response: { snapshot_id: 's1' },
      },
      { url: `me/library?uris=${uris(['t1', 't2', 't3'])}`, method: 'DELETE' },
    ],
    'moveLikedSongsToPlaylist',
    { toPlaylist: 'storage', all: true, dryRun: false },
  );
  const text = resultText(result);
  assert.match(text, /Moved 3 liked songs to "storage"/);
  assert.match(text, /2 added, 1 already there/);
  assert.match(text, /Removed 3 from Liked Songs/);
});

test('moveLikedSongsToPlaylist creates a missing playlist and can copy without removing', async (t) => {
  const result = await run(
    t,
    [
      likedThree,
      playlistsPage(),
      {
        url: 'me/playlists',
        method: 'POST',
        body: { name: 'storage', public: false },
        response: { id: S22 },
      },
      {
        url: `playlists/${S22}/items`,
        method: 'POST',
        body: asItems(['t1', 't2', 't3']),
        response: { snapshot_id: 's1' },
      },
    ],
    'moveLikedSongsToPlaylist',
    { toPlaylist: 'storage', all: true, dryRun: false, removeFromLiked: false },
  );
  const text = resultText(result);
  assert.match(text, /Copied 3 liked songs to "storage"/);
  assert.doesNotMatch(text, /Removed/);
});

test('moveLikedSongsToPlaylist filters by query and by added date', async (t) => {
  const page = savedPage(1, 3, 3);
  page.items[0].added_at = '2020-01-01T00:00:00Z';
  page.items[1].track.artists = [{ name: 'Alligatoah' }];
  const byQuery = await run(
    t,
    [{ url: 'me/tracks?limit=50&offset=0', response: page }, playlistsPage()],
    'moveLikedSongsToPlaylist',
    { toPlaylist: 'storage', query: 'alligatoah' },
  );
  assert.match(resultText(byQuery), /1 liked song\b/);
});

test('moveLikedSongsToPlaylist filters by addedBefore', async (t) => {
  const page = savedPage(1, 3, 3);
  page.items[0].added_at = '2020-01-01T00:00:00Z';
  const result = await run(
    t,
    [{ url: 'me/tracks?limit=50&offset=0', response: page }, playlistsPage()],
    'moveLikedSongsToPlaylist',
    { toPlaylist: 'storage', addedBefore: '2021-01-01' },
  );
  assert.match(resultText(result), /1 liked song\b/);
});

test('moveLikedSongsToPlaylist does not touch Liked Songs when adding fails', async (t) => {
  const result = await run(
    t,
    [
      likedThree,
      playlistsPage([S22, 'storage']),
      itemsPage(S22, []),
      {
        url: `playlists/${S22}/items`,
        method: 'POST',
        body: asItems(['t1', 't2', 't3']),
        status: 500,
        response: { error: { message: 'boom' } },
      },
    ],
    'moveLikedSongsToPlaylist',
    { toPlaylist: 'storage', all: true, dryRun: false },
  );
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /0 of 3/);
  assert.match(result.content[0].text, /nothing was removed/i);
});

test('moveLikedSongsToPlaylist needs a selector or all=true', async (t) => {
  const result = await run(t, [], 'moveLikedSongsToPlaylist', {
    toPlaylist: 'storage',
  });
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /all/i);
});

for (const query of ['', '   ']) {
  test(`moveLikedSongsToPlaylist rejects an empty query (${JSON.stringify(query)}) without any requests`, async (t) => {
    const result = await run(t, [], 'moveLikedSongsToPlaylist', {
      toPlaylist: 'storage',
      query,
      dryRun: false,
    });
    assert.equal(result.isError, true);
    assert.match(result.content[0].text, /query/i);
  });
}
test('spotifyFetch retries on 429 honouring Retry-After', async (t) => {
  const url = 'me/tracks?limit=50&offset=0';
  const result = await run(
    t,
    [
      {
        url,
        status: 429,
        headers: { 'Retry-After': '0' },
        response: { error: { message: 'rate' } },
      },
      { url, response: savedPage(1, 2, 2) },
    ],
    'getAllSavedTracks',
    {},
  );
  assert.match(resultText(result), /2 of 2/);
});

test('spotifyFetch retries idempotent requests on 503 but not POST', async (t) => {
  const url = 'me/tracks?limit=50&offset=0';
  const ok = await run(
    t,
    [
      { url, status: 503, response: { error: { message: 'down' } } },
      { url, response: savedPage(1, 1, 1) },
    ],
    'getAllSavedTracks',
    {},
  );
  assert.match(resultText(ok), /1 of 1/);
});

test('spotifyFetch does not retry a failing POST', async (t) => {
  const result = await run(
    t,
    [
      {
        url: `playlists/${P22}/items`,
        method: 'POST',
        body: asItems(['t1']),
        status: 503,
        response: { error: { message: 'down' } },
      },
    ],
    'addTracksToPlaylist',
    { playlistId: P22, trackIds: ['t1'] },
  );
  assert.match(result.content[0].text, /503|down/);
});

test('spotifyFetch gives up after repeated 429 responses', async (t) => {
  const url = 'me/tracks?limit=50&offset=0';
  const step = {
    url,
    status: 429,
    headers: { 'Retry-After': '0' },
    response: { error: { message: 'rate' } },
  };
  const result = await run(
    t,
    [step, step, step, step],
    'getAllSavedTracks',
    {},
  );
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /429|rate/);
});

test('seekToPosition rounds seconds without producing 0:60', async (t) => {
  const result = await run(
    t,
    [{ url: 'me/player/seek?position_ms=59600', method: 'PUT' }],
    'seekToPosition',
    { positionMs: 59600 },
  );
  assert.match(resultText(result), /Seeked to 1:00/);
});

test('searchSpotify shows playlist track counts instead of the description', async (t) => {
  const result = await run(
    t,
    [
      {
        url: 'search?q=mix&type=playlist&limit=10&offset=0',
        response: {
          playlists: {
            items: [
              {
                id: 'p1',
                name: 'Mix',
                description: 'blah',
                items: { total: 12 },
                owner: { display_name: 'Me' },
              },
            ],
          },
        },
      },
    ],
    'searchSpotify',
    { query: 'mix', type: 'playlist', limit: 10, offset: 0 },
  );
  const text = resultText(result);
  assert.match(text, /Mix \(12 tracks\)/);
  assert.doesNotMatch(text, /blah/);
});

test('getPlaylist reads the track count from items as well as tracks', async (t) => {
  const result = await run(
    t,
    [
      {
        url: `playlists/${P22}`,
        response: {
          id: P22,
          name: 'New Shape',
          owner: { display_name: 'Me' },
          items: { total: 7 },
        },
      },
    ],
    'getPlaylist',
    { playlistId: P22 },
  );
  assert.match(resultText(result), /New Shape[\s\S]*7/);
});

test('reorderPlaylistItems is not replayed after a gateway error', async (t) => {
  // Spotify may have applied the move before the gateway failed; replaying the
  // same positions would move a different item.
  const result = await run(
    t,
    [
      {
        url: `playlists/${P22}/items`,
        method: 'PUT',
        body: { range_start: 0, insert_before: 3 },
        status: 502,
        response: { error: { message: 'bad gateway' } },
      },
    ],
    'reorderPlaylistItems',
    { playlistId: P22, rangeStart: 0, insertBefore: 3 },
  );
  const text = result.content[0].text;
  assert.match(text, /Error reordering/);
  assert.match(text, /may already have been applied/);
});

test('spotifyFetch still retries other PUT requests on 503', async (t) => {
  const url = 'me/player/shuffle?state=false';
  const result = await run(
    t,
    [
      {
        url,
        method: 'PUT',
        status: 503,
        response: { error: { message: 'x' } },
      },
      { url, method: 'PUT' },
    ],
    'setShuffle',
    { state: false },
  );
  assert.notEqual(result.isError, true);
});

test('spotifyFetch does not retry early when Retry-After exceeds the wait budget', async (t) => {
  const url = 'me/tracks?limit=50&offset=0';
  const result = await run(
    t,
    [
      {
        url,
        status: 429,
        headers: { 'Retry-After': '120' },
        response: { error: { message: 'rate' } },
      },
    ],
    'getAllSavedTracks',
    {},
  );
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /retry after 120 seconds/i);
});

test('spotifyFetch honours an HTTP-date Retry-After beyond the wait budget', async (t) => {
  const url = 'me/tracks?limit=50&offset=0';
  const result = await run(
    t,
    [
      {
        url,
        status: 429,
        headers: {
          'Retry-After': new Date(Date.now() + 120_000).toUTCString(),
        },
        response: { error: { message: 'rate' } },
      },
    ],
    'getAllSavedTracks',
    {},
  );
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /retry after 1[12]\d seconds/i);
});
for (const [name, args, http, text] of [
  ['getPlaylistTracks', {}, [itemsPage(S22, ['t1'])], /Test Track|Track 1/],
  [
    'getPlaylist',
    {},
    [
      {
        url: `playlists/${S22}`,
        response: { id: S22, name: 'storage', owner: {}, tracks: { total: 1 } },
      },
    ],
    /storage/,
  ],
  [
    'updatePlaylist',
    { name: 'Renamed' },
    [{ url: `playlists/${S22}`, method: 'PUT', body: { name: 'Renamed' } }],
    /Successfully updated/,
  ],
  [
    'addTracksToPlaylist',
    { trackIds: ['t1'] },
    [
      {
        url: `playlists/${S22}/items`,
        method: 'POST',
        body: asItems(['t1']),
        response: { snapshot_id: 's' },
      },
    ],
    /Successfully added 1 item/,
  ],
  [
    'removeTracksFromPlaylist',
    { trackIds: ['t1'] },
    [
      {
        url: `playlists/${S22}/items`,
        method: 'DELETE',
        body: { items: [{ uri: 'spotify:track:t1' }] },
        response: { snapshot_id: 's' },
      },
    ],
    /Successfully removed 1 track/,
  ],
  [
    'reorderPlaylistItems',
    { rangeStart: 2, insertBefore: 0 },
    [
      {
        url: `playlists/${S22}/items`,
        method: 'PUT',
        body: { range_start: 2, insert_before: 0 },
      },
    ],
    /Successfully moved 1 track/,
  ],
  [
    'unfollowPlaylist',
    {},
    [{ url: `playlists/${S22}/followers`, method: 'DELETE' }],
    /Successfully unfollowed/,
  ],
]) {
  test(`${name} accepts a playlist name instead of an ID`, async (t) => {
    const result = await run(
      t,
      [playlistsPage([S22, 'storage']), ...http],
      name,
      { playlistId: 'storage', ...args },
    );
    assert.match(resultText(result), text);
  });
}

const likedRow = (n, artist, added, name) => ({
  added_at: added,
  track: { ...mkTrack(n, artist), ...(name ? { name } : {}) },
});
const dupLiked = {
  url: 'me/tracks?limit=50&offset=0',
  response: {
    total: 3,
    items: [
      likedRow(1, 'Wheatus', '2024-01-01T00:00:00Z', 'Teenage Dirtbag'),
      likedRow(
        2,
        'Wheatus',
        '2023-01-01T00:00:00Z',
        'Teenage Dirtbag - Radio Edit',
      ),
      likedRow(3, 'Other', '2022-01-01T00:00:00Z'),
    ],
  },
};

test('findDuplicateTracks reports near-duplicates and keeps the oldest like', async (t) => {
  const result = await run(t, [dupLiked], 'findDuplicateTracks', {
    source: 'liked',
    match: 'similar',
  });
  const text = resultText(result);
  assert.match(text, /1 duplicate group/);
  assert.match(text, /KEEP.*\[t2\]/);
  assert.match(text, /EXTRA.*\[t1\]/);
  assert.doesNotMatch(text, /\[t3\]/);
});

test('findDuplicateTracks removes the extras from Liked Songs on request', async (t) => {
  const result = await run(
    t,
    [dupLiked, { url: `me/library?uris=${uris(['t1'])}`, method: 'DELETE' }],
    'findDuplicateTracks',
    { source: 'liked', action: 'remove', match: 'similar' },
  );
  assert.match(resultText(result), /Removed 1 duplicate/);
});

test('findDuplicateTracks handles playlists and never removes a repeated ID blindly', async (t) => {
  const rows = [
    { item: mkTrack(1) },
    { item: mkTrack(1) },
    { item: { ...mkTrack(3), name: 'Song' } },
    { item: { ...mkTrack(4), name: 'Song (Remastered)' } },
  ];
  const result = await run(
    t,
    [
      playlistsPage([S22, 'storage']),
      {
        url: `playlists/${S22}/items?limit=50&offset=0&additional_types=track%2Cepisode`,
        response: { total: 4, items: rows },
      },
      {
        url: `playlists/${S22}/items`,
        method: 'DELETE',
        body: { items: [{ uri: 'spotify:track:t4' }] },
        response: { snapshot_id: 's' },
      },
    ],
    'findDuplicateTracks',
    { source: 'storage', action: 'remove', match: 'similar' },
  );
  const text = resultText(result);
  assert.match(text, /Removed 1 duplicate/);
  assert.match(text, /repeated.*t1/is);
});

test('comparePlaylists shows what is only in A, only in B and common', async (t) => {
  const result = await run(
    t,
    [
      likedThree,
      playlistsPage([S22, 'storage']),
      itemsPage(S22, ['t2', 't3', 't4']),
    ],
    'comparePlaylists',
    { a: 'liked', b: 'storage' },
  );
  const text = resultText(result);
  assert.match(text, /Only in liked \(1\)[\s\S]*Track 1 — Artist A \[t1\]/);
  assert.match(text, /Only in storage \(1\)[\s\S]*Track 4 — Artist A \[t4\]/);
  assert.match(text, /In both \(2\)/);
});

test('getLibraryOverview summarises the Liked Songs', async (t) => {
  const page = savedPage(1, 3, 3);
  page.items[2].track.artists = [{ name: 'Artist B' }];
  page.items[2].added_at = '2020-05-05T00:00:00Z';
  const result = await run(
    t,
    [
      { url: 'me/tracks?limit=50&offset=0', response: page },
      {
        url: 'me/playlists?limit=1&offset=0',
        response: { total: 12, items: [] },
      },
    ],
    'getLibraryOverview',
    {},
  );
  const text = resultText(result);
  assert.match(text, /Liked Songs: 3/);
  assert.match(text, /Playlists: 12/);
  assert.match(text, /Artist A \(2\)/);
  assert.match(text, /2026: 2/);
  assert.match(text, /2020: 1/);
  assert.match(text, /Oldest[\s\S]*Track 3/);
});

const searchUrl = (q) => `search?q=${q}&type=track&limit=5`;

test('createPlaylistFromQueries resolves queries, creates the playlist and reports misses', async (t) => {
  const result = await run(
    t,
    [
      {
        url: searchUrl('Wheatus+Teenage+Dirtbag'),
        response: {
          tracks: {
            items: [{ ...mkTrack(1, 'Wheatus'), name: 'Teenage Dirtbag' }],
          },
        },
      },
      {
        url: searchUrl('nothing+matches'),
        response: { tracks: { items: [] } },
      },
      playlistsPage(),
      {
        url: 'me/playlists',
        method: 'POST',
        body: { name: 'Mix', public: false },
        response: { id: S22 },
      },
      {
        url: `playlists/${S22}/items`,
        method: 'POST',
        body: asItems(['t1']),
        response: { snapshot_id: 's' },
      },
    ],
    'createPlaylistFromQueries',
    { name: 'Mix', queries: ['Wheatus - Teenage Dirtbag', 'nothing matches'] },
  );
  const text = resultText(result);
  assert.match(text, /Created playlist "Mix" with 1 track/);
  assert.match(
    text,
    /Wheatus - Teenage Dirtbag → Teenage Dirtbag — Wheatus \[t1\]/,
  );
  assert.match(text, /Not found[\s\S]*nothing matches/);
});

test('createPlaylistFromQueries adds only missing tracks to an existing playlist', async (t) => {
  const result = await run(
    t,
    [
      {
        url: searchUrl('Track+1'),
        response: { tracks: { items: [mkTrack(1)] } },
      },
      {
        url: searchUrl('Track+2'),
        response: { tracks: { items: [mkTrack(2)] } },
      },
      playlistsPage([S22, 'Mix']),
      itemsPage(S22, ['t1']),
      {
        url: `playlists/${S22}/items`,
        method: 'POST',
        body: asItems(['t2']),
        response: { snapshot_id: 's' },
      },
    ],
    'createPlaylistFromQueries',
    { name: 'Mix', queries: ['Track 1', 'Track 2'] },
  );
  assert.match(resultText(result), /Added 1 track.*1 already/s);
});

test('createPlaylistFromQueries dry run only searches', async (t) => {
  const result = await run(
    t,
    [
      { url: searchUrl('a'), response: { tracks: { items: [mkTrack(1)] } } },
      playlistsPage(),
    ],
    'createPlaylistFromQueries',
    { name: 'Mix', queries: ['a'], dryRun: true },
  );
  assert.match(resultText(result), /Dry run/);
});

test('findDuplicateTracks is strict by default: versions and remixes are not duplicates', async (t) => {
  const result = await run(t, [dupLiked], 'findDuplicateTracks', {
    source: 'liked',
  });
  assert.match(resultText(result), /0 duplicate groups/);
});

test('findDuplicateTracks strict mode still finds the same song under different IDs', async (t) => {
  const page = {
    url: 'me/tracks?limit=50&offset=0',
    response: {
      total: 2,
      items: [
        likedRow(1, 'Ed Sheeran', '2026-06-26T00:00:00Z', 'Azizam'),
        likedRow(2, 'Ed Sheeran', '2025-04-13T00:00:00Z', 'azizam'),
      ],
    },
  };
  const result = await run(t, [page], 'findDuplicateTracks', {
    source: 'liked',
  });
  const text = resultText(result);
  assert.match(text, /1 duplicate group/);
  assert.match(text, /KEEP.*\[t2\]/);
});

test('createPlaylistFromQueries does not add low-confidence matches', async (t) => {
  const result = await run(
    t,
    [
      {
        url: searchUrl('qzxwv+nonsense'),
        response: {
          tracks: {
            items: [{ ...mkTrack(9, 'Sabrina Carpenter'), name: 'Nonsense' }],
          },
        },
      },
      playlistsPage(),
    ],
    'createPlaylistFromQueries',
    { name: 'Mix', queries: ['qzxwv nonsense'], dryRun: true },
  );
  const text = resultText(result);
  assert.match(
    text,
    /Uncertain[\s\S]*qzxwv nonsense → Nonsense — Sabrina Carpenter/,
  );
  assert.match(text, /found 0 tracks/);
});

test('createPlaylistFromQueries picks the best of several search results', async (t) => {
  const cover = { ...mkTrack(8, 'Some Cover Band'), name: 'Teenage Dirtbag' };
  const original = mkTrack(1, 'Wheatus');
  original.name = 'Teenage Dirtbag';
  const result = await run(
    t,
    [
      {
        url: searchUrl('Wheatus+Teenage+Dirtbag'),
        response: { tracks: { items: [cover, original] } },
      },
      playlistsPage(),
    ],
    'createPlaylistFromQueries',
    { name: 'Mix', queries: ['Wheatus - Teenage Dirtbag'], dryRun: true },
  );
  assert.match(resultText(result), /Teenage Dirtbag — Wheatus \[t1\]/);
});

test('findDuplicateTracks keeps episode URIs when removing duplicates', async (t) => {
  const episode = (id) => ({
    item: {
      id,
      name: 'Same Episode',
      type: 'episode',
      duration_ms: 60000,
      description: '',
      release_date: '2026-01-01',
      show: { id: 's1', name: 'Show' },
    },
  });
  const result = await run(
    t,
    [
      playlistsPage([S22, 'storage']),
      {
        url: `playlists/${S22}/items?limit=50&offset=0&additional_types=track%2Cepisode`,
        response: {
          total: 2,
          items: [episode('episode1'), episode('episode2')],
        },
      },
      {
        url: `playlists/${S22}/items`,
        method: 'DELETE',
        body: { items: [{ uri: 'spotify:episode:episode2' }] },
        response: { snapshot_id: 's' },
      },
    ],
    'findDuplicateTracks',
    { source: 'storage', action: 'remove' },
  );
  assert.match(resultText(result), /Removed 1 duplicate/);
});

test('playlist names resolve from a cached list instead of paging /me/playlists again', async (t) => {
  mockConfig(t);
  mockHttp(t, [
    playlistsPage([P22, 'My Mix'], ['Q'.repeat(22), 'Other']),
    itemsPage(P22, ['t1']),
    itemsPage('Q'.repeat(22), ['t2']),
    // An unknown name refreshes the list once, it may have been created elsewhere.
    playlistsPage([P22, 'My Mix'], ['Q'.repeat(22), 'Other'], [S22, 'New']),
    itemsPage(S22, ['t3']),
  ]);
  const client = await connect(t, { pin: '2026-07-28' });
  for (const [name, track] of [
    ['my mix', 't1'],
    ['Other', 't2'],
    ['new', 't3'],
  ]) {
    const result = await client.callTool({
      name: 'getAllPlaylistTracks',
      arguments: { playlistId: name },
    });
    assert.match(resultText(result), new RegExp(`\\[${track}\\]`));
  }
});

test('a playlist created by the server is resolvable by name without a list fetch', async (t) => {
  mockConfig(t);
  mockHttp(t, [
    likedThree,
    playlistsPage(),
    {
      url: 'me/playlists',
      method: 'POST',
      body: { name: 'storage', public: false },
      response: { id: S22 },
    },
    {
      url: `playlists/${S22}/items`,
      method: 'POST',
      body: asItems(['t1', 't2', 't3']),
      response: { snapshot_id: 's1' },
    },
    itemsPage(S22, ['t1']),
  ]);
  const client = await connect(t, { pin: '2026-07-28' });
  resultText(
    await client.callTool({
      name: 'moveLikedSongsToPlaylist',
      arguments: {
        toPlaylist: 'storage',
        all: true,
        dryRun: false,
        removeFromLiked: false,
      },
    }),
  );
  const result = await client.callTool({
    name: 'getAllPlaylistTracks',
    arguments: { playlistId: 'Storage' },
  });
  assert.match(resultText(result), /\[t1\]/);
});
