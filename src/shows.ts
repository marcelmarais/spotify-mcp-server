import { z } from 'zod';
import { defineTool, spotifyId } from './tool.js';
import type { SpotifyHandlerExtra } from './types.js';
import { spotifyFetch } from './utils.js';

interface SavedShowsResponse {
  total: number;
  items: Array<{
    added_at: string;
    show: {
      id: string;
      name: string;
      publisher: string;
      total_episodes: number;
    };
  }>;
}

const errorText = (what: string, error: unknown) => ({
  content: [
    {
      type: 'text' as const,
      text: `Error ${what}: ${error instanceof Error ? error.message : String(error)}`,
    },
  ],
});

const saveOrRemoveShows = defineTool({
  name: 'saveOrRemoveShows',
  description:
    "Follow (save) or unfollow (remove) podcast shows in the user's library. " +
    'Use searchSpotify with type "show" to find show IDs.',
  schema: {
    showIds: z
      .array(spotifyId)
      .min(1)
      .max(40)
      .describe('Spotify show IDs (max 40)'),
    action: z
      .enum(['save', 'remove'])
      .describe('save to follow the shows, remove to unfollow them'),
  },
  handler: async (args, _extra: SpotifyHandlerExtra) => {
    const { showIds, action } = args;
    try {
      const uris = showIds.map((id) => `spotify:show:${id}`).join(',');
      await spotifyFetch('me/library', {
        method: action === 'save' ? 'PUT' : 'DELETE',
        query: { uris },
      });
      const n = showIds.length;
      return {
        content: [
          {
            type: 'text',
            text: `Successfully ${action === 'save' ? 'followed' : 'unfollowed'} ${n} show${n === 1 ? '' : 's'}`,
          },
        ],
      };
    } catch (error) {
      return errorText(
        action === 'save' ? 'following shows' : 'unfollowing shows',
        error,
      );
    }
  },
});

const getSavedShows = defineTool({
  name: 'getSavedShows',
  description: 'List the podcast shows the user follows',
  schema: {
    limit: z
      .number()
      .min(1)
      .max(50)
      .optional()
      .describe('Maximum number of shows to return (1-50, default 50)'),
    offset: z
      .number()
      .min(0)
      .optional()
      .describe('Index of the first show to return (default 0)'),
  },
  handler: async (args, _extra: SpotifyHandlerExtra) => {
    const { limit = 50, offset = 0 } = args;
    try {
      const data = await spotifyFetch<SavedShowsResponse>('me/shows', {
        query: { limit, offset },
      });
      if (data.items.length === 0) {
        return {
          content: [{ type: 'text', text: 'You are not following any shows' }],
        };
      }
      const lines = data.items.map(
        ({ show }, i) =>
          `${offset + i + 1}. "${show.name}" by ${show.publisher} (${show.total_episodes} episodes) - ID: ${show.id}`,
      );
      return {
        content: [
          {
            type: 'text',
            text: `# Followed shows (${offset + 1}-${offset + data.items.length} of ${data.total})\n\n${lines.join('\n')}`,
          },
        ],
      };
    } catch (error) {
      return errorText('getting followed shows', error);
    }
  },
});

export const showTools = [saveOrRemoveShows, getSavedShows];
