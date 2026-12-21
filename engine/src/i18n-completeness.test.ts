import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { parseSync } from 'vite';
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

// Words the page writes the same in every language: names, tickers, and the terms traders say in English.
const SAME_EVERYWHERE = /^(?:Flight Desk|Hermes|Alpaca|IBKR|VIX|SPX|TWR|IRR|IV|RS|Alpha|News|Fibonacci|log|min)$/i;
const SHOWN_ATTRIBUTES = new Set(['title', 'aria-label', 'placeholder', 'label', 'alt']);
type Node = { type: string; start: number; [key: string]: unknown };

// The words a component writes outside t(): its text, the strings of its {…} and of the attributes the trader reads.
function untranslated(source: string, path: string): string[] {
  const found: string[] = [];
  const check = (node: Node, text: string) => {
    const words = text.replace(/[^\p{L}\s-]/gu, ' ').trim();
    if (/\p{L}{3}/u.test(words) && !SAME_EVERYWHERE.test(words) && !text.trim().startsWith('/')) found.push(`${path}:${source.slice(0, node.start).split('\n').length}: ${text.trim()}`);
  };
  // What an expression may show: both sides of a condition, the right of && and ??.
  const shown = (node: Node): void => {
    if (node.type === 'ConditionalExpression') return void [node.consequent, node.alternate].forEach((side) => shown(side as Node));
    if (node.type === 'LogicalExpression') return shown(node.right as Node);
    if (node.type === 'Literal' && typeof node.value === 'string') check(node, node.value);
    if (node.type === 'TemplateLiteral') check(node, (node.quasis as { value: { cooked: string } }[]).map((part) => part.value.cooked).join(' '));
  };
  const visit = (node: unknown, inAttribute = false): void => {
    if (Array.isArray(node)) return node.forEach((child) => visit(child, inAttribute));
    if (typeof node !== 'object' || node === null) return;
    const at = node as Node;
    if (at.type === 'JSXText') check(at, at.value as string);
    if (at.type === 'JSXExpressionContainer' && !inAttribute) shown(at.expression as Node);
    if (at.type === 'JSXAttribute') {
      const value = at.value as Node | null;
      if (value && SHOWN_ATTRIBUTES.has((at.name as { name: string }).name)) shown(value.type === 'JSXExpressionContainer' ? (value.expression as Node) : value);
    }
    for (const child of Object.values(at)) visit(child, at.type === 'JSXAttribute');
  };
  visit(parseSync(path, source).program);
  return found;
}

describe('i18n', () => {
  it('has every word of the page go through t()', () => {
    const page = [...files(join(ROOT, 'web/src'))].filter((path) => path.endsWith('.tsx'));
    expect(page.flatMap((path) => untranslated(readFileSync(path, 'utf8'), path.slice(ROOT.length + 1)))).toEqual([]);
  });

  it('has the English of every French text in the code, and no English left over', () => {
    const texts = frenchTexts();
    const missing = [...texts].filter(([text]) => !(text in EN)).map(([text, where]) => `${where}: ${text}`);
    expect(missing, 'French texts without English in shared/i18n-en.ts').toEqual([]);
    const extra = Object.keys(EN).filter((text) => !texts.has(text));
    expect(extra, 'English entries whose French text is no longer in the code').toEqual([]);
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
