import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { API } from '../../../shared/api.ts';
import { t } from '../../../shared/text.ts';
import { LIMIT_COPY, MODE_COPY } from '../../../shared/copy.ts';
import { z } from 'zod';
import { FLOOR_LIMITS, LIMIT_KINDS, type AccountChoice, type DataSourcesStatus, type HermesSettings, type LimitConfig, type LimitKind, type SessionState, type StackStatus, type WebhookStatus } from '../../../shared/schemas.ts';
import { errorText, getJson, postJson, putJson } from '../api.ts';
import { formatNumberText, formatPct, parseDecimal } from '../format.ts';
import { DataSourcesForm, StepSaves, useDataSources } from '../settings/DataSourcesForm.tsx';
import { HermesKeysCards, IbkrLoginCard, useStack } from '../settings/StackForms.tsx';
import { WebhookForm } from '../settings/WebhookForm.tsx';
import { useEngineData } from '../use-engine.ts';
import { useRemotePrefs } from '../use-remote-prefs.ts';
import { AccountSwitcher } from './AccountSwitcher.tsx';
import { Backdrop } from './Backdrop.tsx';
import { Logo, Wordmark } from './Brand.tsx';
import { OPEN_SETTINGS } from './open-settings.ts';

// The desk's first opening, from the welcome to the chart: the account (a first name and a
// password: the one account of this desk), then Alpaca's keys (the Simulation's market), the broker, the limits and
// the optional sources, each of these four to be left for later. The first two come before the account exists, on the
// night panel of the login screen; the others once signed in, over the desk, kept as a preference so that a reload
// comes back to the same step.
const ONBOARDING_STEPS = ['welcome', 'account', 'alpaca', 'broker', 'limits', 'data', 'ready'] as const;
type Step = (typeof ONBOARDING_STEPS)[number];
const STEP_LABEL: Record<Step, string> = {
  welcome: 'Welcome',
  account: 'Account',
  alpaca: 'Alpaca',
  broker: 'Broker',
  limits: 'Limits',
  data: 'Data',
  ready: 'Ready',
};

