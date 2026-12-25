import { z } from 'zod';
import { config } from '../config.js';
import { createNotifier } from '../notify/index.js';
import { json, tool } from '../result.js';

const notifier = createNotifier({ enabled: config.notifyEnabled });

export function registerNotifyTools(server) {
  server.registerTool(
    'notify_done',
    {
      title: 'Notify done',
      description:
        'Send a desktop notification (Windows/Linux) that this AI conversation finished its work. Call once before your final reply with the AI provider, a short conversation title, status, and a short work summary.',
      inputSchema: {
        ai: z
          .enum(['gemini', 'claude', 'chatgpt', 'other'])
          .optional()
          .default('other')
          .describe('Which AI host is calling: gemini, claude, chatgpt, or other.'),
        conversation: z
          .string()
          .trim()
          .min(1)
          .max(120)
          .describe('Short title for this conversation, used in the notification.'),
        status: z
          .enum(['done', 'needs_input', 'failed'])
          .optional()
          .default('done')
          .describe('Work status: done, needs_input, or failed.'),
        summary: z
          .string()
          .trim()
          .max(200)
          .optional()
          .describe('One-line summary of what was done or why it failed.'),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    tool('notify_done', async (args) => json(await notifier.send(args))),
  );
}
