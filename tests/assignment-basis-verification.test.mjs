import test from 'node:test';
import assert from 'node:assert/strict';
import chartHistory from '../api/chart-history.js';
import prices from '../api/prices.js';
import { clearMarketDataCache } from '../src/lib/marketDataRequest.ts';

import { acquireAssignmentBasisEvidence, verifyAssignmentBasisEvidence } from '../src/lib/assignmentBasisVerification.ts';
import { applyTransientAssignedShareMark } from '../src/lib/portfolioMarketRefresh.ts';
import { deriveAssignedLotEconomics } from '../src/lib/portfolioAssignment.ts';

const assignment = (events = []) => ({
  date: '2026-11-20', acquiredShares: 200, grossCost: 10_000, acquisitionFees: 0,
  basisConfirmedThrough: '2026-11-20', events,
});
const sessions = ['2026-11-20', '2026-11-23', '2026-11-24', '2026-11-25', '2026-11-27', '2026-11-30', '2026-12-01'];
const evidence = (overrides = {}) => ({
  ticker: 'SOXL', providerSymbol: 'SOXL', from: '2026-11-20', through: '2026-12-01', sessions, splits: [], splitEvidenceComplete: true, fetchedAt: Date.now(), ...overrides,
});
const trade = facts => ({
  id: 'soxl', ticker: 'SOXL', optionType: 'put', strike: 50, expiration: '2026-11-20', contracts: 2,
  soldPrice: 2.2834, soldDate: '2026-08-31', status: 'assigned', assignment: facts,
  createdAt: '2026-08-31T00:00:00.000Z', updatedAt: '2026-11-20T00:00:00.000Z',
});

test('basis verifier admits a complete exact-identity no-split interval and rejects silence with missing sessions', () => {
  assert.deepEqual(verifyAssignmentBasisEvidence(assignment(), 'soxl', '2026-12-01', evidence()), {
    status: 'compatible_no_actions', verifiedThrough: '2026-12-01', shareMultiplier: 1,
  });
  assert.equal(verifyAssignmentBasisEvidence(assignment(), 'SOXL', '2026-12-01', evidence({ sessions: sessions.slice(1) })).status, 'unavailable');
  assert.equal(verifyAssignmentBasisEvidence(assignment(), 'SOXL', '2026-12-01', evidence({ providerSymbol: 'SOXL.A' })).reason, 'identity');
  assert.equal(verifyAssignmentBasisEvidence(assignment(), 'SOXL', '2026-12-01', evidence({ stale: true })).reason, 'stale');
});

test('unambiguous provider split derives a transient compatible mark exactly once', () => {
  const verdict = verifyAssignmentBasisEvidence(assignment(), 'SOXL', '2026-12-01', evidence({
    splits: [{ date: '2026-11-30', numerator: 2, denominator: 1, splitRatio: '2:1' }],
  }));
  assert.deepEqual(verdict, {
    status: 'compatible_adjusted', verifiedThrough: '2026-12-01', shareMultiplier: 2,
    derivedSplits: [{ date: '2026-11-30', numerator: 2, denominator: 1 }],
  });
  const marked = applyTransientAssignedShareMark(trade(assignment()), {
    price: 25, observedAt: '2026-12-01T20:00:00.000Z', attemptedAt: '2026-12-01T20:00:00.000Z', basisDate: '2026-12-01', stale: false, basisVerdict: verdict,
  });
  const economics = deriveAssignedLotEconomics(marked, { today: '2026-12-01' });
  assert.equal(economics.marketValue, 10_000, 'raw $25 quote is valued with the derived 2:1 current-share multiplier');
  assert.equal(economics.derivedRemainingShares, 400);
});

test('conflicting, fractional, and already-recorded provider splits stay conservative', () => {
  const providerSplit = [{ date: '2026-11-30', numerator: 1, denominator: 3, splitRatio: '1:3' }];
  assert.equal(verifyAssignmentBasisEvidence(assignment(), 'SOXL', '2026-12-01', evidence({ splits: providerSplit })).reason, 'fractional_or_order_ambiguity');
  const conflict = assignment([{ kind: 'split', date: '2026-11-30', numerator: 2, denominator: 1 }]);
  // A post-confirmed durable event is itself a reconciliation gap, never silently overwritten.
  assert.equal(verifyAssignmentBasisEvidence(conflict, 'SOXL', '2026-12-01', evidence({ splits: providerSplit })).reason, 'fractional_or_order_ambiguity');
  const recorded = assignment([{ kind: 'split', date: '2026-11-20', numerator: 2, denominator: 1 }]);
  assert.equal(verifyAssignmentBasisEvidence(recorded, 'SOXL', '2026-12-01', evidence({ splits: [{ date: '2026-11-20', numerator: 2, denominator: 1, splitRatio: '2:1' }] })).status, 'compatible_no_actions');
});

