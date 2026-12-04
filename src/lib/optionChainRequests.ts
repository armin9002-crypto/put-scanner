import { mapWithConcurrency } from '../../shared/concurrency.js';
import { PRICE_PROVIDER_CHUNK_SIZE, PRICE_PROVIDER_CONCURRENCY } from '../../shared/batchPriceLimits.js';
import { recordChainRequestPlan, recordObservedConcurrency } from './requestDiagnostics.ts';

export interface OptionChainRequest {
  key: string;
  ticker: string;
  expirationTimestamp: number;
}

export function canonicalOptionChainKey(ticker: string, expirationTimestamp: number): string {
  return `${ticker.trim().toUpperCase()}|${expirationTimestamp}`;
}

export function planOptionChainRequests(items: ReadonlyArray<{ ticker: string; expirationTimestamp: number }>) {
  const byKey = new Map<string, OptionChainRequest>();
  items.forEach(item => {
    const ticker = item.ticker.trim().toUpperCase();
    if (!ticker || !Number.isInteger(item.expirationTimestamp) || item.expirationTimestamp <= 0) return;
    const key = canonicalOptionChainKey(ticker, item.expirationTimestamp);
    if (!byKey.has(key)) byKey.set(key, { key, ticker, expirationTimestamp: item.expirationTimestamp });
  });
  return { requestedCount: items.length, requests: [...byKey.values()] };
}

export async function acquireOptionChains<T>(
  items: ReadonlyArray<{ ticker: string; expirationTimestamp: number }>,
  options: {
    source: string;
    fetchChain: (ticker: string, expirationTimestamp: number) => Promise<T>;
    limit?: number;
    signal?: AbortSignal;
    pendingPrices?: { result: Promise<unknown>; tickerCount: number };
  },
) {
  const plan = planOptionChainRequests(items);
  recordChainRequestPlan(plan.requestedCount, plan.requests.length, options.source);
  let maxObservedConcurrency = 0;
  const { signal, pendingPrices, limit = 3 } = options;
  // One browser price request can occupy multiple provider slots. Start only
  // the chains that fit alongside its worst-case fan-out, then release the rest.
  const reservedSlots = pendingPrices
    ? Math.min(PRICE_PROVIDER_CONCURRENCY, Math.ceil(pendingPrices.tickerCount / PRICE_PROVIDER_CHUNK_SIZE))
    : 0;
  let active = 0;
  const settled = await mapWithConcurrency(plan.requests, limit, async (request, index) => {
    if (pendingPrices && index >= limit - reservedSlots) await pendingPrices.result;
    signal?.throwIfAborted();
    active += 1;
    maxObservedConcurrency = Math.max(maxObservedConcurrency, active);
    recordObservedConcurrency('options', active, options.source);
    try {
      return await options.fetchChain(request.ticker, request.expirationTimestamp);
    } finally {
      active -= 1;
    }
  }, { signal });
  const byKey = new Map<string, T | null>();
  const failedKeys = new Set<string>();
  settled.forEach((result, index) => {
    const key = plan.requests[index].key;
    if (result.status === 'fulfilled') byKey.set(key, result.value);
    else { byKey.set(key, null); failedKeys.add(key); }
  });
  return { byKey, failedKeys, requestedCount: plan.requestedCount, uniqueCount: plan.requests.length, maxObservedConcurrency };
}
