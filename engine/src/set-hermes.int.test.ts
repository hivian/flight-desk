import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { openDatabase } from './db/database.ts';
import { createHermesSettings } from './settings/hermes-settings.ts';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('set-hermes', () => {
  it('writes the MCP endpoint, the token and the routes into every account database, keeping a secret not given', () => {
    const dir = mkdtempSync(join(tmpdir(), 'set-hermes-'));
    dirs.push(dir);
    const env = { ...process.env, DESK_DB_PATH: join(dir, 'demo.db'), DESK_LIVE_DB_PATH: join(dir, 'live.db'), DESK_SIM_DB_PATH: join(dir, 'sim.db'), DESK_LISTS_PATH: join(dir, 'lists.db') };
    const run = (input: string, ...args: string[]) =>
      execFileSync(process.execPath, ['--experimental-strip-types', 'engine/src/set-hermes.ts', ...args], { env, input, cwd: join(import.meta.dirname, '../..'), stdio: ['pipe', 'pipe', 'pipe'] }).toString();
    const out = run('a-token', '--mcp-host', '172.30.0.1', '--analyses', 'http://127.0.0.1:8645/p/analyst/webhooks/flight-desk-analyst', 'analysis-secret', '--reviews', 'http://127.0.0.1:8645/webhooks/flight-desk-coach', 'review-secret');
    expect(out).toContain('token set');
    // The Simulation's journal is the one beside DESK_SIM_DB_PATH, `-alpaca` added: the file itself is no longer opened.
    expect(existsSync(join(dir, 'sim.db'))).toBe(false);
    for (const name of ['demo', 'live', 'sim-alpaca']) {
      const hermes = createHermesSettings(openDatabase(join(dir, `${name}.db`)), Date.now);
      const stored = hermes.current();
      expect(stored.mcp).toMatchObject({ enabled: true, host: '172.30.0.1', port: 8652 });
      expect(hermes.tokenMatches('a-token')).toBe(true);
      expect(stored.analyses).toEqual({ enabled: true, url: 'http://127.0.0.1:8645/p/analyst/webhooks/flight-desk-analyst', secret: 'analysis-secret' });
      expect(stored.reviews.secret).toBe('review-secret');
      expect(stored.trader.enabled).toBe(false);
    }
    // Run again without the analyses' secret and without a token: the secret stays, the token too.
    run('', '--mcp-host', '172.30.0.1', '--analyses', 'http://127.0.0.1:8645/p/analyst/webhooks/flight-desk-analyst');
    const hermes = createHermesSettings(openDatabase(join(dir, 'live.db')), Date.now);
    expect(hermes.current().analyses.secret).toBe('analysis-secret');
    expect(hermes.tokenMatches('a-token')).toBe(true);
    expect(() => run('', '--nope')).toThrow();
  });
});
