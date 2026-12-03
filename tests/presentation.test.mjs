import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { formatOptionLastTradeDate } from '../src/lib/format.ts';
import { formatScannerDailyChangePercent } from '../src/lib/scannerPresentation.ts';
import { formatScreenerDelta } from '../src/lib/screenerPresentation.ts';
import { getOptionLastTradeFreshness } from '../src/lib/optionLastTradeFreshness.ts';
import { persistShowNominalYield, readShowNominalYield, SHOW_NOMINAL_YIELD_KEY } from '../src/lib/optionTablePreferences.ts';
import { OPTION_QUOTE_DISPLAY_ORDER, OPTION_QUOTE_TABLE_DISPLAY_ORDER, OPTION_YIELD_DISPLAY_ORDER, orderedOptionQuoteEntries } from '../src/lib/optionQuoteDisplay.ts';

test('option last-trade dates use compact US dates with a safe fallback', t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-09-14T17:00:00Z') });
  assert.equal(formatOptionLastTradeDate(Date.parse('2026-08-14T15:45:00Z')), '08/14/26');
  assert.equal(formatOptionLastTradeDate(Date.parse('2026-08-15T01:30:00Z')), '08/14/26', 'Last Trade date follows the New York transaction session');
  assert.equal(formatOptionLastTradeDate(null), '—');
  assert.equal(formatOptionLastTradeDate(Number.NaN), '—');
  assert.equal(formatOptionLastTradeDate(Date.parse('2026-10-16T15:45:00Z')), '—', 'future Last Trade evidence fails closed');
});

test('Screener Delta presentation uses three decimals without changing the numeric value', () => {
  assert.equal(formatScreenerDelta(-0.1), '-0.100');
  assert.equal(formatScreenerDelta(0.2567), '0.257');
  assert.equal(formatScreenerDelta(null), '\u2014');
});

test('Screener identity columns and compact warning presentation stay deliberate', () => {
  const source = readFileSync(new URL('../src/pages/ScreenerPage.tsx', import.meta.url), 'utf8');
  const columns = source.slice(source.indexOf('const baseColumns'), source.indexOf('const volOIColumns'));
  assert.deepEqual(
    [...columns.matchAll(/field: '(ticker|expDate|strike|price|moneyness|delta)'/g)].map(match => match[1]),
    ['ticker', 'expDate', 'strike', 'price', 'moneyness', 'delta'],
  );
  assert.match(source, /formatScreenerDelta\(row\.delta\)/);
  assert.match(source, /<MobileFinancialTable /);
  assert.match(source, /mobile-financial-table-identity/);
  assert.match(source, /className="flex min-h-\[24px\] items-center gap-1\.5 whitespace-nowrap"/);
  assert.doesNotMatch(source, /\{row\.expLabel\} · \$\{formatPrice\(row\.strike\)\} put/);
});

test('desktop Scanner daily move presentation is percentage-only', () => {
  assert.equal(formatScannerDailyChangePercent(1.234), '+1.23%');
  assert.equal(formatScannerDailyChangePercent(-0.5), '-0.50%');
  assert.equal(formatScannerDailyChangePercent(null), '—');
});

test('Scanner opts only its market sparklines into responsive SVG geometry', () => {
  const home = readFileSync(new URL('../src/pages/HomePage.tsx', import.meta.url), 'utf8');
  const chart = readFileSync(new URL('../src/components/SparklineChart.tsx', import.meta.url), 'utf8');
  const screener = readFileSync(new URL('../src/pages/ScreenerPage.tsx', import.meta.url), 'utf8');
  const screenerChart = screener.match(/<SparklineChart[\s\S]*?\/>/)?.[0] ?? '';
  assert.match(home, /<SparklineChart[\s\S]*?responsive/);
  assert.doesNotMatch(home, /preserveAspectRatio="none"/);
  assert.match(chart, /preserveAspectRatio\?: 'xMidYMid meet' \| 'none'/);
  assert.match(chart, /responsive \? 'xMidYMid meet' : preserveAspectRatio/);
  assert.match(chart, /responsive\?: boolean/);
  assert.match(chart, /new ResizeObserver/);
  assert.doesNotMatch(screenerChart, /responsive/);
});

test('Nominal Yield account preference defaults off and roundtrips its storage adapter', () => {
  const values = new Map();
  const storage = { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value) };
  assert.equal(readShowNominalYield(storage), false);
  persistShowNominalYield(true, storage);
  assert.equal(values.get(SHOW_NOMINAL_YIELD_KEY), 'true');
  assert.equal(readShowNominalYield(storage), true);
  persistShowNominalYield(false, storage);
  assert.equal(readShowNominalYield(storage), false);
});

test('Last Trade freshness keeps thresholds and maps recent activity to success green', () => {
  const now = '2026-08-13T16:00:00Z';
  const timestamp = date => `${date}T15:00:00Z`;
  assert.deepEqual(getOptionLastTradeFreshness(timestamp('2026-08-11'), now), { freshness: 'recent', ageSessions: 2, label: null, color: 'var(--green)' });
  assert.deepEqual(getOptionLastTradeFreshness(timestamp('2026-08-10'), now), { freshness: 'stale', ageSessions: 3, label: 'Stale', color: 'var(--yellow)' });
  assert.deepEqual(getOptionLastTradeFreshness(timestamp('2026-08-03'), now), { freshness: 'very_stale', ageSessions: 8, label: 'Very stale', color: 'var(--red)' });
  assert.deepEqual(getOptionLastTradeFreshness(null, now), { freshness: 'unavailable', ageSessions: null, label: null, color: 'var(--text-muted)' });
});

