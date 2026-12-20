import { useState } from 'react';
import type { Account, Currency } from '../../../shared/schemas.ts';
import { Segmented } from '../ui.tsx';
import { StatementsView } from './StatementsView.tsx';
import { PerformanceView } from './PerformanceView.tsx';
import { msg, t, translated } from '../../../shared/i18n.ts';

type Section = 'performance' | 'fortuneo' | 'degiro';
const SECTIONS: { value: Section; label: string }[] = translated([
  { value: 'performance', label: msg('Performance') },
  { value: 'fortuneo', label: 'Fortuneo' },
  { value: 'degiro', label: 'DeGiro' },
]);

// How the trading goes: the performance page (the account, the period's result and statistics, the P&L day by day,
// the years), and the accounts read from their brokers' statements apart: the PEA at Fortuneo, the account at DeGiro.
// What Hermes writes of it is in the journal (JournalView).
export function AnalysisView({ baseCurrency, account }: { baseCurrency: Currency; account: Account | null }) {
  const [section, setSection] = useState<Section>('performance');
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="px-4 pt-6 desk:px-8">
        <div className="mx-auto max-w-4xl">
          <Segmented label={t('Analyse')} options={SECTIONS} value={section} onChange={setSection} size="sm" className="w-[24rem] max-desk:w-full" />
        </div>
      </div>
      {section === 'performance' && <PerformanceView baseCurrency={baseCurrency} account={account} />}
      {section === 'fortuneo' && <StatementsView broker="fortuneo" />}
      {section === 'degiro' && <StatementsView broker="degiro" />}
    </div>
  );
}
