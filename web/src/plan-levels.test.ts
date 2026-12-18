import { describe, expect, it } from 'vitest';
import type { Tokens } from './tokens.ts';
import { LEVEL_STYLE, LEVELS_TOP_DOWN, levelTagColors } from './plan-levels.ts';

describe('plan levels', () => {
  it('stacks a long with its target on top and a short with its stop on top, the entry always between', () => {
    expect(LEVELS_TOP_DOWN.LONG).toEqual(['target', 'entry', 'stop']);
    expect(LEVELS_TOP_DOWN.SHORT).toEqual(['stop', 'entry', 'target']);
  });

  it('colours each level by its role, its tag inked to be read on its fill, the entry drawn thicker', () => {
    const tokens = new Proxy({}, { get: (_t, name) => `#${String(name)}` }) as Tokens;
    expect(levelTagColors('stop', tokens)).toEqual({ fill: '#critical', ink: '#on-critical' });
    expect(levelTagColors('target', tokens)).toEqual({ fill: '#good', ink: '#on-fill' });
    expect(levelTagColors('entry', tokens)).toEqual({ fill: '#set', ink: '#on-set' });
    expect(LEVEL_STYLE.entry.width).toBeGreaterThan(LEVEL_STYLE.stop.width);
  });
});
