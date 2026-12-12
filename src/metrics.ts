import client from 'prom-client';

client.collectDefaultMetrics();

export const metricsRegistry = client.register;

export const toolCallsTotal = new client.Counter({
  name: 'mcp_tool_calls_total',
  help: 'Total MCP tool calls',
  labelNames: ['tool', 'outcome'],
});

export const toolCallDuration = new client.Histogram({
  name: 'mcp_tool_call_duration_seconds',
  help: 'MCP tool call duration in seconds',
  labelNames: ['tool'],
});

export const spotifyApiRequestsTotal = new client.Counter({
  name: 'spotify_api_requests_total',
  help: 'Total requests to the Spotify API; status is "none" when the request failed before a response',
  labelNames: ['outcome', 'status'],
});

export const spotifyTokenRefreshFailuresTotal = new client.Counter({
  name: 'spotify_token_refresh_failures_total',
  help: 'Total failed Spotify access token refreshes',
});

export async function instrumentedFetch(
  input: Parameters<typeof fetch>[0],
  init?: Parameters<typeof fetch>[1],
): Promise<Response> {
  try {
    const response = await globalThis.fetch(input, init);
    spotifyApiRequestsTotal.inc({
      outcome: response.ok ? 'ok' : 'error',
      status: String(response.status),
    });
    return response;
  } catch (error) {
    spotifyApiRequestsTotal.inc({ outcome: 'error', status: 'none' });
    throw error;
  }
}
