import test from 'node:test';
import assert from 'node:assert/strict';
import priceHandler from '../api/price.js';
import pricesHandler from '../api/prices.js';
import { fetchYahooExtendedPrice } from '../api/_lib/extendedPrice.js';
import { yahooDailyChange } from '../api/_lib/dailyChange.js';
import optionsHandler from '../api/options.js';
import { invalidateYahooSession, noteYahooFailure } from '../api/_lib/yahoo.js';
import { normalLiquidResponse } from './fixtures/yahoo-options.mjs';
import { isTrustedOptionAvailabilityObservation, optionAvailabilityNeedsRevalidation } from '../src/lib/optionAvailability.ts';
import { normalizeScreenerExpirationAvailability } from '../src/lib/screenerAcquisition.ts';

test('small server clock skew preserves observed availability without trusting implausible future evidence', () => {
  const now = Date.parse('2026-10-02T15:00:00Z');
  const observedAt = now + 506;
  const future = Date.parse('2026-11-20T00:00:00Z') / 1000;
  const result = normalizeScreenerExpirationAvailability({ fetchedAt: observedAt, complete: false,
    expirationsByTicker: { TQQQ: [future], QQUP: [] }, errors: [{ ticker: 'SOXL', message: 'incomplete' }] }, false, now);
  assert.deepEqual(result.expirationsByTicker, { TQQQ: [future], QQUP: [] });
  assert.equal(result.observedAtByTicker.TQQQ, observedAt);
  assert.equal(optionAvailabilityNeedsRevalidation(observedAt, now), false);
  assert.equal(isTrustedOptionAvailabilityObservation(now + 300001, now), false);
  assert.equal(isTrustedOptionAvailabilityObservation(now - 7 * 86400000, now), false);
});

function response() {
  return { statusCode: 200, headers: new Map(),
    setHeader(key, value) { this.headers.set(key.toLowerCase(), value); },
    getHeader(key) { return this.headers.get(key.toLowerCase()); },
    status(value) { this.statusCode = value; return this; },
    json(value) { this.body = value; return this; },
  };
}

test('HTTP revalidation acquires once and is not stored by CDN; ordinary reads remain cacheable', async t => {
  invalidateYahooSession();
  t.after(invalidateYahooSession);
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async url => {
    calls++;
    if (String(url).includes('/quote/')) return new Response('{"crumb":"test-only"}');
    if (String(url).includes('/options/')) return Response.json(normalLiquidResponse);
    const chart = { meta: { regularMarketPrice: 101, chartPreviousClose: 100, regularMarketTime: Math.floor(Date.now() / 1000) }, indicators: { quote: [{ close: [100, 101] }] } };
    return Response.json(String(url).includes('/spark?')
      ? { spark: { result: [{ symbol: 'TST', response: [chart] }] } }
      : { chart: { result: [chart] } });
  });
  for (const handler of [priceHandler, pricesHandler, optionsHandler]) {
    for (const revalidate of [undefined, '1']) {
      const res = response();
      const before = calls;
      await handler({ query: { ticker: 'TST', tickers: 'TST', revalidate }, headers: {} }, res);
      assert.equal(res.statusCode, 200);
      assert.match(res.getHeader('Cache-Control'), revalidate ? /no-store/ : /s-maxage/);
      assert.equal(calls - before, handler === optionsHandler && !revalidate ? 2 : 1);
    }
  }
});

test('batch price fallback remains available without assigning it as-traded share quote provenance', async t => {
  invalidateYahooSession();
  t.after(invalidateYahooSession);
  const closeTime = Math.floor(Date.parse('2026-10-20T20:00:00Z') / 1000);
  const unrelatedMarketTime = Math.floor(Date.parse('2026-10-21T15:00:00Z') / 1000);
  t.mock.method(globalThis, 'fetch', async () => Response.json({ spark: { result: [{ symbol: 'PAIR', response: [{
    meta: { regularMarketTime: unrelatedMarketTime, chartPreviousClose: 99 },
    timestamp: [closeTime], indicators: { quote: [{ close: [100] }] },
  }] }] } }));
  const res = response();
  await pricesHandler({ query: { tickers: 'PAIR', revalidate: '1' }, headers: {} }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.PAIR.price, 100);
  assert.equal(res.body.PAIR.priceObservedAt, null);
  assert.equal(res.body.PAIR.providerMarketTime, unrelatedMarketTime);
  assert.equal(res.body.PAIR.change, null);
});

const epoch = date => Date.parse(date + 'T15:00:00Z') / 1000;
const dailyChart = {
  meta: { symbol: 'PAIR', regularMarketPrice: 102, regularMarketTime: epoch('2025-12-01'),
    range: '3mo', dataGranularity: '1d', exchangeTimezoneName: 'America/New_York', chartPreviousClose: 60 },
  timestamp: ['2025-11-24', '2025-11-25', '2025-11-26', '2025-11-28', '2025-12-01'].map(epoch),
  indicators: { quote: [{ close: [70, 76, 88, 100, 102] }] },
};