test('all quote views share deterministic LAST, BID, MID, ASK display order', () => {
  const optionsSource = readFileSync(new URL('../src/pages/OptionsPage.tsx', import.meta.url), 'utf8');
  const screenerSource = readFileSync(new URL('../src/pages/ScreenerPage.tsx', import.meta.url), 'utf8');
  const watchlistSource = readFileSync(new URL('../src/pages/WatchlistPage.tsx', import.meta.url), 'utf8');
  const drawerSource = readFileSync(new URL('../src/components/OptionDetailDrawer.tsx', import.meta.url), 'utf8');
  const portfolioSource = readFileSync(new URL('../src/pages/PortfolioPage.tsx', import.meta.url), 'utf8');
  const scannerEvidenceSource = readFileSync(new URL('../src/components/ScannerSnapshotEvidence.tsx', import.meta.url), 'utf8');
  const mobileTableSource = readFileSync(new URL('../src/components/mobile/MobileFinancialTable.tsx', import.meta.url), 'utf8');
  assert.deepEqual(OPTION_QUOTE_DISPLAY_ORDER, ['last', 'bid', 'mid', 'ask']);
  assert.deepEqual(OPTION_QUOTE_TABLE_DISPLAY_ORDER, ['last', 'bid', 'ask']);
  assert.deepEqual(orderedOptionQuoteEntries({ last: 4, bid: 3, mid: 2, ask: 1 }).map(entry => [entry.field, entry.value]), [
    ['last', 4], ['bid', 3], ['mid', 2], ['ask', 1],
  ]);
  for (const source of [optionsSource, screenerSource, watchlistSource]) {
    assert.match(source, /OPTION_QUOTE_TABLE_DISPLAY_ORDER\.map\(field => quoteColumns\[field\]\)/);
    assert.match(source, /OPTION_QUOTE_TABLE_DISPLAY_ORDER\.map\(field => <td/);
  }
  assert.match(optionsSource, /key: 'last'/);
  assert.match(optionsSource, /key: 'annYieldLast'/);
  assert.match(optionsSource, /key: 'annYieldBid'/);
  assert.match(optionsSource, /key: 'annYieldAsk'/);
  assert.match(mobileTableSource, /<table/);
  assert.match(drawerSource, /orderedOptionQuoteEntries\(\{ last: usableLast, bid: executableBid, mid, ask: executableAsk \}\)/);
  assert.match(portfolioSource, /orderedOptionQuoteEntries\(\{[\s\S]*?last: trade\.latestMarketData\?\.optionLast,[\s\S]*?bid: trade\.latestMarketData\?\.optionBid,[\s\S]*?mid: getPortfolioMidMark\(trade\),[\s\S]*?ask: trade\.latestMarketData\?\.optionAsk/);
  assert.match(scannerEvidenceSource, /orderedOptionQuoteEntries\(\{ last: snapshot\?\.last, bid: snapshot\?\.bid, mid: snapshot\?\.midpoint, ask: snapshot\?\.ask \}\)/);
});

test('derived yield columns and values follow LAST, BID, ASK order', () => {
  const optionsSource = readFileSync(new URL('../src/pages/OptionsPage.tsx', import.meta.url), 'utf8');
  const screenerSource = readFileSync(new URL('../src/pages/ScreenerPage.tsx', import.meta.url), 'utf8');
  const watchlistSource = readFileSync(new URL('../src/pages/WatchlistPage.tsx', import.meta.url), 'utf8');
  assert.deepEqual(OPTION_YIELD_DISPLAY_ORDER, [
    'nomYieldLast', 'annYieldLast',
    'nomYieldBid', 'annYieldBid',
    'nomYieldAsk', 'annYieldAsk',
  ]);
  assert.deepEqual(OPTION_YIELD_DISPLAY_ORDER.filter(field => !field.startsWith('nomYield')), [
    'annYieldLast', 'annYieldBid', 'annYieldAsk',
  ]);
  for (const source of [optionsSource, screenerSource, watchlistSource]) {
    assert.match(source, /OPTION_YIELD_DISPLAY_ORDER\.map\(field => yieldColumns\[field\]\)/);
    assert.match(source, /(?:OPTION_YIELD_DISPLAY_ORDER|visibleYieldFields)\.map\(field => \{/);
  }
  for (const field of OPTION_YIELD_DISPLAY_ORDER) {
    assert.match(optionsSource, new RegExp(`case '${field}': return put\\.${field};`));
    assert.match(screenerSource, new RegExp(`case '${field}': aVal = a\\.${field}; bVal = b\\.${field}; break;`));
    assert.match(watchlistSource, new RegExp(`case '${field}': aVal = a\\.${field}; bVal = b\\.${field}; break;`));
  }
});
