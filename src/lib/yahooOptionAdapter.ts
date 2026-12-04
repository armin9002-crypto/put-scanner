import { verifiedYahooOptionInstrument, isShareOptionInstrument, isStandardYahooPut, isExplicitEmptyYahooChain } from '../../shared/yahooOptionIdentity.js';
import { normalizeFiniteNumber, normalizeNonNegativeNumber, normalizePositiveNumber, normalizeTimestampSeconds, normalizeYahooIvPercent } from './marketDataNormalize.ts';
import type { ExpirationDate, OptionChainSource, OptionContract, OptionsChainData } from './types';
import { normalizeMarketTimestamp } from './marketTimestamp.ts';
import { assessPutOptionSurface, parseYahooOptionSymbol } from './optionMarketIntegrity.ts';
import { calculateDte } from './optionMetrics.ts';
import type { DataFreshness } from './marketDataRequest.ts';
import { getOptionChainExpirationEvidence } from './optionExpiryNavigation.ts';

export { parseYahooOptionSymbol } from './optionMarketIntegrity.ts';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function normalizeProviderMarketTime(value: unknown): number | null {
  const normalized = normalizeMarketTimestamp(value);
  return normalized == null ? null : Math.floor(normalized / 1000);
}

export interface YahooOptionContract {
  contractSymbol?: string | null;
  contractSize?: string | null;
  nonStandard?: boolean | null;
  currency?: string | null;
  inTheMoney?: boolean | null;
  strike?: number | null;
  lastPrice?: number | null;
  lastTradeDate?: number | null;
  bid?: number | null;
  ask?: number | null;
  delta?: number | null;
  gamma?: number | null;
  theta?: number | null;
  vega?: number | null;
  greeks?: { delta?: number | null; gamma?: number | null; theta?: number | null; vega?: number | null };
  impliedVolatility?: number | null;
  volume?: number | null;
  openInterest?: number | null;
}

export interface OptionChainProvenanceOverride {
  observedAt?: number;
  cachedAt?: number | null;
  freshness?: DataFreshness;
  staleFallbackUsed?: boolean;
  retentionReason?: string | null;
}

function formatExpirationLabel(timestamp: number, currentUtcYear: number): string {
  const date = new Date(timestamp * 1000);
  const monthDay = `${MONTHS[date.getUTCMonth()]} ${date.getUTCDate()}`;
  const year = date.getUTCFullYear();
  return year === currentUtcYear ? monthDay : `${monthDay} '${String(year % 100).padStart(2, '0')}`;
}

function strikeRange(contracts: YahooOptionContract[]): { min: number | null; max: number | null } {
  const strikes = contracts.map(contract => contract.strike).filter((strike): strike is number => Number.isFinite(strike));
  return strikes.length === 0 ? { min: null, max: null } : { min: Math.min(...strikes), max: Math.max(...strikes) };
}

function preferContract(existing: OptionContract, incoming: OptionContract): OptionContract {
  const existingHasMarket = existing.bid != null || existing.ask != null || existing.last != null;
  const incomingHasMarket = incoming.bid != null || incoming.ask != null || incoming.last != null;
  if (incomingHasMarket && !existingHasMarket) return incoming;
  return (incoming.lastTradeDate ?? 0) > (existing.lastTradeDate ?? 0) ? incoming : existing;
}

function normalizeYahooContract(contract: YahooOptionContract): YahooOptionContract {
  return {
    ...contract,
    strike: normalizePositiveNumber(contract.strike),
    lastPrice: normalizeNonNegativeNumber(contract.lastPrice),
    lastTradeDate: normalizeTimestampSeconds(contract.lastTradeDate),
    bid: normalizeNonNegativeNumber(contract.bid),
    ask: normalizeNonNegativeNumber(contract.ask),
    delta: normalizeFiniteNumber(contract.delta),
    gamma: normalizeFiniteNumber(contract.gamma),
    theta: normalizeFiniteNumber(contract.theta),
    vega: normalizeFiniteNumber(contract.vega),
    greeks: contract.greeks ? {
      delta: normalizeFiniteNumber(contract.greeks.delta),
      gamma: normalizeFiniteNumber(contract.greeks.gamma),
      theta: normalizeFiniteNumber(contract.greeks.theta),
      vega: normalizeFiniteNumber(contract.greeks.vega),
    } : undefined,
    impliedVolatility: normalizePositiveNumber(contract.impliedVolatility),
    volume: normalizeNonNegativeNumber(contract.volume),
    openInterest: normalizeNonNegativeNumber(contract.openInterest),
  };
}

