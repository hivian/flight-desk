// Run before every unit test file. jsdom has no dialog methods: the page's dialogs open and close here as in the
// browser, the close event with them. Nothing in the node environment.
if (typeof HTMLDialogElement !== 'undefined') {
  const dialog = HTMLDialogElement.prototype as HTMLDialogElement & { show: () => void; showModal: () => void; close: () => void };
  dialog.show ??= function (this: HTMLDialogElement) {
    this.open = true;
  };
  dialog.showModal ??= function (this: HTMLDialogElement) {
    this.open = true;
  };
  dialog.close ??= function (this: HTMLDialogElement) {
    if (!this.open) return;
    this.open = false;
    this.dispatchEvent(new Event('close'));
  };
}
// A French browser: the desk is in English whatever the browser's language.
if (typeof navigator !== 'undefined') Object.defineProperty(navigator, 'language', { value: 'fr-FR', configurable: true });
// Nor any layout: an element scrolled into view stays where it is.
if (typeof Element !== 'undefined') Element.prototype.scrollIntoView ??= function () {};
// Nor any width: the page is laid out as on the desk, not as on a phone, unless a test says otherwise.
if (typeof window !== 'undefined') window.matchMedia ??= () => ({ matches: true, addEventListener() {}, removeEventListener() {} }) as unknown as MediaQueryList;
