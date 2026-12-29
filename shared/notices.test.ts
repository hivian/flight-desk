import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { NotificationPrefs, type FillEvent, type NoticeKind, type NoticePlace } from './schemas.ts';
import { STREAM_EVENT } from './api.ts';
import { alertKind, fillNotice, noticeOf, priceAlertNotice, wants } from './notices.ts';

const fill = (role: FillEvent['role'], action: FillEvent['action'] = 'BUY'): FillEvent => ({ at: 1, symbol: 'AIR', currency: 'EUR', action, qty: 40, price: 152.4, role });

describe('fill notice', () => {
  it('says what the fill did, a stop hit in red, the side alone when its role is unknown', () => {
    expect(fillNotice(fill('entry')).text.replace(/\s/g, ' ')).toBe('AIR: entry filled, 40 shares at €152.40.');
    expect(fillNotice(fill('stop', 'SELL'))).toMatchObject({ tone: 'critical', text: expect.stringContaining('stop filled') });
    expect(fillNotice(fill('target', 'SELL'))).toMatchObject({ tone: 'good', text: expect.stringContaining('target reached') });
    expect(fillNotice(fill(null, 'BUY')).text).toContain('buy filled');
    expect(fillNotice(fill(null, 'SELL')).text).toContain('sale filled');
  });

  it('says a price alert reached, in amber: its level, the quote that reached it and its note', () => {
    const alert = { id: 'a', symbol: 'AIR', currency: 'EUR', price: 150, direction: 'below', note: null, repeat: false, closeUnit: null, createdAt: 1, triggeredAt: 2, triggeredPrice: 149.95 } as const;
    expect(priceAlertNotice(alert)).toMatchObject({ tone: 'warning' });
    expect(priceAlertNotice(alert).text.replace(/\s/g, ' ')).toBe('AIR: alert €150.00 triggered at €149.95.');
    expect(priceAlertNotice({ ...alert, note: 'Support of the month' }).text).toMatch(/€149\.95\. Support of the month$/);
    // Reached by a bar's close: the close and its unit.
    expect(priceAlertNotice({ ...alert, closeUnit: '1D' }).text.replace(/\s/g, ' ')).toBe('AIR: alert €150.00 triggered, 1 day close at €149.95.');
  });
});

