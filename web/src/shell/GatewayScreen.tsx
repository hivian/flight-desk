import type RFB from '@novnc/novnc';
import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { API } from '../../../shared/api.ts';
import type { LoginState } from '../../../shared/schemas.ts';
import { errorText, getJson } from '../api.ts';
import { t } from '../../../shared/text.ts';
import { useRetryCountdown } from '../use-engine.ts';

// missing: the file of the window's code is not on the server any more, the page being older than an update of the desk.
type Status = { kind: 'connecting' } | { kind: 'open' } | { kind: 'failed'; message: string; retryAt?: number } | { kind: 'missing' };

// The window opened again this long after its stream dropped.
const RECONNECT_MS = 3_000;
// How long what is sent waits for the window to be back, the page coming from another app.
const WINDOW_BACK_MS = 10_000;
// How often the engine is asked what the window waits for, and how long its answer is waited for.
const STEP_MS = 2000;
const STEP_ANSWER_MS = 10_000;
// What was typed changed nothing in the window for this long: the fields come back. IB Gateway itself gives IBKR some
// twenty seconds to answer.
const UNMOVED_MS = 30_000;
const FRAME_MS = 1000;
// Black kept round the gateway's windows, in screen pixels, and the most they are enlarged.
const FRAME_MARGIN = 16;
const MAX_ZOOM = 1.6;
// Below this sum of red, green and blue, a pixel is the gateway's empty desktop.
const DESKTOP_DARKNESS = 24;
const STRIDE = 2;
const XK = { control: 0xffe3, shift: 0xffe1, meta: 0xffe7, alt: 0xffe9, super: 0xffeb };
// The gateway's keyboard is an American one, read by Java once at its start: only these characters reach it, whether
// typed or pasted (its clipboard turns accents into question marks).
const TYPABLE = /^[\x20-\x7e]*$/;
const NOT_TYPABLE = 'IB Gateway only accepts unaccented letters, digits and US keyboard symbols.';
// What the trader is told of each step of the login.
const RESTARTS = 'The window restarts by itself in about a minute. Then log in again, with a new code.';
const STARTS = 'IB Gateway is starting. Its login window comes up by itself.';
const HINT: Record<NonNullable<LoginState['step']>, string> = {
  login: '“Log in” types your login into the window, where you can also type it yourself. IBKR then asks for a security code, or for your approval in IBKR Mobile.',
  code: 'Enter your IBKR security code. If IBKR Mobile asks you to approve the login, approve it there: nothing to type here.',
  checking: 'IBKR is checking this login. If the window shows a message, answer it there.',
  message: 'IB Gateway shows a message. Read it, then press OK in the window to log in again.',
  in: 'IBKR accepted this login.',
  refused: `IBKR did not take this login. ${RESTARTS}`,
  starting: STARTS,
  restarting: STARTS,
};
const CODE_REFUSED = `IBKR refused this code. ${RESTARTS}`;
const CODE_TYPED = 'Code typed. If the window still shows it, press OK there.';
const STEP_UNKNOWN = 'The desk cannot tell what this window is waiting for, so it types nothing. Type in it yourself, or cancel and pick the live account again.';
const MOVED = 'Nothing was typed: the window waits for something else now.';
const NO_WINDOW = 'Nothing was typed: the window is not open yet. Try again in a moment.';
const NOT_A_CODE = 'Code not sent: a security code has digits only.';
// X11 keysyms: the printable ASCII characters are their own code.
const keysymOf = (char: string) => char.codePointAt(0)!;

// The part of the gateway's screen its windows cover: the rest of its desktop is black.
function windowsBox(canvas: HTMLCanvasElement) {
  const { width, height } = canvas;
  const data = canvas.getContext('2d')?.getImageData(0, 0, width, height).data;
  if (!data) return null;
  let left = width;
  let top = height;
  let right = -1;
  let bottom = -1;
  for (let y = 0; y < height; y += STRIDE) {
    for (let x = 0; x < width; x += STRIDE) {
      const i = (y * width + x) * 4;
      if (data[i]! + data[i + 1]! + data[i + 2]! <= DESKTOP_DARKNESS) continue;
      left = Math.min(left, x);
      right = Math.max(right, x);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);
    }
  }
  return right < 0 ? null : { left, top, right, bottom };
}

