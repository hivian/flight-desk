import { createHash, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import { HOUR_MS, MINUTE_MS } from '../../../shared/time.ts';

// The desk's one account: the trader's first name and the password, set from the machine's terminal or, on a desk that
// has none yet, created in the browser by the first to open it within its window (setup). Only a scrypt hash is kept,
// in a file of its own readable by its owner alone. The sessions outlive a restart of the
// engine in a file beside it, as SHA-256 digests of their tokens: reading it opens none.

export const SESSION_COOKIE = 'desk_session';
// A session ends after this long unused: one in use is renewed past half its life, so it never ends mid-work.
export const SESSION_MS = 12 * HOUR_MS;
const RENEW_AFTER_MS = SESSION_MS / 2;
// Five wrong passwords from one address, then a minute without any try from it: someone guessing from the network
// does not lock the trader out.
const LOCKOUT = { failures: 5, ms: MINUTE_MS };
const KEY_LENGTH = 64;
const SALT_BYTES = 16;
const TOKEN_BYTES = 32;
const OWNER_ONLY = 0o600;

const Stored = z.object({ salt: z.string(), hash: z.string(), name: z.string().optional() });
// The account's password: long enough not to be guessed from the network, short enough to type.
const Sessions = z.record(z.string(), z.number());
const sessionsFileOf = (file: string) => join(dirname(file), 'desk-sessions.json');
const digest = (token: string) => createHash('sha256').update(token).digest('hex');
const derive = (password: string, salt: Buffer) => scryptSync(password, salt, KEY_LENGTH);

// The name kept when none is given: a password changed from the terminal leaves the trader's name as it was.
export function setDeskPassword(file: string, password: string, name?: string): void {
  if (password.length === 0) throw new Error('Empty password.');
  const kept = name ?? readName(file);
  const salt = randomBytes(SALT_BYTES);
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  writeFileSync(file, JSON.stringify({ salt: salt.toString('base64'), hash: derive(password, salt).toString('base64'), ...(kept ? { name: kept } : {}) }), { mode: OWNER_ONLY });
  chmodSync(file, OWNER_ONLY);
  // A new password closes the sessions opened with the old one, from the engine's next start.
  rmSync(sessionsFileOf(file), { force: true });
}

function readName(file: string): string | undefined {
  try {
    return Stored.parse(JSON.parse(readFileSync(file, 'utf8'))).name;
  } catch {
    return undefined;
  }
}

type LoginResult = { kind: 'ok'; token: string } | { kind: 'wrong' } | { kind: 'locked'; retryInMs: number };

export function createDeskAuth(file: string, now: () => number) {
  const sessionsFile = sessionsFileOf(file);
  // An unreadable file opens no session: the trader logs in again.
  const kept = (): [string, number][] => {
    try {
      return existsSync(sessionsFile) ? Object.entries(Sessions.parse(JSON.parse(readFileSync(sessionsFile, 'utf8')))).filter(([, expires]) => expires > now()) : [];
    } catch {
      return [];
    }
  };
  const sessions = new Map<string, number>(kept());
  // Written whole then moved in place: a crash halfway leaves the previous file.
  const save = () => {
    const temporary = `${sessionsFile}.tmp`;
    writeFileSync(temporary, JSON.stringify(Object.fromEntries(sessions)), { mode: OWNER_ONLY });
    chmodSync(temporary, OWNER_ONLY);
    renameSync(temporary, sessionsFile);
  };
  const tries = new Map<string, { failures: number; lockedUntil: number }>();
  const stored = () => (existsSync(file) ? Stored.parse(JSON.parse(readFileSync(file, 'utf8'))) : null);

  const open = (at: number) => {
    const token = randomBytes(TOKEN_BYTES).toString('base64url');
    for (const [key, expires] of sessions) if (expires <= at) sessions.delete(key);
    sessions.set(digest(token), at + SESSION_MS);
    save();
    return token;
  };

  return {
    // Read at each request: a password set while the engine runs takes effect at once.
    required: () => existsSync(file),
    name: () => stored()?.name ?? null,
    // The account created from the browser, signed in at once; refused once one exists (the terminal changes it).
    create(name: string, password: string): { kind: 'ok'; token: string } | { kind: 'exists' } {
      if (existsSync(file)) return { kind: 'exists' };
      setDeskPassword(file, password, name);
      return { kind: 'ok', token: open(now()) };
    },
    rename(name: string): void {
      writeFileSync(file, JSON.stringify({ ...stored(), name }), { mode: OWNER_ONLY });
    },
    // A new password closes every session but the one given back, for the page that changed it.
    replace(name: string, password: string): string {
      setDeskPassword(file, password, name);
      sessions.clear();
      return open(now());
    },
    login(password: string, from: string): LoginResult {
      const at = now();
      const lockedUntil = tries.get(from)?.lockedUntil ?? 0;
      if (at < lockedUntil) return { kind: 'locked', retryInMs: lockedUntil - at };
      const saved = stored();
      const expected = saved && Buffer.from(saved.hash, 'base64');
      const given = saved && derive(password, Buffer.from(saved.salt, 'base64'));
      if (!expected || !given || !timingSafeEqual(expected, given)) {
        const failures = (tries.get(from)?.failures ?? 0) + 1;
        tries.set(from, failures >= LOCKOUT.failures ? { failures: 0, lockedUntil: at + LOCKOUT.ms } : { failures, lockedUntil: 0 });
        return { kind: 'wrong' };
      }
      tries.delete(from);
      return { kind: 'ok', token: open(at) };
    },
    valid(token: string | undefined): boolean {
      if (!token) return false;
      const key = digest(token);
      const expires = sessions.get(key);
      if (expires === undefined) return false;
      if (expires > now()) return true;
      sessions.delete(key);
      save();
      return false;
    },
    // A valid session past half its life starts a new one: true when renewed, for the page to get a new cookie.
    renew(token: string): boolean {
      const key = digest(token);
      const expires = sessions.get(key);
      if (expires === undefined || expires - now() > SESSION_MS - RENEW_AFTER_MS) return false;
      sessions.set(key, now() + SESSION_MS);
      save();
      return true;
    },
    logout(token: string | undefined): void {
      if (token && sessions.delete(digest(token))) save();
    },
  };
}
export type DeskAuth = ReturnType<typeof createDeskAuth>;

export function cookieValue(header: string | undefined, name: string): string | undefined {
  for (const part of header?.split(';') ?? []) {
    const [key, ...value] = part.trim().split('=');
    if (key === name) return value.join('=');
  }
  return undefined;
}