test('public evidence extends a previously verified interval, deduplicates lots, and retries gaps', async t => {
  const urlLog = [];
  const latest = '2026-12-02';
  let omitFinal = true;
  t.mock.method(globalThis, 'fetch', async input => {
    const url = new URL(String(input), 'http://localhost');
    const start = url.searchParams.get('start');
    const through = new Date(Date.parse(url.searchParams.get('end')) - 86_400_000).toISOString().slice(0, 10);
    urlLog.push([start, through]);
    return Response.json(evidence({ from: start, through, sessions: [...sessions, latest]
      .filter(day => day >= start && day <= through && (day !== latest || !omitFinal)) }));
  });
  const acquire = through => acquireAssignmentBasisEvidence('SOXL', '2026-11-20', through);
  clearMarketDataCache('chart_history_assignment_v2:SOXL');
  t.after(() => clearMarketDataCache('chart_history_assignment_v2:SOXL'));
  await Promise.all([acquire('2026-12-01'), acquire('2026-12-01')]);
  await acquire('2026-12-01');
  await assert.rejects(acquire(latest), /Incomplete/);
  omitFinal = false;
  const extended = await acquire(latest);
  assert.deepEqual(urlLog, [['2026-11-20', '2026-12-01'], ['2026-12-01', latest], ['2026-12-01', latest]]);
  assert.deepEqual(extended.sessions, [...sessions, latest]);
});

test('re-entering a provider split in the durable ledger invalidates its old transient multiplier', () => {
  const facts = assignment();
  const split = { kind: 'split', date: '2026-11-30', numerator: 2, denominator: 1 };
  const verdict = verifyAssignmentBasisEvidence(facts, 'SOXL', '2026-12-01', evidence({ splits: [{ ...split, splitRatio: '2:1' }] }));
  const marked = applyTransientAssignedShareMark(trade(facts), { price: 25, basisDate: '2026-12-01', stale: false,
    observedAt: '2026-12-01T20:00:00Z', basisVerdict: verdict });
  const reconciled = { ...marked, assignment: { ...facts, events: [split], basisConfirmedThrough: '2026-12-01' },
    updatedAt: '2026-12-01T21:00:00Z' };
  assert.equal(deriveAssignedLotEconomics(reconciled).marketValue, null);
  const refreshed = applyTransientAssignedShareMark(reconciled, { price: 25, basisDate: '2026-12-01', stale: false, observedAt: '2026-12-01T20:00:00Z' });
  const economics = deriveAssignedLotEconomics(refreshed);
  assert.equal(economics.derivedRemainingShares, 400);
  assert.equal(economics.marketValue, 10000);
  assert.equal(economics.derivedEffectiveBasisPerShare, 9543.32 / 400);
});

test('a new ambiguous action retains only a trusted mark that predates the incompatible boundary', () => {
  const facts = { ...assignment(), acquiredShares: 100, grossCost: 5000 };
  const trusted = applyTransientAssignedShareMark(trade(facts), {
    price: 30, basisDate: '2026-12-01', stale: false, observedAt: '2026-12-01T20:00:00Z',
    basisVerdict: { status: 'compatible_no_actions', verifiedThrough: '2026-12-01', shareMultiplier: 1 },
  });
  const ambiguity = { status: 'unavailable', reason: 'fractional_or_order_ambiguity', incompatibleFrom: '2026-12-02' };
  const retained = applyTransientAssignedShareMark(trusted, {
    price: 90, basisDate: '2026-12-02', stale: false, observedAt: '2026-12-02T20:00:00Z', basisVerdict: ambiguity,
  });
  assert.equal(retained.latestMarketData.assignmentMark.basisDate, '2026-12-01');
  assert.equal(retained.latestMarketData.assignmentMark.stale, true);
  assert.equal(deriveAssignedLotEconomics(retained, { today: '2026-12-02' }).marketValue, 3000);

  const invalidated = applyTransientAssignedShareMark(trusted, {
    price: 90, basisDate: '2026-12-02', stale: false, observedAt: '2026-12-02T20:00:00Z',
    basisVerdict: { ...ambiguity, incompatibleFrom: '2026-12-01' },
  });
  assert.equal(invalidated.latestMarketData.assignmentMark, undefined);
  assert.equal(deriveAssignedLotEconomics(invalidated, { today: '2026-12-02' }).marketValue, null);
});

