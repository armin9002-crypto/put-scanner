import { test, expect, type Page } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import { installDeterministicCloudAccount } from './fixtures/cloudAccount';
import { installDeterministicMarketApi } from './fixtures/marketApi';
import { portfolio, watchlist } from './fixtures/textSizeAccount';
import { usMarketDateIso } from '../shared/marketDate.js';

type PerformanceWindow = Window & { __longTasks: Array<{ start: number; duration: number }> };

// Opt-in production-build measurements, never a CI millisecond threshold.
const label = process.env.PERF_LABEL || 'baseline';
const routes = [
  ['portfolio', '/portfolio', 'Schedule of Positions'],
  ['options', '/options/TQQQ', 'Put Options'],
  ['watchlist', '/watchlist', 'Watchlist'],
  ['screener', '/screener', 'Screener'],
  ['pulse', '/pulse', 'ETF Pulse'],
  ['recommendations', '/recommendations', 'Recommendations'],
] as const;

const dayMs = 86_400_000;

function fixtureDates(now: Date) {
  const day = Date.parse(`${now.toISOString().slice(0, 10)}T00:00:00Z`) / 1000;
  const friday = day + ((5 - now.getUTCDay() + 7) % 7) * 86_400;
  return [friday + 14 * 86_400, friday + 35 * 86_400, friday + 77 * 86_400] as const;
}

function afterPaint(page: Page) {
  return page.evaluate(() => new Promise<number>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(performance.now())))));
}

