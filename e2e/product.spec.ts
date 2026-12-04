import { expect, test } from '@playwright/test';
import { installDeterministicCloudAccount } from './fixtures/cloudAccount';
import { installDeterministicMarketApi } from './fixtures/marketApi';
import { SCREENER_CHUNKS } from '../shared/screenerUniverse.js';

const EXACT_EXPIRATION = 1_798_761_600;
const NEAR_EXPIRATION = 1_789_689_600;
let consoleErrors: string[] = [];
let marketHarness: Awaited<ReturnType<typeof installDeterministicMarketApi>>;

test.beforeEach(async ({ page }) => {
  consoleErrors = [];
  page.on('console', message => {
    if (message.type() === 'error' && !message.text().includes('ERR_BLOCKED_BY_CLIENT.Inspector')) consoleErrors.push(message.text());
  });
  page.on('pageerror', error => consoleErrors.push(error.message));
  await page.addInitScript(({ nearExpiration, exactExpiration }) => {
    // Deliberately obsolete account data: Stage 7A must never render it.
    localStorage.setItem('put_scanner_portfolio_trades', JSON.stringify([{ id: 'legacy-b', ticker: 'LEGACYB', notes: 'LEGACY B' }]));
    localStorage.setItem('put_scanner_watchlist', JSON.stringify([{ id: 'legacy-watch', ticker: 'LEGACYB', note: 'LEGACY WATCH B' }]));
    localStorage.setItem('scanner_option_expirations_v2', JSON.stringify({
      TQQQ: { dates: [nearExpiration, exactExpiration], updatedAt: new Date().toISOString() },
    }));
  }, { nearExpiration: NEAR_EXPIRATION, exactExpiration: EXACT_EXPIRATION });
  marketHarness = await installDeterministicMarketApi(page);
  await installDeterministicCloudAccount(page, { portfolio: [], watchlist: [], preferences: {} });
});

test.afterEach(async ({ page }, testInfo) => {
  if (testInfo.status !== testInfo.expectedStatus) {
    await testInfo.attach('page-url.txt', { body: page.url(), contentType: 'text/plain' });
    await testInfo.attach('console-errors.txt', { body: consoleErrors.join('\n') || '(none)', contentType: 'text/plain' });
  }
});

test('viewport workflow is deterministic, cloud-authoritative, and usable', async ({ page }) => {
  test.setTimeout(180_000);
  await page.goto('/');
  await expect(page.getByPlaceholder(/Filter \/ Search by Ticker|Search ticker/i).first()).toBeVisible();

  await page.goto('/options/TQQQ');
  await expect(page.getByText('TQQQ', { exact: true }).first()).toBeVisible();
  await expect(page.getByText('Put chain').or(page.getByText(/^Puts \d+$/)).first()).toBeVisible();

  await page.goto('/screener');
  await expect(page.getByRole('button', { name: /Load|Run Screener/i }).first()).toBeVisible();

  await page.goto('/watchlist');
  await expect(page.getByRole('heading', { name: 'Watchlist', exact: true })).toBeVisible();
  await expect(page.getByText(/LEGACY WATCH B/)).toHaveCount(0);

  await page.goto('/portfolio');
  await expect(page.getByRole('heading', { name: 'Portfolio', exact: true })).toBeVisible();
  await expect(page.getByText(/LEGACY B/)).toHaveCount(0);
  const mobileActions = page.getByRole('button', { name: 'Portfolio actions' });
  const desktopMaintenance = page.getByRole('button', { name: 'Maintenance', exact: true });
  const emptyPortfolio = page.getByText('No open positions', { exact: true });
  await expect(mobileActions.or(desktopMaintenance).or(emptyPortfolio).first()).toBeVisible();
  let maintenanceOpened = false;
  if (await mobileActions.isVisible()) {
    await mobileActions.click();
    await page.getByRole('button', { name: 'Portfolio Maintenance' }).click();
    maintenanceOpened = true;
  } else if (await desktopMaintenance.isVisible()) {
    await desktopMaintenance.click();
    maintenanceOpened = true;
  }
  if (maintenanceOpened) {
    const maintenance = page.getByRole('dialog', { name: 'Portfolio Maintenance' });
    await expect(maintenance).toBeVisible();
    const box = await maintenance.boundingBox();
    const viewport = page.viewportSize();
    expect(box).not.toBeNull();
    expect(viewport).not.toBeNull();
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.y).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(viewport!.width);
    expect(box!.y + box!.height).toBeLessThanOrEqual(viewport!.height);
    await maintenance.getByRole('button', { name: 'Close', exact: true }).click();
  } else {
    await expect(emptyPortfolio).toBeVisible();
  }

  await page.goto('/pulse');
  await expect(page.getByText('ETF Pulse').first()).toBeVisible();

  await page.goto('/?account-ui-fixture=synced');
  await expect(page.getByRole('dialog')).toBeVisible();
  await expect(page.getByLabel('Cloud account status')).toBeVisible();
  expect(consoleErrors, consoleErrors.join('\n')).toEqual([]);
});

