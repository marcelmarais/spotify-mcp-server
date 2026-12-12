import {
  createServer as createHttpServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http';
import { BlockList, isIPv6 } from 'node:net';
import {
  hostHeaderValidation,
  originValidation,
  toNodeHandler,
} from '@modelcontextprotocol/node';
import {
  createMcpHandler,
  type McpServerFactory,
} from '@modelcontextprotocol/server';
import { metricsRegistry } from './metrics.js';
import { withSpotifyRequestToken } from './request-context.js';
import {
  SPOTIFY_SCOPES,
  setSpotifyTokenRejectedHook,
  validateSpotifyToken,
} from './utils.js';

export interface HttpOptions {
  host: string;
  port: number;
}

type Guard = (req: IncomingMessage, res: ServerResponse) => boolean;

export function httpOptionsFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): HttpOptions | undefined {
  if (env.MCP_TRANSPORT !== 'http') return undefined;
  const port = Number(env.MCP_HTTP_PORT ?? 3000);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`Invalid MCP_HTTP_PORT: ${env.MCP_HTTP_PORT}`);
  }
  return { host: env.MCP_HTTP_HOST || '127.0.0.1', port };
}

const loopback = new BlockList();
loopback.addSubnet('127.0.0.0', 8, 'ipv4');
loopback.addAddress('::1', 'ipv6');
loopback.addSubnet('::ffff:127.0.0.0', 104, 'ipv6');

export function isLoopbackAddress(address: string): boolean {
  const ip = address.replace(/^\[|\]$/g, '').replace(/%.*$/, '');
  try {
    return loopback.check(ip, isIPv6(ip) ? 'ipv6' : 'ipv4');
  } catch {
    return false;
  }
}

export function formatHost(address: string): string {
  return isIPv6(address) ? `[${address}]` : address;
}

function loopbackGuards(configuredHost: string, address: string): Guard[] {
  const hostnames = ['localhost', '127.0.0.1', '[::1]'];
  for (const name of [configuredHost, address]) {
    const hostname = URL.parse(`http://${formatHost(name)}`)?.hostname;
    if (hostname) hostnames.push(hostname);
  }
  return [hostHeaderValidation(hostnames), originValidation(hostnames)];
}

interface AuthOptions {
  authorizationServers: string[];
  /**
   * The resource URL as explicitly set via SPOTIFY_RESOURCE_URL, if any.
   * When present it is the canonical identifier the MCP client uses to reach
   * this server (e.g. a Docker service name or a reverse-proxy public URL)
   * and must not be replaced by the local bind address (e.g. 0.0.0.0 in
   * Docker).
   */
  explicitResourceUrl?: string;
}

export function authOptionsFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): AuthOptions | undefined {
  if (env.MCP_AUTH !== 'spotify') return undefined;
  return {
    authorizationServers: env.SPOTIFY_AUTHORIZATION_SERVERS?.split(',').filter(
      Boolean,
    ) ?? ['https://accounts.spotify.com'],
    ...(env.SPOTIFY_RESOURCE_URL
      ? { explicitResourceUrl: env.SPOTIFY_RESOURCE_URL }
      : {}),
  };
}

