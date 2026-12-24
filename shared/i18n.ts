import { EN, type Plural } from './i18n-en.ts';

// The desk's language, one for the whole desk: the page, the engine's refusals and notices, the alerts to Hermes and
// the numbers follow it. French is the source: every text is written in French in the code, inside t() (translated
// where it is used) or msg() (kept as it is, translated later), and i18n-en.ts gives the English. i18n.test.ts checks
// that every French text has its English and none is left over.
export const LANGUAGES = ['fr', 'en'] as const;
export type Language = (typeof LANGUAGES)[number];
export const isLanguage = (value: unknown): value is Language => LANGUAGES.includes(value as Language);
const LOCALES: Record<Language, string> = { fr: 'fr-FR', en: 'en-US' };

let current: Language = 'fr';
export const language = () => current;
export const setLanguage = (next: Language) => void (current = next);
// The numbers' locale: 1 234,56 in French, 1,234.56 in English.
export const locale = () => LOCALES[current];

// Marks a French text given to t() later (a table's values): read by the completeness test as t() is.
export const msg = (text: string) => text;

// A table of texts (a label by kind, a title by period) read in the desk's language: each string of it, however deep,
// goes through t() when it is read, so the table is written once in French (its texts in msg()) and read anywhere.
export function translated<T extends object>(table: T): T {
  return new Proxy(table, {
    get(target, key, receiver) {
      const value: unknown = Reflect.get(target, key, receiver);
      if (typeof value === 'string') return t(value);
      // A frozen object (a React element) is given as it is: a proxy may not stand in for it.
      return value !== null && typeof value === 'object' && !Object.isFrozen(value) ? translated(value) : value;
    },
  });
}

// French texts that take a plural, by count: the key is the singular, as written in the code.
const FR_PLURALS: Record<string, Plural> = {
  '{count} action': { one: '{count} action', other: '{count} actions' },
  'Position : {count} action.': { one: 'Position : {count} action.', other: 'Position : {count} actions.' },
  '{count} action {symbol} restera sans stop.': { one: '{count} action {symbol} restera sans stop.', other: '{count} actions {symbol} resteront sans stop.' },
  '{count} ordre, jusqu’à {worst}': { one: '{count} ordre, jusqu’à {worst}', other: '{count} ordres, jusqu’à {worst}' },
  'non lue': { one: 'non lue', other: 'non lues' },
  '{count} trade': { one: '{count} trade', other: '{count} trades' },
  '{count} tracé': { one: '{count} tracé', other: '{count} tracés' },
  '{count} bougie': { one: '{count} bougie', other: '{count} bougies' },
  '{count} indicateur': { one: '{count} indicateur', other: '{count} indicateurs' },
  '{count} jour': { one: '{count} jour', other: '{count} jours' },
  'Hermes analyse le graphique depuis {count} minute…': { one: 'Hermes analyse le graphique depuis {count} minute…', other: 'Hermes analyse le graphique depuis {count} minutes…' },
  '{count} réponse de Hermes à lire': { one: '{count} réponse de Hermes à lire', other: '{count} réponses de Hermes à lire' },
  'Hermes analyse depuis {count} minute : plus long que d’habitude. Annule et relance si rien ne vient.': { one: 'Hermes analyse depuis {count} minute : plus long que d’habitude. Annule et relance si rien ne vient.', other: 'Hermes analyse depuis {count} minutes : plus long que d’habitude. Annule et relance si rien ne vient.' },
  '{count} position': { one: '{count} position', other: '{count} positions' },
  '{count} tour joué': { one: '{count} tour joué', other: '{count} tours joués' },
  '{count} séance': { one: '{count} séance', other: '{count} séances' },
  'En moyenne, {count} séance par tour.': { one: 'En moyenne, {count} séance par tour.', other: 'En moyenne, {count} séances par tour.' },
  'sur {count} trade avec R': { one: 'sur {count} trade avec R', other: 'sur {count} trades avec R' },
  '{count} relevé': { one: '{count} relevé', other: '{count} relevés' },
  '{count} relevé importé.': { one: '{count} relevé importé.', other: '{count} relevés importés.' },
  '{count} vente': { one: '{count} vente', other: '{count} ventes' },
  '{count} proposition en attente': { one: '{count} proposition en attente', other: '{count} propositions en attente' },
  '{count} ligne': { one: '{count} ligne', other: '{count} lignes' },
  '{count} opération': { one: '{count} opération', other: '{count} opérations' },
  '{count} ordre': { one: '{count} ordre', other: '{count} ordres' },
  '{count} vente sans achat connu : relevé titres incomplet ?': { one: '{count} vente sans achat connu : relevé titres incomplet ?', other: '{count} ventes sans achat connu : relevé titres incomplet ?' },
  '{count} gagnant': { one: '{count} gagnant', other: '{count} gagnants' },
  '{count} perdant': { one: '{count} perdant', other: '{count} perdants' },
  '{count} gagnante': { one: '{count} gagnante', other: '{count} gagnantes' },
  '{count} similaire': { one: '{count} similaire', other: '{count} similaires' },
  '{count} tracé affiché': { one: '{count} tracé affiché', other: '{count} tracés affichés' },
  '{count} tracé masqué': { one: '{count} tracé masqué', other: '{count} tracés masqués' },
  'avec {count} échange précédent': { one: 'avec {count} échange précédent', other: 'avec les {count} échanges précédents' },
  '{count} appel après {sessions} séances': { one: '{count} appel après {sessions} séances', other: '{count} appels après {sessions} séances' },
  '{count} plan noté': { one: '{count} plan noté', other: '{count} plans notés' },
  '{count} trades un jour ordinaire, {max} au plus.': { one: '{count} trade un jour ordinaire, {max} au plus.', other: '{count} trades un jour ordinaire, {max} au plus.' },
  '{count} note de Hermes à lire': { one: '{count} note de Hermes à lire', other: '{count} notes de Hermes à lire' },
  'Journal, {count} note non lue': { one: 'Journal, {count} note non lue', other: 'Journal, {count} notes non lues' },
};

const rules = new Map<string, Intl.PluralRules>();
const form = (entry: string | Plural, count: unknown): string => {
  if (typeof entry === 'string') return entry;
  if (typeof count !== 'number') return entry.other;
  let rule = rules.get(current);
  if (!rule) rules.set(current, (rule = new Intl.PluralRules(locale())));
  return entry[rule.select(count) as keyof Plural] ?? entry.other;
};

// A French text in the desk's language, its {names} filled in: a number is written in the language's own way, a string
// as given. `count` picks the plural form, when the text has one.
export function t(text: string, params: Record<string, string | number> = {}): string {
  const entry = current === 'fr' ? (FR_PLURALS[text] ?? text) : (EN[text] ?? text);
  return form(entry, params.count).replace(/\{(\w+)\}/g, (match, name: string) => {
    const value = params[name];
    return value === undefined ? match : typeof value === 'number' ? value.toLocaleString(locale()) : value;
  });
}
