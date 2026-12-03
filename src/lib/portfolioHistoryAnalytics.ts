import { isFiniteNumber } from './optionMetrics.ts';
import {
  calculateEquityAtRisk,
  calculateNetCapitalAtRisk,
  calculateOriginalAnnualizedYield,
  calculateOriginalNominalYield,
  calculatePremiumCollected,
} from './portfolioMetrics.ts';
import { isValidEntryDelta, isValidEntryIv } from './portfolioEntryDelta.ts';
import {
  canonicalHistoricalDaysHeld,
  canonicalHistoricalFinalOptionValue,
  canonicalHistoricalPremium,
  canonicalHistoricalRealizedPnl,
} from './portfolioRealizedEconomics.ts';
import { assignmentHoldingOutcome, deriveAssignedLotEconomics, getPortfolioAssignment } from './portfolioAssignment.ts';
import { getSymbolMetadata, normalizeSymbolTicker } from '../../shared/symbolRegistry.js';
import type { PortfolioTrade } from './portfolioStorage';

export type HistoryOutcome = 'all' | 'expired_worthless' | 'closed' | 'expired_itm' | 'assigned' | 'holding' | 'partially_sold' | 'sold' | 'unconfirmed';
export type HistoryGroupMode = 'year' | 'expiration' | 'underlying' | 'none';
export type RealizedPnlPeriod = 'month' | 'quarter' | 'year';
export type HistoryInstrumentClass = 'etf' | 'stock' | 'unknown';

export interface HistoryInstrumentScope {
  trades: PortfolioTrade[];
  excludedUnknownTickers: string[];
}

export interface ExpirationPeriodRealizedPnl {
  periodKey: string;
  label: string;
  startDate: string;
  endDate: string;
  tradeCount: number;
  premium: number;
  realizedPnl: number;
  captured: number | null;
  /** @deprecated Use tradeCount. */
  trades: number;
  /** @deprecated Use premium. */
  premiumCollected: number;
}

export interface RealizedPnlChartScale {
  min: number;
  max: number;
  zeroRatio: number;
}

export type RealizedHistoryMetric = 'realizedPnl' | 'blendedCapture';

export interface HistoryCashFlow {
  date: string;
  amount: number;
}

export interface HistoryGroupAggregates {
  tradeCount: number;
  contractCount: number;
  grossRisk: number;
  realizedPnl: number | null;
  premium: number;
  weightedAverageDaysHeld: number | null;
  weightedAverageNy: number | null;
  weightedAverageAy: number | null;
  weightedAverageEntryVix: number | null;
  entryVixCoverage: number | null;
  weightedAverageEntryDelta: number | null;
  entryDeltaCoverage: number | null;
  weightedAverageEntryIv: number | null;
  entryIvCoverage: number | null;
  weightedAverageRealizedIrr: number | null;
  weightedAveragePercentCaptured: number | null;
}

export interface HistoryGroup extends HistoryGroupAggregates {
  key: string;
  label: string;
  trades: PortfolioTrade[];
}

export interface HistoryGrossRiskWeightedMetric {
  value: number | null;
  coverage: number | null;
  knownGrossRisk: number;
  totalGrossRisk: number;
}

/** Classifies History instruments from the canonical local registry only. */
export function classifyHistoryInstrument(ticker: string): HistoryInstrumentClass {
  const metadata = getSymbolMetadata(ticker);
  if (metadata?.assetType === 'etf') return 'etf';
  if (metadata?.assetType === 'stock') return 'stock';
  return 'unknown';
}

