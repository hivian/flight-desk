import { createContext, useContext, type ReactNode } from 'react';
import { formatMoney } from '../../shared/format.ts';
import type { ListingCurrency } from '../../shared/schemas.ts';

// The amounts of a simulation (the lab): nothing real to hide, shown whatever the incognito mode.
const Simulated = createContext(false);
export const SimulatedAmounts = ({ children }: { children: ReactNode }) => <Simulated.Provider value>{children}</Simulated.Provider>;

// An amount shown on the page: the figure itself, blurred by the stylesheet while the amounts are hidden (incognito.ts,
// `[data-incognito] .money`), its colour and its length kept. A sentence, a title or the chart's canvas, which cannot
// blur a part of itself, takes the mask of format.ts' formatMoney instead.
export const Money = ({ value, currency, signed = false, wraps = false }: { value: number; currency: ListingCurrency; signed?: boolean; wraps?: boolean }) => (
  <span className={useContext(Simulated) ? undefined : 'money'}>{wraps ? formatMoney(value, currency, signed).replace(/\s(?=\D+$)/u, ' ') : formatMoney(value, currency, signed)}</span>
);
