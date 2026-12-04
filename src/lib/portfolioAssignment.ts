import { calculatePremiumCollected } from './portfolioMetrics.ts';
import { usMarketDateIso } from './portfolioEntryDelta.ts';
import { elapsedUsEquityTradingSessions } from './usMarketCalendar.ts';
import type { PortfolioTrade } from './portfolioStorage.ts';

export type PortfolioAssignmentEvent =
  | { kind: 'sale'; date: string; shares: number; price: number; fees: number }
  | { kind: 'split'; date: string; numerator: number; denominator: number };

export interface PortfolioAssignment {
  date: string | null;
  acquiredShares: number;
  grossCost: number;
  acquisitionFees: number;
  basisConfirmedThrough: string;
  events: PortfolioAssignmentEvent[];
}

export interface AssignmentMark {
  price: number;
  observedAt: string;
  basisDate: string;
  stale: boolean;
  /** Transient provider-evidence coverage; never a user-confirmed basis date. */
  basisVerifiedThrough?: string;
  basisAnchor?: string;
  basisRevision?: string;
  basisTicker?: string;
  /** Current shares / recorded shares for an unambiguous provider split. */
  basisShareMultiplier?: number;
  derivedSplits?: Array<{ date: string; numerator: number; denominator: number }>;
}

type AssignmentDates = { soldDate?: string; expiration?: string; today?: string; allowUnknownDate?: boolean };
type MarketCoverage = 'unavailable' | 'incompatible' | 'uncovered' | 'available';

export function isAssignmentIsoDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const timestamp = Date.parse(value + 'T00:00:00Z');
  return Number.isFinite(timestamp) && new Date(timestamp).toISOString().slice(0, 10) === value;
}

