import { t } from '../../../shared/text.ts';
import { messageOf } from '../../../shared/errors.ts';
import { REST_ON_DESK } from '../../../shared/note-form.ts';
import type { Notify } from './hermes.ts';

const SEND_TIMEOUT_MS = 10_000;
// Discord's limit; a long note is cut there, the desk holds it whole.
const MAX_CHARS = 2000;
const CUT = `…\n${REST_ON_DESK}`;

// Posts a message to the trader's webhook as written. Discord takes its Markdown, and no name in a message rings
// anyone; the other chats (Slack, Mattermost, Google Chat) take plain text under `text`.
export function webhookNotifier(url: string, fetcher: typeof fetch = fetch): Notify {
  const discord = /(^|\.)discord(app)?\.com$/.test(new URL(url).hostname);
  return async ({ message }) => {
    const text = message.length > MAX_CHARS ? message.slice(0, MAX_CHARS - CUT.length) + CUT : message;
    const response = await fetcher(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(discord ? { content: text, allowed_mentions: { parse: [] } } : { text: text.replaceAll('**', '') }),
      redirect: 'error',
      signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
    }).catch((failure: unknown) => {
      throw new Error(t('Webhook unreachable: {error}', { error: messageOf(failure) }));
    });
    if (!response.ok) throw new Error(t('The webhook answered {status}: check its address.', { status: response.status }));
  };
}
