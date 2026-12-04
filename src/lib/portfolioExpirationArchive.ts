import { requestMarketData } from './marketDataRequest.ts';
import { coversUsEquitySessions, usEquitySessionOnOrBefore, usMarketDateIso } from './usMarketCalendar.ts';
import { calculateDte, isFiniteNumber } from './optionMetrics.ts';
import { calculatePremiumCollected } from './portfolioMetrics.ts';
import type { PortfolioResolutionSource, PortfolioTrade } from './portfolioStorage';
import { findCachedDailyHistoryForDates, type ChartCorporateAction, type ChartHistoryResponse } from './chartHistory.ts';
import { sameYahooInstrument } from '../../shared/yahooOptionIdentity.js';
import { mapWithConcurrency } from '../../shared/concurrency.js';
import { fetchObservedMarketData } from './requestDiagnostics.ts';

type ExpirationHistory = Pick<ChartHistoryResponse, 'ticker' | 'providerSymbol' | 'points' | 'corporateActions'
  | 'corporateActionEvidenceComplete' | 'fetchedAt' | 'metadata'>;

export interface ExpirationCloseResult {
  closePrice: number;
  closeDate: string;
  warning?: string;
  basisStatus?: 'provider_no_actions';
  basisCheckedFrom?: string;
}

export interface ExpirationCorporateActionAssessment {
  safe: boolean;
  warning?: string;
}

export function selectExpirationClose(
  points: Array<{ timestamp: number; date: string; price: number }>,
  expirationDate: string,
): ExpirationCloseResult | null {
  const session = usEquitySessionOnOrBefore(expirationDate);
  const selected = session && points.find(point => point.date.slice(0, 10) === session);
  return selected && isFiniteNumber(selected.price) && selected.price > 0 ? {
    closePrice: selected.price,
    closeDate: session,
    warning: session === expirationDate ? undefined : 'Used prior trading-day close for a nontrading expiration date.',
  } : null;
}

const UNVERIFIED_BASIS_WARNING = 'Expiration economics remain pending because the option strike and historical underlying close could not be verified on the same corporate-action basis.';

export function assessExpirationCorporateActionBasis(
  actions: ChartCorporateAction[] | null | undefined,
  contractStartDate: string,
  expirationDate: string,
): ExpirationCorporateActionAssessment {
  if (!Array.isArray(actions) || parseIsoDateUtc(contractStartDate) == null || parseIsoDateUtc(expirationDate) == null) {
    return { safe: false, warning: UNVERIFIED_BASIS_WARNING };
  }
  const inContractActions = actions.filter(action => {
    const date = toIsoDate(action.date) ?? toIsoDate(action.timestamp);
    return date != null && date > contractStartDate && date <= expirationDate;
  });
  if (inContractActions.length === 0) return { safe: true };
  const labels = [...new Set(inContractActions.map(action => action.type.replace('_', ' ')))].join(', ');
  return {
    safe: false,
    warning: `Expiration economics remain pending because Yahoo reported an in-contract corporate action (${labels}); adjusted option deliverables are not stored.`,
  };
}

function parseIsoDateUtc(value: string | null | undefined): number | null {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const [year, month, day] = value.split('-').map(Number);
  const timestamp = Date.UTC(year, month - 1, day);
  return Number.isFinite(timestamp) && new Date(timestamp).toISOString().slice(0, 10) === value ? timestamp : null;
}

function addDaysIso(value: string, days: number): string {
  const timestamp = parseIsoDateUtc(value);
  if (timestamp == null) return value;
  return new Date(timestamp + days * 86400000).toISOString().split('T')[0];
}

function toIsoDate(value: string | number): string | null {
  const timestamp = typeof value === 'number' ? value * 1000 : Date.parse(value);
  if (!Number.isFinite(timestamp)) return null;
  return new Date(timestamp).toISOString().split('T')[0];
}

// Certify bars and events together as of the original retrieval. A later
// split cannot retroactively change the bytes of a verified cached snapshot.
function coversExpirationHistory(history: ExpirationHistory, ticker: string, from: string, expiration: string): boolean {
  if (!history || history.ticker !== ticker || !sameYahooInstrument(history.providerSymbol, ticker) || history.metadata?.interval !== '1d'
    || history.corporateActionEvidenceComplete !== true || !Number.isFinite(history.fetchedAt)
    || history.fetchedAt <= 0 || history.fetchedAt > Date.now() + 300_000
    || !Array.isArray(history.points) || !Array.isArray(history.corporateActions)) return false;
  const snapshotDate = usMarketDateIso(history.fetchedAt);
  if (snapshotDate <= expiration) return false; // The expiration bar could still be intraday.
  const sessions = new Set<string>();
  for (const point of history.points) {
    if (!point || typeof point.date !== 'string' || !isFiniteNumber(point.price) || point.price <= 0) return false;
    const date = point.date.slice(0, 10);
    if (toIsoDate(point.timestamp) !== date || sessions.has(date) || date > snapshotDate) return false;
    sessions.add(date);
  }
  return history.corporateActions.every(action => action && ['split', 'dividend', 'capital_gain'].includes(action.type)
    && typeof action.date === 'string' && toIsoDate(action.timestamp) === action.date.slice(0, 10))
    && coversUsEquitySessions(sessions, from, snapshotDate);
}

