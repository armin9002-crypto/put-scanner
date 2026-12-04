import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fetchBatchPricesResult } from '../src/lib/batchPrices.ts';
import { getMarketProviderHealth } from '../src/lib/marketDataRequest.ts';
import pricesHandler from '../api/prices.js';

const CLOSED_MARKET = Date.parse('2026-11-29T18:00:00Z');
const FRIDAY_CLOSE = Date.parse('2026-11-27T18:00:00Z');
const MINUTE = 60_000;
const row = (ticker, price, observed = FRIDAY_CLOSE) => ({
  providerSymbol: ticker, price, priceObservedAt: observed / 1000,
  providerMarketTime: observed / 1000, fiveDay: null, oneMonth: null, threeMonth: null,
});

function priceFixture(t, provider) {
  let now = CLOSED_MARKET;
  const calls = [];
  t.mock.method(Date, 'now', () => now);
  t.mock.method(globalThis, 'fetch', (path, init) => {
    const url = new URL(path, 'https://local.test');
    const tickers = url.searchParams.get('tickers').split(',');
    calls.push({ url, tickers, ...init });
    return provider(tickers, calls.length, init);
  });
  const reply = (prices, headers = {}) => Response.json(prices, {
    headers: { 'x-putscanner-fetched-at': String(now), ...headers },
  });
  return { calls, reply, advance: minutes => { now += minutes * MINUTE; } };
}

test('Portfolio → Scanner fills missing coverage once, and a narrow refresh never extends adjacent TTLs', async t => {
  const fixture = priceFixture(t, tickers => fixture.reply(Object.fromEntries(tickers.map(ticker => [ticker, row(ticker, 50)]))));
  const initial = await fetchBatchPricesResult(['SOXL']);
  const broad = await fetchBatchPricesResult(['SOXL', 'TQQQ', 'LABU']);
  assert.deepEqual(fixture.calls.map(call => call.tickers), [['SOXL'], ['TQQQ', 'LABU']]);
  assert.equal(initial.byTicker.SOXL.fetchedAt, CLOSED_MARKET);
  assert.equal(broad.byTicker.SOXL.source, 'memory');
  assert.equal(broad.byTicker.TQQQ.observedAt, FRIDAY_CLOSE);
  fixture.advance(4);
  const narrow = await fetchBatchPricesResult(['SOXL'], { mode: 'revalidate' });
  assert.equal(narrow.byTicker.SOXL.fetchedAt, CLOSED_MARKET + 4 * MINUTE);
  assert.equal(narrow.byTicker.SOXL.observedAt, FRIDAY_CLOSE, 'a closed market has no new price observation');
  assert.equal(fixture.calls[2].cache, 'no-store');
  assert.equal(fixture.calls[2].url.searchParams.get('revalidate'), '1');
  fixture.advance(2);
  const warm = await fetchBatchPricesResult(['LABU', 'SOXL', 'TQQQ']);
  assert.equal(fixture.calls.length, 3, 'soft-stale evidence stays eligible for ordinary navigation');
  assert.equal(warm.byTicker.SOXL.freshness, 'fresh');
  assert.equal(warm.byTicker.TQQQ.freshness, 'stale');
  assert.equal(warm.byTicker.LABU.fetchedAt, broad.byTicker.LABU.fetchedAt);
  assert.equal(warm.byTicker.LABU.cachedAt, broad.byTicker.LABU.cachedAt);
  fixture.advance(40);
  await fetchBatchPricesResult(['LABU', 'SOXL', 'TQQQ']);
  assert.deepEqual(fixture.calls[3].tickers, ['LABU', 'TQQQ'], 'hard expiry only reacquires expired members');
});

