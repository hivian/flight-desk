import { existsSync, readFileSync } from 'node:fs';
import { WebhookChange, type WebhookStatus } from '../../../shared/schemas.ts';
import { saveOwnerOnly } from './data-keys.ts';

// The trader's webhook, given in the page; kept in a file of its own readable by its owner alone, its address never sent
// back to the browser. An unreadable file gives none: the webhook stays off until it is given again.
export function createWebhookSettings(file: string) {
  let url: string | null = null;
  try {
    if (existsSync(file)) url = WebhookChange.parse(JSON.parse(readFileSync(file, 'utf8'))).url;
  } catch {
    url = null;
  }
  return {
    url: () => url,
    change(next: string | null): void {
      url = next;
      saveOwnerOnly(file, JSON.stringify({ url }));
    },
    status: (): WebhookStatus => ({ configured: url !== null, host: url && new URL(url).hostname }),
  };
}
export type WebhookSettings = ReturnType<typeof createWebhookSettings>;
