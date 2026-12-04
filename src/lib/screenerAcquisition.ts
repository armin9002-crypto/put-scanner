import { mapWithConcurrency } from '../../shared/concurrency.js';
import {
  SCREENER_BROWSER_CONCURRENCY,
  SCREENER_CHUNKS,
  SCREENER_TICKERS,
  type ScreenerChunk,
} from '../../shared/screenerUniverse.js';
import { isHttpCachedResponse, requestMarketData, peekMarketData, revalidationTransport, type MarketDataRequestMeta, type RefreshMode } from './marketDataRequest.ts';
import { primeOptionsMarketDataCache } from './optionChainCache.ts';
import { canonicalOptionChainKey } from './optionChainRequests.ts';
import {
  beginScreenerScanDiagnostics,
  finishScreenerScanDiagnostics,
  observeScreenerClientConcurrency,
  fetchObservedMarketData,
  recordScreenerScanBatch,
} from './requestDiagnostics.ts';
import type { OptionsChainData, OptionChainSource } from './types.ts';
import { normalizeOptionChainData } from './yahooOptionAdapter.ts';
import { calculateDte } from './optionMetrics.ts';
import {
  isTrustedOptionAvailabilityObservation,
  normalizeAvailabilityTickers,
  OPTION_AVAILABILITY_CACHE_HARD_TTL_MS,
  optionAvailabilityNeedsRevalidation,
  trustedListedExpirations,
} from './optionAvailability.ts';
import { isUsEquityRegularSession } from './usMarketCalendar.ts';

const SCREENER_DATASET_VERSION = 5;
const BATCH_SOFT_TTL_MS = 5 * 60 * 1_000;
const BATCH_HARD_TTL_MS = 45 * 60 * 1_000;
const EXPIRATION_SOFT_TTL_MS = 2 * 60 * 60 * 1_000;
const EXPIRATION_HARD_TTL_MS = OPTION_AVAILABILITY_CACHE_HARD_TTL_MS;

interface BatchTickerPayload {
  ticker: string;
  expirationDates: number[];
  initialExpiration: number | null;
  initial: unknown;
  additionalChains: Record<string, unknown>;
  eligibleExpirationDates: number[];
  selectedExpirationDates: number[];
  ivVsRealizedRange: number | null;
}

export interface ScreenerBatchPayload {
  datasetVersion: number;
  chunkId: number;
  targetDate: number | null;
  fetchedAt: number;
  complete: boolean;
  tickers: Record<string, BatchTickerPayload>;
  errors: Array<{ ticker?: string; stage?: string; expiration?: number; message: string }>;
  diagnostics: {
    plannedEtfs: number;
    plannedOptionChains: number;
    uniqueChains: number;
    upstreamRequests: number;
    maxObservedConcurrency: number;
    circuitBreakerRejections: number;
    elapsedMs: number;
  };
}

interface ScreenerExpirationPayload {
  datasetVersion: number;
  fetchedAt: number;
  complete: boolean;
  expirationsByTicker: Record<string, number[]>;
  errors: Array<{ ticker?: string; message: string }>;
  refreshErrors?: Array<{ ticker?: string; message: string }>;
  retainedFromLastKnownGood?: boolean;
  retentionReason?: string | null;
  retainedExpirationsByTicker?: Record<string, { dates: number[]; fetchedAt: number }>;
  diagnostics: {
    upstreamRequests: number;
    maxObservedConcurrency: number;
    circuitBreakerRejections: number;
  };
}

export interface ScreenerExpirationAvailability {
  expirationsByTicker: Record<string, number[]>;
  complete: boolean;
  errors: Array<{ ticker?: string; message: string }>;
  fetchedAt?: number;
  retentionReason?: string | null;
  observedAtByTicker?: Record<string, number>;
  refreshErrors?: Array<{ ticker?: string; message: string }>;
  retainedFromLastKnownGood?: boolean;
}

export type ScreenerExpirationEvidence = 'present' | 'absent' | 'unknown';

/**
 * An expiration is only allowed to be called absent when the provider gave a
 * complete, ticker-specific discovery response with no matching error.
 */
export function classifyScreenerExpirationEvidence(
  availability: ScreenerExpirationAvailability,
  ticker: string,
  expirationDate: number,
): ScreenerExpirationEvidence {
  const dates = trustedListedExpirations(availability.expirationsByTicker, ticker, availability.errors);
  if (dates == null) return 'unknown';
  return dates.includes(expirationDate) ? 'present' : 'absent';
}