// The preference: the step reached after the account, or done. A desk set up before the onboarding has none: done.
const STORAGE_KEY = 'flight-desk:onboarding';
const Onboarding = z.object({ step: z.enum(['alpaca', 'broker', 'limits', 'data', 'ready', 'done']) });
type Onboarding = z.infer<typeof Onboarding>;
const DONE: Onboarding = { step: 'done' };
const parse = (stored: unknown): Onboarding => Onboarding.safeParse(stored).data ?? DONE;
const load = (): Onboarding => {
  try {
    return parse(JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null'));
  } catch {
    return DONE;
  }
};
const useOnboarding = () => useRemotePrefs<Onboarding>('onboarding', STORAGE_KEY, load, parse);

// The account menu on the pages with no account open: the only way to the real one. The page below leaves its height free.
const AccountMenu = () => (
  <div className="absolute top-3 right-4 z-10">
    <AccountSwitcher mode={null} connected={false} />
  </div>
);

// The panel every step stands on: the night sky, the steps on top, the step's plate.
function Panel({ step, children }: { step: Step; children: ReactNode }) {
  const at = ONBOARDING_STEPS.indexOf(step);
  return (
    <main className="cockpit login-panel relative grid h-full place-items-center-safe overflow-auto px-4 py-10">
      <Backdrop />
      <div className="relative grid w-full max-w-2xl gap-6">
        <ol aria-label="Setup steps" className="flex flex-wrap justify-center gap-x-1 gap-y-2 text-2xs">
          {ONBOARDING_STEPS.map((each, index) => (
            <li key={each} aria-current={index === at ? 'step' : undefined} className="flex items-center gap-1">
              <span
                aria-hidden="true"
                className={`grid size-5 place-items-center rounded-full border ${index < at ? 'border-set bg-set text-[#0c1522]' : index === at ? 'border-set text-set' : 'border-rule text-muted'}`}
              >
                {index < at ? '✓' : index + 1}
              </span>
              <span className={index === at ? 'text-ink' : 'text-muted'}>{STEP_LABEL[each]}</span>
              {index < ONBOARDING_STEPS.length - 1 && <span aria-hidden="true" className="mx-1 h-px w-5 bg-rule" />}
            </li>
          ))}
        </ol>
        {children}
      </div>
    </main>
  );
}

type PlateProps = { title: string; lead: ReactNode; children?: ReactNode; footer?: ReactNode; onNext?: () => void; waiting?: boolean };
// onNext: the step's Continue. What was typed in its cards is tried and saved first; one refused or half filled keeps
// the trader on it. waiting: something else is needed before.
function Plate({ title, lead, children, footer, onNext, waiting = false }: PlateProps) {
  const [saves] = useState(() => new Set<() => Promise<boolean>>());
  const [busy, setBusy] = useState(false);
  const goOn = async () => {
    setBusy(true);
    let saved = true;
    // A copy: each card gives its save again at every render.
    for (const save of Array.from(saves)) saved = saved && (await save());
    setBusy(false);
    if (saved) onNext?.();
  };
  return (
    <section aria-label={title} className="bezel-plate grid gap-5 p-6 desk:p-8">
      <div className="grid gap-1.5">
        <h2 className="text-xl font-bold text-ink">{title}</h2>
        <p className="max-w-prose text-sm text-ink-2">{lead}</p>
      </div>
      <StepSaves value={onNext ? saves : null}>{children}</StepSaves>
      {(footer || onNext) && (
        <div className="flex flex-wrap items-center justify-end gap-3">
          {footer}
          {onNext && (
            <button type="button" disabled={waiting || busy} className="btn btn-primary px-6 py-2.5" onClick={() => void goOn()}>
              {busy ? 'Checking…' : 'Continue'}
            </button>
          )}
        </div>
      )}
    </section>
  );
}

// Before the account: the welcome, then the account itself.
export function SetupScreen({ onCreated }: { onCreated: () => void }) {
  const [step, setStep] = useState<'welcome' | 'account'>('welcome');
  return step === 'welcome' ? <Welcome onNext={() => setStep('account')} /> : <AccountStep onBack={() => setStep('welcome')} onCreated={onCreated} />;
}

function Welcome({ onNext }: { onNext: () => void }) {
  return (
    <Panel step="welcome">
      <header className="grid justify-items-center gap-4 text-center">
        <Logo size={96} />
        <h1>
          <Wordmark className="text-[clamp(32px,9vw,46px)]" />
        </h1>
      </header>
      <Plate
        title="Welcome"
        lead="Your trading desk for Interactive Brokers, with the risk checked before every order. Setup takes two minutes."
        footer={
          <button type="button" autoFocus className="btn btn-primary px-6 py-2.5" onClick={onNext}>
            Get started
          </button>
        }
      />
    </Panel>
  );
}

function AccountStep({ onBack, onCreated }: { onBack: () => void; onCreated: () => void }) {
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [again, setAgain] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    if (password !== again) return setError('The two passwords differ.');
    setBusy(true);
    setError(null);
    postJson(API.setup, { name, password })
      // Signed in: the rest of the onboarding, from Alpaca's keys, comes over the desk.
      .then(() => {
        localStorage.setItem(STORAGE_KEY, JSON.stringify({ step: 'alpaca' } satisfies Onboarding));
        return putJson(`${API.prefs}/onboarding`, { step: 'alpaca' } satisfies Onboarding).catch(() => undefined);
      })
      .then(onCreated, (failure: unknown) => setError(errorText(failure)))
      .finally(() => setBusy(false));
  };
  return (
    <Panel step="account">
      <form onSubmit={submit} aria-busy={busy}>
        <Plate
          title="Your account"
          lead="This name and password protect access to the desk. Without them, the live account will not open."
          footer={
            <>
              <button type="button" className="btn btn-secondary" onClick={onBack}>
                Back
              </button>
              <button type="submit" className="btn btn-primary px-6 py-2.5">
                {busy ? 'Creating…' : 'Create my account'}
              </button>
            </>
          }
        >
          <div className="grid gap-3">
            <Field label="First name">
              <input autoFocus required maxLength={40} autoComplete="given-name" value={name} onChange={(event) => setName(event.target.value)} className="field py-2.5" />
            </Field>
            <div className="grid gap-3 desk:grid-cols-2">
              <Field label="Password" hint="At least 8 characters.">
                <input type="password" required minLength={8} autoComplete="new-password" value={password} onChange={(event) => setPassword(event.target.value)} className="field py-2.5" />
              </Field>
              <Field label="Confirm the password">
                <input type="password" required minLength={8} autoComplete="new-password" value={again} onChange={(event) => setAgain(event.target.value)} className="field py-2.5" />
              </Field>
            </div>
            <p role="alert" className="min-h-5 text-sm text-critical-ink">
              {error}
            </p>
          </div>
        </Plate>
      </form>
    </Panel>
  );
}

