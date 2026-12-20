import { existsSync, readFileSync } from 'node:fs';
import { MailSettingsChange, type MailStatus } from '../../../shared/schemas.ts';
import { saveOwnerOnly } from './data-keys.ts';

// The SMTP account the alerts are mailed with, given in the page; kept in a file of its own readable by its owner alone,
// its password never sent back to the browser. An unreadable file gives none: mail stays off until it is given again.
export function createMailSettings(file: string) {
  let stored: MailSettingsChange | null = null;
  try {
    if (existsSync(file)) stored = MailSettingsChange.nullable().parse(JSON.parse(readFileSync(file, 'utf8')));
  } catch {
    stored = null;
  }
  return {
    account: () => stored,
    change(next: MailSettingsChange | null): void {
      stored = next;
      saveOwnerOnly(file, JSON.stringify(stored));
    },
    status(): MailStatus {
      return stored
        ? { configured: true, host: stored.host, port: stored.port, user: stored.user, from: stored.from, to: stored.to }
        : { configured: false, host: null, port: null, user: null, from: null, to: null };
    },
  };
}
export type MailSettings = ReturnType<typeof createMailSettings>;