/** Applies the transient ETF-only History scope and reports distinct unknown tickers. */
export function buildHistoryInstrumentScope(
  trades: readonly PortfolioTrade[],
  onlyShowEtfs: boolean,
): HistoryInstrumentScope {
  if (!onlyShowEtfs) return { trades: [...trades], excludedUnknownTickers: [] };
  const excludedUnknownTickers = new Set<string>();
  const scopedTrades = trades.filter(trade => {
    const instrumentClass = classifyHistoryInstrument(trade.ticker);
    if (instrumentClass === 'etf') return true;
    if (instrumentClass === 'unknown') {
      const metadata = getSymbolMetadata(trade.ticker);
      excludedUnknownTickers.add(metadata?.ticker ?? (normalizeSymbolTicker(trade.ticker) || 'Unknown'));
    }
    return false;
  });
  return { trades: scopedTrades, excludedUnknownTickers: [...excludedUnknownTickers].sort((left, right) => left.localeCompare(right)) };
}

export function calculateBlendedCapture(realizedPnl: number, premium: number): number | null {
  return isFiniteNumber(realizedPnl) && isFiniteNumber(premium) && premium > 0 ? realizedPnl / premium : null;
}

type HistoricalPositionMetric =
  | 'realizedPnl'
  | 'historicalPercentCaptured'
  | 'daysHeld'
  | 'realizedIrr'
  | 'entryIv'
  | 'entryVix'
  | 'priceAtExpiration'
  | 'finalOptionValue';

function derivedHistoricalPositionMetric(trade: PortfolioTrade, field: HistoricalPositionMetric): number | null | undefined {
  const metrics = (trade as PortfolioTrade & { positionMetrics?: Record<string, number | null> }).positionMetrics;
  return metrics && field in metrics ? metrics[field] : undefined;
}

export function historyOutcome(trade: PortfolioTrade): 'closed' | 'assigned' | 'expired_worthless' | 'expired_itm' | 'pending' {
  if (trade.status === 'closed') return 'closed';
  if (trade.status === 'assigned') return 'assigned';
  if (trade.status === 'expired_price_pending' || trade.resolutionType === 'expired_price_pending') return 'pending';
  if (trade.resolutionType === 'expired_itm') return 'expired_itm';
  return 'expired_worthless';
}

export function historyOutcomeLabel(trade: PortfolioTrade): string {
  const derived = (trade as PortfolioTrade & { outcomeLabel?: string }).outcomeLabel;
  if (derived) return derived;
  switch (historyOutcome(trade)) {
    case 'closed': return 'Closed Manually';
    case 'pending': return 'Expiration Price Pending';
    case 'expired_itm': return 'Expired ITM / Assignment Likely';
    case 'expired_worthless': return 'Expired Worthless';
    case 'assigned': {
      switch (assignmentHoldingOutcome(trade)) {
        case 'holding': return 'Assigned — Holding';
        case 'partially_sold': return 'Assigned — Partially Sold';
        case 'sold': return 'Assigned — Sold';
        default: return 'Assigned — Ownership/Disposition Unconfirmed';
      }
    }
  }
}

export function historyRealizedPnl(trade: PortfolioTrade): number | null {
  const derived = derivedHistoricalPositionMetric(trade, 'realizedPnl');
  if (derived !== undefined) return derived;
  const canonical = canonicalHistoricalRealizedPnl(trade);
  if (canonical != null || trade.assignment) return canonical;
  if ((trade.status === 'expired' || trade.status === 'assigned') && Number.isFinite(trade.realizedPnl)) return trade.realizedPnl!;
  return null;
}

export function historyPremium(trade: PortfolioTrade): number | null {
  return canonicalHistoricalPremium(trade)
    ?? (Number.isFinite(trade.premiumCollected) ? trade.premiumCollected! : calculatePremiumCollected(trade));
}

/** Canonical cash-secured historical notional; independent of current quotes. */
export function historyGrossRisk(trade: PortfolioTrade): number | null {
  return calculateEquityAtRisk(trade);
}

export function historyPercentCaptured(trade: PortfolioTrade): number | null {
  const derived = derivedHistoricalPositionMetric(trade, 'historicalPercentCaptured');
  if (derived !== undefined) return derived;
  if (trade.status === 'assigned' && getPortfolioAssignment(trade)) return null;
  const premium = historyPremium(trade);
  const realizedPnl = historyRealizedPnl(trade);
  if (isFiniteNumber(premium) && premium > 0 && isFiniteNumber(realizedPnl)) return realizedPnl / premium;
  return isFiniteNumber(trade.percentCaptured) ? trade.percentCaptured : null;
}

