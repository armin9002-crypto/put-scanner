import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeOptionChainData, parseYahooOptionSymbol } from '../src/lib/yahooOptionAdapter.ts';
import { isValidOptionsChain } from '../src/lib/optionChainCache.ts';
import { inspectYahooOptionData, invalidateYahooSession } from '../api/_lib/yahoo.js';
import { compactYahooOptionData } from '../api/_lib/screenerBatch.js';
import { currentAtmIvFromOptionData } from '../api/_lib/ivRank.js';
import { optionContractMatchesExactIdentity } from '../src/lib/portfolioContractIdentity.ts';
import { primeOptionsMarketDataCache } from '../src/lib/optionChainCache.ts';
import optionsHandler from '../api/options.js';
import { buildScannerOptionSnapshot, rankScannerSnapshotExpirations, selectScannerSnapshotExpiration } from '../src/lib/scannerOptionSnapshot.ts';
import { EXPIRATIONS, malformedResponse, missingFieldsResponse, normalLiquidResponse, oneSidedResponse, sparseResponse, staleTradeResponse, zeroBidResponse } from './fixtures/yahoo-options.mjs';

const NOW = new Date('2026-08-12T12:00:00Z');
const normalize = response => normalizeOptionChainData(response, 'TST', EXPIRATIONS[0], 'fixture', 'network', null);
const candidate = selectScannerSnapshotExpiration(EXPIRATIONS, NOW);

test('only explicit empty provider fields establish no options, never a partial quote-only result', () => {
  const response = fields => ({ optionChain: { result: [{ quote: { symbol: 'TST', regularMarketPrice: 100 }, ...fields }] } });
  for (const fields of [
    {}, { expirationDates: [] }, { options: [] },
    { expirationDates: [null, 'invalid'], options: [] },
    { expirationDates: [], options: [{}] },
    { expirationDates: [], options: [{ puts: [] }] },
    { expirationDates: [], options: [{ puts: [], calls: [], expirationDate: EXPIRATIONS[0] }] },
    { expirationDates: [], options: [{ puts: [], calls: [] }, normalLiquidResponse.optionChain.result[0].options[0]] },
  ]) assert.equal(inspectYahooOptionData(response(fields), 'TST').status, 'incomplete', JSON.stringify(fields));
  for (const options of [[], [{ puts: [], calls: [] }]]) {
    const raw = response({ expirationDates: [], options });
    assert.equal(inspectYahooOptionData(raw, 'TST').status, 'no_options');
    assert.equal(inspectYahooOptionData(raw, 'TST', EXPIRATIONS[0]).status, 'incomplete');
  }
});

test('options endpoint rejects partial emptiness and preserves authoritative empty and full payloads', async t => {
  let payload;
  let optionRequests = 0;
  invalidateYahooSession();
  t.after(invalidateYahooSession);
  t.mock.method(globalThis, 'fetch', async url => {
    if (String(url).startsWith('https://finance.yahoo.com/quote/')) return new Response('{"crumb":"test-only"}');
    assert.match(String(url), /\/v7\/finance\/options\/TST\?/);
    optionRequests++;
    return Response.json(payload);
  });
  for (const [raw, status] of [
    [{ optionChain: { result: [{ quote: { symbol: 'TST', regularMarketPrice: 100 } }] } }, 502],
    [{ optionChain: { result: [{ quote: { symbol: 'TST', regularMarketPrice: 100 }, expirationDates: [], options: [] }] } }, 200],
    [normalLiquidResponse, 200],
  ]) {
    payload = raw;
    const headers = new Map();
    const response = {
      statusCode: 200,
      setHeader(name, value) { headers.set(name, value); },
      getHeader(name) { return headers.get(name); },
      status(value) { this.statusCode = value; return this; },
      json(value) { this.body = value; return this; },
    };
    await optionsHandler({ query: { ticker: 'TST' }, headers: {} }, response);
    assert.equal(response.statusCode, status);
    if (status === 200) assert.deepEqual(response.body, raw, 'server must preserve every raw provider field');
    else assert.match(response.body.error, /incomplete option chain/);
    if (status === 200 && raw.optionChain.result[0].options.length === 0) assert.equal(headers.get('Cache-Control'), 'no-store');
  }
  assert.equal(optionRequests, 3, 'one chain request per handler call; no new fan-out');
});