describe('what a trader away from the desk is told', () => {
  it('names what happened, and what the desk opens on when it is touched', () => {
    const open = (event: string, data: unknown) => noticeOf(event, data)?.open;
    expect(open(STREAM_EVENT.alert, { key: 'day-loss:2026-12-22', message: '**Day loss reached**', at: 1 })).toEqual({ page: 'now' });
    expect(open(STREAM_EVENT.alert, { key: 'earnings:NVDA:2027-02-24', message: '**NVDA: earnings tomorrow**', at: 1 })).toEqual({ page: 'chart', symbol: 'NVDA' });
    const analysis = { id: 'a1', symbol: 'NVDA', period: '1D', status: 'done', answer: '# NVDA\n**Bullish** above 112.\n## Levels\n- 112' };
    expect(noticeOf(STREAM_EVENT.analysis, analysis)).toEqual({
      kind: 'analysis',
      title: 'Hermes answered on NVDA',
      body: 'Bullish above 112.',
      tag: 'analysis:a1',
      open: { page: 'hermes', analysis: { id: 'a1', symbol: 'NVDA', period: '1D' } },
    });
    expect(noticeOf(STREAM_EVENT.analysis, { ...analysis, status: 'failed', answer: 'No answer.' })).toMatchObject({ title: 'No answer from Hermes on NVDA', body: 'No answer.' });
    // What the page follows without it being news.
    expect(noticeOf(STREAM_EVENT.analysis, { ...analysis, status: 'pending', answer: null })).toBeNull();
    for (const event of [STREAM_EVENT.quotes, STREAM_EVENT.account, STREAM_EVENT.drawings, STREAM_EVENT.voice]) expect(noticeOf(event, {})).toBeNull();
  });

  it('goes where the trader ticked its kind, as before the choice existed until he does', () => {
    // Never set, unreadable, or from when the analyses on Discord were the only choice.
    for (const pref of [undefined, null, { alertSound: false }, { phone: 'all' }, { analysisDiscord: false, analysisPhone: true }]) {
      expect([wants(pref, 'phone', 'analysis'), wants(pref, 'webhook', 'signal'), wants(pref, 'webhook', 'analysis'), wants(pref, 'mail', 'price')]).toEqual([true, true, false, true]);
    }
    expect([wants({ phone: [] }, 'phone', 'account'), wants({ phone: [] }, 'webhook', 'account')]).toEqual([false, true]);
  });

  it('keeps for the webhook what was ticked for Discord, until the trader ticks again', () => {
    expect(wants({ analysisDiscord: true }, 'webhook', 'analysis')).toBe(true);
    expect([wants({ discord: ['price'] }, 'webhook', 'price'), wants({ discord: ['price'] }, 'webhook', 'signal')]).toEqual([true, false]);
    expect(wants({ analysisDiscord: true, discord: ['price'] }, 'webhook', 'analysis')).toBe(false);
    expect(wants({ discord: ['price'], webhook: ['signal'] }, 'webhook', 'price')).toBe(false);
  });

  describe('the margin cushion and the day loss, told apart', () => {
    const PLACES: NoticePlace[] = ['phone', 'webhook', 'mail'];
    const [margin, dayLoss] = ['margin-low', 'day-loss:Dec 22, 2026'].map((key) => alertKind({ key })) as [NoticeKind, NoticeKind];
    const placesOf = (pref: unknown, kind: NoticeKind) => PLACES.filter((place) => wants(pref, place, kind));

    it('gives both what the line they shared had, ticked or not, the other lines left as they were', () => {
      const before = { alertSound: false, phone: ['account', 'fill'], webhook: ['signal'], mail: ['account'] };
      expect([placesOf(before, margin), placesOf(before, dayLoss)]).toEqual([['phone', 'mail'], ['phone', 'mail']]);
      expect(NotificationPrefs.parse(before)).toMatchObject(before);
      expect((['fill', 'events', 'price', 'signal', 'weekly'] as const).map((kind) => placesOf(before, kind))).toEqual([['phone'], [], [], ['webhook'], []]);
      // Never chosen: everywhere, as at first.
      expect([placesOf(undefined, margin), placesOf(undefined, dayLoss)]).toEqual([PLACES, PLACES]);
    });

    it('gives both what the shared line had on Discord', () => {
      for (const [discord, places] of [[['account', 'price'], PLACES], [['price'], ['phone', 'mail']]] as const) {
        expect([placesOf({ discord }, margin), placesOf({ discord }, dayLoss)]).toEqual([places, places]);
        expect([wants({ discord }, 'webhook', 'price'), wants({ discord }, 'webhook', 'signal')]).toEqual([true, false]);
      }
    });

    it('stays readable by a page opened before the update, which gives back every choice, the two alerts as one', () => {
      // What that page reads and writes the choices with; what it cannot read, it replaces with the first choices.
      const Kinds = z.array(z.enum(['fill', 'account', 'events', 'price', 'analysis', 'signal', 'weekly', 'note', 'conversation']));
      const OldPage = z.object({ alertSound: z.boolean(), phone: Kinds, webhook: Kinds, mail: Kinds });
      const kept = NotificationPrefs.parse({ alertSound: false, phone: ['fill', 'account'], webhook: ['signal'], mail: [] });
      const back = OldPage.parse(JSON.parse(JSON.stringify(kept)));
      expect(NotificationPrefs.parse(back)).toEqual(kept);
      expect(OldPage.safeParse(NotificationPrefs.parse({})).success).toBe(true);
      // The shared line unticked there: both are.
      const unticked = { ...back, phone: ['fill'] };
      expect([placesOf(unticked, margin), placesOf(unticked, dayLoss)]).toEqual([[], []]);
    });
  });
});
