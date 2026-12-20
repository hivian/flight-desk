import { JOURNAL_TAGS_PREF, journalTagsOf, type JournalTags } from '../../../shared/journal-tags.ts';
import { useRemotePrefs } from '../use-remote-prefs.ts';

// The trader's setups and mistakes, kept by the engine with the other preferences (Hermes reads them), a copy in this
// browser.
const STORAGE_KEY = 'flight-desk:journal-tags';
function load(): JournalTags {
  try {
    return journalTagsOf(JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null'));
  } catch {
    return journalTagsOf(null);
  }
}
export const useJournalTags = () => useRemotePrefs<JournalTags>(JOURNAL_TAGS_PREF, STORAGE_KEY, load, journalTagsOf);
