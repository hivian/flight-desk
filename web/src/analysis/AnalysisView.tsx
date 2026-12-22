import { useState } from 'react';
import { API } from '../../../shared/api.ts';
import type { Account, FortuneoReport, ListingCurrency, StatementBroker } from '../../../shared/schemas.ts';
import { usePhone } from '../shell/use-phone.ts';
import { Segmented } from '../ui.tsx';
import { useEngineData } from '../use-engine.ts';
import { StatementsView } from './StatementsView.tsx';
import { PerformanceView } from './PerformanceView.tsx';
import { msg, t, translated } from '../../../shared/i18n.ts';

type Section = 'performance' | 'statements';
const SECTIONS: { value: Section; label: string }[] = translated([
  { value: 'performance', label: msg('Performance') },
  { value: 'statements', label: msg('Relevés importés') },
]);
const BROKERS: { value: StatementBroker; label: string }[] = [
  { value: 'fortuneo', label: 'Fortuneo' },
  { value: 'degiro', label: 'DeGiro' },
];

// How the trading goes: the performance page (the account, the period's result and statistics, the P&L day by day,
// the years), and apart, the accounts read from other brokers' statements (the PEA at Fortuneo, the account at DeGiro).
// These show on a desk that already holds one, and are named nowhere else: another trader's desk has Performance alone.
// What Hermes writes of it is in the journal (JournalView).
export function AnalysisView({ baseCurrency, account }: { baseCurrency: ListingCurrency; account: Account | null }) {
  const [section, setSection] = useState<Section>('performance');
  const [broker, setBroker] = useState<StatementBroker>('fortuneo');
  // On a phone the « Carnet » has said Performance already, right above.
  const sections = usePhone() ? SECTIONS.map((each) => (each.value === 'performance' ? { ...each, label: t('Ce compte') } : each)) : SECTIONS;
  const fortuneo = useEngineData<FortuneoReport>(`${API.statements}/fortuneo`).data;
  const degiro = useEngineData<FortuneoReport>(`${API.statements}/degiro`).data;
  // Kept while it is open: its last file taken out does not close the page under the trader.
  const imported = section === 'statements' || [fortuneo, degiro].some((report) => report !== null && report.files.length > 0);
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {imported && <div className="px-4 pt-6 max-desk:pt-3 desk:px-8">
        <div className="mx-auto flex max-w-4xl flex-wrap gap-3">
          <Segmented label={t('Analyse')} options={sections} value={section} onChange={setSection} size="sm" className="w-[20rem] max-desk:w-full" />
          {section === 'statements' && <Segmented label={t('Courtier')} options={BROKERS} value={broker} onChange={setBroker} size="sm" className="w-[14rem] max-desk:w-full" />}
        </div>
      </div>}
      {section === 'performance' && <PerformanceView baseCurrency={baseCurrency} account={account} />}
      {section === 'statements' && <StatementsView key={broker} broker={broker} />}
    </div>
  );
}
