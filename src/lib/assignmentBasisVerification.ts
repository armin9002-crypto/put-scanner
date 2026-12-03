import { fetchObservedMarketData } from './requestDiagnostics.ts';
import { peekMarketData, clearMarketDataCache, requestMarketData, type RefreshMode } from './marketDataRequest.ts';
import { isAssignmentIsoDate, type PortfolioAssignment } from './portfolioAssignment.ts';
import { isUsEquityTradingSession } from './usMarketCalendar.ts';

export interface AssignmentBasisEvidence {
  ticker: string;
  providerSymbol: string | null;
  from: string;
  through: string;
  sessions: string[];
  splits: Array<{ date: string; numerator: number | null; denominator: number | null; splitRatio: string | null }>;
  splitEvidenceComplete: boolean;
  fetchedAt: number;
  /** Local request freshness; stale evidence is never proof of no action. */
  stale?: boolean;
  /** Non-sliding age of the oldest retained prefix; tail extensions preserve it. */
  prefixCheckedAt?: number;
  /** A provider-history change at an incremental join invalidates marks on or after this date. */
  contradictionFrom?: string;
}

export type AssignmentBasisVerdict =
  | { status: 'compatible_no_actions'; verifiedThrough: string; shareMultiplier: 1 }
  | { status: 'compatible_adjusted'; verifiedThrough: string; shareMultiplier: number; derivedSplits: Array<{ date: string; numerator: number; denominator: number }> }
  | { status: 'unavailable'; reason: 'identity' | 'range' | 'sessions' | 'stale' | 'events' | 'recorded_split_conflict' | 'fractional_or_order_ambiguity' | 'provider_history_changed'; incompatibleFrom?: string };

const DAY_MS = 86_400_000;
const PREFIX_REVALIDATE_MS = 14 * DAY_MS;