function money(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

function whole(value: number) {
  return Number.isSafeInteger(value) && value > 0;
}

export function assignmentDaysBetween(start: string, end: string) {
  return (Date.parse(end + 'T00:00:00Z') - Date.parse(start + 'T00:00:00Z')) / 86_400_000;
}

// Only floating-point dust around a full disposal is snapped to zero.
// The same rule drives validation, premium allocation and quote eligibility.
function afterSale(shares: number, sold: number) {
  const balance = shares - sold;
  return Math.abs(balance) <= Number.EPSILON * 4 * Math.max(shares, sold) ? 0 : balance;
}

export function validatePortfolioAssignment(assignment: PortfolioAssignment, dates: AssignmentDates = {}) {
  const errors: string[] = [];
  if (!assignment || !whole(assignment.acquiredShares) || !money(assignment.grossCost) || assignment.grossCost === 0
    || !money(assignment.acquisitionFees) || !Number.isFinite(assignment.grossCost + assignment.acquisitionFees)) {
    errors.push('Enter the acquired share quantity, positive gross cost and acquisition fees from the broker.');
  }
  const date = assignment?.date;
  if (!(date === null && dates.allowUnknownDate) && (!isAssignmentIsoDate(date)
    || (dates.expiration && date > dates.expiration) || (dates.soldDate && date < dates.soldDate)
    || (dates.today && date > dates.today))) {
    errors.push('Assignment must fall between the put sale and expiration and be on or before today.');
  }
  let shares = assignment?.acquiredShares;
  let lastDate = date ?? dates.soldDate ?? '';
  if (!Array.isArray(assignment?.events)) errors.push('A dated disposition and split history is required.');
  for (const event of Array.isArray(assignment?.events) ? assignment.events : []) {
    if (!event || !isAssignmentIsoDate(event.date) || event.date < lastDate || shares <= 0) {
      errors.push('Enter events in execution order while shares are held.');
      break;
    }
    lastDate = event.date;
    if (event.kind === 'split') {
      if (!whole(event.numerator) || !whole(event.denominator) || event.numerator === event.denominator) {
        errors.push('Enter the broker-confirmed new-to-old split ratio.');
        break;
      }
      shares = shares * event.numerator / event.denominator;
    } else if (event.kind === 'sale') {
      if (!money(event.shares) || event.shares <= 0 || !money(event.price) || !money(event.fees)
        || !Number.isFinite(event.price * event.shares)) {
        errors.push('Each sale requires shares, execution price and fees.');
        break;
      }
      shares = afterSale(shares, event.shares);
    } else {
      errors.push('Unrecognized share event.');
      break;
    }
    if (!Number.isFinite(shares) || shares < 0 || shares > Number.MAX_SAFE_INTEGER) {
      errors.push('The event exceeds the available share balance.');
      break;
    }
  }
  if (!isAssignmentIsoDate(assignment?.basisConfirmedThrough) || assignment.basisConfirmedThrough < lastDate
    || (dates.today && assignment.basisConfirmedThrough > dates.today)) {
    errors.push('Confirm share and split history through a date covering every event, on or before today.');
  }
  return { valid: errors.length === 0, errors, remainingShares: errors.length ? null : shares };
}

export function getPortfolioAssignment(trade: PortfolioTrade) {
  return trade.status === 'assigned' ? trade.assignment ?? null : null;
}

export interface AssignmentSaleEconomics {
  date: string;
  shares: number;
  grossProceeds: number;
  netProceeds: number;
  allocatedEconomicBasis: number;
  allocatedGrossRisk: number;
  realizedPnl: number;
  investmentHoldingDays: number;
  assignmentHoldingDays: number | null;
  annualizedReturn: number | null;
}

/** Provider proof is atomic. Keep the ordered split list and its multiplier together. */
export function hasConsistentAssignmentProof(mark: AssignmentMark) {
  const hasProof = [mark.basisVerifiedThrough, mark.basisAnchor, mark.basisTicker, mark.basisRevision,
    mark.basisShareMultiplier, mark.derivedSplits].some(value => value !== undefined);
  if (!hasProof) return true;
  if (mark.basisVerifiedThrough !== mark.basisDate || !isAssignmentIsoDate(mark.basisAnchor)
    || mark.basisAnchor >= mark.basisDate || !mark.basisTicker || !mark.basisRevision
    || (mark.derivedSplits !== undefined && !Array.isArray(mark.derivedSplits))) return false;
  let priorDate = mark.basisAnchor;
  let multiplier = 1;
  for (const split of mark.derivedSplits ?? []) {
    if (!split || !isAssignmentIsoDate(split.date) || split.date <= priorDate || split.date > mark.basisDate
      || !whole(split.numerator) || !whole(split.denominator) || split.numerator === split.denominator) return false;
    priorDate = split.date;
    multiplier *= split.numerator / split.denominator;
  }
  return Number.isFinite(multiplier) && multiplier > 0 && mark.basisShareMultiplier === multiplier;
}

export function assessAssignmentMark(mark: AssignmentMark | null, assignment: PortfolioAssignment, expiration: string, marketDate: string, trade?: Pick<PortfolioTrade, 'updatedAt' | 'ticker'>): MarketCoverage {
  if (!mark) return 'unavailable';
  if (!money(mark.price) || mark.price <= 0 || !isAssignmentIsoDate(mark.basisDate)
    || !Number.isFinite(Date.parse(mark.observedAt)) || usMarketDateIso(mark.observedAt) !== mark.basisDate
    || mark.basisDate > marketDate || !hasConsistentAssignmentProof(mark)) return 'incompatible';
  let basisFrom = assignment.date ?? [expiration, assignment.basisConfirmedThrough, assignment.events[0]?.date ?? expiration].sort()[0];
  // A quote before the newest recorded sale/split cannot value the remaining
  // holding, even if its price basis would otherwise be compatible.
  for (const event of assignment.events) basisFrom = event.date;
  if (mark.basisDate < basisFrom) return 'incompatible';
  const verifiedThrough = mark.basisVerifiedThrough;
  if (verifiedThrough != null || mark.basisShareMultiplier != null || mark.derivedSplits != null) {
    if (!trade || verifiedThrough !== mark.basisDate || mark.basisAnchor !== assignment.basisConfirmedThrough
      || mark.basisRevision !== trade.updatedAt || mark.basisTicker !== trade.ticker
      || !Number.isFinite(mark.basisShareMultiplier) || (mark.basisShareMultiplier ?? 0) <= 0) return 'incompatible';
  }
  return mark.basisDate > assignment.basisConfirmedThrough && verifiedThrough == null ? 'uncovered' : 'available';
}

export function deriveAssignedLotEconomics(
  trade: PortfolioTrade, options: { marketDate?: string; mark?: AssignmentMark | null; today?: string } = {},
) {
  const assignment = getPortfolioAssignment(trade);
  if (!assignment || !validatePortfolioAssignment(assignment, {
    ...trade, today: options.today, allowUnknownDate: trade.assignmentSource?.status === 'assigned',
  }).valid) return null;
  const premium = calculatePremiumCollected(trade);
  if (premium == null) return null;
  const acquiredEconomicBasis = assignment.grossCost + assignment.acquisitionFees - premium;
  let remainingEconomicBasis = acquiredEconomicBasis;
  let remainingGrossRisk = trade.strike * trade.contracts * 100;
  let remainingShares = assignment.acquiredShares;
  let realizedPnl = 0;
  const sales: AssignmentSaleEconomics[] = [];
  for (const event of assignment.events) {
    if (event.kind === 'split') {
      remainingShares = remainingShares * event.numerator / event.denominator;
      continue;
    }
    const nextShares = afterSale(remainingShares, event.shares);
    const fraction = nextShares === 0 ? 1 : event.shares / remainingShares;
    const allocatedEconomicBasis = remainingEconomicBasis * fraction;
    const allocatedGrossRisk = remainingGrossRisk * fraction;
    const grossProceeds = event.shares * event.price;
    const netProceeds = grossProceeds - event.fees;
    const pnl = netProceeds - allocatedEconomicBasis;
    const investmentHoldingDays = assignmentDaysBetween(trade.soldDate, event.date);
    const annualizedReturn = investmentHoldingDays > 0 && allocatedGrossRisk > 0
      ? (pnl / allocatedGrossRisk) * (365 / investmentHoldingDays) : null;
    sales.push({ date: event.date, shares: event.shares, grossProceeds, netProceeds, allocatedEconomicBasis,
      allocatedGrossRisk, realizedPnl: pnl, investmentHoldingDays,
      assignmentHoldingDays: assignment.date ? assignmentDaysBetween(assignment.date, event.date) : null,
      annualizedReturn: Number.isFinite(annualizedReturn) ? annualizedReturn : null });
    remainingShares = nextShares;
    remainingEconomicBasis -= allocatedEconomicBasis;
    remainingGrossRisk -= allocatedGrossRisk;
    realizedPnl += pnl;
  }
  if (![acquiredEconomicBasis, remainingGrossRisk, remainingEconomicBasis, realizedPnl].every(Number.isFinite)) return null;
  const marketDate = options.marketDate ?? options.today ?? usMarketDateIso();
  const candidate = remainingShares === 0 ? null : (options.mark === undefined ? trade.latestMarketData?.assignmentMark ?? null : options.mark);
  const markCoverage = assessAssignmentMark(candidate, assignment, trade.expiration, marketDate, trade);
  const mark = markCoverage === 'available' && candidate
    ? { ...candidate, stale: candidate.stale || elapsedUsEquityTradingSessions(candidate.basisDate, marketDate) > 0 } : null;
  const shareMultiplier = mark?.basisShareMultiplier ?? 1;
  const value = remainingShares === 0 ? 0 : mark && Number.isFinite(shareMultiplier) && shareMultiplier > 0
    ? remainingShares * shareMultiplier * mark.price : null;
  const marketValue = Number.isFinite(value) ? value : null;
  const unrealized = marketValue == null ? null : marketValue - remainingEconomicBasis;
  const unrealizedPnl = Number.isFinite(unrealized) ? unrealized : null;
  const combined = unrealizedPnl == null ? null : realizedPnl + unrealizedPnl;
  return {
    assignment, acquiredEconomicBasis, effectiveBasisPerShare: acquiredEconomicBasis / assignment.acquiredShares,
    derivedRemainingShares: remainingShares * shareMultiplier,
    derivedEffectiveBasisPerShare: remainingShares > 0 ? remainingEconomicBasis / (remainingShares * shareMultiplier) : null,
    remainingShares, remainingEconomicBasis, sales, realizedPnl, mark, markCoverage, marketValue, unrealizedPnl,
    combinedPnl: Number.isFinite(combined) ? combined : null,
  };
}

export function assignmentHoldingOutcome(trade: PortfolioTrade, today?: string) {
  if (trade.status !== 'assigned') return null;
  const balances = deriveAssignedLotEconomics(trade, { today, mark: null });
  if (!balances) return 'unconfirmed';
  return balances.remainingShares === 0 ? 'sold' : balances.sales.length ? 'partially_sold' : 'holding';
}

export function summarizeAssignedHoldings(trades: readonly PortfolioTrade[], marketDate?: string) {
  const assigned = trades.filter(trade => trade.status === 'assigned');
  const lots = assigned.map(trade => deriveAssignedLotEconomics(trade, { marketDate }));
  const known = lots.filter(lot => lot != null);
  const complete = known.length === assigned.length && known.every(lot => lot.combinedPnl != null);
  const held = known.filter(lot => lot.remainingShares > 0);
  const covered = held.filter(lot => lot.mark);
  return {
    count: assigned.length, unknown: assigned.length - known.length, held: held.length, covered: covered.length,
    stale: covered.filter(lot => lot.mark?.stale).length,
    basis: known.length === assigned.length ? known.reduce((sum, lot) => sum + lot.remainingEconomicBasis, 0) : null,
    marketValue: complete ? known.reduce((sum, lot) => sum + lot.marketValue!, 0) : null,
    unrealized: complete ? known.reduce((sum, lot) => sum + lot.unrealizedPnl!, 0) : null,
    combined: complete ? known.reduce((sum, lot) => sum + lot.combinedPnl!, 0) : null,
  };
}
