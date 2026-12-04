import { requestMarketData, type MarketDataRequestResult } from './marketDataRequest.ts';
import type { RequestEndpoint } from './requestDiagnostics';

export function makeCacheKey(parts: Array<string | number | null | undefined>): string {
  return parts.map(part => String(part ?? 'none')).join(':');
}

export async function cachedRequest<T>(
  key: string,
  ttlMs: number,
  request: (signal: AbortSignal) => Promise<T>,
  options: {
    bypassCache?: boolean;
    storage?: 'local' | 'session';
    validator?: (data: T) => boolean;
    diagnosticsEndpoint?: RequestEndpoint;
    diagnosticsSource?: string;
    hardTtlMs?: number;
    schemaVersion?: number;
    allowStaleOnError?: boolean;
    signal?: AbortSignal;
  } = {}
): Promise<T> {
  const result = await cachedRequestResult(key, ttlMs, request, options);
  return result.data;
}

export async function cachedRequestResult<T>(
  key: string,
  ttlMs: number,
  request: (signal: AbortSignal) => Promise<T>,
  options: {
    bypassCache?: boolean;
    storage?: 'local' | 'session';
    validator?: (data: T) => boolean;
    diagnosticsEndpoint?: RequestEndpoint;
    diagnosticsSource?: string;
    hardTtlMs?: number;
    schemaVersion?: number;
    allowStaleOnError?: boolean;
    signal?: AbortSignal;
    inFlightKey?: string;
    getFetchedAt?: (data: T) => number | undefined;
    getHttpCacheHit?: (data: T) => boolean;
  } = {},
): Promise<MarketDataRequestResult<T>> {
  return requestMarketData({
    key,
    inFlightKey: options.inFlightKey,
    source: options.diagnosticsSource ?? 'cachedRequest',
    endpoint: options.diagnosticsEndpoint ?? 'price',
    softTtlMs: ttlMs,
    hardTtlMs: options.hardTtlMs ?? Math.max(ttlMs * 4, ttlMs + 30 * 60 * 1000),
    schemaVersion: options.schemaVersion ?? 1,
    mode: options.bypassCache ? 'revalidate' : 'cache-first',
    allowStaleOnError: options.allowStaleOnError ?? true,
    signal: options.signal,
    storage: options.storage,
    getFetchedAt: options.getFetchedAt,
    getHttpCacheHit: options.getHttpCacheHit,
    validator: options.validator ?? (() => true),
    fetcher: signal => request(signal),
  });
}
