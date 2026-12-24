import { useEffect, useState } from 'react';
import { API } from '../../../shared/api.ts';
import { t } from '../../../shared/text.ts';
import type { HermesKeysChange, IbkrLoginChange, StackStatus } from '../../../shared/schemas.ts';
import { errorText, getJson, putJson } from '../api.ts';
import { Source } from './DataSourcesForm.tsx';

const POLL_MS = 5_000;
const ANTHROPIC_KEYS = 'https://platform.claude.com/keys/api-keys';
const PLAN_CREDITS = 'https://platform.claude.com/docs/en/about-claude/api-credits-for-subscribers';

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

// The paper account's login: IB Gateway waits for it, then logs in on its own and again each day.
export function IbkrLoginCard({ stack: { status, send } }: { stack: Stack }) {
  if (!status) return null;
  const { ibkr } = status;
  // A login that failed is asked for again, even kept (its user logged in elsewhere).
  const kept = ibkr.configured && ibkr.state !== 'failed';
  return (
    <Source
      title="IBKR paper account"
      adds="The login of your paper account, never the live one’s. IB Gateway logs in by itself within a minute or two, then every day."
      free={kept && ibkr.login ? t('Username: {login}', { login: ibkr.login }) : undefined}
      configured={kept}
      state={ibkr.state === 'applying' ? 'Logging in, a minute or two…' : null}
      given="Saved"
      fields={[
        { name: 'login', label: 'Username', shown: true },
        { name: 'password', label: 'Password', asTyped: true },
      ]}
      changeLabel="Change"
      action="Log in"
      needed
      failure={ibkr.error}
      onSave={(values) => send(API.stackIbkr, { login: values.login!, password: values.password! }).then(() => false)}
      onFail={ignore}
    />
  );
}

const KEY_ADDS = 'Claude does Hermes’ thinking. Anthropic bills what he uses to your account. Hermes then restarts, which takes a few minutes.';
// Hermes' Claude key: applied by running its setup again, then restarting it.
export function HermesKeysCards({ stack: { status, send }, title = 'Claude API key', adds = KEY_ADDS, label = 'API key' }: { stack: Stack; title?: string; adds?: string; label?: string }) {
  if (!status) return null;
  const { hermes } = status;
  let state: string | null = null;
  if (hermes.state === 'applying') state = 'Hermes is restarting, a few minutes…';
  else if (hermes.state === 'failed') state = 'Failed';
  return (
    <Source
      title={title}
      adds={adds}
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
      fields={[{ name: 'key', label }]}
      failure={hermes.error}
      onSave={(values) => send(API.stackHermes, { anthropicKey: values.key! })}
      onFail={ignore}
    />
  );
}
