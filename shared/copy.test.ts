import { describe, expect, it } from 'vitest';
import { againstPositionMessage, chartOnlyMessage, marketRefusalMessage, offTickMessage, planIssueMessage } from './copy.ts';

describe('planIssueMessage', () => {
  it('names each flaw of a plan, the side telling where the stop and the target belong', () => {
    expect(planIssueMessage('MISSING_PRICE', 'LONG')).toBe('Il manque un prix.');
    expect(planIssueMessage('NON_POSITIVE_PRICE', 'SHORT')).toBe('Un prix doit être positif.');
    expect(planIssueMessage('STOP_WRONG_SIDE', 'LONG')).toBe("Le stop doit être sous l'entrée.");
    expect(planIssueMessage('STOP_WRONG_SIDE', 'SHORT')).toBe("Le stop doit être au-dessus de l'entrée.");
    expect(planIssueMessage('TARGET_WRONG_SIDE', 'LONG')).toBe("L'objectif doit être au-dessus de l'entrée.");
    expect(planIssueMessage('TARGET_WRONG_SIDE', 'SHORT')).toBe("L'objectif doit être sous l'entrée.");
  });
});

describe('marketRefusalMessage', () => {
  it('says a stop already crossed, with the last price to the cent', () => {
    expect(marketRefusalMessage({ kind: 'STOP_CROSSED', side: 'LONG', last: 152 })).toBe("Le stop est déjà franchi, le cours est à 152,00 : il se déclencherait dès l'entrée.");
  });

  it('says an exit the market would fill at once, stop or target, and points to the market order', () => {
    expect(marketRefusalMessage({ kind: 'EXIT_THROUGH_MARKET', role: 'stop', last: 152.5 })).toBe('Ce stop se déclencherait tout de suite, le cours est à 152,50. Pour sortir maintenant, prends un ordre au marché.');
    expect(marketRefusalMessage({ kind: 'EXIT_THROUGH_MARKET', role: 'target', last: 152.5 })).toBe("Cet objectif s'exécuterait tout de suite, le cours est à 152,50. Pour sortir maintenant, prends un ordre au marché.");
  });

  it('says a stop entry on the wrong side of the price, for a purchase and for a short sale', () => {
    expect(marketRefusalMessage({ kind: 'STOP_ENTRY_PAST_PRICE', side: 'LONG', last: 1234.5 })).toBe('Un achat stop sous le cours partirait tout de suite au marché, le cours est à 1 234,50. Prends un ordre limite ou au marché.');
    expect(marketRefusalMessage({ kind: 'STOP_ENTRY_PAST_PRICE', side: 'SHORT', last: 10 })).toBe('Une vente stop au-dessus du cours partirait tout de suite au marché, le cours est à 10,00. Prends un ordre limite ou au marché.');
  });
});

describe('the other refusals', () => {
  it('names the level off the tick grid, with the tick as given', () => {
    expect(offTickMessage('stop', 0.01)).toBe("Le stop n'est pas sur le pas de cotation (0.01).");
    expect(offTickMessage('entry', 0.5)).toBe("L'entrée n'est pas sur le pas de cotation (0.5).");
    expect(offTickMessage('target', 1)).toBe("L'objectif n'est pas sur le pas de cotation (1).");
  });

  it('says what is held before a plan against it, long or short, the shares counted without a sign', () => {
    expect(againstPositionMessage('AIR', 40)).toMatch(/^Tu détiens 40 AIR : un trade vendeur retournerait la position/);
    expect(againstPositionMessage('AIR', -1200)).toMatch(/^Tu es à découvert de 1 200 AIR : un trade acheteur retournerait la position/);
  });

  it('says why a charted-only symbol takes no order: an index, a metal, a foreign listing, else a continuous future', () => {
    expect(chartOnlyMessage('SPX.IND')).toBe('SPX.IND est un indice : il se suit sur le graphique, aucun ordre ne part dessus.');
    expect(chartOnlyMessage('XAUUSD')).toBe('XAUUSD est un métal au comptant : il se suit sur le graphique, aucun ordre ne part dessus.');
    expect(chartOnlyMessage('XAGEUR')).toMatch(/métal au comptant/);
    expect(chartOnlyMessage('D05.SGD')).toBe('D05.SGD est coté en SGD, une devise que le poste ne trade pas : il se suit sur le graphique, aucun ordre ne part dessus.');
    expect(chartOnlyMessage('ES')).toBe('ES est un future continu : il se suit sur le graphique, aucun ordre ne part dessus.');
    // A listing in a currency the desk trades is no foreign listing: the future's wording stands in.
    expect(chartOnlyMessage('1810.USD')).toMatch(/future continu/);
  });
});
