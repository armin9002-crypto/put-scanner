import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = relative => readFile(path.join(root, relative), 'utf8');

test('Schedule Entry Delta / IV display toggle defaults off and keeps paired values dense', async () => {
  const [portfolio, mobile, styles] = await Promise.all([
    read('src/pages/PortfolioPage.tsx'),
    read('src/components/mobile/MobilePositionRow.tsx'),
    read('src/index.css'),
  ]);
  assert.match(portfolio, /const \[showEntryDeltas, setShowEntryDeltas\] = useState\(false\)/);
  const controls = portfolio.slice(portfolio.indexOf('Show Nominal Yield'), portfolio.indexOf('Show Notes / Errors') + 'Show Notes / Errors'.length);
  assert.ok(controls.indexOf('Show Nominal Yield') < controls.indexOf('Show Entry Deltas / IV'));
  assert.ok(controls.indexOf('Show Entry Deltas / IV') < controls.indexOf('Show OI / Volume'));
  assert.match(portfolio, /showEntryDeltas \? 'Entry \/ Current Delta' : 'Current Delta'/);
  assert.match(portfolio, /showEntryDeltas \? 'Entry \/ Current IV' : 'IV'/);
  assert.match(portfolio, /showEntryDeltas && <span className="portfolio-paired-metric__line"><span className="portfolio-paired-metric__label">Entry/);
  assert.match(portfolio, /<span className="portfolio-paired-metric__line">\{showEntryDeltas && <span className="portfolio-paired-metric__label">Current<\/span>\} <span className="font-semibold"[^>]*>\{formatDelta\(delta\)/);
  assert.match(portfolio, /const quoteFreshness = getPortfolioQuoteFreshness\(trade\)/);
  assert.doesNotMatch(portfolio, /<br \/><\/span><span className="text-\[9px\]"/);
  assert.match(portfolio, /showEntryDelta=\{showEntryDeltas\}/);
  assert.match(portfolio, /showEntryIv=\{showEntryDeltas\}/);
  assert.match(portfolio, /const entryDate = isPortfolioContractPosition\(trade\) \? formatPositionEntryDate\(trade\) : formatHistoryDate\(trade\.soldDate\)/);
  assert.match(portfolio, /entryDate=\{entryDate\}/);
  assert.match(portfolio, /sortButton\('entry', 'Entry'\)/);
  assert.match(portfolio, /showEntryDeltas && <span className="portfolio-paired-metric__line"><span className="portfolio-paired-metric__label">Entry<\/span> \{isValidEntryIv/);
  assert.match(mobile, /showEntryIv &&/);
  assert.match(mobile, /Current IV/);
  assert.match(mobile, /showEntryDelta = true/);
  assert.match(mobile, /showEntryDelta &&/);
  assert.doesNotMatch(mobile, /freshnessStatus/);
  assert.match(mobile, /title=\{freshness \|\| undefined\}/);
  assert.doesNotMatch(portfolio, /visibleFreshness && <span/);
  assert.doesNotMatch(mobile, /OTM<br \/>\{freshness\}/);
  assert.match(styles, /\.portfolio-paired-metric__line \{[\s\S]*display: block/);
  assert.match(styles, /\.portfolio-paired-metric__status \{/);
  assert.doesNotMatch(portfolio, /persistShowEntryDeltas|SHOW_ENTRY_DELTAS/);
  assert.match(portfolio, /isValidEntryDelta\(trade\.entryDelta\)/);
});

test('History renders canonical Gross Risk and aligned aggregate fields with bulk disclosure controls', async () => {
  const source = await read('src/pages/PortfolioPage.tsx');
  assert.match(source, /historyGrossRisk/);
  assert.match(source, /HISTORY_SORT_OPTIONS\.map\(option => historySortButton/);
  assert.doesNotMatch(source, /portfolio-history-group-header/);
  assert.match(source, /<tr className="portfolio-history-group-subtotal" aria-label=\{`\$\{label\} subtotal`\}>/);
  for (const field of [
    'group.grossRisk',
    'group.weightedAverageDaysHeld',
    'group.weightedAverageNy',
    'group.weightedAverageEntryVix',
    'group.weightedAverageRealizedIrr',
    'group.weightedAveragePercentCaptured',
    'group.weightedAverageEntryDelta',
    'group.weightedAverageEntryIv',
  ]) assert.match(source, new RegExp(field.replace('.', '\\.'), 'g'));
  assert.match(source, /allHistoryGroupsCollapsed/);
  assert.match(source, /toggleAllHistoryGroups/);
  assert.match(source, /allHistoryGroupsCollapsed \? 'Expand All' : 'Collapse All'/);
  assert.match(source, /groupMode !== 'none' && visibleGroups.length > 0/);
  assert.match(source, /Gross-risk-weighted average of individual realized AY values\./);
  assert.match(source, /group\.strategy \? group\.strategy\.daysHeld : group\.weightedAverageDaysHeld/);
  assert.match(source, /formatCurrency\(historyGrossRisk\(trade\), 0\)/);
  assert.match(source, /group\.entryIvCoverage/);
  assert.doesNotMatch(source, /group\.strike|group\.soldPrice|group\.expirationClosePrice/);
});

test('History keeps Schedule parity for density, grouping, semantic values, and safe ticker navigation', async () => {
  const [source, styles, docs] = await Promise.all([
    read('src/pages/PortfolioPage.tsx'),
    read('src/index.css'),
    read('docs/UI_PORTFOLIO_TABLE_PARITY_REFINEMENT.md'),
  ]);
  assert.match(source, /<Link to=\{`\/options\/\$\{trade\.ticker\.trim\(\)\.toUpperCase\(\)\}`\}/g);
  assert.match(source, /className="portfolio-history-table financial-table/);
  assert.match(styles, /\.portfolio-history-table thead th \{[\s\S]*height: 34px[\s\S]*background: var\(--bg-inset\)/);
  assert.match(styles, /\.portfolio-history-table tbody td \{[\s\S]*height: 28px[\s\S]*padding-block: 0\.25rem/);
  assert.match(styles, /\.portfolio-history-group-toggle \{[\s\S]*height: 20px[\s\S]*min-height: 20px/);
  assert.match(styles, /\.portfolio-history-group-subtotal td \{[\s\S]*height: 20px[\s\S]*color: var\(--text-primary\)/);
  assert.match(styles, /\.portfolio-history-group-subtotal__pnl \{[\s\S]*font-weight: 740/);
  assert.match(source, /<HistoryAggregateValue value=\{String\(group\.contractCount\)\}/);
  assert.match(source, /portfolio-history-actions[\s\S]*icon-button h-7 w-7/);
  assert.match(docs, /Fresh quote status is visually silent/);
  assert.match(docs, /safe current\/default `\/options\/TICKER` route/);
});

test('History collapses ordinary groups by default and opens explicit assignment views', async () => {
  const source = await read('src/pages/PortfolioPage.tsx');
  assert.match(source, /collapsedHistoryGroups\[historyGroupKey\(group\)\] \?\? !showingAssignments/);
  assert.match(source, /const isHistoryGroupCollapsed/);
  const cards = source.slice(source.indexOf('portfolio-history-summary-grid'), source.indexOf('portfolio-history-outcome-bar'));
  const labels = ['Realized P&L', 'Total Realized AY', 'Blended Capture', 'Total Historical Notional', 'Resolved Trades', 'Avg. Days Held', 'Wtd. Avg. Entry Delta', 'Wtd. Avg. Entry IV'];
  let previous = -1;
  for (const label of labels) {
    const next = cards.indexOf(`"${label}"`);
    assert.ok(next > previous, `${label} follows the requested order`);
    previous = next;
  }
  assert.match(source, /by Investment Cohort` : `\$\{metricLabel\} by Expiration \$\{periodLabel\}`/);
  assert.match(source, /aria-label=\{`\$\{metricLabel\} period`\}/);
  assert.match(source, /Only Show ETFs/);
  assert.match(source, /buildHistoryInstrumentScope/);
  assert.match(source, /portfolio-history-etf-status/);
  const toolbar = source.slice(source.indexOf('portfolio-history-controls'), source.indexOf('portfolio-history-summary-grid'));
  assert.ok(toolbar.indexOf('portfolio-history-etf-status') < toolbar.indexOf('portfolio-history-etf-toggle'));
  assert.ok(toolbar.indexOf('portfolio-history-etf-toggle') < toolbar.indexOf('aria-label="Filter history by"'));
  assert.match(source, /visibleSummary\.totalHistoricalNotional/);
  assert.doesNotMatch(source, /\{months\.length\} months/);
  assert.match(source, /visibleSummary\.counts\.expired_worthless/);
});

test('Portfolio header no longer carries the removed subtitle or replacement copy', async () => {
  const source = await read('src/pages/PortfolioPage.tsx');
  assert.doesNotMatch(source, /Sold-put positions, capital exposure, and lifecycle analytics\./);
  const header = source.slice(source.indexOf('<PageHeader'), source.indexOf('/>', source.indexOf('<PageHeader')) + 2);
  assert.match(header, /title="Portfolio"/);
  assert.doesNotMatch(header, /description=/);
});

test('Portfolio presentation hierarchy, analytics drill feedback, and desktop action discovery stay presentation-only', async () => {
  const [source, styles] = await Promise.all([
    read('src/pages/PortfolioPage.tsx'),
    read('src/index.css'),
  ]);
  for (const label of ['Premium', 'Gross Risk', 'Gain/Loss', '% Captured']) {
    assert.match(source, new RegExp(`<SummaryCard label="${label.replace(/[.*+?^${}()|[\\]\\]/g, '\\$&')}"[^>]*priority="primary"`));
  }
  for (const label of ['Entry Wtd. Avg. AY', 'Current Wtd. Avg. AY', 'Weighted Avg Delta', 'Weighted Avg DTE']) {
    assert.match(source, new RegExp(`<SummaryCard label="${label.replace(/[.*+?^${}()|[\\]\\]/g, '\\$&')}"[^>]*priority="secondary"`));
  }
  assert.match(source, /scrollToSchedule\(`\[data-group-key="\$\{ticker\}"\]`\)/);
  assert.match(source, /scrollToSchedule\(`\[data-trade-id="\$\{trade\.id\}"\]`\)/);
  assert.match(source, /startTransientHighlight\('group', ticker\)/);
  assert.match(source, /startTransientHighlight\('trade', trade\.id\)/);
  assert.match(source, /highlightedTradeId === trade\.id \|\| highlightedScheduleGroupKey === trade\.ticker\.trim\(\)\.toUpperCase\(\) \? 'is-drill-highlight'/);
  assert.match(styles, /@media \(prefers-reduced-motion: no-preference\) \{[\s\S]*portfolio-drill-pulse 950ms ease-out 1/);
  assert.match(styles, /@media \(min-width: 768px\) and \(hover: hover\) and \(pointer: fine\)/);
  assert.match(styles, /\.portfolio-history-actions > \.icon-button:focus-visible[\s\S]*opacity: 1/);
  assert.match(source, /aria-label=\{`Edit \$\{trade\.ticker\} trade`\}/);
  assert.match(source, /aria-label=\{`Delete \$\{trade\.ticker\} trade`\}/);
});
