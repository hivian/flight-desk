import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createDeskAuth } from './settings/desk-auth.ts';

// npm run set-password, as the trader runs it: the password on standard input, never on the command line.
const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));
const run = (input: string) => {
  const dir = mkdtempSync(join(tmpdir(), 'set-password-'));
  dirs.push(dir);
  const file = join(dir, 'desk-auth.json');
  const result = spawnSync(process.execPath, ['engine/src/set-password.ts'], { input, encoding: 'utf8', env: { ...process.env, DESK_AUTH_PATH: file } });
  return { ...result, file };
};

describe('set-password', () => {
  it('keeps the password typed, its trailing newline left out, and the desk opens with it', () => {
    const { status, stdout, file } = run('correct horse battery\n');
    expect(status).toBe(0);
    expect(stdout).toMatch(/Mot de passe du poste enregistré/);
    expect(createDeskAuth(file, Date.now).login('correct horse battery', '127.0.0.1').kind).toBe('ok');
  });

  it('refuses an empty password and writes nothing', () => {
    const { status, stderr, file } = run('\n');
    expect(status).toBe(1);
    expect(stderr).toMatch(/Mot de passe vide/);
    expect(existsSync(file)).toBe(false);
  });
});