test('a partial success retains only usable prior evidence and exposes unavailable symbols', async t => {
  const fixture = priceFixture(t, (_, count) => fixture.reply(count === 1
    ? { SPY: row('SPY', 110), QQQ: row('QQQ', 100) }
    : { SPY: row('SPY', 112), QQQ: row('QQQ', -1), UPRO: row('SPXL', 500) }));
  const prior = await fetchBatchPricesResult(['SPY', 'QQQ']);
  fixture.advance(5);
  const result = await fetchBatchPricesResult(['SPY', 'QQQ', 'UPRO'], { mode: 'revalidate' });
  assert.deepEqual(result.missingTickers, ['UPRO']);
  assert.deepEqual(result.retainedTickers, ['QQQ']);
  assert.equal(result.data.UPRO, undefined);
  assert.equal(result.data.SPY.price, 112);
  assert.equal(result.data.QQQ.price, 100);
  assert.deepEqual(result.byTicker.QQQ, { ...prior.byTicker.QQQ, freshness: 'stale', source: 'stale-fallback', retained: true });
  assert.equal(result.byTicker.UPRO.source, 'unavailable');
  await fetchBatchPricesResult(['SPY', 'QQQ', 'UPRO']);
  assert.deepEqual(fixture.calls.at(-1).tickers, ['UPRO']);
});

test('an older broader request cannot regress a ticker acquired by a newer narrow request', async t => {
  let release;
  const fixture = priceFixture(t, (_, count) => count === 1 ? new Promise(resolve => { release = resolve; })
    : fixture.reply({ XLF: row('XLF', 80) }));
  const broad = fetchBatchPricesResult(['XLF', 'XLK']);
  fixture.advance(1);
  await fetchBatchPricesResult(['XLF'], { mode: 'revalidate' });
  release(fixture.reply({ XLF: row('XLF', 76), XLK: row('XLK', 45) }));
  assert.deepEqual((await broad).retainedTickers, ['XLF']);
  const cached = await fetchBatchPricesResult(['XLK', 'XLF']);
  assert.equal(cached.data.XLK.price, 45);
  assert.equal(cached.data.XLF.price, 80);
  assert.equal(fixture.calls.length, 2);
});

test('a cached HTTP response retains both original timestamps and cannot attest an explicit refresh', async t => {
  const acquiredAt = CLOSED_MARKET - 10 * MINUTE;
  const fixture = priceFixture(t, () => fixture.reply({ SMH: row('SMH', 45) }, {
    'x-putscanner-fetched-at': String(acquiredAt), age: '600', 'x-vercel-cache': 'STALE',
  }));
  const cached = await fetchBatchPricesResult(['SMH']);
  assert.equal(cached.byTicker.SMH.source, 'http-cache');
  assert.equal(cached.byTicker.SMH.freshness, 'stale');
  assert.equal(cached.byTicker.SMH.fetchedAt, acquiredAt);
  assert.equal(cached.byTicker.SMH.observedAt, FRIDAY_CLOSE);
  const refreshed = await fetchBatchPricesResult(['SMH'], { mode: 'revalidate' });
  assert.deepEqual(refreshed.retainedTickers, ['SMH']);
  assert.equal(refreshed.byTicker.SMH.fetchedAt, acquiredAt);
});

test('route cancellation releases only its own consumer and canceled work cannot populate the cache', async t => {
  const responses = [];
  const fixture = priceFixture(t, () => new Promise(resolve => responses.push(resolve)));
  const leaving = new AbortController();
  const first = fetchBatchPricesResult(['IWM', 'DIA'], { signal: leaving.signal });
  const second = fetchBatchPricesResult(['DIA', 'IWM']);
  leaving.abort();
  await assert.rejects(first, { name: 'AbortError' });
  assert.equal(fixture.calls.length, 1);
  assert.equal(fixture.calls[0].signal.aborted, false);
  responses[0](fixture.reply({ IWM: row('IWM', 80), DIA: row('DIA', 90) }));
  assert.equal((await second).data.IWM.price, 80);

  const route = new AbortController();
  const canceled = fetchBatchPricesResult(['XLY'], { signal: route.signal });
  route.abort();
  await assert.rejects(canceled, { name: 'AbortError' });
  assert.equal(fixture.calls[1].signal.aborted, true);
  responses[1](fixture.reply({ XLY: row('XLY', 10) }));
  const reopened = fetchBatchPricesResult(['XLY']);
  assert.equal(fixture.calls.length, 3);
  responses[2](fixture.reply({ XLY: row('XLY', 20) }));
  assert.equal((await reopened).data.XLY.price, 20);
});

