import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { API } from '../../../shared/api.ts';
import { t } from '../../../shared/text.ts';
import { LIMIT_COPY, MODE_COPY } from '../../../shared/copy.ts';
import { z } from 'zod';
import { ACCOUNT_CHOICES, FLOOR_LIMITS, LIMIT_KINDS, type AccountChoice, type DataSourcesStatus, type DeskAccountChange, type HermesSettings, type LimitConfig, type LimitKind, type SessionState, type StackStatus, type WebhookStatus } from '../../../shared/schemas.ts';
import { ApiError, errorText, getJson, postJson, putJson } from '../api.ts';
import { formatNumberText, formatPct, parseDecimal } from '../format.ts';
import { setIncognito } from '../incognito.ts';
import { DataSourcesForm, StepSaves, useDataSources } from '../settings/DataSourcesForm.tsx';
import { HermesKeysCards, IbkrLoginCard, useStack } from '../settings/StackForms.tsx';
import { WebhookForm } from '../settings/WebhookForm.tsx';
import { setThemeChoice } from '../theme.ts';
import { useEngineData } from '../use-engine.ts';
import { useRemotePrefs } from '../use-remote-prefs.ts';
import { LiveLogin, liveLoginUnderWay, pickedHere } from './AccountSwitcher.tsx';
import { Backdrop } from './Backdrop.tsx';
import { AccountName, Logo, Wordmark } from './Brand.tsx';

// The desk's first opening, from the welcome to the chart: the account (a first name and a password: the one account of
// this desk), then the broker, the limits and the optional sources. The first two come before the account exists, on the
// night panel of the login screen; the others once signed in, over the desk, kept as a preference so that a reload comes
// back to the same step. On each step one white button, at the same place, goes on; Back leads up to the welcome.
const ONBOARDING_STEPS = ['welcome', 'account', 'broker', 'limits', 'data', 'ready'] as const;
type Step = (typeof ONBOARDING_STEPS)[number];
const STEP_LABEL: Record<Step, string> = {
  welcome: 'Welcome',
  account: 'Account',
  broker: 'Broker',
  limits: 'Limits',
  data: 'Data',
  ready: 'Ready',
};

// The preference: the step reached, or done; the first two when the trader came back to them. A desk set up before the
// onboarding has none: done.
const STORAGE_KEY = 'flight-desk:onboarding';
const Onboarding = z.object({ step: z.enum(['welcome', 'account', 'broker', 'limits', 'data', 'ready', 'done']) });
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
// Kept before the page starts again on another server: for this browser and the engine.
const keepStep = (step: Onboarding['step']) => {
  localStorage.setItem(STORAGE_KEY, JSON.stringify({ step } satisfies Onboarding));
  return putJson(`${API.prefs}/onboarding`, { step } satisfies Onboarding).catch(() => undefined);
};
const useOnboarding = () => useRemotePrefs<Onboarding>('onboarding', STORAGE_KEY, load, parse);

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

