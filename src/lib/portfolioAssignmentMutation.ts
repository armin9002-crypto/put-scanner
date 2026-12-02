import { canonicalJsonEqual } from './cloudState/stateComparison.ts';
import { validatePortfolioAssignment, type PortfolioAssignment } from './portfolioAssignment.ts';
import { reconcilePortfolioTradeEconomics } from './portfolioRealizedEconomics.ts';
import {
  makePortfolioTradeId, normalizePortfolioTrade, toDurablePortfolioTrade,
  type DurablePortfolioTrade, type PortfolioTrade,
} from './portfolioStorage.ts';
import { usMarketDateIso } from './portfolioEntryDelta.ts';

/** The original imported snapshot stays on the assigned record. Scale only the
 * quantity-dependent snapshot values consumed by the remaining option slice. */
function remainderSnapshot(trade: PortfolioTrade, fraction: number) {
  if (!trade.importedSnapshot) return undefined;
  const snapshot = { ...trade.importedSnapshot };
  for (const key of ['todayGainLossDollar', 'totalGainLossDollar', 'currentValue', 'percentOfAccount', 'costBasisTotal'] as const) {
    const value = snapshot[key];
    if (typeof value === 'number') snapshot[key] = value * fraction;
  }
  return snapshot;
}

/** Pure replacement of one reviewed entry. Both portions commit in one CAS. */
export function applyPortfolioAssignment(
  portfolio: readonly DurablePortfolioTrade[], original: PortfolioTrade, contracts: number,
  assignment: PortfolioAssignment, now = new Date(),
): DurablePortfolioTrade[] {
  const index = portfolio.findIndex(trade => trade.id === original.id);
  const previous = portfolio[index];
  const reviewed = normalizePortfolioTrade(original, { generateMissingFields: false });
  const normalized = normalizePortfolioTrade(previous, { generateMissingFields: false });
  if (!normalized || !reviewed || !canonicalJsonEqual(toDurablePortfolioTrade(normalized), toDurablePortfolioTrade(reviewed))) {
    throw new Error('This lot changed. Reopen its latest details before saving.');
  }
  if (previous.status === 'closed' || (previous.status === 'expired' && previous.resolutionType !== 'expired_itm')) {
    throw new Error('Confirm assignment on an open, pending, expired ITM or assigned lot.');
  }
  if (!Number.isSafeInteger(contracts) || contracts <= 0 || contracts > previous.contracts) {
    throw new Error('Assigned contracts must be a whole number within this lot.');
  }
  const source = previous.assignmentSource ?? { contracts: previous.contracts, status: previous.status };
  const validation = validatePortfolioAssignment(assignment, { ...previous, today: usMarketDateIso(now), allowUnknownDate: source.status === 'assigned' });
  if (!validation.valid) throw new Error(validation.errors[0]);
  const sourceLotId = previous.sourceLotId ?? previous.id;
  const updatedAt = now.toISOString();
  const assigned: DurablePortfolioTrade = {
    ...previous, contracts, status: 'assigned', sourceLotId, assignmentSource: source, updatedAt, assignment,
  };
  const result = [...portfolio];
  result[index] = assigned;
  if (contracts === previous.contracts) return result;

  const remaining = previous.contracts - contracts;
  const fraction = remaining / source.contracts;
  const remainder: PortfolioTrade = {
    ...previous, id: makePortfolioTradeId(), contracts: remaining, sourceLotId, status: source.status, updatedAt,
    assignment: undefined, assignmentSource: undefined,
    importedSnapshot: remainderSnapshot(previous, fraction),
    // Opaque legacy assignment P&L belongs to the original quantity. It cannot
    // establish proceeds or realized P&L for this unconfirmed remainder.
    realizedPnl: source.status === 'expired' && previous.realizedPnl != null ? previous.realizedPnl * fraction : undefined,
    percentCaptured: undefined, premiumCollected: undefined,
    finalOptionValue: source.status === 'expired' && previous.finalOptionValue != null
      ? previous.finalOptionValue * fraction : undefined,
  };
  const resolved = source.status === 'assigned' ? remainder : reconcilePortfolioTradeEconomics(null, remainder);
  if (resolved.status === 'expired' && resolved.realizedPnl == null) resolved.realizedPnl = remainder.realizedPnl;
  result.splice(index + 1, 0, resolved);
  return result;
}
