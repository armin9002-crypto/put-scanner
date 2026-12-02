import assert from 'node:assert/strict';
import test from 'node:test';
import { assignmentHoldingOutcome, deriveAssignedLotEconomics, summarizeAssignedHoldings, validatePortfolioAssignment } from '../src/lib/portfolioAssignment.ts';
import { applyPortfolioAssignment } from '../src/lib/portfolioAssignmentMutation.ts';
import { buildOpenContractPositions, buildHistoricalContractPositions } from '../src/lib/portfolioContractPositions.ts';
import { buildHistoryAnalytics, buildExpirationPeriodRealizedPnl, buildHistoryGroupAggregates, filterHistoryTrades, historyDaysHeld, historyFinalValue, historyPercentCaptured, historyPremium, historyPriceAtExpiration, historyRealizedIrr, historyRealizedPnl } from '../src/lib/portfolioHistoryAnalytics.ts';
import { applyTransientAssignedShareMark } from '../src/lib/portfolioMarketRefresh.ts';
import { buildPortfolioHistoricalStateSeries } from '../src/lib/portfolioHistoricalStateAnalytics.ts';
import { buildRollingHistoricalAnalyticsSeries } from '../src/lib/rollingHistoricalAnalytics.ts';

const trade = (assignment, mark) => ({
  id: 'soxl-lot', ticker: 'SOXL', optionType: 'put', strike: 50, expiration: '2026-06-19',
  contracts: 2, soldPrice: 2.2834, soldDate: '2026-05-01', status: 'assigned',
  createdAt: '2026-05-01T00:00:00.000Z', updatedAt: '2026-06-19T00:00:00.000Z', assignment,
  latestMarketData: mark ? { assignmentMark: mark } : undefined,
});

const assignment = events => ({ date: '2026-06-19', acquiredShares: 200, grossCost: 10_000, acquisitionFees: 0, basisConfirmedThrough: '2026-07-01', events });
const close = (actual, expected) => assert.ok(Number.isFinite(actual) && Math.abs(actual - expected) < 1e-9, `${actual} != ${expected}`);

test('assigned SOXL lifecycle preserves full precision premium basis and partial sale allocation', () => {
  const open = deriveAssignedLotEconomics(trade(assignment([])), { mark: { price: 40, observedAt: '2026-06-20T20:00:00.000Z', basisDate: '2026-06-20', stale: false } });
  close(open.acquiredEconomicBasis, 9543.32); close(open.effectiveBasisPerShare, 47.7166); close(open.unrealizedPnl, -1543.32);
  close(open.assignment.grossCost, 10000);
  close(open.remainingShares, 200);
  close(deriveAssignedLotEconomics(trade(assignment([])), { mark: { ...open.mark, price: 55 } }).unrealizedPnl, 1456.68);
  const partial = deriveAssignedLotEconomics(trade(assignment([{ kind: 'sale', date: '2026-07-01', shares: 100, price: 55, fees: 0 }])), { mark: { price: 40, observedAt: '2026-07-01T20:00:00.000Z', basisDate: '2026-07-01', stale: false } });
  close(partial.sales[0].realizedPnl, 728.34); close(partial.unrealizedPnl, -771.66); close(partial.combinedPnl, -43.32);
});

const sale = (date, shares, price, fees = 0) => ({ kind: 'sale', date, shares, price, fees });
const quote = (price, date) => ({ price, basisDate: date, observedAt: date + 'T20:00:00Z', stale: false });
const asOf = date => new Date(date + 'T20:30:00Z');

