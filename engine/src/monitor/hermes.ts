import { t } from '../../../shared/i18n.ts';
import { SECOND_MS } from '../../../shared/time.ts';
import { createHmac } from 'node:crypto';
import type { Alert } from './alerts.ts';

const SEND_TIMEOUT_MS = 10_000;

export type Notify = (alert: Alert) => Promise<unknown>;

// Hermes webhook route in direct delivery: the message reaches Discord as written, no model in between.
// Signature V2: HMAC-SHA256 of "<timestamp>.<body>". The idempotency key is the alert key and the send's second, so a
// reminder a day later is not dropped as a duplicate of the first send. Gives Hermes' own id for the delivery, the one he
// names when his run on it ends.
export function hermesNotifier({ url, secret }: { url: string; secret: string }, now: () => number = Date.now): (alert: Alert) => Promise<string | null> {
  return async ({ key, message }) => {
    const body = JSON.stringify({ message });
    const timestamp = String(Math.floor(now() / SECOND_MS));
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'X-Webhook-Timestamp': timestamp,
        'X-Webhook-Signature-V2': createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex'),
        'X-Request-ID': `${key}:${timestamp}`,
      },
      body,
      signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
    });
    if (!response.ok) throw new Error(t('Hermes a répondu {status}.', { status: response.status }));
    return ((await response.json().catch(() => null)) as { delivery_id?: string } | null)?.delivery_id ?? null;
  };
}