const FORM = 'flex flex-wrap items-end gap-2 max-sm:flex-col max-sm:items-stretch';
const FIELD = 'field w-44 px-2 py-1 max-sm:w-full';

const KEY = { tab: 0xff09, enter: 0xff0d, a: 0x61 };
// A key sent to the gateway: pressed and released, or only pressed (true) or released (false).
type KeyPress = [keysym: number, code: string | null, down?: boolean];
// A text typed at the gateway's cursor, key by key; the text is checked TYPABLE before. The VNC server adds Shift for a
// symbol but not for a capital letter, which would arrive in the case of the gateway's Caps Lock: Shift is pressed here.
// One key per code point: what the keyboard of the window takes.
const typed = (text: string): KeyPress[] =>
  Array.from(text).flatMap((char): KeyPress[] =>
    char >= 'A' && char <= 'Z' ? [[XK.shift, 'ShiftLeft', true], [keysymOf(char), null], [XK.shift, 'ShiftLeft', false]] : [[keysymOf(char), null]],
  );
const SELECT_ALL: KeyPress[] = [[XK.control, 'ControlLeft', true], [KEY.a, 'KeyA'], [XK.control, 'ControlLeft', false]];
// The gateway's login typed from the desk's form, the cursor in its username field as the login window opens: the
// username over what the field holds, Tab, the password the same way, Enter.
export const loginKeys = (username: string, password: string): KeyPress[] => [
  ...SELECT_ALL,
  ...typed(username),
  [KEY.tab, 'Tab'],
  ...SELECT_ALL,
  ...typed(password),
  [KEY.enter, 'Enter'],
];
// The code of the second factor, the cursor in its field as its window opens: over what the field holds, then Enter.
export const codeKeys = (code: string): KeyPress[] => [...SELECT_ALL, ...typed(code), [KEY.enter, 'Enter']];
// Key by key, a moment apart: sent in one burst, the gateway's Java reads Shift late and a capital arrives in lower case
// (its first login after a start refused "Unrecognized Username or Password", 18 Nov. 2026).
const KEY_GAP_MS = 20;
async function send(rfb: RFB, keys: readonly KeyPress[]) {
  for (const [keysym, code, down] of keys) {
    if (down === undefined) rfb.sendKey(keysym, code);
    else rfb.sendKey(keysym, code, down);
    await new Promise((resolve) => setTimeout(resolve, KEY_GAP_MS));
  }
}
// Ctrl or Cmd may be down at the gateway (a shortcut's): released first, or the text would arrive as shortcuts. On a Mac
// noVNC sends the left Cmd as Alt (and the right one as Super): a pasted code typed under Cmd+V reached the gateway with
// Alt held, and Java drops a digit typed with Alt, so the 2FA field stayed empty.
export const MODIFIERS_UP: KeyPress[] = [
  [XK.control, 'ControlLeft', false],
  [XK.alt, 'AltLeft', false],
  [XK.meta, 'MetaLeft', false],
  [XK.super, 'OSLeft', false],
];
const releaseModifiers = (rfb: RFB) => {
  for (const [keysym, code] of MODIFIERS_UP) rfb.sendKey(keysym, code, false);
};

const askStep = () => getJson<LoginState>(API.liveLogin, AbortSignal.timeout(STEP_ANSWER_MS));

type Box = NonNullable<ReturnType<typeof windowsBox>>;