export function historyDaysHeld(trade: PortfolioTrade): number | null {
  const derived = derivedHistoricalPositionMetric(trade, 'daysHeld');
  if (derived !== undefined) return derived;
  const canonical = canonicalHistoricalDaysHeld(trade);
  if (canonical != null || trade.assignment) return canonical;
  if (Number.isFinite(trade.daysHeld)) return trade.daysHeld!;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(trade.soldDate)) return null;
  const end = trade.closeDate ?? trade.resolvedDate ?? trade.expiration;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(end)) return null;
  const days = Math.round((Date.parse(`${end}T00:00:00Z`) - Date.parse(`${trade.soldDate}T00:00:00Z`)) / 86_400_000);
  return Number.isFinite(days) && days >= 0 ? days : null;
}

export function historyRealizedIrr(trade: PortfolioTrade): number | null {
  const derived = derivedHistoricalPositionMetric(trade, 'realizedIrr');
  if (derived !== undefined) return derived;
  if (trade.assignment) return assignmentAnnualization(trade).value;
  const realizedPnl = historyRealizedPnl(trade);
  const grossRisk = historyGrossRisk(trade);
  const daysHeld = historyDaysHeld(trade);
  if (realizedPnl == null || grossRisk == null || grossRisk <= 0 || daysHeld == null || daysHeld <= 0) return null;
  const annualized = (realizedPnl / grossRisk) * (365 / daysHeld);
  return Number.isFinite(annualized) ? annualized : null;
}

function isIsoDate(value: string | null | undefined): value is string {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(`${value}T00:00:00Z`));
}

function aggregateCashFlows(cashFlows: HistoryCashFlow[]): HistoryCashFlow[] {
  const totals = new Map<string, number>();
  cashFlows.forEach(flow => totals.set(flow.date, (totals.get(flow.date) ?? 0) + flow.amount));
  return [...totals.entries()]
    .filter(([, amount]) => Math.abs(amount) > 1e-10)
    .map(([date, amount]) => ({ date, amount }))
    .sort((a, b) => a.date.localeCompare(b.date));
}

/**
 * General date-aware money-weighted return utility. It does not back any
 * canonical visible History yield or Realized AY metric.
 * Multiple/no-real roots intentionally fail closed.
 */
export function calculateXirr(cashFlows: HistoryCashFlow[]): number | null {
  if (cashFlows.some(flow => !isIsoDate(flow.date) || !isFiniteNumber(flow.amount))) return null;
  const flows = aggregateCashFlows(cashFlows);
  if (flows.length < 2 || !flows.some(flow => flow.amount < 0) || !flows.some(flow => flow.amount > 0)) return null;
  const origin = Date.parse(`${flows[0].date}T00:00:00Z`);
  const dated = flows.map(flow => ({ amount: flow.amount, years: (Date.parse(`${flow.date}T00:00:00Z`) - origin) / 86_400_000 / 365.25 }));
  if (dated[dated.length - 1].years <= 0) return null;
  const scale = dated.reduce((sum, flow) => sum + Math.abs(flow.amount), 0);
  const zeroTolerance = Math.max(1e-10, scale * 1e-11);
  const npvAtLogRate = (logRate: number) => dated.reduce((sum, flow) => sum + flow.amount * Math.exp(-logRate * flow.years), 0);
  const roots: number[] = [];
  const rememberRoot = (root: number) => {
    if (!roots.some(existing => Math.abs(existing - root) < 1e-7)) roots.push(root);
  };

  const minLogRate = -16;
  const maxLogRate = 16;
  const steps = 8192;
  let left = minLogRate;
  let leftValue = npvAtLogRate(left);
  for (let step = 1; step <= steps; step += 1) {
    const right = minLogRate + (maxLogRate - minLogRate) * step / steps;
    const rightValue = npvAtLogRate(right);
    if (Number.isFinite(leftValue) && Math.abs(leftValue) <= zeroTolerance) rememberRoot(left);
    if (Number.isFinite(rightValue) && Math.abs(rightValue) <= zeroTolerance) rememberRoot(right);
    if (Number.isFinite(leftValue) && Number.isFinite(rightValue) && leftValue * rightValue < 0) {
      let lower = left;
      let upper = right;
      let lowerValue = leftValue;
      for (let iteration = 0; iteration < 100; iteration += 1) {
        const middle = (lower + upper) / 2;
        const middleValue = npvAtLogRate(middle);
        if (Math.abs(middleValue) <= zeroTolerance) {
          lower = middle;
          upper = middle;
          break;
        }
        if (lowerValue * middleValue <= 0) {
          upper = middle;
        } else {
          lower = middle;
          lowerValue = middleValue;
        }
      }
      rememberRoot((lower + upper) / 2);
    }
    left = right;
    leftValue = rightValue;
  }
  if (roots.length !== 1) return null;
  const result = Math.expm1(roots[0]);
  return Number.isFinite(result) && result > -1 ? result : null;
}

