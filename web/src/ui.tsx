import { useEffect, useId, useRef, useState, type PointerEvent, type ReactNode, type ToggleEvent } from 'react';
import { NAME_LENGTH } from '../../shared/schemas.ts';
import { errorText } from './api.ts';
import { usePhone } from './shell/use-phone.ts';
import { t } from '../../shared/i18n.ts';

type Option<T extends string | number> = { value: T; label: ReactNode; title?: string };

export function Segmented<T extends string | number>({
  label,
  options,
  value,
  onChange,
  size = 'md',
  className = '',
}: {
  label: string;
  options: readonly Option<T>[];
  value: T | null;
  onChange: (value: T) => void;
  size?: 'sm' | 'md';
  // The track's height, when it sits in a bar of taller controls.
  className?: string;
}) {
  return (
    <div
      role="radiogroup"
      aria-label={label}
      // One tab stop, the arrows move between the options, as a radio group does.
      onKeyDown={(event) => {
        const step = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1 : event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 0;
        if (step === 0) return;
        event.preventDefault();
        const index = options.findIndex((option) => option.value === value);
        const next = options[(index + step + options.length) % options.length];
        if (next) {
          onChange(next.value);
          (event.currentTarget.children[(index + step + options.length) % options.length] as HTMLElement | undefined)?.focus();
        }
      }}
      // More options than a phone is wide: they go to a second row, all of them in sight, the lines between them the
      // track's own colour.
      className={`flex overflow-hidden rounded-control border border-rule bg-track max-desk:flex-wrap max-desk:gap-px max-desk:bg-rule ${className}`}
    >
      {options.map((option) => {
        const selected = option.value === value;
        return (
          <button
            key={String(option.value)}
            type="button"
            role="radio"
            aria-checked={selected}
            tabIndex={selected || (value === null && option === options[0]) ? 0 : -1}
            title={option.title}
            onClick={() => onChange(option.value)}
            className={[
              'touch flex-1 border-l border-rule max-desk:flex-[1_0_auto] max-desk:border-l-0 whitespace-nowrap tabular-nums first:border-l-0',
              size === 'sm' ? 'px-2 py-0.5 text-2xs' : 'px-2.5 py-1',
              selected
                ? 'bg-selected text-on-selected shadow-selected'
                : 'text-muted hover:text-ink-2 max-desk:bg-track',
            ].join(' ')}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}

// The head of a page other than the chart: what it is, and what it is for in one line when the title does not say it.
export function ViewHeader({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <header className="mb-6 border-b border-rule pb-4">
      <h1 className="text-figure font-bold text-ink">{title}</h1>
      {children && <p className="mt-1 max-w-prose text-ink-2">{children}</p>}
    </header>
  );
}

export function Section({ title, aside, children }: { title: string | null; aside?: ReactNode; children: ReactNode }) {
  return (
    <section className="border-b border-rule px-4 py-3.5">
      {title && (
        <div className="mb-2.5 flex items-baseline justify-between gap-3">
          <h2 className="font-bold text-ink">{title}</h2>
          {aside}
        </div>
      )}
      {children}
    </section>
  );
}

// What closes, takes off or empties: a letter on the desk, drawn large enough for a finger on a phone.
export const Cross = ({ letter = '✕' }: { letter?: string }) => (
  <>
    <span className="max-desk:hidden">{letter}</span>
    <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" className="size-6 shrink-0 desk:hidden">
      <path d="M6 6l12 12M18 6L6 18" />
    </svg>
  </>
);

// How far down a sheet is pulled, in pixels, for it to close rather than go back up.
const PULLED = 80;
// The grip at the top of a phone's sheet: pulled down far enough the sheet closes, let go before it goes back up.
export function SheetGrip({ onClose }: { onClose: () => void }) {
  const from = useRef<number | null>(null);
  const pull = (event: PointerEvent<HTMLDivElement>) => (from.current === null ? 0 : Math.max(0, event.clientY - from.current));
  const move = (event: PointerEvent<HTMLDivElement>, by: number) => {
    event.currentTarget.parentElement!.style.translate = by ? `0 ${by}px` : '';
  };
  const letGo = (event: PointerEvent<HTMLDivElement>) => {
    const pulled = pull(event);
    from.current = null;
    move(event, 0);
    if (event.type === 'pointerup' && pulled > PULLED) onClose();
  };
  return (
    <div
      ref={(grip) => {
        // A quick pull is no throw of the page: Chrome would spend the next tap on stopping it. React's own listener is
        // passive, it cannot say so.
        const hold = (event: TouchEvent) => event.preventDefault();
        grip?.addEventListener('touchmove', hold, { passive: false });
        return () => grip?.removeEventListener('touchmove', hold);
      }}
      aria-hidden="true"
      className="sheet-grip desk:hidden"
      onPointerDown={(event) => {
        from.current = event.clientY;
        event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerMove={(event) => from.current !== null && move(event, pull(event))}
      onPointerUp={letGo}
      onPointerCancel={letGo}
    />
  );
}

// A native modal: focus kept inside, Escape and a click beside it close it. On a phone it is a sheet at the foot of the
// screen, under the thumb, closed by pulling its grip down too (styles.css).
// Where a movable dialog is caught: its title, or a bar marked as its handle; the cursor says so there alone.
const HANDLE = 'h2, [data-handle]';
// What stays itself in the handle (its close button): a press on it is a click, not the start of a move, whose pointer
// capture would send the click to the dialog instead.
const CONTROL = 'button, a, input, select, textarea, [role="button"]';
// The part of a moved dialog kept on screen, for it to be caught again.
const KEPT_ON_SCREEN = 64;
// Below this, a press that moved is still a click.
const MOVE_THRESHOLD = 3;

export function Dialog({
  open,
  label,
  onClose,
  className = '',
  movable = false,
  modal = true,
  keepMounted = false,
  children,
}: {
  open: boolean;
  label: string;
  onClose: () => void;
  className?: string;
  // Caught by its title (or the bar marked as its handle) and moved anywhere on the screen, for the chart under it to
  // be seen; it stays where it was left until the page closes.
  movable?: boolean;
  // Not modal, the page under it stays live (a chart to draw on while it is open): no backdrop, no closing by a click
  // beside it.
  modal?: boolean;
  // Its content kept while closed, what was typed in it with it.
  keepMounted?: boolean;
  children: ReactNode;
}) {
  const phone = usePhone();
  const moves = movable && !phone;
  const ref = useRef<HTMLDialogElement>(null);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const drag = useRef<{ x: number; y: number; from: { x: number; y: number }; box: DOMRect } | null>(null);
  // A move ends with a click on the dialog: not one beside it, which would close it.
  const moved = useRef(false);
  useEffect(() => {
    const dialog = ref.current;
    if (open && !dialog?.open) {
      if (modal) dialog?.showModal();
      else dialog?.show();
      // Read from its top, wherever it was left the time before.
      dialog?.scrollTo?.({ top: 0 });
    }
    if (!open && dialog?.open) dialog.close();
  }, [open]);
  return (
    <dialog
      ref={ref}
      aria-label={label}
      // Its own closing only: a dialog opened inside it (a confirmation) closing must leave it open.
      onClose={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
      onClick={(event) => {
        if (moved.current) {
          moved.current = false;
          return;
        }
        // Closed by a click beside it: where the pointer is, not what it landed on (a captured pointer lands on the
        // dialog itself after a press inside).
        // A click in what it opened over the page (a menu, a dialog) is not one beside it.
        if (event.target !== event.currentTarget) return;
        const box = event.currentTarget.getBoundingClientRect();
        const outside = event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom;
        if (modal && outside) onClose();
      }}
      onPointerDown={(event) => {
        const target = event.target as Element;
        if (!moves || event.button !== 0 || !target.closest(HANDLE) || target.closest(CONTROL)) return;
        const box = event.currentTarget.getBoundingClientRect();
        event.preventDefault();
        drag.current = { x: event.clientX, y: event.clientY, from: offset, box };
        moved.current = false;
        event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerMove={(event) => {
        const start = drag.current;
        if (!start) return;
        const dx = event.clientX - start.x;
        const dy = event.clientY - start.y;
        if (Math.abs(dx) + Math.abs(dy) > MOVE_THRESHOLD) moved.current = true;
        // Some of it always on screen, its top never above the window: it can be caught again.
        const x = Math.min(window.innerWidth - KEPT_ON_SCREEN - start.box.left, Math.max(KEPT_ON_SCREEN - start.box.right, dx));
        const y = Math.min(window.innerHeight - KEPT_ON_SCREEN - start.box.top, Math.max(-start.box.top, dy));
        setOffset({ x: start.from.x + x, y: start.from.y + y });
      }}
      onPointerUp={() => {
        drag.current = null;
      }}
      style={moves ? { translate: `${offset.x}px ${offset.y}px` } : undefined}
      data-movable={moves || undefined}
      className={`desk-dialog fixed inset-x-0 mx-auto border border-rule-strong bg-panel p-0 text-ink shadow-dialog backdrop:bg-night/70 ${className}`}
    >
      {modal && open && <SheetGrip onClose={onClose} />}
      {(open || keepMounted) && children}
    </dialog>
  );
}

// A button and the list it opens below itself, a sheet at the foot of a phone's screen under its name; a click elsewhere
// or Escape closes it.
const MENU_MARGIN = 8;
// A tool named in full, a line of a phone's menu.
export const toolRow = 'touch flex w-full items-center gap-3 rounded-control px-3 text-left text-ink-2 hover:bg-raised hover:text-ink';

export function Menu({ id, label, button, className = toolClass, children }: { id: string; label: string; button: ReactNode; className?: string; children: ReactNode }) {
  const phone = usePhone();
  const anchor = useRef<HTMLButtonElement>(null);
  const sheet = useRef<HTMLDivElement>(null);
  // Under its button, kept inside the window: a menu opened by a button at the right edge would run off the screen,
  // one opened by a button at the foot of the screen goes above it.
  const place = (event: ToggleEvent<HTMLDivElement>) => {
    const box = anchor.current?.getBoundingClientRect();
    if (event.newState !== 'open' || !box) return;
    const menu = event.currentTarget;
    if (phone) return menu.removeAttribute('style');
    menu.style.top = `${box.bottom + 4}px`;
    menu.style.left = `${box.left}px`;
    requestAnimationFrame(() => {
      const shown = menu.getBoundingClientRect();
      const overflow = shown.right - (window.innerWidth - MENU_MARGIN);
      if (overflow > 0) menu.style.left = `${Math.max(MENU_MARGIN, box.left - overflow)}px`;
      if (shown.bottom > window.innerHeight - MENU_MARGIN) menu.style.top = `${Math.max(MENU_MARGIN, box.top - 4 - shown.height)}px`;
    });
  };
  return (
    <>
      <button ref={anchor} type="button" popoverTarget={id} title={label} aria-label={label} className={className}>
        {button}
      </button>
      <div
        ref={sheet}
        id={id}
        popover="auto"
        onBeforeToggle={place}
        className="desk-menu m-0 max-h-[calc(100dvh-16px)] min-w-44 overflow-y-auto rounded-window border border-rule bg-panel p-1 text-ink shadow-pop"
      >
        <SheetGrip onClose={() => sheet.current?.hidePopover()} />
        <p className="px-3 pb-2 text-base font-bold desk:hidden">{label}</p>
        {children}
      </div>
    </>
  );
}

export const toolClass =
  'touch flex h-7 items-center justify-center gap-1.5 rounded-control px-2 text-ink-2 hover:bg-raised hover:text-ink disabled:opacity-50 disabled:hover:bg-transparent';

type NameDialogProps = {
  open: boolean;
  title: string;
  initial: string;
  placeholder: string;
  submit: string;
  onClose: () => void;
  onSave: (name: string) => Promise<unknown>;
  // The names saved already, offered as the name is typed: one of them picked, saving replaces it.
  existing?: readonly string[];
};

// Names a list, a section or a template: the engine's or the desk's refusal shows under the field.
const sameName = (a: string, b: string) => a.trim().toLocaleLowerCase('fr') === b.trim().toLocaleLowerCase('fr');
export function NameDialog({ open, title, ...form }: NameDialogProps) {
  return (
    <Dialog open={open} label={title} onClose={form.onClose} className="mt-[20vh] w-[min(380px,calc(100vw-32px))]">
      <NameForm title={title} {...form} />
    </Dialog>
  );
}

function NameForm({ title, initial, placeholder, submit, onClose, onSave, existing = [] }: Omit<NameDialogProps, 'open'>) {
  const [name, setName] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const listId = useId();
  // The browser's own suggestions under the field; a name already saved says that saving replaces it.
  const replaced = existing.find((other) => sameName(other, name));
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        // Opened from another form (a tool's settings), it must not send that one too.
        event.stopPropagation();
        onSave((replaced ?? name).trim()).then(onClose, (failure: unknown) => setError(errorText(failure)));
      }}
      className="grid gap-3 p-4"
    >
      <label className="grid gap-1.5">
        <span className="font-bold">{title}</span>
        <input
          autoFocus
          value={name}
          maxLength={NAME_LENGTH}
          onChange={(event) => setName(event.target.value)}
          placeholder={placeholder}
          list={existing.length ? listId : undefined}
          autoComplete="off"
          className="field"
        />
        {existing.length > 0 && (
          <datalist id={listId}>
            {existing.map((other) => (
              <option key={other} value={other} />
            ))}
          </datalist>
        )}
      </label>
      {replaced && <p className="text-2xs text-warning">{t('Remplace « {name} ».', { name: replaced })}</p>}
      {error && <p className="text-2xs text-critical-ink">{error}</p>}
      <div className="flex justify-end gap-2">
        <button type="button" onClick={onClose} className="btn btn-secondary">
          {t('Annuler')}
        </button>
        <button type="submit" disabled={name.trim() === ''} className="btn btn-primary">
          {replaced ? t('Remplacer') : submit}
        </button>
      </div>
    </form>
  );
}

// A view waiting for its data, or failing to get it: in the middle of the room it would take, a ring that turns (still
// when the system asks for less motion), or the reason with its sign.
export function LoadState({ error, waiting }: { error: string | null; waiting: string }) {
  return (
    <div role={error ? 'alert' : 'status'} className="grid flex-1 place-items-center px-4 py-16">
      <div className="flex max-w-sm flex-col items-center gap-3 text-center">
        {error ? (
          <span className="text-critical-ink">
            <WarningIcon size={20} />
          </span>
        ) : (
          <span aria-hidden="true" className="size-5 rounded-full border-2 border-rule border-t-set motion-safe:animate-spin" />
        )}
        <p className={error ? 'text-critical-ink' : 'text-ink-2'}>{error ?? waiting}</p>
      </div>
    </div>
  );
}

// A figure of a view: what it is, its value, what it means. `ruled` sets it under a line, as in a grid of figures.
export function Figure({ label, value, hint, ruled = false, children }: { label: string; value: ReactNode; hint: string; ruled?: boolean; children?: ReactNode }) {
  return (
    <div className={`grid content-start gap-0.5 ${ruled ? 'border-t border-rule pt-3' : ''}`}>
      <span className="text-2xs text-muted">{label}</span>
      <span className="text-figure tabular-nums text-ink">{value}</span>
      <span className="text-2xs text-ink-2">{hint}</span>
      {children}
    </div>
  );
}

// The warning sign: on the bar's quotes state and on the chart's banner.
export const WarningIcon = ({ size = 12 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 12 12" aria-hidden="true" className="shrink-0">
    <path d="M6 1.5L11 10.5H1Z" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
    <path d="M6 5v2.5M6 9v.01" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
  </svg>
);

// The search glass, on the bar's stock button and in the search.
export const SearchIcon = ({ size }: { size: number }) => (
  <svg width={size} height={size} viewBox="0 0 18 18" aria-hidden="true" className="shrink-0 text-muted">
    <path d="M8 3a5 5 0 1 1 0 10A5 5 0 0 1 8 3ZM12 12l4 4" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
  </svg>
);

// A favourite's star, filled once chosen.
export const StarIcon = ({ filled }: { filled: boolean }) => (
  <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
    <path
      d="M7 1.5l1.7 3.5 3.8.5-2.8 2.6.7 3.8L7 10.1l-3.4 1.8.7-3.8L1.5 5.5l3.8-.5z"
      fill={filled ? 'currentColor' : 'none'}
      stroke="currentColor"
      strokeWidth="1.1"
      strokeLinejoin="round"
    />
  </svg>
);