test('daily changes across price endpoints use the preceding regular close and one consistent denominator', async t => {
  const singleSession = { ...dailyChart,
    meta: { ...dailyChart.meta, range: '1d', dataGranularity: '1m', chartPreviousClose: 96, previousClose: 96 },
    timestamp: [epoch('2025-12-01')], indicators: { quote: [{ close: [102] }] },
  };
  t.mock.method(globalThis, 'fetch', async url => {
    if (String(url).includes('/spark?')) return Response.json({ spark: { result: [{ symbol: 'PAIR', response: [dailyChart] }] } });
    return Response.json({ chart: { result: [String(url).includes('interval=1m') ? singleSession : dailyChart] } });
  });
  const batch = response();
  await pricesHandler({ query: { tickers: 'PAIR' }, headers: {} }, batch);
  assert.equal(batch.body.PAIR.change, 2);
  assert.equal(batch.body.PAIR.changePct, 2);
  assert.equal(batch.body.PAIR.threeMonth, (102 - 70) / 70 * 100);

  for (const withSparkline of [false, true]) {
    const single = response();
    await priceHandler({ query: { ticker: 'PAIR', extended: 'true', includeSparkline: String(withSparkline) }, headers: {} }, single);
    const detail = await fetchYahooExtendedPrice('PAIR', { includeSparkline: withSparkline });
    const expected = withSparkline ? [96, 6, 6.25] : [100, 2, 2];
    assert.deepEqual([single.body.previousClose, single.body.change, single.body.changePct], expected);
    assert.deepEqual([detail.previousClose, detail.change, detail.changePercent], expected);
  }
});

test('Yahoo previous close uses dated daily bars and reserves the range baseline for a matching one-day session', () => {
  const expected = { previousClose: 100, change: 2, changePct: 2 };
  // The chart may not yet contain today's bar. The prior session still qualifies.
  assert.deepEqual(yahooDailyChange({ ...dailyChart, timestamp: dailyChart.timestamp.slice(0, -1),
    indicators: { quote: [{ close: [70, 76, 88, 100] }] } }), expected);
  // Thanksgiving was closed. Wednesday is the prior regular session for Friday.
  const holiday = { ...dailyChart, meta: { ...dailyChart.meta, regularMarketTime: epoch('2025-11-28') } };
  assert.equal(yahooDailyChange(holiday).previousClose, 88);
  const missing = { ...dailyChart, indicators: { quote: [{ close: [70, 76, 88, null, 102] }] } };
  assert.deepEqual(yahooDailyChange(missing), { previousClose: null, change: null, changePct: null });
  const oneDay = { ...dailyChart, meta: { ...dailyChart.meta, range: '1d', chartPreviousClose: 100 },
    timestamp: [epoch('2025-12-01')], indicators: { quote: [{ close: [102] }] } };
  assert.deepEqual(yahooDailyChange(oneDay), expected);
  assert.equal(yahooDailyChange({ ...oneDay, timestamp: [epoch('2025-11-26')] }).previousClose, null);
  const otherSession = { meta: { ...oneDay.meta, previousClose: 58, regularMarketTime: epoch('2025-11-28') } };
  assert.deepEqual(yahooDailyChange(dailyChart, otherSession), expected);
  const otherSymbol = { meta: { ...oneDay.meta, previousClose: 58, symbol: 'OTHER' } };
  assert.deepEqual(yahooDailyChange(dailyChart, otherSymbol), expected);
});

test('missing regular price cannot become a 100 percent loss in extended returns', async t => {
  t.mock.method(globalThis, 'fetch', async () => Response.json({ chart: { result: [{
    ...dailyChart, meta: { ...dailyChart.meta, regularMarketPrice: null },
    indicators: { quote: [{ close: Array(66).fill(100) }] },
  }] } }));
  const single = response();
  await priceHandler({ query: { ticker: 'PAIR', extended: 'true' }, headers: {} }, single);
  assert.deepEqual([single.body.fiveDay, single.body.oneMonth, single.body.threeMonth], [null, null, null]);
});

test('HTTP cache revalidation does not override an open Yahoo options circuit', async t => {
  invalidateYahooSession();
  t.after(invalidateYahooSession);
  let optionCalls = 0;
  t.mock.method(globalThis, 'fetch', async url => {
    if (String(url).includes('/quote/')) return new Response('{"crumb":"test-only"}');
    optionCalls++;
    return Response.json(normalLiquidResponse);
  });
  for (let i = 0; i < 3; i++) noteYahooFailure('options');
  const res = response();
  await optionsHandler({ query: { ticker: 'TST', revalidate: '1' }, headers: {} }, res);
  assert.equal(res.statusCode, 500);
  assert.match(res.body.error, /cooling down/);
  assert.equal(optionCalls, 0);
});