function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="grid gap-1.5">
      <span className="text-sm text-ink-2">
        {label}
        {hint && <span className="ml-2 text-2xs text-muted">{hint}</span>}
      </span>
      {children}
    </label>
  );
}

// After the account: the broker, the limits, the optional sources, then the summary. Each but the summary can wait.
export function OnboardingSteps({ limitConfig, onLimitsChanged }: { limitConfig: LimitConfig | null; onLimitsChanged: (config: LimitConfig) => void }) {
  const [{ step }, setOnboarding] = useOnboarding();
  const go = (next: Onboarding['step']) => setOnboarding({ step: next });
  if (step === 'done') return null;
  return (
    <div role="dialog" aria-modal="true" aria-label="Desk setup" className="fixed inset-0 z-[60]">
      {step === 'alpaca' && <AlpacaStep onNext={() => go('broker')} />}
      {step === 'broker' && <BrokerStep onBack={() => go('alpaca')} onNext={() => go('limits')} />}
      {step === 'limits' && <LimitsStep config={limitConfig} onChanged={onLimitsChanged} onBack={() => go('broker')} onNext={() => go('data')} />}
      {step === 'data' && <DataStep onBack={() => go('limits')} onNext={() => go('ready')} />}
      {step === 'ready' && <ReadyStep limitConfig={limitConfig} onBack={() => go('data')} onDone={() => go('done')} />}
    </div>
  );
}

// Alpaca's keys, which open the Simulation: optional, given later in Settings › Data as well.
function AlpacaStep({ onNext }: { onNext: () => void }) {
  return (
    <Panel step="alpaca">
      <Plate
        title="Alpaca keys"
        lead="Optional: without them, the desk trades on IBKR only. Leave them empty to add them later in Settings › Data."
        onNext={onNext}
      >
        <DataSourcesForm only="alpaca" />
      </Plate>
    </Panel>
  );
}

const BROKER_LEAD: Record<AccountChoice, string> = {
  sim: 'Practise on real US stock prices (Alpaca, 15 minutes delayed) with simulated money. No IBKR account needed.',
  paper: 'Your IBKR paper account, through IB Gateway: real prices, simulated money. The best place to practise your method.',
  live: 'Real money. It opens from the account menu, once you log in to IBKR in IB Gateway’s window.',
};

// `opened` false: no account is open yet, and one has to be for the steps after this one. Left for later (a trader with
// a real account alone), the page with no account and its menu takes over, and the steps go on once one is open.
function BrokerStep({ opened = true, onBack, onNext }: { opened?: boolean; onBack: () => void; onNext: () => void }) {
  return (
    <Panel step="broker">
      <Plate
        title="Your broker"
        lead={opened ? 'You can switch at any time from the account menu, top right.' : 'Open an account to go on. You can switch at any time from the account menu.'}
        onNext={onNext}
        waiting={!opened}
        footer={
          <>
            <button type="button" className="btn btn-secondary" onClick={onBack}>
              Back
            </button>
            {!opened && (
              <button type="button" className="btn btn-secondary" onClick={onNext}>
                Later
              </button>
            )}
          </>
        }
      >
        <BrokerChoice />
      </Plate>
    </Panel>
  );
}

