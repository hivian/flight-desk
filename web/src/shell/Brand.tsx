import { MODE_COPY } from '../../../shared/copy.ts';
import type { AccountChoice } from '../../../shared/schemas.ts';

// The desk's mark, drawn once in public/logo.svg for the app and the showcase page.
export function Logo({ size = 28, className = '' }: { size?: number; className?: string }) {
  return <img src="/logo.svg" width={size} height={size} alt="" className={`shrink-0 ${className}`} />;
}

// The name stencilled, as a marking painted on a fuselage.
export function Wordmark({ className = '' }: { className?: string }) {
  return <span className={`font-stencil leading-none tracking-[0.04em] text-ink ${className}`}>FLIGHT DESK</span>;
}

// An account by its name, the two at IBKR marked as such, in the desk's own type and never by IBKR's logo: their
// site lends nothing of it without their written consent.
export function AccountName({ mode, tag = '' }: { mode: AccountChoice; tag?: string }) {
  return (
    <span>
      {mode !== 'sim' && (
        <>
          <span className={`mr-1 rounded-control border border-current/55 px-1 py-px text-[10px] leading-none font-bold tracking-wider max-desk:text-[12px] ${tag}`}>IBKR</span>{' '}
        </>
      )}
      {MODE_COPY[mode].account}
    </span>
  );
}

type Lamp = 'green' | 'amber' | 'red';

// A cockpit annunciator: a dark glass lit in the colour of its state, the same in both themes, as in a cockpit.
export function Annunciator({ lamp, children, title }: { lamp: Lamp; children: React.ReactNode; title?: string }) {
  return (
    <span title={title} data-lamp={lamp} className="annunciator">
      {children}
    </span>
  );
}
