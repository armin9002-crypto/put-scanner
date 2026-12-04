import { isFiniteNumber } from './optionMetrics.ts';
import { assignmentDaysBetween, deriveAssignedLotEconomics } from './portfolioAssignment.ts';
import { buildHistoricalContractPositions } from './portfolioContractPositions.ts';
import {
  buildHistoryGroupAggregates,
  historyDaysHeld,
  historyGrossRisk,
  historyPeriodIdentity,
  historyPremium,
  historyRealizedIrr,
  historyRealizedPnl,
  type HistoryGroupMode,
  type RealizedPnlPeriod,
} from './portfolioHistoryAnalytics.ts';
import type { PortfolioTrade } from './portfolioStorage.ts';

export interface AssignedShareStrategyOptions { marketDate?: string; today?: string }

interface AssignedShareStrategyReadOptions extends AssignedShareStrategyOptions {
  readLot?: (trade: PortfolioTrade) => AssignedShareStrategyLot;
}

export interface AssignedShareStrategyLot {
  trade: PortfolioTrade;
  kind: 'ordinary' | 'assigned' | 'unconfirmed';
  pnl: number | null;
  premium: number | null;
  pnlOverPremium: number | null;
  daysHeld: number | null;
  ay: number | null;
  grossRisk: number | null;
  staleAsOf: string | null;
  remainingEconomicBasis: number | null;
  marketValue: number | null;
  unrealizedPnl: number | null;
}

export interface AssignedShareStrategySummary {
  lotCount: number;
  pnlCount: number;
  ayCount: number;
  incompleteLots: number;
  pnl: number | null;
  coveredPnl: number | null;
  premium: number | null;
  pnlOverPremium: number | null;
  daysHeld: number | null;
  ay: number | null;
  staleAsOf: string | null;
  remainingEconomicBasis: number | null;
  marketValue: number | null;
  unrealizedPnl: number | null;
}

export interface AssignedShareStrategyRow extends AssignedShareStrategySummary {
  lots: AssignedShareStrategyLot[];
  complete: boolean;
}

export interface AssignedShareStrategyCohort extends AssignedShareStrategySummary {
  periodKey: string;
  label: string;
  startDate: string;
  endDate: string;
  tradeCount: number;
  unallocated: boolean;
}

const isoDate = (value: unknown): value is string => typeof value === 'string'
  && /^\d{4}-\d{2}-\d{2}$/.test(value)
  && Number.isFinite(Date.parse(`${value}T00:00:00Z`));

function sourceLots(row: PortfolioTrade): PortfolioTrade[] {
  const lots = (row as PortfolioTrade & { lots?: PortfolioTrade[] }).lots;
  return Array.isArray(lots) ? lots : [row];
}

function weighted(values: Array<{ value: number | null; weight: number | null }>) {
  let numerator = 0;
  let denominator = 0;
  for (const { value, weight } of values) {
    if (!isFiniteNumber(value) || !isFiniteNumber(weight) || weight <= 0) continue;
    numerator += value * weight;
    denominator += weight;
  }
  return denominator > 0 ? numerator / denominator : null;
}

function premiumRelative(pnl: number | null, premium: number | null) {
  return pnl != null && premium != null && premium > 0 ? pnl / premium : null;
}

function latestDate(dates: Array<string | null | undefined>) {
  const valid = dates.filter(isoDate).sort();
  return valid[valid.length - 1] ?? null;
}

function earliestDate(dates: Array<string | null | undefined>) {
  return dates.filter(isoDate).sort()[0] ?? null;
}