export interface ScreenerBatchPlan {
  chunkId: number;
  chunkTickers: readonly string[];
  selectedTickers: string[];
  targetDate: number | null;
  cacheKey: string;
  recommendationUniverse?: {
    minimumDte: number;
    maximumDte: number;
    maximumExpirations: number;
  };
}

export interface ScreenerBatchFetchResult {
  payload: ScreenerBatchPayload;
  meta: MarketDataRequestMeta;
}

export interface ScreenerCoverage {
  plannedBatches: number;
  successfulBatches: number;
  failedBatches: number;
  retainedBatches: number;
  plannedUnderlyings: number;
  analyzedUnderlyings: number;
  incompleteUnderlyings: number;
  acquiredChains: number;
  acquiredContracts: number;
}

export function emptyScreenerCoverage(): ScreenerCoverage {
  return {
    plannedBatches: 0,
    successfulBatches: 0,
    failedBatches: 0,
    retainedBatches: 0,
    plannedUnderlyings: 0,
    analyzedUnderlyings: 0,
    incompleteUnderlyings: 0,
    acquiredChains: 0,
    acquiredContracts: 0,
  };
}

export interface ScreenerScanResult {
  initialResults: Map<string, OptionsChainData>;
  chainsByKey: Map<string, OptionsChainData>;
  ivVsRealizedRangeByTicker: Map<string, number | null>;
  errors: Array<{ batchId: number; ticker?: string; message: string }>;
  plannedBatches: number;
  completedBatches: number;
  failedBatchIds: number[];
  retainedBatchIds?: number[];
  batchProvenance?: Array<{ batchId: number; source: MarketDataRequestMeta['source']; fetchedAt: number; staleFallbackUsed: boolean; httpCacheHit?: boolean; freshness?: MarketDataRequestMeta['freshness'] }>;
  incompleteTickers?: string[];
  coverage?: ScreenerCoverage;
  expirationPlansByTicker: Map<string, {
    availableExpirationDates: number[];
    eligibleExpirationDates: number[];
    selectedExpirationDates: number[];
    discoveryExpiration: number | null;
  }>;
}

export interface LatestScreenerScan {
  id: string;
  signal: AbortSignal;
  isCurrent: () => boolean;
}

export function createLatestScreenerScanGate() {
  let generation = 0;
  let controller: AbortController | null = null;
  return {
    begin(): LatestScreenerScan {
      generation += 1;
      controller?.abort();
      controller = new AbortController();
      const currentGeneration = generation;
      return {
        id: `screener-${currentGeneration}-${Date.now()}`,
        signal: controller.signal,
        isCurrent: () => currentGeneration === generation && controller?.signal.aborted === false,
      };
    },
    cancel(): void {
      generation += 1;
      controller?.abort();
      controller = null;
    },
  };
}

export function screenerTargetDate(expFilter: string): number | null {
  if (!expFilter.startsWith('date_')) return null;
  const value = Number.parseInt(expFilter.slice(5), 10);
  return Number.isInteger(value) && value > 0 ? value : null;
}

/** Stable key for the criteria that actually change the upstream Screener dataset. */
export function screenerDatasetScopeKey(selectedTickerKey: string, expFilter: string): string {
  return `${selectedTickerKey}::${screenerTargetDate(expFilter) ?? 'standard-expirations'}`;
}

export function planScreenerBatches(
  selectedTickers: readonly string[],
  expFilter: string,
  recommendationUniverse?: ScreenerBatchPlan['recommendationUniverse'],
): ScreenerBatchPlan[] {
  const selected = new Set(selectedTickers.map(ticker => ticker.trim().toUpperCase()));
  const targetDate = screenerTargetDate(expFilter);
  return (SCREENER_CHUNKS as readonly ScreenerChunk[]).flatMap(chunk => {
    const selectedInChunk = chunk.tickers.filter(ticker => selected.has(ticker));
    if (selectedInChunk.length === 0) return [];
    return [{
      chunkId: chunk.id,
      chunkTickers: chunk.tickers,
      selectedTickers: [...selectedInChunk],
      targetDate,
      cacheKey: `screener_batch_v${SCREENER_DATASET_VERSION}_${chunk.id}_${targetDate ?? (recommendationUniverse ? `representative_${recommendationUniverse.minimumDte}_${recommendationUniverse.maximumDte}_${recommendationUniverse.maximumExpirations}` : 'nearest')}`,
      recommendationUniverse,
    }];
  });
}

function isBatchPayload(value: ScreenerBatchPayload): boolean {
  return value != null
    && value.datasetVersion === SCREENER_DATASET_VERSION
    && Number.isInteger(value.chunkId)
    && Number.isFinite(value.fetchedAt)
    && typeof value.complete === 'boolean'
    && value.tickers != null
    && typeof value.tickers === 'object'
    && Array.isArray(value.errors)
    && value.diagnostics != null;
}