/**
 * Legacy/general cash-flow helper retained for explicit XIRR analysis only.
 * It does not back any canonical visible History yield or Realized AY metric.
 */
export function buildHistoryRealizedCashFlows(trades: PortfolioTrade[]): HistoryCashFlow[] | null {
  const cashFlows: HistoryCashFlow[] = [];
  for (const trade of trades) {
    if (trade.assignment) return null; // This legacy single-terminal-cash-flow helper cannot represent multiple sales.
    const realizedPnl = historyRealizedPnl(trade);
    if (realizedPnl == null) continue;
    const netRisk = calculateNetCapitalAtRisk(trade);
    const resolvedDate = trade.closeDate ?? trade.resolvedDate ?? trade.expiration;
    if (!isFiniteNumber(netRisk) || netRisk <= 0 || !isIsoDate(trade.soldDate) || !isIsoDate(resolvedDate) || resolvedDate < trade.soldDate) return null;
    cashFlows.push(
      { date: trade.soldDate, amount: -netRisk },
      { date: resolvedDate, amount: netRisk + realizedPnl },
    );
  }
  return cashFlows.length ? aggregateCashFlows(cashFlows) : null;
}

function assignmentAnnualization(trade: PortfolioTrade) {
  const sales = deriveAssignedLotEconomics(trade, { mark: null })?.sales ?? [];
  let weight = 0;
  let total = 0;
  for (const sale of sales) {
    if (sale.annualizedReturn == null) continue;
    weight += sale.allocatedGrossRisk;
    total += sale.annualizedReturn * sale.allocatedGrossRisk;
  }
  return { weight, value: weight > 0 ? total / weight : null };
}

export function calculateHistoryTotalRealizedIrr(trades: PortfolioTrade[]): number | null {
  let total = 0;
  let weight = 0;
  for (const trade of trades) {
    const item = trade.assignment ? assignmentAnnualization(trade) : { value: historyRealizedIrr(trade), weight: historyGrossRisk(trade) };
    if (item.value == null || item.weight == null || item.weight <= 0) continue;
    total += item.value * item.weight;
    weight += item.weight;
  }
  return weight > 0 ? total / weight : null;
}

function calculateWeightedHistoryMetric(
  trades: PortfolioTrade[],
  valueFor: (trade: PortfolioTrade) => number | null,
  weightFor: (trade: PortfolioTrade) => number | null,
): number | null {
  let weightedTotal = 0;
  let knownWeight = 0;
  trades.forEach(trade => {
    const value = valueFor(trade);
    const weight = weightFor(trade);
    if (!isFiniteNumber(value) || !isFiniteNumber(weight) || weight <= 0) return;
    weightedTotal += value * weight;
    knownWeight += weight;
  });
  return knownWeight > 0 ? weightedTotal / knownWeight : null;
}