export async function serveHttp(
  factory: McpServerFactory,
  { host, port }: HttpOptions,
  auth?: AuthOptions,
): Promise<Server> {
  const onerror = (error: Error) => console.error('MCP HTTP error:', error);
  const handle = toNodeHandler(createMcpHandler(factory, { onerror }), {
    onerror,
  });
  let guards: Guard[] = [];

  // The resource address is resolved exactly once, in the `listening` handler
  // below, now that the socket has bound. The metadata document and every 401
  // challenge reuse this single value, so they can never advertise different
  // addresses. The port comes from the bound socket, so MCP_HTTP_PORT=0 (let
  // the OS choose) is handled correctly instead of leaking a literal "0".
  let resourceUrl = '';
  const resourceMetadataUrl = () =>
    `${resourceUrl}/.well-known/oauth-protected-resource`;

  const server = createHttpServer((req, res) => {
    const url = URL.parse(req.url ?? '/', 'http://localhost');
    if (!url) {
      res.writeHead(400).end();
      return;
    }

    if (url.pathname === '/mcp') {
      res.once('finish', () =>
        console.error(
          `${req.method} /mcp ${res.statusCode}${req.headers.authorization ? ' bearer' : ''} ${req.headers['user-agent'] ?? '-'}`,
        ),
      );
    }

    // Protected resource metadata (RFC 9728). Served unauthenticated and
    // without the loopback Host/Origin guards so external MCP clients can
    // discover the authorization server. Only present in auth mode.
    if (url.pathname === '/.well-known/oauth-protected-resource') {
      if (!auth) {
        res.writeHead(404).end();
        return;
      }
      res.writeHead(200, {
        'content-type': 'application/json',
        'access-control-allow-origin': '*',
        'cache-control': 'no-store',
      });
      res.end(
        JSON.stringify({
          resource: resourceUrl,
          authorization_servers: auth.authorizationServers,
          scopes_supported: [...SPOTIFY_SCOPES],
        }),
      );
      return;
    }

    if (url.pathname === '/metrics') {
      void metricsRegistry.metrics().then((body) => {
        res.writeHead(200, { 'content-type': metricsRegistry.contentType });
        res.end(body);
      });
      return;
    }

    if (!guards.every((guard) => guard(req, res))) return;
    if (url.pathname !== '/mcp') {
      res.writeHead(404).end();
      return;
    }

    if (auth) {
      const header = req.headers.authorization ?? '';
      const match = /^Bearer (.+)$/.exec(header);
      if (!match?.[1]) {
        res.writeHead(401, {
          'WWW-Authenticate': `Bearer realm="spotify", resource_metadata="${resourceMetadataUrl()}"`,
        });
        res.end('Unauthorized');
        return;
      }
      // The Bearer token is a valid Spotify access token issued to the
      // MCP client by the authorization server; use it for this request's
      // Spotify API calls and keep it out of the local config file.
      void (async () => {
        let tokenError: unknown;
        try {
          await ensureTokenValid(match[1]);
        } catch (error) {
          tokenError = error;
        }
        if (tokenError) {
          console.error('Spotify token validation failed:', tokenError);
          let status: number = 502;
          if (
            tokenError instanceof Error &&
            'status' in tokenError &&
            typeof tokenError.status === 'number'
          ) {
            status = tokenError.status === 401 ? 401 : 502;
          }
          res.writeHead(status, {
            'WWW-Authenticate': `Bearer realm="spotify", error="${
              status === 401 ? 'invalid_token' : 'server_error'
            }", resource_metadata="${resourceMetadataUrl()}"`,
          });
          res.end('Unauthorized');
          return;
        }
        withSpotifyRequestToken(match[1], () => void handle(req, res));
      })();
      return;
    }

    void handle(req, res);
  });

  server.once('listening', () => {
    const bound = server.address();
    const boundPort = typeof bound === 'object' && bound ? bound.port : port;
    if (typeof bound === 'object' && bound && isLoopbackAddress(bound.address))
      guards = loopbackGuards(host, bound.address);
    if (auth) {
      // An explicitly configured SPOTIFY_RESOURCE_URL always wins (Docker
      // service name, reverse-proxy URL). Otherwise derive it from the
      // configured host and the *bound* port.
      resourceUrl =
        auth.explicitResourceUrl ?? `http://${formatHost(host)}:${boundPort}`;
    }
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, resolve);
  });
  return server;
}

/**
 * Validates Bearer tokens lazily: the first request of each distinct token
 * (i.e. token rotation by the MCP client) triggers a Spotify /me ping;
 * validated tokens are memoised so steady-state requests add no latency.
 * The ping is skipped entirely under test mocking of global fetch.
 */
const validatedTokens = new Set<string>();

// A token is not trusted forever: the moment Spotify answers 401 for a
// tool call that already passed validation (expiry or revocation mid-
// session), the token is evicted here (via setSpotifyTokenRejectedHook
// from utils.ts), the next request re-runs the /me ping, and a token
// Spotify still rejects gets 401 invalid_token at the transport level
// instead of a tool-level error.
setSpotifyTokenRejectedHook((token) => validatedTokens.delete(token));

export function resetTokenValidationCache(): void {
  validatedTokens.clear();
}

async function ensureTokenValid(token: string): Promise<void> {
  if (validatedTokens.has(token)) return;
  await validateSpotifyToken(token);
  validatedTokens.add(token);
}
