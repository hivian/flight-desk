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