test('ETF Pulse performance window is shared by table and visuals without another request', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-1440x900', 'one deterministic desktop ETF Pulse interaction scenario');
  test.setTimeout(120_000);
  await page.goto('/pulse');
  await expect(page.getByText('ETF Pulse Visuals')).toBeVisible({ timeout: 30_000 });

  const topSelector = page.locator('.pulse-period-control');
  const bottomSelector = page.locator('.pulse-visual-period-control');
  await expect(topSelector.locator('button[aria-pressed="true"]')).toHaveText('30D');
  await expect(bottomSelector.locator('button[aria-pressed="true"]')).toHaveText('30D');
  const requestsBefore = [...marketHarness.counts.values()].reduce((sum, count) => sum + count, 0);

  await bottomSelector.getByRole('button', { name: '6M', exact: true }).click();
  await expect(topSelector.locator('button[aria-pressed="true"]')).toHaveText('6M');
  await expect(bottomSelector.locator('button[aria-pressed="true"]')).toHaveText('6M');

  await topSelector.getByRole('button', { name: '30D', exact: true }).click();
  await expect(bottomSelector.locator('button[aria-pressed="true"]')).toHaveText('30D');
  await expect(page.locator('svg[aria-label="Momentum quadrant using 30D return and RSI"]:visible')).toBeVisible();
  await expect(page.locator('a[title*="30D:"]:visible').first()).toBeVisible();
  expect([...marketHarness.counts.values()].reduce((sum, count) => sum + count, 0)).toBe(requestsBefore);
});

test('Scanner expiration selector stays operable and uses authoritative per-ticker counts', async ({ page }, testInfo) => {
  test.skip(!['desktop-1440x900', 'portrait-390x844'].includes(testInfo.project.name), 'representative desktop and iPhone-sized Scanner scenarios');
  await page.unroute('**/api/**');
  const scannerTickers = SCREENER_CHUNKS.flatMap(chunk => chunk.tickers);
  const expirationsByTicker = Object.fromEntries(scannerTickers.map((ticker, index) => [
    ticker,
    [NEAR_EXPIRATION, ...(index < 7 ? [EXACT_EXPIRATION] : []), ...(index < 6 ? [1_801_180_800] : [])],
  ]));
  marketHarness = await installDeterministicMarketApi(page, { expirationsByTicker });
  await page.goto('/');

  const expirationSelect = page.locator('select[aria-label="Scanner expiration"], .scanner-control-plane__expiration select').first();
  await expect(expirationSelect).toBeVisible();
  await expect(page.getByText(new RegExp(`^${scannerTickers.length} results`)).first()).toBeVisible();
  await expirationSelect.click();
  await expect(expirationSelect).toBeFocused();

  await expirationSelect.selectOption(`date_${EXACT_EXPIRATION}`);
  await expect(page.getByText(/^7 results/).first()).toBeVisible();
  await expirationSelect.selectOption('date_1801180800');
  await expect(page.getByText(/^6 results/).first()).toBeVisible();
  expect(marketHarness.counts.get('screener-expirations')).toBeLessThanOrEqual(2, 'development Strict Mode may abort and restart the mount request once');
  expect(consoleErrors, consoleErrors.join('\n')).toEqual([]);
});

test('Scanner snapshot maintenance stops queued work when the route is abandoned', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-1440x900', 'one deterministic Scanner cancellation scenario');
  marketHarness.delays.set('options', 250);
  await page.goto('/');
  await expect(page.getByPlaceholder(/Filter \/ Search by Ticker|Search ticker/i).first()).toBeVisible();

  const update = page.locator('.scanner-control-plane__update');
  await expect(update).toBeVisible();
  await update.click();
  await expect.poll(() => marketHarness.counts.get('options') ?? 0, { timeout: 10_000 }).toBe(3);

  await page.goto('/screener');
  await expect(page.getByRole('button', { name: /Load|Run Screener/i }).first()).toBeVisible();
  await page.waitForTimeout(400);

  expect(marketHarness.counts.get('options') ?? 0).toBe(3, 'unmount aborts the active bounded set before queued snapshots start');
});

