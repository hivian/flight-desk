import { setTimeout as sleep } from 'node:timers/promises';
import { addDays, deskDay, HOUR_MS } from '../../../shared/time.ts';
import { z } from 'zod';
import type { AccountDay, FlexChange, FlexStatus } from '../../../shared/schemas.ts';
import type { Db } from '../db/database.ts';
import { deskSetting } from '../db/desk-setting.ts';
import type { BrokerExecution } from '../broker/gateway.ts';
import { readAnswer, readExecutions, readStatement, statementAccounts } from './flex-statement.ts';
import { msg, t } from '../../../shared/i18n.ts';

const KEY = 'flex';
const FLEX_SERVICE = 'https://ndcdyn.interactivebrokers.com/AccountManagement/FlexWebService';
const FLEX_VERSION = '3';
const FLEX_TIMEOUT_MS = 30_000;
// IBKR builds a statement in a few seconds, longer for a year of data; it takes 10 requests a minute per token, so
// the statement is asked for every 10 s, a minute in all with the request itself.
// IBKR takes minutes at times to produce a statement over a year.
const PENDING = { waitMs: 10_000, tries: 18 };
// A statement covers 365 days at most, the query's own period or the dates asked (fd, td). The years before are asked
// one statement at a time, a pause between two for the same limit. Past a decade, the loop stops whatever IBKR answers.
const STATEMENT_DAYS = 365;
const BACKFILL = { pauseMs: 20_000, maxYears: 10 };
const flexDate = (day: string) => day.replaceAll('-', '');
const UNREACHABLE = msg('Service Flex d’IBKR injoignable.');

// IBKR adds a day to the report once it is closed: from this hour, the desk's, the day before is asked for.
const READ_HOUR = 8;
// Between two tries: that day still missing, a passing failure, IBKR's block after too many failures.
const RETRY_MS = HOUR_MS;
const BLOCKED = '1025';
// What the trader alone can mend, in the Client Portal: never asked again by itself, until the settings change.
const REFUSED = {
  1010: null,
  1011: msg('Le Flex Web Service est éteint chez IBKR : active-le dans le Client Portal.'),
  1012: msg('Ton jeton Flex a expiré : génères-en un nouveau dans le Client Portal.'),
  1013: msg('Ce jeton Flex refuse l’adresse IP de cette machine : génères-en un sans restriction.'),
  1014: msg('IBKR ne connaît pas cette requête Flex : vérifie son identifiant.'),
  1015: msg('IBKR ne reconnaît pas ce jeton Flex : colle-le à nouveau.'),
  1016: null,
  1020: null,
} as Record<string, string | null>;
// IBKR's refusal in words, its number kept as the cause.
function refusal({ code, message }: { code: string | null; message: string }): Error {
  const known = code === BLOCKED ? msg('IBKR bloque les demandes après trop d’échecs. Le poste réessaiera dans une heure, ou tout de suite avec un nouveau jeton.') : code && REFUSED[code];
  return new Error(known ? t(known) : t('IBKR refuse la requête Flex : {reason}', { reason: message }), { cause: code });
}

const Stored = z.object({
  token: z.string().nullable(),
  queryId: z.string().nullable(),
  lastSync: z.number().nullable(),
  error: z.string().nullable(),
  // IBKR's number of that error, and the time of the last try: absent from the settings kept before 23 Dec. 2026.
  code: z.string().nullable().default(null),
  triedAt: z.number().nullable().default(null),
});
type Stored = z.infer<typeof Stored>;
const DEFAULTS: Stored = { token: null, queryId: null, lastSync: null, error: null, code: null, triedAt: null };

// The text of a GET. Errors never carry the address: it holds the token.
export type FetchText = (url: string) => Promise<string>;
const fetchText: FetchText = async (url) => {
  const response = await fetch(url, { signal: AbortSignal.timeout(FLEX_TIMEOUT_MS) }).catch(() => null);
  if (!response?.ok) throw new Error(t(UNREACHABLE));
  return response.text();
};

// The account's value day by day, from IBKR's Flex Web Service: the trader creates an Activity Flex Query in the
// Client Portal and gives its id and the service's token in the Réglages view. Its Trades section, when there, hands its
// fills to `record`: the trades placed before the desk followed the account.
type HistoryOptions = {
  get?: FetchText;
  wait?: (ms: number) => Promise<unknown>;
  record?: (executions: BrokerExecution[]) => unknown;
  // The id of the account the desk trades; null when the broker gives none (the Simulation).
  account?: () => string | null;
  log?: (line: string) => void;
};

const OTHER_ACCOUNT = msg('Ce rapport Flex est celui d’un autre compte IBKR que celui en cours : rien n’en est relevé. Crée la requête depuis le compte en cours.');

