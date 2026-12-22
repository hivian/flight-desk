import { useId, useRef, type RefObject } from 'react';
import { t } from '../../../shared/i18n.ts';
import { Menu, toolClass, toolRow } from '../ui.tsx';
import { usePhone } from './use-phone.ts';

// The glide to a block: long enough to see where the page goes, eased at both ends.
const GLIDE_MS = 700;
const ease = (t: number) => (t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2);
function glideTo(scroller: HTMLElement, target: HTMLElement, under: number) {
  const from = scroller.scrollTop;
  const top = target.getBoundingClientRect().top - scroller.getBoundingClientRect().top + from;
  const to = Math.min(top - under, scroller.scrollHeight - scroller.clientHeight);
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return void (scroller.scrollTop = to);
  const started = performance.now();
  const step = (now: number) => {
    const share = Math.min(1, (now - started) / GLIDE_MS);
    scroller.scrollTop = from + (to - from) * ease(share);
    if (share < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

// A page's sticky row of anchors, each gliding to its block's section, the block stopping under the row. The scroller
// must carry no padding of its own above: Chrome would keep it above a sticky child. A phone has no room for the row: the
// blocks are named in full in a sheet.
export function AnchorNav({ anchors, scroller }: { anchors: readonly { id: string; label: string }[]; scroller: RefObject<HTMLElement | null> }) {
  const row = useRef<HTMLElement>(null);
  const phone = usePhone();
  const menu = useId();
  const goTo = (id: string) => {
    const target = document.getElementById(id)?.closest('section');
    if (!scroller.current || !target) return false;
    glideTo(scroller.current, target, row.current?.offsetHeight ?? 0);
    return true;
  };
  if (phone) {
    return (
      <nav ref={row} aria-label={t('Parties de la page')} className="sticky top-0 z-10 border-b border-rule bg-night py-1">
        <Menu
          id={menu}
          label={t('Parties de la page')}
          className={`${toolClass} -ml-2`}
          button={
            <>
              {t('Parties de la page')}
              <svg viewBox="0 0 10 10" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round" className="size-4">
                <path d="M2 3.5l3 3 3-3" />
              </svg>
            </>
          }
        >
          {anchors.map((a) => (
            <button key={a.id} type="button" popoverTarget={menu} popoverTargetAction="hide" onClick={() => goTo(a.id)} className={toolRow}>
              {a.label}
            </button>
          ))}
        </Menu>
      </nav>
    );
  }
  return (
    <nav ref={row} aria-label={t('Parties de la page')} className="sticky top-0 z-10 flex gap-1 overflow-x-auto whitespace-nowrap border-b border-rule bg-night py-2">
      {anchors.map((a) => (
        <a
          key={a.id}
          href={`#${a.id}`}
          onClick={(event) => goTo(a.id) && event.preventDefault()}
          className="content-center rounded-control px-2 py-1 text-2xs text-ink-2 hover:bg-raised hover:text-ink"
        >
          {a.label}
        </a>
      ))}
    </nav>
  );
}
