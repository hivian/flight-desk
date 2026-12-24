import { mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { API } from '../../../shared/api.ts';
import { IbkrDouble } from '../testing/ibkr-double.ts';
import { openDatabase } from '../db/database.ts';
import { createDesk } from '../desk.ts';
import { buildServer } from '../server.ts';
import { SIMULATED_NOW } from '../test-fixtures.ts';
import { cookieValue, createDeskAuth, SESSION_COOKIE, SESSION_MS, setDeskPassword } from './desk-auth.ts';

const PASSWORD = 'correct horse battery';
const fileIn = () => join(mkdtempSync(join(tmpdir(), 'desk-auth-')), 'nested', 'desk-auth.json');

describe('desk password', () => {
  it('keeps a hash its owner alone can read, and refuses an empty password', () => {
    const file = fileIn();
    expect(() => setDeskPassword(file, '')).toThrow(/Empty password/);
    setDeskPassword(file, PASSWORD);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(readFileSync(file, 'utf8')).not.toContain(PASSWORD);
  });

  it('opens a session for the right password, which expires, and locks a minute after five wrong ones', () => {
    const file = fileIn();
    setDeskPassword(file, PASSWORD);
    let at = 0;
    const auth = createDeskAuth(file, () => at);
    const opened = auth.login(PASSWORD, TRADER);
    expect(opened.kind).toBe('ok');
    const token = opened.kind === 'ok' ? opened.token : '';
    expect(auth.valid(token)).toBe(true);
    // In use, it is renewed past half its life, and lasts beyond the first twelve hours.
    expect(auth.renew(token)).toBe(false);
    at += SESSION_MS * 0.6;
    expect(auth.renew(token)).toBe(true);
    at += SESSION_MS * 0.6;
    expect(auth.valid(token)).toBe(true);
    // Unused for longer than a session lasts, it ends.
    at += SESSION_MS + 1;
    expect(auth.valid(token)).toBe(false);
    expect(auth.renew(token)).toBe(false);

    for (let i = 0; i < 5; i++) expect(auth.login('wrong', GUESSER).kind).toBe('wrong');
    expect(auth.login(PASSWORD, GUESSER)).toMatchObject({ kind: 'locked' });
    // Someone guessing elsewhere on the network does not lock the trader out.
    expect(auth.login(PASSWORD, TRADER).kind).toBe('ok');
    at += 60_001;
    expect(auth.login(PASSWORD, GUESSER).kind).toBe('ok');
  });

  it('keeps a session across a restart of the engine, as a digest only, until logout or a new password', () => {
    const file = fileIn();
    setDeskPassword(file, PASSWORD);
    const opened = createDeskAuth(file, () => 0).login(PASSWORD, TRADER);
    const token = opened.kind === 'ok' ? opened.token : '';
    const sessions = join(dirname(file), 'desk-sessions.json');
    expect(statSync(sessions).mode & 0o777).toBe(0o600);
    expect(readFileSync(sessions, 'utf8')).not.toContain(token);

    // The engine started again: the same session holds, until it expires.
    expect(createDeskAuth(file, () => 1).valid(token)).toBe(true);
    expect(createDeskAuth(file, () => SESSION_MS + 1).valid(token)).toBe(false);

    const again = createDeskAuth(file, () => 0);
    const second = again.login(PASSWORD, TRADER);
    const secondToken = second.kind === 'ok' ? second.token : '';
    again.logout(secondToken);
    expect(createDeskAuth(file, () => 1).valid(secondToken)).toBe(false);

    const third = createDeskAuth(file, () => 0).login(PASSWORD, TRADER);
    setDeskPassword(file, 'another password');
    expect(createDeskAuth(file, () => 1).valid(third.kind === 'ok' ? third.token : '')).toBe(false);
  });

  it('opens no session from a sessions file it cannot read', () => {
    const file = fileIn();
    setDeskPassword(file, PASSWORD);
    writeFileSync(join(dirname(file), 'desk-sessions.json'), '{not json');
    const auth = createDeskAuth(file, () => 0);
    expect(auth.valid('anything')).toBe(false);
    expect(auth.login(PASSWORD, TRADER).kind).toBe('ok');
  });
});

const TRADER = '127.0.0.1';
const GUESSER = '192.168.1.50';

describe('the API behind the password', () => {
  // The desk at SIMULATED_NOW, without its account until the first page creates it.
  const serve = (file: string) =>
    buildServer({
      ...createDesk(openDatabase(':memory:'), new IbkrDouble({ now: () => SIMULATED_NOW, tickMs: 0 }), () => SIMULATED_NOW),
      auth: createDeskAuth(file, Date.now),
      allowedHosts: new Set(['localhost']),
      logger: false,
    });
  const create = (app: ReturnType<typeof serve>, payload: object) => app.inject({ method: 'POST', url: API.setup, payload });
  const cookieOf = (answer: { headers: Record<string, unknown> }) => `${SESSION_COOKIE}=${cookieValue(String(answer.headers['set-cookie']).split(';')[0], SESSION_COOKIE)}`;

  it('stays shut until its account exists, which the first page creates and is signed in to, named', async () => {
    const file = fileIn();
    const app = serve(file);
    expect((await app.inject(API.instruments)).statusCode).toBe(401);
    expect((await app.inject(API.session)).json()).toEqual({ required: true, authenticated: false, setup: true });

    expect((await create(app, { name: 'Ada', password: 'short' })).json()).toEqual({ error: 'At least 8 characters.' });
    expect((await create(app, { name: ' ', password: PASSWORD })).json()).toEqual({ error: 'Your first name?' });
    const created = await create(app, { name: '  Ada ', password: PASSWORD });
    expect(created.statusCode).toBe(204);
    const cookie = cookieOf(created);
    expect((await app.inject({ url: API.session, headers: { cookie } })).json()).toMatchObject({ required: true, authenticated: true, name: 'Ada' });
    expect((await app.inject({ url: API.instruments, headers: { cookie } })).statusCode).toBe(200);
    // Owner only, and the password kept as a hash alone.
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(readFileSync(file, 'utf8')).not.toContain(PASSWORD);

    // Created once: a second page, or a stranger later, signs in or nothing.
    expect((await create(app, { name: 'Eve', password: 'another password' })).statusCode).toBe(409);
    expect((await app.inject(API.session)).json()).toEqual({ required: true, authenticated: false });
    await app.close();
  });

  it('corrects the account once signed in: its name, its password for who knows the current one', async () => {
    const file = fileIn();
    const app = serve(file);
    const cookie = cookieOf(await create(app, { name: 'Ada', password: PASSWORD }));
    const change = (payload: object, headers = {}) => app.inject({ method: 'PUT', url: API.deskAccount, payload, headers });
    const loginWith = async (password: string) => (await app.inject({ method: 'POST', url: API.session, payload: { password } })).statusCode;
    expect((await change({ name: 'Eve' })).statusCode).toBe(401);
    expect((await change({ name: ' ' }, { cookie })).json()).toEqual({ error: 'Your first name?' });
    expect((await change({ name: 'Grace' }, { cookie })).statusCode).toBe(204);
    expect((await app.inject({ url: API.session, headers: { cookie } })).json()).toMatchObject({ authenticated: true, name: 'Grace' });
    expect(await loginWith(PASSWORD)).toBe(204);
    expect(statSync(file).mode & 0o777).toBe(0o600);

    expect((await change({ name: 'Grace', password: 'another password' }, { cookie })).json()).toEqual({ error: 'Wrong current password.' });
    expect((await change({ name: 'Grace', password: 'short', current: PASSWORD }, { cookie })).json()).toEqual({ error: 'At least 8 characters.' });
    expect(await loginWith(PASSWORD)).toBe(204);
    const changed = await change({ name: 'Grace', password: 'another password', current: PASSWORD }, { cookie });
    expect(changed.statusCode).toBe(204);
    // The other browsers are signed out, the page that changed it goes on.
    expect((await app.inject({ url: API.instruments, headers: { cookie } })).statusCode).toBe(401);
    expect((await app.inject({ url: API.instruments, headers: { cookie: cookieOf(changed) } })).statusCode).toBe(200);
    expect([await loginWith(PASSWORD), await loginWith('another password')]).toEqual([401, 204]);
    await app.close();
  });

  it('keeps the name when the password changes from the terminal, and asks for a session on every route but its own', async () => {
    const file = fileIn();
    const app = serve(file);
    await create(app, { name: 'Ada', password: PASSWORD });
    setDeskPassword(file, 'new password');
    expect(createDeskAuth(file, Date.now).name()).toBe('Ada');
    expect((await app.inject(API.instruments)).statusCode).toBe(401);
    expect((await app.inject({ method: 'POST', url: API.orders, payload: {} })).statusCode).toBe(401);
    expect((await app.inject({ method: 'POST', url: API.session, payload: { password: 'wrong' } })).statusCode).toBe(401);
    const login = await app.inject({ method: 'POST', url: API.session, payload: { password: 'new password' } });
    expect(login.statusCode).toBe(204);
    expect(String(login.headers['set-cookie'])).toMatch(/HttpOnly; SameSite=Strict/);
    const cookie = cookieOf(login);
    const opened = await app.inject({ url: API.instruments, headers: { cookie } });
    expect(opened.statusCode).toBe(200);
    expect(opened.headers['x-frame-options']).toBe('DENY');
    expect(opened.headers['content-security-policy']).toContain("frame-ancestors 'none'");

    await app.inject({ method: 'DELETE', url: API.session, headers: { cookie } });
    expect((await app.inject({ url: API.instruments, headers: { cookie } })).statusCode).toBe(401);
    await app.close();
  });
});
