import { afterEach, describe, expect, it } from 'vitest';
import { API } from '../../../shared/api.ts';
import { IbkrDouble } from '../testing/ibkr-double.ts';
import { openDatabase } from '../db/database.ts';
import { createDesk } from '../desk.ts';
import { buildServer } from '../server.ts';
import { SIMULATED_NOW } from '../test-fixtures.ts';

const closers: (() => unknown)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0)) await close();
});

describe('preferences through the routes', () => {
  it('keeps a preference by key in the lists database, says when there is none, and refuses a stray key', async () => {
    const lists = openDatabase(':memory:');
    const desk = createDesk(openDatabase(':memory:'), new IbkrDouble({ now: () => SIMULATED_NOW, tickMs: 0 }), () => SIMULATED_NOW, { lists });
    const app = buildServer({ ...desk, allowedHosts: new Set(['localhost']), logger: false });
    closers.push(() => app.close());

    expect((await app.inject(`${API.prefs}/chart`)).statusCode).toBe(404);
    const chart = { period: '15m', templates: [{ id: 't1', name: 'Swing', favorite: true, indicators: [] }] };
    expect((await app.inject({ method: 'PUT', url: `${API.prefs}/chart`, payload: chart })).statusCode).toBe(204);
    expect((await app.inject(`${API.prefs}/chart`)).json()).toEqual(chart);
    // Replaced whole, read from the lists database directly too.
    expect((await app.inject({ method: 'PUT', url: `${API.prefs}/chart`, payload: { period: '1D' } })).statusCode).toBe(204);
    expect((await app.inject(`${API.prefs}/chart`)).json()).toEqual({ period: '1D' });
    expect(lists.prepare('SELECT key FROM desk_pref').all()).toEqual([{ key: 'chart' }]);
    expect((await app.inject(`${API.prefs}/Not%20A%20Key`)).statusCode).toBe(400);
    expect((await app.inject({ method: 'PUT', url: `${API.prefs}/screens`, payload: [] })).statusCode).toBe(204);
    expect((await app.inject(`${API.prefs}/screens`)).json()).toEqual([]);
  });

  it('tags each copy, refuses a write over a copy another page replaced, and tags the write', async () => {
    let at = SIMULATED_NOW;
    const desk = createDesk(openDatabase(':memory:'), new IbkrDouble({ now: () => SIMULATED_NOW, tickMs: 0 }), () => at, { lists: openDatabase(':memory:') });
    const app = buildServer({ ...desk, allowedHosts: new Set(['localhost']), logger: false });
    closers.push(() => app.close());
    const first = await app.inject({ method: 'PUT', url: `${API.prefs}/screens`, payload: [1] });
    expect(first.statusCode).toBe(204);
    const tag = first.headers.etag as string;
    expect((await app.inject(`${API.prefs}/screens`)).headers.etag).toBe(tag);
    at += 1000;
    // Over the copy read: taken, with a new tag; over a stale one: refused, the copy kept.
    const second = await app.inject({ method: 'PUT', url: `${API.prefs}/screens`, payload: [2], headers: { 'if-match': tag } });
    expect(second.statusCode).toBe(204);
    expect(second.headers.etag).not.toBe(tag);
    expect((await app.inject({ method: 'PUT', url: `${API.prefs}/screens`, payload: [3], headers: { 'if-match': tag } })).statusCode).toBe(409);
    expect((await app.inject(`${API.prefs}/screens`)).json()).toEqual([2]);
    // The tag a compressing proxy marked weak is the same tag.
    const weak = `W/${second.headers.etag as string}`;
    expect((await app.inject({ method: 'PUT', url: `${API.prefs}/screens`, payload: [5], headers: { 'if-match': weak } })).statusCode).toBe(204);
    // Without a tag (a first write, an older page): taken as before.
    expect((await app.inject({ method: 'PUT', url: `${API.prefs}/screens`, payload: [4] })).statusCode).toBe(204);
  });

  it('keeps the day loss as chosen when a page opened before it had its line writes, but where that page changes the shared line', async () => {
    const desk = createDesk(openDatabase(':memory:'), new IbkrDouble({ now: () => SIMULATED_NOW, tickMs: 0 }), () => SIMULATED_NOW, { lists: openDatabase(':memory:') });
    const app = buildServer({ ...desk, allowedHosts: new Set(['localhost']), logger: false });
    closers.push(() => app.close());
    const written = async (payload: object) => {
      expect((await app.inject({ method: 'PUT', url: `${API.prefs}/notifications`, payload })).statusCode).toBe(204);
      return (await app.inject(`${API.prefs}/notifications`)).json();
    };
    const lists = { alertSound: true, phone: ['fill'], webhook: ['account'], mail: ['account'] };
    // The day loss alone on the phone, the margin cushion alone on the webhook, both by mail.
    await written({ ...lists, dayLoss: ['phone', 'mail'] });
    // Back to the front, that page writes what it could read of it.
    expect(await written(lists)).toEqual({ ...lists, dayLoss: ['phone', 'mail'] });
    // The shared line unticked by mail there, ticked on the phone, another line with it: both alerts follow.
    const changed = { ...lists, phone: ['fill', 'account', 'price'], mail: [] };
    expect(await written(changed)).toEqual({ ...changed, dayLoss: ['phone'] });
    // A page of today says it all: taken as it is.
    expect(await written({ ...lists, dayLoss: [] })).toEqual({ ...lists, dayLoss: [] });
  });
});