test('normalizes Yahoo units, timestamps, put delta sign, expiration metadata, and deduplicated sorted strikes', () => {
  const raw = structuredClone(normalLiquidResponse);
  raw.optionChain.result[0].options[0].puts.push({ ...raw.optionChain.result[0].options[0].puts[1], bid: null, ask: null, lastTradeDate: 1704067200 });
  const chain = normalize(raw);
  assert.deepEqual(chain.puts.map(put => put.strike), [68, 70, 72, 98, 102]);
  assert.equal(chain.puts[1].impliedVolatility, 48);
  assert.equal(chain.puts[1].delta, -0.2);
  assert.equal(chain.puts[1].lastTradeDate, 1786460400);
  assert.equal(chain.chainMeta.putCount, 5);
  assert.equal(chain.chainMeta.callCount, 1);
  assert.equal(chain.expirations.length, 3);
});

test('preserves valid zero bids and provider Delta while normalizing missing fields to null', () => {
  assert.equal(normalize(zeroBidResponse).puts.find(put => put.strike === 70).bid, 0);
  const zeroDelta = structuredClone(normalLiquidResponse);
  const zeroDeltaStrike = zeroDelta.optionChain.result[0].options[0].puts[0].strike;
  zeroDelta.optionChain.result[0].options[0].puts[0].delta = 0;
  if (zeroDelta.optionChain.result[0].options[0].puts[0].greeks) zeroDelta.optionChain.result[0].options[0].puts[0].greeks.delta = 0;
  assert.equal(normalize(zeroDelta).puts.find(put => put.strike === zeroDeltaStrike).delta, 0);
  const missing = normalize(missingFieldsResponse).puts;
  assert.equal(missing[0].volume, null);
  assert.equal(missing[0].lastTradeDate, null);
  assert.equal(missing[1].impliedVolatility, null);
});

test('rejects call symbols from put rows and handles malformed payloads deterministically', () => {
  const parsed = parseYahooOptionSymbol('TST261016C00110000');
  assert.deepEqual(parsed, { expiration: EXPIRATIONS[0], type: 'C', strike: 110 });
  const malformed = normalize(malformedResponse);
  assert.deepEqual(malformed.puts, []);
  assert.equal(malformed.currentPrice, 0);
});

test('rejects suspicious empty and mismatched chains before they can poison shared caches', () => {
  const emptyListed = structuredClone(normalLiquidResponse);
  emptyListed.optionChain.result[0].options[0].puts = [];
  assert.equal(inspectYahooOptionData(emptyListed, 'TST', EXPIRATIONS[0]).status, 'incomplete');
  assert.equal(isValidOptionsChain(normalize(emptyListed)), false);

  const mismatched = structuredClone(normalLiquidResponse);
  mismatched.optionChain.result[0].options[0].expirationDate = EXPIRATIONS[1];
  assert.equal(inspectYahooOptionData(mismatched, 'TST', EXPIRATIONS[0]).status, 'incomplete');
  assert.equal(isValidOptionsChain(normalize(mismatched)), false);
  assert.equal(isValidOptionsChain(normalize(malformedResponse)), false);

  const noOptions = structuredClone(normalLiquidResponse);
  noOptions.optionChain.result[0].expirationDates = [];
  noOptions.optionChain.result[0].options = [];
  const normalizedNoOptions = normalizeOptionChainData(noOptions, 'TST', undefined, 'fixture', 'network', null);
  assert.equal(inspectYahooOptionData(noOptions, 'TST').status, 'no_options');
  assert.equal(inspectYahooOptionData(noOptions, 'TST', EXPIRATIONS[0]).status, 'incomplete', 'an explicit expiration cannot be proven unavailable by an empty response');
  assert.equal(isValidOptionsChain(normalizedNoOptions), true, 'a positive-price symbol with no listed expirations remains a valid no-options result');
  assert.equal(isValidOptionsChain(normalizeOptionChainData(noOptions, 'TST', EXPIRATIONS[0], 'fixture', 'network', null)), false);

  const missingReturnedExpiration = structuredClone(normalLiquidResponse);
  delete missingReturnedExpiration.optionChain.result[0].options[0].expirationDate;
  assert.equal(inspectYahooOptionData(missingReturnedExpiration, 'TST', EXPIRATIONS[0]).status, 'incomplete');

  const unknown = structuredClone(missingReturnedExpiration);
  unknown.optionChain.result[0].options[0].puts.forEach(contract => { contract.contractSymbol = 'malformed'; });
  unknown.optionChain.result[0].options[0].calls.forEach(contract => { contract.contractSymbol = 'malformed'; });
  const normalizedUnknown = normalizeOptionChainData(unknown, 'TST', EXPIRATIONS[0], 'fixture-unknown', 'network', null);
  assert.equal(normalizedUnknown.chainMeta.expirationEvidence, 'unknown');
  assert.equal(isValidOptionsChain(normalizedUnknown), false, 'a non-empty UNKNOWN chain is not trusted exact-expiration cache evidence');

  const occDerived = structuredClone(missingReturnedExpiration);
  const normalizedOccDerived = normalizeOptionChainData(occDerived, 'TST', EXPIRATIONS[0], 'fixture-occ', 'network', null);
  assert.equal(normalizedOccDerived.chainMeta.expirationEvidence, 'match');
  assert.equal(isValidOptionsChain(normalizedOccDerived), true, 'canonical contract symbols may prove the exact requested expiration');
});

