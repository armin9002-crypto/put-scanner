import { expect, test, type Page } from '@playwright/test';
import { installDeterministicCloudAccount } from './fixtures/cloudAccount';
import { checkChartScale } from './fixtures/textSizeChecks';
import { installDeterministicMarketApi } from './fixtures/marketApi';

test.setTimeout(120_000);

const assigned = {
  id: 'soxl-assignment', ticker: 'SOXL', optionType: 'put', strike: 50,
  expiration: '2026-10-16', contracts: 2, soldPrice: 2.2834, soldDate: '2026-09-01',
  status: 'assigned', createdAt: '2026-09-01T18:00:00Z', updatedAt: '2026-11-20T20:00:00Z',
  assignment: {
    date: '2026-10-16', acquiredShares: 200, grossCost: 10000, acquisitionFees: 0,
    basisConfirmedThrough: '2026-11-30', events: [{ kind: 'sale', date: '2026-11-20', shares: 100, price: 55, fees: 0 }],
  },
};

async function historySection(page: Page, portrait: boolean) {
  if (portrait) await page.getByRole('button', { name: /^History\b/ }).click({ timeout: 30_000 });
  const history = page.locator('.portfolio-history-section:visible');
  await expect(history).toBeVisible({ timeout: 30_000 });
  await history.getByRole('button', { name: 'None', exact: true }).click();
  return history;
}

