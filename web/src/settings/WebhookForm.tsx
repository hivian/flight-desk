import { API } from '../../../shared/api.ts';
import { t } from '../../../shared/text.ts';
import type { WebhookStatus } from '../../../shared/schemas.ts';
import { deleteJson, errorText, putJson } from '../api.ts';
import type { useEngineData } from '../use-engine.ts';
import { Source } from './DataSourcesForm.tsx';

const DISCORD_GUIDE = 'https://support.discord.com/hc/en-us/articles/228383668-Intro-to-Webhooks';

// A channel of the trader's own, by its webhook's address: kept once a first message has reached it, never shown again.
export function WebhookForm({ webhook: { data: status, error, set, fail } }: { webhook: ReturnType<typeof useEngineData<WebhookStatus>> }) {
  const reject = (failure: unknown) => Promise.reject(new Error(errorText(failure)));
  if (error) return <p className="text-sm text-critical-ink">{error}</p>;
  if (!status) return <p className="text-sm text-muted">Loading…</p>;
  return (
    <Source
      title="Webhook"
      adds={
        status.host
          ? t('The desk posts to your channel on {host}.', { host: status.host })
          : 'Your alerts, Hermes’ daily signal and his reviews in a Discord, Slack or Mattermost channel. In Discord: channel settings › Integrations › Webhooks › New webhook, then copy its URL.'
      }
      free={status.configured ? undefined : 'Kept once a first message has reached the channel.'}
      where={DISCORD_GUIDE}
      whereLabel="Discord’s guide"
      configured={status.configured}
      state={null}
      fields={[{ name: 'url', label: 'Webhook URL' }]}
      changeLabel="Change"
      onSave={(values) => putJson<WebhookStatus>(API.webhookSettings, values).then(set, reject)}
      onRemove={() => deleteJson<WebhookStatus>(API.webhookSettings).then(set, reject)}
      onFail={fail}
    />
  );
}
