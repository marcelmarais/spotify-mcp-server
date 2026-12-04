import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath, URL } from 'node:url';
import { SpotifyApi } from '@spotify/web-api-ts-sdk';
import open from 'open';
import { rateLimitedFetch } from './ratelimit.js';
import { getSpotifyRequestToken } from './request-context.js';
import { parseRetryAfter } from './retry-after.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CONFIG_FILE = path.join(__dirname, '../spotify-config.json');

/**
 * The full scope set the tool surface actually needs. Used by the local
 * authorization flow and advertised in the RFC 9728 protected-resource
 * metadata (scopes_supported) so OAuth clients request exactly what the
 * server needs.
 */
export const SPOTIFY_SCOPES = [
  'user-read-private',
  'user-read-email',
  'user-read-playback-state',
  'user-modify-playback-state',
  'user-read-currently-playing',
  'user-read-playback-position',
  'playlist-read-private',
  'playlist-read-collaborative',
  'playlist-modify-private',
  'playlist-modify-public',
  'user-library-read',
  'user-library-modify',
  'user-read-recently-played',
  'user-top-read',
  'user-follow-read',
  'ugc-image-upload',
] as const;

/**
 * Registered by the HTTP transport in auth mode (see http.ts): called when
 * Spotify answers 401 for a token that already passed validation (the token
 * expired or was revoked mid-session), so the transport evicts it from its
 * validated-token memo and re-validates on the next request.
 */
let onSpotifyTokenRejected: ((accessToken: string) => void) | undefined;

export function setSpotifyTokenRejectedHook(
  hook: ((accessToken: string) => void) | undefined,
): void {
  onSpotifyTokenRejected = hook;
}

function reportSpotifyTokenRejected(accessToken: string): void {
  onSpotifyTokenRejected?.(accessToken);
}

export interface SpotifyConfig {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  accessToken?: string;
  refreshToken?: string;
  expiresAt?: number; // Unix timestamp in milliseconds
}

