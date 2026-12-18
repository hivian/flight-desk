import type { PlanLevel, Side } from '../../shared/schemas.ts';
import type { ColorToken, Tokens } from './tokens.ts';

type LevelStyle = {
  color: ColorToken;
  onColor: ColorToken;
  width: number;
};

// A level's chip: its colour, its text on it.
export const levelTagColors = (level: PlanLevel, t: Tokens) => ({ fill: t[LEVEL_STYLE[level].color], ink: t[LEVEL_STYLE[level].onColor] });

export const LEVEL_STYLE: Record<PlanLevel, LevelStyle> = {
  target: { color: 'good', onColor: 'on-fill', width: 1.5 },
  entry: { color: 'set', onColor: 'on-set', width: 2 },
  stop: { color: 'critical', onColor: 'on-critical', width: 1.5 },
};

export const LEVELS_TOP_DOWN: Record<Side, readonly PlanLevel[]> = {
  LONG: ['target', 'entry', 'stop'],
  SHORT: ['stop', 'entry', 'target'],
};
