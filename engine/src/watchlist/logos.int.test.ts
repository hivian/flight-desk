import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createLogoStore } from './logos.ts';

const SVG = '<svg xmlns="http://www.w3.org/2000/svg"/>';

describe('logos', () => {
  const dirs: string[] = [];
  const store = (answer: (url: string) => Response | null) => {
    const dir = mkdtempSync(join(tmpdir(), 'logos-'));
    dirs.push(dir);
    const asked: string[] = [];
    const logo = createLogoStore(dir, async (url) => {
      asked.push(url);
      return answer(url) ?? new Response('', { status: 404 });
    });
    return { dir, asked, logo };
  };
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  it('asks by the ticker and its exchange, then serves it from disk', async () => {
    const { asked, logo } = store((url) => (url.endsWith('/AIR.PA') ? new Response(SVG, { headers: { 'content-type': 'image/svg+xml' } }) : null));
    expect((await logo('AIR', 'SBF'))?.type).toBe('image/svg+xml');
    expect(await logo('AIR', 'SBF')).not.toBeNull();
    expect(asked).toEqual(['https://assets.parqet.com/logos/symbol/AIR.PA']);
  });

  it('falls back on the second source, and remembers a ticker none knows', async () => {
    const png = store((url) => (url.includes('financialmodelingprep') ? new Response('png', { headers: { 'content-type': 'image/png' } }) : null));
    expect((await png.logo('AAPL', 'NASDAQ'))?.type).toBe('image/png');
    const unknown = store(() => null);
    expect(await unknown.logo('ZZZQ', 'NYSE')).toBeNull();
    expect(await unknown.logo('ZZZQ', 'NYSE')).toBeNull();
    expect(unknown.asked).toHaveLength(2);
    expect(readdirSync(unknown.dir)).toEqual(['ZZZQ.none']);
  });

  it('never asks for what is not a ticker', async () => {
    const { asked, logo } = store(() => null);
    expect(await logo('../etc', 'NYSE')).toBeNull();
    expect(await logo('AAPL', 'x/y')).toBeNull();
    expect(asked).toEqual([]);
  });
});
