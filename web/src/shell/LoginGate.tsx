import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { API } from '../../../shared/api.ts';
import { type SessionState } from '../../../shared/schemas.ts';
import { errorText, getJson, postJson, SESSION_CLOSED, SESSION_LOST } from '../api.ts';
import { Backdrop } from './Backdrop.tsx';
import { Logo, Wordmark } from './Brand.tsx';
import { NoAccount, SetupScreen } from './Onboarding.tsx';
import { ENGINE_RETRY_MS, engineRetrying, useRetryCountdown } from '../use-engine.ts';
import { msg, t } from '../../../shared/i18n.ts';
import { setDeskTimeZone } from '../../../shared/time.ts';

const SESSION_EXPIRED = msg('Session expirée : saisissez à nouveau le mot de passe.');
const CAPS_LOCK = msg('Verrouillage des majuscules activé.');
const CHECKING = msg('Vérification…');

// The session's state, the desk's zone taken from it before anything counts days with it.
const readSession = () =>
  getJson<SessionState>(API.session).then((session) => {
    if (session.timeZone) setDeskTimeZone(session.timeZone);
    return session;
  });

// The desk opens once its password is given; a session that expires brings this screen back.
export function LoginGate({ children }: { children: ReactNode }) {
  const [state, setState] = useState<SessionState | null>(null);
  const [password, setPassword] = useState('');
  // A fault is the trader's to fix; a notice says what the page is doing about the engine or the session.
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // When the next attempt to reach the engine is due, while it is away: its countdown stands in for the notice.
  const [retryAt, setRetryAt] = useState<number | null>(null);
  const seconds = useRetryCountdown(retryAt);
  const [busy, setBusy] = useState(false);
  const [capsLock, setCapsLock] = useState(false);
  const field = useRef<HTMLInputElement>(null);

  // Asked again until the engine answers: it may still be starting.
  useEffect(() => {
    let retry: ReturnType<typeof setTimeout> | undefined;
    const check = () => {
      clearTimeout(retry);
      readSession().then(
        (session) => {
          setState(session);
          setRetryAt(null);
        },
        () => {
          setRetryAt(Date.now() + ENGINE_RETRY_MS);
          retry = setTimeout(check, ENGINE_RETRY_MS);
        },
      );
    };
    const lost = () => {
      setNotice(t(SESSION_EXPIRED));
      check();
    };
    check();
    window.addEventListener(SESSION_LOST, lost);
    window.addEventListener(SESSION_CLOSED, check);
    return () => {
      clearTimeout(retry);
      window.removeEventListener(SESSION_LOST, lost);
      window.removeEventListener(SESSION_CLOSED, check);
    };
  }, []);

  // Signed in with no account open (no IBKR gateway, no Alpaca keys): the page to open one, in the desk's place.
  if (state && (!state.required || state.authenticated)) return state.mode === null ? <NoAccount failure={state.failure ?? null} /> : children;
  // A desk without its account yet: created here, its session opened at once.
  if (state?.setup) return <SetupScreen onCreated={() => void readSession().then(setState, () => undefined)} />;
  // The engine's answer a round trip away and nothing wrong yet: the night alone, the desk perhaps right behind it.
  const shown = retryAt === null ? notice : engineRetrying(seconds);
  const booting = state === null && shown === null;
  const line = error ? { text: error, tone: 'text-critical-ink' } : busy ? { text: t(CHECKING), tone: 'text-muted' } : capsLock ? { text: t(CAPS_LOCK), tone: 'text-muted' } : shown ? { text: shown, tone: 'text-warning' } : null;
  const readCapsLock = (event: KeyboardEvent<HTMLInputElement>) => setCapsLock(event.getModifierState('CapsLock'));

  return (
    // The cockpit at night whatever the theme: the mark and the name on the panel, the password in a screwed plate.
    <main className="cockpit login-panel relative grid h-full place-items-center-safe overflow-auto px-4 py-10">
      <Backdrop />
      {!booting && (
        <form
          className="relative grid w-full max-w-sm gap-9"
          aria-busy={busy}
          onSubmit={(event) => {
            event.preventDefault();
            if (busy) return;
            setBusy(true);
            setError(null);
            postJson(API.session, { password })
              .then(readSession)
              .then((session) => {
                setPassword('');
                setNotice(null);
                setState(session);
              })
              .catch((failure: unknown) => {
                setError(errorText(failure));
                // Kept but selected: typing again replaces it.
                field.current?.select();
              })
              .finally(() => setBusy(false));
          }}
        >
          <header className="grid justify-items-center gap-5 text-center">
            <Logo size={128} />
            <h1>
              <Wordmark className="text-[clamp(36px,12vw,52px)]" />
            </h1>
          </header>
          <div className="bezel-plate grid gap-3 p-6">
            <label className="grid gap-1.5">
              <span className="text-sm text-ink-2">{t('Mot de passe')}</span>
              <input
                ref={field}
                type="password"
                name="password"
                autoComplete="current-password"
                autoFocus
                required
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                onKeyDown={readCapsLock}
                onKeyUp={readCapsLock}
                className="field py-3"
              />
            </label>
            {/* One live region from the start, under the field it speaks of; its height kept so nothing moves. */}
            <p role="alert" className={`min-h-5 text-center text-sm ${line?.tone ?? ''}`}>
              {line?.text}
            </p>
            <button type="submit" className="btn btn-primary py-3">
              {t('Ouvrir le poste')}
            </button>
          </div>
        </form>
      )}
    </main>
  );
}
