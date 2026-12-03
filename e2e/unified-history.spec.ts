import { expect, test, type Page } from '@playwright/test';
import { installDeterministicCloudAccount } from './fixtures/cloudAccount';
import { installDeterministicMarketApi } from './fixtures/marketApi';

test.setTimeout(120_000);

const lot = {
  id: 'soxl-cohort', ticker: 'SOXL', optionType: 'put', strike: 50, contracts: 2,
  expiration: '2026-12-18', soldDate: '2026-08-31', soldPrice: 2.2834, status: 'assigned',
  assignment: { date: '2026-11-20', acquiredShares: 200, grossCost: 10000, acquisitionFees: 0,
    basisConfirmedThrough: '2026-11-20', events: [] },
  createdAt: '2026-08-31T18:00:00Z', updatedAt: '2026-11-20T20:00:00Z',
};
const sessions = ['2026-11-20', '2026-11-23', '2026-11-24', '2026-11-25', '2026-11-27', '2026-11-30', '2026-12-01', '2026-12-02'];

async function openHistory(page: Page, mobile: boolean) {
  await page.goto('/portfolio', { waitUntil: 'commit' });
  if (mobile) await page.getByRole('button', { name: /^History\b/ }).click();
  const history = page.locator('.portfolio-history-section:visible');
  await expect(history).toBeVisible({ timeout: 35_000 });
  return history;
}

