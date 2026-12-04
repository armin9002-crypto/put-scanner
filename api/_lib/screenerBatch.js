import { mapWithConcurrency } from '../../shared/concurrency.js';
import {
  SCREENER_CHUNKS,
  SCREENER_TICKERS,
  SCREENER_SERVER_CONCURRENCY,
} from '../../shared/screenerUniverse.js';
import { calendarDateIso, calendarDaysBetween, usMarketDateIso } from '../../shared/marketDate.js';
import { fetchYahooVolatilityContext } from './ivRank.js';
import { fetchYahooOptions, inspectYahooOptionData, normalizeTimestampSeconds } from './yahoo.js';

export const SCREENER_BATCH_VERSION = 5;
export const SCREENER_BATCH_TIMEOUT_MS = 6_000;
export const SCREENER_BATCH_MAX_BYTES = 1_100_000;

function compactContract(contract) {
  return {
    contractSymbol: contract?.contractSymbol ?? null,
    contractSize: contract?.contractSize,
    currency: contract?.currency,
    expiration: contract?.expiration,
    nonStandard: contract?.nonStandard,
    strike: contract?.strike ?? null,
    lastPrice: contract?.lastPrice ?? null,
    lastTradeDate: contract?.lastTradeDate ?? null,
    bid: contract?.bid ?? null,
    ask: contract?.ask ?? null,
    delta: contract?.delta ?? null,
    gamma: contract?.gamma ?? null,
    theta: contract?.theta ?? null,
    vega: contract?.vega ?? null,
    greeks: contract?.greeks,
    impliedVolatility: contract?.impliedVolatility ?? null,
    volume: contract?.volume ?? null,
    openInterest: contract?.openInterest ?? null,
  };
}

export function compactYahooOptionData(data) {
  const result = data?.optionChain?.result?.[0];
  if (!result) return { optionChain: { result: [] } };
  const chain = result.options?.[0];
  return {
    optionChain: {
      result: [{
        underlyingSymbol: result.underlyingSymbol,
        quote: { symbol: result.quote?.symbol, quoteType: result.quote?.quoteType, currency: result.quote?.currency, regularMarketPrice: result.quote?.regularMarketPrice ?? null },
        expirationDates: result.expirationDates,
        options: chain ? [{
          expirationDate: chain.expirationDate ?? null,
          puts: Array.isArray(chain.puts) ? chain.puts.map(compactContract) : [],
          calls: Array.isArray(chain.calls) && chain.calls.length === 0 ? [] : undefined,
        }] : result.options,
      }],
    },
  };
}

function optionMetadata(data) {
  const result = data?.optionChain?.result?.[0];
  const expirationDates = [...new Set((result?.expirationDates ?? []).map(normalizeTimestampSeconds).filter(value => value != null))].sort((a, b) => a - b);
  const returnedExpiration = normalizeTimestampSeconds(result?.options?.[0]?.expirationDate) ?? expirationDates[0] ?? null;
  return { expirationDates, returnedExpiration };
}

function errorMessage(error) {
  return error instanceof Error ? error.message : 'Yahoo acquisition failed';
}

/** Selects at most three representative contracts tenors without crawling every chain. */
export function planRepresentativeExpirations(expirationDates, options = {}) {
  const marketDate = usMarketDateIso(options.nowMs ?? Date.now());
  const minimumDte = Number.isInteger(options.minimumDte) ? Math.max(0, options.minimumDte) : 0;
  const maximumDte = Number.isInteger(options.maximumDte) ? Math.max(minimumDte, options.maximumDte) : 365;
  const maximumCount = Math.max(1, Math.min(3, Number.isInteger(options.maximumCount) ? options.maximumCount : 3));
  const eligible = [...new Set(expirationDates)]
    .filter(date => Number.isInteger(date) && date > 0)
    .sort((left, right) => left - right)
    .filter(date => {
      const dte = calendarDaysBetween(marketDate, calendarDateIso(date));
      return dte != null && dte >= minimumDte && dte <= maximumDte;
    });
  if (eligible.length <= maximumCount) return { eligible, selected: eligible };
  const indexes = maximumCount === 1
    ? [0]
    : maximumCount === 2
      ? [0, eligible.length - 1]
      : [0, Math.floor((eligible.length - 1) / 2), eligible.length - 1];
  return { eligible, selected: [...new Set(indexes.map(index => eligible[index]))] };
}

