import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { EN } from '../../shared/i18n-en.ts';

const ROOT = join(import.meta.dirname, '..', '..');
const SOURCES = ['shared', 'web/src', 'engine/src'];
// t('…'), t("…"), t(`…`) without a ${}, msg(…) and i18n(…) (t aliased where a `t` holds the theme's tokens) the same way: the
// French text is the key.
const CALL = /\b(?:t|msg|i18n)\(\s*(?:'((?:\\.|[^'\\])*)'|"((?:\\.|[^"\\])*)"|`((?:\\.|[^`\\$])*)`)/g;

function* files(dir: string): Generator<string> {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) yield* files(path);
    else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) && !/\.e2e\./.test(name)) yield path;
  }
}

// Every French text the code gives t() or msg(), with where it is.
function frenchTexts(): Map<string, string> {
  const texts = new Map<string, string>();
  for (const dir of SOURCES) {
    for (const path of files(join(ROOT, dir))) {
      const source = readFileSync(path, 'utf8');
      for (const match of source.matchAll(CALL)) {
        const text = (match[1] ?? match[2] ?? match[3] ?? '').replace(/\\(.)/g, '$1');
        if (!texts.has(text)) texts.set(text, path.slice(ROOT.length + 1));
      }
    }
  }
  return texts;
}

describe('i18n', () => {
  it('has the English of every French text in the code, and no English left over', () => {
    const texts = frenchTexts();
    const missing = [...texts].filter(([text]) => !(text in EN)).map(([text, where]) => `${where}: ${text}`);
    expect(missing, 'French texts without English in shared/i18n-en.ts').toEqual([]);
    const extra = Object.keys(EN).filter((text) => !texts.has(text));
    expect(extra, 'English entries whose French text is no longer in the code').toEqual([]);
  });

  it('leaves no French text written straight into a label, a title or a placeholder of the page', () => {
    // label="Risque" reads French on an English desk: the text goes through t() like any other.
    const ATTRIBUTE = /\b(?:label|title|aria-label|placeholder|alt)="([^"{]*[a-zéèàùç]{3,}[^"]*)"/g;
    const raw = [...files(join(ROOT, 'web/src'))].flatMap((path) =>
      [...readFileSync(path, 'utf8').matchAll(ATTRIBUTE)].filter((m) => !/^(Flight Desk|[a-z-]+)$/.test(m[1]!)).map((m) => `${path.slice(ROOT.length + 1)}: ${m[0]}`),
    );
    expect(raw).toEqual([]);
  });

  it('keeps every placeholder of a text in its English', () => {
    const wrong = Object.entries(EN).flatMap(([text, entry]) => {
      const names = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join();
      const forms = typeof entry === 'string' ? [entry] : Object.values(entry);
      return forms.every((f) => names(f) === names(text) || (names(text) === '' && names(f) === 'count')) ? [] : [text];
    });
    expect(wrong).toEqual([]);
  });
});