test('each sale allocates full-precision basis, capital and fees over its own investment period', () => {
  const facts = { ...assignment([sale('2026-06-29', 50, 55, 3), sale('2026-07-01', 150, 40, 7)]), acquisitionFees: 20 };
  const lot = trade(facts);
  const result = deriveAssignedLotEconomics(lot);
  close(result.acquiredEconomicBasis, 9563.32);
  close(result.sales[0].realizedPnl, 356.17);
  close(result.sales[1].realizedPnl, -1179.49);
  close(result.realizedPnl, -823.32);
  close(result.combinedPnl, -823.32);
  assert.deepEqual([result.remainingShares, result.remainingEconomicBasis, result.marketValue, result.unrealizedPnl], [0, 0, 0, 0]);
  assert.deepEqual(result.sales.map(s => [s.allocatedGrossRisk, s.investmentHoldingDays, s.assignmentHoldingDays]), [[2500,59,10],[7500,61,12]]);
  close(historyRealizedIrr(lot), (356.17 / 59 - 1179.49 / 61) * 365 / 10000);
  assert.equal(historyPercentCaptured(lot), null);
  assert.equal(assignmentHoldingOutcome(lot), 'sold');
  const before = buildRollingHistoricalAnalyticsSeries([lot], 'realizedIrr', 3, asOf('2026-06-28')).points.at(-1);
  assert.equal(before.value, null);
  const first = buildRollingHistoricalAnalyticsSeries([lot], 'realizedIrr', 3, asOf('2026-06-30')).points.at(-1);
  close(first.value, 356.17 / 2500 * 365 / 59);
  close(first.grossRiskRepresented, 2500);
  const last = buildRollingHistoricalAnalyticsSeries([lot], 'realizedIrr', 3, asOf('2026-07-01')).points.at(-1);
  close(last.value, historyRealizedIrr(lot));
  assert.equal(last.tradesIncluded, 1);
  const chart = buildExpirationPeriodRealizedPnl([lot], 'month');
  assert.equal(chart.length, 1);
  assert.equal(chart[0].periodKey, '2026-06');
  assert.equal(chart[0].captured, null);
  close(chart[0].realizedPnl, -823.32);
});

test('partial early assignment and corrections preserve entry evidence, quantity, premium and prior outcomes', () => {
  const original = { ...trade(undefined), status: 'open', contracts: 4, entrySnapshot: { delta: -0.22, underlyingPrice: 61 } };
  const early = { ...assignment([]), date: '2026-05-14' };
  const split = applyPortfolioAssignment([original], original, 2, early, asOf('2026-07-01'));
  const [held, open] = split;
  assert.equal(held.id, original.id);
  assert.notEqual(open.id, held.id);
  assert.deepEqual(split.map(lot => lot.sourceLotId), [original.id, original.id]);
  assert.deepEqual(split.map(lot => lot.status), ['assigned', 'open']);
  for (const lot of split) {
    assert.deepEqual(lot.entrySnapshot, original.entrySnapshot);
    assert.equal(lot.expiration, original.expiration);
    assert.equal(lot.soldPrice, original.soldPrice);
  }
  close(split.reduce((sum, lot) => sum + historyPremium(lot), 0), 913.36);
  assert.equal(historyDaysHeld(held), 13);
  assert.equal(buildOpenContractPositions(split, 'ask')[0].totalContracts, 2);
  const exposure = buildPortfolioHistoricalStateSeries(split, 'grossRiskExposure', asOf('2026-05-14')).points.at(-1);
  close(exposure.value, 10000);
  assert.equal(exposure.openTrades, 1);
  const corrected = applyPortfolioAssignment(split, held, 1, { ...early, acquiredShares: 100, grossCost: 5000 }, asOf('2026-07-02'));
  assert.deepEqual(corrected.map(lot => [lot.contracts, lot.status]), [[1,'assigned'],[1,'open'],[2,'open']]);
  close(corrected.reduce((sum, lot) => sum + historyPremium(lot), 0), 913.36);
  assert.throws(() => applyPortfolioAssignment(corrected, held, 2, early, asOf('2026-07-02')), /changed/);
  const expired = { ...original, status: 'expired', resolutionType: 'expired_itm', expirationClosePrice: 45, finalOptionValue: 2000, realizedPnl: -1086.64, resolvedDate: original.expiration };
  const [confirmed, remainder] = applyPortfolioAssignment([expired], expired, 2, assignment([]), asOf('2026-07-01'));
  assert.equal(confirmed.finalOptionValue, 2000);
  assert.equal(confirmed.realizedPnl, expired.realizedPnl);
  assert.equal(confirmed.assignmentSource.contracts, 4);
  assert.equal(historyFinalValue(confirmed), null);
  assert.equal(historyRealizedPnl(confirmed), 0);
  close(historyRealizedPnl(remainder), -543.32);
  assert.equal(remainder.resolutionType, 'expired_itm');
  const legacy = { ...original, status: 'assigned', realizedPnl: 123 };
  const legacySplit = applyPortfolioAssignment([legacy], legacy, 2, assignment([]), asOf('2026-07-01'));
  assert.equal(legacySplit[0].realizedPnl, 123);
  assert.equal(historyRealizedPnl(legacySplit[1]), null);
  assert.equal(assignmentHoldingOutcome(legacySplit[1]), 'unconfirmed');
});