export function loadSpotifyConfig(): SpotifyConfig {
  if (!fs.existsSync(CONFIG_FILE)) {
    throw new Error(
      `Spotify configuration file not found at ${CONFIG_FILE}. Please create one with clientId, clientSecret, and redirectUri.`,
    );
  }

  try {
    const config = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
    if (!(config.clientId && config.clientSecret && config.redirectUri)) {
      throw new Error(
        'Spotify configuration must include clientId, clientSecret, and redirectUri.',
      );
    }
    return config;
  } catch (error) {
    throw new Error(
      `Failed to parse Spotify configuration: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
}

function errorCode(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException).code;
}

function resolveSymlinks(file: string): string {
  try {
    return fs.realpathSync(file);
  } catch (error) {
    if (errorCode(error) !== 'ENOENT') throw error;
  }
  let isLink = false;
  try {
    isLink = fs.lstatSync(file).isSymbolicLink();
  } catch (error) {
    if (errorCode(error) !== 'ENOENT') throw error;
  }
  if (isLink) throw new Error(`${file} is a dangling symbolic link`);
  return file;
}

export function writeFileAtomic(file: string, data: string): void {
  const target = resolveSymlinks(file);
  let mode = 0o600;
  try {
    mode = fs.statSync(target).mode & 0o777;
  } catch (error) {
    if (errorCode(error) !== 'ENOENT') throw error;
  }
  const tmp = `${target}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  let owned = false;
  let fd: number | undefined;
  try {
    fd = fs.openSync(tmp, 'wx', mode);
    owned = true;
    fs.fchmodSync(fd, mode);
    fs.writeFileSync(fd, data, 'utf8');
    fs.closeSync(fd);
    fd = undefined;
    fs.renameSync(tmp, target);
  } catch (error) {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {}
    }
    if (owned) {
      try {
        fs.unlinkSync(tmp);
      } catch {}
    }
    throw error;
  }
}

export function saveSpotifyConfig(config: SpotifyConfig): void {
  writeFileAtomic(CONFIG_FILE, JSON.stringify(config, null, 2));
}

let cachedSpotifyApi: SpotifyApi | null = null;
let cachedAccessToken: string | null = null;
let refreshInFlight: Promise<SpotifyConfig> | null = null;

function needsRefresh(config: SpotifyConfig, bufferMs: number): boolean {
  return Boolean(
    config.accessToken &&
      config.refreshToken &&
      (!config.expiresAt || config.expiresAt <= Date.now() + bufferMs),
  );
}

/**
 * Refreshes the access token unless the config on disk no longer needs it.
 * Concurrent callers in this process share one in-flight refresh, so a rotated
 * refresh token is never spent twice.
 */
function refreshSpotifyConfig(bufferMs: number): Promise<SpotifyConfig> {
  if (!refreshInFlight) {
    refreshInFlight = (async () => {
      const latest = loadSpotifyConfig();
      if (!needsRefresh(latest, bufferMs)) return latest;
      console.error(
        'Access token expired or missing expiration time, refreshing...',
      );
      const now = Date.now();
      const tokens = await refreshAccessToken(latest);
      latest.accessToken = tokens.access_token;
      latest.expiresAt = now + tokens.expires_in * 1000;
      saveSpotifyConfig(latest);
      cachedSpotifyApi = null;
      console.error('Access token refreshed successfully');
      return latest;
    })().finally(() => {
      refreshInFlight = null;
    });
  }
  return refreshInFlight;
}

const MAX_RETRIES = 3;
const MAX_RETRY_AFTER_SECONDS = 30;

export class SpotifyApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

export const isGatewayError = (error: unknown) =>
  error instanceof SpotifyApiError && [502, 503, 504].includes(error.status);

// 429 means the request was not processed, so it is safe to retry for every
// method. A gateway error may arrive after Spotify already applied the request,
// so those are only retried when the caller says repeating it is harmless.
function isRetryable(response: Response, retryGateway: boolean): boolean {
  if (response.status === 429) return true;
  return retryGateway && [502, 503, 504].includes(response.status);
}

// Returns undefined when Spotify asks us to wait longer than a tool call can
// reasonably block; retrying earlier would only burn the remaining attempts.
function retryDelayMs(response: Response, attempt: number): number | undefined {
  const retryAfter = parseRetryAfter(response.headers.get('retry-after'));
  if (retryAfter !== undefined) {
    return retryAfter > MAX_RETRY_AFTER_SECONDS * 1000 ? undefined : retryAfter;
  }
  const base = Number(process.env.SPOTIFY_RETRY_BASE_MS ?? 500);
  return base * 2 ** attempt;
}

const sleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Direct Spotify Web API fetch helper.
 * Used to bypass @spotify/web-api-ts-sdk methods that hit deprecated endpoints
 * (e.g. /playlists/{id}/tracks which was retired in the March 2026 API migration
 * for new Development Mode apps; replacement is /playlists/{id}/items).
 *
 * Handles token loading and refresh transparently.
 */
export async function spotifyFetch<T = unknown>(
  endpoint: string,
  options: {
    method?: 'GET' | 'POST' | 'PUT' | 'DELETE';
    body?: unknown;
    /** Sent verbatim instead of a JSON body, e.g. a base64 playlist cover. */
    rawBody?: { data: string; contentType: string };
    query?: Record<string, string | number | undefined>;
    /** Retry 502/503/504. Defaults to true except for POST. */
    retryGatewayErrors?: boolean;
  } = {},
): Promise<T> {
  const { method = 'GET', body, rawBody, query } = options;
  const retryGateway = options.retryGatewayErrors ?? method !== 'POST';
  // In HTTP auth mode (MCP_AUTH=spotify) the client supplies a fresh access
  // token per request; prefer it over the config-file flow.
  const bearerToken = getSpotifyRequestToken();
  let config = bearerToken ? null : loadSpotifyConfig();
  if (config && needsRefresh(config, 0)) {
    config = await refreshSpotifyConfig(0);
  }

  const accessToken = bearerToken ?? config?.accessToken;
  if (!accessToken) {
    throw new Error(
      'No access token available. Run "npm run auth" to authenticate.',
    );
  }

  // Build URL with query string
  const cleanEndpoint = endpoint.startsWith('/') ? endpoint.slice(1) : endpoint;
  let url = `https://api.spotify.com/v1/${cleanEndpoint}`;
  if (query) {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(query)) {
      if (v !== undefined && v !== null) qs.append(k, String(v));
    }
    const qsStr = qs.toString();
    if (qsStr) url += `?${qsStr}`;
  }

  const init: RequestInit = rawBody
    ? {
        method,
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': rawBody.contentType,
        },
        body: rawBody.data,
      }
    : {
        method,
        headers: {
          Authorization: `Bearer ${accessToken}`,
          ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      };

  let response = await rateLimitedFetch(url, init);
  for (
    let attempt = 0;
    !response.ok &&
    attempt < MAX_RETRIES &&
    isRetryable(response, retryGateway);
    attempt++
  ) {
    const delay = retryDelayMs(response, attempt);
    if (delay === undefined) {
      throw new SpotifyApiError(
        `Spotify API rate limit reached: retry after ${Math.ceil((parseRetryAfter(response.headers.get('retry-after')) ?? 0) / 1000)} seconds.`,
        response.status,
      );
    }
    await sleep(delay);
    response = await rateLimitedFetch(url, init);
  }

  if (!response.ok) {
    // Spotify rejected the per-request Bearer token (expired or revoked
    // after the transport-level /me check): report it so the transport
    // evicts it from the validation memo (see reportSpotifyTokenRejected).
    if (response.status === 401 && bearerToken) {
      reportSpotifyTokenRejected(bearerToken);
    }
    const errBody = await response.text();
    throw new SpotifyApiError(
      `Spotify API ${method} ${url} failed (${response.status}): ${errBody}`,
      response.status,
    );
  }

  // Some endpoints (DELETE, PUT) return empty body
  const text = await response.text();
  if (!text) return undefined as T;
  try {
    return JSON.parse(text) as T;
  } catch (error) {
    // Some write endpoints answer 2xx with a non-JSON body (POST
    // me/player/queue returns an opaque ID). The write succeeded, so only
    // treat unparseable bodies as failures when we needed the data.
    if (method === 'GET') throw error;
    return undefined as T;
  }
}

