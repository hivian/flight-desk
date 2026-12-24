import { join } from 'node:path';
import { devices, type Browser } from 'playwright';
import { VERSION as CHART_PREFS_VERSION } from '../../web/src/chart/chart-prefs-migrations.ts';
import { THEME_STORAGE_KEY } from '../../web/src/theme.ts';
import { formatPct } from '../../shared/format.ts';
import { DEMO_PASSWORD, labelDemoPrices, MA, VOLUME_BARS } from './capture.ts';

// The desk on a phone, installed (the whole screen, no browser's bar), in the dark theme: its five tabs' worth of
// pictures, on the same demo engine. The ticket is filled, never sent.
const SETTLE_MS = 700;

export async function phoneStills(browser: Browser, url: string, out: string): Promise<void> {
  const context = await browser.newContext({ ...devices['iPhone 14'], viewport: { width: 390, height: 844 } });
  const api = (path: string) => new URL(`/api/${path}`, url).href;
  const put = (path: string, data: unknown) => context.request.put(api(path), { data: JSON.stringify(data), headers: { 'content-type': 'application/json' } });
  await context.request.post(api('session'), { data: { password: DEMO_PASSWORD } });
  await put('prefs/chart', { version: CHART_PREFS_VERSION, period: '15m', indicators: [MA, VOLUME_BARS] });
  await put('prefs/mantra', '');
  await put('prefs/first-steps', { done: [], hidden: true });
  const page = await context.newPage();
  page.on('pageerror', (failure) => console.error('Page error (phone):', failure.message));
  await labelDemoPrices(page);
  await page.addInitScript((themeKey) => localStorage.setItem(themeKey, 'dark'), THEME_STORAGE_KEY);
  await page.goto(url, { waitUntil: 'networkidle' });
  const shot = async (name: string) => {
    await page.waitForTimeout(SETTLE_MS);
    await page.screenshot({ path: join(out, `phone-${name}.png`) });
  };
  const tab = (name: string) => page.getByRole('radiogroup', { name: 'View', exact: true }).getByRole('radio', { name: new RegExp(`^${name}`) }).tap();
  const button = (name: string) => page.getByRole('button', { name: name, exact: true });

  await page.getByRole('region', { name: 'Now' }).getByRole('button', { name: 'Talk to Hermes' }).waitFor();
  await shot('now');
  await tab('Chart');
  await button('Buy').waitFor();
  await shot('chart');
  await button('Buy').tap();
  await page.getByLabel('Order with stop and target').check();
  await page.getByRole('radiogroup', { name: 'Risk' }).getByRole('radio', { name: formatPct(0.25, 2) }).tap();
  // The size at the top of the window: the risk's bar and the shares it makes, whole.
  await page.getByRole('radiogroup', { name: 'Risk' }).evaluate((presets) => presets.closest('section')!.scrollIntoView({ block: 'start' }));
  await shot('ticket');
  await button('Close the order').tap();
  // Hermes on the stock he analysed.
  await tab('Symbols');
  await page.getByRole('button', { name: /^NVDA/ }).first().tap();
  await button('Buy').waitFor();
  await tab('Hermes');
  await page.getByText('Levels', { exact: true }).first().waitFor();
  await page.waitForTimeout(SETTLE_MS);
  await page.getByText('Levels', { exact: true }).last().evaluate((heading) => heading.scrollIntoView({ block: 'start' }));
  await shot('hermes');
  await tab('Logbook');
  await page.getByRole('radiogroup', { name: 'Logbook' }).getByRole('radio', { name: new RegExp(`^Trades`) }).tap();
  await shot('logbook');
  await context.close();
}
