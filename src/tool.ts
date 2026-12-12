import type {
  CallToolResult,
  McpServer,
  ServerContext,
} from '@modelcontextprotocol/server';
import { z } from 'zod';
import { toolCallDuration, toolCallsTotal } from './metrics.js';

// Spotify IDs are base62. Some are interpolated straight into API paths, so
// reject anything that could change the path or query (`/`, `.`, `?`, `#`, `%`).
export const spotifyId = z
  .string()
  .regex(/^[A-Za-z0-9]+$/, 'Must be a Spotify ID (letters and digits only)');

// Handlers report most failures as a normal result whose text starts with "Error".
const ERROR_RESULT_PREFIX = 'Error';

function isErrorResult(result: CallToolResult): boolean {
  if (result.isError) return true;
  const first = result.content[0];
  return first?.type === 'text' && first.text.startsWith(ERROR_RESULT_PREFIX);
}

// Keep each handler paired with its inferred schema when registering mixed tools.
export function defineTool<Args extends z.ZodRawShape>(definition: {
  name: string;
  description: string;
  schema: Args;
  handler: (
    args: z.output<z.ZodObject<Args>>,
    context: ServerContext,
  ) => Promise<CallToolResult> | CallToolResult;
}) {
  return {
    ...definition,
    register(server: McpServer) {
      server.registerTool(
        definition.name,
        {
          description: definition.description,
          inputSchema: z.object(definition.schema),
        },
        async (args, context) => {
          const stopTimer = toolCallDuration.startTimer({
            tool: definition.name,
          });
          let outcome = 'error';
          try {
            const result = await definition.handler(args, context);
            outcome = isErrorResult(result) ? 'error' : 'ok';
            return result;
          } finally {
            stopTimer();
            toolCallsTotal.inc({ tool: definition.name, outcome });
          }
        },
      );
    },
  };
}