function isExpirationPayload(value: ScreenerExpirationPayload): boolean {
  if (!(value != null
    && value.datasetVersion === SCREENER_DATASET_VERSION
    && typeof value.complete === 'boolean'
    && value.expirationsByTicker != null
    && typeof value.expirationsByTicker === 'object'
    && Array.isArray(value.errors))) return false;
  const expected = new Set(SCREENER_TICKERS as readonly string[]);
  const received = Object.keys(value.expirationsByTicker).map(ticker => ticker.trim().toUpperCase());
  if (received.some(ticker => !expected.has(ticker))) return false;
  return !value.complete || received.length === expected.size;
}

function responseError(response: Response, fallback: string): Error & { status?: number } {
  const error = new Error(fallback) as Error & { status?: number };
  error.status = response.status;
  return error;
}

export async function fetchScreenerBatch(plan: ScreenerBatchPlan, options: { signal?: AbortSignal; forceRefresh?: boolean } = {}): Promise<ScreenerBatchFetchResult> {
  const requestOptions = {
    key: plan.cacheKey,
    softTtlMs: BATCH_SOFT_TTL_MS,
    hardTtlMs: BATCH_HARD_TTL_MS,
    schemaVersion: SCREENER_DATASET_VERSION,
    validator: isBatchPayload,
    storage: 'none' as const,
  };
  const cached = peekMarketData<ScreenerBatchPayload>(requestOptions);
  const mode: RefreshMode = options.forceRefresh || (cached && !cached.data.complete) ? 'revalidate' : 'cache-first';
  let httpCacheHit = false;
  const result = await requestMarketData<ScreenerBatchPayload>({
    ...requestOptions,
    source: 'Screener:batch',
    endpoint: 'screener-batch',
    mode,
    // A user retry must not join a cache-first transport: it needs its own
    // browser/CDN-bypassing request. Compatible retries still dedupe together.
    inFlightKey: `${plan.cacheKey}:${mode}`,
    getFetchedAt: payload => payload.fetchedAt,
    getHttpCacheHit: () => httpCacheHit,
    priority: 'bulk_manual',
    allowStaleOnError: true,
    timeoutMs: 58_000,
    signal: options.signal,
    fetcher: async signal => {
      const query = new URLSearchParams({ chunk: String(plan.chunkId), v: String(SCREENER_DATASET_VERSION) });
      if (plan.targetDate != null) query.set('date', String(plan.targetDate));
      if (plan.recommendationUniverse) {
        query.set('recommendations', '1');
        query.set('minDte', String(plan.recommendationUniverse.minimumDte));
        query.set('maxDte', String(plan.recommendationUniverse.maximumDte));
      }
      const transport = revalidationTransport(`/api/screener-batch?${query}`, mode);
      const response = await fetchObservedMarketData('screener-batch', transport.url, { ...transport, signal }, 'Screener:batch');
      if (!response.ok) throw responseError(response, `Screener batch ${plan.chunkId + 1} failed (${response.status})`);
      httpCacheHit = isHttpCachedResponse(response);
      const payload = await response.json() as ScreenerBatchPayload;
      if (Date.now() - payload?.fetchedAt > BATCH_HARD_TTL_MS) {
        throw Object.assign(new Error('The Screener batch is past its reuse limit.'), { providerFailure: false });
      }
      return payload;
    },
  });
  const meta = mode !== 'cache-first' && result.meta.httpCacheHit
    ? { ...result.meta, freshness: 'stale' as const, staleFallbackUsed: true }
    : result.meta;
  return { payload: result.data, meta };
}

function sourceFromMeta(meta: MarketDataRequestMeta): OptionChainSource {
  if (meta.staleFallbackUsed) return 'stale';
  if (meta.httpCacheHit) return 'cache';
  if (meta.source === 'network') return 'network';
  return 'cache';
}

function normalizeBatchChain(raw: unknown, ticker: string, date: number | undefined, meta: MarketDataRequestMeta, fetchedAt: number): OptionsChainData {
  return normalizeOptionChainData(raw, ticker, date, `screener:${ticker}:${date ?? 'initial'}`, sourceFromMeta(meta), null, {
    // The payload is the only durable record of when this dataset was acquired.
    // A browser/CDN response may be delivered later without becoming fresher data.
    observedAt: fetchedAt,
    cachedAt: meta.cachedAt,
    freshness: meta.freshness,
    staleFallbackUsed: meta.staleFallbackUsed,
    retentionReason: meta.staleFallbackUsed ? 'Screener batch refresh failed; prior batch evidence was retained.' : null,
  });
}

