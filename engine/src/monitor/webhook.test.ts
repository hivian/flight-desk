import { describe, expect, it } from 'vitest';
import { webhookNotifier } from './webhook.ts';

const SECRET = 'https://discord.com/api/webhooks/1/the-secret-part';

function sent(status = 204) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetcher = async (url: unknown, init: unknown) => {
    calls.push({ url: String(url), init: init as RequestInit });
    return new Response(null, { status });
  };
  return { calls, fetcher: fetcher as typeof fetch, body: () => JSON.parse(calls.at(-1)!.init.body as string) };
}

describe('the trader’s webhook', () => {
  it('writes to Discord in its Markdown, ringing nobody, and to the others in plain text', async () => {
    const { fetcher, calls, body } = sent();
    const message = { key: 'k', message: '**Day loss reached**\n@everyone' };
    await webhookNotifier(SECRET, fetcher)(message);
    expect(calls[0]).toMatchObject({ url: SECRET, init: { method: 'POST', redirect: 'error' } });
    expect(body()).toEqual({ content: '**Day loss reached**\n@everyone', allowed_mentions: { parse: [] } });
    await webhookNotifier('https://hooks.slack.com/services/T/B/x', fetcher)(message);
    expect(body()).toEqual({ text: 'Day loss reached\n@everyone' });
    // A site that only ends like Discord's is not Discord.
    await webhookNotifier('https://notdiscord.com/hook', fetcher)(message);
    expect(body()).toHaveProperty('text');
  });

  it('cuts a long note under Discord’s 2,000 characters, and says where the rest is', async () => {
    const { fetcher, body } = sent();
    await webhookNotifier(SECRET, fetcher)({ key: 'k', message: 'a'.repeat(5000) });
    expect(body().content).toHaveLength(2000);
    expect(body().content.endsWith('…\nThe rest is on the desk.')).toBe(true);
    await webhookNotifier(SECRET, fetcher)({ key: 'k', message: 'a'.repeat(2000) });
    expect(body().content).toBe('a'.repeat(2000));
  });

  it('says a refusal or a silence without the address, which is a secret', async () => {
    const refused = webhookNotifier(SECRET, sent(404).fetcher)({ key: 'k', message: 'm' });
    await expect(refused).rejects.toThrow('The webhook answered 404: check its address.');
    const silent = webhookNotifier(SECRET, (async () => Promise.reject(new Error('fetch failed'))) as typeof fetch)({ key: 'k', message: 'm' });
    await expect(silent).rejects.toThrow('Webhook unreachable: fetch failed');
  });
});
