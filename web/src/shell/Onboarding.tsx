import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { API } from '../../../shared/api.ts';
import { LIMIT_COPY, MODE_COPY } from '../../../shared/copy.ts';
import { LANGUAGES, msg, t, translated, type Language } from '../../../shared/i18n.ts';
import { z } from 'zod';
import { FLOOR_LIMITS, LIMIT_KINDS, type AccountChoice, type DataSourcesStatus, type HermesSettings, type LimitConfig, type LimitKind, type SessionState, type StackStatus } from '../../../shared/schemas.ts';
import { errorText, getJson, postJson, putJson } from '../api.ts';
import { formatNumberText, formatPct, parseDecimal } from '../format.ts';
import { previewLanguage, syncLanguageWithEngine, useLanguage } from '../language.ts';
import { DataSourcesForm, useDataSources } from '../settings/DataSourcesForm.tsx';
import { HermesKeysCards, IbkrLoginCard, useStack } from '../settings/StackForms.tsx';
import { THEME_CHOICES, setThemeChoice, useThemeChoice, type ThemeChoice } from '../theme.ts';
import { Segmented } from '../ui.tsx';
import { useRemotePrefs } from '../use-remote-prefs.ts';
import { AccountSwitcher } from './AccountSwitcher.tsx';
import { Backdrop } from './Backdrop.tsx';
import { Logo, Wordmark } from './Brand.tsx';
import { OPEN_SETTINGS } from './open-settings.ts';

// The desk's first opening, from the welcome to the chart: the language and the look, the account (a first name and a
// password: the one account of this desk), then Alpaca's keys (the Simulation's market), the broker, the limits and
// the optional sources, each of these four to be left for later. The first two come before the account exists, on the
// night panel of the login screen; the others once signed in, over the desk, kept as a preference so that a reload
// comes back to the same step.
const ONBOARDING_STEPS = ['welcome', 'account', 'alpaca', 'broker', 'limits', 'data', 'ready'] as const;
type Step = (typeof ONBOARDING_STEPS)[number];
const STEP_LABEL = translated<Record<Step, string>>({
  welcome: msg('Bienvenue'),
  account: msg('Compte'),
  alpaca: msg('Alpaca'),
  broker: msg('Courtier'),
  limits: msg('Limites'),
  data: msg('Données'),
  ready: msg('Prêt'),
});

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

const LANGUAGE_NAMES: Record<Language, string> = { fr: 'Français', en: 'English' };

// The account menu on the pages with no account open: the only way to the real one. The page below leaves its height free.
const AccountMenu = () => (
  <div className="absolute top-3 right-4 z-10">
    <AccountSwitcher mode={null} connected={false} />
  </div>
);