function primeOptionsChainCache(ticker: string, date: number | undefined, data: OptionsChainData): boolean {
  return primeOptionsMarketDataCache(ticker, date, data);
}

function acquiredContractCount(chainsByKey: Map<string, OptionsChainData>): number {
  const contracts = new Set<string>();
  chainsByKey.forEach((chain, chainKey) => {
    chain.puts.forEach(put => {
      const contractIdentity = put.contractSymbol ?? `strike:${put.strike}`;
      contracts.add(`${chainKey}|${contractIdentity}`);
    });
  });
  return contracts.size;
}

function chainFetchedAt(chain: OptionsChainData): number {
  const fetchedAt = chain.chainMeta?.fetchedAt;
  return typeof fetchedAt === 'number' && Number.isFinite(fetchedAt) ? fetchedAt : 0;
}

/** A late retained retry must never replace newer Screener evidence. */
function mergeNewestScreenerChains(
  previous: Map<string, OptionsChainData>,
  retried: Map<string, OptionsChainData>,
): { merged: Map<string, OptionsChainData>; acceptedRetryTickers: Set<string> } {
  const merged = new Map(previous);
  const acceptedRetryTickers = new Set<string>();
  retried.forEach((chain, key) => {
    const existing = merged.get(key);
    if (!existing || chainFetchedAt(chain) >= chainFetchedAt(existing)) {
      merged.set(key, chain);
      acceptedRetryTickers.add(chain.chainMeta?.ticker ?? key.split(':')[0]);
    }
  });
  return { merged, acceptedRetryTickers };
}

function mergeNewestBatchProvenance(
  previous: NonNullable<ScreenerScanResult['batchProvenance']>,
  retried: NonNullable<ScreenerScanResult['batchProvenance']>,
): NonNullable<ScreenerScanResult['batchProvenance']> {
  const byBatch = new Map(previous.map(item => [item.batchId, item]));
  retried.forEach(item => {
    const existing = byBatch.get(item.batchId);
    if (!existing || item.fetchedAt >= existing.fetchedAt) byBatch.set(item.batchId, item);
  });
  return [...byBatch.values()].sort((a, b) => a.batchId - b.batchId);
}

function fallbackCoverage(result: ScreenerScanResult): ScreenerCoverage {
  const incomplete = result.incompleteTickers?.length ?? Math.max(0, result.plannedBatches - result.completedBatches);
  return {
    plannedBatches: result.plannedBatches,
    successfulBatches: Math.max(0, result.completedBatches - result.failedBatchIds.length),
    failedBatches: result.failedBatchIds.length,
    retainedBatches: result.retainedBatchIds?.length ?? 0,
    plannedUnderlyings: result.initialResults.size + incomplete,
    analyzedUnderlyings: result.initialResults.size,
    incompleteUnderlyings: incomplete,
    acquiredChains: result.chainsByKey.size,
    acquiredContracts: acquiredContractCount(result.chainsByKey),
  };
}