test('split reconciliation preserves basis and reports missing, stale and incompatible quote coverage', () => {
  const actions = [sale('2026-06-22', 50, 55), { kind: 'split', date: '2026-06-24', numerator: 1, denominator: 3 }];
  const lot = trade(assignment(actions));
  const calc = mark => deriveAssignedLotEconomics(lot, { mark, today: '2026-07-02' });
  const compatible = calc(quote(150, '2026-06-25'));
  close(compatible.remainingShares, 50);
  close(compatible.remainingEconomicBasis, 7157.49);
  close(compatible.marketValue, 7500);
  assert.equal(compatible.mark.stale, true);
  for (const [mark, reason] of [[null,'unavailable'],[quote(55,'2026-06-23'),'incompatible'],[quote(150,'2026-07-02'),'uncovered']]) {
    const unknown = calc(mark);
    assert.equal(unknown.markCoverage, reason);
    assert.equal(unknown.unrealizedPnl, null);
    assert.equal(unknown.combinedPnl, null);
    close(unknown.realizedPnl, 364.17);
  }
  const marked = trade(lot.assignment, quote(150, '2026-06-25'));
  const unconfirmed = { ...trade(undefined), id: 'legacy' };
  assert.equal(buildHistoryGroupAggregates([marked, unconfirmed]).realizedPnl, null);
  const summary = summarizeAssignedHoldings([marked, unconfirmed]);
  assert.deepEqual([summary.count, summary.unknown, summary.covered, summary.held], [2,1,1,1]);
  assert.deepEqual([summary.basis, summary.marketValue, summary.unrealized, summary.combined], [null,null,null,null]);
  assert.deepEqual(filterHistoryTrades([marked, unconfirmed], 'partially_sold'), [marked]);
  assert.deepEqual(filterHistoryTrades([marked, unconfirmed], 'unconfirmed'), [unconfirmed]);
});

test('mixed lots aggregate realized sales once and exclude stock returns from premium capture', () => {
  const first = trade(assignment([sale('2026-07-01',100,55)]), quote(40, '2026-07-01'));
  const second = { ...trade(undefined), id: 'closed', status: 'closed', contracts: 1, closeDate: '2026-06-10', soldPrice: 2, closePrice: 1 };
  const lots = [first, second];
  const positions = buildHistoricalContractPositions(lots);
  assert.equal(positions.length, 1);
  const group = buildHistoryGroupAggregates(positions);
  close(group.realizedPnl, 828.34);
  close(group.weightedAveragePercentCaptured, 0.5);
  close(buildHistoryAnalytics(lots).blendedCapture, 0.5);
  const [cohort] = buildExpirationPeriodRealizedPnl(lots, 'month');
  assert.equal(cohort.tradeCount, 2);
  close(cohort.realizedPnl, 828.34);
  close(cohort.captured, 0.5);
  const changedMark = trade(first.assignment, quote(110, '2026-07-01'));
  assert.deepEqual(buildExpirationPeriodRealizedPnl([changedMark, second], 'month'), [cohort]);
});

test('invalid dates, quantities, fees, split ratios and missing cash figures fail closed', () => {
  const dates = { soldDate: '2026-05-01', expiration: '2026-06-19', today: '2026-07-01' };
  for (const changes of [{date:'2026-04-30'}, {date:'2026-06-20'}, {date:'2026-02-30'}, {acquiredShares:0},
    {grossCost:null}, {grossCost:Infinity}, {acquisitionFees:-1}, {basisConfirmedThrough:'2026-07-02'},
    {events:[sale('2026-07-01', 200, NaN)]}, {events:[sale('2026-07-01', 100, 30, -1)]},
    {events:[{kind:'split', date:'2026-06-20', numerator:1, denominator:0}]},
    {events:[sale('2026-07-01', 100, 55),sale('2026-06-30', 100, 55)]}]) {
    assert.equal(validatePortfolioAssignment({ ...assignment([]), ...changes }, dates).valid, false);
  }
});

