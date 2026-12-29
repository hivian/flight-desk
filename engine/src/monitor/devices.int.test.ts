import { createDecipheriv, createECDH, hkdfSync, randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { API, STREAM_EVENT } from '../../../shared/api.ts';
import { wants } from '../../../shared/notices.ts';
import type { AccountChoice, DevicesStatus, FillEvent, NoticeKind } from '../../../shared/schemas.ts';
import { openDatabase } from '../db/database.ts';
import { createDesk } from '../desk.ts';
import { createPushFeed } from '../http.ts';
import { buildServer } from '../server.ts';
import { IbkrDouble } from '../testing/ibkr-double.ts';
import { createDevices } from './devices.ts';

// A browser signed up: its keys, and what its push service carried read as it would.
function browser(name: string) {
  const pair = createECDH('prime256v1');
  const auth = randomBytes(16);
  const input = { endpoint: `https://web.push.apple.com/${name}`, keys: { p256dh: pair.generateKeys('base64url'), auth: auth.toString('base64url') } };
  const read = (sent: Uint8Array) => {
    const body = Buffer.from(sent);
    const [salt, theirs, text] = [body.subarray(0, 16), body.subarray(21, 86), body.subarray(86)];
    const derive = (secret: Buffer, by: Buffer, info: Buffer | string, length: number) => Buffer.from(hkdfSync('sha256', secret, by, info, length));
    const secret = derive(pair.computeSecret(theirs), auth, Buffer.concat([Buffer.from('WebPush: info\0'), pair.getPublicKey(), theirs]), 32);
    const open = createDecipheriv('aes-128-gcm', derive(secret, salt, 'Content-Encoding: aes128gcm\0', 16), derive(secret, salt, 'Content-Encoding: nonce\0', 12));
    open.setAuthTag(text.subarray(-16));
    return JSON.parse(Buffer.concat([open.update(text.subarray(0, -16)), open.final()]).toString().slice(0, -1)) as { title: string; body: string; tag: string; open: unknown };
  };
  return { input, read };
}

function desk() {
  const file = join(mkdtempSync(join(tmpdir(), 'devices-')), 'devices.json');
  const sent: { url: string; headers: Record<string, string>; body: Uint8Array }[] = [];
  const service = { status: 201 };
  const warn = vi.fn();
  const fetcher = (async (url: string, init: RequestInit) => {
    sent.push({ url, headers: init.headers as Record<string, string>, body: init.body as Uint8Array });
    return new Response(null, { status: service.status });
  }) as unknown as typeof fetch;
  const devices = createDevices(file, { fetcher, now: () => 1_700_000_000_000, warn });
  const app = buildServer({ ...createDesk(openDatabase(':memory:'), new IbkrDouble({ now: () => 1000, tickMs: 0 }), () => 1000), allowedHosts: new Set(['localhost']), logger: false, devices });
  const signUp = (payload: object, agent = 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X)') => app.inject({ method: 'POST', url: API.devices, payload, headers: { 'user-agent': agent } });
  const listed = async () => (await app.inject(API.devices)).json<DevicesStatus>();
  const follow = (mode: AccountChoice, wanted: (kind: NoticeKind) => boolean = () => true) => {
    const feed = createPushFeed();
    devices.follow(feed.feed, mode, wanted);
    return feed.push;
  };
  return { file, sent, service, warn, signUp, listed, follow, app, again: () => createDevices(file).status() };
}
const fill = (patch: Partial<FillEvent> = {}): FillEvent => ({ at: 1, symbol: 'NVDA', currency: 'USD', action: 'SELL', qty: 25, price: 117.2, role: 'stop', ...patch });

afterEach(() => vi.useRealTimers());

describe('the devices that take the desk’s notifications', () => {
  it('signs a browser up with a first notice, keeps it for the owner alone, and takes it off', async () => {
    const { file, sent, signUp, listed, app, again } = desk();
    const { publicKey, devices } = await listed();
    expect(devices).toEqual([]);
    const phone = browser('phone');
    const { id } = (await signUp(phone.input)).json<{ id: string }>();
    expect((await listed()).devices).toEqual([{ id, label: 'iPhone', addedAt: 1_700_000_000_000 }]);
    expect(phone.read(sent[0]!.body)).toMatchObject({ title: 'Notifications on', open: { page: 'now' } });
    expect(sent[0]!.headers.authorization).toContain(`k=${publicKey}`);
    // What the page reads holds neither the desk's signing key nor the device's address.
    expect(JSON.stringify(await listed())).not.toMatch(/private|apple/);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(again()).toEqual(await listed());
    // The same browser again: one device.
    await signUp(phone.input);
    expect((await listed()).devices).toHaveLength(1);
    expect((await app.inject({ method: 'DELETE', url: `${API.devices}/${id}` })).json()).toMatchObject({ devices: [] });
    expect(JSON.parse(readFileSync(file, 'utf8')).vapid.publicKey).toBe(publicKey);
  });

  it('writes to the browser makers’ services alone, and keeps no device they refuse', async () => {
    const { file, sent, service, signUp, listed } = desk();
    const { input } = browser('phone');
    for (const endpoint of ['http://web.push.apple.com/a', 'https://push.apple.com.evil.example/a', 'https://127.0.0.1:8650/api/orders', 'https://evil@web.push.apple.com/a', 'https://web.push.apple.com:8443/a']) {
      expect((await signUp({ ...input, endpoint })).statusCode, endpoint).toBe(400);
    }
    expect((await signUp({ ...input, keys: { ...input.keys, auth: 'short' } })).statusCode).toBe(400);
    expect(sent).toEqual([]);
    expect(existsSync(file)).toBe(false);
    service.status = 403;
    expect((await signUp(input)).json().error).toBe('Notification not sent: the notification service answered 403');
    expect((await listed()).devices).toEqual([]);
  });

  it('tells each device what the pages are told, an order’s pieces added, the account named when it is not the real one', async () => {
    const { sent, signUp, follow } = desk();
    const [phone, mac] = [browser('phone'), browser('mac')];
    await signUp(phone.input);
    await signUp(mac.input, 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)');
    vi.useFakeTimers();
    sent.length = 0;
    const live = follow('live');
    live(STREAM_EVENT.quotes, []);
    live(STREAM_EVENT.fill, fill());
    live(STREAM_EVENT.fill, fill({ qty: 15, price: 117.4 }));
    live(STREAM_EVENT.fill, fill({ symbol: 'AAPL', role: 'entry', action: 'BUY', qty: 5, price: 187 }));
    expect(sent).toEqual([]);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(sent.map(({ url }) => url.split('/').at(-1))).toEqual(['phone', 'mac', 'phone', 'mac']);
    const first = phone.read(sent[0]!.body);
    expect(first).toMatchObject({ title: 'NVDA: stop filled', open: { page: 'trades', symbol: 'NVDA' } });
    // 25 at 117.20 and 15 at 117.40: 117.275 on average.
    expect(first.body.replace(/\s/g, ' ')).toBe('40 shares at $117.28.');
    expect(mac.read(sent[3]!.body).title).toBe('AAPL: entry filled');

    sent.length = 0;
    const sim = follow('sim');
    sim(STREAM_EVENT.alert, { key: 'margin-low', message: '**Low margin cushion**\n12%, under your minimum of 20%.', at: 1 });
    sim(STREAM_EVENT.note, { id: 1, kind: 'signal', body: `## NVDA\n${'x'.repeat(900)}`, writtenAt: 1, symbol: 'NVDA' });
    expect(phone.read(sent[0]!.body)).toMatchObject({ title: 'Low margin cushion (Simulation)', body: '12%, under your minimum of 20%.', open: { page: 'now' } });
    expect(phone.read(sent[2]!.body)).toMatchObject({ title: 'Hermes: Daily signal on NVDA', body: 'NVDA', open: { page: 'journal', note: { kind: 'signal', symbol: 'NVDA' } } });
  });

  it('sends the kinds the trader wants there alone, as he changes his mind', async () => {
    const { sent, signUp, follow } = desk();
    const phone = browser('phone');
    await signUp(phone.input);
    vi.useFakeTimers();
    sent.length = 0;
    const wanted = new Set<NoticeKind>(['dayLoss']);
    const push = follow('live', (kind) => wanted.has(kind));
    const events = () => {
      push(STREAM_EVENT.fill, fill());
      push(STREAM_EVENT.alert, { key: 'day-loss:1', message: '**Day loss reached**\n3%.', at: 1 });
      push(STREAM_EVENT.alert, { key: 'earnings:NVDA:2026-12-24', message: '**NVDA: earnings tomorrow**\n25 shares.', at: 1 });
      push(STREAM_EVENT.note, { id: 1, kind: 'signal', body: 'NVDA', writtenAt: 1, symbol: 'NVDA' });
      return vi.advanceTimersByTimeAsync(3_000);
    };
    await events();
    expect(sent.map(({ body }) => phone.read(body).title)).toEqual(['Day loss reached']);
    wanted.clear();
    wanted.add('fill').add('signal');
    sent.length = 0;
    await events();
    expect(sent.map(({ body }) => phone.read(body).title).sort()).toEqual(['Hermes: Daily signal on NVDA', 'NVDA: stop filled']);
  });

  it('tells of the margin cushion or of the day loss alone, as each is ticked for the phone', async () => {
    const { sent, signUp, follow } = desk();
    const phone = browser('phone');
    await signUp(phone.input);
    let pref: unknown;
    const push = follow('live', (kind) => wants(pref, 'phone', kind));
    const told = () => {
      sent.length = 0;
      push(STREAM_EVENT.alert, { key: 'margin-low', message: '**Low margin cushion**\n12%.', at: 1 });
      push(STREAM_EVENT.alert, { key: 'day-loss:1', message: '**Day loss reached**\n3%.', at: 1 });
      return sent.map(({ body }) => phone.read(body).title);
    };
    pref = { phone: ['account'], dayLoss: [] };
    expect(told()).toEqual(['Low margin cushion']);
    pref = { phone: [], dayLoss: ['phone'] };
    expect(told()).toEqual(['Day loss reached']);
    pref = { phone: ['account'] };
    expect(told()).toEqual(['Low margin cushion', 'Day loss reached']);
  });

  it('forgets a device its service no longer knows, and says any other failure to the log alone', async () => {
    const { service, warn, signUp, listed, follow } = desk();
    await signUp(browser('phone').input);
    const push = follow('live');
    const note = { id: 1, kind: 'weekly', body: 'Review.', writtenAt: 1, symbol: null };
    service.status = 500;
    push(STREAM_EVENT.note, note);
    await vi.waitFor(() => expect(warn).toHaveBeenCalledTimes(1));
    expect((await listed()).devices).toHaveLength(1);
    service.status = 410;
    push(STREAM_EVENT.note, note);
    await vi.waitFor(async () => expect((await listed()).devices).toEqual([]));
  });
});