test('selects nearest 60 DTE expiration with stable tier ordering', () => {
  const ranked = rankScannerSnapshotExpirations(EXPIRATIONS, NOW);
  assert.equal(ranked[0].date, EXPIRATIONS[0]);
  assert.equal(ranked[0].dte, 65);
  assert.equal(ranked[0].tier, 'ideal');
});

test('interpolates ATM IV and independently selects the 30% OTM liquidity strike', () => {
  const snapshot = buildScannerOptionSnapshot('TST', normalize(normalLiquidResponse), candidate, NOW);
  assert.equal(snapshot.atmIvMethod, 'interpolated');
  assert.equal(snapshot.atmPutIv, 50);
  assert.equal(snapshot.atmLowerStrike, 98);
  assert.equal(snapshot.atmUpperStrike, 102);
  assert.equal(snapshot.liquidityStrike, 70);
  assert.equal(snapshot.liquidityLabel, 'very_liquid');
});

test('falls back to nearest ATM IV and still evaluates sparse liquidity', () => {
  const snapshot = buildScannerOptionSnapshot('TST', normalize(sparseResponse), candidate, NOW);
  assert.equal(snapshot.atmIvMethod, 'nearest_strike');
  assert.equal(snapshot.atmStrike, 100);
  assert.notEqual(snapshot.liquidityLabel, 'unavailable');
});

test('caps one-sided and zero-bid liquidity classifications', () => {
  const oneSided = buildScannerOptionSnapshot('TST', normalize(oneSidedResponse), candidate, NOW);
  const zeroBid = buildScannerOptionSnapshot('TST', normalize(zeroBidResponse), candidate, NOW);
  assert.ok(['illiquid', 'thin', 'medium'].includes(oneSided.liquidityLabel));
  assert.ok(['illiquid', 'thin'].includes(zeroBid.liquidityLabel));
});

test('stale last trade lowers liquidity score without making the quote unavailable', () => {
  const fresh = buildScannerOptionSnapshot('TST', normalize(normalLiquidResponse), candidate, NOW);
  const stale = buildScannerOptionSnapshot('TST', normalize(staleTradeResponse), candidate, NOW);
  assert.ok(stale.liquidityScore < fresh.liquidityScore);
  assert.notEqual(stale.liquidityLabel, 'unavailable');
});