test('Screener retries failed batches only and preserves successful rows', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-1440x900', 'one deterministic desktop request-count scenario');
  test.setTimeout(120_000);
  await page.unroute('**/api/**');
  const harness = await installDeterministicMarketApi(page, { failScreenerChunkOnce: 1 });
  await installDeterministicCloudAccount(page, { portfolio: [], watchlist: [] });
  await page.goto('/screener', { waitUntil: 'commit' });
  await page.getByRole('checkbox', { name: 'Recent Trades Only' }).uncheck();
  await page.getByRole('button', { name: /Load|Run Screener/i }).first().click();
  await page.getByRole('button', { name: /Run scan|Confirm/i }).click();
  await expect(page.getByText('Some results could not be loaded.')).toBeVisible();
  const contractRows = page.locator('tbody tr').filter({ has: page.locator('a[href^="/options/"]') });
  await expect(contractRows.first()).toBeVisible();
  const rowsBefore = await contractRows.count();
  const retry = page.waitForRequest(request => new URL(request.url()).pathname === '/api/screener-batch');
  await page.getByRole('button', { name: 'Retry failed results' }).click();
  const retryQuery = new URL((await retry).url()).searchParams;
  expect(retryQuery.get('chunk')).toBe('1');
  expect(retryQuery.get('revalidate')).toBe('1');
  expect(retryQuery.has('_')).toBe(true);
  await expect(page.getByText('Some results could not be loaded.')).toHaveCount(0);
  await expect.poll(() => contractRows.count()).toBeGreaterThan(rowsBefore);
  expect(harness.counts.get('screener-batch')).toBe(SCREENER_CHUNKS.length + 1);
  expect(harness.counts.get('screener-1')).toBe(2);
  expect(consoleErrors.every(error => error.includes('503'))).toBe(true);
});

test('Recommendations loads with zero market calls, refreshes through the bounded graph, and keeps every audit interaction local', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-1440x900', 'one deterministic Recommendations request-graph scenario');
  test.setTimeout(180_000);
  await page.goto('/recommendations');
  await expect(page.getByText('Nothing has been analyzed yet.')).toBeVisible();
  expect([...marketHarness.counts.values()].reduce((sum, count) => sum + count, 0)).toBe(0);

  await page.getByRole('button', { name: 'Refresh Recommendations' }).click();
  await expect(page.getByText('NO TRADE', { exact: true })).toBeVisible({ timeout: 120_000 });
  expect(marketHarness.counts.get('etf-pulse')).toBe(1);
  expect(marketHarness.counts.get('screener-batch')).toBe(14);
  const afterRefresh = [...marketHarness.counts.values()].reduce((sum, count) => sum + count, 0);

  await page.locator('.recommendations-board-sort select').selectOption('ticker');
  const firstSummary = page.locator('.recommendations-board-row').first();
  await firstSummary.locator('.recommendations-expand-button').click();
  const frontierCandidate = page.locator('.recommendations-frontier-list button').first();
  if (await frontierCandidate.count()) {
    await frontierCandidate.hover();
    await frontierCandidate.click();
    const evidence = page.getByRole('dialog', { name: /recommendation evidence/i });
    await expect(evidence).toBeVisible();
    expect([...marketHarness.counts.values()].reduce((sum, count) => sum + count, 0)).toBe(afterRefresh);
    await evidence.getByRole('button', { name: /Watch|Watching/ }).click();
    expect([...marketHarness.counts.values()].reduce((sum, count) => sum + count, 0)).toBe(afterRefresh);
    await evidence.getByRole('button', { name: 'Open Contract' }).click();
    await expect(page.locator('.option-detail-drawer')).toBeVisible();
    expect([...marketHarness.counts.values()].reduce((sum, count) => sum + count, 0)).toBe(afterRefresh);
    await page.locator('.option-detail-drawer').getByRole('button', { name: /Close option detail/i }).click();
  }

  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Methodology' }).click();
  await expect(page.getByRole('dialog', { name: 'Full Methodology' })).toBeVisible();
  await page.getByRole('button', { name: /Export Evaluation Snapshot/ }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toMatch(/^put-scanner-recommendations-v4-/);
  expect([...marketHarness.counts.values()].reduce((sum, count) => sum + count, 0)).toBe(afterRefresh);
  expect(consoleErrors, consoleErrors.join('\n')).toEqual([]);
});

