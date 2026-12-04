import { isFiniteNumber } from './optionMetrics.ts';
import { calculatePremiumCollected } from './portfolioMetrics.ts';
import { makePortfolioContractKey } from './portfolioContractIdentity.ts';
import { usMarketDateIso } from './portfolioEntryDelta.ts';
import { deriveAssignedLotEconomics, getPortfolioAssignment } from './portfolioAssignment.ts';
import type { PortfolioTrade } from './portfolioStorage.ts';

function calendarDaysBetween(start: string, end: string | undefined): number | undefined {
  const startTime = historicalDateTimestamp(start);
  const endTime = historicalDateTimestamp(end);
  return startTime != null && endTime != null && endTime >= startTime
    ? (endTime - startTime) / 86_400_000 : undefined;
}

function historicalDateTimestamp(value: string | undefined): number | null {
  // Preserve the legacy four-digit-year range and reject normalized rollovers.
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value < '0100-01-01') return null;
  const timestamp = Date.parse(`${value}T00:00:00Z`);
  return Number.isFinite(timestamp) && new Date(timestamp).toISOString().slice(0, 10) === value
    ? timestamp : null;
}

/**
 * Manual outcome attestation is intentionally narrower than provider resolution:
 * only an already-pending, past-expiration record can be confirmed worthless.
 */
export function isManualWorthlessConfirmationEligible(trade: PortfolioTrade, now = new Date()): boolean {
  if (!Number.isFinite(now.getTime())) return false;
  const marketDate = usMarketDateIso(now);
  return trade.status === 'expired_price_pending'
    && (trade.resolutionType == null || trade.resolutionType === 'expired_price_pending')
    && /^\d{4}-\d{2}-\d{2}$/.test(trade.expiration)
    && trade.expiration < marketDate;
}

export function canonicalHistoricalPremium(trade: PortfolioTrade): number | null {
  return calculatePremiumCollected(trade);
}

export function canonicalHistoricalFinalOptionValue(trade: PortfolioTrade): number | null {
  if (isFiniteNumber(trade.expirationClosePrice)) {
    return Math.max(trade.strike - trade.expirationClosePrice, 0) * trade.contracts * 100;
  }
  if (trade.resolutionType === 'expired_worthless') return 0;
  return isFiniteNumber(trade.finalOptionValue) ? trade.finalOptionValue : null;
}

export function canonicalHistoricalRealizedPnl(trade: PortfolioTrade): number | null {
  const premium = canonicalHistoricalPremium(trade);
  if (trade.status === 'closed') {
    return premium != null && isFiniteNumber(trade.closePrice)
      ? premium - trade.closePrice * trade.contracts * 100
      : null;
  }
  if (trade.status === 'expired') {
    const finalValue = canonicalHistoricalFinalOptionValue(trade);
    if (premium != null && finalValue != null) return premium - finalValue;
  }
  if (trade.status === 'assigned') {
    // A confirmed equity lifecycle realizes only its dated share sales.
    // Legacy realized caches remain readable only for unreconciled records.
    if (getPortfolioAssignment(trade)) return deriveAssignedLotEconomics(trade, { mark: null })?.realizedPnl ?? null;
    return isFiniteNumber(trade.realizedPnl) ? trade.realizedPnl : null;
  }
  return null;
}

function historicalExitDate(trade: PortfolioTrade): string | undefined {
  return trade.status === 'closed'
    ? trade.closeDate
    : trade.status === 'expired'
      ? trade.expiration
      : trade.status === 'assigned'
        ? trade.resolvedDate ?? trade.closeDate
        : undefined;
}

/**
 * Canonical economic realization date for a resolved historical trade.
 * Expirations realize on the contract expiration date even when maintenance
 * records the resolution later; assignments use their explicit resolution date.
 */
export function canonicalHistoricalRealizedDate(trade: PortfolioTrade): string | null {
  if (trade.assignment) return null; // Each subsequent sale has its own realization date.
  const date = historicalExitDate(trade);
  return date && historicalDateTimestamp(date) != null ? date : null;
}

export function canonicalHistoricalDaysHeld(trade: PortfolioTrade): number | null {
  const exitDate = trade.assignment ? trade.assignment.date : (trade.status === 'expired_price_pending'
    ? trade.expiration
    : historicalExitDate(trade));
  return calendarDaysBetween(trade.soldDate, exitDate ?? undefined) ?? null;
}

/**
 * Records a user's explicit knowledge of a zero-intrinsic-value expiration.
 * The underlying expiration close remains unknown and is never synthesized.
 */