// The three accounts as cards, the one open checked: a pick opens it and the page starts again on it. The Simulation
// waits for Alpaca's keys (keysBelow: their form is under the cards), the real account for the account menu, where its
// IBKR login window opens.
function BrokerChoice({ keysBelow = false }: { keysBelow?: boolean }) {
  const stack = useStack();
  const alpacaKeys = useDataSources()?.news.configured ?? false;
  const [session, setSession] = useState<SessionState | null>(null);
  const [switching, setSwitching] = useState<AccountChoice | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Asked until the engine is done opening the account, as the account menu does: minutes, the first time IB Gateway
  // connects. No answer, it is swapping its server. On the new account the page starts again, back at this step.
  const follow = async (mode: AccountChoice) => {
    setSwitching(mode);
    for (;;) {
      await new Promise((resolve) => setTimeout(resolve, 500));
      const next = await getJson<SessionState>(API.session).catch(() => null);
      if (!next || next.switching) continue;
      if (!next.failure) return location.reload();
      setError(next.failure);
      return setSwitching(null);
    }
  };
  useEffect(() => {
    getJson<SessionState>(API.session).then(
      (now) => {
        setSession(now);
        // The page reloaded while an account opens.
        if (now.switching) void follow(now.switching);
      },
      () => undefined,
    );
  }, []);
  const pick = (mode: AccountChoice) => {
    if (mode === session?.mode) return;
    setSwitching(mode);
    setError(null);
    postJson(API.accountSwitch, { mode }).then(
      () => follow(mode),
      (failure: unknown) => {
        setError(errorText(failure));
        setSwitching(null);
      },
    );
  };
  // Run by Docker Compose: the paper account opens once its login is given below.
  const ibkr = stack.status?.ibkr;
  const loggingIn = ibkr?.state === 'applying';
  let paperNote: string | null = 'Needs IB Gateway on the desk’s machine, installed with Docker Compose or ./setup.sh.';
  if (session?.mode === 'paper') paperNote = null;
  else if (loggingIn) paperNote = 'Opens once IBKR has taken its login, below.';
  else if (ibkr) paperNote = ibkr.configured ? 'Ready to open.' : 'Log in to it below first.';
  const cards: { mode: AccountChoice; available: boolean; note: string | null }[] = [
    { mode: 'sim', available: alpacaKeys, note: alpacaKeys ? null : keysBelow ? 'Needs free Alpaca keys, below.' : 'Needs Alpaca’s free keys, one step back.' },
    { mode: 'paper', available: !ibkr || (ibkr.configured && !loggingIn), note: paperNote },
    { mode: 'live', available: false, note: 'Later, from the account menu.' },
  ];
  return (
    <>
      <div role="radiogroup" aria-label="Desk account" className="grid gap-3 desk:grid-cols-3">
        {cards.map(({ mode, available, note }) => {
          const chosen = session?.mode === mode;
          return (
            <button
              key={mode}
              type="button"
              role="radio"
              aria-checked={chosen}
              disabled={!available || switching !== null}
              onClick={() => pick(mode)}
              className={`grid content-start gap-2 rounded-control border p-4 text-left transition-colors ${chosen ? 'border-set bg-[#13324a]' : 'border-rule hover:border-ink-2'} disabled:cursor-default ${available ? '' : 'opacity-70'}`}
            >
              <span className="flex items-center justify-between gap-2">
                <span className="font-bold text-ink">{MODE_COPY[mode].account}</span>
                {chosen && <span className="text-2xs text-set">{switching === null ? 'Chosen' : ''}</span>}
                {switching === mode && <span className="text-2xs text-muted">Switching…</span>}
              </span>
              <span className="text-2xs text-ink-2">{BROKER_LEAD[mode]}</span>
              {note && <span className="text-2xs text-muted">{note}</span>}
            </button>
          );
        })}
      </div>
      <IbkrLoginCard stack={stack} />
      {error && (
        <p role="alert" className="text-sm text-critical-ink">
          {error}
        </p>
      )}
    </>
  );
}

// The desk with no account open: no IBKR gateway answered and the Simulation has no Alpaca keys. The page says so and
// offers what opens one: the accounts, and Alpaca's keys right here; the account menu stays on top, for the real one. A
// desk just set up is walked through its steps instead, up to the broker's: the others come once an account is open.
export function NoAccount({ failure }: { failure: string | null }) {
  const [{ step }, setOnboarding] = useOnboarding();
  const keys = useRef<HTMLDivElement>(null);
  // The Simulation picked in the account menu without its keys: they are here.
  useEffect(() => {
    const show = () => keys.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    window.addEventListener(OPEN_SETTINGS, show);
    return () => window.removeEventListener(OPEN_SETTINGS, show);
  }, []);
  if (step === 'alpaca') return <AlpacaStep onNext={() => setOnboarding({ step: 'broker' })} />;
  if (step === 'broker') return <BrokerStep opened={false} onBack={() => setOnboarding({ step: 'alpaca' })} onNext={() => setOnboarding({ step: 'limits' })} />;
  return (
    <main className="cockpit login-panel relative grid h-full place-items-center-safe overflow-auto px-4 pt-20 pb-10">
      <Backdrop />
      <AccountMenu />
      <div className="relative grid w-full max-w-2xl gap-6">
        <Plate title="No account open" lead="Open the Simulation with free Alpaca keys below, or start IB Gateway for your paper account.">
          {failure && <p className="text-2xs whitespace-pre-line text-muted">{failure}</p>}
          <BrokerChoice keysBelow />
          <div ref={keys}>
            <DataSourcesForm only="alpaca" />
          </div>
        </Plate>
      </div>
    </main>
  );
}