test('an incremental join contradiction invalidates marks at the boundary and forces a full retry', async t => {
  const urlLog = [];
  let requestCount = 0;
  t.mock.method(globalThis, 'fetch', async input => {
    const url = new URL(String(input), 'http://localhost');
    const start = url.searchParams.get('start');
    const through = new Date(Date.parse(url.searchParams.get('end')) - 86_400_000).toISOString().slice(0, 10);
    urlLog.push([start, through]);
    requestCount += 1;
    const intervalSessions = [...sessions, '2026-12-02'].filter(day => day >= start && day <= through);
    const splits = requestCount === 1 ? [] : [{ date: '2026-12-01', numerator: 2, denominator: 1, splitRatio: '2:1' }];
    return Response.json(evidence({ from: start, through, sessions: intervalSessions, splits }));
  });
  clearMarketDataCache('chart_history_assignment_v2:SOXL');
  t.after(() => clearMarketDataCache('chart_history_assignment_v2:SOXL'));

  await acquireAssignmentBasisEvidence('SOXL', '2026-11-20', '2026-12-01');
  const contradicted = await acquireAssignmentBasisEvidence('SOXL', '2026-11-20', '2026-12-02');
  assert.equal(contradicted.contradictionFrom, '2026-12-01');
  assert.deepEqual(verifyAssignmentBasisEvidence(assignment(), 'SOXL', '2026-12-02', contradicted), {
    status: 'unavailable', reason: 'provider_history_changed', incompatibleFrom: '2026-12-01',
  });

  const rebuilt = await acquireAssignmentBasisEvidence('SOXL', '2026-11-20', '2026-12-02');
  assert.deepEqual(urlLog, [
    ['2026-11-20', '2026-12-01'], ['2026-12-01', '2026-12-02'], ['2026-11-20', '2026-12-02'],
  ]);
  assert.equal(rebuilt.contradictionFrom, undefined);
  assert.equal(verifyAssignmentBasisEvidence(assignment(), 'SOXL', '2026-12-02', rebuilt).shareMultiplier, 2);
});

test('tail extensions cannot slide the prefix age past a corrected earlier split', async t => {
  const originalNow = Date.now();
  let now = originalNow;
  t.mock.method(Date, 'now', () => now);
  const urlLog = [];
  let requestCount = 0;
  t.mock.method(globalThis, 'fetch', async input => {
    const url = new URL(String(input), 'http://localhost');
    const start = url.searchParams.get('start');
    const through = new Date(Date.parse(url.searchParams.get('end')) - 86_400_000).toISOString().slice(0, 10);
    urlLog.push([start, through]);
    requestCount += 1;
    const intervalSessions = [...sessions, '2026-12-02', '2026-12-03'].filter(day => day >= start && day <= through);
    // The first full interval has the old provider event. Its day-13 tail does
    // not revisit Nov 25. By day 15 the full provider history has corrected it.
    const splits = requestCount === 1
      ? [{ date: '2026-11-25', numerator: 2, denominator: 1, splitRatio: '2:1' }]
      : [];
    return Response.json(evidence({ from: start, through, sessions: intervalSessions, splits, fetchedAt: now }));
  });
  clearMarketDataCache('chart_history_assignment_v2:SOXL');
  t.after(() => clearMarketDataCache('chart_history_assignment_v2:SOXL'));

  const initial = await acquireAssignmentBasisEvidence('SOXL', '2026-11-20', '2026-12-01');
  assert.equal(initial.prefixCheckedAt, originalNow);
  assert.equal(initial.splits.length, 1);

  now = originalNow + 13 * 86_400_000;
  const extended = await acquireAssignmentBasisEvidence('SOXL', '2026-11-20', '2026-12-02');
  assert.equal(extended.prefixCheckedAt, originalNow, 'incremental tails must not refresh the prefix age');
  assert.equal(extended.splits.length, 1, 'the incremental tail has not yet revisited the older event');

  now = originalNow + 15 * 86_400_000;
  const revised = await acquireAssignmentBasisEvidence('SOXL', '2026-11-20', '2026-12-03');
  assert.equal(revised.contradictionFrom, '2026-11-25');
  const rebuilt = await acquireAssignmentBasisEvidence('SOXL', '2026-11-20', '2026-12-03');
  assert.deepEqual(urlLog, [
    ['2026-11-20', '2026-12-01'], ['2026-12-01', '2026-12-02'], ['2026-11-20', '2026-12-03'], ['2026-11-20', '2026-12-03'],
  ]);
  assert.equal(rebuilt.prefixCheckedAt, now);
  assert.deepEqual(rebuilt.splits, [], 'the bounded full read must replace, not merge, corrected prefix history');
  assert.equal(verifyAssignmentBasisEvidence(assignment(), 'SOXL', '2026-12-03', rebuilt).shareMultiplier, 1);
});

