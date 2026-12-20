import { useState } from 'react';
import { MAX_TAGS, TAG_NAME_MAX, type JournalTag, type JournalTags } from '../../../shared/journal-tags.ts';
import { t } from '../../../shared/i18n.ts';
import { useJournalTags } from './journal-tags.ts';

type ListProps = { title: string; addLabel: string; placeholder: string; tags: JournalTag[]; onChange: (update: (tags: JournalTag[]) => JournalTag[]) => void };

// One closed list: each tag renamed in place (the trades that carry it follow) or retired (offered no more, still on
// the trades that carry it, taken back with a click), a new one added under them.
function TagList({ title, addLabel, placeholder, tags, onChange }: ListProps) {
  const [name, setName] = useState('');
  const edit = (id: string, change: Partial<JournalTag>) => onChange((list) => list.map((tag) => (tag.id === id ? { ...tag, ...change } : tag)));
  const added = name.trim();
  const taken = tags.some((tag) => tag.name.toLowerCase() === added.toLowerCase());
  const retired = tags.filter((tag) => tag.retired);
  return (
    <section className="grid content-start gap-2">
      <h3 className="font-bold text-ink">{title}</h3>
      <ul className="grid divide-y divide-rule border-y border-rule">
        {tags
          .filter((tag) => !tag.retired)
          .map((tag) => (
            <li key={tag.id} className="flex items-center gap-2 py-1.5">
              {/* Renamed on leaving the field; an empty name puts the old one back. */}
              <input
                key={tag.name}
                aria-label={t('Renommer {name}', { name: tag.name })}
                defaultValue={tag.name}
                maxLength={TAG_NAME_MAX}
                onBlur={(event) => {
                  const next = event.target.value.trim();
                  if (next && next !== tag.name) edit(tag.id, { name: next });
                  else event.target.value = tag.name;
                }}
                onKeyDown={(event) => event.key === 'Enter' && event.currentTarget.blur()}
                className="min-w-0 flex-1 field py-1 text-2xs"
              />
              <button type="button" onClick={() => edit(tag.id, { retired: true })} aria-label={t('Retirer {name}', { name: tag.name })} className="btn btn-secondary text-2xs">
                {t('Retirer')}
              </button>
            </li>
          ))}
      </ul>
      {retired.length > 0 && (
        <p className="flex flex-wrap items-baseline gap-x-2 text-2xs text-muted">
          {t('Retirés, gardés sur leurs trades :')}
          {retired.map((tag) => (
            <button key={tag.id} type="button" onClick={() => edit(tag.id, { retired: false })} aria-label={t('Reprendre {name}', { name: tag.name })} className="underline decoration-dotted hover:text-ink">
              {tag.name}
            </button>
          ))}
        </p>
      )}
      {tags.length < MAX_TAGS && (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            onChange((list) => [...list, { id: crypto.randomUUID(), name: added, retired: false }]);
            setName('');
          }}
          className="flex gap-2"
        >
          <input aria-label={addLabel} value={name} maxLength={TAG_NAME_MAX} onChange={(event) => setName(event.target.value)} placeholder={placeholder} className="min-w-0 flex-1 field py-1 text-2xs" />
          <button type="submit" disabled={!added || taken} className="btn btn-primary text-2xs">
            {t('Ajouter')}
          </button>
        </form>
      )}
    </section>
  );
}

// The setups and the mistakes, the two closed lists of the journal: the ticket offers the setups, the Trades view both,
// the Performance view counts by each, Hermes reads them.
export function JournalTagsEditor() {
  const [tags, setTags] = useJournalTags();
  const change = (kind: keyof JournalTags) => (update: (list: JournalTag[]) => JournalTag[]) => setTags((current) => ({ ...current, [kind]: update(current[kind]) }));
  return (
    <section className="grid gap-4 border-t border-rule pt-6">
      <div>
        <h2 className="text-base font-bold text-ink">{t('Setups et erreurs')}</h2>
        <p className="mt-1 max-w-prose text-2xs text-muted">
          {t('Le setup se choisit dans le ticket, ou après coup dans Trades ; les erreurs se notent dans Trades sur un trade clôturé. La Performance compte chacun, Hermes les lit et peut proposer des erreurs avec son verdict.')}
        </p>
      </div>
      <div className="grid gap-6 desk:grid-cols-2">
        <TagList title={t('Setups')} addLabel={t('Nouveau setup')} placeholder={t('Gap d’ouverture')} tags={tags.setups} onChange={change('setups')} />
        <TagList title={t('Erreurs')} addLabel={t('Nouvelle erreur')} placeholder={t('Revanche après une perte')} tags={tags.mistakes} onChange={change('mistakes')} />
      </div>
    </section>
  );
}