export async function runScreenerBatchScan(options: {
  scanId: string;
  selectedTickers: readonly string[];
  expFilter: string;
  signal?: AbortSignal;
  forceRefresh?: boolean;
  recommendationUniverse?: ScreenerBatchPlan['recommendationUniverse'];
  fetchBatch?: (plan: ScreenerBatchPlan) => Promise<ScreenerBatchFetchResult>;
  onProgress?: (completedEtfs: number, totalEtfs: number) => void;
}): Promise<ScreenerScanResult> {
  const plans = planScreenerBatches(options.selectedTickers, options.expFilter, options.recommendationUniverse);
  const selected = new Set(options.selectedTickers.map(ticker => ticker.trim().toUpperCase()));
  const fetchBatch = options.fetchBatch ?? (plan => fetchScreenerBatch(plan, { signal: options.signal, forceRefresh: options.forceRefresh }));
  const initialResults = new Map<string, OptionsChainData>();
  const chainsByKey = new Map<string, OptionsChainData>();
  const ivVsRealizedRangeByTicker = new Map<string, number | null>();
  const errors: ScreenerScanResult['errors'] = [];
  let completedEtfs = 0;
  let rejectedBatchFailures = 0;
  const failedBatchIds = new Set<number>();
  const successfulBatchIds = new Set<number>();
  const retainedBatchIds = new Set<number>();
  const incompleteTickers = new Set<string>();
  const batchProvenance: ScreenerScanResult['batchProvenance'] = [];
  const expirationPlansByTicker = new Map<string, {
    availableExpirationDates: number[];
    eligibleExpirationDates: number[];
    selectedExpirationDates: number[];
    discoveryExpiration: number | null;
  }>();
  beginScreenerScanDiagnostics(options.scanId, selected.size, plans.length);

  const settled = await mapWithConcurrency(plans, SCREENER_BROWSER_CONCURRENCY, async plan => {
    try {
      if (options.signal?.aborted) throw new DOMException('Operation aborted', 'AbortError');
      const result = await fetchBatch(plan);
      return { plan, result };
    } finally {
      completedEtfs += plan.selectedTickers.length;
      options.onProgress?.(completedEtfs, selected.size);
    }
  }, {
    signal: options.signal,
    onActiveChange: active => {
      observeScreenerClientConcurrency(options.scanId, active);
    },
  });

  settled.forEach((batchResult, index) => {
    const plan = plans[index];
    if (batchResult.status === 'rejected') {
      if (batchResult.reason?.name !== 'AbortError') {
        failedBatchIds.add(plan.chunkId);
        plan.selectedTickers.forEach(ticker => incompleteTickers.add(ticker));
        rejectedBatchFailures += 1;
        errors.push({ batchId: plan.chunkId, message: batchResult.reason instanceof Error ? batchResult.reason.message : 'Screener batch failed' });
      }
      return;
    }
    const { payload, meta } = batchResult.value.result;
    const normalizedPayloadTickers = new Set(Object.keys(payload.tickers).map(ticker => ticker.trim().toUpperCase()));
    const relevantErrors = payload.errors.filter(error => error.ticker == null || selected.has(error.ticker.trim().toUpperCase()));
    const missingSelectedTickers = plan.selectedTickers.filter(ticker => !normalizedPayloadTickers.has(ticker));
    const batchIncomplete = !payload.complete || missingSelectedTickers.length > 0 || relevantErrors.length > 0 || meta.staleFallbackUsed;
    if (batchIncomplete) {
      failedBatchIds.add(plan.chunkId);
      if (meta.staleFallbackUsed) plan.selectedTickers.forEach(ticker => incompleteTickers.add(ticker));
      missingSelectedTickers.forEach(ticker => incompleteTickers.add(ticker));
      relevantErrors.forEach(error => {
        if (error.ticker) incompleteTickers.add(error.ticker.trim().toUpperCase());
      });
      if (missingSelectedTickers.length === 0 && relevantErrors.every(error => error.ticker == null)) {
        plan.selectedTickers.forEach(ticker => incompleteTickers.add(ticker));
      }
    } else {
      successfulBatchIds.add(plan.chunkId);
    }
    if (meta.staleFallbackUsed) retainedBatchIds.add(plan.chunkId);
    batchProvenance?.push({ batchId: plan.chunkId, source: meta.source, fetchedAt: meta.fetchedAt, staleFallbackUsed: meta.staleFallbackUsed, httpCacheHit: meta.httpCacheHit, freshness: meta.freshness });
    recordScreenerScanBatch(options.scanId, {
      networkCall: meta.networkCall,
      plannedOptionChains: payload.diagnostics.plannedOptionChains,
      uniqueChains: payload.diagnostics.uniqueChains,
      upstreamRequests: payload.diagnostics.upstreamRequests,
      maxServerConcurrency: payload.diagnostics.maxObservedConcurrency,
      failures: payload.errors.length,
      circuitBreakerRejections: payload.diagnostics.circuitBreakerRejections,
    });
    payload.errors.forEach(error => errors.push({ batchId: plan.chunkId, ticker: error.ticker, message: error.message }));
    function rejectChainIdentity(ticker: string) {
      failedBatchIds.add(plan.chunkId);
      successfulBatchIds.delete(plan.chunkId);
      incompleteTickers.add(ticker);
      errors.push({ batchId: plan.chunkId, ticker, message: 'Could not verify the returned option chain identity.' });
    }
    Object.values(payload.tickers).forEach(tickerPayload => {
      const ticker = tickerPayload.ticker.trim().toUpperCase();
      if (!selected.has(ticker)) return;
      const initial = normalizeBatchChain(tickerPayload.initial, ticker, undefined, meta, payload.fetchedAt);
      if ((!initial.puts.length && !initial.chainMeta?.providerConfirmedEmpty)
        || initial.chainMeta?.returnedExpiration !== tickerPayload.initialExpiration) {
        rejectChainIdentity(ticker);
        return;
      }
      initialResults.set(ticker, initial);
      primeOptionsChainCache(ticker, undefined, initial);
      const selectedExpirations = Array.isArray(tickerPayload.selectedExpirationDates)
        ? tickerPayload.selectedExpirationDates.filter(date => Number.isInteger(date) && date > 0)
        : initial.expirations.slice(0, 2).map(expiration => expiration.date);
      const eligibleExpirations = Array.isArray(tickerPayload.eligibleExpirationDates)
        ? tickerPayload.eligibleExpirationDates.filter(date => Number.isInteger(date) && date > 0)
        : selectedExpirations;
      expirationPlansByTicker.set(ticker, {
        availableExpirationDates: initial.expirations.map(expiration => expiration.date),
        eligibleExpirationDates: eligibleExpirations,
        selectedExpirationDates: selectedExpirations,
        discoveryExpiration: tickerPayload.initialExpiration,
      });
      if (tickerPayload.initialExpiration != null && selectedExpirations.includes(tickerPayload.initialExpiration)) {
        chainsByKey.set(canonicalOptionChainKey(ticker, tickerPayload.initialExpiration), initial);
        primeOptionsChainCache(ticker, tickerPayload.initialExpiration, initial);
      }
      Object.entries(tickerPayload.additionalChains).forEach(([rawDate, rawChain]) => {
        const date = Number(rawDate);
        if (!Number.isInteger(date) || date <= 0) return;
        const chain = normalizeBatchChain(rawChain, ticker, date, meta, payload.fetchedAt);
        if (!chain.puts.length || chain.chainMeta?.expirationEvidence !== 'match') {
          rejectChainIdentity(ticker);
          return;
        }
        chainsByKey.set(canonicalOptionChainKey(ticker, date), chain);
        primeOptionsChainCache(ticker, date, chain);
      });
      ivVsRealizedRangeByTicker.set(ticker, Number.isFinite(tickerPayload.ivVsRealizedRange) ? tickerPayload.ivVsRealizedRange : null);
    });
  });
  finishScreenerScanDiagnostics(options.scanId, rejectedBatchFailures);

  return {
    initialResults,
    chainsByKey,
    ivVsRealizedRangeByTicker,
    errors,
    plannedBatches: plans.length,
    completedBatches: settled.filter(result => result.status === 'fulfilled').length,
    failedBatchIds: [...failedBatchIds].sort((a, b) => a - b),
    retainedBatchIds: [...retainedBatchIds].sort((a, b) => a - b),
    batchProvenance,
    incompleteTickers: [...incompleteTickers].sort(),
    coverage: {
      plannedBatches: plans.length,
      successfulBatches: successfulBatchIds.size,
      failedBatches: failedBatchIds.size,
      retainedBatches: retainedBatchIds.size,
      plannedUnderlyings: selected.size,
      analyzedUnderlyings: initialResults.size,
      incompleteUnderlyings: incompleteTickers.size,
      acquiredChains: chainsByKey.size,
      acquiredContracts: acquiredContractCount(chainsByKey),
    },
    expirationPlansByTicker,
  };
}

