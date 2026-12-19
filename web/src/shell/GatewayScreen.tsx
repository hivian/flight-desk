import type RFB from '@novnc/novnc';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { API } from '../../../shared/api.ts';
import { errorText, getJson } from '../api.ts';
import { msg, t } from '../../../shared/i18n.ts';
import { useRetryCountdown } from '../use-engine.ts';

type Status = { kind: 'connecting' } | { kind: 'open' } | { kind: 'failed'; message: string; retryAt?: number };

// The window opened again this long after its stream dropped.
const RECONNECT_MS = 3_000;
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
const NOT_TYPABLE = msg('IB Gateway ne reçoit que les lettres sans accent, les chiffres et les symboles du clavier américain.');
const LOGIN_HINT = msg('Ton gestionnaire de mots de passe remplit le formulaire ; « Se connecter » le tape dans la fenêtre, le curseur dans son champ d’identifiant comme à son ouverture. Ou clique dans la fenêtre et tape. Puis valide la notification d’IBKR Mobile.');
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

const KEY = { tab: 0xff09, enter: 0xff0d, a: 0x61 };
// A key sent to the gateway: pressed and released, or only pressed (true) or released (false).
export type KeyPress = [keysym: number, code: string | null, down?: boolean];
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
// Key by key, a moment apart: sent in one burst, the gateway's Java reads Shift late and a capital arrives in lower case
// (its first login after a start refused « Unrecognized Username or Password », 18 Nov. 2026).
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
export function GatewayScreen({ className = 'h-[560px]', aside }: { className?: string; aside?: ReactNode }) {
  const [status, setStatus] = useState<Status>({ kind: 'connecting' });
  const [pasteRefused, setPasteRefused] = useState(false);
  const [loginRefused, setLoginRefused] = useState(false);
  const username = useRef<HTMLInputElement>(null);
  const password = useRef<HTMLInputElement>(null);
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
    let again: ReturnType<typeof setTimeout> | null = null;
    Promise.all([getJson<{ password: string }>(API.gatewayScreenPassword), import('@novnc/novnc')]).then(
      ([{ password }, { default: RFB }]) => {
        // The window opened again by itself after the gateway restarts (its daily restart, the watchdog): the stream
        // drops with it, and a window left dead would keep the trader from logging in.
        const connect = () => {
          if (stopped) return;
          const url = `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}${API.gatewayScreen}`;
          rfb = new RFB(element, url, { credentials: { password } });
          screen.current = rfb;
          rfb.scaleViewport = true;
          rfb.addEventListener('connect', () => setStatus({ kind: 'open' }));
          rfb.addEventListener('disconnect', () => {
            if (stopped) return;
            setStatus({ kind: 'failed', message: t('Fenêtre IB Gateway fermée : la passerelle a peut-être redémarré.'), retryAt: Date.now() + RECONNECT_MS });
            again = setTimeout(connect, RECONNECT_MS);
          });
        };
        connect();
      },
      (failure: unknown) => setStatus({ kind: 'failed', message: errorText(failure) }),
    );
    return () => {
      stopped = true;
      clearInterval(framing);
      if (again) clearTimeout(again);
      rfb?.disconnect();
    };
  }, []);

  return (
    // As wide as the screen: the lines under it wrap there rather than stretch the window.
    <div className="grid max-w-[760px] gap-3">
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
        <div ref={target} aria-label={t('Fenêtre IB Gateway')} className="absolute inset-0" />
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
      {status.kind === 'open' && (
        // A form a password manager recognises and fills: the page types what it holds into the gateway's window, which
        // no manager can reach. Nothing of it is kept; the password field is emptied once sent.
        <form
          aria-label={t('Identifiants IBKR')}
          onSubmit={(event) => {
            event.preventDefault();
            const rfb = screen.current;
            const [user, secret] = [username.current?.value ?? '', password.current?.value ?? ''];
            const typable = TYPABLE.test(user) && TYPABLE.test(secret);
            setLoginRefused(!typable);
            if (!rfb || !typable || !user || !secret) return;
            rfb.focus();
            releaseModifiers(rfb);
            if (password.current) password.current.value = '';
            void send(rfb, loginKeys(user, secret));
          }}
          className="flex flex-wrap items-end gap-2"
        >
          <label className="grid gap-1 text-2xs text-ink-2">
            {t('Identifiant IBKR')}
            <input ref={username} name="username" autoComplete="username" autoCapitalize="none" spellCheck={false} required className="field w-44 px-2 py-1" />
          </label>
          <label className="grid gap-1 text-2xs text-ink-2">
            {t('Mot de passe')}
            <input ref={password} name="password" type="password" autoComplete="current-password" required className="field w-44 px-2 py-1" />
          </label>
          <button type="submit" className="btn btn-primary btn-sm">
            {t('Se connecter')}
          </button>
        </form>
      )}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        {status.kind === 'connecting' && <p className="text-2xs text-muted">{t('Connexion à la passerelle…')}</p>}
        {status.kind === 'open' && (
          <p className="text-2xs text-muted">
            {t(LOGIN_HINT)}
          </p>
        )}
        {loginRefused && <p className="text-2xs text-critical-ink">{t('Identifiants refusés.')} {t(NOT_TYPABLE)}</p>}
        {status.kind === 'failed' && (
          <p className="text-2xs text-critical-ink">
            {status.message}
            {status.retryAt !== undefined && ` ${t('Nouvel essai dans {seconds} s.', { seconds })}`}
          </p>
        )}
        {pasteRefused && <p className="text-2xs text-critical-ink">Collage refusé. {t(NOT_TYPABLE)}</p>}
        {aside}
      </div>
    </div>
  );
}
