import { useEffect, useId, useState } from 'react';
import { API } from '../../../shared/api.ts';
import { locale, msg, t, translated } from '../../../shared/i18n.ts';
import type { MarketContext, ShortableLevel } from '../../../shared/market-context.ts';
import { formatPct, formatQuote } from '../../../shared/format.ts';
import { getJson } from '../api.ts';
import { dateFormat } from '../format.ts';
import { Menu } from '../ui.tsx';

const LEVEL_COPY = translated<Record<ShortableLevel, string>>({ easy: msg('facile'), available: msg('disponible'), hard: msg('difficile') });
const pct = (value: number, digits = 1) => formatPct(value, digits, true);
const plain = (value: number, digits = 0) => new Intl.NumberFormat(locale(), { maximumFractionDigits: digits }).format(value);
const DAY = dateFormat({ timeZone: 'UTC', day: 'numeric', month: 'short' });
const expiryOf = (digits: string) => DAY.format(Date.UTC(Number(digits.slice(0, 4)), Number(digits.slice(4, 6)) - 1, Number(digits.slice(6, 8))));

// A stock's market context from the broker, in the bar: the button says the implied volatility and the strength
// against the S&P 500 over twenty sessions; its menu, the rest. Nothing while the broker has none.
export function ContextMenu({ symbol }: { symbol: string }) {
  const id = useId();
  const [context, setContext] = useState<MarketContext | null>(null);
  useEffect(() => {
    let gone = false;
    setContext(null);
    getJson<MarketContext>(`${API.marketContext}?symbol=${encodeURIComponent(symbol)}`).then(
      (found) => !gone && setContext(found),
      () => undefined,
    );
    return () => {
      gone = true;
    };
  }, [symbol]);
  if (!context) return null;
  const { shortable, impliedVolatility: iv, relativeStrength, regime, impliedMove } = context;
  const rs20 = relativeStrength.find((r) => r.benchmark === 'SPX' && r.sessions === 20);
  const label = [iv ? `IV ${formatPct(iv.currentPct, 0)}` : null, rs20 ? `RS ${pct(rs20.differencePct, 0)}` : null].filter(Boolean).join(' · ');
  return (
    <Menu id={id} label={t('Contexte de marché de {symbol}', { symbol })} button={<span className="text-2xs whitespace-nowrap text-muted">{label || t('Contexte')}</span>}>
      <div className="grid w-80 gap-3 p-2 text-2xs">
        {shortable && (
          <div>
            <p className="text-muted">{t('Vente à découvert')}</p>
            <p className="text-ink">
              {shortable.level ? LEVEL_COPY[shortable.level] : '—'}
              {shortable.shares !== null && ` · ${t('{count} action', { count: shortable.shares })}`}
            </p>
          </div>
        )}
        {iv && (
          <div>
            <p className="text-muted">{t('Volatilité implicite')}</p>
            <p className="text-ink">
              {formatPct(iv.currentPct, 0)} · {t('de {low} à {high} % sur {days} jours : rang {rank} %, plus haute que {percentile} % du temps', { rank: plain(iv.rankPct), percentile: plain(iv.percentilePct), days: iv.days, low: plain(iv.lowPct), high: plain(iv.highPct) })}
            </p>
          </div>
        )}
        {relativeStrength.length > 0 && (
          <div>
            <p className="text-muted">{t('Force relative')}</p>
            <table className="mt-1 w-full tabular-nums">
              <tbody>
                {relativeStrength.map((r) => (
                  <tr key={`${r.benchmark}${r.sessions}`}>
                    <td className="py-0.5 text-ink-2">
                      {r.benchmark} · {t('{sessions} séances', { sessions: r.sessions })}
                    </td>
                    <td className="py-0.5 text-right text-ink">{pct(r.stockPct)}</td>
                    <td className="py-0.5 text-right text-muted">{pct(r.benchmarkPct)}</td>
                    <td className={`py-0.5 text-right ${r.differencePct >= 0 ? 'text-good-ink' : 'text-critical-ink'}`}>{pct(r.differencePct)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {impliedMove.length > 0 && (
          <div>
            <p className="text-muted">{t('Mouvement attendu par les options')}</p>
            {impliedMove.map((move) => (
              <p key={move.expiry} className="text-ink">
                {move.kind === 'earnings' ? t('après les résultats') : t('prochaine échéance')} {expiryOf(move.expiry)} · ±{pct(move.movePct).replace('+', '')} · {t('straddle {straddle}, cours {spot}', { straddle: formatQuote(move.straddle), spot: formatQuote(move.spot) })}
              </p>
            ))}
          </div>
        )}
        {(regime.vix !== null || regime.spx) && (
          <div>
            <p className="text-muted">{t('État du marché')}</p>
            <p className="text-ink">
              {regime.vix !== null && `VIX ${plain(regime.vix, 1)}`}
              {regime.spx && ` · SPX ${plain(regime.spx.last)}${regime.spx.ma50 !== null ? ` · ${t('MM50')} ${plain(regime.spx.ma50)}` : ''}${regime.spx.ma200 !== null ? ` · ${t('MM200')} ${plain(regime.spx.ma200)}` : ''}`}
            </p>
          </div>
        )}
      </div>
    </Menu>
  );
}
