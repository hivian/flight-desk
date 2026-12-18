import { describe, expect, it } from 'vitest';
import { loginKeys, MODIFIERS_UP } from './GatewayScreen.tsx';

const CONTROL = 0xffe3;
const SHIFT = 0xffe1;

describe('loginKeys', () => {
  it('types the username over the field, Tab, the password the same way, then Enter, capitals with Shift', () => {
    const keys = loginKeys('ab', 'X1');
    const selectAll = [
      [CONTROL, 'ControlLeft', true],
      [0x61, 'KeyA'],
      [CONTROL, 'ControlLeft', false],
    ];
    expect(keys).toEqual([
      ...selectAll,
      [0x61, null],
      [0x62, null],
      [0xff09, 'Tab'],
      ...selectAll,
      [SHIFT, 'ShiftLeft', true],
      [0x58, null],
      [SHIFT, 'ShiftLeft', false],
      [0x31, null],
      [0xff0d, 'Enter'],
    ]);
  });
});

describe('MODIFIERS_UP', () => {
  it('releases Alt, what noVNC sends for the left Cmd of a Mac, before a paste is typed', () => {
    expect(MODIFIERS_UP).toContainEqual([0xffe9, 'AltLeft', false]);
  });
});