type FindHistory = typeof findCachedDailyHistoryForDates;

async function acquireExpirationHistory(ticker: string, from: string, expiration: string,
  forceRefresh = false, findHistory: FindHistory = findCachedDailyHistoryForDates): Promise<ExpirationHistory> {
  if (parseIsoDateUtc(from) == null || parseIsoDateUtc(expiration) == null || from > expiration
    || expiration >= usMarketDateIso(Date.now())) throw new Error(UNVERIFIED_BASIS_WARNING);
  const valid = (history: ExpirationHistory) => coversExpirationHistory(history, ticker, from, expiration);
  if (!forceRefresh) {
    const rich = findHistory(ticker, [from, expiration], valid);
    if (rich && valid(rich)) return rich;
  }
  const key = `chart_history_expiration_v3:${ticker}`;
  const end = addDaysIso(usMarketDateIso(Date.now()), 1);
  const result = await requestMarketData<ExpirationHistory>({
    key,
    inFlightKey: `${key}:${from}:${end}`,
    schemaVersion: 1,
    source: 'portfolioExpirationClose',
    endpoint: 'chart-history',
    softTtlMs: 14 * 86_400_000,
    hardTtlMs: 14 * 86_400_000,
    mode: forceRefresh ? 'revalidate' : 'cache-first',
    allowStaleOnError: false, validator: valid,
    fetcher: async signal => {
      const query = new URLSearchParams({ mode: 'expiration-basis', ticker, start: from, end });
      const response = await fetchObservedMarketData('chart-history', '/api/chart-history?' + query, { signal }, 'portfolioExpirationArchive');
      if (!response.ok) throw new Error(UNVERIFIED_BASIS_WARNING);
      const history = await response.json();
      return history;
    },
  }).catch(() => { throw new Error(UNVERIFIED_BASIS_WARNING); });
  return result.data;
}

function expirationCloseFromHistory(history: ExpirationHistory, contractStartDate: string, expiration: string) {
  const basis = assessExpirationCorporateActionBasis(history.corporateActions, contractStartDate, expiration);
  if (!basis.safe) throw new Error(basis.warning);
  const selected = selectExpirationClose(history.points, expiration);
  if (!selected || selected.closeDate < contractStartDate) return null;
  if (history.corporateActions.some(action => action.type === 'split' && action.date.slice(0, 10) > selected.closeDate)) {
    throw new Error('Yahoo reports a later split. Enter the as-traded expiration close to reconcile this lot.');
  }
  return { ...selected, basisStatus: 'provider_no_actions' as const, basisCheckedFrom: contractStartDate };
}

function rawDte(expiration: string, now = new Date()): number | null {
  return calculateDte(expiration, now);
}

function calendarDaysBetween(start: string, end: string): number | null {
  const startMs = parseIsoDateUtc(start);
  const endMs = parseIsoDateUtc(end);
  if (startMs == null || endMs == null) return null;
  return Math.max(0, Math.round((endMs - startMs) / 86400000));
}

export function isExpiredUnresolvedOpenTrade(trade: PortfolioTrade, now = new Date()): boolean {
  if (trade.status !== 'open' || isFiniteNumber(trade.expirationClosePrice)) return false;
  const dte = rawDte(trade.expiration, now);
  return isFiniteNumber(dte) && dte < 0;
}

export function isArchivedTrade(trade: PortfolioTrade): boolean {
  return trade.status !== 'open';
}

export async function getExpirationClosePrice(ticker: string, expirationDate: string, options: { forceRefresh?: boolean; contractStartDate?: string } = {}): Promise<ExpirationCloseResult | null> {
  const contractStartDate = options.contractStartDate;
  if (!contractStartDate) throw new Error(UNVERIFIED_BASIS_WARNING);
  const history = await acquireExpirationHistory(ticker.trim().toUpperCase(), contractStartDate, expirationDate, options.forceRefresh);
  return expirationCloseFromHistory(history, contractStartDate, expirationDate);
}

