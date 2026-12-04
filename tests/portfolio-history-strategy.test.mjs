import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildAssignedShareStrategyAggregates,
  buildAssignedShareStrategyCohorts,
  buildAssignedShareStrategyGroups,
  deriveAssignedShareStrategyLot,
  deriveAssignedShareStrategyRow,
  hasConfirmedAssignedHolding,
  prepareAssignedShareStrategy,
} from '../src/lib/portfolioHistoryStrategy.ts';

const close = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} != ${expected}`);
const mark = (price, date, stale = false) => ({ price, basisDate: date, observedAt: `${date}T20:00:00.000Z`, stale });
const assigned = ({ id = 'soxl', date = '2026-11-20', events = [], quote = mark(45.67, '2026-12-01'), contracts = 2 } = {}) => ({
  id, ticker: 'SOXL', optionType: 'put', strike: 50, expiration: '2026-11-20', contracts, soldPrice: 2.2834,
  soldDate: '2026-08-31', status: 'assigned', createdAt: '2026-08-31T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z',
  assignment: { date, acquiredShares: contracts * 100, grossCost: contracts * 5000, acquisitionFees: 0, basisConfirmedThrough: '2026-12-01', events },
  latestMarketData: quote ? { assignmentMark: quote } : undefined,
});

test('assigned strategy fixture combines premium-adjusted basis exactly once and annualizes through mark date', () => {
  const lot = deriveAssignedShareStrategyLot(assigned(), { marketDate: '2026-12-01' });
  close(lot.pnl, -409.32);
  close(lot.unrealizedPnl, -409.32);
  close(lot.daysHeld, 92);
  close(lot.ay, -409.32 / 10000 * 365 / 92);
  close(lot.pnlOverPremium, -409.32 / 456.68);
  const [cohort] = buildAssignedShareStrategyCohorts([assigned()], 'month', { marketDate: '2026-12-01' });
  assert.equal(cohort.periodKey, '2026-11'); close(cohort.pnl, -409.32);
});

test('partial sale allocates original gross risk at its sale date and remaining mark at mark date', () => {
  const lot = assigned({ events: [{ kind: 'sale', date: '2026-11-25', shares: 100, price: 55, fees: 0 }] });
  const metric = deriveAssignedShareStrategyLot(lot, { marketDate: '2026-12-01' });
  close(metric.pnl, 523.68); // 728.34 sale plus -204.66 on the remaining shares
  const expected = ((728.34 / 5000 * 365 / 86) * 5000 + (-204.66 / 5000 * 365 / 92) * 5000) / 10000;
  close(metric.ay, expected);
  assert.equal(metric.daysHeld, 92);
});

test('incomplete marks fail closed while reporting covered population, and stale compatible marks retain dated AY', () => {
  const complete = assigned();
  const missing = assigned({ id: 'missing', quote: null });
  const aggregate = buildAssignedShareStrategyAggregates([complete, missing], { marketDate: '2026-12-01' });
  assert.equal(aggregate.pnl, null); close(aggregate.coveredPnl, -409.32);
  assert.deepEqual([aggregate.pnlCount, aggregate.incompleteLots], [1, 1]);
  const stale = deriveAssignedShareStrategyLot(assigned({ quote: mark(45.67, '2026-11-30', true) }), { marketDate: '2026-12-01' });
  assert.equal(stale.staleAsOf, '2026-11-30'); assert.notEqual(stale.ay, null);
});

test('early assignment cohorts by actual assignment, unknown assignment remains unallocated, and derived multi-lot rows reconcile', () => {
  const early = assigned({ id: 'early', date: '2026-10-14' });
  const unknown = assigned({ id: 'unknown', date: null });
  const cohorts = buildAssignedShareStrategyCohorts([early, unknown], 'month', { marketDate: '2026-12-01' });
  assert.deepEqual(cohorts.map(x => [x.periodKey, x.unallocated]), [['2026-10', false], ['unknown', true]]);
  const other = assigned({ id: 'other', quote: mark(50, '2026-12-01') });
  const row = deriveAssignedShareStrategyRow({ ...early, lots: [early, other] }, { marketDate: '2026-12-01' });
  const total = buildAssignedShareStrategyAggregates([early, other], { marketDate: '2026-12-01' });
  close(row.pnl, total.pnl);
  assert.equal(hasConfirmedAssignedHolding([early], { marketDate: '2026-12-01' }), true);
  const sold = assigned({ events: [{ kind: 'sale', date: '2026-11-25', shares: 200, price: 50, fees: 0 }] });
  assert.equal(hasConfirmedAssignedHolding([sold], { marketDate: '2026-12-01' }), false);
});

test('ordinary completed lots remain canonical, legacy assigned caches are unknown, and empty aggregates are explicit', () => {
  const ordinary = { ...assigned(), id: 'ordinary', status: 'closed', assignment: undefined, contracts: 1, soldPrice: 2, closePrice: 1, closeDate: '2026-10-01' };
  const ordinaryMetric = deriveAssignedShareStrategyLot(ordinary, { marketDate: '2026-12-01' });
  assert.deepEqual([ordinaryMetric.pnl, ordinaryMetric.pnlOverPremium, ordinaryMetric.daysHeld], [100, 0.5, 31]);
  const legacy = { ...ordinary, id: 'legacy', status: 'assigned', closePrice: undefined, realizedPnl: 777 };
  assert.equal(deriveAssignedShareStrategyLot(legacy).pnl, null);
  assert.deepEqual(buildAssignedShareStrategyAggregates([], { marketDate: '2026-12-01' }), {
    lotCount: 0, pnlCount: 0, ayCount: 0, incompleteLots: 0, pnl: 0, coveredPnl: null, premium: 0,
    pnlOverPremium: null, daysHeld: null, ay: null, staleAsOf: null, remainingEconomicBasis: 0, marketValue: 0, unrealizedPnl: 0,
  });
});

test('mixed and grouped strategy totals use one aggregation and rebuild contract rows after assignment-year split', () => {
  const first = assigned({ id: 'first', date: '2026-10-14' });
  const second = { ...assigned({ id: 'second', date: '2025-11-20', quote: mark(50, '2026-12-01') }), soldDate: '2025-08-31', expiration: '2025-11-20', createdAt: '2025-08-31T00:00:00.000Z', assignment: { ...assigned({ id: 'temp' }).assignment, date: '2025-11-20', basisConfirmedThrough: '2026-12-01' } };
  const groups = buildAssignedShareStrategyGroups([{ ...first, lots: [first, second] }], 'year', { marketDate: '2026-12-01' });
  assert.deepEqual(groups.map(group => [group.key, group.trades.length, group.strategy.lotCount]), [['2026', 1, 1], ['2025', 1, 1]]);
  const mixed = buildAssignedShareStrategyAggregates([first, second], { marketDate: '2026-12-01' });
  close(mixed.pnl, groups.reduce((sum, group) => sum + group.strategy.pnl, 0));
  assert.equal(mixed.pnlCount, 2);
});

test('legacy assigned records are unallocated, while complete liquidations and zero-day dispositions remain truthful', () => {
  const legacy = { ...assigned(), id: 'legacy-cohort', assignment: undefined, realizedPnl: 123 };
  const cohort = buildAssignedShareStrategyCohorts([legacy], 'month', { marketDate: '2026-12-01' });
  assert.deepEqual(cohort.map(item => [item.periodKey, item.pnlCount]), [['unknown', 0]]);

  const liquidated = deriveAssignedShareStrategyLot(assigned({
    events: [{ kind: 'sale', date: '2026-11-25', shares: 200, price: 50, fees: 0 }],
  }), { marketDate: '2026-12-01' });
  close(liquidated.pnl, 456.68);
  assert.equal(liquidated.daysHeld, 86);

  const sameDay = assigned({ id: 'same-day', date: '2026-08-31', events: [{ kind: 'sale', date: '2026-08-31', shares: 200, price: 50, fees: 0 }] });
  const sameDayMetric = deriveAssignedShareStrategyLot(sameDay, { marketDate: '2026-12-01' });
  assert.deepEqual([sameDayMetric.daysHeld, sameDayMetric.ay], [0, null]);
});

test('prepared marked values match direct derivation across rows, groupings, cohorts, and valuation changes', () => {
  const marked = assigned();
  const partial = assigned({ id: 'partial', events: [{ kind: 'sale', date: '2026-11-25', shares: 100, price: 53, fees: 1 }] });
  const unavailable = assigned({ id: 'unavailable', quote: null });
  const ordinary = { ...marked, id: 'closed', assignment: undefined, status: 'closed', closeDate: '2026-10-02', closePrice: 1.1 };
  const trades = [marked, partial, unavailable, ordinary];
  const options = { marketDate: '2026-12-01' };
  const beforeMark = { marketDate: '2026-11-30' };
  const prepared = prepareAssignedShareStrategy(trades, options);
  for (const mode of ['year', 'expiration', 'underlying', 'none']) {
    const groups = buildAssignedShareStrategyGroups(trades, mode, prepared);
    assert.deepEqual(groups, buildAssignedShareStrategyGroups(trades, mode, options));
    for (const row of groups.flatMap(group => group.trades)) {
      const expected = deriveAssignedShareStrategyRow(row, options);
      const projected = deriveAssignedShareStrategyRow(row, prepared);
      assert.deepEqual(projected, expected);
      assert.strictEqual(projected.lots[0], deriveAssignedShareStrategyRow(row, prepared).lots[0]);
    }
  }
  for (const period of ['month', 'quarter', 'year']) {
    assert.deepEqual(buildAssignedShareStrategyCohorts(trades, period, prepared), buildAssignedShareStrategyCohorts(trades, period, options));
  }
  assert.deepEqual(buildAssignedShareStrategyAggregates(trades, prepared), buildAssignedShareStrategyAggregates(trades, options));
  assert.equal(buildAssignedShareStrategyAggregates([marked], prepareAssignedShareStrategy([marked], beforeMark)).pnl, null);
  const edited = assigned({ id: partial.id, events: partial.assignment.events, quote: mark(55, '2026-12-01') });
  assert.notEqual(buildAssignedShareStrategyAggregates([edited], prepareAssignedShareStrategy([edited], options)).pnl,
    buildAssignedShareStrategyAggregates([partial], prepared).pnl);
});