export async function createSpotifyApi(): Promise<SpotifyApi> {
  // HTTP auth mode: use the per-request Bearer token directly. It is a live
  // Spotify access token, so there is nothing to refresh here. No refresh
  // token is passed, which is fine: withAccessToken only uses it on 401.
  const bearerToken = getSpotifyRequestToken();
  if (bearerToken) {
    // Cache key is the hash of the full token so two different tokens can
    // never share a cached client, regardless of suffix collisions.
    const tokenKey = `request:${hashToken(bearerToken)}`;
    if (cachedSpotifyApi && cachedAccessToken === tokenKey) {
      return cachedSpotifyApi;
    }
    const baseFetch = globalThis.fetch;
    cachedSpotifyApi = SpotifyApi.withAccessToken(
      'request',
      {
        access_token: bearerToken,
        token_type: 'Bearer',
        expires_in: 3600,
        // No refresh token: the MCP client rotates tokens for us.
        refresh_token: undefined as unknown as string,
      },
      {
        // The SDK's response validator throws on non-2xx; detect the 401
        // here so a token Spotify has since expired or revoked is evicted
        // from the transport's validation memo (see
        // reportSpotifyTokenRejected) instead of being trusted forever.
        fetch: (input, init) =>
          baseFetch(input, init).then((response) => {
            if (response.status === 401) {
              reportSpotifyTokenRejected(bearerToken);
            }
            return response;
          }),
      },
    );
    cachedAccessToken = tokenKey;
    return cachedSpotifyApi;
  }

  const refreshBufferMs = 5 * 60 * 1000;
  let config = loadSpotifyConfig();
  if (needsRefresh(config, refreshBufferMs)) {
    try {
      config = await refreshSpotifyConfig(refreshBufferMs);
    } catch (error) {
      console.error('Failed to refresh token:', error);
      throw new Error(
        'Failed to refresh access token. Please run "npm run auth" to re-authenticate.',
      );
    }
  }

  if (config.accessToken && config.refreshToken) {
    if (cachedSpotifyApi && cachedAccessToken === config.accessToken) {
      return cachedSpotifyApi;
    }

    const now = Date.now();
    const accessToken = {
      access_token: config.accessToken,
      token_type: 'Bearer',
      expires_in: Math.floor(
        ((config.expiresAt ?? now + 3600000) - now) / 1000,
      ),
      refresh_token: config.refreshToken,
    };

    cachedSpotifyApi = SpotifyApi.withAccessToken(
      config.clientId,
      accessToken,
      {
        fetch: rateLimitedFetch,
      },
    );
    cachedAccessToken = config.accessToken;
    return cachedSpotifyApi;
  }

  // Fallback to client credentials if no user tokens available
  cachedSpotifyApi = SpotifyApi.withClientCredentials(
    config.clientId,
    config.clientSecret,
    [],
    { fetch: rateLimitedFetch },
  );
  cachedAccessToken = null;

  return cachedSpotifyApi;
}