/** One canonical lot. It deliberately leaves ordinary History methodology untouched. */
export function deriveAssignedShareStrategyLot(
  trade: PortfolioTrade,
  options: AssignedShareStrategyOptions = {},
): AssignedShareStrategyLot {
  const grossRisk = historyGrossRisk(trade);
  const premium = historyPremium(trade);

  // Legacy assigned status is not proof of ownership or a completed equity lifecycle.
  if (trade.status === 'assigned' && !trade.assignment) {
    return unknownLot(trade, premium, grossRisk);
  }

  if (!trade.assignment) {
    const pnl = historyRealizedPnl(trade);
    return {
      trade,
      kind: 'ordinary',
      pnl,
      premium,
      pnlOverPremium: premiumRelative(pnl, premium),
      daysHeld: historyDaysHeld(trade),
      ay: historyRealizedIrr(trade),
      grossRisk,
      staleAsOf: null,
      remainingEconomicBasis: null,
      marketValue: null,
      unrealizedPnl: null,
    };
  }

  const economics = deriveAssignedLotEconomics(trade, options);
  if (!economics) return unknownLot(trade, premium, grossRisk);

  const latestSale = latestDate(economics.sales.map(sale => sale.date));
  const markDate = economics.mark?.basisDate ?? null;
  // A pre-sale mark has no evidence for the remaining, post-sale capital slice.
  const currentSliceCovered = economics.remainingShares === 0
    || (markDate != null && (latestSale == null || markDate >= latestSale));
  const valuationDate = economics.remainingShares === 0 ? latestSale : currentSliceCovered ? markDate : null;
  const duration = valuationDate ? assignmentDaysBetween(trade.soldDate, valuationDate) : null;
  const remainingGrossRisk = grossRisk == null ? null
    : grossRisk - economics.sales.reduce((sum, sale) => sum + sale.allocatedGrossRisk, 0);
  const remainingAy = economics.remainingShares > 0 && currentSliceCovered
    && economics.unrealizedPnl != null && remainingGrossRisk != null && remainingGrossRisk > 0
    && duration != null && duration > 0
    ? economics.unrealizedPnl / remainingGrossRisk * 365 / duration
    : null;

  const salesAnnualizable = economics.sales.every(sale => sale.annualizedReturn != null);
  const activeCapitalAnnualizable = economics.remainingShares === 0 || remainingAy != null;
  const ay = salesAnnualizable && activeCapitalAnnualizable
    ? weighted([
      ...economics.sales.map(sale => ({ value: sale.annualizedReturn, weight: sale.allocatedGrossRisk })),
      ...(economics.remainingShares > 0 ? [{ value: remainingAy, weight: remainingGrossRisk }] : []),
    ])
    : null;
  const pnl = currentSliceCovered ? economics.combinedPnl : null;

  return {
    trade,
    kind: 'assigned',
    pnl,
    premium,
    pnlOverPremium: premiumRelative(pnl, premium),
    // A same-day sale has a meaningful duration of zero; only its AY is unavailable.
    daysHeld: duration,
    ay,
    grossRisk,
    staleAsOf: economics.mark?.stale && currentSliceCovered ? markDate : null,
    remainingEconomicBasis: economics.remainingEconomicBasis,
    marketValue: currentSliceCovered ? economics.marketValue : null,
    unrealizedPnl: currentSliceCovered ? economics.unrealizedPnl : null,
  };
}

function unknownLot(trade: PortfolioTrade, premium: number | null, grossRisk: number | null): AssignedShareStrategyLot {
  return {
    trade,
    kind: 'unconfirmed',
    pnl: null,
    premium,
    pnlOverPremium: null,
    daysHeld: null,
    ay: null,
    grossRisk,
    staleAsOf: null,
    remainingEconomicBasis: null,
    marketValue: null,
    unrealizedPnl: null,
  };
}

/** The sole aggregation path for table rows, groups, summary cards, and cohorts. */
export function aggregateAssignedShareStrategy(lots: readonly AssignedShareStrategyLot[]): AssignedShareStrategySummary {
  const complete = lots.every(lot => lot.pnl != null);
  const knownPnl = lots.filter(lot => lot.pnl != null);
  const completeAy = complete && lots.every(lot => lot.ay != null);
  const completeDays = complete && lots.every(lot => lot.daysHeld != null);
  const completePremium = lots.every(lot => lot.premium != null && lot.premium >= 0);
  const assigned = lots.filter(lot => lot.kind !== 'ordinary');
  const sumIfComplete = (field: 'remainingEconomicBasis' | 'marketValue' | 'unrealizedPnl') =>
    assigned.every(lot => lot[field] != null)
      ? assigned.reduce((sum, lot) => sum + (lot[field] ?? 0), 0)
      : null;
  const pnl = complete ? knownPnl.reduce((sum, lot) => sum + lot.pnl!, 0) : null;
  const premium = completePremium ? lots.reduce((sum, lot) => sum + lot.premium!, 0) : null;

  return {
    lotCount: lots.length,
    pnlCount: knownPnl.length,
    ayCount: lots.filter(lot => lot.ay != null).length,
    incompleteLots: lots.length - knownPnl.length,
    pnl,
    coveredPnl: knownPnl.length ? knownPnl.reduce((sum, lot) => sum + lot.pnl!, 0) : null,
    premium,
    pnlOverPremium: premiumRelative(pnl, premium),
    daysHeld: completeDays ? weighted(lots.map(lot => ({ value: lot.daysHeld, weight: lot.grossRisk }))) : null,
    ay: completeAy ? weighted(lots.map(lot => ({ value: lot.ay, weight: lot.grossRisk }))) : null,
    staleAsOf: earliestDate(lots.map(lot => lot.staleAsOf)),
    remainingEconomicBasis: sumIfComplete('remainingEconomicBasis'),
    marketValue: sumIfComplete('marketValue'),
    unrealizedPnl: sumIfComplete('unrealizedPnl'),
  };
}