function calculateGrossRiskWeightedHistoryMetric(
  trades: PortfolioTrade[],
  valueFor: (trade: PortfolioTrade) => number | null,
): HistoryGrossRiskWeightedMetric {
  let totalGrossRisk = 0;
  let knownGrossRisk = 0;
  let weightedValue = 0;
  trades.forEach(trade => {
    const grossRisk = historyGrossRisk(trade);
    if (!isFiniteNumber(grossRisk) || grossRisk <= 0) return;
    totalGrossRisk += grossRisk;
    const value = valueFor(trade);
    if (!isFiniteNumber(value)) return;
    knownGrossRisk += grossRisk;
    weightedValue += value * grossRisk;
  });
  return {
    value: knownGrossRisk > 0 ? weightedValue / knownGrossRisk : null,
    coverage: totalGrossRisk > 0 ? knownGrossRisk / totalGrossRisk : null,
    knownGrossRisk,
    totalGrossRisk,
  };
}

export function calculateHistoryWeightedEntryDelta(trades: PortfolioTrade[]): HistoryGrossRiskWeightedMetric {
  return calculateGrossRiskWeightedHistoryMetric(
    trades,
    trade => isValidEntryDelta(trade.entryDelta) ? trade.entryDelta : null,
  );
}

export function historyEntryIv(trade: PortfolioTrade): number | null {
  const derived = derivedHistoricalPositionMetric(trade, 'entryIv');
  if (derived !== undefined) return derived;
  return isValidEntryIv(trade.entryIv) ? trade.entryIv! : null;
}

export function calculateHistoryWeightedEntryIv(trades: PortfolioTrade[]): HistoryGrossRiskWeightedMetric {
  return calculateGrossRiskWeightedHistoryMetric(trades, historyEntryIv);
}

/**
 * Canonical numeric aggregates for any History group. Group identity never changes
 * the formulas: exposure and yield metrics use Gross Risk,
 * and captured premium uses Premium so its weighted value reconciles to group P&L.
 */
export function buildHistoryGroupAggregates(rows: PortfolioTrade[]): HistoryGroupAggregates {
  // Contract rows contain weighted projections with metric-specific missing
  // coverage. Reweight the original lots, never those partial averages by the
  // entire contract's Gross Risk or Premium. Keep the displayed row count.
  const trades = rows.flatMap(row => {
    const lots = (row as PortfolioTrade & { lots?: PortfolioTrade[] }).lots;
    return Array.isArray(lots) ? lots : [row];
  });
  const realized = trades.map(historyRealizedPnl);
  const realizedPnlValues = realized.filter(isFiniteNumber);
  const missingAssignment = trades.some((trade, index) => trade.status === 'assigned' && realized[index] == null);
  const entryVix = calculateGrossRiskWeightedHistoryMetric(trades, historyEntryVix);
  const entryDelta = calculateHistoryWeightedEntryDelta(trades);
  const entryIv = calculateHistoryWeightedEntryIv(trades);
  return {
    tradeCount: rows.length,
    contractCount: trades.reduce((sum, trade) => sum + trade.contracts, 0),
    grossRisk: trades.map(historyGrossRisk).filter(isFiniteNumber).reduce((sum, value) => sum + value, 0),
    premium: trades.map(historyPremium).filter(isFiniteNumber).reduce((sum, value) => sum + value, 0),
    realizedPnl: !missingAssignment && realizedPnlValues.length > 0 ? realizedPnlValues.reduce((sum, value) => sum + value, 0) : null,
    weightedAverageDaysHeld: calculateGrossRiskWeightedHistoryMetric(trades, historyDaysHeld).value,
    weightedAverageNy: calculateGrossRiskWeightedHistoryMetric(trades, historyEntryNominalYield).value,
    weightedAverageAy: calculateGrossRiskWeightedHistoryMetric(trades, calculateOriginalAnnualizedYield).value,
    weightedAverageEntryVix: entryVix.value,
    entryVixCoverage: entryVix.coverage,
    weightedAverageEntryDelta: entryDelta.value,
    entryDeltaCoverage: entryDelta.coverage,
    weightedAverageEntryIv: entryIv.value,
    entryIvCoverage: entryIv.coverage,
    weightedAverageRealizedIrr: calculateHistoryTotalRealizedIrr(trades),
    weightedAveragePercentCaptured: calculateWeightedHistoryMetric(trades, historyPercentCaptured, historyPremium),
  };
}