export function resolveExpiredTradeWithClose(
  trade: PortfolioTrade,
  closePrice: number,
  closeDate: string,
  source: PortfolioResolutionSource,
  warning?: string,
  nowIso = new Date().toISOString(),
  basis?: Pick<ExpirationCloseResult, 'basisStatus' | 'basisCheckedFrom'>,
): PortfolioTrade {
  const premiumCollected = calculatePremiumCollected(trade);
  const finalOptionValue = Math.max(trade.strike - closePrice, 0) * trade.contracts * 100;
  const realizedPnl = premiumCollected != null ? premiumCollected - finalOptionValue : null;
  const percentCaptured = premiumCollected != null && premiumCollected > 0 && realizedPnl != null ? realizedPnl / premiumCollected : null;
  const resolutionType = finalOptionValue === 0 ? 'expired_worthless' : 'expired_itm';

  return {
    ...trade,
    status: 'expired',
    resolvedDate: nowIso.split('T')[0],
    resolutionType,
    expirationClosePrice: closePrice,
    expirationCloseDate: closeDate,
    expirationBasisStatus: basis?.basisStatus,
    expirationBasisCheckedFrom: basis?.basisCheckedFrom,
    finalOptionValue,
    realizedPnl: realizedPnl ?? undefined,
    percentCaptured: percentCaptured ?? undefined,
    premiumCollected: premiumCollected ?? undefined,
    daysHeld: calendarDaysBetween(trade.soldDate, trade.expiration) ?? undefined,
    resolutionSource: source,
    resolutionWarning: warning,
    closePrice: finalOptionValue / (trade.contracts * 100),
    closeDate: trade.expiration,
    updatedAt: nowIso,
    latestMarketData: {
      ...trade.latestMarketData,
      underlyingPrice: closePrice,
      dte: rawDte(trade.expiration) ?? trade.latestMarketData?.dte,
      refreshedAt: nowIso,
      availabilityStatus: 'expired',
    },
  };
}

export function markExpirationPricePending(trade: PortfolioTrade, warning = 'Expiration close unavailable', nowIso = new Date().toISOString()): PortfolioTrade {
  return {
    ...trade,
    status: 'expired_price_pending',
    resolvedDate: nowIso.split('T')[0],
    resolutionType: 'expired_price_pending',
    resolutionWarning: warning,
    expirationBasisStatus: undefined,
    expirationBasisCheckedFrom: undefined,
    premiumCollected: calculatePremiumCollected(trade) ?? undefined,
    daysHeld: calendarDaysBetween(trade.soldDate, trade.expiration) ?? undefined,
    updatedAt: nowIso,
    latestMarketData: {
      ...trade.latestMarketData,
      dte: rawDte(trade.expiration) ?? trade.latestMarketData?.dte,
      refreshedAt: nowIso,
      availabilityStatus: 'expired',
    },
  };
}

export async function archiveExpiredOpenTrades(trades: PortfolioTrade[], options: {
  now?: Date;
  concurrency?: number;
  findRichHistory?: FindHistory;
} = {}): Promise<{ trades: PortfolioTrade[]; changed: boolean }> {
  const now = options.now ?? new Date();
  const nowIso = now.toISOString();
  const byTicker = new Map<string, PortfolioTrade[]>();
  for (const trade of trades) {
    if (!isExpiredUnresolvedOpenTrade(trade, now)) continue;
    const ticker = trade.ticker.trim().toUpperCase();
    const group = byTicker.get(ticker) ?? [];
    group.push(trade);
    byTicker.set(ticker, group);
  }
  if (!byTicker.size) return { trades, changed: false };

  const byId = new Map<string, PortfolioTrade>();
  const groups = [...byTicker.entries()];
  const histories = await mapWithConcurrency(groups, options.concurrency ?? 3, ([ticker, lots]) => {
    const from = lots.reduce((date, lot) => lot.soldDate < date ? lot.soldDate : date, lots[0].soldDate);
    const expiration = lots.reduce((date, lot) => lot.expiration > date ? lot.expiration : date, lots[0].expiration);
    return acquireExpirationHistory(ticker, from, expiration, false, options.findRichHistory);
  });
  histories.forEach((history, index) => {
    const results = new Map<string, ExpirationCloseResult | string>();
    for (const trade of groups[index][1]) {
      const key = trade.soldDate + '|' + trade.expiration;
      let result = results.get(key);
      if (result === undefined) {
        try {
          if (history.status === 'rejected') throw history.reason;
          result = expirationCloseFromHistory(history.value, trade.soldDate, trade.expiration) ?? 'Expiration close unavailable';
        } catch (error) {
          result = error instanceof Error ? error.message : UNVERIFIED_BASIS_WARNING;
        }
        results.set(key, result);
      }
      byId.set(trade.id, typeof result === 'string'
        ? markExpirationPricePending(trade, result, nowIso)
        : resolveExpiredTradeWithClose(trade, result.closePrice, result.closeDate, 'expiration_close', result.warning, nowIso, result));
    }
  });
  return { changed: true, trades: trades.map(trade => byId.get(trade.id) ?? trade) };
}