test('Yahoo range and split event evidence are validated before projecting a share quote', async t => {
  const sessionSeconds = sessions.map(day => Date.parse(day + 'T14:30:00Z') / 1000);
  const meta = { symbol: 'SOXL', currency: 'USD', exchangeTimezoneName: 'America/New_York', dataGranularity: '1d',
    regularMarketTime: sessionSeconds[sessionSeconds.length - 1], regularMarketPrice: 45.67 };
  const provider = { meta, timestamp: sessionSeconds, indicators: { quote: [{ close: sessions.map(() => 45) }] } };
  const urls = [];
  t.mock.method(globalThis, 'fetch', async input => {
    const url = new URL(input);
    urls.push(url);
    return Response.json(url.pathname.endsWith('spark') ? { spark: { result: [{ symbol: 'SOXL', response: [provider] }] } }
      : { chart: { error: null, result: [provider] } });
  });
  async function request(handler, query) {
    const res = { setHeader() {}, getHeader() {}, status(code) { this.code = code; return this; }, json(body) { this.body = body; } };
    await handler({ query, headers: {} }, res);
    assert.equal(res.code, 200);
    return res.body;
  }
  const query = { ticker: 'SOXL', mode: 'assignment-basis', start: '2026-11-20', end: '2026-12-02' };
  const read = () => request(chartHistory, query);
  const first = await read();
  assert.equal(first.splitEvidenceComplete, true);
  assert.deepEqual(first.splits, []);
  assert.equal(verifyAssignmentBasisEvidence(assignment(), 'SOXL', '2026-12-01', first).status, 'compatible_no_actions');
  assert.match(urls[0].searchParams.get('events'), /splits/);
  assert.equal(Number(urls[0].searchParams.get('period1')), Date.parse(query.start) / 1000);
  const ts = sessionSeconds[1];
  provider.events = { splits: { [ts]: { date: ts, numerator: 2, denominator: 1, splitRatio: '2:1' } } };
  assert.equal(verifyAssignmentBasisEvidence(assignment(), 'SOXL', '2026-12-01', await read()).shareMultiplier, 2);
  provider.events.splits[ts].splitRatio = '1:2';
  assert.equal((await read()).splitEvidenceComplete, false);
  provider.events = { splits: null };
  assert.equal((await read()).splitEvidenceComplete, false);
  meta.instrumentType = 'ETF';
  const expirationQuery = { ...query, mode: 'expiration-basis' };
  delete provider.events;
  assert.equal((await request(chartHistory, expirationQuery)).corporateActionEvidenceComplete, true);
  for (const events of [{ splits: null }, { dividends: { [ts]: { amount: 1 } } }, { capitalGains: [] }]) {
    provider.events = events;
    assert.equal((await request(chartHistory, expirationQuery)).corporateActionEvidenceComplete, false);
  }
  meta.currency = 'CAD';
  assert.equal((await request(prices, { tickers: 'SOXL' })).SOXL.priceObservedAt, null);
});

test('custom chart ranges reject invalid or oversized work before contacting Yahoo', async t => {
  const provider = t.mock.method(globalThis, 'fetch', async () => Response.json({
    chart: { error: null, result: [{ meta: {}, timestamp: [] }] },
  }));
  async function request(query) {
    const res = { setHeader() {}, status(code) { this.code = code; return this; }, json() {} };
    await chartHistory({ query: { ticker: 'SPY', ...query }, headers: {} }, res);
    return res.code;
  }
  assert.equal(await request({ start: '2026-01-01' }), 400);
  assert.equal(await request({ start: '2026-02-30', end: '2026-03-05' }), 400);
  assert.equal(await request({ start: '2026-01-02', end: '2026-01-01' }), 400);
  assert.equal(await request({ start: '1925-01-01', end: '2026-01-01' }), 400);
  assert.equal(await request({ timeframe: 'constructor' }), 400);
  assert.equal(provider.mock.callCount(), 0);
  assert.equal(await request({ start: '1970-01-01', end: '2026-01-01' }), 200);
  assert.equal(await request({ start: '1993-01-29', end: '2026-01-01', mode: 'expiration-basis' }), 200);
  assert.equal(await request({ timeframe: 'All' }), 200);
  assert.equal(provider.mock.callCount(), 3);
});