export function calculateTotalHistoricalNotional(trades: PortfolioTrade[]): number | null {
  if (trades.length === 0) return null;
  return trades.reduce((sum, trade) => sum + (historyGrossRisk(trade) ?? 0), 0);
}

export function historyEntryNominalYield(trade: PortfolioTrade): number | null {
  return calculateOriginalNominalYield(trade);
}

export function historyEntryVix(trade: PortfolioTrade): number | null {
  const derived = derivedHistoricalPositionMetric(trade, 'entryVix');
  if (derived !== undefined) return derived;
  return isFiniteNumber(trade.entryVixClose) ? trade.entryVixClose : null;
}

export function historyPriceAtExpiration(trade: PortfolioTrade): number | null {
  const derived = derivedHistoricalPositionMetric(trade, 'priceAtExpiration');
  if (derived !== undefined) return derived;
  if (trade.assignment && trade.assignment.date !== (trade.expirationCloseDate ?? trade.expiration)) return null;
  if (trade.status === 'closed' && isFiniteNumber(trade.closeUnderlyingPrice)) return trade.closeUnderlyingPrice;
  return isFiniteNumber(trade.expirationClosePrice) ? trade.expirationClosePrice : null;
}

export function historyFinalValue(trade: PortfolioTrade): number | null {
  const derived = derivedHistoricalPositionMetric(trade, 'finalOptionValue');
  if (derived !== undefined) return derived;
  if (trade.assignment) return null;
  const canonical = canonicalHistoricalFinalOptionValue(trade);
  if (canonical != null) return canonical;
  if (isFiniteNumber(trade.finalOptionValue)) return trade.finalOptionValue;
  return trade.status === 'closed' && isFiniteNumber(trade.closePrice) ? trade.closePrice * trade.contracts * 100 : null;
}

function historyGroupIdentity(trade: PortfolioTrade, mode: Exclude<HistoryGroupMode, 'none'>): { key: string; label: string } {
  if (mode === 'underlying') {
    const ticker = trade.ticker.trim().toUpperCase();
    return ticker ? { key: ticker, label: ticker } : { key: 'unknown', label: 'Unknown' };
  }
  if (!isIsoDate(trade.expiration)) return { key: 'unknown', label: 'Unknown' };
  return mode === 'year'
    ? { key: trade.expiration.slice(0, 4), label: trade.expiration.slice(0, 4) }
    : { key: trade.expiration, label: trade.expiration };
}

export function buildHistoryGroups(trades: PortfolioTrade[], mode: HistoryGroupMode): HistoryGroup[] {
  const buckets = new Map<string, { label: string; trades: PortfolioTrade[] }>();
  if (mode === 'none') buckets.set('all', { label: 'All History', trades: [...trades] });
  else trades.forEach(trade => {
    const identity = historyGroupIdentity(trade, mode);
    const bucket = buckets.get(identity.key) ?? { label: identity.label, trades: [] };
    bucket.trades.push(trade);
    buckets.set(identity.key, bucket);
  });
  const groups = [...buckets.entries()].map(([key, bucket]) => ({
    key,
    label: bucket.label,
    trades: bucket.trades,
    ...buildHistoryGroupAggregates(bucket.trades),
  }));
  return groups.sort((a, b) => {
    if (a.key === 'unknown') return 1;
    if (b.key === 'unknown') return -1;
    return mode === 'underlying' || mode === 'none' ? a.label.localeCompare(b.label) : b.key.localeCompare(a.key);
  });
}