test('production-scale Recommendations keeps painting through Decision, refreshes twice, and cancels without replacing the prior run', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-1440x900', 'one deterministic production-scale responsiveness scenario');
  test.setTimeout(180_000);
  await page.unroute('**/api/**');
  marketHarness = await installDeterministicMarketApi(page, { optionCount: 36 });
  await page.addInitScript(() => {
    const state = { beats: 0, maximumGapMs: 0, lastBeat: performance.now(), decisionPaints: 0 };
    (window as typeof window & { __recommendationHeartbeat?: typeof state }).__recommendationHeartbeat = state;
    window.setInterval(() => {
      const now = performance.now();
      state.maximumGapMs = Math.max(state.maximumGapMs, now - state.lastBeat);
      state.lastBeat = now;
      state.beats += 1;
      if (document.body.textContent?.includes('Applying deterministic policy')) state.decisionPaints += 1;
    }, 20);
  });
  await page.goto('/recommendations');

  await page.getByRole('button', { name: 'Refresh Recommendations' }).click();
  await expect(page.getByRole('button', { name: 'Applying deterministic policy' })).toBeVisible({ timeout: 120_000 });
  await page.keyboard.press('Tab');
  await expect(page.locator('.recommendations-verdict-strip')).toBeVisible({ timeout: 120_000 });
  await expect(page.getByRole('heading', { name: 'Full Opportunity Board / Audit' })).toBeVisible();
  const firstUpdated = await page.locator('.recommendations-header-meta').textContent();
  const heartbeat = await page.evaluate(() => (window as typeof window & { __recommendationHeartbeat: { beats: number; maximumGapMs: number; decisionPaints: number } }).__recommendationHeartbeat);
  expect(heartbeat.beats).toBeGreaterThan(2);
  expect(heartbeat.decisionPaints).toBeGreaterThan(0);

  await page.getByRole('button', { name: 'Refresh Recommendations' }).click();
  await expect(page.getByRole('button', { name: 'Applying deterministic policy' })).toBeVisible({ timeout: 120_000 });
  await expect(page.getByRole('button', { name: 'Refresh Recommendations' })).toBeVisible({ timeout: 120_000 });
  await expect(page.locator('.recommendations-verdict-strip')).toBeVisible();

  marketHarness.delays.set('screener-batch', 500);
  await page.getByText('Only evaluate options ≥60 DTE').click();
  await page.getByRole('button', { name: 'Refresh Recommendations' }).click();
  await expect(page.getByRole('button', { name: 'Cancel' })).toBeVisible();
  await page.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByRole('button', { name: 'Refresh Recommendations' })).toBeVisible();
  await expect(page.locator('.recommendations-header-meta')).toContainText(firstUpdated?.split(' · ')[0] ?? 'Updated');
  await expect(page.locator('.recommendations-attempt-notice--cancelled')).toContainText('showing previous run');
  await expect(page.locator('.recommendations-verdict-strip')).toBeVisible();
  expect(consoleErrors, consoleErrors.join('\n')).toEqual([]);
});

test('Scanner filtering and exact-expiry navigation remain request-bounded', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-1440x900', 'one deterministic desktop request-graph scenario');
  test.setTimeout(120_000);
  await page.goto('/');
  const filter = page.getByPlaceholder(/Filter \/ Search by Ticker|Search ticker/i);
  await expect(filter).toBeVisible();
  const beforeFilter = [...marketHarness.counts.values()].reduce((sum, count) => sum + count, 0);
  await filter.fill('TQQQ');
  await expect(page.getByText('1 results')).toBeVisible();
  expect([...marketHarness.counts.values()].reduce((sum, count) => sum + count, 0)).toBe(beforeFilter);
  const expiration = page.locator('label').filter({ hasText: /^Expiration/ }).locator('..').locator('select').first();
  await expiration.selectOption(`date_${EXACT_EXPIRATION}`);
  const card = page.locator('a[href="/options/TQQQ?expiry=2027-01-01"]').first();
  await expect(card).toBeVisible();
  await card.click();
  await expect(page).toHaveURL(/\/options\/TQQQ\?expiry=2027-01-01$/);
  await expect(page.getByRole('row').filter({ hasText: '90.00' }).last()).toBeVisible();
  expect(marketHarness.counts.get('ticker-detail') ?? 0).toBeLessThanOrEqual(2);
});

