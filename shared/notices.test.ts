import { describe, expect, it } from 'vitest';
import type { FillEvent } from './schemas.ts';
import { STREAM_EVENT } from './api.ts';
import { fillNotice, noticeOf, priceAlertNotice, wants } from './notices.ts';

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

describe('what a trader away from the desk is told', () => {
  it('names what happened, and what the desk opens on when it is touched', () => {
    const open = (event: string, data: unknown) => noticeOf(event, data)?.open;
    expect(open(STREAM_EVENT.alert, { key: 'day-loss:2026-12-22', message: '**Perte du jour atteinte**', at: 1 })).toEqual({ page: 'now' });
    expect(open(STREAM_EVENT.alert, { key: 'earnings:NVDA:2027-02-24', message: '**NVDA : résultats demain**', at: 1 })).toEqual({ page: 'chart', symbol: 'NVDA' });
    const analysis = { id: 'a1', symbol: 'NVDA', period: '1D', status: 'done', answer: '# NVDA\n**Haussier** au-dessus de 112.\n## Niveaux\n- 112' };
    expect(noticeOf(STREAM_EVENT.analysis, analysis)).toEqual({
      kind: 'analysis',
      title: 'Hermes a répondu sur NVDA',
      body: 'Haussier au-dessus de 112.',
      tag: 'analysis:a1',
      open: { page: 'hermes', analysis: { id: 'a1', symbol: 'NVDA', period: '1D' } },
    });
    expect(noticeOf(STREAM_EVENT.analysis, { ...analysis, status: 'failed', answer: 'Sans réponse.' })).toMatchObject({ title: 'Pas de réponse de Hermes sur NVDA', body: 'Sans réponse.' });
    // What the page follows without it being news.
    expect(noticeOf(STREAM_EVENT.analysis, { ...analysis, status: 'pending', answer: null })).toBeNull();
    for (const event of [STREAM_EVENT.quotes, STREAM_EVENT.account, STREAM_EVENT.drawings, STREAM_EVENT.voice]) expect(noticeOf(event, {})).toBeNull();
  });

  it('goes where the trader ticked its kind, as before the choice existed until he does', () => {
    // Never set, unreadable, or from when the analyses on Discord were the only choice.
    for (const pref of [undefined, null, { alertSound: false }, { phone: 'all' }, { analysisDiscord: false, analysisPhone: true }]) {
      expect([wants(pref, 'phone', 'analysis'), wants(pref, 'discord', 'signal'), wants(pref, 'discord', 'analysis'), wants(pref, 'mail', 'price')]).toEqual([true, true, false, true]);
    }
    expect(wants({ analysisDiscord: true }, 'discord', 'analysis')).toBe(true);
    expect(wants({ analysisDiscord: true, discord: ['price'] }, 'discord', 'analysis')).toBe(false);
    expect([wants({ phone: [] }, 'phone', 'account'), wants({ phone: [] }, 'discord', 'account')]).toEqual([false, true]);
  });
});