type PlateProps = { title: string; lead: ReactNode; children?: ReactNode; footer?: ReactNode; onNext?: () => void; next?: string; waiting?: boolean };
// onNext: the step's one button, `next` its words. What was typed in its cards is tried and saved first; one refused or
// half filled keeps the trader on it. waiting: something is under way, said by the button.
function Plate({ title, lead, children, footer, onNext, next = 'Continue', waiting = false }: PlateProps) {
  const [saves] = useState(() => new Set<() => Promise<boolean>>());
  const [busy, setBusy] = useState(false);
  const goOn = async () => {
    if (busy || waiting) return;
    setBusy(true);
    let saved = true;
    // A copy: each card gives its save again at every render. All are tried, so every refusal is said at once.
    for (const save of Array.from(saves)) saved = (await save()) && saved;
    setBusy(false);
    if (saved) onNext?.();
  };
  return (
    <section aria-label={title} className="bezel-plate grid gap-5 p-6 desk:p-8">
      <div className="grid gap-1.5">
        <h2 className="text-xl font-bold text-ink">{title}</h2>
        <p className="max-w-prose text-sm text-ink-2">{lead}</p>
      </div>
      <StepSaves value={onNext ? { saves, goOn: () => void goOn() } : null}>{children}</StepSaves>
      {(footer || onNext) && (
        <div className="flex flex-wrap items-center justify-end gap-3">
          {footer}
          {onNext && (
            <button type="button" disabled={busy || waiting} className="btn btn-primary px-6 py-2.5" onClick={() => void goOn()}>
              {busy && !waiting ? 'Checking…' : next}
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
  return step === 'welcome' ? <Welcome onNext={() => setStep('account')} /> : <AccountStep onBack={() => setStep('welcome')} onDone={onCreated} />;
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
        lead="Your trading desk for Interactive Brokers. Setup takes two minutes."
        footer={
          <button type="button" autoFocus className="btn btn-primary px-6 py-2.5" onClick={onNext}>
            Get started
          </button>
        }
      />
    </Panel>
  );
}

// The account created, then corrected by who comes back to it: its name, and its password with the current one.
function AccountStep({ created = false, onBack, onDone }: { created?: boolean; onBack: () => void; onDone: () => void }) {
  const [name, setName] = useState('');
  const [current, setCurrent] = useState('');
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
    const send = created
      ? putJson(API.deskAccount, { name, ...(password && { password, current }) } satisfies DeskAccountChange)
      : postJson(API.setup, { name, password });
    send
      // Signed in: the rest of the onboarding, from the broker, comes over the desk.
      .then(() => {
        if (created) return;
        // A desk just made starts afresh: what this browser kept of one made before at the same address (its theme, its
        // plans, its chart) is not this one's.
        localStorage.clear();
        setThemeChoice('dark');
        setIncognito(false);
        return keepStep('broker');
      })
      .then(onDone, (failure: unknown) => setError(errorText(failure)))
      .finally(() => setBusy(false));
  };
  useEffect(() => {
    if (created) getJson<SessionState>(API.session).then((session) => setName(session.name ?? ''), () => undefined);
  }, [created]);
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
                {created ? 'Continue' : busy ? 'Creating…' : 'Create my account'}
              </button>
            </>
          }
        >
          <div className="grid gap-3">
            <Field label="First name">
              <input autoFocus required maxLength={40} autoComplete="given-name" value={name} onChange={(event) => setName(event.target.value)} className="field py-2.5" />
            </Field>
            <div className="grid gap-3 desk:grid-cols-2">
              <Field label={created ? 'New password' : 'Password'} hint={created ? 'Empty: yours is kept.' : 'At least 8 characters.'}>
                <input type="password" required={!created} minLength={8} autoComplete="new-password" value={password} onChange={(event) => setPassword(event.target.value)} className="field py-2.5" />
              </Field>
              <Field label="Confirm the password">
                <input type="password" required={!created || password !== ''} minLength={8} autoComplete="new-password" value={again} onChange={(event) => setAgain(event.target.value)} className="field py-2.5" />
              </Field>
            </div>
            {created && password && (
              <Field label="Current password">
                <input type="password" required autoComplete="current-password" value={current} onChange={(event) => setCurrent(event.target.value)} className="field py-2.5" />
              </Field>
            )}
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

// The steps up to the broker's, for who is signed in: each one back leads to the one before, up to the welcome.
function FirstSteps({ step, go }: { step: Onboarding['step']; go: (step: Onboarding['step']) => void }) {
  if (step === 'welcome') return <Welcome onNext={() => go('account')} />;
  if (step === 'account') return <AccountStep created onBack={() => go('welcome')} onDone={() => go('broker')} />;
  return <BrokerStep onBack={() => go('account')} onNext={() => go('limits')} />;
}

// After the account: the broker, the limits, the optional sources, then the summary.
export function OnboardingSteps({ limitConfig, onLimitsChanged }: { limitConfig: LimitConfig | null; onLimitsChanged: (config: LimitConfig) => void }) {
  const [{ step }, setOnboarding] = useOnboarding();
  const go = (next: Onboarding['step']) => setOnboarding({ step: next });
  if (step === 'done') return null;
  return (
    <div role="dialog" aria-modal="true" aria-label="Desk setup" className="fixed inset-0 z-[60]">
      {(step === 'welcome' || step === 'account' || step === 'broker') && <FirstSteps step={step} go={go} />}
      {step === 'limits' && <LimitsStep config={limitConfig} onChanged={onLimitsChanged} onBack={() => go('broker')} onNext={() => go('data')} />}
      {step === 'data' && <DataStep onBack={() => go('limits')} onNext={() => go('ready')} />}
      {step === 'ready' && <ReadyStep limitConfig={limitConfig} onBack={() => go('data')} onDone={() => go('done')} />}
    </div>
  );
}

const BROKER_LEAD: Record<AccountChoice, string> = {
  sim: 'Practise on real US stock prices (Alpaca, 15 minutes delayed) with simulated money. No IBKR account needed.',
  paper: 'Your IBKR demo account, through IB Gateway: real prices, simulated money. The best place to practise your method.',
  live: 'Real money. You log in to IBKR yourself, in IB Gateway’s window.',
};

const BROKER_OPEN: Record<AccountChoice, string> = { sim: 'Open the Simulation', paper: 'Open the demo account', live: 'Open the live account' };

function BrokerStep({ onBack, onNext }: { onBack: () => void; onNext: () => void }) {
  return (
    <Panel step="broker">
      <BrokerPlate title="Your broker" lead="Pick the account the desk opens on. You can switch at any time." onBack={onBack} onNext={onNext} onOpened={() => keepStep('limits')} />
    </Panel>
  );
}

// The three accounts as cards: the one picked says below what it is missing (Alpaca's keys for the Simulation, its IBKR
// login for the paper account), and the plate's button opens it; the real one through IB Gateway's window, for its
// login. Open, the page starts again on it. failure: why none opened at the start, once one had what it needs.
type BrokerPlateProps = { title: string; lead: string; failure?: string | null; onBack?: () => void; onNext?: () => void; onOpened?: () => Promise<unknown> };
function BrokerPlate({ title, lead, failure = null, onBack, onNext, onOpened }: BrokerPlateProps) {
  const stack = useStack();
  const alpacaKeys = useDataSources()?.news.configured ?? false;
  const [session, setSession] = useState<SessionState | null>(null);
  const [asked, setAsked] = useState<AccountChoice | null>(null);
  const [switching, setSwitching] = useState<AccountChoice | null>(null);
  const [loggingIn, setLoggingIn] = useState(() => liveLoginUnderWay() !== null);
  const [error, setError] = useState<string | null>(null);
  // Left for another step while the account opens: the page still starts again on it, at the step the trader is on.
  const left = useRef(false);
  useEffect(
    () => () => {
      left.current = true;
    },
    [],
  );
  // Asked until the engine is done opening the account, as the account menu does: minutes, the first time IB Gateway
  // connects. No answer, it is swapping its server.
  const follow = async (mode: AccountChoice) => {
    pickedHere.account = mode;
    setAsked(mode);
    setSwitching(mode);
    for (;;) {
      await new Promise((resolve) => setTimeout(resolve, 500));
      const next = await getJson<SessionState>(API.session).catch(() => null);
      if (!next || next.switching) continue;
      if (!next.failure) {
        if (!left.current) await onOpened?.();
        return location.reload();
      }
      pickedHere.account = null;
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
  const open = (mode: AccountChoice) => {
    setAsked(mode);
    setSwitching(mode);
    setError(null);
    postJson(API.accountSwitch, { mode, confirmLive: mode === 'live' }).then(
      () => follow(mode),
      (failure: unknown) => {
        setSwitching(null);
        if (failure instanceof ApiError && failure.body.needsLogin) setLoggingIn(true);
        else setError(errorText(failure));
      },
    );
  };
  // Run by Docker Compose: IB Gateway logs in to the paper account, which then opens by itself, unless another was
  // picked meanwhile.
  const ibkr = stack.status?.ibkr;
  const paperLogin = ibkr?.state === 'applying';
  const loginFailed = ibkr?.state === 'failed';
  const noLogin = ibkr !== undefined && (!ibkr.configured || loginFailed);
  // A login that failed, found by a page just loaded: picked, for its reason to show and another to be given.
  useEffect(() => {
    if (loginFailed) setAsked((now) => now ?? 'paper');
  }, [loginFailed]);
  const awaited = useRef(false);
  useEffect(() => {
    if (awaited.current && !paperLogin && !noLogin && (asked ?? session?.mode ?? 'paper') === 'paper') open('paper');
    awaited.current = paperLogin;
  }, [paperLogin]);
  let paperNeeds: string | null = null;
  if (noLogin) paperNeeds = 'Needs your IBKR demo login.';
  else if (!ibkr && session && session.mode !== 'paper') paperNeeds = 'Needs IB Gateway on the desk’s machine, installed with Docker Compose or ./setup.sh.';
  const needs: Record<AccountChoice, string | null> = { paper: paperNeeds, live: null, sim: alpacaKeys ? null : 'Needs free Alpaca keys.' };
  const picked = asked ?? session?.mode ?? (paperLogin ? 'paper' : null);
  const already = picked !== null && picked === session?.mode;
  // What the account picked asks for comes under the cards, below the edge of a phone: brought into view.
  const asks = useRef<HTMLDivElement>(null);
  useEffect(() => {
    asks.current?.scrollIntoView?.({ block: 'nearest' });
  }, [asked]);
  let next = 'Continue';
  if (switching) next = 'Opening…';
  else if (picked === 'paper' && paperLogin) next = 'Logging in…';
  else if (picked === 'paper' && noLogin) next = 'Log in';
  else if (picked && !already) next = BROKER_OPEN[picked];
  return (
    <>
      <Plate
        title={title}
        lead={lead}
        next={next}
        waiting={switching !== null || (picked === 'paper' && paperLogin)}
        onNext={picked ? () => (already ? onNext?.() : open(picked)) : undefined}
        footer={
          onBack && (
            <button type="button" className="btn btn-secondary" onClick={onBack}>
              Back
            </button>
          )
        }
      >
        {failure && !(noLogin && !alpacaKeys) && <p className="text-2xs whitespace-pre-line text-muted">{failure}</p>}
        <div role="radiogroup" aria-label="Desk account" className="grid gap-3 desk:grid-cols-3">
          {ACCOUNT_CHOICES.map((mode) => (
            <button
              key={mode}
              type="button"
              role="radio"
              aria-checked={picked === mode}
              disabled={switching !== null}
              onClick={() => {
                setAsked(mode);
                setError(null);
              }}
              className={`grid content-start gap-2 rounded-control border p-4 text-left transition-colors ${picked === mode ? 'border-set bg-[#13324a]' : 'border-rule hover:border-ink-2'} disabled:cursor-default`}
            >
              <span className="flex items-center justify-between gap-2">
                <span className="font-bold text-ink">
                  <AccountName mode={mode} />
                </span>
                <span aria-hidden="true" className={`grid size-4 place-items-center rounded-full border ${picked === mode ? 'border-set' : 'border-ink-2'}`}>
                  {picked === mode && <span className="size-2 rounded-full bg-set" />}
                </span>
              </span>
              <span className="text-2xs text-ink-2">{BROKER_LEAD[mode]}</span>
              {needs[mode] && <span className="text-2xs text-muted">{needs[mode]}</span>}
            </button>
          ))}
        </div>
        {!already && ((picked === 'sim' && !alpacaKeys) || (picked === 'paper' && ibkr)) && (
          <div ref={asks} className="scroll-mb-24">
            {picked === 'sim' ? <DataSourcesForm only="alpaca" forSimulation /> : <IbkrLoginCard stack={stack} />}
          </div>
        )}
        {error && !loggingIn && (
          <p role="alert" className="text-sm text-critical-ink">
            {error}
          </p>
        )}
      </Plate>
      {loggingIn && (
        <LiveLogin
          error={error}
          onClose={() => {
            setLoggingIn(false);
            setError(null);
          }}
          onWaiting={() => setError(null)}
          onReady={() => {
            setLoggingIn(false);
            open('live');
          }}
          onFailed={(failure) => setError(errorText(failure))}
        />
      )}
    </>
  );
}

// The desk with no account open: a desk just set up is at its broker's step; one set up before (its gateway stopped, its
// keys taken off) is told so, with the same choice.
export function NoAccount({ failure }: { failure: string | null }) {
  const [{ step }, setOnboarding] = useOnboarding();
  if (step !== 'done') return <FirstSteps step={step} go={(next) => setOnboarding({ step: next })} />;
  return (
    <main className="cockpit login-panel relative grid h-full place-items-center-safe overflow-auto px-4 py-10">
      <Backdrop />
      <div className="relative grid w-full max-w-2xl gap-6">
        <BrokerPlate title="No account open" lead="Pick one to open the desk." failure={failure} />
      </div>
    </main>
  );
}

const LIMIT_HINT: Record<LimitKind, string> = {
  TRADE_RISK_PCT: 'What a trade loses if its stop is hit, in % of equity. 1% is the common rule.',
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
  // Alpaca's keys, for the news: not asked again of who gave them for the Simulation, a step back.
  const sources = useDataSources();
  const [given, setGiven] = useState<boolean | null>(null);
  if (sources && given === null) setGiven(sources.news.configured);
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
        {given === false && <DataSourcesForm only="alpaca" />}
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
  return stack ? { value: 'Ready in a few minutes', on: false } : { value: 'Not connected yet', on: false };
}

// Hermes, the AI assistant: his Claude key where Docker Compose runs him, else whether he is there and where to start.
function HermesCard() {
  const stack = useStack();
  const [hermes, setHermes] = useState<HermesSettings | null>(null);
  useEffect(() => void getJson<HermesSettings>(API.hermesSettings).then(setHermes, () => undefined), []);
  if (stack.status) return <HermesKeysCards stack={stack} title={HERMES.title} adds={HERMES.adds} label="Claude API key" />;
  const linked = isLinked(hermes);
  return (
    <section aria-label={HERMES.title} className="grid content-start gap-2 rounded-control border border-rule p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-bold text-ink">{HERMES.title}</h3>
        <span className={`rounded-full border px-2 py-0.5 text-2xs ${linked ? 'border-good/50 text-good-ink' : 'border-rule text-muted'}`}>{linked ? 'Connected' : 'Not connected yet'}</span>
      </div>
      <p className="text-2xs text-ink-2">{HERMES.adds}</p>
      {!linked && (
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
const HERMES = {
  title: 'Hermes, the AI assistant',
  adds: 'He reads the chart with you, prepares your orders by voice and coaches you. He runs on your machine and thinks with Claude: Anthropic bills what he uses to your account.',
};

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
    { label: 'News', value: data?.news.configured ? 'On' : 'Off', on: data?.news.configured ?? false },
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