test('one assigned investment reconciles on desktop and phone through consecutive sessions', async ({ page }, info) => {
  let date = '2026-12-01';
  let price = 45.67;
  const now = () => new Date(date + 'T19:15:00Z');
  await page.clock.setFixedTime(now());
  await installDeterministicMarketApi(page);
  const account = await installDeterministicCloudAccount(page, { portfolio: [lot], watchlist: [] });
  const requests: URL[] = [];
  page.on('request', request => { if (request.url().includes('/api/')) requests.push(new URL(request.url())); });
  await page.route('**/api/prices?**', route => {
    const observedAt = now().getTime() / 1000 - 60;
    return route.fulfill({ json: { SOXL: { price, priceObservedAt: observedAt, providerMarketTime: observedAt,
      providerSymbol: 'SOXL', fiveDay: 0, oneMonth: 0, threeMonth: 0 } } });
  });
  await page.route('**/api/chart-history?**', route => {
    const url = new URL(route.request().url());
    if (url.searchParams.get('mode') !== 'assignment-basis') return route.fallback();
    const from = url.searchParams.get('start')!;
    return route.fulfill({ json: { ticker: 'SOXL', providerSymbol: 'SOXL', from, through: date,
      sessions: sessions.filter(session => session >= from && session <= date), splits: [],
      splitEvidenceComplete: true, fetchedAt: now().getTime() } });
  });
  const mobile = info.project.name.startsWith('portrait');
  const history = await openHistory(page, mobile);
  const mode = history.getByLabel('History performance mode');
  const headline = history.locator('.portfolio-history-summary-grid').locator('.portfolio-summary-card').first();
  const chart = history.locator('.portfolio-realized-pnl-chart');
  await expect(mode).toHaveValue('shares');
  await expect(headline).toContainText('-$409.32');
  await expect(chart.getByRole('heading')).toHaveText('Total P&L by Investment Cohort');
  await expect(chart.getByRole('img', { name: /Nov '26.*Total P&L -\$409\.32/ })).toHaveCount(1);
  await expect(history.locator('.portfolio-history-grand-total:visible, .portfolio-history-mobile-grand-total:visible')).toContainText('-$409.32');
  await expect(history.locator('.portfolio-history-group-subtotal:visible, .portfolio-history-mobile-group-header:visible')).toContainText('-$409.32');
  await history.getByRole('button', { name: 'None', exact: true }).click();
  const row = mobile ? history.locator('.portfolio-history-mobile-row:visible') : history.locator('tbody tr:visible').filter({ hasText: 'SOXL' });
  if (mobile) await row.getByRole('button', { name: /SOXL/ }).click();
  await expect(row).toContainText('92 days');
  await expect(row).toContainText('-$409.32');
  await expect(row).toContainText('-16.24%');
  await expect(row).toContainText('-89.63%');
  await chart.getByLabel('Investment cohort metric').selectOption('blendedCapture');
  await expect(chart.getByRole('img')).toHaveAccessibleName(/P&L \/ Premium -89.63%/);
  await chart.getByLabel('Investment cohort metric').selectOption('realizedPnl');
  await history.getByRole('button', { name: 'Closed', exact: true }).click();
  await expect(mode).toHaveValue('shares');
  await history.getByRole('button', { name: 'All', exact: true }).click();
  await history.scrollIntoViewIfNeeded();
  await page.screenshot({ path: `e2e-artifacts/unified-history-${info.project.name}.png` });
  await mode.selectOption('options');
  await expect(headline).toContainText('$0.00');
  await expect(chart).toHaveCount(0); // A held assignment has no realized sale.
  if (mobile) await row.getByRole('button', { name: /SOXL/ }).click();
  await expect(row).toContainText('81 days');
  await expect(row).toContainText('$0.00');
  const before = requests.map(url => url.pathname);
  expect(before.filter(path => path === '/api/prices')).toHaveLength(1);
  expect(before.filter(path => path === '/api/options')).toHaveLength(0);
  expect(requests.filter(url => url.searchParams.get('mode') === 'assignment-basis')).toHaveLength(1);
  date = '2026-12-02';
  price = 48;
  await page.clock.setFixedTime(now());
  await page.getByRole('button', { name: /Refresh market marks/i }).click();
  await expect.poll(() => requests.filter(url => url.searchParams.get('mode') === 'assignment-basis').length).toBe(2);
  await expect(mode).toHaveValue('options');
  await mode.selectOption('shares');
  await expect(headline).toContainText('$56.68');
  await expect(chart.getByRole('img')).toHaveAccessibleName(/Nov '26.*Total P&L \$56.68/);
  expect(account.rows[0].revision).toBe(10);
  expect(account.rows[0].payload.data).toEqual([lot]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
});

test('fully liquidated and unreconciled lots default to option entry on both layouts', async ({ page }, info) => {
  await page.clock.setFixedTime(new Date('2026-12-01T19:15:00Z'));
  await installDeterministicMarketApi(page);
  const { assignment, ...legacy } = lot;
  const sold = { ...lot, assignment: { ...assignment, basisConfirmedThrough: '2026-11-25',
    events: [{ kind: 'sale', date: '2026-11-25', shares: 200, price: 50, fees: 0 }] } };
  await installDeterministicCloudAccount(page, { portfolio: [sold, { ...legacy, id: 'unconfirmed', realizedPnl: 100 }], watchlist: [] });
  const history = await openHistory(page, info.project.name.startsWith('portrait'));
  const mode = history.getByLabel('History performance mode');
  await expect(mode).toHaveValue('options');
  await expect(history.locator('.portfolio-realized-pnl-chart').getByRole('img')).toHaveAccessibleName(/Dec '26.*Realized P&L \$556.68/);
  await mode.selectOption('shares');
  await expect(history.locator('.portfolio-history-summary-grid')).toContainText('1/2 lots valued');
  const chart = history.locator('.portfolio-realized-pnl-chart');
  await expect(chart.getByRole('img', { name: /Nov '26.*Total P&L \$456.68/ })).toBeVisible();
  await expect(chart.getByRole('img', { name: /Unallocated/ })).toBeVisible();
});

test('first ownership confirmation switches the default and Options navigation retains an explicit selection', async ({ page, context }, info) => {
  await page.clock.setFixedTime(new Date('2026-12-01T19:15:00Z'));
  const mobile = info.project.name.startsWith('portrait');
  if (mobile) {
    const cdp = await context.newCDPSession(page);
    await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: { top: 47, bottom: 34 } });
  }
  await installDeterministicMarketApi(page);
  const legacy = { ...lot, assignment: undefined };
  await installDeterministicCloudAccount(page, { portfolio: [legacy], watchlist: [] });
  const history = await openHistory(page, mobile);
  const mode = history.getByLabel('History performance mode');
  await expect(mode).toHaveValue('options');
  await history.getByRole('button', { name: 'None', exact: true }).click();
  if (mobile) await history.locator('.portfolio-history-mobile-row__summary:visible').click();
  await history.getByRole('button', { name: /confirm assignment/i }).click();
  const dialog = page.getByRole('dialog', { name: 'Assigned shares' });
  if (mobile) await expect(dialog.locator('footer')).toHaveCSS('padding-bottom', '34px');
  await expect(dialog.getByText(/2 contracts · 200 shares/)).toBeVisible();
  await expect(dialog.getByLabel('Acquired shares')).toBeHidden();
  await expect(dialog.getByLabel('Assignment date (if known)')).toHaveValue('');
  await dialog.getByRole('button', { name: /I still hold all acquired shares/ }).click();
  await page.screenshot({ path: 'e2e-artifacts/unified-confirm-' + info.project.name + '.png' });
  await dialog.getByRole('button', { name: 'Confirm assignment' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(mode).toHaveValue('shares');
  await mode.selectOption('options');
  const optionsLink = history.getByRole('link', { name: mobile ? 'Open Options' : 'SOXL', exact: true });
  await optionsLink.click();
  await expect(page).toHaveURL(/\/options\/SOXL/);
  await page.getByRole('button', { name: /back to portfolio/i }).click();
  await expect(mode).toHaveValue('options');
});