test('wrong, missing or contradictory provider identity cannot publish a price, contracts, optionability or a negative', () => {
  for (const empty of [true, false]) {
    for (const [quoteSymbol, underlyingSymbol] of [['OTHER', undefined], ['TST', 'OTHER'], [undefined, undefined]]) {
      const raw = structuredClone(normalLiquidResponse);
      const result = raw.optionChain.result[0];
      result.quote.symbol = quoteSymbol;
      result.underlyingSymbol = underlyingSymbol;
      if (empty) { result.expirationDates = []; result.options = []; }
      for (const payload of [raw, compactYahooOptionData(raw)]) {
        const chain = normalizeOptionChainData(payload, 'TST', undefined, 'fixture', 'network', null);
        assert.equal(inspectYahooOptionData(payload, 'TST').status, 'incomplete');
        assert.equal(isValidOptionsChain(chain), false);
        assert.deepEqual(chain.puts, []);
        assert.deepEqual(chain.expirations, []);
        assert.equal(chain.currentPrice, 0);
        assert.equal(currentAtmIvFromOptionData(payload, 'TST'), null);
      }
    }
  }
  assert.equal(primeOptionsMarketDataCache('OTHER', EXPIRATIONS[0], normalize(normalLiquidResponse)), false);
  const changed = normalize(normalLiquidResponse);
  changed.puts[0] = { ...changed.puts[0], contractSymbol: 'SPY261016P00068000' };
  assert.equal(primeOptionsMarketDataCache('TST', EXPIRATIONS[0], changed), false);
  const mini = normalize(normalLiquidResponse);
  mini.puts[0].contractSize = 'MINI';
  assert.equal(primeOptionsMarketDataCache('TST', EXPIRATIONS[0], mini), false);
});

test('incompatible contracts cannot displace a standard put at the same strike or contribute optionability or IV', () => {
  for (const fields of [
    { contractSymbol: 'OTH261016P00098000' }, { contractSymbol: 'TST1261016P00098000' },
    { contractSize: 'MINI' }, { contractSize: undefined }, { nonStandard: true },
    { currency: 'CAD' }, { contractSymbol: undefined }, { contractSymbol: 'TST261016C00098000' },
    { strike: 98.001 }, { expiration: EXPIRATIONS[1] },
  ]) {
    const raw = structuredClone(normalLiquidResponse);
    const chain = raw.optionChain.result[0].options[0];
    const standard = chain.puts.find(put => put.strike === 98);
    const incompatible = { ...standard, ...fields, bid: 85, impliedVolatility: 3, lastTradeDate: standard.lastTradeDate + 100 };
    chain.puts = [incompatible];
    assert.equal(inspectYahooOptionData(raw, 'TST').status, 'incomplete');
    assert.equal(currentAtmIvFromOptionData(raw, 'TST'), null);
    assert.equal(isValidOptionsChain(normalize(raw)), false);
    chain.puts.push(standard);
    for (const payload of [raw, compactYahooOptionData(raw)]) {
      const normalized = normalize(payload);
      assert.equal(inspectYahooOptionData(payload, 'TST').putCount, 1);
      assert.equal(currentAtmIvFromOptionData(payload, 'TST'), 40);
      assert.equal(isValidOptionsChain(normalized), true);
      assert.deepEqual(normalized.puts.map(put => [put.strike, put.bid]), [[98, 1.8]]);
    }
  }
});

test('verified class-share symbols retain exact contracts while index contracts cannot stand for share puts', () => {
  const raw = structuredClone(normalLiquidResponse);
  const result = raw.optionChain.result[0];
  result.quote.symbol = 'BRK-B';
  result.underlyingSymbol = 'BRK.B';
  const put = { ...result.options[0].puts[0], contractSymbol: 'BRKB261016P00068000' };
  result.options[0].puts = [put];
  const chain = normalizeOptionChainData(raw, 'brk-b', EXPIRATIONS[0], 'fixture', 'network', null);
  assert.equal(inspectYahooOptionData(raw, 'BRK.B').status, 'optionable');
  assert.equal(isValidOptionsChain(chain), true);
  assert.ok(optionContractMatchesExactIdentity(chain.puts[0], { ticker: 'BRK-B', expiration: '2026-10-16', strike: 68, optionType: 'put' }));
  assert.equal(inspectYahooOptionData(raw, 'BRKB').status, 'incomplete', 'OCC root is not a provider instrument alias');
  result.quote.quoteType = 'INDEX';
  assert.equal(inspectYahooOptionData(raw, 'BRK.B').status, 'incomplete');
  assert.equal(isValidOptionsChain(normalizeOptionChainData(raw, 'BRK.B', undefined, 'fixture', 'network', null)), false);
});