function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

function generateRandomString(length: number): string {
  const array = new Uint8Array(length);
  crypto.getRandomValues(array);
  return Array.from(array)
    .map((b) =>
      'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'.charAt(
        b % 62,
      ),
    )
    .join('');
}

function base64Encode(str: string): string {
  return Buffer.from(str).toString('base64');
}

async function exchangeCodeForToken(
  code: string,
  config: SpotifyConfig,
): Promise<{
  access_token: string;
  refresh_token: string;
  expires_in: number;
}> {
  const tokenUrl = 'https://accounts.spotify.com/api/token';
  const authHeader = `Basic ${base64Encode(`${config.clientId}:${config.clientSecret}`)}`;

  const params = new URLSearchParams();
  params.append('grant_type', 'authorization_code');
  params.append('code', code);
  params.append('redirect_uri', config.redirectUri);

  const response = await fetch(tokenUrl, {
    method: 'POST',
    headers: {
      Authorization: authHeader,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: params,
  });

  if (!response.ok) {
    const errorData = await response.text();
    throw new Error(`Failed to exchange code for token: ${errorData}`);
  }

  const data = await response.json();
  return {
    access_token: data.access_token,
    refresh_token: data.refresh_token,
    expires_in: data.expires_in || 3600,
  };
}

async function refreshAccessToken(
  config: SpotifyConfig,
): Promise<{ access_token: string; expires_in: number }> {
  if (!config.refreshToken) {
    throw new Error('No refresh token available');
  }

  const tokenUrl = 'https://accounts.spotify.com/api/token';
  const authHeader = `Basic ${base64Encode(`${config.clientId}:${config.clientSecret}`)}`;

  const params = new URLSearchParams();
  params.append('grant_type', 'refresh_token');
  params.append('refresh_token', config.refreshToken);

  const response = await fetch(tokenUrl, {
    method: 'POST',
    headers: {
      Authorization: authHeader,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: params,
  });

  if (!response.ok) {
    const errorData = await response.text();
    let errorCode: string | undefined;
    try {
      errorCode = JSON.parse(errorData).error;
    } catch {
      // Non-JSON error body; treat as a generic, retryable failure.
    }

    // An expired (after 6 months) or revoked refresh token returns
    // invalid_grant. Discard the stored tokens so we never retry them; the
    // user has to sign in again to get a new refresh token.
    if (errorCode === 'invalid_grant') {
      config.accessToken = undefined;
      config.refreshToken = undefined;
      config.expiresAt = undefined;
      saveSpotifyConfig(config);
      throw new Error(
        'Spotify refresh token is no longer valid (invalid_grant) and has been discarded. Please run "npm run auth" to re-authenticate.',
      );
    }

    throw new Error(`Failed to refresh access token: ${errorData}`);
  }

  const data = await response.json();

  // Spotify may rotate the refresh token on refresh; persist the new one so
  // the caller's saveSpotifyConfig() writes it back.
  if (data.refresh_token) {
    config.refreshToken = data.refresh_token;
  }

  return {
    access_token: data.access_token,
    expires_in: data.expires_in || 3600,
  };
}

export async function authorizeSpotify(): Promise<void> {
  const config = loadSpotifyConfig();

  const redirectUri = new URL(config.redirectUri);
  if (
    redirectUri.hostname !== 'localhost' &&
    redirectUri.hostname !== '127.0.0.1'
  ) {
    console.error(
      'Error: Redirect URI must use localhost for automatic token exchange',
    );
    console.error(
      'Please update your spotify-config.json with a localhost redirect URI',
    );
    console.error('Example: http://127.0.0.1:8888/callback');
    process.exit(1);
  }

  const port = redirectUri.port || '80';
  const callbackPath = redirectUri.pathname || '/callback';

  const state = generateRandomString(16);

  const authParams = new URLSearchParams({
    client_id: config.clientId,
    response_type: 'code',
    redirect_uri: config.redirectUri,
    scope: SPOTIFY_SCOPES.join(' '),
    state: state,
    show_dialog: 'true',
  });

  const authorizationUrl = `https://accounts.spotify.com/authorize?${authParams.toString()}`;

  const authPromise = new Promise<void>((resolve, reject) => {
    // Create HTTP server to handle the callback
    const server = http.createServer(async (req, res) => {
      if (!req.url) {
        return res.end('No URL provided');
      }

      const reqUrl = new URL(req.url, `http://localhost:${port}`);

      if (reqUrl.pathname === callbackPath) {
        const code = reqUrl.searchParams.get('code');
        const returnedState = reqUrl.searchParams.get('state');
        const error = reqUrl.searchParams.get('error');

        res.writeHead(200, { 'Content-Type': 'text/html' });

        if (error) {
          console.error(`Authorization error: ${error}`);
          res.end(
            '<html><body><h1>Authentication Failed</h1><p>Please close this window and try again.</p></body></html>',
          );
          server.close();
          reject(new Error(`Authorization failed: ${error}`));
          return;
        }

        if (returnedState !== state) {
          console.error('State mismatch error');
          res.end(
            '<html><body><h1>Authentication Failed</h1><p>State verification failed. Please close this window and try again.</p></body></html>',
          );
          server.close();
          reject(new Error('State mismatch'));
          return;
        }

        if (!code) {
          console.error('No authorization code received');
          res.end(
            '<html><body><h1>Authentication Failed</h1><p>No authorization code received. Please close this window and try again.</p></body></html>',
          );
          server.close();
          reject(new Error('No authorization code received'));
          return;
        }

        try {
          const tokens = await exchangeCodeForToken(code, config);

          config.accessToken = tokens.access_token;
          config.refreshToken = tokens.refresh_token;
          config.expiresAt = Date.now() + tokens.expires_in * 1000; // Convert seconds to milliseconds
          saveSpotifyConfig(config);

          res.end(
            '<html><body><h1>Authentication Successful!</h1><p>You can now close this window and return to the application.</p></body></html>',
          );
          console.log(
            'Authentication successful! Access token has been saved.',
          );

          server.close();
          resolve();
        } catch (error) {
          console.error('Token exchange error:', error);
          res.end(
            '<html><body><h1>Authentication Failed</h1><p>Failed to exchange authorization code for tokens. Please close this window and try again.</p></body></html>',
          );
          server.close();
          reject(error);
        }
      } else {
        res.writeHead(404);
        res.end();
      }
    });

    server.listen(Number.parseInt(port, 10), '127.0.0.1', () => {
      console.log(
        `Listening for Spotify authentication callback on port ${port}`,
      );
      console.log('Opening browser for authorization...');
      console.log('');
      console.log('If no browser opens, visit this URL manually:');
      console.log(authorizationUrl);
      console.log('');

      open(authorizationUrl).catch(async (_error: Error) => {
        console.log('Failed to open browser automatically.');
        console.log('Please visit this URL to authorize:');
        console.log(authorizationUrl);
        console.log('');
        console.log('After authorization, you will be redirected to:');
        console.log(config.redirectUri);
        console.log('Please paste the full redirect URL here:');

        const rl = readline.createInterface({
          input: process.stdin,
          output: process.stdout,
        });

        const redirectUrl = await new Promise<string>((resolve) => {
          rl.question('Redirect URL: ', (url) => {
            rl.close();
            resolve(url);
          });
        });

        try {
          const reqUrl = new URL(redirectUrl);
          const code = reqUrl.searchParams.get('code');
          const returnedState = reqUrl.searchParams.get('state');
          const error = reqUrl.searchParams.get('error');

          if (error) {
            throw new Error(`Authorization error: ${error}`);
          }

          if (returnedState !== state) {
            throw new Error('State mismatch');
          }

          if (!code) {
            throw new Error('No authorization code received');
          }

          const tokens = await exchangeCodeForToken(code, config);
          config.accessToken = tokens.access_token;
          config.refreshToken = tokens.refresh_token;
          config.expiresAt = Date.now() + tokens.expires_in * 1000;
          saveSpotifyConfig(config);
          console.log(
            'Authentication successful! Access token has been saved.',
          );
          server.close();
          resolve();
        } catch (error) {
          server.close();
          reject(error);
        }
      });
    });

    server.on('error', (error) => {
      console.error(`Server error: ${error.message}`);
      reject(error);
    });
  });

  await authPromise;
}

/**
 * Checks that a Bearer token is a valid Spotify access token by calling the
 * /me endpoint. Spotify issues opaque tokens without a JWKS, so audience
 * checks are not possible — this ping is the strongest validation available
 * without the client secret. It is used lazily by the HTTP transport only
 * when a new token first appears (token rotation), not per request.
 *
 * @throws an Error with status 401 if the token is rejected by Spotify.
 */
export async function validateSpotifyToken(accessToken: string): Promise<void> {
  const response = await fetch('https://api.spotify.com/v1/me', {
    method: 'GET',
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (response.status === 401) {
    const error = new Error('Spotify rejected the access token') as Error & {
      status?: number;
    };
    error.status = 401;
    throw error;
  }
  if (!response.ok) {
    const error = new Error(
      `Spotify token validation failed (${response.status})`,
    ) as Error & { status?: number };
    error.status = response.status;
    throw error;
  }
}

export function formatDuration(ms: number): string {
  const totalSeconds = Math.round(ms / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${String(seconds).padStart(2, '0')}`;
}

export async function handleSpotifyRequest<T>(
  action: (spotifyApi: SpotifyApi) => Promise<T>,
): Promise<T> {
  try {
    const spotifyApi = await createSpotifyApi();
    return await action(spotifyApi);
  } catch (error) {
    // Skip JSON parsing errors as these are actually successful operations
    const errorMessage = error instanceof Error ? error.message : String(error);
    if (
      errorMessage.includes('Unexpected token') ||
      errorMessage.includes('Unexpected non-whitespace character') ||
      errorMessage.includes('Exponent part is missing a number in JSON')
    ) {
      return undefined as T;
    }
    // Rethrow other errors
    throw error;
  }
}