// Enlarges the screen so that its windows fill the view, the black desktop round them left out. noVNC scales its
// canvas to `screen` itself, so the clicks land where they are drawn.
function frameWindows(view: HTMLElement, screen: HTMLElement, canvas: HTMLCanvasElement, shown: Box | null) {
  if (!view.clientHeight) return;
  const box = shown ?? { left: 0, top: 0, right: canvas.width, bottom: canvas.height };
  const x = Math.max(0, box.left - FRAME_MARGIN);
  const y = Math.max(0, box.top - FRAME_MARGIN);
  const width = Math.min(canvas.width, box.right + FRAME_MARGIN) - x;
  const height = Math.min(canvas.height, box.bottom + FRAME_MARGIN) - y;
  const zoom = Math.min(view.clientWidth / width, view.clientHeight / height, MAX_ZOOM);
  Object.assign(screen.style, {
    width: `${canvas.width * zoom}px`,
    height: `${canvas.height * zoom}px`,
    left: `${(view.clientWidth - width * zoom) / 2 - x * zoom}px`,
    top: `${(view.clientHeight - height * zoom) / 2 - y * zoom}px`,
  });
}

// The live account's login, in IB Gateway's own window relayed by the engine: the trader clicks into it and types, as
// on the gateway's screen. A paste in it is typed there, its clipboard not being the browser's. The paste lands first in a
// hidden field the shortcut moves the focus to: the browser pastes there itself, with no permission to ask, where the
// clipboard API needs one (Chrome) or a click on a bubble (Safari) and fails silently without.
// Under it, the field of what the window waits for, as the gateway's log tells the engine: a phone has no keyboard for the
// window itself, nor a paste.
export function GatewayScreen({ className = 'h-[560px]', aside }: { className?: string; aside?: ReactNode }) {
  const [status, setStatus] = useState<Status>({ kind: 'connecting' });
  const [pasteRefused, setPasteRefused] = useState(false);
  // What the window waits for, null until the engine has told once; what was typed in it, and the state it was in then.
  const [login, setLogin] = useState<LoginState | null>(null);
  const [sent, setSent] = useState<{ step: 'login' | 'code'; mark: string; unmoved?: boolean } | null>(null);
  // Why what the trader sent was not typed, said until the window moves.
  const [notTyped, setNotTyped] = useState<string | null>(null);
  const asked = useRef(0);
  const latest = useRef<{ turn: number; state: LoginState } | null>(null);
  // The answer to the last question asked: one that comes late tells of an older step.
  const ask = async (): Promise<LoginState> => {
    const turn = ++asked.current;
    const state = await askStep();
    if (latest.current && latest.current.turn > turn) return latest.current.state;
    if (state.mark !== latest.current?.state.mark) setNotTyped(null);
    latest.current = { turn, state };
    setLogin(state);
    return state;
  };
  const typing = useRef(false);
  const username = useRef<HTMLInputElement>(null);
  const password = useRef<HTMLInputElement>(null);
  const code = useRef<HTMLInputElement>(null);
  const view = useRef<HTMLDivElement>(null);
  const target = useRef<HTMLDivElement>(null);
  const screen = useRef<RFB | null>(null);
  const pasteBox = useRef<HTMLTextAreaElement>(null);
  const seconds = useRetryCountdown(status.kind === 'failed' ? (status.retryAt ?? null) : null);

  useEffect(() => {
    const element = target.current;
    const frame = view.current;
    if (!element || !frame) return;
    let rfb: RFB | null = null;
    let stopped = false;
    const framing = setInterval(() => {
      const canvas = element.querySelector('canvas');
      if (canvas?.width) frameWindows(frame, element, canvas, windowsBox(canvas));
    }, FRAME_MS);
    // noVNC is loaded with its window only: its module awaits a codec probe as it loads, which would hold the whole
    // app's start, its theme with it.
    let again: ReturnType<typeof setTimeout> | undefined;
    const gone = new AbortController();
    Promise.all([getJson<{ password: string }>(API.gatewayScreenPassword), import('@novnc/novnc').catch(() => null)]).then(
      ([{ password }, novnc]) => {
        if (!novnc) return setStatus({ kind: 'missing' });
        // The window opened again by itself after the gateway restarts (its daily restart, the watchdog): the stream
        // drops with it, and a window left dead would keep the trader from logging in.
        const connect = () => {
          if (stopped) return;
          const url = `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}${API.gatewayScreen}`;
          const opened = new novnc.default(element, url, { credentials: { password } });
          rfb = opened;
          opened.scaleViewport = true;
          opened.addEventListener('connect', () => {
            if (rfb !== opened) return;
            screen.current = opened;
            setStatus({ kind: 'open' });
          });
          opened.addEventListener('disconnect', () => {
            if (stopped || rfb !== opened) return;
            screen.current = null;
            setStatus({ kind: 'failed', message: 'IB Gateway window closed: the gateway may have restarted.', retryAt: Date.now() + RECONNECT_MS });
            again = setTimeout(connect, RECONNECT_MS);
          });
        };
        connect();
        // Back from another app, for the code: a phone cut the stream, whether or not it says so yet. Opened again at once.
        const back = () => {
          if (document.visibilityState !== 'visible') return;
          clearTimeout(again);
          const left = rfb;
          rfb = null;
          screen.current = null;
          left?.disconnect();
          connect();
        };
        document.addEventListener('visibilitychange', back, { signal: gone.signal });
      },
      (failure: unknown) => setStatus({ kind: 'failed', message: errorText(failure) }),
    );
    return () => {
      stopped = true;
      clearInterval(framing);
      clearTimeout(again);
      gone.abort();
      rfb?.disconnect();
    };
  }, []);

  // An answer that does not come leaves the fields as they are, nothing being typed before another one; none yet, the
  // step is not known.
  useEffect(() => {
    const poll = () => void (document.visibilityState === 'visible' && ask().catch(() => setLogin((now) => now ?? { step: null, mark: '' })));
    poll();
    const timer = setInterval(poll, STEP_MS);
    document.addEventListener('visibilitychange', poll);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', poll);
    };
  }, []);
  useEffect(() => {
    if (!sent || sent.unmoved) return;
    const timer = setTimeout(() => setSent((now) => (now === sent ? { ...sent, unmoved: true } : now)), UNMOVED_MS);
    return () => clearTimeout(timer);
  }, [sent]);

  // Typed in the window only if it still waits for it, asked again right before: a username would go where a code is
  // waited for, and the login with it (28 Dec. 2026). Typed, the fields leave until the window moves.
  const typeIn = async (step: 'login' | 'code', keys: readonly KeyPress[], secret: RefObject<HTMLInputElement | null>) => {
    if (typing.current) return;
    typing.current = true;
    setNotTyped(null);
    try {
      for (const late = Date.now() + WINDOW_BACK_MS; !screen.current && Date.now() < late; ) await new Promise((resolve) => setTimeout(resolve, 100));
      const now = await ask();
      if (now.step !== step) return setNotTyped(MOVED);
      const rfb = screen.current;
      if (!rfb) return setNotTyped(NO_WINDOW);
      setSent({ step, mark: now.mark });
      if (secret.current) secret.current.value = '';
      rfb.focus();
      releaseModifiers(rfb);
      await send(rfb, keys);
    } catch (failure) {
      setNotTyped(t('Nothing was typed. {reason}', { reason: errorText(failure) }));
    } finally {
      typing.current = false;
    }
  };
  const settling = sent !== null && !sent.unmoved && sent.mark === login?.mark;
  const step = settling ? 'checking' : login?.step;
  let hint: string | null = null;
  if (step === null) hint = STEP_UNKNOWN;
  else if (settling && sent.step === 'code') hint = CODE_TYPED;
  else if (step === 'refused' && sent?.step === 'code') hint = CODE_REFUSED;
  else if (step) hint = HINT[step];
  // A window that will not open takes nothing.
  const usable = status.kind !== 'missing' && !(status.kind === 'failed' && status.retryAt === undefined);
  // A code is good once: the next login starts from an empty field.
  useEffect(() => {
    if (step === 'login' && code.current) code.current.value = '';
  }, [step]);

  return (
    // As wide as the screen: the lines under it wrap there rather than stretch the window. A set column, or the window's
    // own 760 px would widen it past a phone.
    <div className="grid max-w-[760px] grid-cols-1 gap-3">
      <div
        ref={view}
        onKeyDownCapture={(event) => {
          if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== 'v' || event.target === pasteBox.current) return;
          // Kept from noVNC, which would send it as a key; its default, the paste, goes to the hidden field.
          event.stopPropagation();
          pasteBox.current?.focus();
        }}
        className={`${className} relative w-[760px] max-w-full overflow-hidden rounded-control border border-rule bg-black`}
      >
        <div ref={target} aria-label="IB Gateway window" className="absolute inset-0" />
        <textarea
          ref={pasteBox}
          aria-hidden="true"
          tabIndex={-1}
          className="absolute top-0 -left-[9999px] h-px w-px opacity-0"
          onPaste={(event) => {
            event.preventDefault();
            const rfb = screen.current;
            // A line copied from a note brings its end with it.
            const text = event.clipboardData.getData('text/plain').replace(/[\r\n]+$/, '');
            rfb?.focus();
            if (!rfb) return;
            setPasteRefused(!TYPABLE.test(text));
            if (!TYPABLE.test(text)) return;
            // Ctrl or Cmd went down to the gateway before the V.
            releaseModifiers(rfb);
            void send(rfb, typed(text));
          }}
        />
      </div>
      {/* A form a password manager recognises and fills: the page types what it holds into the gateway's window, which no
          manager can reach. Nothing of it is kept; the password field is emptied once sent. Hidden rather than taken off
          the page: what a field holds is still there when it comes back. */}
      <form
        aria-label="IBKR credentials"
        hidden={!usable || step !== 'login'}
        onSubmit={(event) => {
          event.preventDefault();
          const [user, secret] = [username.current?.value ?? '', password.current?.value ?? ''];
          if (!TYPABLE.test(user) || !TYPABLE.test(secret)) return setNotTyped(`Login not sent. ${NOT_TYPABLE}`);
          if (user && secret) void typeIn('login', loginKeys(user, secret), password);
        }}
        className={FORM}
      >
        <label className="grid gap-1 text-2xs text-ink-2">
          IBKR username
          <input ref={username} name="username" autoComplete="username" autoCapitalize="none" spellCheck={false} required className={FIELD} />
        </label>
        <label className="grid gap-1 text-2xs text-ink-2">
          Password
          <input ref={password} name="password" type="password" autoComplete="current-password" required className={FIELD} />
        </label>
        <button type="submit" className="btn btn-primary btn-sm">
          Log in
        </button>
      </form>
      <form
        aria-label="IBKR security code"
        hidden={!usable || step !== 'code'}
        onSubmit={(event) => {
          event.preventDefault();
          // Pasted as an app shows it, in groups.
          const digits = (code.current?.value ?? '').replace(/\s/g, '');
          if (!/^\d+$/.test(digits)) return setNotTyped(NOT_A_CODE);
          void typeIn('code', codeKeys(digits), code);
        }}
        className={FORM}
      >
        <label className="grid gap-1 text-2xs text-ink-2">
          Security code
          <input ref={code} name="code" inputMode="numeric" autoComplete="one-time-code" spellCheck={false} required className={FIELD} />
        </label>
        <button type="submit" className="btn btn-primary btn-sm">
          Send code
        </button>
      </form>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        {status.kind === 'connecting' && <p className="text-2xs text-muted">Connecting to the gateway…</p>}
        {usable && (
          <p role="status" className={`text-2xs ${step === null || step === 'refused' || step === 'message' ? 'text-critical-ink' : 'text-muted'}`}>
            {hint}
          </p>
        )}
        {notTyped && (
          <p role="alert" className="text-2xs text-critical-ink">
            {notTyped}
          </p>
        )}
        {status.kind === 'missing' && (
          <div role="alert" className="flex flex-wrap items-center gap-3 text-2xs text-critical-ink">
            A file of this page is missing: the desk may have been updated since you opened it.
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => location.reload()}>
              Reload
            </button>
          </div>
        )}
        {status.kind === 'failed' && (
          <p className="text-2xs text-critical-ink">
            {status.message}
            {status.retryAt !== undefined && ` ${t('Retrying in {seconds} s.', { seconds })}`}
          </p>
        )}
        {pasteRefused && <p className="text-2xs text-critical-ink">Paste refused. {NOT_TYPABLE}</p>}
        {aside}
      </div>
    </div>
  );
}