export async function retryFailedScreenerBatches(options: {
  scanId: string;
  selectedTickers: readonly string[];
  expFilter: string;
  failedBatchIds: readonly number[];
  previous: ScreenerScanResult;
  signal?: AbortSignal;
  fetchBatch?: (plan: ScreenerBatchPlan) => Promise<ScreenerBatchFetchResult>;
  onProgress?: (completedEtfs: number, totalEtfs: number) => void;
}): Promise<ScreenerScanResult> {
  const failed = new Set(options.failedBatchIds);
  const retryTickers = planScreenerBatches(options.selectedTickers, options.expFilter)
    .filter(plan => failed.has(plan.chunkId))
    .flatMap(plan => plan.selectedTickers);
  if (retryTickers.length === 0) return options.previous;
  const retried = await runScreenerBatchScan({
    scanId: options.scanId,
    selectedTickers: retryTickers,
    expFilter: options.expFilter,
    signal: options.signal,
    forceRefresh: true,
    recommendationUniverse: undefined,
    fetchBatch: options.fetchBatch,
    onProgress: options.onProgress,
  });
  const previousCoverage = options.previous.coverage ?? fallbackCoverage(options.previous);
  const initialMerge = mergeNewestScreenerChains(options.previous.initialResults, retried.initialResults);
  const chainMerge = mergeNewestScreenerChains(options.previous.chainsByKey, retried.chainsByKey);
  const mergedInitialResults = initialMerge.merged;
  const mergedChainsByKey = chainMerge.merged;
  const acceptedRetryTickers = new Set([...initialMerge.acceptedRetryTickers, ...chainMerge.acceptedRetryTickers]);
  const incompleteTickers = new Set(options.previous.incompleteTickers ?? []);
  retryTickers.forEach(ticker => incompleteTickers.delete(ticker));
  (retried.incompleteTickers ?? []).forEach(ticker => incompleteTickers.add(ticker));
  return {
    initialResults: mergedInitialResults,
    chainsByKey: mergedChainsByKey,
    ivVsRealizedRangeByTicker: new Map([
      ...options.previous.ivVsRealizedRangeByTicker,
      ...[...retried.ivVsRealizedRangeByTicker].filter(([ticker]) => acceptedRetryTickers.has(ticker)),
    ]),
    errors: [...options.previous.errors.filter(error => !failed.has(error.batchId)), ...retried.errors],
    plannedBatches: options.previous.plannedBatches,
    completedBatches: Math.max(0, options.previous.plannedBatches - retried.failedBatchIds.length),
    failedBatchIds: retried.failedBatchIds,
    retainedBatchIds: retried.retainedBatchIds,
    batchProvenance: mergeNewestBatchProvenance(options.previous.batchProvenance ?? [], retried.batchProvenance ?? []),
    incompleteTickers: [...incompleteTickers].sort(),
    coverage: {
      plannedBatches: previousCoverage.plannedBatches,
      successfulBatches: previousCoverage.successfulBatches + (retried.coverage?.successfulBatches ?? 0),
      failedBatches: retried.failedBatchIds.length,
      retainedBatches: retried.retainedBatchIds?.length ?? 0,
      plannedUnderlyings: previousCoverage.plannedUnderlyings,
      analyzedUnderlyings: mergedInitialResults.size,
      incompleteUnderlyings: incompleteTickers.size,
      acquiredChains: mergedChainsByKey.size,
      acquiredContracts: acquiredContractCount(mergedChainsByKey),
    },
    expirationPlansByTicker: new Map([
      ...options.previous.expirationPlansByTicker,
      ...[...retried.expirationPlansByTicker].filter(([ticker]) => acceptedRetryTickers.has(ticker)),
    ]),
  };
}

