import { recordRequestDiagnostic, type RequestEndpoint } from './requestDiagnostics.ts';
import { normalizeMarketTimestamp } from './marketTimestamp.ts';

export type DataFreshness = 'fresh' | 'stale' | 'expired';
export type RefreshMode = 'cache-first' | 'revalidate' | 'fresh';
export type RequestPriority = 'interactive' | 'user_refresh' | 'background_reuse' | 'bulk_manual';

export interface CacheRecord<T> {
  data: T;
  fetchedAt: number;
  observedAt?: number;
  cachedAt?: number;
  httpCacheHit?: boolean;
  softExpiresAt: number;
  hardExpiresAt: number;
  schemaVersion: number;
}

export interface MarketDataRequestMeta {
  freshness: DataFreshness;
  source: 'memory' | 'persistent' | 'network' | 'stale-fallback';
  fetchedAt: number;
  networkCall: boolean;
  deduped: boolean;
  staleFallbackUsed: boolean;
  observedAt?: number;
  cachedAt?: number;
  httpCacheHit?: boolean;
}

export interface MarketDataRequestResult<T> {
  data: T;
  meta: MarketDataRequestMeta;
}

interface MarketDataRequestOptions<T> {
  key: string;
  inFlightKey?: string;
  source: string;
  endpoint: RequestEndpoint;
  softTtlMs: number;
  hardTtlMs: number;
  schemaVersion: number;
  mode?: RefreshMode;
  priority?: RequestPriority;
  allowStaleOnError?: boolean;
  timeoutMs?: number;
  signal?: AbortSignal;
  storage?: 'local' | 'session' | 'none';
  cacheResult?: boolean;
  getFetchedAt?: (data: T) => number | undefined;
  getHttpCacheHit?: (data: T) => boolean;
  validator: (data: T) => boolean;
  fetcher: (signal: AbortSignal) => Promise<T>;
}

interface ProviderHealth {
  consecutiveFailures: number;
  lastFailureAt: number | null;
  circuitOpenUntil: number | null;
}

const memoryCache = new Map<string, CacheRecord<unknown>>();
interface InFlightRequest {
  promise: Promise<MarketDataRequestResult<unknown>>;
  controller: AbortController;
  consumers: number;
  settled: boolean;
}

const inFlight = new Map<string, InFlightRequest>();
const providerHealth = new Map<RequestEndpoint, ProviderHealth>();
const FAILURE_THRESHOLD = 3;
const CIRCUIT_COOLDOWN_MS = 45_000;

// Keep transport revalidation separate from the broker's 'fresh' circuit override.
export function revalidationTransport(url: string, mode: RefreshMode | undefined): { url: string; cache?: RequestCache } {
  return mode && mode !== 'cache-first'
    ? { url: `${url}&revalidate=1&_=${Date.now()}`, cache: 'no-store' }
    : { url };
}

export function isHttpCachedResponse(response: Response): boolean {
  return Number(response.headers.get('age')) > 0 || /\b(HIT|STALE)\b/i.test(response.headers.get('x-vercel-cache') ?? '');
}

export function marketResponseFetchedAt(response: Response): number | undefined {
  const acquiredAt = normalizeMarketTimestamp(response.headers.get('x-putscanner-fetched-at'));
  if (acquiredAt != null) return acquiredAt;
  // HTTP Age measures time in transit/cache, which cannot prove when the
  // provider was contacted. A cached legacy response has unknown provenance.
  return isHttpCachedResponse(response) ? 0 : undefined;
}