export function filterHistoryTrades(trades: PortfolioTrade[], outcome: HistoryOutcome): PortfolioTrade[] {
  return outcome === 'all' ? trades : trades.filter(trade => historyOutcome(trade) === outcome || assignmentHoldingOutcome(trade) === outcome);
}

export function buildHistoryAnalytics(trades: PortfolioTrade[]) {
  const resolved = trades.map(trade => ({ trade, pnl: historyRealizedPnl(trade), premium: historyPremium(trade), days: historyDaysHeld(trade) })).filter(item => item.pnl != null);
  const realizedPnl = resolved.reduce((sum, item) => sum + item.pnl!, 0);
  const premiumCollected = resolved.reduce((sum, item) => sum + (item.premium ?? 0), 0);
  const options = resolved.filter(item => !item.trade.assignment);
  const optionCapture = calculateBlendedCapture(options.reduce((sum, item) => sum + item.pnl!, 0),
    options.reduce((sum, item) => sum + (item.premium ?? 0), 0));
  const dayValues = resolved.map(item => item.days).filter((value): value is number => value != null);
  const counts = { expired_worthless: 0, closed: 0, expired_itm: 0, assigned: 0 };
  trades.forEach(trade => {
    if (trade.status === 'assigned') counts.assigned += 1;
  });
  resolved.forEach(({ trade }) => {
    const outcome = historyOutcome(trade);
    if (outcome === 'expired_worthless' || outcome === 'expired_itm' || outcome === 'closed') counts[outcome] += 1;
  });
  const totalOutcomes = Object.values(counts).reduce((sum, value) => sum + value, 0);
  const originalAyItems = resolved.map(item => calculateOriginalAnnualizedYield(item.trade)).filter((value): value is number => value != null);
  const entryDelta = calculateHistoryWeightedEntryDelta(trades);
  const entryIv = calculateHistoryWeightedEntryIv(trades);
  return {
    resolvedTrades: resolved.length,
    realizedPnl: resolved.length ? realizedPnl : null,
    premiumCollected: resolved.length ? premiumCollected : null,
    blendedCapture: optionCapture,
    averageDaysHeld: dayValues.length ? dayValues.reduce((sum, value) => sum + value, 0) / dayValues.length : null,
    averageOriginalAy: originalAyItems.length ? originalAyItems.reduce((sum, value) => sum + value, 0) / originalAyItems.length : null,
    totalRealizedIrr: calculateHistoryTotalRealizedIrr(trades),
    weightedAverageEntryDelta: entryDelta.value,
    entryDeltaCoverage: entryDelta.coverage,
    weightedAverageEntryIv: entryIv.value,
    entryIvCoverage: entryIv.coverage,
    totalHistoricalNotional: calculateTotalHistoricalNotional(trades),
    counts,
    percentages: Object.fromEntries(Object.entries(counts).map(([key, value]) => [key, totalOutcomes ? value / totalOutcomes : 0])) as Record<keyof typeof counts, number>,
  };
}

function finalCalendarDay(year: number, monthIndex: number): number {
  return new Date(Date.UTC(year, monthIndex + 1, 0)).getUTCDate();
}

const MONTH_LABEL_FORMATTER = new Intl.DateTimeFormat('en-US', { month: 'short', timeZone: 'UTC' });