export function confirmPortfolioTradeExpiredWorthless(
  trade: PortfolioTrade,
  now = new Date(),
): PortfolioTrade | null {
  if (!isManualWorthlessConfirmationEligible(trade, now)) return null;
  const nowIso = now.toISOString();
  return reconcilePortfolioTradeEconomics(trade, {
    ...trade,
    status: 'expired',
    resolvedDate: trade.expiration,
    resolutionType: 'expired_worthless',
    expirationClosePrice: undefined,
    expirationCloseDate: undefined,
    expirationBasisStatus: undefined,
    expirationBasisCheckedFrom: undefined,
    finalOptionValue: undefined,
    resolutionSource: 'manual_worthless_confirmation',
    resolutionWarning: undefined,
    closePrice: undefined,
    closeDate: undefined,
    updatedAt: nowIso,
  });
}

function clearExpirationResolution(trade: PortfolioTrade): PortfolioTrade {
  return {
    ...trade,
    resolvedDate: undefined,
    resolutionType: undefined,
    expirationClosePrice: undefined,
    expirationCloseDate: undefined,
    expirationBasisStatus: undefined,
    expirationBasisCheckedFrom: undefined,
    finalOptionValue: undefined,
    resolutionSource: undefined,
    resolutionWarning: undefined,
  };
}

/**
 * Reconciles redundant lifecycle snapshots to canonical trade fields before a durable write.
 * Sold Price, contracts, close economics, and expiration resolution remain the sources of truth.
 */
export function reconcilePortfolioTradeEconomics(previous: PortfolioTrade | null, candidate: PortfolioTrade): PortfolioTrade {
  const premiumCollected = canonicalHistoricalPremium(candidate) ?? undefined;
  if (candidate.status === 'open') {
    return {
      ...clearExpirationResolution(candidate),
      closePrice: undefined,
      closeDate: undefined,
      realizedPnl: undefined,
      percentCaptured: undefined,
      premiumCollected: undefined,
      daysHeld: undefined,
    };
  }

  if (candidate.status === 'closed') {
    const closed = clearExpirationResolution(candidate);
    const realizedPnl = canonicalHistoricalRealizedPnl(closed);
    const daysHeld = canonicalHistoricalDaysHeld(closed);
    return {
      ...closed,
      premiumCollected,
      realizedPnl: realizedPnl ?? undefined,
      percentCaptured: premiumCollected != null && premiumCollected > 0 && realizedPnl != null
        ? realizedPnl / premiumCollected
        : undefined,
      daysHeld: daysHeld ?? undefined,
    };
  }

  if (candidate.status === 'expired_price_pending') {
    const pending = clearExpirationResolution(candidate);
    return {
      ...pending,
      status: 'expired_price_pending',
      resolvedDate: candidate.resolvedDate,
      resolutionType: 'expired_price_pending',
      resolutionWarning: candidate.resolutionWarning,
      closePrice: undefined,
      closeDate: undefined,
      premiumCollected,
      realizedPnl: undefined,
      percentCaptured: undefined,
      daysHeld: canonicalHistoricalDaysHeld(candidate) ?? undefined,
    };
  }

  if (candidate.status === 'expired') {
    const finalOptionValue = canonicalHistoricalFinalOptionValue(candidate);
    const realizedPnl = premiumCollected != null && finalOptionValue != null
      ? premiumCollected - finalOptionValue
      : null;
    return {
      ...candidate,
      closePrice: finalOptionValue != null ? finalOptionValue / (candidate.contracts * 100) : candidate.closePrice,
      closeDate: candidate.expiration,
      finalOptionValue: finalOptionValue ?? undefined,
      premiumCollected,
      realizedPnl: realizedPnl ?? undefined,
      percentCaptured: premiumCollected != null && premiumCollected > 0 && realizedPnl != null
        ? realizedPnl / premiumCollected
        : undefined,
      daysHeld: canonicalHistoricalDaysHeld(candidate) ?? undefined,
    };
  }

  const assignmentEconomicsChanged = previous == null
    || previous.status !== 'assigned'
    || makePortfolioContractKey(previous) !== makePortfolioContractKey(candidate)
    || previous.contracts !== candidate.contracts
    || previous.soldPrice !== candidate.soldPrice
    || previous.soldDate !== candidate.soldDate;
  if (candidate.assignment) return candidate; // Preserve original option-resolution evidence.
  const assigned = { ...clearExpirationResolution(candidate), resolvedDate: candidate.resolvedDate };
  const realizedPnl = assignmentEconomicsChanged ? undefined : previous.realizedPnl;
  return {
    ...assigned,
    closePrice: undefined,
    closeDate: undefined,
    premiumCollected,
    realizedPnl,
    percentCaptured: premiumCollected != null && premiumCollected > 0 && isFiniteNumber(realizedPnl)
      ? realizedPnl / premiumCollected
      : undefined,
    daysHeld: assignmentEconomicsChanged ? undefined : previous.daysHeld,
  };
}
