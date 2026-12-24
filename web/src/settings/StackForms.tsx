import { useEffect, useState } from 'react';
import { API } from '../../../shared/api.ts';
import { t } from '../../../shared/text.ts';
import type { HermesKeysChange, IbkrLoginChange, StackStatus } from '../../../shared/schemas.ts';
import { errorText, getJson, putJson } from '../api.ts';
import { Source } from './DataSourcesForm.tsx';

const POLL_MS = 5_000;
const ANTHROPIC_KEYS = 'https://platform.claude.com/keys/api-keys';
const PLAN_CREDITS = 'https://platform.claude.com/docs/en/about-claude/api-credits-for-subscribers';
const HERMES_GUIDE = 'https://github.com/hivian/flight-desk/blob/main/docs/HERMES.md';

// The desk run whole by Docker Compose (docker-compose.yml): the paper account's IBKR login and Hermes' keys are given
// here. Its status stays null without it (the engine has no such route) and until read; read again while Hermes takes
// new keys, or IBKR a login.
export function useStack() {
  const [status, setStatus] = useState<StackStatus | null>(null);
  const read = () => getJson<StackStatus>(API.stackSettings).then(setStatus, () => undefined);
  useEffect(() => void read(), []);
  const applying = status?.hermes.state === 'applying' || status?.ibkr.state === 'applying';
  useEffect(() => {
    if (!applying) return;
    const timer = setInterval(() => void read(), POLL_MS);
    return () => clearInterval(timer);
  }, [applying]);
  const send = (url: string, change: IbkrLoginChange | HermesKeysChange) =>
    putJson<StackStatus>(url, change).then(setStatus, (failure: unknown) => Promise.reject(new Error(errorText(failure))));
  return { status, send };
}
type Stack = ReturnType<typeof useStack>;

const ignore = () => undefined;
const Failure = ({ of }: { of: { state: string; error: string | null } }) =>
  of.state === 'failed' &&
  of.error && (
    <p role="alert" className="text-2xs text-critical-ink">
      {of.error}
    </p>
  );

// The paper account's login: IB Gateway waits for it, then logs in on its own and again each day.
export function IbkrLoginCard({ stack: { status, send } }: { stack: Stack }) {
  if (!status) return null;
  const { ibkr } = status;
  let state: string | null = null;
  if (ibkr.state === 'applying') state = 'Logging in, a minute or two…';
  else if (ibkr.state === 'failed') state = 'Failed';
  return (
    <div className="grid gap-2">
      <Source
        title="IBKR paper account"
        adds="The login of your paper account, never the live one’s. IB Gateway logs in by itself within a minute or two, then every day. You log in to the live account yourself, in IB Gateway’s window, from the account menu."
        free={ibkr.login ? t('Username: {login}', { login: ibkr.login }) : undefined}
        configured={ibkr.configured}
        state={state}
        fields={[
          { name: 'login', label: 'Username', shown: true },
          { name: 'password', label: 'Password', asTyped: true },
        ]}
        changeLabel="Change"
        action="Log in"
        onSave={(values) => send(API.stackIbkr, { login: values.login!, password: values.password! }).then(() => false)}
        onFail={ignore}
      />
      <Failure of={ibkr} />
    </div>
  );
}

// Hermes' Claude key and, if wanted, its Discord: applied by running its setup again, then restarting it.
export function HermesKeysCards({ stack: { status, send } }: { stack: Stack }) {
  if (!status) return null;
  const { hermes } = status;
  let state: string | null = null;
  if (hermes.state === 'applying') state = 'Hermes is restarting, a few minutes…';
  else if (hermes.state === 'failed') state = 'Failed';
  return (
    <div className="grid gap-3">
      <div className="grid gap-4 desk:grid-cols-2">
        <Source
          title="Claude API key"
          adds="Claude does Hermes’ thinking. Anthropic bills what he uses to your account. Hermes then restarts, which takes a few minutes."
          free={hermes.otherModel ? t('Current model: {model}', { model: hermes.otherModel }) : undefined}
          where={ANTHROPIC_KEYS}
          note={
            <>
              On a Claude Max, Ultra or Team plan?{' '}
              <a href={PLAN_CREDITS} target="_blank" rel="noreferrer" className="text-set underline">
                Claim your monthly API credits
              </a>
            </>
          }
          configured={hermes.configured}
          state={state}
          fields={[{ name: 'key', label: 'API key' }]}
          onSave={(values) => send(API.stackHermes, { anthropicKey: values.key! })}
          onFail={ignore}
        />
        <Source
          title="Discord (optional)"
          adds="Hermes posts his analyses and proposals in a Discord channel, and you can write to him there. Alerts are set under Notifications."
          where={`${HERMES_GUIDE}#discord`}
          whereLabel="Create the bot"
          configured={hermes.discord}
          state={null}
          fields={[
            { name: 'token', label: 'Bot token' },
            { name: 'users', label: 'Your Discord user ID (separate several with commas)', shown: true },
            { name: 'channel', label: 'Channel ID', shown: true },
          ]}
          changeLabel="Change"
          onSave={(values) => send(API.stackHermes, { discord: { token: values.token!, users: values.users!, channel: values.channel! } })}
          onRemove={() => send(API.stackHermes, { discord: null })}
          onFail={ignore}
        />
      </div>
      <Failure of={hermes} />
    </div>
  );
}
