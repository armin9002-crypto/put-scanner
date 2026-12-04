import { test, expect } from '@playwright/test';
import { installDeterministicCloudAccount } from './fixtures/cloudAccount';
import { installDeterministicMarketApi } from './fixtures/marketApi';

test('Portfolio route-entry refresh survives Strict Mode effect replay', async ({ page }) => {
  const market = await installDeterministicMarketApi(page);
  const prices = Promise.withResolvers<void>();
  let priceRequests = 0;
  await page.route('**/api/prices?**', async route => {
    priceRequests += 1;
    await prices.promise;
    await route.fallback();
  });
  await installDeterministicCloudAccount(page, {
    portfolio: [{ id: 'probe', ticker: 'LABU', optionType: 'put', strike: 90, expiration: '2028-01-21', contracts: 2, soldPrice: 8, soldDate: '2026-01-02', status: 'open', createdAt: '2026-01-02T15:00:00Z', updatedAt: '2026-01-02T15:00:00Z' }],
    watchlist: [],
    preferences: { portfolioMarkBasis: 'bid', portfolioGroupMode: 'none' },
  });
  await page.goto('/portfolio');
  await expect(page.getByRole('heading', { name: 'Portfolio', exact: true })).toBeVisible();
  const refresh = page.getByRole('button', { name: /Refresh open trades/i });
  try {
    await expect.poll(() => priceRequests).toBe(1);
    await expect(refresh).toBeDisabled();
    await expect.poll(() => market.counts.get('options') ?? 0).toBe(1);
    await refresh.dispatchEvent('click');
    expect(priceRequests).toBe(1);
  } finally {
    prices.resolve();
  }
  await expect(refresh).toBeEnabled({ timeout: 10_000 });
  expect(market.counts.get('prices') ?? 0).toBe(1);
  expect(market.aborted.get('prices') ?? 0).toBe(0);
  expect(market.counts.get('options') ?? 0).toBe(1);
});
