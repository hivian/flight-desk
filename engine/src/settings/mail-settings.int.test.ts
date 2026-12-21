import { mkdtempSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { API } from '../../../shared/api.ts';
import type { MailSettingsChange } from '../../../shared/schemas.ts';
import { FakeGateway } from '../testing/fake-gateway.ts';
import { openDatabase } from '../db/database.ts';
import { createDesk } from '../desk.ts';
import type { Alert } from '../monitor/alerts.ts';
import { buildServer } from '../server.ts';
import { createMailSettings } from './mail-settings.ts';

const ACCOUNT = { host: 'smtp.example.com', port: '587', user: 'ada@example.com', password: ' app pass ', from: 'ada@example.com', to: 'ada@example.org' };

function desk(failing = false) {
  const file = join(mkdtempSync(join(tmpdir(), 'mail-')), 'mail.json');
  const settings = createMailSettings(file);
  const sent: { account: MailSettingsChange; alert: Alert }[] = [];
  const notifier = (account: MailSettingsChange) => async (alert: Alert) => {
    if (failing) throw new Error('Invalid login: 535 Authentication failed');
    sent.push({ account, alert });
  };
  const app = buildServer({ ...createDesk(openDatabase(':memory:'), new FakeGateway({ now: () => 1000, tickMs: 0 }), () => 1000), allowedHosts: new Set(['localhost']), logger: false, mail: { settings, notifier } });
  return { app, file, sent };
}

describe('the alerts’ mail account given in the page', () => {
  it('is kept for its owner alone, shown without its password, tried with a mail, and taken off', async () => {
    const { app, file, sent } = desk();
    expect((await app.inject(API.mailSettings)).json()).toMatchObject({ configured: false });
    expect((await app.inject({ method: 'POST', url: API.mailTest })).statusCode).toBe(409);
    expect((await app.inject({ method: 'PUT', url: API.mailSettings, payload: { ...ACCOUNT, to: 'not a mail' } })).statusCode).toBe(400);
    expect((await app.inject({ method: 'PUT', url: API.mailSettings, payload: { ...ACCOUNT, host: 'smtp example' } })).statusCode).toBe(400);
    const saved = await app.inject({ method: 'PUT', url: API.mailSettings, payload: ACCOUNT });
    expect(saved.json()).toEqual({ configured: true, host: 'smtp.example.com', port: 587, user: 'ada@example.com', from: 'ada@example.com', to: 'ada@example.org' });
    expect(saved.body).not.toContain('app pass');
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(JSON.parse(readFileSync(file, 'utf8')).password).toBe(' app pass ');
    // Read again from its file, as at the engine's next start.
    expect(createMailSettings(file).account()).toMatchObject({ port: 587, password: ' app pass ' });
    expect((await app.inject({ method: 'POST', url: API.mailTest })).statusCode).toBe(204);
    expect(sent[0]!.alert.message).toMatch(/^\*\*Flight Desk : mail d’essai\*\*\n/);
    expect((await app.inject({ method: 'DELETE', url: API.mailSettings })).json()).toMatchObject({ configured: false });
  });

  it('says why the mail did not leave', async () => {
    const { app } = desk(true);
    await app.inject({ method: 'PUT', url: API.mailSettings, payload: ACCOUNT });
    const tried = await app.inject({ method: 'POST', url: API.mailTest });
    expect(tried.statusCode).toBe(502);
    expect(tried.json().error).toBe('Mail non envoyé : Invalid login: 535 Authentication failed');
  });
});