export function createAccountHistory(db: Db, now: () => number, { get = fetchText, wait = sleep, record = () => undefined, account = () => null, log = console.warn }: HistoryOptions = {}) {
  const setting = deskSetting(db, KEY, Stored);
  const read = (): Stored => setting.read() ?? DEFAULTS;
  const write = setting.write;
  const saveDay = db.prepare('INSERT INTO account_day (day, nav, flows, other) VALUES (@day, @nav, @flows, @other) ON CONFLICT (day) DO UPDATE SET nav = excluded.nav, flows = excluded.flows, other = excluded.other');
  const saveDays = db.transaction((days: AccountDay[]) => days.forEach((d) => saveDay.run(d)));
  const allDays = db.prepare<[], AccountDay>('SELECT day, nav, flows, other FROM account_day ORDER BY day');
  const span = db.prepare<[], { first: string | null; last: string | null }>('SELECT MIN(day) AS first, MAX(day) AS last FROM account_day');

  const status = (): FlexStatus => {
    const { token, queryId, lastSync, error } = read();
    return { configured: token !== null && queryId !== null, queryId, lastSync, error, since: span.get()!.first };
  };

  // Whether the report is to be asked for now: once a day, for the last weekday's close.
  const due = (): boolean => {
    const { token, queryId, lastSync, code, triedAt } = read();
    if (!token || !queryId || (code !== null && code in REFUSED)) return false;
    if (triedAt !== null && now() - triedAt < RETRY_MS) return false;
    let expected = addDays(deskDay(now() - READ_HOUR * HOUR_MS), -1);
    while ([0, 6].includes(new Date(expected).getUTCDay())) expected = addDays(expected, -1);
    // Read during that day, it held the value of the moment, not the close.
    return lastSync === null || deskDay(lastSync) <= expected || (span.get()!.last ?? '') < expected;
  };

  // One fetch at a time: the scheduled sync, the one asked from the Réglages view and the backfill share the token's
  // request budget and the setting; a second call while one runs gets its outcome.
  let running: Promise<FlexStatus> | null = null;
  const fetching = (work: (token: string, queryId: string) => Promise<void>): Promise<FlexStatus> => {
    if (running) return running;
    const { token, queryId } = read();
    if (!token || !queryId) return Promise.resolve(status());
    running = work(token, queryId)
      .then(
        () => write({ ...read(), error: null, code: null, triedAt: now() }),
        (failure) => write({ ...read(), error: failure instanceof Error ? failure.message : t(UNREACHABLE), code: failure instanceof Error && typeof failure.cause === 'string' ? failure.cause : null, triedAt: now() }),
      )
      .then(status)
      .finally(() => (running = null));
    return running;
  };

  // The query's own period, or the days from `from` to `to` (365 at most).
  async function statement(token: string, queryId: string, range?: { from: string; to: string }): Promise<string> {
    const dates = range ? `&fd=${flexDate(range.from)}&td=${flexDate(range.to)}` : '';
    const sent = readAnswer(await get(`${FLEX_SERVICE}/SendRequest?t=${token}&q=${queryId}&v=${FLEX_VERSION}${dates}`));
    if (sent.status !== 'ok') throw refusal(sent.status === 'failed' ? sent : { code: null, message: t('pas de référence') });
    for (let attempt = 0; attempt < PENDING.tries; attempt++) {
      const text = await get(`${FLEX_SERVICE}/GetStatement?t=${token}&q=${sent.reference}&v=${FLEX_VERSION}`);
      const answer = text.includes('<FlexQueryResponse') ? null : readAnswer(text);
      if (!answer) return text;
      if (answer.status === 'failed') throw refusal(answer);
      await wait(PENDING.waitMs);
    }
    throw new Error(t('IBKR n’a pas fini le rapport Flex à temps : réessaie dans quelques minutes.'));
  }

  // A statement's days and fills kept, unless it is another account's; its days returned.
  function keep(text: string): AccountDay[] {
    // A query set on the other account (live for paper, or the reverse) would bring its history and trades here.
    const expected = account();
    if (expected !== null && statementAccounts(text).some((id) => id !== expected)) throw new Error(t(OTHER_ACCOUNT));
    // A cash type the desk does not know: said once per sync, never counted.
    const unknown = new Set<string>();
    const days = readStatement(text, (type) => unknown.add(type));
    if (unknown.size > 0) log(`Rapport Flex : types de mouvement ignorés, ${[...unknown].join(', ')}.`);
    saveDays(days);
    record(readExecutions(text));
    return days;
  }

  return {
    status,
    due,
    days: () => allDays.all(),
    configure: (change: FlexChange) => {
      const stored = read();
      write({ ...stored, queryId: change.queryId, token: change.token ?? stored.token, error: null, code: null, triedAt: null });
    },
    // Fetches the statement and keeps its days; the outcome is kept for the Réglages view.
    sync: () =>
      fetching(async (token, queryId) => {
        keep(await statement(token, queryId));
        write({ ...read(), lastSync: now() });
      }),
    // The years before the first day kept, back to the account's opening: a statement of the 365 days before it, then
    // of the 365 before those, end to end, until one holds no day of the account.
    backfill: () =>
      fetching(async (token, queryId) => {
        let to = addDays(span.get()!.first ?? deskDay(now()), -1);
        for (let year = 0; year < BACKFILL.maxYears; year++) {
          if (year > 0) await wait(BACKFILL.pauseMs);
          const from = addDays(to, 1 - STATEMENT_DAYS);
          if (keep(await statement(token, queryId, { from, to })).length === 0) break;
          to = addDays(from, -1);
        }
      }),
  };
}
export type AccountHistoryStore = ReturnType<typeof createAccountHistory>;
