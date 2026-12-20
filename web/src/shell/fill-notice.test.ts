import { describe, expect, it } from 'vitest';
import type { FillEvent } from '../../../shared/schemas.ts';
import { fillNotice, priceAlertNotice } from './fill-notice.ts';

const fill = (role: FillEvent['role'], action: FillEvent['action'] = 'BUY'): FillEvent => ({ at: 1, symbol: 'AIR', currency: 'EUR', action, qty: 40, price: 152.4, role });

describe('fill notice', () => {
  it('says what the fill did, a stop hit in red, the side alone when its role is unknown', () => {
    expect(fillNotice(fill('entry')).text.replace(/\s/g, ' ')).toBe('AIR : entrée exécutée, 40 actions à 152,40 €.');
    expect(fillNotice(fill('stop', 'SELL'))).toMatchObject({ tone: 'critical', text: expect.stringContaining('stop exécuté') });
    expect(fillNotice(fill('target', 'SELL'))).toMatchObject({ tone: 'good', text: expect.stringContaining('objectif atteint') });
    expect(fillNotice(fill(null, 'BUY')).text).toContain('achat exécuté');
    expect(fillNotice(fill(null, 'SELL')).text).toContain('vente exécutée');
  });

  it('says a price alert reached, in amber: its level, the quote that reached it and its note', () => {
    const alert = { id: 'a', symbol: 'AIR', currency: 'EUR', price: 150, direction: 'below', note: null, repeat: false, closeUnit: null, createdAt: 1, triggeredAt: 2, triggeredPrice: 149.95 } as const;
    expect(priceAlertNotice(alert)).toMatchObject({ tone: 'warning' });
    expect(priceAlertNotice(alert).text.replace(/\s/g, ' ')).toBe('AIR : alerte 150,00 € déclenchée à 149,95 €.');
    expect(priceAlertNotice({ ...alert, note: 'Support du mois' }).text).toMatch(/149,95\s€\. Support du mois$/);
    // Reached by a bar's close: the close and its unit.
    expect(priceAlertNotice({ ...alert, closeUnit: '1D' }).text.replace(/\s/g, ' ')).toBe('AIR : alerte 150,00 € déclenchée, clôture 1 jour à 149,95 €.');
  });
});