export async function buildScreenerBatch(options = {}) {
  const chunk = SCREENER_CHUNKS.find(candidate => candidate.id === options.chunkId);
  if (!chunk) throw new RangeError('Invalid Screener chunk');
  const concurrency = options.concurrency ?? SCREENER_SERVER_CONCURRENCY;
  const fetchOptions = options.fetchOptions ?? ((ticker, date, requestOptions) => fetchYahooOptions(ticker, date, requestOptions));
  const fetchVolatilityContext = options.fetchVolatilityContext ?? options.fetchIvRank ?? ((ticker, requestOptions) => fetchYahooVolatilityContext(ticker, requestOptions));
  let upstreamRequests = 0;
  let maxObservedConcurrency = 0;
  let circuitBreakerRejections = 0;
  const onAttempt = () => { upstreamRequests += 1; };
  const errors = [];
  const tickerResults = {};
  const initialRaw = new Map();
  const startedAt = Date.now();
  const observe = active => { maxObservedConcurrency = Math.max(maxObservedConcurrency, active); };

  const initial = await mapWithConcurrency(chunk.tickers, concurrency, async ticker => {
    const data = await fetchOptions(ticker, null, { timeoutMs: SCREENER_BATCH_TIMEOUT_MS, onAttempt, signal: options.signal });
    const inspection = inspectYahooOptionData(data, ticker);
    if (inspection.status !== 'optionable' && inspection.status !== 'no_options') throw new Error(`Yahoo returned an incomplete option chain for ${ticker}`);
    return { ticker, data, status: inspection.status };
  }, { signal: options.signal, onActiveChange: observe });

  initial.forEach((result, index) => {
    const ticker = chunk.tickers[index];
    if (result.status === 'rejected') {
      if (result.reason?.code === 'YAHOO_CIRCUIT_OPEN') circuitBreakerRejections += 1;
      errors.push({ ticker, stage: 'initial', message: errorMessage(result.reason) });
      return;
    }
    const data = result.value.data;
    const status = result.value.status;
    const metadata = optionMetadata(data);
    initialRaw.set(ticker, data);
    tickerResults[ticker] = {
      ticker,
      expirationDates: metadata.expirationDates,
      initialExpiration: metadata.returnedExpiration,
      initial: compactYahooOptionData(data),
      additionalChains: {},
      eligibleExpirationDates: [],
      selectedExpirationDates: [],
      ivVsRealizedRange: null,
      availability: status,
    };
  });

  const phaseTwoTasks = [];
  for (const [ticker, data] of initialRaw) {
    const metadata = optionMetadata(data);
    if (tickerResults[ticker].availability === 'no_options') continue;
    phaseTwoTasks.push({ kind: 'volatility-context', ticker, data });
    const representativePlan = options.representativeExpirationPlan
      ? planRepresentativeExpirations(metadata.expirationDates, {
        minimumDte: options.minimumDte,
        maximumDte: options.maximumDte,
        maximumCount: options.maximumExpirations,
        nowMs: options.nowMs,
      })
      : null;
    const targets = options.targetDate != null
      ? (metadata.expirationDates.includes(options.targetDate) ? [options.targetDate] : [])
      : representativePlan?.selected ?? metadata.expirationDates.slice(0, 2);
    tickerResults[ticker].eligibleExpirationDates = representativePlan?.eligible ?? targets;
    tickerResults[ticker].selectedExpirationDates = targets;
    [...new Set(targets)].filter(date => date !== metadata.returnedExpiration).forEach(date => {
      phaseTwoTasks.push({ kind: 'chain', ticker, date });
    });
  }

  const phaseTwo = await mapWithConcurrency(phaseTwoTasks, concurrency, async task => {
    if (task.kind === 'volatility-context') {
      return { ...task, value: await fetchVolatilityContext(task.ticker, { optionData: task.data, timeoutMs: SCREENER_BATCH_TIMEOUT_MS, onAttempt, signal: options.signal }) };
    }
    const value = await fetchOptions(task.ticker, task.date, { timeoutMs: SCREENER_BATCH_TIMEOUT_MS, onAttempt, signal: options.signal });
    if (inspectYahooOptionData(value, task.ticker, task.date).status !== 'optionable') throw new Error(`Yahoo returned an incomplete option chain for ${task.ticker}`);
    return { ...task, value };
  }, { signal: options.signal, onActiveChange: observe });

  phaseTwo.forEach((result, index) => {
    const task = phaseTwoTasks[index];
    if (result.status === 'rejected') {
      if (result.reason?.code === 'YAHOO_CIRCUIT_OPEN') circuitBreakerRejections += 1;
      errors.push({ ticker: task.ticker, stage: task.kind, expiration: task.date, message: errorMessage(result.reason) });
      return;
    }
    if (task.kind === 'volatility-context') tickerResults[task.ticker].ivVsRealizedRange = Number.isFinite(result.value.value?.rangePosition) ? result.value.value.rangePosition : null;
    else tickerResults[task.ticker].additionalChains[String(task.date)] = compactYahooOptionData(result.value.value);
  });

  const plannedOptionChains = initialRaw.size + phaseTwoTasks.filter(task => task.kind === 'chain').length;
  return {
    datasetVersion: SCREENER_BATCH_VERSION,
    chunkId: chunk.id,
    targetDate: options.targetDate ?? null,
    fetchedAt: Date.now(),
    complete: errors.length === 0,
    tickers: tickerResults,
    errors,
    diagnostics: {
      plannedEtfs: chunk.tickers.length,
      plannedOptionChains,
      uniqueChains: plannedOptionChains,
      upstreamRequests,
      maxObservedConcurrency,
      circuitBreakerRejections,
      elapsedMs: Date.now() - startedAt,
    },
  };
}

