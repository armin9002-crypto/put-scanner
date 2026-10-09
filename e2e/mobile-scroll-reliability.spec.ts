import { expect, test, type Locator, type Page } from '@playwright/test';
import * as XLSX from 'xlsx';
import { installDeterministicMarketApi } from './fixtures/marketApi';
import { installDeterministicCloudAccount } from './fixtures/cloudAccount';
import { checkNavigation } from './fixtures/textSizeChecks';

const viewports = [
  { width: 320, height: 844 }, { width: 375, height: 812 }, { width: 390, height: 844 },
  { width: 430, height: 932 }, { width: 844, height: 390 },
];

test('mobile safe areas keep Pulse controls and sheet actions reachable', async ({ page }, info) => {
  test.skip(info.project.name !== 'portrait-390x844', 'safe-area regression');
  await installDeterministicMarketApi(page);
  const session = await page.context().newCDPSession(page);
  await session.send('Emulation.setSafeAreaInsetsOverride', { insets: { top: 59, bottom: 34, left: 0, right: 0 } });
  await page.goto('/pulse');
  await expect(page.locator('.mobile-financial-table-row:not(.mobile-pulse-loading-row)').first()).toBeVisible();
  await expect(page.locator('.mobile-page-header')).toHaveCSS('padding-top', '59px');
  await expect(page.locator('.mobile-bottom-nav')).toHaveCSS('padding-bottom', '34px');
  await checkTable(page);
  await page.getByRole('tab', { name: 'Heatmap', exact: true }).click();
  await page.mouse.move(5, 600);
  await page.mouse.wheel(0, 20000);
  await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(0);
  await page.getByRole('button', { name: 'Filters', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'ETF Pulse filters' });
  await expect(dialog).toBeVisible();
  await expect.poll(() => dialog.getByRole('button', { name: 'Done', exact: true }).evaluate(el => el.getBoundingClientRect().bottom)).toBeLessThanOrEqual(844 - 34);
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Filters', exact: true })).toBeFocused();
  expect(await page.evaluate(() => document.body.style.overflow)).toBe('');
  await page.mouse.move(5, 600);
  await page.mouse.wheel(0, -20000);
  await expect.poll(() => page.evaluate(() => scrollY)).toBe(0);
});

test('methodology actions clear the phone safe area', async ({ page }, info) => {
  test.skip(info.project.name !== 'portrait-390x844', 'safe-area regression');
  await installDeterministicMarketApi(page);
  const session = await page.context().newCDPSession(page);
  await session.send('Emulation.setSafeAreaInsetsOverride', { insets: { top: 59, bottom: 34, left: 0, right: 0 } });
  await page.goto('/recommendations?recommendations-fixture=conditional');
  await page.getByRole('button', { name: 'Methodology', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await expect.poll(() => dialog.locator('footer button').last().evaluate(el => el.getBoundingClientRect().bottom)).toBeLessThanOrEqual(810);
  expect(await dialog.locator('header button').evaluate(el => el.getBoundingClientRect().top)).toBeGreaterThanOrEqual(59);
});

test('Portfolio sheet final content clears the phone safe area', async ({ page }, info) => {
  test.skip(info.project.name !== 'portrait-390x844', 'safe-area audit');
  const soft = expect.configure({ soft: true });
  test.setTimeout(90_000);
  await installDeterministicMarketApi(page);
  await installDeterministicCloudAccount(page, { portfolio: [0, 1].map(i => ({
    id: `audit-lot-${i}`, ticker: 'TQQQ', optionType: 'put', strike: 90, expiration: '2027-01-01',
    contracts: 1, soldPrice: 4, soldDate: '2026-08-01', status: 'open',
    createdAt: '2026-08-01T12:00:00Z', updatedAt: '2026-08-01T12:00:00Z',
  })), watchlist: [], preferences: { portfolioGroupMode: 'none' } });
  const session = await page.context().newCDPSession(page);
  await session.send('Emulation.setSafeAreaInsetsOverride', { insets: { top: 59, bottom: 34, left: 0, right: 0 } });
  await page.goto('/portfolio');
  const row = page.locator('.mobile-position-row').first();
  await row.locator('.mobile-position-row__summary-button').click();
  await row.getByRole('button', { name: 'Edit', exact: true }).click();
  let dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await wheelOver(page, dialog, 0, 20000);
  await soft.poll(() => dialog.locator('p').last().evaluate(el => el.getBoundingClientRect().bottom)).toBeLessThanOrEqual(810);
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  for (const name of ['Portfolio Maintenance', 'Data Backup', 'Import / Export Historical Excel']) {
    await page.getByRole('button', { name: 'Portfolio actions', exact: true }).click();
    if (name !== 'Portfolio Maintenance') await page.locator('summary').filter({ hasText: 'Data Tools' }).click();
    await page.getByRole('button', { name, exact: true }).click();
    dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    if (name === 'Portfolio Maintenance') {
      await wheelOver(page, dialog, 0, 20000);
      await soft.poll(() => dialog.locator('p').last().evaluate(el => el.getBoundingClientRect().bottom)).toBeLessThanOrEqual(810);
    } else if (name === 'Data Backup') {
      await wheelOver(page, dialog, 0, 20000);
      await soft.poll(() => dialog.getByRole('button', { name: 'Choose Backup File' }).evaluate(el => el.getBoundingClientRect().bottom)).toBeLessThanOrEqual(810);
    } else {
      await dialog.getByRole('tab', { name: /Export/ }).click();
      const content = dialog.locator('.overflow-y-auto');
      await wheelOver(page, content, 0, 20000);
      await soft.poll(() => dialog.getByRole('button', { name: 'Export CSV', exact: true }).evaluate(el => el.getBoundingClientRect().bottom)).toBeLessThanOrEqual(810);
      await dialog.getByRole('tab', { name: 'Import Excel', exact: true }).click();
      const workbook = XLSX.utils.book_new();
      const sheet = XLSX.utils.aoa_to_sheet([
        ['Ticker', 'Expiration', 'Strike', 'Contracts', 'Sold Price (Net)', 'Sold Date', 'Delta at Entry', 'IV at Entry', 'Status', 'Outcome', 'Close Date', 'Close price', 'Underlying Price at Expiration / Contract Close'],
        ['XYZ', '2025-06-20', 40, 1, 1.5, '2025-05-01', -0.2, 0.4, 'Held to Expiration', 'Expired Worthless', null, 0, 50],
      ]);
      XLSX.utils.book_append_sheet(workbook, sheet, 'Invented V5 Data');
      await dialog.locator('input[type="file"]').setInputFiles({ name: 'safe-area-fixture.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' }) });
      const importAction = dialog.getByRole('button', { name: /Download Safety Backup & Import/ });
      await expect(importAction).toBeVisible();
      await soft.poll(() => importAction.evaluate(el => el.getBoundingClientRect().bottom)).toBeLessThanOrEqual(810);
    }
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    expect(await page.evaluate(() => document.body.style.overflow)).toBe('');
  }
});

