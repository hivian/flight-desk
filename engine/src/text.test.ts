import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { SINGULAR, t } from '../../shared/text.ts';

const ROOT = join(import.meta.dirname, '../..');
const sources = ['shared', 'engine/src', 'web/src'].flatMap((dir) =>
  readdirSync(join(ROOT, dir), { recursive: true, encoding: 'utf8' })
    .filter((file) => /\.tsx?$/.test(file) && !/\.test\.tsx?$/.test(file))
    .map((file) => ({ file: join(dir, file), text: readFileSync(join(ROOT, dir, file), 'utf8') })),
);

describe('the desk’s texts', () => {
  it('fills the names in, a number written the English way', () => {
    expect(t('{symbol} trades in lots of {lot} shares: the quantity must be a multiple.', { symbol: '7203', lot: 1_000 })).toBe('7203 trades in lots of 1,000 shares: the quantity must be a multiple.');
  });

  it('says one of a thing in the singular, every other count in the plural', () => {
    const [plural, singular] = Object.entries(SINGULAR)[0]!;
    const params = Object.fromEntries([...plural.matchAll(/\{(\w+)\}/g)].map(([, name]) => [name!, 'x']));
    const said = (text: string, count: number) => text.replace(/\{(\w+)\}/g, (_, name: string) => (name === 'count' ? String(count) : 'x'));
    expect(t(plural, { ...params, count: 1 })).toBe(said(singular, 1));
    expect(t(plural, { ...params, count: 0 })).toBe(said(plural, 0));
    expect(t(plural, { ...params, count: 2 })).toBe(said(plural, 2));
  });

  it('knows no singular of a text the desk no longer writes', () => {
    const all = sources.filter(({ file }) => file !== join('shared', 'text.ts')).map(({ text }) => text).join('\n').replaceAll("\\'", "'");
    expect(Object.keys(SINGULAR).filter((text) => !all.includes(text))).toEqual([]);
  });

  // The desk, its engine and Hermes' instructions are in English alone (24 Dec. 2026). Kept: the headers of two French
  // brokers' files, and what recognises a note or an analysis written before.
  it('is written in English alone', () => {
    const KEPT = /fortuneo|degiro|analysis-record\.ts/i;
    const french = sources.filter(({ file }) => !KEPT.test(file)).flatMap(({ file, text }) => text.split('\n').flatMap((line, i) => (/[«»]|[éèêàçùôîûœ]\w*\s/.test(line) ? [`${file}:${i + 1} ${line.trim().slice(0, 90)}`] : [])));
    expect(french).toEqual([]);
  });

  // IBKR's practice account is the demo account for the trader (1 Jan. 2027); `paper` stays the word of the code, the
  // journals, the developers' commands and the lab, off. Kept: « paper trading account », IBKR's own name for it, said
  // where the trader types the login IBKR gave under that name. Nor is the name put together from the account's `mode`, which says `paper`.
  it('calls IBKR’s practice account the demo account', () => {
    const read = (file: string) => ({ file, text: readFileSync(join(ROOT, file), 'utf8') });
    const prompts = readdirSync(join(ROOT, 'hermes/prompts'), { recursive: true, encoding: 'utf8' }).filter((file) => file.endsWith('.md')).map((file) => read(join('hermes/prompts', file)));
    const told = [...prompts, ...['README.md', 'docs/OPERATIONS.md', 'site/index.html', '.github/ISSUE_TEMPLATE/bug_report.yml'].map(read)];
    const LAB = /(^|\/)lab\/|shared\/lab\.ts|lab-tools\.ts|flight-desk-trader|\/testing\//;
    const COMMENT = /(^|\s)(\/\/|#) .*$|\/\*.*?\*\//g;
    const LOGGED = /\blog\(|ACCOUNT_LOG/;
    const PAPER = /\bPaper\b|\bpaper\b(\*\*)?(’s)?[,.;?]? [(a-z]|[a-z] (\*\*)?paper\b|[(>]paper[)<]|\{[\w.]+\} account\b(?!=)/;
    const code = [...sources, read('setup.sh')].map(({ file, text }) => ({ file, text: text.split('\n').map((line) => (LOGGED.test(line) ? '' : line.replace(COMMENT, ''))).join('\n') }));
    const words = told.map(({ file, text }) => ({ file, text: text.replace(/`[^`\n]*`/g, '') }));
    const paper = [...code, ...words]
      .filter(({ file }) => !LAB.test(file))
      .flatMap(({ file, text }) => text.split('\n').flatMap((line, i) => (PAPER.test(line.replace(/paper trading account/g, '')) ? [`${file}:${i + 1} ${line.trim().slice(0, 110)}`] : [])));
    expect(paper).toEqual([]);
  });
});