test('Scanner reset clears local criteria and option rows use drawer-only detail inspection', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-1440x900', 'one deterministic desktop interaction scenario');
  test.setTimeout(120_000);
  await page.goto('/?q=TQQQ&leverage=3x&type=Sector&expiry=2027-01-01&sort=fiveDay&liquidity=mediumPlus');
  const filter = page.getByPlaceholder(/Filter \/ Search by Ticker|Search ticker/i).first();
  await expect(filter).toHaveValue('TQQQ');
  await expect(page.getByText('6 active controls', { exact: true })).toBeVisible();
  await page.locator('.scanner-reset-filters').click();
  await expect(filter).toHaveValue('');
  await expect(page.getByText('0 active controls', { exact: true })).toBeVisible();
  expect(new URL(page.url()).pathname).toBe('/');
  expect(new URL(page.url()).search).toBe('');

  await page.goto('/options/TQQQ?expiry=2027-01-01');
  const row = page.getByRole('row').filter({ hasText: '90.00' }).last();
  await expect(row).toBeVisible();
  await row.hover();
  await expect(page.getByText(/Last Trade Date:/)).toHaveCount(0);
  await row.focus();
  await row.press('Enter');
  await expect(page.locator('.option-detail-drawer')).toBeVisible();
  await page.locator('.option-detail-drawer').getByRole('button', { name: /Close option detail/i }).click();
  await row.getByRole('button', { name: /watchlist/i }).click();
  await expect(page.locator('.option-detail-drawer')).toHaveCount(0);
});

test('mobile Scanner keeps Reset Filters in the existing filter sheet', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'portrait-390x844', 'one deterministic phone interaction scenario');
  await page.goto('/?q=TQQQ&leverage=3x&type=Sector&expiry=2027-01-01&sort=fiveDay&liquidity=mediumPlus');
  const filter = page.getByPlaceholder(/Filter \/ Search by Ticker|Search ticker/i).first();
  await expect(filter).toHaveValue('TQQQ');
  await page.locator('.mobile-control-button').click();
  const filterSheet = page.getByRole('dialog', { name: 'Scanner filters' });
  await expect(filterSheet).toBeVisible();
  await filterSheet.getByRole('button', { name: 'Reset Filters', exact: true }).click();
  await expect(filter).toHaveValue('');
  await expect(filterSheet).toBeVisible();
  await filterSheet.getByRole('button', { name: 'Apply', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Filters', exact: true })).toBeVisible();
  expect(new URL(page.url()).pathname).toBe('/');
  expect(new URL(page.url()).search).toBe('');
});

test('detail drawer, transient Pulse cancellation, and Account conflict UI remain bounded', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-1440x900', 'one consolidated deterministic desktop scenario');
  test.setTimeout(180_000);
  await page.goto('/options/SPY?expiry=2027-01-01');
  await expect(page.getByRole('row').filter({ hasText: '90.00' }).last()).toBeVisible();
  const beforeDrawer = [...marketHarness.counts.values()].reduce((sum, count) => sum + count, 0);
  await page.getByRole('row').filter({ hasText: '90.00' }).last().click();
  const drawer = page.locator('.option-detail-drawer');
  await expect(drawer.getByRole('heading', { name: 'Position Calculator' })).toBeVisible();
  await drawer.getByRole('textbox', { name: 'Contracts' }).fill('2');
  await expect(drawer.getByText('$400.00', { exact: true }).first()).toBeVisible();
  expect([...marketHarness.counts.values()].reduce((sum, count) => sum + count, 0)).toBe(beforeDrawer);
  await drawer.getByRole('button', { name: /Close option detail/i }).click();

  marketHarness.delays.set('etf-pulse', 350);
  await page.goto('/pulse');
  await expect(page.getByRole('status', { name: 'ETF Pulse loading' })).toBeVisible();
  await page.goto('/watchlist');
  await expect(page.getByRole('heading', { name: 'Watchlist' })).toBeVisible();
  await page.waitForTimeout(450);
  expect(marketHarness.aborted.get('etf-pulse') ?? 0).toBeGreaterThanOrEqual(1);

  await page.goto('/?account-ui-fixture=conflict');
  await expect(page.getByText(/changed on another device/i).first()).toBeVisible();
  await expect(page.getByRole('button', { name: 'Reload Latest Cloud Data' })).toBeVisible();
});
