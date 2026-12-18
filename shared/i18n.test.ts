import { describe, expect, it } from 'vitest';
import { LEVEL_COPY, planIssueMessage, SIDE_COPY } from './copy.ts';
import { formatMoney } from './format.ts';
import { isLanguage, language, locale, msg, setLanguage, t, translated } from './i18n.ts';

describe('t', () => {
  it('fills the names in, numbers in the language, and picks the plural', () => {
    try {
      setLanguage('en');
      expect(t('Langue')).toBe('Language');
      expect(t('{count} action', { count: 1 })).toBe('1 share');
      expect(t('{count} action', { count: 1234 })).toBe('1,234 shares');
      setLanguage('fr');
      expect(t('{count} action', { count: 0 })).toBe('0 action');
      expect(t('{count} action', { count: 1234 })).toBe('1\u202f234 actions');
      // A text without English comes back as it is.
      expect(t('Texte sans anglais')).toBe('Texte sans anglais');
    } finally {
      setLanguage('fr');
    }
  });

  it('reads the shared tables, the sentences and the numbers in the language', () => {
    try {
      setLanguage('en');
      expect(LEVEL_COPY.target.label).toBe('Target');
      expect(SIDE_COPY.SHORT.verb).toBe('Sell short');
      expect(planIssueMessage('STOP_WRONG_SIDE', 'LONG')).toBe('The stop must be below the entry.');
      expect(formatMoney(1234.5, 'USD')).toBe('$1,235');
      setLanguage('fr');
      expect(LEVEL_COPY.target.label).toBe('Objectif');
      expect(formatMoney(1234.5, 'USD')).toBe('1\u202f235\u00a0$US');
    } finally {
      setLanguage('fr');
    }
  });
});

describe('t, at its edges', () => {
  it('keeps a name it is not given, writes a number in the language, and takes the plural of anything but a number', () => {
    try {
      expect(t('{symbol} est un indice', {})).toBe('{symbol} est un indice');
      expect(t('à {price}', { price: 1234.5 })).toBe('à 1 234,5');
      expect(t('{count} action', { count: 'deux' })).toBe('deux actions');
      setLanguage('en');
      expect(t('zz {price}', { price: 1234.5 })).toBe('zz 1,234.5');
      expect(t('{count} action', { count: 0 })).toBe('0 shares');
      expect(t('{count} action', { count: 'two' })).toBe('two shares');
    } finally {
      setLanguage('fr');
    }
  });

  it('knows its two languages and their locales', () => {
    expect(isLanguage('fr')).toBe(true);
    expect(isLanguage('en')).toBe(true);
    expect(isLanguage('de')).toBe(false);
    expect(isLanguage(1)).toBe(false);
    expect(isLanguage(undefined)).toBe(false);
    try {
      expect(language()).toBe('fr');
      expect(locale()).toBe('fr-FR');
      setLanguage('en');
      expect(language()).toBe('en');
      expect(locale()).toBe('en-US');
    } finally {
      setLanguage('fr');
    }
  });
});

describe('translated', () => {
  it('translates every string of a table, however deep, and leaves numbers and frozen objects as they are', () => {
    const frozen = Object.freeze({ label: msg('Objectif') });
    const table = translated({ level: { label: msg('Objectif'), depth: 2 }, frozen, list: [msg('Achat')] });
    try {
      setLanguage('en');
      expect(table.level.label).toBe('Target');
      expect(table.level.depth).toBe(2);
      expect(table.list[0]).toBe('Buy');
      // Frozen: given back as it is, untranslated.
      expect(table.frozen).toBe(frozen);
      expect(table.frozen.label).toBe('Objectif');
    } finally {
      setLanguage('fr');
    }
    expect(table.level.label).toBe('Objectif');
  });
});