test('validation rejects oversales and accepts reverse-split fractional cash-in-lieu disposition', () => {
  const invalid = validatePortfolioAssignment(assignment([{ kind: 'sale', date: '2026-06-20', shares: 201, price: 1, fees: 0 }]), { expiration: '2026-06-19', today: '2026-07-01' });
  assert.equal(invalid.valid, false);
  const fractional = assignment([{ kind: 'split', date: '2026-06-20', numerator: 1, denominator: 3 }, { kind: 'sale', date: '2026-06-21', shares: 66.66666666666667, price: 1, fees: 0 }]);
  const valid = validatePortfolioAssignment(fractional, { expiration: '2026-06-19', today: '2026-07-01' });
  assert.equal(valid.valid, true);
});

test('sale with fees, reverse split, stale mark and liquidation conserve total premium-adjusted basis', () => {
  const split = { kind: 'split', date: '2026-06-30', numerator: 1, denominator: 3 };
  const facts = { ...assignment([sale('2026-06-29', 50, 55, 3), split]), acquisitionFees: 20 };
  const lot = trade(facts, quote(150, '2026-07-01'));
  const retained = applyTransientAssignedShareMark(lot, { ...quote(159, '2026-07-02'), attemptedAt: '2026-07-02T20:30:00Z' });
  const marked = deriveAssignedLotEconomics(retained, { today: '2026-07-02' });
  assert.deepEqual(marked.mark, { ...lot.latestMarketData.assignmentMark, stale: true });
  close(marked.remainingEconomicBasis, 7172.49);
  close(marked.realizedPnl, 356.17);
  close(marked.unrealizedPnl, 327.51);
  close(marked.combinedPnl, 683.68);
  const future = applyTransientAssignedShareMark(lot, { ...quote(999, '2026-07-01'), attemptedAt: '2026-07-01T19:00:00Z' });
  assert.equal(future.latestMarketData.assignmentMark.price, 150);
  const sold = trade({ ...facts, events: [...facts.events, sale('2026-07-01', 50, 120, 7)] });
  const realized = deriveAssignedLotEconomics(sold);
  close(realized.realizedPnl, -823.32);
  assert.deepEqual([realized.remainingShares, realized.remainingEconomicBasis, realized.marketValue, realized.unrealizedPnl], [0, 0, 0, 0]);
  close(historyRealizedIrr(sold), (356.17 / 59 - 1179.49 / 61) * 365 / 10000);
});

test('legacy assignment without a known date can mark while exact dates and option resolution evidence remain unknown', () => {
  const legacy = { ...trade(undefined), resolvedDate: '2026-06-19', expirationClosePrice: 30 };
  const facts = { ...assignment([]), date: null, basisConfirmedThrough: '2026-06-28' };
  const [confirmed] = applyPortfolioAssignment([legacy], legacy, 2, facts, asOf('2026-06-28'));
  const mark = deriveAssignedLotEconomics(confirmed, { mark: quote(48, '2026-06-26'), today: '2026-06-28' });
  close(mark.combinedPnl, 56.68);
  assert.equal(historyDaysHeld(confirmed), null);
  assert.equal(historyPriceAtExpiration(confirmed), null);
  assert.equal(confirmed.expirationClosePrice, 30);
  assert.equal(buildPortfolioHistoricalStateSeries([confirmed], 'grossRiskExposure', asOf('2026-06-28')).coverage.excludedUnsafeTerminalTrades, 1);
  const open = { ...legacy, status: 'open' };
  assert.throws(() => applyPortfolioAssignment([open], open, 2, facts, asOf('2026-06-28')), /Assignment must fall/);
});

test('partial early confirmation retains the expired remainder P&L and omits the later close as assignment evidence', () => {
  const expired = { ...trade(undefined), status: 'expired', resolutionType: 'expired_itm', realizedPnl: -400, contracts: 4 };
  const facts = { ...assignment([]), date: '2026-05-14', acquiredShares: 100, grossCost: 5000 };
  const [early, remainder] = applyPortfolioAssignment([expired], expired, 1, facts, asOf('2026-07-01'));
  close(historyRealizedPnl(remainder), -300);
  assert.equal(historyPriceAtExpiration({ ...early, expirationClosePrice: 42 }), null);
  const incomplete = { ...expired, id: 'incomplete', realizedPnl: undefined };
  assert.equal(buildHistoryAnalytics([expired, incomplete]).counts.expired_itm, 1);
});