test('ticker-specific failures do not trip the prices circuit', async t => {
  const fixture = priceFixture(t, (tickers, index) => index <= 3
    ? Response.json({ error: 'No usable prices' }, { status: 422 })
    : fixture.reply({ SSO: row('SSO', 50) }));
  for (const ticker of ['INVALIDA', 'INVALIDB', 'INVALIDC']) {
    assert.deepEqual((await fetchBatchPricesResult([ticker])).missingTickers, [ticker]);
  }
  assert.equal((await fetchBatchPricesResult(['SSO'])).data.SSO.price, 50);
  assert.equal(getMarketProviderHealth().prices.consecutiveFailures, 0);
});

test('prices endpoint caches full coverage and never caches incomplete or explicit responses', async t => {
  t.mock.method(Date, 'now', () => CLOSED_MARKET);
  t.mock.method(globalThis, 'fetch', () => Promise.resolve(Response.json({ spark: { result: [{
    symbol: 'TNA', response: [{ meta: { symbol: 'TNA', currency: 'USD', exchangeTimezoneName: 'America/New_York',
      regularMarketTime: FRIDAY_CLOSE / 1000, regularMarketPrice: 40 } }],
  }] } })));
  async function run(query) {
    const headers = new Map();
    const result = {
      setHeader: (key, value) => headers.set(key, value),
      status(code) { this.statusCode = code; return this; },
      json(body) { return { code: this.statusCode, body }; },
    };
    const response = await pricesHandler({ query }, result);
    return { ...response, headers };
  }
  const full = await run({ tickers: 'TNA' });
  assert.match(full.headers.get('Cache-Control'), /^public/);
  assert.equal(full.body.TNA.acquiredAt, CLOSED_MARKET);
  assert.equal(full.body.TNA.priceObservedAt, FRIDAY_CLOSE / 1000);
  const partial = await run({ tickers: 'TNA,UNLISTED' });
  assert.equal(partial.code, 200);
  assert.equal(partial.headers.get('Cache-Control'), 'private, no-store');
  assert.equal((await run({ tickers: 'UNLISTED' })).code, 422);
  assert.equal((await run({ tickers: 'TNA', revalidate: '1' })).headers.get('Cache-Control'), 'private, no-store');
});

test('prices endpoint bounds valid unique tickers and the client splits larger custom sets', async t => {
  const tickers = Array.from({ length: 101 }, (_, index) => `CUSTOM${index}`);
  const provider = t.mock.method(globalThis, 'fetch', async () => Response.json({ spark: { result: [] } }));
  const res = {
    setHeader() {},
    status(code) { this.statusCode = code; return this; },
    json() { return this.statusCode; },
  };
  assert.equal(await pricesHandler({ query: { tickers: tickers.join(',') } }, res), 400);
  assert.equal(provider.mock.callCount(), 0);
  assert.equal(await pricesHandler({ query: { tickers: [...tickers.slice(0, 100), 'custom0', '!'].join(',') } }, res), 422);
  assert.equal(provider.mock.callCount(), 5);
  provider.mock.restore();

  const fixture = priceFixture(t, symbols => fixture.reply(Object.fromEntries(symbols.map(ticker => [ticker, row(ticker, 50)]))));
  const result = await fetchBatchPricesResult(tickers);
  assert.deepEqual(fixture.calls.map(call => call.tickers.length), [100, 1]);
  assert.equal(Object.keys(result.data).length, 101);
});
