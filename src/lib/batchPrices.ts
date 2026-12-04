import type { BatchPriceData } from './cache';
import {
  isAbortError, isHttpCachedResponse, marketResponseFetchedAt, peekMarketData, primeMarketDataCache,
  requestMarketData, revalidationTransport, type DataFreshness, type MarketDataRequestMeta, type RefreshMode,
} from './marketDataRequest.ts';
import { normalizeMarketTimestamp } from './marketTimestamp.ts';
import { fetchObservedMarketData, recordRequestDiagnostic } from './requestDiagnostics.ts';
import { sameYahooInstrument } from '../../shared/yahooOptionIdentity.js';
import { MAX_PRICE_BATCH_TICKERS } from '../../shared/batchPriceLimits.js';

const SOFT_TTL = 3 * 60_000;
const HARD_TTL = 45 * 60_000;
// One browser request still covers the cold scanner universe. The server
// acquires up to 20 symbols per upstream call with a concurrency limit of three.
const CACHE_KEY = 'price_cache_ticker_v1';
const SOURCE = 'fetchBatchPrices';
type Price = BatchPriceData[string];

interface PriceObservation {
  quote: Price;
  requestOrder: number;
  httpCacheHit: boolean;
}

interface BatchAcquisition {
  prices: BatchPriceData;
  fetchedAt: number;
  httpCacheHit: boolean;
  requestOrder: number;
}

export interface BatchPriceEvidence {
  freshness: DataFreshness;
  source: MarketDataRequestMeta['source'] | 'http-cache' | 'unavailable';
  fetchedAt: number | null;
  observedAt: number | null;
  cachedAt: number | null;
  retained: boolean;
}

export interface BatchPriceRequestResult {
  data: BatchPriceData;
  byTicker: Record<string, BatchPriceEvidence>;
  missingTickers: string[];
  retainedTickers: string[];
  freshness: DataFreshness;
  staleFallbackUsed: boolean;
  fetchedAt: number;
  cacheSource: MarketDataRequestMeta['source'] | 'http-cache';
}

let lastRequestOrder = 0;

function usableQuote(quote: Price | undefined, ticker: string): quote is Price {
  return quote != null && typeof quote.price === 'number' && Number.isFinite(quote.price) && quote.price > 0
    && (quote.providerSymbol == null || sameYahooInstrument(quote.providerSymbol, ticker))
    && 'fiveDay' in quote && 'oneMonth' in quote && 'threeMonth' in quote;
}

function cacheOptions(ticker: string) {
  return {
    key: `${CACHE_KEY}:${ticker}`, softTtlMs: SOFT_TTL, hardTtlMs: HARD_TTL, schemaVersion: 1,
    validator: (data: PriceObservation) => usableQuote(data?.quote, ticker) && Number.isFinite(data.requestOrder),
  };
}

export async function fetchBatchPrices(tickers: string[], options: { mode?: RefreshMode; signal?: AbortSignal } = {}): Promise<BatchPriceData> {
  return (await fetchBatchPricesResult(tickers, options)).data;
}

function quoteTime(quote: Price) {
  return normalizeMarketTimestamp(quote.priceObservedAt ?? quote.providerMarketTime);
}

function acquirePrices(tickers: string[], mode: RefreshMode, signal?: AbortSignal) {
  const key = `${CACHE_KEY}:request:${[...tickers].sort().join(',')}`;
  return requestMarketData<BatchAcquisition>({
    key, inFlightKey: `${key}:${mode}`, mode, signal, source: SOURCE, endpoint: 'prices',
    softTtlMs: SOFT_TTL, hardTtlMs: HARD_TTL, schemaVersion: 1, cacheResult: false,
    getFetchedAt: acquisition => acquisition.fetchedAt,
    getHttpCacheHit: acquisition => acquisition.httpCacheHit,
    validator: acquisition => acquisition.prices != null && typeof acquisition.prices === 'object' && !Array.isArray(acquisition.prices),
    fetcher: async signal => {
      const requestOrder = lastRequestOrder = Math.max(Date.now(), lastRequestOrder + 1);
      const transport = revalidationTransport(`/api/prices?tickers=${encodeURIComponent(tickers.join(','))}&v=1`, mode);
      const response = await fetchObservedMarketData('prices', transport.url, { signal, cache: transport.cache }, SOURCE);
      if (!response.ok) throw Object.assign(new Error('Failed to fetch batch prices'), { status: response.status });
      const prices = await response.json() as BatchPriceData;
      return {
        prices, requestOrder, fetchedAt: marketResponseFetchedAt(response) ?? requestOrder,
        httpCacheHit: isHttpCachedResponse(response),
      };
    },
  });
}