async function wheelOver(page: Page, target: Locator, x: number, y: number) {
  const box = await target.boundingBox();
  expect(box).not.toBeNull();
  await page.mouse.move(box!.x + Math.min(box!.width / 2, 120), box!.y + Math.min(box!.height / 2, 80));
  await page.mouse.wheel(x, y);
}

async function checkTable(page: Page) {
  const owner = page.locator('.mobile-financial-table-scroll');
  await expect(owner.locator('.mobile-financial-table-row:not(.mobile-pulse-loading-row)').first()).toBeVisible();
  const bounds = await owner.evaluate(el => ({ bottom: el.getBoundingClientRect().bottom,
    nav: document.querySelector('.mobile-bottom-nav')!.getBoundingClientRect().top,
    height: el.clientHeight, fullHeight: el.scrollHeight }));
  expect(bounds.height).toBeGreaterThan(44);
  expect(bounds.fullHeight).toBeGreaterThan(bounds.height);
  expect(bounds.bottom).toBeLessThanOrEqual(bounds.nav);
  await wheelOver(page, owner, 0, 20000);
  await expect.poll(() => owner.evaluate(el => el.scrollTop)).toBeGreaterThan(0);
  const last = owner.locator('.mobile-financial-table-row').last();
  await expect.poll(() => last.evaluate(el => el.getBoundingClientRect().bottom)).toBeLessThanOrEqual(bounds.nav + 1);
  await wheelOver(page, owner, 20000, 0);
  await expect.poll(() => owner.evaluate(el => el.scrollLeft + el.clientWidth >= el.scrollWidth - 1)).toBe(true);
  const sticky = await owner.evaluate(el => ({ left: el.getBoundingClientRect().left,
    identity: el.querySelector('tbody .mobile-financial-table-identity')!.getBoundingClientRect().left,
    top: el.getBoundingClientRect().top, header: el.querySelector('thead th')!.getBoundingClientRect().top }));
  expect(sticky.identity).toBeCloseTo(sticky.left, 0);
  expect(sticky.header).toBeCloseTo(sticky.top, 0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollHeight <= innerHeight)).toBe(true);
  await wheelOver(page, owner, -20000, -20000);
  await expect.poll(() => owner.evaluate(el => el.scrollLeft + el.scrollTop)).toBe(0);
}

