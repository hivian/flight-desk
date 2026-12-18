// The desk's mark, drawn once in public/logo.svg for the app and the showcase page.
export function Logo({ size = 28, className = '' }: { size?: number; className?: string }) {
  return <img src="/logo.svg" width={size} height={size} alt="" className={`shrink-0 ${className}`} />;
}

// The name stencilled, as a marking painted on a fuselage.
export function Wordmark({ className = '' }: { className?: string }) {
  return <span className={`font-stencil leading-none tracking-[0.04em] text-ink ${className}`}>FLIGHT DESK</span>;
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