function getStorage(type: 'local' | 'session' | 'none'): Storage | null {
  if (type === 'none') return null;
  try {
    return type === 'session'
      ? typeof sessionStorage === 'undefined' ? null : sessionStorage
      : typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

function freshnessOf(record: CacheRecord<unknown>, now = Date.now()): DataFreshness {
  if (now <= record.softExpiresAt) return 'fresh';
  if (now <= record.hardExpiresAt) return 'stale';
  return 'expired';
}

function isCacheRecord<T>(value: unknown): value is CacheRecord<T> {
  if (!value || typeof value !== 'object') return false;
  const record = value as Partial<CacheRecord<T>>;
  return typeof record.fetchedAt === 'number'
    && typeof record.softExpiresAt === 'number'
    && typeof record.hardExpiresAt === 'number'
    && typeof record.schemaVersion === 'number'
    && 'data' in record;
}

function readRecord<T>(options: MarketDataRequestOptions<T>): { record: CacheRecord<T>; source: 'memory' | 'persistent' } | null {
  const memory = memoryCache.get(options.key) as CacheRecord<T> | undefined;
  if (memory && memory.schemaVersion === options.schemaVersion && options.validator(memory.data)) {
    return { record: memory, source: 'memory' };
  }
  if (memory) memoryCache.delete(options.key);

  const storage = getStorage(options.storage ?? 'local');
  if (!storage) return null;
  try {
    const raw = storage.getItem(options.key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as unknown;
    let record: CacheRecord<T> | null = null;
    if (isCacheRecord<T>(parsed)) {
      record = parsed;
    } else if (parsed && typeof parsed === 'object' && 'data' in parsed) {
      const legacy = parsed as { data: T; fetchedAt?: number; timestamp?: number };
      const fetchedAt = legacy.fetchedAt ?? legacy.timestamp;
      if (typeof fetchedAt === 'number') {
        record = {
          data: legacy.data,
          fetchedAt,
          softExpiresAt: fetchedAt + options.softTtlMs,
          hardExpiresAt: fetchedAt + options.hardTtlMs,
          schemaVersion: options.schemaVersion,
        };
      }
    }
    if (!record || record.schemaVersion !== options.schemaVersion || !options.validator(record.data)) {
      storage.removeItem(options.key);
      return null;
    }
    memoryCache.set(options.key, record);
    return { record, source: 'persistent' };
  } catch {
    try { storage.removeItem(options.key); } catch { /* ignore */ }
    return null;
  }
}

function providerObservationTime<T>(data: T, fetchedAt: number): number {
  const providerMarketTime = data && typeof data === 'object' && 'providerMarketTime' in data
    ? (data as { providerMarketTime?: unknown }).providerMarketTime
    : null;
  return normalizeMarketTimestamp(providerMarketTime, { nowMs: fetchedAt }) ?? fetchedAt;
}

function recordObservationTime<T>(record: CacheRecord<T>): number {
  return normalizeMarketTimestamp(record.observedAt, { nowMs: record.fetchedAt })
    ?? providerObservationTime(record.data, record.fetchedAt);
}

function writeRecord<T>(options: MarketDataRequestOptions<T>, data: T, fetchedAt = Date.now()): CacheRecord<T> {
  const record: CacheRecord<T> = {
    data,
    fetchedAt,
    observedAt: providerObservationTime(data, fetchedAt),
    cachedAt: Date.now(),
    httpCacheHit: options.getHttpCacheHit?.(data) || undefined,
    softExpiresAt: fetchedAt + options.softTtlMs,
    hardExpiresAt: fetchedAt + options.hardTtlMs,
    schemaVersion: options.schemaVersion,
  };
  if (options.cacheResult === false) return record;
  if (options.getFetchedAt) {
    const current = readRecord(options)?.record;
    if (current && current.fetchedAt > fetchedAt) return record;
  }
  memoryCache.set(options.key, record);
  const storage = getStorage(options.storage ?? 'local');
  try { storage?.setItem(options.key, JSON.stringify(record)); } catch { /* storage full or unavailable */ }
  return record;
}

function healthFor(endpoint: RequestEndpoint): ProviderHealth {
  const health = providerHealth.get(endpoint) ?? { consecutiveFailures: 0, lastFailureAt: null, circuitOpenUntil: null };
  providerHealth.set(endpoint, health);
  return health;
}

function noteSuccess(endpoint: RequestEndpoint): void {
  providerHealth.set(endpoint, { consecutiveFailures: 0, lastFailureAt: null, circuitOpenUntil: null });
}

function noteFailure(endpoint: RequestEndpoint): void {
  const now = Date.now();
  const health = healthFor(endpoint);
  health.consecutiveFailures += 1;
  health.lastFailureAt = now;
  if (health.consecutiveFailures >= FAILURE_THRESHOLD) health.circuitOpenUntil = now + CIRCUIT_COOLDOWN_MS;
}

function isProviderFailure(error: unknown): boolean {
  if (typeof error === 'object' && error !== null && 'providerFailure' in error && error.providerFailure === false) return false;
  const status = typeof error === 'object' && error !== null && 'status' in error
    ? Number((error as { status?: unknown }).status)
    : null;
  return status == null || !Number.isFinite(status) || status === 429 || status >= 500;
}

export function isAbortError(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as { name?: unknown }).name === 'AbortError';
}

function abortReason(signal: AbortSignal): unknown {
  return signal.reason ?? new DOMException('Operation aborted', 'AbortError');
}

function consumeInFlight<T>(entry: InFlightRequest, signal: AbortSignal | undefined, deduped: boolean): Promise<MarketDataRequestResult<T>> {
  entry.consumers += 1;
  return new Promise((resolve, reject) => {
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      signal?.removeEventListener('abort', onAbort);
      entry.consumers = Math.max(0, entry.consumers - 1);
      if (entry.consumers === 0 && !entry.settled && !entry.controller.signal.aborted) {
        entry.controller.abort(new DOMException('No active request consumers', 'AbortError'));
      }
    };
    const onAbort = () => {
      release();
      reject(abortReason(signal!));
    };
    if (signal?.aborted) {
      onAbort();
      return;
    }
    signal?.addEventListener('abort', onAbort, { once: true });
    entry.promise.then(result => {
      release();
      resolve({ ...(result as MarketDataRequestResult<T>), meta: { ...result.meta, deduped } });
    }, error => {
      release();
      reject(error);
    });
  });
}

function resultFromRecord<T>(record: CacheRecord<T>, source: 'memory' | 'persistent' | 'stale-fallback', deduped = false): MarketDataRequestResult<T> {
  return {
    data: record.data,
    meta: {
      freshness: freshnessOf(record),
      source,
      fetchedAt: record.fetchedAt,
      networkCall: false,
      deduped,
      staleFallbackUsed: source === 'stale-fallback',
      observedAt: recordObservationTime(record),
      cachedAt: record.cachedAt,
      httpCacheHit: record.httpCacheHit,
    },
  };
}

export function peekMarketData<T>(options: {
  key: string;
  softTtlMs: number;
  hardTtlMs: number;
  schemaVersion: number;
  validator: (data: T) => boolean;
  storage?: 'local' | 'session' | 'none';
}): MarketDataRequestResult<T> | null {
  const cached = readRecord(options as MarketDataRequestOptions<T>);
  return cached ? resultFromRecord(cached.record, cached.source) : null;
}

export function clearMarketDataCache(key: string, storageType: 'local' | 'session' = 'local'): void {
  memoryCache.delete(key);
  try { getStorage(storageType)?.removeItem(key); } catch { /* ignore */ }
}

export function primeMarketDataCache<T>(options: {
  key: string;
  softTtlMs: number;
  hardTtlMs: number;
  schemaVersion: number;
  validator: (data: T) => boolean;
  storage?: 'local' | 'session' | 'none';
}, data: T, fetchedAt = Date.now()): boolean {
  if (!options.validator(data)) return false;
  writeRecord(options as MarketDataRequestOptions<T>, data, fetchedAt);
  return true;
}

export async function requestMarketData<T>(options: MarketDataRequestOptions<T>): Promise<MarketDataRequestResult<T>> {
  if (options.signal?.aborted) throw abortReason(options.signal);
  const mode = options.mode ?? 'cache-first';
  const cached = options.cacheResult === false ? null : readRecord(options);
  const cachedFreshness = cached ? freshnessOf(cached.record) : 'expired';
  recordRequestDiagnostic(options.endpoint, 'attempted', options.source);

  if (mode === 'cache-first' && cached && cachedFreshness !== 'expired') {
    recordRequestDiagnostic(options.endpoint, cached.source === 'memory' ? 'memoryHit' : 'persistentHit', options.source);
    return resultFromRecord(cached.record, cached.source);
  }

  const health = healthFor(options.endpoint);
  const circuitOpen = health.circuitOpenUntil != null && health.circuitOpenUntil > Date.now();
  if (circuitOpen && mode !== 'fresh') {
    recordRequestDiagnostic(options.endpoint, 'circuitRejected', options.source);
    if (cached && cachedFreshness !== 'expired' && options.allowStaleOnError !== false) {
      recordRequestDiagnostic(options.endpoint, 'staleFallback', options.source);
      return resultFromRecord(cached.record, 'stale-fallback');
    }
    throw new Error(`Market data temporarily unavailable for ${options.endpoint}; retry shortly.`);
  }

  const inFlightKey = options.inFlightKey ?? options.key;
  const existing = inFlight.get(inFlightKey);
  if (existing && !existing.controller.signal.aborted) {
    recordRequestDiagnostic(options.endpoint, 'deduped', options.source);
    return consumeInFlight<T>(existing, options.signal, true);
  }
  if (existing) inFlight.delete(inFlightKey);

  const startedAt = Date.now();
  const controller = new AbortController();
  const entry: InFlightRequest = {
    promise: Promise.resolve(null as unknown as MarketDataRequestResult<unknown>),
    controller,
    consumers: 0,
    settled: false,
  };
  const promise = (async () => {
    const timeout = setTimeout(() => controller.abort(new DOMException('Market data request timed out', 'TimeoutError')), options.timeoutMs ?? 12_000);
    try {
      recordRequestDiagnostic(options.endpoint, 'network', options.source);
      const data = await options.fetcher(controller.signal);
      if (controller.signal.aborted) throw abortReason(controller.signal);
      if (!options.validator(data)) throw new Error(`Invalid ${options.endpoint} response`);
      const record = writeRecord(options, data, options.getFetchedAt?.(data));
      noteSuccess(options.endpoint);
      recordRequestDiagnostic(options.endpoint, 'success', options.source, Date.now() - startedAt);
      return {
        data,
        meta: {
          freshness: freshnessOf(record),
          source: 'network' as const,
          fetchedAt: record.fetchedAt,
          networkCall: true,
          deduped: false,
          staleFallbackUsed: false,
          observedAt: recordObservationTime(record),
          cachedAt: record.cachedAt,
          httpCacheHit: record.httpCacheHit,
        },
      };
    } catch (error) {
      if (isAbortError(error)) {
        recordRequestDiagnostic(options.endpoint, 'aborted', options.source, Date.now() - startedAt);
        throw error;
      }
      if (isProviderFailure(error)) noteFailure(options.endpoint);
      recordRequestDiagnostic(options.endpoint, 'failure', options.source, Date.now() - startedAt);
      if (cached && cachedFreshness !== 'expired' && options.allowStaleOnError !== false) {
        recordRequestDiagnostic(options.endpoint, 'staleFallback', options.source);
        return resultFromRecord(cached.record, 'stale-fallback');
      }
      throw error;
    } finally {
      clearTimeout(timeout);
      entry.settled = true;
      if (inFlight.get(inFlightKey) === entry) inFlight.delete(inFlightKey);
    }
  })();
  entry.promise = promise as Promise<MarketDataRequestResult<unknown>>;
  inFlight.set(inFlightKey, entry);
  return consumeInFlight<T>(entry, options.signal, false);
}

export function getMarketProviderHealth(): Record<string, ProviderHealth> {
  return Object.fromEntries([...providerHealth.entries()].map(([key, value]) => [key, { ...value }]));
}
