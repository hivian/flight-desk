import { useState } from 'react';
import { Cross, WarningIcon } from '../ui.tsx';
import type { BrokerNotice } from '../../../shared/schemas.ts';
import type { LinkProblem } from '../use-engine.ts';
import { t } from '../../../shared/i18n.ts';

// What keeps the desk from live figures, lit as a cockpit caution under the bar, at the middle of the window: a cut link,
// or what IBKR did on its own to an order. Masked, it comes back once it changes. On a phone, a line of the bar, over
// nothing: a cut link stays said there for as long as the figures under it are old.
export function Caution({ link, notice }: { link: LinkProblem | null; notice: BrokerNotice | null }) {
  const [dismissed, setDismissed] = useState<string | null>(null);
  const shown: LinkProblem | null = link ?? (notice ? { title: t('IBKR et tes ordres'), detail: notice.message } : null);
  const key = shown && `${shown.title}|${shown.detail}`;
  if (!shown || key === dismissed) return null;
  return (
    <div
      role="alert"
      data-lamp="red"
      className="caution absolute top-full left-1/2 z-40 mt-2 flex -translate-x-1/2 items-center gap-3 py-2 pr-2 pl-4 whitespace-nowrap max-desk:static max-desk:order-5 max-desk:mt-0 max-desk:w-full max-desk:translate-x-0 max-desk:flex-wrap max-desk:gap-y-1 max-desk:whitespace-normal"
    >
      <span className="caution-title flex items-center gap-2 font-bold">
        <WarningIcon size={15} />
        {shown.title}
      </span>
      <span className="text-2xs">{shown.detail}</span>
      {shown.action && (
        <button type="button" onClick={shown.action.run} className="touch btn btn-secondary btn-sm">
          {shown.action.label}
        </button>
      )}
      <button type="button" aria-label={t('Masquer')} title={t("Masquer jusqu'au prochain changement")} onClick={() => setDismissed(key)} className={`touch px-1 text-muted hover:text-white max-desk:ml-auto ${link ? 'max-desk:hidden' : ''}`}>
        <Cross />
      </button>
    </div>
  );
}
