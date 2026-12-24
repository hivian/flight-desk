import { existsSync, mkdtempSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { API } from '../../../shared/api.ts';
import { openDatabase } from '../db/database.ts';
import { createDesk } from '../desk.ts';
import type { Alert } from '../monitor/alerts.ts';
import { buildServer } from '../server.ts';
import { IbkrDouble } from '../testing/ibkr-double.ts';
import { createWebhookSettings } from './webhook-settings.ts';

const URL_GIVEN = 'https://discord.com/api/webhooks/1/the-secret-part';

describe('the trader’s webhook given in the page', () => {
  it('is kept once a message has reached it, for its owner alone, never shown again, and taken off', async () => {
    const file = join(mkdtempSync(join(tmpdir(), 'webhook-')), 'webhook.json');
    const settings = createWebhookSettings(file);
    const sent: { url: string; alert: Alert }[] = [];
    let refusing = true;
    const notifier = (url: string) => async (alert: Alert) => {
      if (refusing) throw new Error('The webhook answered 404: check its address.');
      sent.push({ url, alert });
    };
    const app = buildServer({ ...createDesk(openDatabase(':memory:'), new IbkrDouble({ now: () => 1000, tickMs: 0 }), () => 1000), allowedHosts: new Set(['localhost']), logger: false, webhook: { settings, notifier } });
    const put = (url: unknown) => app.inject({ method: 'PUT', url: API.webhookSettings, payload: { url } });

    expect((await app.inject(API.webhookSettings)).json()).toEqual({ configured: false, host: null });
    for (const url of ['http://discord.com/api/webhooks/1/x', 'discord', '', undefined]) expect((await put(url)).statusCode, String(url)).toBe(400);
    const refused = await put(URL_GIVEN);
    expect([refused.statusCode, refused.json().error]).toEqual([422, 'The webhook answered 404: check its address.']);
    expect([settings.url(), existsSync(file)]).toEqual([null, false]);

    refusing = false;
    const saved = await put(` ${URL_GIVEN} `);
    expect(saved.json()).toEqual({ configured: true, host: 'discord.com' });
    expect(sent).toMatchObject([{ url: URL_GIVEN, alert: { message: expect.stringMatching(/^\*\*Flight Desk is connected\*\*\n/) } }]);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    // Read again from its file, as at the engine's next start.
    expect(createWebhookSettings(file).url()).toBe(URL_GIVEN);

    expect((await app.inject({ method: 'DELETE', url: API.webhookSettings })).json()).toEqual({ configured: false, host: null });
    expect(readFileSync(file, 'utf8')).not.toContain('the-secret-part');
    expect(createWebhookSettings(file).url()).toBeNull();
  });
});
