import { describe, expect, it } from 'vitest';
import { decodeStatement } from './fortuneo-files.ts';

describe('decodeStatement', () => {
  it('reads UTF-8 as such, and the bank’s Windows-1252 otherwise', () => {
    const text = "libellé;Opération;Prix d'éxé";
    expect(decodeStatement(new TextEncoder().encode(text).buffer as ArrayBuffer)).toBe(text);
    // The same text as Fortuneo writes it: each accented letter one byte.
    const windows = Uint8Array.from(text, (ch) => ch.charCodeAt(0));
    expect(decodeStatement(windows.buffer as ArrayBuffer)).toBe(text);
  });
});
