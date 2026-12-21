import { afterEach, describe, expect, it } from 'vitest';
import { API } from '../../../shared/api.ts';
import { language, setLanguage } from '../../../shared/i18n.ts';
import { FakeGateway } from '../testing/fake-gateway.ts';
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
    const desk = createDesk(openDatabase(':memory:'), new FakeGateway({ now: () => SIMULATED_NOW, tickMs: 0 }), () => SIMULATED_NOW, { lists });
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
    const desk = createDesk(openDatabase(':memory:'), new FakeGateway({ now: () => SIMULATED_NOW, tickMs: 0 }), () => at, { lists: openDatabase(':memory:') });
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

  it('switches the engine to the language kept as a preference, and refuses an unknown one', async () => {
    const desk = createDesk(openDatabase(':memory:'), new FakeGateway({ now: () => SIMULATED_NOW, tickMs: 0 }), () => SIMULATED_NOW, { lists: openDatabase(':memory:') });
    const app = buildServer({ ...desk, allowedHosts: new Set(['localhost']), logger: false });
    closers.push(() => app.close());
    closers.push(() => setLanguage('fr'));

    expect((await app.inject(`${API.prefs}/chart`)).json()).toEqual({ error: 'Aucune préférence sous ce nom.' });
    expect((await app.inject({ method: 'PUT', url: `${API.prefs}/language`, headers: { 'content-type': 'application/json' }, payload: '"de"' })).statusCode).toBe(400);
    expect(language()).toBe('fr');
    expect((await app.inject({ method: 'PUT', url: `${API.prefs}/language`, headers: { 'content-type': 'application/json' }, payload: '"en"' })).statusCode).toBe(204);
    expect(language()).toBe('en');
    expect((await app.inject(`${API.prefs}/chart`)).json()).toEqual({ error: 'No preference under this name.' });
    expect((await app.inject(`${API.prefs}/language`)).json()).toBe('en');
  });
});