test('portrait table routes keep the final row above navigation', async ({ page }, info) => {
  test.skip(info.project.name !== 'portrait-390x844', 'dedicated mobile matrix');
  test.setTimeout(180_000);
  await installDeterministicMarketApi(page);
  await installDeterministicCloudAccount(page, { portfolio: [], watchlist: Array.from({ length: 30 }, (_, i) => ({
    id: `TQQQ|put|2027-01-01|${90 + i}`, ticker: 'TQQQ', expiry: '2027-01-01', expiryTimestamp: 1798761600,
    expiryFormatted: "Jan 1 '27", strike: 90 + i, optionType: 'put', addedAt: 1788000000000, savedAt: 1788000000000, note: '',
  })) });
  for (const route of ['/screener', '/watchlist']) {
    await page.goto(route);
    if (route === '/screener') {
      await page.getByRole('button', { name: /Filters/i }).click();
      await page.getByText('Recent Trades Only', { exact: true }).locator('..').getByRole('combobox').selectOption('no');
      await page.getByText('Expiration', { exact: true }).locator('..').getByRole('combobox').selectOption('all');
      await page.getByRole('button', { name: 'Done', exact: true }).click();
      await page.getByRole('button', { name: /Run Screener/i }).click();
      await page.getByRole('button', { name: /^(Run scan|Confirm)$/i }).click();
      await expect(page.getByText(/contracts loaded/i).first()).toBeVisible();
    }
    for (const viewport of viewports.slice(0, 4)) {
      await page.setViewportSize(viewport);
      for (const size of ['medium', 'large']) {
        await page.evaluate(size => { document.documentElement.dataset.textSize = size; }, size);
        await checkTable(page);
      }
    }
  }
});

for (const viewport of viewports) test(`Pulse visuals reach their final content through native scrolling at ${viewport.width}x${viewport.height}`, async ({ page }, info) => {
  test.skip(info.project.name !== 'portrait-390x844', 'dedicated mobile matrix');
  test.setTimeout(120_000);
  const api = await installDeterministicMarketApi(page);
  await page.goto('/pulse');
  await expect(page.locator('.mobile-financial-table-row:not(.mobile-pulse-loading-row)').first()).toBeVisible();
  await page.waitForLoadState('networkidle');
  const requests = [...api.counts];
    await page.setViewportSize(viewport);
    for (const size of ['small', 'medium', 'large']) {
      await page.evaluate(size => { document.documentElement.dataset.textSize = size; }, size);
      await checkNavigation(page);
      await checkTable(page);
      for (const view of ['Heatmap', 'Momentum']) {
        await page.getByRole('tab', { name: view, exact: true }).click();
        await expect(page.getByRole('tab', { name: view, exact: true })).toHaveAttribute('aria-selected', 'true');
        if (view === 'Momentum') await page.locator('.pulse-quadrant-companion summary').click();
        const target = page.locator(view === 'Heatmap' ? '.pulse-heatmap-tile' : '.pulse-quadrant-companion').last();
        const before = await page.evaluate(() => scrollY);
        // Start over the visual section, outside Momentum's intentionally bounded list.
        const controls = await page.locator('.pulse-mobile-controls').boundingBox();
        const navTop = await page.locator('.mobile-bottom-nav').evaluate(el => el.getBoundingClientRect().top);
        await page.mouse.move(5, Math.min(navTop - 8, controls!.y + controls!.height + 80));
        await page.mouse.wheel(0, 20000);
        const needsScroll = await page.evaluate(() => document.documentElement.scrollHeight > innerHeight);
        if (needsScroll) await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(before);
        await expect.poll(() => target.evaluate(el => el.getBoundingClientRect().bottom)).toBeLessThanOrEqual(navTop + 1);
        if (view === 'Momentum') {
          const list = page.locator('.pulse-quadrant-companion ul');
          await wheelOver(page, list, 0, 20000);
          await expect.poll(() => list.evaluate(el => el.scrollTop)).toBeGreaterThan(0);
          await expect(list.locator('li').last()).toBeInViewport();
        }
        const sticky = await page.locator('.pulse-mobile-controls').evaluate(el => ({ top: el.getBoundingClientRect().top,
          header: document.querySelector('.mobile-page-header')!.getBoundingClientRect().bottom }));
        expect(sticky.header).toBeGreaterThan(0);
        expect(sticky.top).toBeGreaterThanOrEqual(sticky.header - 1);
        expect(sticky.top).toBeLessThan(navTop - 44);
        await page.screenshot({ path: info.outputPath(`pulse-${viewport.width}-${size}-${view}.png`) });
        // The sticky selector must remain usable at the bottom, including repeated switches.
        await page.locator('.pulse-mobile-controls').getByRole('button', { name: '6M', exact: true }).click();
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      }
      await page.getByRole('tab', { name: 'List', exact: true }).click();
      await checkTable(page);
      expect([...api.counts]).toEqual(requests);
    }
});