function mapYahooPut(contract: YahooOptionContract & { strike: number }): OptionContract {
  const yahooDelta = normalizeFiniteNumber(contract.greeks?.delta ?? contract.delta);
  return {
    strike: contract.strike,
    last: normalizeNonNegativeNumber(contract.lastPrice),
    lastTradeDate: normalizeTimestampSeconds(contract.lastTradeDate),
    bid: normalizeNonNegativeNumber(contract.bid),
    ask: normalizeNonNegativeNumber(contract.ask),
    delta: yahooDelta != null && Math.abs(yahooDelta) <= 1 ? (yahooDelta > 0 ? -yahooDelta : yahooDelta) : null,
    gamma: contract.greeks?.gamma ?? contract.gamma ?? null,
    theta: contract.greeks?.theta ?? contract.theta ?? null,
    vega: contract.greeks?.vega ?? contract.vega ?? null,
    impliedVolatility: normalizeYahooIvPercent(contract.impliedVolatility),
    volume: normalizeNonNegativeNumber(contract.volume),
    openInterest: normalizeNonNegativeNumber(contract.openInterest),
    contractSymbol: contract.contractSymbol ?? null,
    contractSize: contract.contractSize,
    currency: contract.currency,
    nonStandard: contract.nonStandard,
    rawLastPrice: contract.lastPrice ?? null,
    rawBid: contract.bid ?? null,
    rawAsk: contract.ask ?? null,
    rawImpliedVolatility: contract.impliedVolatility ?? null,
    rawOpenInterest: contract.openInterest ?? null,
    rawVolume: contract.volume ?? null,
    rawLastTradeDate: contract.lastTradeDate ?? null,
  };
}