test('assignment-only History marks, liquidates and reloads without option exposure', async ({ page }, info) => {
  await page.clock.setFixedTime(new Date('2026-11-30T18:30:00Z'));
  await installDeterministicMarketApi(page);
  const cloud = await installDeterministicCloudAccount(page, { portfolio: [assigned], watchlist: [] });
  const prices: string[] = [];
  const chains: string[] = [];
  let failQuote = false;
  page.on('request', request => { if (new URL(request.url()).pathname === '/api/options') chains.push(request.url()); });
  await page.route('**/api/prices?**', route => {
    prices.push(new URL(route.request().url()).searchParams.get('tickers') ?? '');
    if (failQuote) return route.fulfill({ status: 502, json: { error: 'Synthetic quote failure' } });
    return route.fulfill({ json: { SOXL: { providerSymbol: 'SOXL', price: 40, priceObservedAt: Date.parse('2026-11-30T18:00:00Z') / 1000, providerMarketTime: Date.parse('2026-11-30T18:00:00Z') / 1000,
      fiveDay: 1, oneMonth: 1, threeMonth: 1 } } });
  });
  await page.goto('/portfolio', { waitUntil: 'commit' });
  const portrait = info.project.name.startsWith('portrait-');
  const history = await historySection(page, portrait);
  await history.getByRole('button', { name: 'Assigned', exact: true }).click();
  await history.getByLabel('Assigned ownership state').selectOption('partially_sold');
  const cards = history.locator('.portfolio-history-summary-grid');
  await expect(cards).toContainText('-$43.32');
  await expect(cards).toContainText('-$771.66');
  await expect(history.getByLabel('History performance mode')).toHaveValue('shares');
  expect(prices).toEqual(['SOXL']);
  expect(chains).toEqual([]);
  expect(cloud.rows[0].revision).toBe(10);
  expect(cloud.requests.filter(request => request.startsWith('PATCH') && request.includes('portfolio'))).toEqual([]);
  await expect(page.locator('.mobile-position-row:visible, [data-trade-ticker]:visible')).toHaveCount(0);
  const refresh = page.getByRole('button', { name: 'Refresh market marks', exact: false });
  await expect(refresh).toBeEnabled();
  failQuote = true;
  await refresh.click();
  await expect(cards).toContainText('Share value · stale');
  await expect(cards).toContainText('-$43.32');
  expect(cloud.rows[0].revision).toBe(10);
  failQuote = false;
  await refresh.click();
  await expect(cards).toContainText('Share market value');
  expect(cloud.rows[0].revision).toBe(10);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
  await history.evaluate(element => element.scrollIntoView({ block: 'start' }));
  await page.screenshot({ path: 'e2e-artifacts/assignment-history-' + info.project.name + '.png' });
  if (portrait) await history.locator('.portfolio-history-mobile-row__summary:visible').click();
  await history.getByRole('button', { name: /manage shares/i }).click();
  const dialog = page.getByRole('dialog', { name: 'Assigned shares' });
  const economics = dialog.getByRole('region', { name: 'Assigned lot economics' });
  await expect(economics).toContainText('$47.7166');
  await expect(economics).toContainText('$728.34');
  await expect(economics).toContainText('Current quote');
  await checkChartScale(page, economics.locator('dt'));
  expect(await dialog.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
  await economics.scrollIntoViewIfNeeded();
  await page.screenshot({ path: 'e2e-artifacts/assignment-editor-' + info.project.name + '.png' });
  await dialog.getByText('Advanced reconciliation').click();
  await dialog.getByRole('button', { name: 'Sale', exact: true }).click();
  const sale = dialog.getByRole('group', { name: 'Share sale 2' });
  await expect(sale.getByLabel('Shares sold')).toHaveValue('100');
  await dialog.getByRole('button', { name: 'Save assignment' }).click();
  await expect(dialog.getByRole('alert')).toContainText('execution price');
  await sale.getByLabel('Sale price per share ($)').fill('60');
  await expect(economics).toContainText('$1,956.68');
  await dialog.getByRole('button', { name: 'Save assignment' }).click();
  await expect(dialog).toHaveCount(0);
  expect(cloud.rows[0].revision).toBe(11);
  const stored = (cloud.rows[0].payload.data as (typeof assigned)[])[0];
  expect(stored.assignment.events).toHaveLength(2);
  expect(stored.assignment.basisConfirmedThrough).toBe('2026-11-30');
  expect(stored.soldPrice).toBe(2.2834);
  expect(stored).not.toHaveProperty('latestMarketData');
  await expect(history.getByLabel('History performance mode')).toHaveValue('options');
  await history.getByLabel('Assigned ownership state').selectOption('sold');
  await expect(cards).toContainText('$1,956.68');
  await page.reload({ waitUntil: 'commit' });
  const restored = await historySection(page, portrait);
  await expect(restored.locator('.portfolio-history-summary-grid')).toContainText('$1,956.68');
  expect(prices).toEqual(['SOXL', 'SOXL', 'SOXL']);
  expect(chains).toEqual([]);
  expect(cloud.rows[0].revision).toBe(11);
  expect(cloud.requests.filter(request => request.startsWith('PATCH') && request.includes('portfolio'))).toHaveLength(1);
});

test('legacy reconciliation is lot-scoped and shares one underlying request with open puts', async ({ page }, info) => {
  await page.clock.setFixedTime(new Date('2026-11-30T18:30:00Z'));
  await installDeterministicMarketApi(page);
  const { assignment: facts, ...base } = assigned;
  const legacy = { ...base, id: 'legacy', strike: 45, realizedPnl: 200, resolvedDate: '2026-10-16' };
  const open = { ...base, id: 'open', contracts: 1, status: 'open', expiration: '2027-01-15' };
  const cloud = await installDeterministicCloudAccount(page, {
    portfolio: [legacy, open, { ...base, assignment: facts }], watchlist: [],
  });
  const requests: URL[] = [];
  page.on('request', request => { if (request.url().includes('/api/')) requests.push(new URL(request.url())); });
  await page.route('**/api/prices?**', route => route.fulfill({ json: { SOXL: {
    providerSymbol: 'SOXL', price: 48, priceObservedAt: Date.parse('2026-11-30T18:00:00Z') / 1000,
    fiveDay: 1, oneMonth: 1, threeMonth: 1,
  } } }));
  await page.goto('/portfolio', { waitUntil: 'commit' });
  const portrait = info.project.name.startsWith('portrait-');
  const history = await historySection(page, portrait);
  await history.getByRole('button', { name: 'Assigned', exact: true }).click();
  await history.getByLabel('Assigned ownership state').selectOption('unconfirmed');
  if (portrait) await history.locator('.portfolio-history-mobile-row__summary:visible').click();
  await history.getByRole('button', { name: /confirm assignment/i }).click();
  const dialog = page.getByRole('dialog', { name: 'Assigned shares' });
  await expect(dialog.getByLabel('Acquired shares')).toHaveValue('200');
  await expect(dialog.getByLabel('Gross acquisition cost ($)')).toHaveValue('9000');
  await expect(dialog.getByLabel('Acquisition fees ($)')).toHaveValue('0');
  await expect(dialog.getByLabel('Assignment date (if known)')).toHaveValue('');
  await expect(dialog.getByLabel('Assignment basis preview')).toContainText('$456.68');
  await expect(dialog.getByLabel('Basis confirmed through')).toBeHidden();
  await dialog.getByText('Advanced reconciliation').click();
  await dialog.getByLabel('Assigned contracts').fill('1');
  await expect(dialog.getByLabel('Acquired shares')).toHaveValue('100');
  await expect(dialog.getByLabel('Gross acquisition cost ($)')).toHaveValue('4500');
  await dialog.getByRole('button', { name: /I still hold all acquired shares/ }).click();
  await page.screenshot({ path: 'e2e-artifacts/assignment-legacy-' + info.project.name + '.png' });
  await dialog.getByRole('button', { name: 'Confirm assignment' }).click();
  await expect(dialog).toHaveCount(0);
  const stored = cloud.rows[0].payload.data as (typeof assigned & { sourceLotId?: string })[];
  const slices = stored.filter(lot => lot.sourceLotId === 'legacy');
  expect(slices.map(lot => [lot.contracts, lot.status, lot.assignment?.acquiredShares])).toEqual([
    [1, 'assigned', 100], [1, 'assigned', undefined],
  ]);
  expect(stored.filter(lot => lot.status === 'open').map(lot => lot.id)).toEqual(['open']);
  expect(slices[0].assignment.date).toBeNull();
  expect(cloud.rows[0].revision).toBe(11);
  await history.getByLabel('Assigned ownership state').selectOption('holding');
  await expect(history.locator('.portfolio-history-summary-grid')).toContainText('$528.34');
  await expect(history).toContainText('Assigned — Holding');
  await expect(history).toContainText('$528.34');
  await history.evaluate(element => element.scrollIntoView({ block: 'start' }));
  await page.screenshot({ path: 'e2e-artifacts/assignment-legacy-marked-' + info.project.name + '.png' });
  expect(requests.filter(url => url.pathname === '/api/prices').map(url => url.searchParams.get('tickers'))).toEqual(['SOXL']);
  const chains = requests.filter(url => url.pathname === '/api/options');
  expect(chains.length).toBeGreaterThan(0);
  for (const url of chains) expect(url.searchParams.get('date')).toBe(String(Date.parse(open.expiration) / 1000));
});