async function fetchScreenerExpirationPayload(options: { signal?: AbortSignal; nowMs?: number } = {}): Promise<ScreenerExpirationPayload & { staleFallbackUsed: boolean }> {
  const key = `screener_expirations_v${SCREENER_DATASET_VERSION}`;
  const cacheOptions = {
    key,
    softTtlMs: EXPIRATION_SOFT_TTL_MS,
    hardTtlMs: EXPIRATION_HARD_TTL_MS,
    schemaVersion: SCREENER_DATASET_VERSION,
    storage: 'local' as const,
    validator: isExpirationPayload,
  };
  const cached = peekMarketData<ScreenerExpirationPayload>(cacheOptions);
  const nowMs = options.nowMs ?? Date.now();
  const sessionRevalidationDue = optionAvailabilityNeedsRevalidation(cached?.data.fetchedAt, nowMs);
  const bypassHttpCache = isUsEquityRegularSession(nowMs) && sessionRevalidationDue;
  const result = await requestMarketData<ScreenerExpirationPayload>({
    ...cacheOptions,
    source: 'Screener:expirations',
    endpoint: 'screener-expirations',
    // Structural availability is quiet overnight/weekend; revalidate only when a new
    // regular session is open. The generic cache still provides bounded persistence.
    mode: sessionRevalidationDue ? 'revalidate' : 'cache-first',
    signal: options.signal,
    priority: 'background_reuse',
    allowStaleOnError: true,
    timeoutMs: 45_000,
    fetcher: async signal => {
      const query = new URLSearchParams({ v: String(SCREENER_DATASET_VERSION) });
      if (bypassHttpCache) {
        query.set('fresh', '1');
        query.set('_', String(Date.now()));
      }
      const response = await fetchObservedMarketData('screener-expirations', `/api/screener-expirations?${query}`, {
        ...(bypassHttpCache ? { cache: 'no-store' as RequestCache } : {}),
        signal,
      }, 'Screener:expirations');
      if (!response.ok) throw responseError(response, `Screener expirations failed (${response.status})`);
      const payload = await response.json() as ScreenerExpirationPayload;
      return retainScreenerExpirationEvidence(payload, cached?.data);
    },
  });
  return { ...result.data, staleFallbackUsed: result.meta.staleFallbackUsed };
}

export async function fetchScreenerExpirationAvailability(options: { signal?: AbortSignal; nowMs?: number } = {}): Promise<ScreenerExpirationAvailability> {
  const payload = await fetchScreenerExpirationPayload(options);
  return normalizeScreenerExpirationAvailability(payload, payload.staleFallbackUsed, options.nowMs ?? Date.now());
}