export function normalizeOptionChainData(data: unknown, ticker: string, date: number | undefined, cacheKey: string, source: OptionChainSource, previousCachedPutCount: number | null, provenance: OptionChainProvenanceOverride = {}): OptionsChainData {
  const result = (data as { optionChain?: { result?: unknown[] } })?.optionChain?.result?.[0] as {
    underlyingSymbol?: string | null;
    quote?: { symbol?: string | null; regularMarketPrice?: number | null; regularMarketTime?: number | null; longName?: string | null; shortName?: string | null; quoteType?: string | null };
    expirationDates?: number[];
    options?: Array<{ puts?: YahooOptionContract[]; calls?: YahooOptionContract[]; expirationDate?: number }>;
  } | undefined;
  const fetchedAt = provenance.observedAt ?? Date.now();
  const freshness = provenance.freshness ?? (source === 'stale' ? 'stale' : 'fresh');
  const providerSymbol = verifiedYahooOptionInstrument(result, ticker);
  if (!result || !providerSymbol) return {
    expirations: [], puts: [], currentPrice: 0,
    instrument: { name: null, quoteType: null },
    chainMeta: { ticker, requestedExpiration: date ?? null, returnedExpiration: null, expirationDate: null, fetchedAt, providerMarketTime: null, cachedAt: provenance.cachedAt ?? null, timestampSource: 'observed_at', source, freshness, staleFallbackUsed: provenance.staleFallbackUsed ?? source === 'stale', fresh: source === 'fresh', cacheKey, putCount: 0, callCount: 0, putStrikeMin: null, putStrikeMax: null, callStrikeMin: null, callStrikeMax: null, yahooExpirationDatesCount: 0, previousCachedPutCount, validationWarnings: ['Missing or contradictory Yahoo instrument identity.'], retentionReason: provenance.retentionReason },
  };

  const currentPrice = normalizePositiveNumber(result.quote?.regularMarketPrice) ?? 0;
  const expirationDates = (result.expirationDates ?? []).map(normalizeTimestampSeconds).filter((value): value is number => value != null);
  const chain = result.options?.[0];
  const chainExpiration = normalizeTimestampSeconds(chain?.expirationDate);
  const requestedExpiration = date ?? null;
  const validationWarnings: string[] = [];
  if (requestedExpiration != null && chainExpiration != null && requestedExpiration !== chainExpiration) validationWarnings.push(`Requested expiration ${requestedExpiration} but Yahoo returned ${chainExpiration}.`);
  const putsRaw = (chain?.puts ?? []).map(normalizeYahooContract);
  const callsRaw = (chain?.calls ?? []).map(normalizeYahooContract);
  const putRange = strikeRange(putsRaw);
  const callRange = strikeRange(callsRaw);
  const currentYear = new Date().getUTCFullYear();
  const expirations: ExpirationDate[] = expirationDates
    .map(timestamp => {
      const dte = calculateDte(timestamp);
      return dte == null ? null : { date: timestamp, label: formatExpirationLabel(timestamp, currentYear), dte };
    })
    .filter((expiration): expiration is ExpirationDate => expiration != null);
  const putsByStrike = new Map<number, OptionContract>();
  const expectedExpiration = requestedExpiration ?? chainExpiration;
  const shareInstrument = isShareOptionInstrument(result);
  putsRaw.filter((put): put is YahooOptionContract & { strike: number } => {
    const eligible = expectedExpiration != null && shareInstrument && isStandardYahooPut(put, ticker, expectedExpiration);
    if (!eligible) validationWarnings.push(`${put.contractSymbol ?? 'Unknown put'}: incompatible contract identity or deliverable.`);
    return eligible;
  }).forEach(rawPut => {
    const put = mapYahooPut(rawPut);
    const existing = putsByStrike.get(put.strike);
    putsByStrike.set(put.strike, existing ? preferContract(existing, put) : put);
  });
  const normalizedPuts = [...putsByStrike.values()].sort((a, b) => a.strike - b.strike);
  const assessed = assessPutOptionSurface(normalizedPuts, { requestedExpiration, returnedExpiration: chainExpiration });
  const puts = assessed.puts;
  const providerConfirmedEmpty = puts.length === 0 && isExplicitEmptyYahooChain(result);
  if (puts.length === 0 && !providerConfirmedEmpty) {
    assessed.integrity.status = 'invalid';
    assessed.integrity.reasonCodes.push('CONTRACT_IDENTITY_MISMATCH');
  }
  const expirationEvidence = requestedExpiration == null
    ? undefined
    : getOptionChainExpirationEvidence(
      { returnedExpiration: chainExpiration, expirationDate: chainExpiration },
      requestedExpiration,
      [...putsRaw, ...callsRaw].map(contract => parseYahooOptionSymbol(contract.contractSymbol).expiration),
    );
  return {
    expirations, puts, currentPrice,
    instrument: {
      name: result.quote?.longName?.trim() || result.quote?.shortName?.trim() || null,
      quoteType: result.quote?.quoteType?.trim().toUpperCase() || null,
    },
    chainMeta: { ticker, providerSymbol, providerConfirmedEmpty, requestedExpiration, returnedExpiration: chainExpiration, expirationDate: chainExpiration, expirationEvidence, fetchedAt, providerMarketTime: normalizeProviderMarketTime(result.quote?.regularMarketTime), cachedAt: provenance.cachedAt ?? null, timestampSource: normalizeProviderMarketTime(result.quote?.regularMarketTime) != null ? 'provider_market_time' : 'observed_at', source, freshness, staleFallbackUsed: provenance.staleFallbackUsed ?? source === 'stale', retentionReason: provenance.retentionReason ?? null, fresh: source === 'fresh', cacheKey, putCount: puts.length, callCount: callsRaw.length, putStrikeMin: putRange.min, putStrikeMax: putRange.max, callStrikeMin: callRange.min, callStrikeMax: callRange.max, yahooExpirationDatesCount: expirationDates.length, previousCachedPutCount, validationWarnings, integrity: assessed.integrity },
  };
}
