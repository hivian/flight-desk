// A link to a block of Réglages from anywhere on the page (the news tab without its key, the fundamental analysis
// without Eulerpool's): the page opens Réglages at that block.
export const OPEN_SETTINGS = 'desk:open-settings';
export const DATA_SETTINGS_BLOCK = 'settings-data';
export const openSettings = (block: string) => window.dispatchEvent(new CustomEvent(OPEN_SETTINGS, { detail: block }));
