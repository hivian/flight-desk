import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { z } from 'zod';
import { STREAM_EVENT } from '../../../shared/api.ts';
import { MODE_COPY } from '../../../shared/copy.ts';
import { t } from '../../../shared/i18n.ts';
import { noticeOf, type Notice } from '../../../shared/notices.ts';
import { DeviceInput, type AccountChoice, type DevicesStatus, type FillEvent, type NoticeKind } from '../../../shared/schemas.ts';
import type { LiveFeed } from '../http.ts';
import { saveOwnerOnly } from '../settings/data-keys.ts';
import { createVapidKeys, pushTo } from './web-push.ts';

const Stored = z.object({
  vapid: z.object({ publicKey: z.string(), privateKey: z.string() }),
  devices: z.array(DeviceInput.extend({ id: z.string(), label: z.string(), addedAt: z.number() })),
});
type Stored = z.infer<typeof Stored>;
type Device = Stored['devices'][number];

const GONE = [404, 410];
// A push service takes 4 KB; a phone shows a few lines of it.
const BODY_MAX = 300;
// An order's fills come in pieces: those read together make one notice, their shares added.
const FILL_GATHER_MS = 3_000;

const SYSTEMS: [RegExp, string][] = [[/iPhone/, 'iPhone'], [/iPad/, 'iPad'], [/Android/, 'Android'], [/Macintosh/, 'Mac'], [/Windows/, 'Windows'], [/Linux/, 'Linux']];
export const deviceLabel = (userAgent: string) => SYSTEMS.find(([system]) => system.test(userAgent))?.[1] ?? t('Navigateur');

const together = (fills: FillEvent[]): FillEvent => {
  const qty = fills.reduce((sum, fill) => sum + fill.qty, 0);
  return { ...fills[0]!, qty, price: fills.reduce((sum, fill) => sum + fill.price * fill.qty, 0) / qty };
};

// The trader's devices (phone, computer) that asked for the desk's notifications, each from its own page; kept with the
// desk's signing keys in a file readable by its owner alone. An unreadable file gives none, asked for again.
export function createDevices(file: string, { fetcher = fetch, now = Date.now, warn = () => undefined }: { fetcher?: typeof fetch; now?: () => number; warn?: (failure: unknown) => void } = {}) {
  let stored: Stored | null = null;
  try {
    if (existsSync(file)) stored = Stored.parse(JSON.parse(readFileSync(file, 'utf8')));
  } catch {
    stored = null;
  }
  const kept = () => (stored ??= { vapid: createVapidKeys(), devices: [] });
  const keep = (devices: Device[]) => {
    stored = { ...kept(), devices };
    saveOwnerOnly(file, JSON.stringify(stored));
  };
  const status = (): DevicesStatus => ({ publicKey: kept().vapid.publicKey, devices: kept().devices.map(({ id, label, addedAt }) => ({ id, label, addedAt })) });
  const remove = (id: string) => keep(kept().devices.filter((device) => device.id !== id));

  async function send(device: DeviceInput & { id: string }, notice: Omit<Notice, 'kind'>): Promise<void> {
    const body = notice.body.length > BODY_MAX ? `${notice.body.slice(0, BODY_MAX - 1)}…` : notice.body;
    const answer = await pushTo(device, JSON.stringify({ ...notice, body }), kept().vapid, now(), fetcher);
    if (GONE.includes(answer)) remove(device.id);
    if (answer >= 300) throw new Error(t('le service de notifications a répondu {status}', { status: answer }));
  }
  const tell = (notice: Omit<Notice, 'kind'>) => Promise.all(kept().devices.map((device) => send(device, notice).catch(warn)));

  return {
    status: () => {
      // The keys a device signs up with are the ones it is written to with, even after a restart in between.
      if (!stored) keep([]);
      return status();
    },
    remove,
    // Kept once a first notice has left for it.
    async add(input: DeviceInput, label: string): Promise<{ id: string }> {
      const id = createHash('sha256').update(input.endpoint).digest('hex').slice(0, 16);
      const device: Device = { ...input, id, label, addedAt: now() };
      await send(device, { title: t('Notifications activées'), body: t('Les nouvelles du poste arriveront ici, application fermée comprise.'), tag: 'hello', open: { page: 'now' } });
      keep([...kept().devices.filter((other) => other.id !== id), device]);
      return { id };
    },
    // What an open account says to its pages, told to the devices too, the kinds the trader wants there; the account is
    // named when it is not the real one.
    follow(feed: LiveFeed, mode: AccountChoice, wanted: (kind: NoticeKind) => boolean) {
      const ofAccount = (notice: Notice): Notice => (mode === 'live' ? notice : { ...notice, title: `${notice.title} (${MODE_COPY[mode].account})` });
      const gathered = new Map<string, FillEvent[]>();
      return feed((event, data) => {
        if (!stored?.devices.length) return;
        if (event === STREAM_EVENT.fill) {
          const fill = data as FillEvent;
          const key = `${fill.symbol}:${fill.action}:${fill.role}`;
          const pieces = gathered.get(key);
          if (pieces) return void pieces.push(fill);
          gathered.set(key, [fill]);
          return void setTimeout(() => {
            const notice = noticeOf(event, together(gathered.get(key)!));
            gathered.delete(key);
            if (notice && wanted(notice.kind)) void tell(ofAccount(notice));
          }, FILL_GATHER_MS);
        }
        const notice = noticeOf(event, data);
        if (notice && wanted(notice.kind)) void tell(event === STREAM_EVENT.alert ? ofAccount(notice) : notice);
      });
    },
  };
}
export type Devices = ReturnType<typeof createDevices>;