const benchmarkRoutes = [['scanner', '/', 'Scanner'], ...routes] as const;
for (const [name, path, heading] of benchmarkRoutes) test(`${name} first navigation`, async ({ page, context }, testInfo) => {
  test.skip(!process.env.PERF_LABEL, 'Opt-in production benchmark; use playwright.performance.config.ts');
  const run = `${label}-${testInfo.repeatEachIndex}`;
  const now = new Date();
  const expirations = fixtureDates(now);
  const expiry = (timestamp: number) => new Date(timestamp * 1000).toISOString().slice(0, 10);
  const optionExpiry = expiry(expirations[1]);
  const observedAt = new Date(now.getTime() - 60_000);
  const market = await installDeterministicMarketApi(page, {
    optionCount: name === 'screener' || name === 'recommendations' ? 8 : 80,
    expirations, expirationFetchedAt: now.getTime(), datasetFetchedAt: now.getTime(),
    firstOptionLastTradeDate: Math.floor(observedAt.getTime() / 1000),
    priceObservedAt: Math.floor(observedAt.getTime() / 1000),
  });
  const providerResponses: Array<{ endpoint: string; attempts: number }> = [];
  page.on('response', response => {
    const url = new URL(response.url());
    if (url.pathname.startsWith('/api/')) providerResponses.push({
      endpoint: url.pathname.slice('/api/'.length),
      attempts: Number(response.headers()['x-putscanner-provider-attempts'] ?? 0),
    });
  });
  const history = Array.from({ length: 200 }, (_, i) => ({
    id: `perf-closed-${i}`, ticker: ['SPY', 'QQQ', 'TQQQ'][i % 3], optionType: 'put',
    strike: 90 + i / 10, expiration: '2026-08-21', contracts: 1, soldPrice: 2,
    soldDate: '2026-01-02', status: 'closed', closePrice: 1, closeDate: '2026-08-20',
    createdAt: '2026-01-02T12:00:00.000Z', updatedAt: '2026-08-20T12:00:00.000Z',
  }));
  const assignedDate = usMarketDateIso(new Date(now.getTime() - 60 * dayMs));
  const assigned = history.slice(0, 16).map((trade, index) => ({
    ...trade, closeDate: undefined, closePrice: undefined, id: `perf-assigned-${index}`, status: 'assigned', expiration: assignedDate,
    assignment: { date: assignedDate, acquiredShares: 100, grossCost: trade.strike * 100, acquisitionFees: 0,
      basisConfirmedThrough: usMarketDateIso(observedAt), events: [] },
  }));
  const open = Array.from({ length: 40 }, (_, i) => ({ ...portfolio[i % 4], id: `perf-open-${i}`, strike: 90 + i, expiration: optionExpiry }));
  const saved = Array.from({ length: 80 }, (_, i) => ({ ...watchlist[0], id: `TQQQ|put|${optionExpiry}|${90 + i}`, expiry: optionExpiry, expiryTimestamp: expirations[1], strike: 90 + i }));
  await installDeterministicCloudAccount(page, { portfolio: [...open, ...portfolio.slice(4), ...history, ...assigned], watchlist: saved });
  const errors: string[] = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(() => {
    (window as unknown as PerformanceWindow).__longTasks = [];
    new PerformanceObserver(list => (window as unknown as PerformanceWindow).__longTasks.push(...list.getEntries().map(e => ({ start: e.startTime, duration: e.duration })))).observe({ type: 'longtask', buffered: true });
  });
  const cdp = await context.newCDPSession(page);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
  await cdp.send('Network.enable');
  await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 60, downloadThroughput: 1_500_000, uploadThroughput: 750_000 });
  const scannerStart = Date.now();
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Scanner', exact: true })).toBeVisible();
  const scannerMountMs = Date.now() - scannerStart;
  await page.waitForTimeout(800);
  if (name === 'options') await page.getByRole('textbox', { name: 'Ticker symbol' }).fill('TQQQ');
  const initialAssets = await page.evaluate(() => performance.getEntriesByType('resource').map(e => e.name).filter(n => /\/assets\//.test(n)));
  expect(initialAssets.some(url => /\/(xlsx|PortfolioPage|OptionsPage|WatchlistPage|ScreenerPage|EtfPulsePage|RecommendationsPage)-/.test(url))).toBe(false);
  const before = Object.fromEntries(market.counts);
  await cdp.send('Profiler.enable');
  await cdp.send('Profiler.start');
  const start = await page.evaluate(() => performance.now());
  const trigger = name === 'options' ? page.getByRole('button', { name: 'Go to Option Chain' }) : page.locator(`a[href="${path}"]`).first();
  if (name !== 'scanner') await trigger.evaluate((el: HTMLElement) => el.click());
  if (name === 'portfolio') await expect(page.getByText(heading, { exact: true }).first()).toBeVisible();
  else if (name === 'options') await expect(page.locator('table').first()).toBeVisible();
  else await expect(page.getByRole('heading', { name: heading, exact: true }).first()).toBeVisible();
  const mount = await afterPaint(page);
  await page.waitForTimeout(1500);
  let actionMs: number | undefined;
  let refreshMs: number | undefined;
  if (name === 'screener') {
    await page.getByRole('combobox', { name: 'Expiration', exact: true }).selectOption('all');
    await page.getByRole('checkbox', { name: /Recent Trades Only/ }).uncheck();
    await page.getByRole('button', { name: /Load|Run Screener/i }).first().click();
    await page.getByRole('button', { name: /^(Confirm|Run scan)$/ }).click();
    await expect(page.getByText(/(?:contracts loaded|\d+ loaded)/i).first()).toBeVisible({ timeout: 120_000 });
    await expect(page.locator('tbody tr').nth(10)).toBeVisible();
  }
  if (name === 'portfolio') {
    const historySection = page.locator('.portfolio-history-section:visible');
    const mode = historySection.getByLabel('History performance mode');
    await expect(mode).toHaveValue('shares');
    await expect(historySection.getByRole('heading', { name: 'Total P&L by Investment Cohort' })).toBeVisible();
    const actionStart = await page.evaluate(() => performance.now());
    await mode.selectOption('options');
    await mode.selectOption('shares');
    await historySection.getByRole('button', { name: 'Closed', exact: true }).click();
    await historySection.getByRole('button', { name: 'All', exact: true }).click();
    actionMs = await afterPaint(page) - actionStart;
    await page.getByRole('button', { name: 'Expand Portfolio Analytics', exact: true }).click();
    await page.getByRole('button', { name: 'Collapse Portfolio Analytics', exact: true }).click();
    const expandHistory = page.getByRole('button', { name: 'Expand All', exact: true });
    if (await expandHistory.count()) await expandHistory.click();
  }
  if (name === 'pulse') {
    await expect(page.locator('tbody tr').nth(10)).toBeVisible();
    const actionStart = await page.evaluate(() => performance.now());
    await page.getByRole('group', { name: 'Performance window' }).getByRole('button').last().click();
    actionMs = await afterPaint(page) - actionStart;
  }
  if (name === 'recommendations') {
    const refresh = page.getByRole('button', { name: 'Refresh Recommendations', exact: true });
    const refreshStart = await page.evaluate(() => performance.now());
    await refresh.click();
    await expect(page.locator('.recommendations-header-meta')).toContainText(/contracts →/, { timeout: 120_000 });
    refreshMs = await afterPaint(page) - refreshStart;
  }
  if (name === 'portfolio' || name === 'watchlist') {
    market.delays.set('prices', 100);
    market.delays.set('options', 250);
    const refresh = page.getByRole('button', { name: name === 'portfolio' ? 'Refresh Market Marks' : 'Refresh All', exact: true }).filter({ visible: true }).first();
    await expect(refresh).toBeEnabled();
    const requestsBefore = market.counts.get('prices') ?? 0;
    const refreshStart = await page.evaluate(() => performance.now());
    await refresh.evaluate((el: HTMLElement) => el.click());
    await expect.poll(() => market.counts.get('prices') ?? 0).toBe(requestsBefore + 1);
    await expect(refresh).toBeEnabled();
    refreshMs = await afterPaint(page) - refreshStart;
  }
  const profile = await cdp.send('Profiler.stop');
  const activeSamples = new Set(profile.profile.nodes
    .filter(node => !['(idle)', '(program)'].includes(node.callFrame.functionName))
    .map(node => node.id));
  const measurements = await page.evaluate(() => ({
    assets: (performance.getEntriesByType('resource') as PerformanceResourceTiming[]).filter(e => /\/(assets|api)\//.test(e.name)).map(e => ({ name: new URL(e.name).pathname.split('/').pop(), start: e.startTime, responseEnd: e.responseEnd, duration: e.duration, bytes: e.encodedBodySize })),
    longTasks: (window as unknown as PerformanceWindow).__longTasks,
    rows: document.querySelectorAll('tbody tr').length,
  }));
  await mkdir('e2e-artifacts/performance', { recursive: true });
  const cpuMs = profile.profile.timeDeltas?.reduce((sum, delta, index) => {
    const nodeId = profile.profile.samples?.[index];
    return sum + (nodeId != null && activeSamples.has(nodeId) ? delta / 1000 : 0);
  }, 0);
  const mountMs = name === 'scanner' ? scannerMountMs : mount - start;
  await writeFile(`e2e-artifacts/performance/${run}-${name}.json`, JSON.stringify({ mountMs, actionMs, refreshMs, cpuMs, navigationStart: start, initialAssets, before, after: Object.fromEntries(market.counts), providerResponses, ...measurements }, null, 2));
  await writeFile(`e2e-artifacts/performance/${run}-${name}.cpuprofile`, JSON.stringify(profile.profile));
  await page.screenshot({ path: `e2e-artifacts/performance/${run}-${name}.png` });
  console.log(JSON.stringify({ name, mountMs, rows: measurements.rows, requests: Object.fromEntries(market.counts) }));
  expect(errors).toEqual([]);
});

test('mobile route visual sanity', async ({ page }) => {
  test.skip(!process.env.PERF_LABEL, 'Opt-in production browser verification');
  await page.setViewportSize({ width: 390, height: 844 });
  const now = new Date();
  const expirations = fixtureDates(now);
  const expiry = new Date(expirations[1] * 1000).toISOString().slice(0, 10);
  await installDeterministicMarketApi(page, { optionCount: 80, expirations, expirationFetchedAt: now.getTime(), datasetFetchedAt: now.getTime() });
  await installDeterministicCloudAccount(page, {
    portfolio: portfolio.map(trade => trade.status === 'open' ? { ...trade, expiration: expiry } : trade),
    watchlist: watchlist.map(item => ({ ...item, id: `${item.ticker}|put|${expiry}|${item.strike}`, expiry, expiryTimestamp: expirations[1] })),
  });
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  for (const path of ['/', ...routes.map(([, path]) => path)]) {
    await page.goto(path);
    await expect(page.locator('main')).toBeVisible();
    if (path === '/options/TQQQ') await expect(page.locator('.mobile-financial-table tbody tr').first()).toBeVisible();
    else await expect(page.getByRole('heading').first()).toBeVisible();
    await expect(page.getByText('Loading...', { exact: true })).toHaveCount(0);
    await page.waitForTimeout(500);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
    await page.screenshot({ path: `e2e-artifacts/performance/${label}-mobile-${path.replaceAll('/', '-') || 'scanner'}.png` });
    if (path === '/portfolio') {
      await page.getByRole('button', { name: /History/ }).first().click();
      await page.getByTestId('rolling-historical-analytics').scrollIntoViewIfNeeded();
      await page.screenshot({ path: `e2e-artifacts/performance/${label}-mobile-history.png` });
    }
  }
  expect(errors).toEqual([]);
});

test('warm routes and retained heap', async ({ page, context }) => {
  test.skip(!process.env.PERF_LABEL, 'Opt-in production browser benchmark');
  const now = new Date();
  const market = await installDeterministicMarketApi(page, {
    expirations: fixtureDates(now), expirationFetchedAt: now.getTime(), datasetFetchedAt: now.getTime(),
  });
  await installDeterministicCloudAccount(page, { portfolio: [], watchlist: [] });
  await page.goto('/');
  const cdp = await context.newCDPSession(page);
  const cycles = [];
  for (let cycle = 0; cycle < 4; cycle++) {
    const pulseStart = await page.evaluate(() => performance.now());
    await page.locator('a[href="/pulse"]').first().evaluate((el: HTMLElement) => el.click());
    await expect(page.locator('tbody tr').nth(10)).toBeVisible();
    const usableMs = await afterPaint(page) - pulseStart;
    if (cycle > 0) {
      const refresh = page.getByRole('button', { name: /Refresh/ }).filter({ visible: true }).first();
      await refresh.click();
      await expect(refresh).toBeEnabled();
    }
    await page.locator('a[href="/watchlist"]').first().evaluate((el: HTMLElement) => el.click());
    await expect(page.getByRole('heading', { name: 'Watchlist' })).toBeVisible();
    await page.locator('a[href="/"]').first().evaluate((el: HTMLElement) => el.click());
    await expect(page.getByRole('heading', { name: 'Scanner', exact: true })).toBeVisible();
    await cdp.send('HeapProfiler.collectGarbage');
    const { usedSize } = await cdp.send('Runtime.getHeapUsage');
    const localStorageBytes = await page.evaluate(() => Object.entries(localStorage).reduce((bytes, [key, value]) => bytes + (key.length + value.length) * 2, 0));
    cycles.push({ usableMs, usedSize, localStorageBytes, requests: Object.fromEntries(market.counts) });
  }
  await mkdir('e2e-artifacts/performance', { recursive: true });
  await writeFile(`e2e-artifacts/performance/${label}-warm-memory.json`, JSON.stringify(cycles, null, 2));
});