/** Reuse the marked lot values across one filtered History population and valuation date. */
export function prepareAssignedShareStrategy(rows: readonly PortfolioTrade[], options: AssignedShareStrategyOptions): AssignedShareStrategyReadOptions {
  const byTrade = new Map(rows.flatMap(sourceLots).map(lot => [lot, deriveAssignedShareStrategyLot(lot, options)]));
  return { ...options, readLot: trade => byTrade.get(trade) ?? deriveAssignedShareStrategyLot(trade, options) };
}

function readStrategyLot(trade: PortfolioTrade, options: AssignedShareStrategyReadOptions): AssignedShareStrategyLot {
  return options.readLot?.(trade) ?? deriveAssignedShareStrategyLot(trade, options);
}

export function deriveAssignedShareStrategyRow(row: PortfolioTrade, options: AssignedShareStrategyReadOptions = {}): AssignedShareStrategyRow {
  const lots = sourceLots(row).map(lot => readStrategyLot(lot, options));
  return { lots, complete: lots.every(lot => lot.pnl != null), ...aggregateAssignedShareStrategy(lots) };
}

export function buildAssignedShareStrategyAggregates(rows: readonly PortfolioTrade[], options: AssignedShareStrategyReadOptions = {}) {
  return aggregateAssignedShareStrategy(rows.flatMap(sourceLots).map(lot => readStrategyLot(lot, options)));
}

/** Assigned lots use assignment cohorts; an unconfirmed assignment has no date evidence. */
export function buildAssignedShareStrategyCohorts(rows: readonly PortfolioTrade[], period: RealizedPnlPeriod, options: AssignedShareStrategyReadOptions = {}): AssignedShareStrategyCohort[] {
  const buckets = new Map<string, { identity: ReturnType<typeof historyPeriodIdentity> | null; lots: AssignedShareStrategyLot[] }>();
  for (const trade of rows.flatMap(sourceLots)) {
    const cohortDate = trade.status === 'assigned' ? trade.assignment?.date ?? null : trade.expiration;
    const identity = isoDate(cohortDate) ? historyPeriodIdentity(cohortDate, period) : null;
    const key = identity?.periodKey ?? 'unknown';
    const bucket = buckets.get(key) ?? { identity, lots: [] };
    bucket.lots.push(readStrategyLot(trade, options));
    buckets.set(key, bucket);
  }
  return [...buckets.entries()].map(([key, bucket]) => ({
    ...(bucket.identity ?? { periodKey: key, label: 'Unallocated', startDate: '', endDate: '' }),
    tradeCount: bucket.lots.length,
    unallocated: bucket.identity == null,
    ...aggregateAssignedShareStrategy(bucket.lots),
  })).sort((left, right) => left.unallocated ? 1 : right.unallocated ? -1 : left.startDate.localeCompare(right.startDate));
}

export function hasConfirmedAssignedHolding(rows: readonly PortfolioTrade[], options: AssignedShareStrategyOptions = {}) {
  return rows.flatMap(sourceLots).some(trade => {
    const economics = trade.assignment ? deriveAssignedLotEconomics(trade, { ...options, mark: null }) : null;
    return economics != null && economics.remainingShares > 0;
  });
}

/** Rebuild contract rows after per-lot strategy-year grouping. */
export function buildAssignedShareStrategyGroups(rows: readonly PortfolioTrade[], mode: HistoryGroupMode, options: AssignedShareStrategyReadOptions = {}) {
  const buckets = new Map<string, { label: string; lots: PortfolioTrade[] }>();
  for (const lot of rows.flatMap(sourceLots)) {
    const groupDate = mode === 'year' && lot.status === 'assigned' ? lot.assignment?.date ?? null : lot.expiration;
    const key = mode === 'none' ? 'all'
      : mode === 'underlying' ? lot.ticker.trim().toUpperCase() || 'unknown'
        : isoDate(groupDate) ? mode === 'year' ? groupDate.slice(0, 4) : lot.expiration : 'unknown';
    const label = key === 'all' ? 'All History' : key === 'unknown' ? 'Unknown' : key;
    const bucket = buckets.get(key) ?? { label, lots: [] };
    bucket.lots.push(lot);
    buckets.set(key, bucket);
  }
  return [...buckets.entries()].map(([key, bucket]) => {
    const trades = buildHistoricalContractPositions(bucket.lots);
    return { key, label: bucket.label, trades, ...buildHistoryGroupAggregates(trades), strategy: buildAssignedShareStrategyAggregates(bucket.lots, options) };
  }).sort((left, right) => left.key === 'unknown' ? 1 : right.key === 'unknown' ? -1
    : mode === 'underlying' || mode === 'none' ? left.label.localeCompare(right.label) : right.key.localeCompare(left.key));
}