/** Shared calendar-period identity for History charts; callers supply their cohort date. */
export function historyPeriodIdentity(expiration: string, period: RealizedPnlPeriod) {
  const year = Number(expiration.slice(0, 4));
  const monthIndex = Number(expiration.slice(5, 7)) - 1;
  if (period === 'year') return {
    periodKey: String(year),
    label: String(year),
    startDate: `${year}-01-01`,
    endDate: `${year}-12-31`,
  };
  if (period === 'quarter') {
    const quarter = Math.floor(monthIndex / 3) + 1;
    const startMonth = (quarter - 1) * 3;
    const endMonth = startMonth + 2;
    return {
      periodKey: `${year}-Q${quarter}`,
      label: `Q${quarter} '${String(year).slice(2)}`,
      startDate: `${year}-${String(startMonth + 1).padStart(2, '0')}-01`,
      endDate: `${year}-${String(endMonth + 1).padStart(2, '0')}-${String(finalCalendarDay(year, endMonth)).padStart(2, '0')}`,
    };
  }
  const month = String(monthIndex + 1).padStart(2, '0');
  const date = new Date(Date.UTC(year, monthIndex, 1));
  return {
    periodKey: `${year}-${month}`,
    label: `${MONTH_LABEL_FORMATTER.format(date)} '${String(year).slice(2)}`,
    startDate: `${year}-${month}-01`,
    endDate: `${year}-${month}-${String(finalCalendarDay(year, monthIndex)).padStart(2, '0')}`,
  };
}

/** Expiration cohorts retain option identity. Only completed share sales contribute to their P&L. */
export function buildExpirationPeriodRealizedPnl(
  trades: readonly PortfolioTrade[], period: RealizedPnlPeriod,
): ExpirationPeriodRealizedPnl[] {
  const buckets = new Map<string, { identity: ReturnType<typeof historyPeriodIdentity>;
    tradeCount: number; premium: number; pnl: number; optionPnl: number; optionPremium: number }>();
  for (const trade of trades) {
    if (!isIsoDate(trade.expiration) || (trade.assignment && !trade.assignment.events.some(event => event.kind === 'sale'))) continue;
    const pnl = historyRealizedPnl(trade);
    if (pnl == null) continue;
    const identity = historyPeriodIdentity(trade.expiration, period);
    const bucket = buckets.get(identity.periodKey) ?? { identity, tradeCount: 0, premium: 0, pnl: 0, optionPnl: 0, optionPremium: 0 };
    const premium = historyPremium(trade) ?? 0;
    bucket.tradeCount++;
    bucket.premium += premium;
    bucket.pnl += pnl;
    if (!trade.assignment) {
      bucket.optionPremium += premium;
      bucket.optionPnl += pnl;
    }
    buckets.set(identity.periodKey, bucket);
  }
  return [...buckets.values()].sort((a, b) => a.identity.startDate.localeCompare(b.identity.startDate))
    .map(b => ({ ...b.identity, tradeCount: b.tradeCount, trades: b.tradeCount, premium: b.premium,
      premiumCollected: b.premium, realizedPnl: b.pnl, captured: calculateBlendedCapture(b.optionPnl, b.optionPremium) }));
}

export function buildRealizedHistoryChartScale(values: readonly (number | null | undefined)[]): RealizedPnlChartScale {
  const finite = values.filter(isFiniteNumber);
  const rawMin = Math.min(0, ...finite);
  const rawMax = Math.max(0, ...finite);
  const rawSpan = rawMax - rawMin;
  const reference = rawSpan > 0 ? rawSpan : Math.max(Math.abs(rawMax), Math.abs(rawMin), 1);
  const padding = reference * 0.16;
  const min = rawMin - padding;
  const max = rawMax + padding;
  return { min, max, zeroRatio: (max - 0) / (max - min) };
}

/** Backward-compatible export for existing callers and tests. */
export const buildRealizedPnlChartScale = buildRealizedHistoryChartScale;

export function getRealizedHistoryMetricValue(
  bucket: ExpirationPeriodRealizedPnl,
  metric: RealizedHistoryMetric,
): number | null {
  return metric === 'realizedPnl' ? bucket.realizedPnl : bucket.captured;
}

/** Backward-compatible month view; new callers should use buildExpirationPeriodRealizedPnl. */
export function buildMonthlyRealizedPnl(trades: PortfolioTrade[]) {
  return buildExpirationPeriodRealizedPnl(trades, 'month').map(bucket => ({
    month: bucket.periodKey,
    trades: bucket.tradeCount,
    premiumCollected: bucket.premium,
    realizedPnl: bucket.realizedPnl,
  }));
}
