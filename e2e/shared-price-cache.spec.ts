import { expect, test } from '@playwright/test';
import { installDeterministicCloudAccount } from './fixtures/cloudAccount';
import { installDeterministicMarketApi } from './fixtures/marketApi';
import { SCREENER_TICKERS } from '../shared/screenerUniverse.js';

test('Portfolio and Scanner share eligible ticker coverage across navigation', async ({ page }, testInfo) => {
  await page.clock.setFixedTime(new Date('2026-11-30T18:30:00Z'));
  await installDeterministicMarketApi(page);
  const cloud = await installDeterministicCloudAccount(page, { watchlist: [], portfolio: [{
    id: 'cache-probe', ticker: 'SOXL', optionType: 'put', strike: 50, expiration: '2026-10-16',
    contracts: 1, soldPrice: 2, soldDate: '2026-09-01', status: 'assigned',
    createdAt: '2026-09-01T18:00:00Z', updatedAt: '2026-11-20T20:00:00Z',
    assignment: { date: '2026-10-16', acquiredShares: 100, grossCost: 5000, acquisitionFees: 0,
      basisConfirmedThrough: '2026-11-30', events: [] },
  }] });
  const requests: URL[] = [];
  await page.route('**/api/prices?**', async route => {
    const url = new URL(route.request().url());
    requests.push(url);
    const tickers = url.searchParams.get('tickers')!.split(',');
    await route.fulfill({ json: Object.fromEntries(tickers.map(ticker => [ticker, {
      providerSymbol: ticker, price: ticker === 'SOXL' ? 40 : 96, change: 1, changePct: 1,
      priceObservedAt: Date.parse('2026-11-30T18:00:00Z') / 1000,
      fiveDay: 1, oneMonth: 2, threeMonth: 3,
    }])) });
  });
  const prices = page.locator('.status-badge').filter({ has: page.locator('#freshness-scanner-prices') });
  const portfolio = page.getByRole('link', { name: 'Portfolio', exact: true }).filter({ visible: true }).first();
  const scanner = page.getByRole('link', { name: 'Scanner', exact: true }).filter({ visible: true }).first();
  const refresh = page.getByRole('button', { name: /Refresh market marks/i }).first();
  await page.goto('/portfolio', { waitUntil: 'commit' });
  await expect.poll(() => requests.length).toBe(1);
  await expect(refresh).toBeEnabled();
  expect(requests[0].searchParams.get('tickers')).toBe('SOXL');
  await scanner.click();
  await expect(prices).toBeVisible();
  await expect(prices).toHaveAttribute('data-status', /^(fresh|cached)$/);
  expect(requests).toHaveLength(2);
  const missing = requests[1].searchParams.get('tickers')!.split(',');
  expect(missing).toEqual(expect.arrayContaining(['TQQQ', 'LABU']));
  expect(missing).not.toContain('SOXL');
  expect(requests[1].searchParams.has('revalidate')).toBe(false);
  await portfolio.click();
  await expect(refresh).toBeEnabled();
  await expect(page.locator('.portfolio-history-section:visible')).toContainText('$4,000.00');
  expect(requests).toHaveLength(2);
  await refresh.click();
  await expect(refresh).toBeEnabled();
  await expect.poll(() => requests.length).toBe(3);
  expect(requests.at(-1)?.searchParams.get('tickers')).toBe('SOXL');
  expect(requests.at(-1)?.searchParams.get('revalidate')).toBe('1');
  const countAfterRefresh = requests.length;
  await scanner.click();
  await expect(prices).toHaveAttribute('data-status', /^(fresh|cached)$/);
  expect(requests).toHaveLength(countAfterRefresh);
  expect(cloud.rows[0].revision).toBe(10);
  console.log('Browser prices calls, Portfolio → Scanner → Portfolio refresh → Scanner:', requests.map(url => url.searchParams.get('tickers')!.split(',').length));

  await page.clock.setFixedTime(new Date('2026-11-30T18:34:00Z'));
  await portfolio.click();
  await expect(refresh).toBeEnabled();
  await refresh.click();
  await expect.poll(() => requests.length).toBe(4);
  await expect(refresh).toBeEnabled();
  await scanner.click();
  await expect(prices).toHaveAttribute('data-status', 'stale');
  await expect(page.getByText('Price stale', { exact: true }).first()).toBeVisible();
  expect(requests).toHaveLength(4);
  await page.screenshot({ path: testInfo.outputPath('scanner-stale-prices.png') });
});

test('cold Scanner uses one browser price batch for the full universe', async ({ page }) => {
  const market = await installDeterministicMarketApi(page);
  await installDeterministicCloudAccount(page, { portfolio: [], watchlist: [] });
  const pricesRequest = page.waitForRequest('**/api/prices?**');
  await page.goto('/', { waitUntil: 'commit' });
  const request = await pricesRequest;
  const badge = page.locator('.status-badge').filter({ has: page.locator('#freshness-scanner-prices') });
  await expect(badge).toHaveAttribute('data-status', 'fresh');
  const tickers = new URL(request.url()).searchParams.get('tickers')!.split(',');
  expect(tickers).toHaveLength(SCREENER_TICKERS.length);
  expect(market.counts.get('prices')).toBe(1);
  console.log('Cold Scanner price requests:', market.counts.get('prices'), 'symbols:', tickers.length);
});
