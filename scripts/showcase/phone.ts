import { join } from 'node:path';
import { devices, type Browser } from 'playwright';
import { VERSION as CHART_PREFS_VERSION } from '../../web/src/chart/chart-prefs-migrations.ts';
import { THEME_STORAGE_KEY } from '../../web/src/theme.ts';
import { LANGUAGE_STORAGE_KEY } from '../../web/src/language.ts';
import { formatPct } from '../../shared/format.ts';
import { t } from '../../shared/i18n.ts';
import { DEMO_PASSWORD, labelDemoPrices, MA, SHOWCASE_LANG, VOLUME_BARS } from './capture.ts';

// The desk on a phone, installed (the whole screen, no browser's bar), in the dark theme: its five tabs' worth of
// pictures, on the same demo engine. The ticket is filled, never sent.
const SETTLE_MS = 700;

export async function phoneStills(browser: Browser, url: string, out: string): Promise<void> {
  const context = await browser.newContext({ ...devices['iPhone 14'], viewport: { width: 390, height: 844 } });
  const api = (path: string) => new URL(`/api/${path}`, url).href;
  const put = (path: string, data: unknown) => context.request.put(api(path), { data: JSON.stringify(data), headers: { 'content-type': 'application/json' } });
  await context.request.post(api('session'), { data: { password: DEMO_PASSWORD } });
  await put('prefs/chart', { version: CHART_PREFS_VERSION, period: '15m', indicators: [MA, VOLUME_BARS] });
  await put('prefs/language', SHOWCASE_LANG);
  await put('prefs/mantra', '');
  await put('prefs/first-steps', { done: [], hidden: true });
  const page = await context.newPage();
  page.on('pageerror', (failure) => console.error('Erreur de la page (téléphone) :', failure.message));
  await labelDemoPrices(page);
  await page.addInitScript(([themeKey, languageKey, lang]) => {
    localStorage.setItem(themeKey, 'dark');
    localStorage.setItem(languageKey, lang);
  }, [THEME_STORAGE_KEY, LANGUAGE_STORAGE_KEY, SHOWCASE_LANG] as const);
  await page.goto(url, { waitUntil: 'networkidle' });
  const shot = async (name: string) => {
    await page.waitForTimeout(SETTLE_MS);
    await page.screenshot({ path: join(out, `phone-${name}.png`) });
  };
  const tab = (name: string) => page.getByRole('radiogroup', { name: t('Vue'), exact: true }).getByRole('radio', { name: new RegExp(`^${t(name)}`) }).tap();
  const button = (name: string) => page.getByRole('button', { name: t(name), exact: true });

  await page.getByRole('region', { name: t('Maintenant') }).getByRole('button', { name: t('Parler à Hermes') }).waitFor();
  await shot('now');
  await tab('Graphique');
  await button('Achat').waitFor();
  await shot('chart');
  await button('Achat').tap();
  await page.getByLabel(t('Ordre avec stop et objectif')).check();
  await page.getByRole('radiogroup', { name: t('Risque') }).getByRole('radio', { name: formatPct(0.25, 2) }).tap();
  // The size at the top of the window: the risk's bar and the shares it makes, whole.
  await page.getByRole('radiogroup', { name: t('Risque') }).evaluate((presets) => presets.closest('section')!.scrollIntoView({ block: 'start' }));
  await shot('ticket');
  await button("Fermer l'ordre").tap();
  // Hermes on the stock he analysed.
  await tab('Valeurs');
  await page.getByRole('button', { name: /^NVDA/ }).first().tap();
  await button('Achat').waitFor();
  await tab('Hermes');
  await page.getByText(t('Niveaux'), { exact: true }).first().waitFor();
  await page.waitForTimeout(SETTLE_MS);
  await page.getByText(t('Niveaux'), { exact: true }).last().evaluate((heading) => heading.scrollIntoView({ block: 'start' }));
  await shot('hermes');
  await tab('Carnet');
  await page.getByRole('radiogroup', { name: t('Carnet') }).getByRole('radio', { name: new RegExp(`^${t('Trades')}`) }).tap();
  await shot('logbook');
  await context.close();
}
