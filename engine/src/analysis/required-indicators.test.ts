import { describe, expect, it } from 'vitest';
import { requiredIndicatorsOf } from './required-indicators.ts';

const prefs = {
  templates: [
    { name: 'Elliott Wave', indicators: [{ name: 'EWO', params: [5, 35] }, { name: 'VOLB', params: [] }] },
    { name: 'Fonda', indicators: [{ name: 'PE' }, { name: 'PS', params: [] }] },
  ],
};

describe('required indicators', () => {
  it('finds the template named after the kind, Elliott by default, none without it', () => {
    expect(requiredIndicatorsOf(prefs)).toEqual([{ name: 'EWO', params: [5, 35] }, { name: 'VOLB' }]);
    expect(requiredIndicatorsOf(prefs, 'fundamental')).toEqual([{ name: 'PE' }, { name: 'PS' }]);
    expect(requiredIndicatorsOf({ templates: [{ name: 'Fondamentaux', indicators: [{ name: 'GM' }] }] }, 'fundamental')).toEqual([{ name: 'GM' }]);
    expect(requiredIndicatorsOf({ templates: [] }, 'fundamental')).toEqual([]);
  });
});