/** Keep provider observation time authoritative even when an HTTP cache returns an older payload. */
export function normalizeScreenerExpirationAvailability(
  payload: ScreenerExpirationAvailability & { fetchedAt: number; retainedExpirationsByTicker?: Record<string, { dates: number[]; fetchedAt: number }> },
  staleFallbackUsed = false,
  nowMs = Date.now(),
): ScreenerExpirationAvailability {
  payload = { ...payload, expirationsByTicker: normalizeAvailabilityTickers(payload.expirationsByTicker) };
  const expired = !isTrustedOptionAvailabilityObservation(payload.fetchedAt, nowMs);
  const expirationsByTicker = Object.fromEntries(Object.entries(payload.expirationsByTicker).filter(([ticker, values]) => {
    if (expired || trustedListedExpirations(payload.expirationsByTicker, ticker, payload.errors) == null) return false;
    // A failed refresh may retain positive evidence, never stale authoritative negatives.
    return !staleFallbackUsed || values.some(value => (calculateDte(value, nowMs) ?? -1) > 0);
  }).map(([ticker, values]) => [
    ticker.trim().toUpperCase(),
    [...new Set(values.filter(value => Number.isInteger(value) && value > 0 && (calculateDte(value, nowMs) ?? -1) > 0))].sort((a, b) => a - b),
  ]));
  const observedAtByTicker = Object.fromEntries(Object.keys(expirationsByTicker).map(ticker => [ticker, payload.fetchedAt]));
  const retainedTickers = new Set<string>();
  for (const [ticker, evidence] of Object.entries(payload.retainedExpirationsByTicker ?? {})) {
    // A current authoritative response, including [], always supersedes retention.
    if (Object.prototype.hasOwnProperty.call(expirationsByTicker, ticker) || !Number.isFinite(evidence.fetchedAt)
      || !isTrustedOptionAvailabilityObservation(evidence.fetchedAt, nowMs)) continue;
    const dates = trustedListedExpirations({ [ticker]: evidence.dates }, ticker)?.filter(date => (calculateDte(date, nowMs) ?? -1) > 0);
    if (!dates?.length) continue;
    expirationsByTicker[ticker] = dates;
    observedAtByTicker[ticker] = evidence.fetchedAt;
    retainedTickers.add(ticker);
  }
  return {
    expirationsByTicker,
    complete: payload.complete && !staleFallbackUsed && !expired,
    // Acquisition failures remain available separately; retained positives have their own trusted observation.
    errors: payload.errors.filter(error => error.ticker == null ? retainedTickers.size === 0 : !retainedTickers.has(error.ticker.trim().toUpperCase())),
    refreshErrors: payload.refreshErrors ?? payload.errors,
    observedAtByTicker,
    fetchedAt: payload.fetchedAt,
    retainedFromLastKnownGood: payload.retainedFromLastKnownGood === true,
    retentionReason: payload.retentionReason ?? (expired ? 'Expiration availability evidence exceeded the market-session retention bound.'
      : staleFallbackUsed || retainedTickers.size > 0 ? 'Availability refresh failed; recent confirmed expirations retained.' : null),
  };
}

/** Extend only the existing bounded session dataset, preserving each original observation time. */
export function retainScreenerExpirationEvidence(
  current: ScreenerExpirationPayload,
  previous?: ScreenerExpirationPayload,
  nowMs = Date.now(),
): ScreenerExpirationPayload {
  current = { ...current, expirationsByTicker: normalizeAvailabilityTickers(current.expirationsByTicker) };
  if (!previous || current.complete) return current;
  const prior = normalizeScreenerExpirationAvailability(previous, true, nowMs);
  const retainedExpirationsByTicker: NonNullable<ScreenerExpirationPayload['retainedExpirationsByTicker']> = {};
  for (const [ticker, dates] of Object.entries(prior.expirationsByTicker)) {
    if (trustedListedExpirations(current.expirationsByTicker, ticker, current.errors) != null || dates.length === 0) continue;
    retainedExpirationsByTicker[ticker] = { dates, fetchedAt: prior.observedAtByTicker![ticker] };
  }
  return { ...current, retainedExpirationsByTicker };
}

export async function fetchScreenerExpirations(options: { signal?: AbortSignal } = {}): Promise<Array<{ date: number; dte: number }>> {
  const availability = await fetchScreenerExpirationAvailability(options);
  const dates = new Set<number>();
  Object.values(availability.expirationsByTicker).forEach(values => values.forEach(value => {
    if (Number.isInteger(value) && value > 0) dates.add(value);
  }));
  return [...dates]
    .sort((a, b) => a - b)
    .map(date => ({ date, dte: calculateDte(date) }))
    .filter((expiration): expiration is { date: number; dte: number } => expiration.dte != null && expiration.dte >= 0);
}