// The panel every step stands on: the night sky, the steps on top, the step's plate.
function Panel({ step, menu = false, children }: { step: Step; menu?: boolean; children: ReactNode }) {
  const at = ONBOARDING_STEPS.indexOf(step);
  return (
    <main className={`cockpit login-panel relative grid h-full place-items-center-safe overflow-auto px-4 pb-10 ${menu ? 'pt-20' : 'pt-10'}`}>
      <Backdrop />
      {menu && <AccountMenu />}
      <div className="relative grid w-full max-w-2xl gap-6">
        <ol aria-label={t('Étapes de la mise en route')} className="flex flex-wrap justify-center gap-x-1 gap-y-2 text-2xs">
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

function Plate({ title, lead, children, footer }: { title: string; lead: ReactNode; children?: ReactNode; footer?: ReactNode }) {
  return (
    <section aria-label={title} className="bezel-plate grid gap-5 p-6 desk:p-8">
      <div className="grid gap-1.5">
        <h2 className="text-xl font-bold text-ink">{title}</h2>
        <p className="max-w-prose text-sm text-ink-2">{lead}</p>
      </div>
      {children}
      {footer && <div className="flex flex-wrap items-center justify-end gap-3">{footer}</div>}
    </section>
  );
}

// Before the account: the welcome (language, look), then the account itself.
export function SetupScreen({ onCreated }: { onCreated: () => void }) {
  const [step, setStep] = useState<'welcome' | 'account'>('welcome');
  return step === 'welcome' ? <Welcome onNext={() => setStep('account')} /> : <AccountStep onBack={() => setStep('welcome')} onCreated={onCreated} />;
}

function Welcome({ onNext }: { onNext: () => void }) {
  const language = useLanguage();
  const theme = useThemeChoice();
  return (
    <Panel step="welcome">
      <header className="grid justify-items-center gap-4 text-center">
        <Logo size={96} />
        <h1>
          <Wordmark className="text-[clamp(32px,9vw,46px)]" />
        </h1>
      </header>
      <Plate
        title={t('Bienvenue')}
        lead={t('Ton poste de trading pour Interactive Brokers, le risque vérifié avant chaque ordre. La mise en route prend deux minutes.')}
        footer={
          <button type="button" autoFocus className="btn btn-primary px-6 py-2.5" onClick={onNext}>
            {t('Commencer')}
          </button>
        }
      >
        <div className="grid gap-4 desk:grid-cols-2">
          <Segmented label={t('Langue')} options={LANGUAGES.map((value) => ({ value, label: LANGUAGE_NAMES[value] }))} value={language} onChange={previewLanguage} />
          <Segmented label={t('Thème')} options={(Object.keys(THEME_CHOICES) as ThemeChoice[]).map((value) => ({ value, label: THEME_CHOICES[value] }))} value={theme} onChange={setThemeChoice} />
        </div>
      </Plate>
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
    if (password !== again) return setError(t('Les deux mots de passe diffèrent.'));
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
          title={t('Ton compte')}
          lead={t('Ce prénom et ce mot de passe protègent l’accès au poste. Sans eux, le compte réel ne s’ouvre pas.')}
          footer={
            <>
              <button type="button" className="btn btn-secondary" onClick={onBack}>
                {t('Retour')}
              </button>
              <button type="submit" className="btn btn-primary px-6 py-2.5">
                {busy ? t('Création…') : t('Créer mon compte')}
              </button>
            </>
          }
        >
          <div className="grid gap-3">
            <Field label={t('Prénom')}>
              <input autoFocus required maxLength={40} autoComplete="given-name" value={name} onChange={(event) => setName(event.target.value)} className="field py-2.5" />
            </Field>
            <div className="grid gap-3 desk:grid-cols-2">
              <Field label={t('Mot de passe')} hint={t('8 caractères au moins.')}>
                <input type="password" required minLength={8} autoComplete="new-password" value={password} onChange={(event) => setPassword(event.target.value)} className="field py-2.5" />
              </Field>
              <Field label={t('Confirme le mot de passe')}>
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
    <div role="dialog" aria-modal="true" aria-label={t('Mise en route du poste')} className="fixed inset-0 z-[60]">
      {step === 'alpaca' && <AlpacaStep onNext={() => go('broker')} />}
      {step === 'broker' && <BrokerStep onBack={() => go('alpaca')} onNext={() => go('limits')} />}
      {step === 'limits' && <LimitsStep config={limitConfig} onChanged={onLimitsChanged} onBack={() => go('broker')} onNext={() => go('data')} />}
      {step === 'data' && <DataStep onBack={() => go('limits')} onNext={() => go('ready')} />}
      {step === 'ready' && <ReadyStep limitConfig={limitConfig} onBack={() => go('data')} onDone={() => go('done')} />}
    </div>
  );
}

// Alpaca's keys, which open the Simulation: optional, plainly skipped, given later in Réglages › Données as well.
function AlpacaStep({ menu, onNext }: { menu?: boolean; onNext: () => void }) {
  const configured = useDataSources()?.news.configured ?? false;
  return (
    <Panel step="alpaca" menu={menu}>
      <Plate
        title={t('Clés Alpaca')}
        lead={t('Facultatif : sans elles, le poste trade sur IBKR seul. Tu pourras les ajouter plus tard dans Réglages › Données.')}
        footer={
          <>
            {!configured && (
              <button type="button" className="btn btn-secondary" onClick={onNext}>
                {t('Plus tard')}
              </button>
            )}
            <button type="button" className="btn btn-primary px-6 py-2.5" onClick={onNext}>
              {t('Continuer')}
            </button>
          </>
        }
      >
        <DataSourcesForm only="alpaca" />
      </Plate>
    </Panel>
  );
}

const BROKER_LEAD = translated<Record<AccountChoice, string>>({
  sim: msg('S’entraîner sur les vrais cours des actions US (Alpaca, différés de 15 min), avec de l’argent fictif. Aucun compte IBKR à ouvrir.'),
  paper: msg('Ton compte démo chez IBKR, par IB Gateway : de vrais cours, de l’argent fictif. Le meilleur endroit pour roder ta méthode.'),
  live: msg('L’argent réel. Il s’ouvre depuis le menu du compte, en te connectant à IBKR dans la fenêtre d’IB Gateway.'),
});

// `opened` false: no account is open yet, and one has to be for the steps after this one.
function BrokerStep({ opened = true, onBack, onNext }: { opened?: boolean; onBack: () => void; onNext: () => void }) {
  return (
    <Panel step="broker" menu={!opened}>
      <Plate
        title={t('Ton courtier')}
        lead={opened ? t('Tu peux en changer à tout moment depuis le menu du compte, en haut à droite.') : t('Ouvre un compte pour continuer. Tu pourras en changer à tout moment depuis le menu en haut à droite.')}
        footer={
          <>
            <button type="button" className="btn btn-secondary" onClick={onBack}>
              {t('Retour')}
            </button>
            <button type="button" disabled={!opened} className="btn btn-primary px-6 py-2.5" onClick={onNext}>
              {t('Continuer')}
            </button>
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
  useEffect(() => void getJson<SessionState>(API.session).then(setSession, () => undefined), []);
  const pick = (mode: AccountChoice) => {
    if (mode === session?.mode) return;
    setSwitching(mode);
    setError(null);
    postJson(API.accountSwitch, { mode })
      .then(async () => {
        // The engine opens the account again: asked until it is on the one chosen.
        for (let tries = 0; tries < 40; tries++) {
          await new Promise((resolve) => setTimeout(resolve, 500));
          const next = await getJson<SessionState>(API.session).catch(() => null);
          if (next?.failure) return setError(next.failure);
          // On the new account: the page starts again on it, as the account menu does, back at this step.
          if (next?.mode === mode && !next.switching) return location.reload();
        }
      })
      .catch((failure: unknown) => setError(errorText(failure)))
      .finally(() => setSwitching(null));
  };
  // Run by Docker Compose: the paper account opens once its login is given below.
  const waitsForLogin = stack.status !== null && !stack.status.ibkr.configured;
  const cards: { mode: AccountChoice; available: boolean; note: string | null }[] = [
    { mode: 'sim', available: alpacaKeys, note: alpacaKeys ? null : keysBelow ? t('Demande les clés gratuites d’Alpaca, ci-dessous.') : t('Demande les clés gratuites d’Alpaca, à l’étape d’avant.') },
    { mode: 'paper', available: !waitsForLogin, note: waitsForLogin ? t('Donne d’abord ses identifiants, ci-dessous.') : session?.mode === 'paper' ? null : t('Demande IB Gateway sur la machine du poste, installé avec Docker Compose ou ./setup.sh.') },
    { mode: 'live', available: false, note: t('Ensuite, depuis le menu du compte.') },
  ];
  return (
    <>
      <div role="radiogroup" aria-label={t('Compte du poste')} className="grid gap-3 desk:grid-cols-3">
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
                {chosen && <span className="text-2xs text-set">{switching === null ? t('Choisi') : ''}</span>}
                {switching === mode && <span className="text-2xs text-muted">{t('Changement…')}</span>}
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
  // The language picked at the welcome, for the engine's own texts: App tells it otherwise, once an account is open.
  useEffect(() => void syncLanguageWithEngine(), []);
  const keys = useRef<HTMLDivElement>(null);
  // The Simulation picked in the account menu without its keys: they are here.
  useEffect(() => {
    const show = () => keys.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    window.addEventListener(OPEN_SETTINGS, show);
    return () => window.removeEventListener(OPEN_SETTINGS, show);
  }, []);
  if (step === 'alpaca') return <AlpacaStep menu onNext={() => setOnboarding({ step: 'broker' })} />;
  if (step === 'broker') return <BrokerStep opened={false} onBack={() => setOnboarding({ step: 'alpaca' })} onNext={() => undefined} />;
  return (
    <main className="cockpit login-panel relative grid h-full place-items-center-safe overflow-auto px-4 pt-20 pb-10">
      <Backdrop />
      <AccountMenu />
      <div className="relative grid w-full max-w-2xl gap-6">
        <Plate title={t('Aucun compte ouvert')} lead={t('Ouvre la Simulation avec les clés gratuites d’Alpaca ci-dessous, ou démarre IB Gateway pour ton compte démo.')}>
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

const LIMIT_HINT = translated<Record<LimitKind, string>>({
  TRADE_RISK_PCT: msg('Ce qu’un trade perd si son stop est touché, en % du capital. 1 % est la règle courante ; commence à 0,5 %.'),
  POSITION_PCT: msg('La part du capital qu’une position peut prendre.'),
  DAY_LOSS_PCT: msg('Atteinte, la journée est finie : le poste te le dit avant chaque nouvel ordre.'),
  TRADES_PER_DAY: msg('Contre le surtrading : au-delà, le poste te demande de t’arrêter.'),
  MARGIN_CUSHION_PCT: msg('Plus elle est basse, plus IBKR est près de fermer tes positions de force.'),
});
const unitOf = (kind: LimitKind) => (kind === 'TRADES_PER_DAY' ? t('trades') : '%');
const ONBOARDING_REASON = msg('Réglée à la mise en route du poste.');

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
      if (value === null) return setError(t('{limit} : valeur invalide.', { limit: LIMIT_COPY[kind] }));
      if (value !== config.limits[kind]) changes.push({ kind, value });
    }
    setBusy(true);
    setError(null);
    try {
      let latest = config;
      for (const change of changes) latest = await putJson<LimitConfig>(API.limits, { ...change, reason: t(ONBOARDING_REASON) });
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
        title={t('Tes limites de risque')}
        lead={t('Avant chaque ordre, le poste te prévient s’il en dépasse une. Ces valeurs de départ sont prudentes ; tu les changeras quand tu veux dans Règles.')}
        footer={
          <>
            <button type="button" className="btn btn-secondary" onClick={onBack}>
              {t('Retour')}
            </button>
            <button type="button" className="btn btn-secondary" onClick={onNext}>
              {t('Plus tard')}
            </button>
            <button type="button" disabled={busy} className="btn btn-primary px-6 py-2.5" onClick={() => void save()}>
              {busy ? t('Enregistrement…') : t('Continuer')}
            </button>
          </>
        }
      >
        <div className="grid gap-3">
          {LIMIT_KINDS.map((kind) => (
            <label key={kind} className="grid grid-cols-[1fr_auto] items-center gap-x-4 gap-y-0.5">
              <span className="text-sm text-ink">
                {LIMIT_COPY[kind]}
                <span className="ml-1 text-2xs text-muted">{FLOOR_LIMITS.has(kind) ? t('(minimum)') : t('(maximum)')}</span>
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
  return (
    <Panel step="data">
      <Plate
        title={t('Données et Hermes')}
        lead={t('Facultatif : tu pourras le faire plus tard dans Réglages. Les clés restent sur ta machine.')}
        footer={
          <>
            <button type="button" className="btn btn-secondary" onClick={onBack}>
              {t('Retour')}
            </button>
            <button type="button" className="btn btn-primary px-6 py-2.5" onClick={onNext}>
              {t('Continuer')}
            </button>
          </>
        }
      >
        <DataSourcesForm only="eulerpool" />
        <HermesCard />
      </Plate>
    </Panel>
  );
}

const isLinked = (hermes: HermesSettings | null) => hermes?.mcp.status.lastCallAt != null;
// Hermes on the summary: what Docker Compose says of him where it runs him, else whether he has ever called the desk.
function hermesRow(stack: StackStatus | null, hermes: HermesSettings | null): { value: string; on: boolean } {
  if (stack && !stack.hermes.configured) return { value: t('Sans clé'), on: false };
  if (stack?.hermes.state === 'failed') return { value: t('En échec : Réglages › Hermes'), on: false };
  if (isLinked(hermes) && stack?.hermes.state !== 'applying') return { value: t('Relié'), on: true };
  return stack ? { value: t('Il démarre, quelques minutes…'), on: false } : { value: t('Pas encore relié'), on: false };
}

// Hermes, the AI assistant: its own container on the machine, with the model provider the trader chose; the desk says whether he
// is there and where to start, or takes his keys when Docker Compose runs it all.
function HermesCard() {
  const stack = useStack();
  const [hermes, setHermes] = useState<HermesSettings | null>(null);
  useEffect(() => void getJson<HermesSettings>(API.hermesSettings).then(setHermes, () => undefined), []);
  const linked = isLinked(hermes);
  return (
    <section aria-label={t('Hermes')} className="grid content-start gap-2 rounded-control border border-rule p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-bold text-ink">{t('Hermes, l’assistant IA')}</h3>
        <span className={`rounded-full border px-2 py-0.5 text-2xs ${linked ? 'border-good/50 text-good-ink' : 'border-rule text-muted'}`}>{linked ? t('Relié') : t('Pas encore relié')}</span>
      </div>
      <p className="text-2xs text-ink-2">{t('Il lit le graphique avec toi, prépare tes ordres à la voix et te coache. Il tourne sur ta machine, avec le modèle de ton choix, payé à l’usage : Claude, OpenAI, OpenRouter, un modèle local…')}</p>
      {stack.status && <HermesKeysCards stack={stack} />}
      {!linked && !stack.status && (
        <p className="text-2xs text-muted">
          {t('Il s’installe avec le poste, par Docker Compose ou par ./setup.sh.')}{' '}
          <a href="https://github.com/hivian/flight-desk/blob/main/docs/HERMES.md" target="_blank" rel="noreferrer" className="text-set underline">
            {t('Le guide de Hermes')}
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
  const stack = useStack().status;
  useEffect(() => {
    void getJson<HermesSettings>(API.hermesSettings).then(setHermes, () => undefined);
    void getJson<SessionState>(API.session).then(setSession, () => undefined);
    void getJson<DataSourcesStatus>(API.dataSettings).then(setData, () => undefined);
  }, []);
  const rows: { label: string; value: string; on: boolean }[] = [
    { label: t('Compte'), value: session?.name ?? '…', on: true },
    { label: t('Courtier'), value: session?.mode ? MODE_COPY[session.mode].account : '…', on: true },
    { label: t('Risque par trade'), value: limitConfig ? formatPct(limitConfig.limits.TRADE_RISK_PCT, 2) : '…', on: true },
    { label: t('Clés Alpaca'), value: data?.news.configured ? t('Actives') : t('Désactivées'), on: data?.news.configured ?? false },
    { label: t('Fondamentaux'), value: data?.fundamentals.configured ? t('Actifs') : t('Désactivés'), on: data?.fundamentals.configured ?? false },
    { label: t('Hermes'), ...hermesRow(stack, hermes) },
  ];
  return (
    <Panel step="ready">
      <Plate
        title={session?.name ? t('C’est prêt, {name}.', { name: session.name }) : t('C’est prêt.')}
        lead={t('Tout se change ensuite dans Réglages et dans Règles.')}
        footer={
          <>
            <button type="button" className="btn btn-secondary" onClick={onBack}>
              {t('Retour')}
            </button>
            <button type="button" autoFocus className="btn btn-primary px-6 py-2.5" onClick={onDone}>
              {t('Ouvrir le poste')}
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