function nextDate(value: string) {
  return new Date(Date.parse(`${value}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
}

/** First calendar date whose sessions are not covered by a user confirmation. */
export function assignmentBasisStartDate(basisConfirmedThrough: string) {
  // Include the boundary date in the provider range to cross-check a broker
  // split recorded on it. Session completeness deliberately starts after it.
  return isAssignmentIsoDate(basisConfirmedThrough) ? basisConfirmedThrough : null;
}

function positiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function eachSession(from: string, through: string) {
  const sessions: string[] = [];
  for (let date = from; date <= through; date = nextDate(date)) if (isUsEquityTradingSession(date)) sessions.push(date);
  return sessions;
}

/**
 * Verifies public Yahoo split evidence without making it a durable account
 * fact. Provider silence is useful only when identity, both endpoints, and
 * every expected U.S. market session through the quote are present.
 */
export function verifyAssignmentBasisEvidence(
  assignment: PortfolioAssignment,
  ticker: string,
  markDate: string,
  evidence: AssignmentBasisEvidence | null | undefined,
): AssignmentBasisVerdict {
  const normalizedTicker = ticker.trim().toUpperCase();
  if (!evidence || evidence.ticker !== normalizedTicker || evidence.providerSymbol !== normalizedTicker) return { status: 'unavailable', reason: 'identity' };
  if (evidence.contradictionFrom && markDate >= evidence.contradictionFrom) {
    return { status: 'unavailable', reason: 'provider_history_changed', incompatibleFrom: evidence.contradictionFrom };
  }
  if (!freshEvidence(evidence)) return { status: 'unavailable', reason: 'stale' };
  if (!evidence.splitEvidenceComplete) return { status: 'unavailable', reason: 'events' };
  if (!isAssignmentIsoDate(markDate) || evidence.from > assignment.basisConfirmedThrough || evidence.through < markDate) {
    return { status: 'unavailable', reason: 'range' };
  }
  if (!completeInterval(evidence) || !evidence.sessions.includes(markDate)) return { status: 'unavailable', reason: 'sessions' };

  for (const event of assignment.events) {
    if (event.date > assignment.basisConfirmedThrough) {
      return { status: 'unavailable', reason: 'fractional_or_order_ambiguity', incompatibleFrom: event.date };
    }
    if (event.kind !== 'split' || event.date < evidence.from || event.date > markDate) continue;
    const split = evidence.splits.find(item => item.date === event.date);
    if (!split || split.numerator !== event.numerator || split.denominator !== event.denominator) {
      return { status: 'unavailable', reason: 'recorded_split_conflict', incompatibleFrom: event.date };
    }
  }
  let shares = assignment.acquiredShares;
  for (const event of assignment.events) {
    shares = event.kind === 'split' ? shares * event.numerator / event.denominator : shares - event.shares;
  }
  let multiplier = 1;
  const derivedSplits: Array<{ date: string; numerator: number; denominator: number }> = [];
  for (const split of evidence.splits) {
    if (split.date > markDate) break;
    if (split.date <= assignment.basisConfirmedThrough) {
      if (assignment.date && split.date > assignment.date && !assignment.events.some(event => event.kind === 'split' && event.date === split.date)) {
        return { status: 'unavailable', reason: 'recorded_split_conflict', incompatibleFrom: split.date };
      }
      continue;
    }
    if (!positiveInteger(split.numerator) || !positiveInteger(split.denominator)) return { status: 'unavailable', reason: 'events' };
    shares = shares * split.numerator / split.denominator;
    if (!positiveInteger(shares)) {
      return { status: 'unavailable', reason: 'fractional_or_order_ambiguity', incompatibleFrom: split.date };
    }
    multiplier *= split.numerator / split.denominator;
    derivedSplits.push({ date: split.date, numerator: split.numerator, denominator: split.denominator });
  }
  return derivedSplits.length === 0
    ? { status: 'compatible_no_actions', verifiedThrough: markDate, shareMultiplier: 1 }
    : { status: 'compatible_adjusted', verifiedThrough: markDate, shareMultiplier: multiplier, derivedSplits };
}

function validEvidence(value: unknown): value is AssignmentBasisEvidence {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as AssignmentBasisEvidence;
  return typeof candidate.ticker === 'string' && (typeof candidate.providerSymbol === 'string' || candidate.providerSymbol === null)
    && isAssignmentIsoDate(candidate.from) && isAssignmentIsoDate(candidate.through)
    && Array.isArray(candidate.sessions) && candidate.sessions.every(isAssignmentIsoDate)
    && Array.isArray(candidate.splits) && typeof candidate.splitEvidenceComplete === 'boolean' && Number.isFinite(candidate.fetchedAt)
    && (candidate.prefixCheckedAt === undefined || Number.isFinite(candidate.prefixCheckedAt))
    && (candidate.contradictionFrom === undefined || isAssignmentIsoDate(candidate.contradictionFrom));
}

function freshEvidence(evidence: AssignmentBasisEvidence) {
  const age = Date.now() - evidence.fetchedAt;
  return !evidence.stale && Number.isFinite(age) && age >= -300_000 && age < 36 * 3_600_000;
}

// Check before writing the public cache. A successful HTTP response can still
// contain a truncated range, a substituted symbol, or malformed events.
function completeInterval(evidence: AssignmentBasisEvidence) {
  if (!validEvidence(evidence) || !evidence.splitEvidenceComplete || evidence.providerSymbol !== evidence.ticker
    || evidence.from > evidence.through || Date.parse(evidence.through) - Date.parse(evidence.from) > 36600 * DAY_MS) return false;
  const sessions = new Set(evidence.sessions);
  if (!eachSession(evidence.from, evidence.through).every(date => sessions.has(date))) return false;
  let priorDate = '';
  for (const split of evidence.splits) {
    if (!split || !isAssignmentIsoDate(split.date) || !sessions.has(split.date)
      || split.date < evidence.from || split.date > evidence.through || split.date <= priorDate
      || !positiveInteger(split.numerator) || !positiveInteger(split.denominator)
      || split.numerator === split.denominator) return false;
    priorDate = split.date;
  }
  return true;
}

/** Keep one contiguous verified public history per symbol across reloads.
 * Re-read its last session at the join so newly restated splits fail closed. */
export async function acquireAssignmentBasisEvidence(
  ticker: string, from: string, through: string,
  options: { mode?: RefreshMode; signal?: AbortSignal } = {},
): Promise<AssignmentBasisEvidence> {
  const symbol = ticker.trim().toUpperCase();
  const cache = {
    key: `chart_history_assignment_v2:${symbol}`, schemaVersion: 2,
    softTtlMs: DAY_MS, hardTtlMs: 14 * DAY_MS,
    validator: (value: AssignmentBasisEvidence) => validEvidence(value) && value.ticker === symbol,
  };
  const stored = peekMarketData<AssignmentBasisEvidence>(cache);
  const prior = stored && stored.meta.freshness !== 'expired' && completeInterval(stored.data)
    && stored.data.from <= from ? stored.data : null;
  const prefixAge = prior?.prefixCheckedAt == null ? null : Date.now() - prior.prefixCheckedAt;
  const prefixFresh = prefixAge != null && Number.isFinite(prefixAge) && prefixAge >= -300_000 && prefixAge < PREFIX_REVALIDATE_MS;
  if (prior && prior.through >= through && freshEvidence(prior) && prefixFresh) return prior;
  const extendingPrior = prior != null && prior.through < through && prefixFresh;
  const requestFrom = extendingPrior ? prior.through : from;
  const result = await requestMarketData<AssignmentBasisEvidence>({
    ...cache, inFlightKey: `${cache.key}:${requestFrom}:${through}`, source: 'assignmentBasisVerification',
    endpoint: 'chart-history', mode: 'revalidate', allowStaleOnError: false, signal: options.signal,
    fetcher: async signal => {
      const query = new URLSearchParams({ ticker: symbol, mode: 'assignment-basis', start: requestFrom, end: nextDate(through) });
      const response = await fetchObservedMarketData('chart-history', '/api/chart-history?' + query, { signal, cache: 'no-store' }, 'assignmentBasisVerification');
      if (!response.ok) throw new Error('Assignment basis evidence is unavailable.');
      const data: unknown = await response.json();
      if (!validEvidence(data) || data.ticker !== symbol || data.from !== requestFrom || data.through !== through
        || !freshEvidence(data) || !completeInterval(data) || !data.sessions.includes(through)) throw new Error('Incomplete assignment basis evidence.');
      if (prior) {
        const overlapEnd = prior.through < through ? prior.through : through;
        const priorEvents = new Map(prior.splits.filter(split => split.date >= requestFrom && split.date <= overlapEnd)
          .map(split => [split.date, split]));
        const currentEvents = new Map(data.splits.filter(split => split.date <= overlapEnd).map(split => [split.date, split]));
        const changedDate = [...new Set([...priorEvents.keys(), ...currentEvents.keys()])].sort().find(date => {
          const old = priorEvents.get(date);
          const current = currentEvents.get(date);
          return old?.numerator !== current?.numerator || old?.denominator !== current?.denominator;
        });
        if (changedDate) {
          clearMarketDataCache(cache.key);
          // Disqualify prior marks from the first revised event and require a
          // complete new interval before using the provider's corrected history.
          return { ...data, splitEvidenceComplete: false, contradictionFrom: changedDate };
        }
      }
      if (!extendingPrior || !prior) return { ...data, prefixCheckedAt: data.fetchedAt };
      return { ...data, from: prior.from, sessions: [...prior.sessions.filter(date => date < requestFrom), ...data.sessions],
        splits: [...prior.splits.filter(split => split.date < requestFrom), ...data.splits], prefixCheckedAt: prior.prefixCheckedAt };
    },
  });
  return result.data;
}
