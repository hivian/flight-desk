import { useState } from 'react';
import { Cross, WarningIcon } from '../ui.tsx';
import { MODE_COPY } from '../../../shared/copy.ts';
import { accountChoice, type Account, type BrokerNotice } from '../../../shared/schemas.ts';
import { t } from '../../../shared/text.ts';
import { pickAccount } from './AccountSwitcher.tsx';
import type { LinkProblem } from '../use-engine.ts';

// What keeps the desk from live figures, lit as a cockpit caution under the bar, at the middle of the window: a cut link,
// or what IBKR did on its own to an order. Masked, it comes back once it changes. On a phone, a line of the bar, over
// nothing: a cut link stays said there for as long as the figures under it are old.
export function Caution({ link, notice }: { link: LinkProblem | null; notice: BrokerNotice | null }) {
  const [dismissed, setDismissed] = useState<string | null>(null);
  const shown: LinkProblem | null = link ?? (notice ? { title: 'IBKR and your orders', detail: notice.message } : null);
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
      <button type="button" aria-label="Hide" title="Hide until the next change" onClick={() => setDismissed(key)} className={`touch px-1 text-muted hover:text-white max-desk:ml-auto ${link ? 'max-desk:hidden' : ''}`}>
        <Cross />
      </button>
    </div>
  );
}

// The paper account open in the place of the live one cut off: said on a line of its own, on every view, for as long as it
// lasts. The trader alone ends it, back on the live account or choosing to stay.
export function StandInCaution({ account }: { account: Account | null }) {
  if (!account?.standIn) return null;
  const back = account.standIn === 'back';
  const choice = accountChoice(account);
  const here = { account: MODE_COPY[choice].account.toLowerCase() };
  return (
    <div role="alert" data-lamp="amber" className="caution mx-3 mb-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 py-1 pr-2 pl-4 shadow-none">
      <span className="caution-title flex items-center gap-2 font-bold">
        <WarningIcon size={15} />
        {back ? 'Live account is back' : 'Live account disconnected'}
      </span>
      <span className="text-2xs">{back ? t('You are still on the {account}.', here) : t('You are on the {account}. Your real positions and orders are at IBKR, not shown here.', here)}</span>
      <span className="flex flex-wrap gap-x-2">
        <button type="button" onClick={() => pickAccount('live')} className="touch btn btn-secondary btn-sm">
          {back ? 'Back to live' : 'Reconnect the live account'}
        </button>
        <button type="button" onClick={() => pickAccount(choice, true)} className="touch btn btn-ghost btn-sm">
          {choice === 'sim' ? 'Stay on the simulation' : 'Stay on paper'}
        </button>
      </span>
    </div>
  );
}