function saveNewerQuote(ticker: string, acquisition: BatchAcquisition): boolean {
  const quote = acquisition.prices[ticker];
  if (!usableQuote(quote, ticker)) return false;
  const fetchedAt = normalizeMarketTimestamp(quote.acquiredAt) ?? acquisition.fetchedAt;
  if (Date.now() - fetchedAt > HARD_TTL) return false;
  const key = cacheOptions(ticker);
  const previous = peekMarketData(key);
  if (previous && previous.meta.freshness !== 'expired') {
    const previousTime = quoteTime(previous.data.quote);
    const nextTime = quoteTime(quote);
    if (previousTime != null && (nextTime == null || nextTime < previousTime)) return false;
    // An as-traded assignment mark and a dated chart fallback are different
    // evidence. Retain the stronger quote when a refresh loses its basis metadata.
    if (previous.data.quote.priceObservedAt != null && quote.priceObservedAt == null) return false;
    if (fetchedAt < previous.meta.fetchedAt || acquisition.requestOrder < previous.data.requestOrder) return false;
    if (acquisition.requestOrder === previous.data.requestOrder || (acquisition.httpCacheHit && fetchedAt === previous.meta.fetchedAt)) return true;
  }
  return primeMarketDataCache(key, { quote, requestOrder: acquisition.requestOrder, httpCacheHit: acquisition.httpCacheHit }, fetchedAt);
}

export async function fetchBatchPricesResult(tickers: string[], options: { mode?: RefreshMode; signal?: AbortSignal } = {}): Promise<BatchPriceRequestResult> {
  const { mode = 'cache-first', signal } = options;
  signal?.throwIfAborted();
  const normalized = [...new Set(tickers.map(ticker => ticker.trim().toUpperCase()).filter(Boolean))];
  const initial = new Map(normalized.map(ticker => [ticker, peekMarketData(cacheOptions(ticker))]));
  const needed = normalized.filter(ticker => /^[A-Z0-9.^-]{1,12}$/.test(ticker) && (
    mode !== 'cache-first' || (initial.get(ticker)?.meta.freshness ?? 'expired') === 'expired'
  ));
  const acquired = new Map<string, BatchAcquisition>();
  for (let index = 0; index < needed.length; index += MAX_PRICE_BATCH_TICKERS) {
    const batch = needed.slice(index, index + MAX_PRICE_BATCH_TICKERS);
    try {
      const { data } = await acquirePrices(batch, mode, signal);
      signal?.throwIfAborted();
      for (const ticker of batch) if (saveNewerQuote(ticker, data)) acquired.set(ticker, data);
    } catch (error) {
      if (signal?.aborted || isAbortError(error)) throw error;
      // Look up eligible retained rows after acquisition, including concurrent work.
    }
  }
  const attempted = new Set(needed);
  const data: BatchPriceData = {};
  const byTicker: Record<string, BatchPriceEvidence> = {};
  const missingTickers: string[] = [];
  const retainedTickers: string[] = [];
  for (const ticker of normalized) {
    const cached = peekMarketData(cacheOptions(ticker));
    const response = acquired.get(ticker);
    if (!cached || cached.meta.freshness === 'expired') {
      missingTickers.push(ticker);
      byTicker[ticker] = { source: 'unavailable', freshness: 'expired', fetchedAt: null, observedAt: null, cachedAt: null, retained: false };
      continue;
    }
    const retained = attempted.has(ticker) && (!response || (mode !== 'cache-first' && response.httpCacheHit));
    const firstRead = initial.get(ticker);
    const localSource = firstRead?.data === cached.data ? firstRead.meta.source : cached.meta.source;
    const source = retained ? 'stale-fallback' : response && !response.httpCacheHit ? 'network'
      : cached.data.httpCacheHit ? 'http-cache' : localSource;
    if (retained) retainedTickers.push(ticker);
    data[ticker] = cached.data.quote;
    byTicker[ticker] = {
      source, freshness: retained ? 'stale' : cached.meta.freshness, retained,
      fetchedAt: cached.meta.fetchedAt, observedAt: quoteTime(cached.data.quote), cachedAt: cached.meta.cachedAt ?? null,
    };
  }
  const coverage = Object.values(byTicker);
  const available = coverage.filter(evidence => evidence.freshness !== 'expired');
  if (!needed.length && available.length) {
    recordRequestDiagnostic('prices', 'attempted', SOURCE);
    recordRequestDiagnostic('prices', available.some(evidence => evidence.source === 'persistent') ? 'persistentHit' : 'memoryHit', SOURCE);
  }
  if (retainedTickers.length) recordRequestDiagnostic('prices', 'staleFallback', SOURCE);
  return {
    data, byTicker, missingTickers, retainedTickers,
    freshness: !available.length ? 'expired' : coverage.some(evidence => evidence.freshness !== 'fresh') ? 'stale' : 'fresh',
    staleFallbackUsed: retainedTickers.length > 0,
    fetchedAt: available.length ? Math.min(...available.map(evidence => evidence.fetchedAt!)) : 0,
    cacheSource: retainedTickers.length ? 'stale-fallback'
      : available.some(evidence => evidence.source === 'network') ? 'network'
      : available.some(evidence => evidence.source === 'http-cache') ? 'http-cache'
      : available.some(evidence => evidence.source === 'persistent') ? 'persistent' : 'memory',
  };
}