export async function buildScreenerExpirationDataset(options = {}) {
  const fetchOptions = options.fetchOptions ?? ((ticker, requestOptions) => fetchYahooOptions(ticker, null, requestOptions));
  let upstreamRequests = 0;
  let maxObservedConcurrency = 0;
  let circuitBreakerRejections = 0;
  const onAttempt = () => { upstreamRequests += 1; };
  const settled = await mapWithConcurrency(SCREENER_TICKERS, options.concurrency ?? SCREENER_SERVER_CONCURRENCY, async ticker => {
    const data = await fetchOptions(ticker, { timeoutMs: SCREENER_BATCH_TIMEOUT_MS, onAttempt, signal: options.signal });
    const inspection = inspectYahooOptionData(data, ticker);
    if (inspection.status !== 'optionable' && inspection.status !== 'no_options') throw new Error(`Yahoo returned incomplete expiration metadata for ${ticker}`);
    const expirations = [...new Set([...inspection.expirationDates, ...(inspection.returnedExpiration == null ? [] : [inspection.returnedExpiration])])].sort((a, b) => a - b);
    if (inspection.status === 'optionable' && expirations.length === 0) throw new Error(`Yahoo returned incomplete expiration metadata for ${ticker}`);
    return { ticker, expirations, status: inspection.status };
  }, {
    signal: options.signal,
    onActiveChange: active => { maxObservedConcurrency = Math.max(maxObservedConcurrency, active); },
  });
  const expirationsByTicker = {};
  const errors = [];
  settled.forEach((result, index) => {
    const ticker = SCREENER_TICKERS[index];
    if (result.status === 'fulfilled') expirationsByTicker[ticker] = result.value.status === 'no_options' ? [] : result.value.expirations;
    else {
      if (result.reason?.code === 'YAHOO_CIRCUIT_OPEN') circuitBreakerRejections += 1;
      errors.push({ ticker, message: errorMessage(result.reason) });
    }
  });
  return {
    datasetVersion: SCREENER_BATCH_VERSION,
    fetchedAt: Date.now(),
    complete: errors.length === 0,
    expirationsByTicker,
    errors,
    diagnostics: { upstreamRequests, maxObservedConcurrency, circuitBreakerRejections },
  };
}

export function responseBytes(value) {
  return Buffer.byteLength(JSON.stringify(value), 'utf8');
}