const LIMIT_HINT: Record<LimitKind, string> = {
  TRADE_RISK_PCT: 'What a trade loses if its stop is hit, in % of equity. 1% is the common rule; start at 0.5%.',
  POSITION_PCT: 'How much of your equity one position may take.',
  DAY_LOSS_PCT: 'Once reached, the day is over: the desk tells you before every new order.',
  TRADES_PER_DAY: 'Against overtrading: past it, the desk asks you to stop.',
  MARGIN_CUSHION_PCT: 'The lower it gets, the closer IBKR is to closing your positions by force.',
};
const unitOf = (kind: LimitKind) => (kind === 'TRADES_PER_DAY' ? 'trades' : '%');
const ONBOARDING_REASON = "Set at the desk's setup.";

function LimitsStep({ config, onChanged, onBack, onNext }: { config: LimitConfig | null; onChanged: (config: LimitConfig) => void; onBack: () => void; onNext: () => void }) {
  const [typed, setTyped] = useState<Partial<Record<LimitKind, string>>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const valueOf = (kind: LimitKind) => typed[kind] ?? (config ? formatNumberText(config.limits[kind]) : '');
  const save = async () => {
    if (!config) return onNext();
    const changes: { kind: LimitKind; value: number }[] = [];
    for (const kind of LIMIT_KINDS) {
      if (typed[kind] === undefined) continue;
      const value = parseDecimal(typed[kind]);
      if (value === null) return setError(t('{limit}: invalid value.', { limit: LIMIT_COPY[kind] }));
      if (value !== config.limits[kind]) changes.push({ kind, value });
    }
    setBusy(true);
    setError(null);
    try {
      let latest = config;
      for (const change of changes) latest = await putJson<LimitConfig>(API.limits, { ...change, reason: ONBOARDING_REASON });
      onChanged(latest);
      onNext();
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Panel step="limits">
      <Plate
        title="Your risk limits"
        lead="Before every order, the desk warns you if it goes past one. These starting values are cautious; change them any time in Rules."
        footer={
          <>
            <button type="button" className="btn btn-secondary" onClick={onBack}>
              Back
            </button>
            <button type="button" className="btn btn-secondary" onClick={onNext}>
              Later
            </button>
            <button type="button" disabled={busy} className="btn btn-primary px-6 py-2.5" onClick={() => void save()}>
              {busy ? 'Saving…' : 'Continue'}
            </button>
          </>
        }
      >
        <div className="grid gap-3">
          {LIMIT_KINDS.map((kind) => (
            <label key={kind} className="grid grid-cols-[1fr_auto] items-center gap-x-4 gap-y-0.5">
              <span className="text-sm text-ink">
                {LIMIT_COPY[kind]}
                <span className="ml-1 text-2xs text-muted">{FLOOR_LIMITS.has(kind) ? '(minimum)' : '(maximum)'}</span>
              </span>
              <span className="row-span-2 flex items-center gap-2">
                <input
                  inputMode="decimal"
                  aria-label={LIMIT_COPY[kind]}
                  value={valueOf(kind)}
                  onChange={(event) => setTyped((current) => ({ ...current, [kind]: event.target.value }))}
                  className="field w-20 py-1.5 text-right tabular-nums"
                />
                <span className="w-12 text-2xs text-muted">{unitOf(kind)}</span>
              </span>
              <span className="text-2xs text-muted">{LIMIT_HINT[kind]}</span>
            </label>
          ))}
          {error && (
            <p role="alert" className="text-sm text-critical-ink">
              {error}
            </p>
          )}
        </div>
      </Plate>
    </Panel>
  );
}

function DataStep({ onBack, onNext }: { onBack: () => void; onNext: () => void }) {
  const webhook = useEngineData<WebhookStatus>(API.webhookSettings);
  return (
    <Panel step="data">
      <Plate
        title="Data, Hermes and alerts"
        lead="Optional: you can do this later in Settings. The keys stay on your machine."
        onNext={onNext}
        footer={
          <button type="button" className="btn btn-secondary" onClick={onBack}>
            Back
          </button>
        }
      >
        <DataSourcesForm only="eulerpool" />
        <HermesCard />
        <WebhookForm webhook={webhook} />
      </Plate>
    </Panel>
  );
}

const isLinked = (hermes: HermesSettings | null) => hermes?.mcp.status.lastCallAt != null;
// Hermes on the summary: what Docker Compose says of him where it runs him, else whether he has ever called the desk.
function hermesRow(stack: StackStatus | null, hermes: HermesSettings | null): { value: string; on: boolean } {
  if (stack && !stack.hermes.configured) return { value: 'No key', on: false };
  if (stack?.hermes.state === 'failed') return { value: 'Failed: Settings › Hermes', on: false };
  if (isLinked(hermes) && stack?.hermes.state !== 'applying') return { value: 'Connected', on: true };
  return stack ? { value: 'Starting, a few minutes…', on: false } : { value: 'Not connected yet', on: false };
}

// Hermes, the AI assistant: its own container on the machine, with the trader's Claude key; the desk says whether he is
// there and where to start, or takes his keys when Docker Compose runs it all.
function HermesCard() {
  const stack = useStack();
  const [hermes, setHermes] = useState<HermesSettings | null>(null);
  useEffect(() => void getJson<HermesSettings>(API.hermesSettings).then(setHermes, () => undefined), []);
  const linked = isLinked(hermes);
  return (
    <section aria-label="Hermes" className="grid content-start gap-2 rounded-control border border-rule p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-bold text-ink">Hermes, the AI assistant</h3>
        <span className={`rounded-full border px-2 py-0.5 text-2xs ${linked ? 'border-good/50 text-good-ink' : 'border-rule text-muted'}`}>{linked ? 'Connected' : 'Not connected yet'}</span>
      </div>
      <p className="text-2xs text-ink-2">He reads the chart with you, prepares your orders by voice and coaches you. He runs on your machine, on your Claude API key.</p>
      {stack.status && <HermesKeysCards stack={stack} />}
      {!linked && !stack.status && (
        <p className="text-2xs text-muted">
          He installs with the desk, through Docker Compose or ./setup.sh.{' '}
          <a href="https://github.com/hivian/flight-desk/blob/main/docs/HERMES.md" target="_blank" rel="noreferrer" className="text-set underline">
            The Hermes guide
          </a>
        </p>
      )}
    </section>
  );
}

function ReadyStep({ limitConfig, onBack, onDone }: { limitConfig: LimitConfig | null; onBack: () => void; onDone: () => void }) {
  const [session, setSession] = useState<SessionState | null>(null);
  const [data, setData] = useState<DataSourcesStatus | null>(null);
  const [hermes, setHermes] = useState<HermesSettings | null>(null);
  const [webhook, setWebhook] = useState<WebhookStatus | null>(null);
  const stack = useStack().status;
  useEffect(() => {
    void getJson<HermesSettings>(API.hermesSettings).then(setHermes, () => undefined);
    void getJson<SessionState>(API.session).then(setSession, () => undefined);
    void getJson<DataSourcesStatus>(API.dataSettings).then(setData, () => undefined);
    void getJson<WebhookStatus>(API.webhookSettings).then(setWebhook, () => undefined);
  }, []);
  const rows: { label: string; value: string; on: boolean }[] = [
    { label: 'Account', value: session?.name ?? '…', on: true },
    { label: 'Broker', value: session?.mode ? MODE_COPY[session.mode].account : '…', on: true },
    { label: 'Risk per trade', value: limitConfig ? formatPct(limitConfig.limits.TRADE_RISK_PCT, 2) : '…', on: true },
    { label: 'Alpaca keys', value: data?.news.configured ? 'On' : 'Off', on: data?.news.configured ?? false },
    { label: 'Fundamentals', value: data?.fundamentals.configured ? 'On' : 'Off', on: data?.fundamentals.configured ?? false },
    { label: 'Hermes', ...hermesRow(stack, hermes) },
    { label: 'Webhook', value: webhook?.configured ? 'On' : 'Off', on: webhook?.configured ?? false },
  ];
  return (
    <Panel step="ready">
      <Plate
        title={session?.name ? t('All set, {name}.', { name: session.name }) : 'All set.'}
        lead="You can change all of this later in Settings and Rules."
        footer={
          <>
            <button type="button" className="btn btn-secondary" onClick={onBack}>
              Back
            </button>
            <button type="button" autoFocus className="btn btn-primary px-6 py-2.5" onClick={onDone}>
              Open the desk
            </button>
          </>
        }
      >
        <dl className="grid gap-2">
          {rows.map(({ label, value, on }) => (
            <div key={label} className="flex items-center justify-between gap-4 border-b border-rule-strong pb-2 text-sm">
              <dt className="text-ink-2">{label}</dt>
              <dd className={on ? 'text-ink' : 'text-muted'}>{value}</dd>
            </div>
          ))}
        </dl>
      </Plate>
    </Panel>
  );
}
