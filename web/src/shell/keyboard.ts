// How much of the page a phone's keyboard covers, as --keyboard: iOS lays it over the page, whose height does not change,
// and slides the page under it. A page pinched larger covers itself: not a keyboard.
export function followKeyboard() {
  const seen = window.visualViewport;
  if (!seen) return;
  const measure = () => {
    const covered = seen.scale > 1.01 ? 0 : Math.max(0, Math.round(window.innerHeight - seen.height - seen.offsetTop));
    document.documentElement.style.setProperty('--keyboard', `${covered}px`);
  };
  seen.addEventListener('resize', measure);
  seen.addEventListener('scroll', measure);
}

// Whether the desk is used by touch, as data-touch: an iPhone rings a button the page focuses, or a finger does after a
// field, as if a keyboard had led there. Tab says there is one: the ring is back.
export function followTouch() {
  const root = document.documentElement;
  window.addEventListener('pointerdown', ({ pointerType }) => root.toggleAttribute('data-touch', pointerType === 'touch'), true);
  window.addEventListener('keydown', ({ key }) => key === 'Tab' && root.removeAttribute('data-touch'), true);
}
