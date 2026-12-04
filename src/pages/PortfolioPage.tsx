import { ChangedValue } from '../components/ui/ChangedValue';
import { updateFinancialTableScroll } from '../lib/financialTableScroll';
import { resolvePortfolioMark } from '../lib/portfolioValuation';
import { uiTextCssPx } from '../lib/uiTextSizePreference';
import { Fragment, lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type MouseEvent as ReactMouseEvent, type ReactNode, type SetStateAction } from 'react';
import { AlertTriangle, Briefcase, ChevronDown, ChevronRight, Download, Edit2, FileSpreadsheet, Loader2, MoreHorizontal, Plus, RefreshCw, SlidersHorizontal, Trash2, Wrench } from 'lucide-react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { fetchBatchPricesResult, fetchOptions, type BatchPriceRequestResult } from '../lib/api';
import { resolvePutDelta } from '../lib/putDelta';
import type { OptionsChainData } from '../lib/types';
import { isOptionContractIntegrityInvalid } from '../lib/optionMarketIntegrity';
import { getOptionLastTradeFreshness } from '../lib/optionLastTradeFreshness';
import { acquireOptionChains, canonicalOptionChainKey } from '../lib/optionChainRequests';
import { mapWithConcurrency } from '../../shared/concurrency.js';
import { acquireAssignmentBasisEvidence, assignmentBasisStartDate, verifyAssignmentBasisEvidence, type AssignmentBasisEvidence } from '../lib/assignmentBasisVerification';
import { normalizeMarketTimestamp } from '../lib/marketTimestamp';
import { formatCurrency, formatDate, formatOptionPrice, formatPercent, formatPercentPoints, normalizeTimestampMs } from '../lib/format';
import { calculateDte, calculateMoneyness, calculateVolumeOpenInterestRatio, calculateYieldPercent, isFiniteNumber, sanitizePositive } from '../lib/optionMetrics';
import {
  archiveExpiredOpenTrades,
  getExpirationClosePrice,
  isArchivedTrade,
  isExpiredUnresolvedOpenTrade,
  resolveExpiredTradeWithClose,
} from '../lib/portfolioExpirationArchive';
import {
  getTradeDistanceToBreakeven,
  getTradeDistanceToStrike,
  getTradeGrossRisk,
  buildFlatScheduleTrades,
  buildExpirationScheduleGroups,
  buildUnderlyingScheduleGroups,
  groupByExpiration,
  groupByTicker,
  type PortfolioExpirationScheduleGroup,
  type PortfolioExposureGroup,
  type PortfolioUnderlyingScheduleGroup,
} from '../lib/portfolioAnalytics';
import {
  addPortfolioTrade,
  deletePortfolioTrade,
  loadPortfolioTrades,
  savePortfolioTrades,
  updatePortfolioTrade,
  type PortfolioTrade,
  type PortfolioTradeInput,
} from '../lib/portfolioStorage';
import {
  calculateBreakeven,
  calculateCurrentAnnualizedYield,
  calculateCurrentNominalYield,
  calculateCurrentOptionMark,
  calculateCurrentPositionValue,
  calculateDistanceToStrike,
  calculateEquityAtRisk,
  calculateGrossRiskWeightedRemainingDte,
  calculateNetCapitalAtRisk,
  calculateOriginalNominalYield,
  calculateOriginalAnnualizedYield,
  calculateOriginalDte,
  calculatePercentCaptured,
  calculatePortfolioMarkSummary,
  calculatePortfolioCurrentAyCoverage,
  calculatePortfolioSummary,
  calculatePremiumCollected,
  calculateRemainingDte,
  calculateTotalGainLoss,
  type MarkBasis,
} from '../lib/portfolioMetrics';
import type { OptionDetail } from '../components/OptionDetailDrawer';
import ErrorBoundary from '../components/ErrorBoundary';
import DataFreshness from '../components/DataFreshness';
import { PageHeader } from '../components/ui/PageHeader';
import { persistCollapsedExpirationGroups, persistCollapsedUnderlyingGroups, persistPortfolioGroupMode, readCollapsedExpirationGroups, readCollapsedUnderlyingGroups, readPortfolioGroupMode, setAllExpirationGroupsCollapsed, toggleCollapsedExpirationGroup, type PortfolioGroupMode } from '../lib/portfolioSchedulePreferences';
import {
  buildHistoryAnalytics,
  buildHistoryGroupAggregates,
  buildHistoryGroups,
  buildHistoryInstrumentScope,
  buildExpirationPeriodRealizedPnl,
  buildRealizedHistoryChartScale,
  filterHistoryTrades,
  historyDaysHeld,
  historyEntryNominalYield,
  historyEntryIv,
  historyEntryVix,
  historyFinalValue,
  historyGrossRisk,
  historyOutcomeLabel,
  historyPercentCaptured,
  historyPremium,
  historyPriceAtExpiration,
  historyRealizedIrr,
  historyRealizedPnl,
  type HistoryGroup,
  type HistoryGroupMode,
  type HistoryOutcome,
  type RealizedHistoryMetric,
  type RealizedPnlPeriod,
} from '../lib/portfolioHistoryAnalytics';
import { applyTransientAssignedShareMark, applyTransientPortfolioMarketData, hasRefreshableAssignedShares, mergePortfolioLifecycleResults, mergePortfolioMarketRefresh, retainPortfolioMarketAfterUntrustedRefresh, findExactPortfolioPut, portfolioExactLast, acquirePortfolioValuationChain, requiresPortfolioLastFallback } from '../lib/portfolioMarketRefresh';
import { useResponsiveMode } from '../lib/responsive';
import MobileBottomSheet from '../components/mobile/MobileBottomSheet';
import MobileSegmentedControl from '../components/mobile/MobileSegmentedControl';
import MobilePositionRow from '../components/mobile/MobilePositionRow';
import MobileExpirationGroup from '../components/mobile/MobileExpirationGroup';
import {
  getPortfolioPositionHealthLevel,
  sortExpirationPortfolioScheduleGroups,
  sortFlatPortfolioSchedule,
  sortUnderlyingPortfolioScheduleGroups,
  type PortfolioScheduleSortDirection,
  type PortfolioScheduleSortField,
} from '../lib/portfolioScheduleSorting';
import {
  HISTORY_SORT_OPTIONS,
  HISTORY_MOBILE_SORT_OPTIONS,
  sortHistoryGroups,
  getHistorySortValue,
  type HistorySortDirection,
  type HistorySortField,
} from '../lib/portfolioHistorySorting';
import { executableOptionPrice, formatOptionQuoteValue, orderedOptionQuoteEntries } from '../lib/optionQuoteDisplay';
import { persistPortfolioMarkBasis, readPortfolioMarkBasis, PORTFOLIO_MARK_BASIS_OPTIONS } from '../lib/portfolioMarkPreference';
import { persistShowNominalYield, readShowNominalYield } from '../lib/optionTablePreferences';
import { assessPortfolioAttention, buildCloseCandidates, buildNeedsAttention, getRedeployBadges, type CloseCandidate } from '../lib/portfolioPolicies';
import { buildOptionsPath, createOptionsNavigationState, resolveOptionsReturnOrigin, type OptionsNavigationState, type PortfolioOriginPresentation } from '../lib/optionsNavigation';
import {
  backfillStoredEntrySnapshots,
  buildEntryDeltaEditPatch,
  buildEntryIvEditPatch,
  enrichCurrentTradeEntrySnapshot,
  isValidEntryDelta,
  isValidEntryIv,
  normalizeManualHistoricalEntryDelta,
  usMarketDateIso,
} from '../lib/portfolioEntryDelta';
import { assessPortfolioMaintenance } from '../lib/portfolioMaintenance';
import { getPortfolioQuoteFreshness, isPortfolioQuoteDecisionEligible } from '../lib/portfolioQuoteFreshness';
import { resolvePortfolioEntryVix } from '../lib/portfolioEntryVix';
import { confirmPortfolioTradeExpiredWorthless, isManualWorthlessConfirmationEligible } from '../lib/portfolioRealizedEconomics';
import RollingHistoricalAnalyticsChart from '../components/RollingHistoricalAnalyticsChart';
import type { HistoricalMetric } from '../components/RollingHistoricalAnalyticsChart';
import type { RollingWindowMonths } from '../lib/rollingHistoricalAnalytics';
import {
  inferHistoricalTradeOutcome,
  inferManualTradeMode,
  inferManualTradeModeFromExpiration,
  isPastExpirationDate,
  prepareManualTradeForSave,
  resolvePreparedManualTrade,
  type HistoricalTradeOutcome,
  type ManualTradeMode,
  type ManualTradeSaveIntent,
} from '../lib/portfolioHistoricalTrade';
import {
  buildAddToPositionSeed,
  buildHistoricalContractPositions,
  buildOpenContractPositions,
  buildPortfolioValuationLots,
  isPortfolioContractPosition,
  type PortfolioContractPosition,
} from '../lib/portfolioContractPositions';
import { makePortfolioContractKey } from '../lib/portfolioContractIdentity';
import { useAccountState } from '../lib/cloudState/accountStateContext';
import { useBlockingOverlayBehavior } from '../lib/blockingOverlay';
import PortfolioAssignmentManager from '../components/PortfolioAssignmentManager';
import { deriveAssignedLotEconomics, summarizeAssignedHoldings, type PortfolioAssignment } from '../lib/portfolioAssignment';

import {
  buildAssignedShareStrategyAggregates, buildAssignedShareStrategyCohorts, buildAssignedShareStrategyGroups,
  deriveAssignedShareStrategyRow, hasConfirmedAssignedHolding, prepareAssignedShareStrategy,
} from '../lib/portfolioHistoryStrategy';

type HistoryMetricsMode = NonNullable<PortfolioOriginPresentation['historyMetricsMode']>;
type StrategyPerformance = ReturnType<typeof deriveAssignedShareStrategyRow>;

const OptionDetailDrawer = lazy(() => import('../components/OptionDetailDrawer'));
const PortfolioHistoricalExcelImportModal = lazy(() => import('../components/PortfolioHistoricalExcelImportModal'));
const DataBackupModal = lazy(() => import('../components/DataBackupModal'));

function assignedShareQuote(result: BatchPriceRequestResult | null, ticker: string, attemptedAt: string) {
  const quote = result?.data[ticker];
  const evidence = result?.byTicker[ticker];
  const timestamp = normalizeMarketTimestamp(quote?.priceObservedAt);
  const observedAt = timestamp == null ? attemptedAt : new Date(timestamp).toISOString();
  const price = timestamp == null || timestamp > Date.parse(attemptedAt) || quote?.providerSymbol !== ticker || evidence?.retained
    ? null : sanitizePositive(quote?.price);
  return { price, observedAt, attemptedAt, basisDate: usMarketDateIso(observedAt), stale: evidence?.freshness !== 'fresh' };
}

async function collectAssignmentEvidence(
  holdings: PortfolioTrade[], result: BatchPriceRequestResult | null, signal: AbortSignal,
) {
  const ranges = new Map<string, { from: string; through: string }>();
  const attemptedAt = new Date().toISOString();
  for (const trade of holdings) {
    const ticker = trade.ticker.trim().toUpperCase();
    const quote = assignedShareQuote(result, ticker, attemptedAt);
    if (!trade.assignment || !quote.price || quote.stale || quote.basisDate <= trade.assignment.basisConfirmedThrough) continue;
    const from = assignmentBasisStartDate(trade.assignment.basisConfirmedThrough);
    const current = ranges.get(ticker);
    if (from && (!current || from < current.from)) ranges.set(ticker, { from, through: quote.basisDate });
  }
  const evidence = new Map<string, AssignmentBasisEvidence>();
  await mapWithConcurrency([...ranges], 3, async ([ticker, range]) => {
    const interval = await acquireAssignmentBasisEvidence(ticker, range.from, range.through, { signal });
    evidence.set(ticker, interval);
  }, { signal });
  return evidence;
}

function markAssignedShares(trade: PortfolioTrade, result: BatchPriceRequestResult | null, evidence: Map<string, AssignmentBasisEvidence>) {
  const ticker = trade.ticker.trim().toUpperCase();
  const quote = assignedShareQuote(result, ticker, new Date().toISOString());
  const basisVerdict = trade.assignment && quote.basisDate > trade.assignment.basisConfirmedThrough
    ? verifyAssignmentBasisEvidence(trade.assignment, ticker, quote.basisDate, evidence.get(ticker)) : undefined;
  const marked = applyTransientAssignedShareMark(trade, { ...quote, basisVerdict });
  return { marked, unavailable: !quote.price || basisVerdict?.status === 'unavailable' || !deriveAssignedLotEconomics(marked)?.mark };
}
const PortfolioMaintenanceModal = lazy(() => import('../components/PortfolioMaintenanceModal'));
const DASH = '\u2014';
const PORTFOLIO_DEFAULT_OPTIONS_STATE = createOptionsNavigationState('portfolio');
// History navigation keeps the established safe ticker route shape: <Link to={`/options/${trade.ticker.trim().toUpperCase()}`} />.
const MARK_BASIS_OPTIONS = PORTFOLIO_MARK_BASIS_OPTIONS;

type PortfolioOptionsLinkClick = (event: ReactMouseEvent<HTMLAnchorElement>, trade: PortfolioTrade) => void;

interface TradeModalProps {
  trade: PortfolioTrade | null;
  seed?: PortfolioTradeInput | null;
  onAssign: (trade: PortfolioTrade) => void;
  onClose: () => void;
  onSave: (trade: PortfolioTradeInput, intent: ManualTradeSaveIntent, id?: string, options?: { keepOpen?: boolean }) => Promise<boolean>;
  onDelete: (id: string) => void;
}
interface DrawerSelection {
  sourceRowKey: string;
  option: OptionDetail;
  ticker: string;
  expirationLabel: string;
  dte: number | null;
  underlyingPrice: number | null;
}

type PortfolioScheduleGroup = PortfolioExpirationScheduleGroup | PortfolioUnderlyingScheduleGroup;

const PORTFOLIO_SCHEDULE_SORT_OPTIONS: Array<{ value: PortfolioScheduleSortField; label: string }> = [
  { value: 'ticker', label: 'Ticker' },
  { value: 'expiration', label: 'Expiry' },
  { value: 'entry', label: 'Entry' },
  { value: 'dte', label: 'DTE' },
  { value: 'health', label: 'Health' },
  { value: 'strike', label: 'Strike' },
  { value: 'contracts', label: 'Contracts' },
  { value: 'soldPrice', label: 'Sold Price' },
  { value: 'premium', label: 'Premium' },
  { value: 'grossRisk', label: 'Gross Risk' },
  { value: 'currentMark', label: 'Current Mark' },
  { value: 'currentValue', label: 'Current Value' },
  { value: 'pnl', label: 'Gain/Loss' },
  { value: 'percentCaptured', label: '% Captured' },
  { value: 'delta', label: 'Delta' },
  { value: 'breakeven', label: 'Breakeven' },
  { value: 'underlying', label: 'Underlying' },
  { value: 'distanceToStrike', label: 'Distance to Strike' },
  { value: 'iv', label: 'IV' },
  { value: 'entryVix', label: 'VIX @ Entry' },
  { value: 'openInterest', label: 'Open Interest' },
  { value: 'originalNy', label: 'Entry NY' },
  { value: 'originalAy', label: 'Entry AY' },
  { value: 'currentNy', label: 'Current NY' },
  { value: 'currentAy', label: 'Current AY' },
];

function PortfolioDataTools({ historicalAvailable, onHistorical, onBackup }: { historicalAvailable: boolean; onHistorical: () => void; onBackup: () => void }) {
  const root = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const dismiss = (event: PointerEvent) => { if (root.current && !root.current.contains(event.target as Node)) root.current.open = false; };
    document.addEventListener('pointerdown', dismiss);
    return () => document.removeEventListener('pointerdown', dismiss);
  }, []);
  const choose = (action: () => void) => { if (root.current) root.current.open = false; action(); };
  return <details ref={root} className="relative" onKeyDown={event => { if (event.key === 'Escape' && root.current) { root.current.open = false; root.current.querySelector('summary')?.focus(); } }} onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget as Node) && root.current) root.current.open = false; }}>
    <summary className="button-secondary flex min-h-11 sm:min-h-9 cursor-pointer list-none items-center justify-center gap-1.5 rounded-lg px-3 py-2 text-xs whitespace-nowrap"><Download className="h-3.5 w-3.5" /> Data Tools <ChevronDown className="h-3.5 w-3.5" /></summary>
    <div className="overlay-panel motion-disclosure sm:absolute right-0 z-40 mt-1 grid w-full sm:w-64 gap-1 rounded-lg border p-1" style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)' }}>
      <button type="button" disabled={!historicalAvailable} onClick={() => choose(onHistorical)} className="button-secondary min-h-11 rounded px-3 py-2 text-left text-xs disabled:opacity-40" title={historicalAvailable ? undefined : 'Sign in and wait for cloud Portfolio to finish loading'}>Import / Export Historical Excel</button>
      <button type="button" onClick={() => choose(onBackup)} className="button-secondary min-h-11 rounded px-3 py-2 text-left text-xs">Data Backup</button>
    </div>
  </details>;
}

function todayIso(): string {
  return usMarketDateIso();
}

function isoToUnixSeconds(iso: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return null;
  const [year, month, day] = iso.split('-').map(Number);
  return Math.floor(Date.UTC(year, month - 1, day) / 1000);
}

function formatDteValue(value: number | null | undefined): string {
  if (!isFiniteNumber(value)) return DASH;
  return value <= 0 ? 'Expired' : `${value} DTE`;
}

function formatDays(value: number | null | undefined): string {
  if (!isFiniteNumber(value)) return DASH;
  return value === 1 ? '1 day' : `${value} days`;
}

function scheduleGroupKey(group: PortfolioScheduleGroup): string {
  return 'expiration' in group ? group.expiration : group.ticker;
}

function scheduleGroupLabel(group: PortfolioScheduleGroup): string {
  return 'expiration' in group ? formatFullDate(group.expiration) : group.ticker;
}

function scheduleGroupDte(group: PortfolioScheduleGroup): string {
  if ('expiration' in group) return formatDteValue(group.dte);
  if (!isFiniteNumber(group.minDte) || !isFiniteNumber(group.maxDte)) return DASH;
  return group.minDte === group.maxDte ? formatDteValue(group.minDte) : `${group.minDte}–${group.maxDte} DTE`;
}

function scheduleGroupMetadata(group: PortfolioScheduleGroup): string {
  if ('expiration' in group) return `${group.tradeCount} ${group.tradeCount === 1 ? 'position' : 'positions'} · ${group.contractCount} ${group.contractCount === 1 ? 'contract' : 'contracts'}`;
  return `${group.tradeCount} ${group.tradeCount === 1 ? 'position' : 'positions'} · ${group.contractCount} ${group.contractCount === 1 ? 'contract' : 'contracts'} · ${group.expirationCount} ${group.expirationCount === 1 ? 'expiration' : 'expirations'}`;
}

function VixEntryTooltipContent({ trade }: { trade: PortfolioTrade }) {
  const position = isPortfolioContractPosition(trade) ? trade : null;
  return (
    <div>
      <div className="text-[11px] font-semibold uppercase tracking-wider" style={{ color: 'var(--text)' }}>VIX at Trade Entry</div>
      <TooltipRows rows={[
        { label: 'Written', value: position ? formatPositionEntryDate(position) : formatFullDate(trade.soldDate) },
        { label: 'VIX Close', value: isFiniteNumber(trade.entryVixClose) ? trade.entryVixClose.toFixed(2) : DASH },
        { label: 'Source', value: position && position.lotCount > 1 ? `Gross-Risk-weighted across ${position.lotCount} entries` : trade.entryVixSource === 'nearest_prior_close' ? `Nearest prior close · ${formatFullDate(trade.entryVixDate)}` : trade.entryVixSource === 'historical_close' ? `${formatFullDate(trade.entryVixDate)} closing value` : DASH },
      ]} />
    </div>
  );
}

function formatAverageDays(value: number | null | undefined): string {
  return isFiniteNumber(value) ? value.toFixed(1) : DASH;
}

function HistoryAggregateValue({ value }: { value: string }) {
  return <span className={value === DASH ? 'portfolio-history-value--missing' : undefined}>{value}</span>;
}

function EntryDeltaTooltipContent({ trade }: { trade: PortfolioTrade }) {
  const position = isPortfolioContractPosition(trade) ? trade : null;
  const source = position && position.lotCount > 1 ? `Gross-Risk-weighted across ${position.lotCount} entries`
    : trade.entryDeltaSource === 'provider' ? 'Provider exact-contract Delta'
    : trade.entryDeltaSource === 'calculated' ? 'Canonical contemporaneous calculation'
      : trade.entryDeltaSource === 'stored_snapshot' ? 'Recovered stored entry snapshot'
        : trade.entryDeltaSource === 'manual' ? 'User-provided broker value'
          : trade.entryDeltaSource === 'imported' ? 'Imported backup value'
            : DASH;
  return <div><div className="text-[11px] font-semibold uppercase tracking-wider" style={{ color: 'var(--text)' }}>Entry Delta</div><TooltipRows rows={[
    { label: 'Value', value: formatDelta(trade.entryDelta) },
    { label: 'Source', value: source },
    { label: 'Captured', value: formatFullDate(trade.entryDeltaCapturedAt) },
  ]} /></div>;
}

function EntryIvTooltipContent({ trade }: { trade: PortfolioTrade }) {
  const position = isPortfolioContractPosition(trade) ? trade : null;
  const source = position && position.lotCount > 1 ? `Gross-Risk-weighted across ${position.lotCount} entries`
    : trade.entryIvSource === 'provider' ? 'Provider exact-contract IV'
    : trade.entryIvSource === 'stored_snapshot' ? 'Recovered stored entry snapshot'
      : trade.entryIvSource === 'manual' ? 'User-provided historical value'
        : trade.entryIvSource === 'imported' ? 'Imported backup value'
          : DASH;
  return <div><div className="text-[11px] font-semibold uppercase tracking-wider" style={{ color: 'var(--text)' }}>Entry IV</div><TooltipRows rows={[
    { label: 'Value', value: formatPercentPoints(trade.entryIv, 1) },
    { label: 'Source', value: source },
    { label: 'Captured', value: formatFullDate(trade.entryIvCapturedAt) },
  ]} /></div>;
}

function parseDateOnly(value: string | null | undefined): Date | null {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(year, month - 1, day);
  return Number.isNaN(date.getTime()) ? null : date;
}

function formatFullDate(value: string | number | null | undefined): string {
  if (typeof value === 'number') {
    const timestamp = normalizeTimestampMs(value);
    return timestamp == null ? DASH : new Date(timestamp).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  }
  const date = parseDateOnly(value) ?? (value ? new Date(value) : null);
  return date && !Number.isNaN(date.getTime()) ? date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : DASH;
}

function formatHistoryDate(value: string | number | null | undefined): string {
  const dateOnly = typeof value === 'string' ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(value) : null;
  let year: number;
  let month: number;
  let day: number;
  if (dateOnly) {
    year = Number(dateOnly[1]);
    month = Number(dateOnly[2]);
    day = Number(dateOnly[3]);
  } else {
    const timestamp = typeof value === 'number' ? normalizeTimestampMs(value) : value ? new Date(value).getTime() : null;
    if (timestamp == null || !Number.isFinite(timestamp)) return DASH;
    const date = new Date(timestamp);
    year = date.getUTCFullYear();
    month = date.getUTCMonth() + 1;
    day = date.getUTCDate();
  }
  const monthLabel = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][month - 1];
  return monthLabel ? `${monthLabel} ${day}, '${String(year).slice(-2)}` : DASH;
}

function formatPositionEntryDate(position: PortfolioContractPosition): string {
  if (position.lotCount === 1) return formatHistoryDate(position.entryDateStart);
  if (position.entryDateStart === position.entryDateEnd) return `Multiple entries · ${formatHistoryDate(position.entryDateStart)}`;
  return `${formatHistoryDate(position.entryDateStart)}–${formatHistoryDate(position.entryDateEnd)}`;
}

function formatPositionResolvedDate(position: PortfolioContractPosition): string {
  if (!position.resolvedDateStart) return DASH;
  if (position.resolvedDateStart === position.resolvedDateEnd) return formatHistoryDate(position.resolvedDateStart);
  return `${formatHistoryDate(position.resolvedDateStart)}–${formatHistoryDate(position.resolvedDateEnd)}`;
}

function formatHistoricalOptionPrice(value: number | null | undefined): string {
  return isFiniteNumber(value) ? value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : DASH;
}

function calendarDaysSince(value: string | null | undefined, now = new Date()): number | null {
  const date = parseDateOnly(value);
  if (!date) return null;
  const start = new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  const end = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const days = Math.max(0, Math.floor((end - start) / 86400000));
  return Number.isFinite(days) ? days : null;
}

function formatDaysAgo(value: string | null | undefined): string {
  const days = calendarDaysSince(value);
  if (days == null) return DASH;
  if (days === 0) return 'Today';
  return `${days} ${days === 1 ? 'day' : 'days'} ago`;
}

function formatMarkBasis(value: MarkBasis): string {
  if (value === 'bid') return 'Bid';
  if (value === 'ask') return 'Ask';
  if (value === 'last') return 'Last';
  return 'Mid';
}

function getPortfolioMidMark(trade: PortfolioTrade): number | null {
  const explicitMid = executableOptionPrice(trade.latestMarketData?.optionMid);
  if (explicitMid != null) return explicitMid;
  const bid = executableOptionPrice(trade.latestMarketData?.optionBid);
  const ask = executableOptionPrice(trade.latestMarketData?.optionAsk);
  return bid != null && ask != null && ask >= bid ? (bid + ask) / 2 : null;
}

function TooltipRows({ rows }: { rows: Array<{ label: string; value: string; color?: string }> }) {
  return (
    <div className="mt-1 grid gap-1">
      {rows.map(row => (
        <div key={row.label} className="grid grid-cols-[1fr_auto] gap-4 font-mono text-[11px] tabular-nums">
          <span style={{ color: 'var(--text-muted)' }}>{row.label}</span>
          <span className="text-right" style={{ color: row.color ?? 'var(--text)' }}>{row.value}</span>
        </div>
      ))}
    </div>
  );
}

function HoverTooltip({ children, content, ariaLabel }: { children: ReactNode; content: ReactNode; ariaLabel: string }) {
  const [position, setPosition] = useState<{ left: number; top: number; above: boolean } | null>(null);
  const show = (target: HTMLElement) => {
    const width = 270;
    const height = 190;
    const rect = target.getBoundingClientRect();
    const left = Math.max(12, Math.min(window.innerWidth - width - 12, rect.right - width));
    const belowTop = rect.bottom + 6;
    const above = belowTop + height > window.innerHeight - 12;
    setPosition({ left, top: above ? rect.top - 6 : belowTop, above });
  };

  return (
    <span
      tabIndex={0}
      aria-label={ariaLabel}
      onMouseEnter={event => show(event.currentTarget)}
      onFocus={event => show(event.currentTarget)}
      onMouseLeave={() => setPosition(null)}
      onBlur={() => setPosition(null)}
      className="inline-flex cursor-help items-center border-b border-dotted outline-none focus:ring-2 focus:ring-blue-400/30"
      style={{ borderColor: 'var(--text-dim)' }}
    >
      {children}
      {position && (
        <span
          className="fixed z-[100] w-[270px] rounded-lg px-3 py-2 text-left text-xs shadow-xl"
          style={{
            left: position.left,
            top: position.top,
            transform: position.above ? 'translateY(-100%)' : undefined,
            backgroundColor: 'var(--surface)',
            border: '1px solid var(--border)',
            color: 'var(--text)',
            boxShadow: 'var(--shadow)',
          }}
        >
          {content}
        </span>
      )}
    </span>
  );
}

function CurrentMarkTooltipContent({ trade, markBasis }: { trade: PortfolioTrade; markBasis: MarkBasis }) {
  const lastTradeFreshness = getOptionLastTradeFreshness(trade.latestMarketData?.lastTradeDate);
  const quoteFreshness = getPortfolioQuoteFreshness(trade);
  return (
    <div>
      <div className="text-[11px] font-semibold uppercase tracking-wider" style={{ color: 'var(--text)' }}>Current Mark Details</div>
      <TooltipRows rows={[
        { label: 'Mark Basis', value: resolvePortfolioMark(trade, markBasis).source === 'last_fallback' ? 'Stale Last fallback' : formatMarkBasis(markBasis) },
        ...orderedOptionQuoteEntries({
          last: trade.latestMarketData?.optionLast,
          bid: trade.latestMarketData?.optionBid,
          mid: getPortfolioMidMark(trade),
          ask: trade.latestMarketData?.optionAsk,
        }).map(({ field, label, value }) => ({ label, value: formatOptionQuoteValue(field, value, formatOptionPrice) })),
        {
          label: 'Last Trade Date',
          value: `${formatFullDate(trade.latestMarketData?.lastTradeDate)}${lastTradeFreshness.label ? ` · ${lastTradeFreshness.label}` : ''}`,
          color: lastTradeFreshness.color,
        },
        { label: 'Quote Freshness', value: resolvePortfolioMark(trade, markBasis).source === 'last_fallback' ? 'Stale Last valuation only' : `${quoteFreshness.label} · ${quoteFreshness.freshnessTimestampSource === 'provider_market_time' ? 'provider market time' : quoteFreshness.freshnessTimestampSource === 'provider_quote' ? 'provider quote time' : 'observation time'}` },
      ]} />
    </div>
  );
}

function DteTooltipContent({ trade }: { trade: PortfolioTrade }) {
  const dte = calculateRemainingDte(trade);
  const position = isPortfolioContractPosition(trade) ? trade : null;
  return (
    <div>
      <div className="text-[11px] font-semibold uppercase tracking-wider" style={{ color: 'var(--text)' }}>Position Timing</div>
      <TooltipRows rows={[
        { label: 'Expiration', value: formatFullDate(trade.expiration) },
        { label: 'DTE', value: isFiniteNumber(dte) ? formatDays(dte) : DASH },
        { label: 'Written', value: position ? formatPositionEntryDate(position) : formatFullDate(trade.soldDate) },
        { label: position && position.lotCount > 1 ? 'Wtd. Original DTE' : 'Days Since Written', value: position && position.lotCount > 1 ? formatAverageDays(position.positionMetrics.originalDte) : formatDaysAgo(trade.soldDate) },
      ]} />
    </div>
  );
}

function formatPctValue(value: number | null | undefined): string {
  return isFiniteNumber(value) ? formatPercent(value) : DASH;
}

function formatDelta(value: number | null | undefined): string {
  if (!isFiniteNumber(value)) return DASH;
  return value.toFixed(3);
}

function formatSignedNumber(value: number | null | undefined): string {
  if (!isFiniteNumber(value)) return DASH;
  return `${value >= 0 ? '+' : ''}${Math.round(value).toLocaleString('en-US')}`;
}

function pnlColor(value: number | null | undefined): string {
  if (!isFiniteNumber(value)) return 'var(--text-dim)';
  return value >= 0 ? 'var(--green)' : 'var(--red)';
}

function percentColor(value: number | null | undefined): string {
  if (!isFiniteNumber(value)) return 'var(--text-dim)';
  return value >= 0 ? 'var(--green)' : 'var(--red)';
}

interface PositionHealth {
  label: 'Healthy' | 'Monitor' | 'Elevated' | 'Risky' | 'Threatened' | 'Needs quote' | 'Stale Last' | 'Unknown';
  color: string;
  bg: string;
  border: string;
  title: string;
}

function getPositionHealth(trade: PortfolioTrade, basis: MarkBasis = 'last'): PositionHealth {
  const freshness = getPortfolioQuoteFreshness(trade);
  if (!isPortfolioQuoteDecisionEligible(trade) || resolvePortfolioMark(trade, basis).source === 'last_fallback') {
    return {
      label: resolvePortfolioMark(trade, basis).source === 'last_fallback' ? 'Stale Last' : 'Needs quote',
      color: 'var(--yellow)',
      bg: 'rgba(250,204,21,0.10)',
      border: 'rgba(250,204,21,0.25)',
      title: resolvePortfolioMark(trade, basis).source === 'last_fallback' ? `Exact Last valuation fallback; last traded ${formatFullDate(trade.latestMarketData?.lastTradeDate)}. Not a current executable quote.` : `${freshness.label}: ${freshness.reason}`,
    };
  }
  const underlying = trade.latestMarketData?.underlyingPrice ?? null;
  const breakeven = calculateBreakeven(trade);
  const distanceToStrike = calculateDistanceToStrike(trade);
  const delta = trade.latestMarketData?.delta ?? null;
  const dte = calculateRemainingDte(trade);
  const absDelta = isFiniteNumber(delta) ? Math.abs(delta) : null;
  const triggerContext = [
    isFiniteNumber(distanceToStrike) ? `${formatPctValue(distanceToStrike)} above strike` : null,
    isFiniteNumber(absDelta) ? `${formatDelta(absDelta)} abs delta` : null,
    isFiniteNumber(dte) ? formatDteValue(dte) : null,
  ].filter(Boolean).join(', ');
  const context = [
    isFiniteNumber(distanceToStrike) ? `${formatPctValue(distanceToStrike)} above strike` : null,
    isFiniteNumber(delta) ? `delta ${formatDelta(delta)}` : null,
    isFiniteNumber(dte) ? formatDteValue(dte) : null,
  ].filter(Boolean).join(', ');
  const level = getPortfolioPositionHealthLevel(trade);

  // Compact health tiers prioritize capital danger first, then distance, delta, and near-expiry pressure.
  if (level === 'Unknown') {
    return {
      label: 'Unknown',
      color: 'var(--text-dim)',
      bg: 'var(--surface-alt)',
      border: 'var(--border)',
      title: `Unknown: missing underlying or breakeven data${context ? ` (${context})` : ''}`,
    };
  }
  if (level === 'Threatened') {
    return {
      label: 'Threatened',
      color: 'var(--red)',
      bg: 'rgba(239,68,68,0.10)',
      border: 'rgba(239,68,68,0.28)',
      title: `Threatened: underlying ${formatCurrency(underlying)} vs breakeven ${formatCurrency(breakeven)}${triggerContext ? ` (${triggerContext})` : ''}`,
    };
  }
  if (level === 'Risky') {
    return {
      label: 'Risky',
      color: 'var(--orange)',
      bg: 'rgba(251,146,60,0.10)',
      border: 'rgba(251,146,60,0.28)',
      title: `Risky: close to strike or high delta${triggerContext ? ` (${triggerContext})` : ''}`,
    };
  }
  if (level === 'Elevated') {
    return {
      label: 'Elevated',
      color: 'var(--orange)',
      bg: 'rgba(251,146,60,0.10)',
      border: 'rgba(251,146,60,0.28)',
      title: `Elevated: closer to strike or delta rising${triggerContext ? ` (${triggerContext})` : ''}`,
    };
  }
  if (level === 'Monitor') {
    return {
      label: 'Monitor',
      color: 'var(--yellow)',
      bg: 'rgba(250,204,21,0.10)',
      border: 'rgba(250,204,21,0.25)',
      title: `Monitor: watch distance, delta, or near-expiry risk${triggerContext ? ` (${triggerContext})` : ''}`,
    };
  }
  return {
    label: 'Healthy',
    color: 'var(--green)',
    bg: 'rgba(34,197,94,0.10)',
    border: 'rgba(34,197,94,0.25)',
    title: `Healthy: comfortably above strike and breakeven${context ? ` (${context})` : ''}`,
  };
}

function expiryLabel(iso: string): string {
  return formatDate(`${iso}T00:00:00`);
}

function sumValues(values: Array<number | null | undefined>): number {
  return values.reduce<number>((total, value) => total + (isFiniteNumber(value) ? value : 0), 0);
}

function completeSumValues(values: Array<number | null | undefined>): number | null {
  if (values.length === 0 || values.some(value => !isFiniteNumber(value))) return null;
  return sumValues(values);
}

function SummaryCard({ label, value, color, detail, priority }: { label: string; value: string; color?: string; detail?: string; priority?: 'primary' | 'secondary' }) {
  return (
    <div className="portfolio-summary-card rounded-lg p-2 min-w-0" data-priority={priority} title={detail} style={{ backgroundColor: 'var(--surface)', border: '1px solid var(--border)' }}>
      <div className="portfolio-summary-card__label text-[9px] uppercase tracking-wider mb-0.5" title={detail ?? label} style={{ color: 'var(--text-dim)' }}>{label}</div>
      <ChangedValue value={value} className="portfolio-summary-card__value text-xs xl:text-sm font-mono font-semibold tabular-nums" title={detail ?? value} style={{ color: color ?? 'var(--text)' }} />
    </div>
  );
}

function formatMonthlyRealizedPnlLabel(value: number): string {
  const formatted = formatCurrency(Math.abs(value), 0);
  return value < 0 ? `(${formatted})` : formatted;
}

function formatRealizedHistoryValueLabel(value: number | null, metric: RealizedHistoryMetric): string | null {
  if (!isFiniteNumber(value)) return null;
  return metric === 'realizedPnl' ? formatMonthlyRealizedPnlLabel(value) : formatPctValue(value);
}

function PortfolioPriorityStrip({
  trades,
  markBasis,
  onOpenTrade,
}: {
  trades: PortfolioTrade[];
  markBasis: MarkBasis;
  onOpenTrade: (trade: PortfolioTrade) => void;
}) {
  const attention = buildNeedsAttention(trades).slice(0, 3);
  const closeCandidates = buildCloseCandidates(trades, markBasis).slice(0, 3);
  if (attention.length === 0 && closeCandidates.length === 0) return null;
  return (
    <section className="portfolio-priority-rail" aria-label="Portfolio priorities">
      <div className="portfolio-priority-card portfolio-priority-card--attention surface-card">
        <div className="portfolio-priority-card__header">
          <div><h2>Attention queue</h2><p>Risk and quote-freshness review</p></div>
          <span className="status-badge" data-status="failed">Top {attention.length}</span>
        </div>
        <div className="portfolio-priority-list">
          {attention.map(trade => {
            const health = getPositionHealth(trade, markBasis);
            const attentionAssessment = assessPortfolioAttention(trade);
            return <button type="button" key={trade.id} className="portfolio-priority-item" onClick={() => onOpenTrade(trade)}>
              <span className="portfolio-priority-item__identity"><b>{trade.ticker} {formatCurrency(trade.strike)} Put</b><small>{expiryLabel(trade.expiration)} · {formatDteValue(calculateRemainingDte(trade))} · Health: {health.label}</small></span>
              <span className="portfolio-priority-item__value text-right" title={attentionAssessment.reasons.join(' · ') || 'Review position'} style={{ color: health.color }}>{attentionAssessment.reasons.join(' · ') || 'Review position'}</span>
            </button>;
          })}
        </div>
      </div>
      <div className="portfolio-priority-card portfolio-priority-card--close surface-card">
        <div className="portfolio-priority-card__header">
          <div><h2>Close candidates</h2><p>Policy-qualified redeploy opportunities</p></div>
          <span className="status-badge" data-status="fresh">Top {closeCandidates.length}</span>
        </div>
        <div className="portfolio-priority-list">
          {closeCandidates.length === 0 ? <p className="portfolio-priority-empty">No policy-qualified closes yet.</p> : closeCandidates.map(candidate => (
            <button type="button" key={candidate.trade.id} className="portfolio-priority-item" onClick={() => onOpenTrade(candidate.trade)}>
              <span className="portfolio-priority-item__identity"><b>{candidate.trade.ticker} {formatCurrency(candidate.trade.strike)} Put</b><small>{candidate.reasons[0] ?? 'Review position'}</small></span>
              <span className="portfolio-priority-item__value" style={{ color: 'var(--positive)' }}>{formatPctValue(candidate.percentCaptured)}</span>
            </button>
          ))}
        </div>
      </div>
    </section>
  );
}

function MarkBasisToggle({ markBasis, onChange }: { markBasis: MarkBasis; onChange: (basis: MarkBasis) => void }) {
  return (
    <div className="mark-basis-toggle flex items-center gap-1.5 min-w-0 whitespace-nowrap">
      <span className="text-[10px] uppercase tracking-wider font-semibold whitespace-nowrap" style={{ color: 'var(--text-muted)' }}>Mark book at</span>
      <div className="inline-flex rounded-lg overflow-hidden w-fit" style={{ border: '1px solid var(--border)' }}>
        {MARK_BASIS_OPTIONS.map((option, index) => (
          <button
            key={option}
            type="button"
            aria-pressed={markBasis === option}
            onClick={() => onChange(option)}
            className="portfolio-mark-basis-control px-2.5 py-2 text-xs font-semibold min-w-[48px] sm:min-w-[52px]"
            style={{
              backgroundColor: markBasis === option ? 'var(--accent)' : 'var(--surface-alt)',
              color: markBasis === option ? 'white' : 'var(--text-muted)',
              borderRight: index < MARK_BASIS_OPTIONS.length - 1 ? '1px solid var(--border)' : '0',
            }}
          >
            {option.charAt(0).toUpperCase() + option.slice(1)}
          </button>
        ))}
      </div>
    </div>
  );
}

function DisplayToggle({ checked, onChange, label, className = '' }: { checked: boolean; onChange: (checked: boolean) => void; label: string; className?: string }) {
  return (
    <label className={`inline-flex items-center gap-1.5 rounded-lg px-2 py-1.5 text-[11px] whitespace-nowrap cursor-pointer ${className}`} style={{ backgroundColor: 'var(--surface)', color: 'var(--text-muted)', border: '1px solid var(--border)' }}>
      <input type="checkbox" checked={checked} onChange={event => onChange(event.target.checked)} className="h-3.5 w-3.5" />
      {label}
    </label>
  );
}

function formatShortDate(iso: string): string {
  return formatDate(`${iso}T00:00:00`);
}

function formatCompactCurrency(value: number | null | undefined): string {
  return isFiniteNumber(value) ? formatCurrency(value, 0) : DASH;
}

function formatGroupPercentCaptured(group: Pick<PortfolioExposureGroup, 'premiumCollected' | 'totalGainLoss'>): string {
  if (!isFiniteNumber(group.premiumCollected) || group.premiumCollected <= 0 || !isFiniteNumber(group.totalGainLoss)) return DASH;
  return formatPercent(group.totalGainLoss / group.premiumCollected, 1);
}

function formatExposurePercent(value: number, total: number): string {
  return total > 0 ? formatPercent(value / total) : DASH;
}

function CompactExposureBars({
  title,
  groups,
  labelFormatter = value => value,
  emptyLabel,
  onGroupClick,
}: {
  title: string;
  groups: PortfolioExposureGroup[];
  labelFormatter?: (value: string) => string;
  emptyLabel: string;
  onGroupClick?: (group: PortfolioExposureGroup) => void;
}) {
  const max = Math.max(...groups.map(group => group.grossRisk), 0);
  const totalGrossRisk = sumValues(groups.map(group => group.grossRisk));
  return (
    <section className="rounded-lg p-3 min-w-0 h-full flex flex-col" style={{ backgroundColor: 'var(--surface)', border: '1px solid var(--border)' }}>
      <div className="flex items-center justify-between mb-2 shrink-0">
        <h3 className="text-xs font-semibold" style={{ color: 'var(--text-muted)' }}>{title}</h3>
        <span className="text-[10px]" style={{ color: 'var(--text-dim)' }}>{groups.length} buckets</span>
      </div>
      {groups.length === 0 ? (
        <p className="text-xs" style={{ color: 'var(--text-dim)' }}>{emptyLabel}</p>
      ) : (
        <div className="space-y-1.5 max-h-[240px] overflow-y-auto pr-1 min-h-0">
          {groups.map(group => {
            const width = max > 0 ? Math.max(3, (group.grossRisk / max) * 100) : 0;
            const tooltip = [
              `Gross Risk: ${formatCurrency(group.grossRisk, 0)}`,
              `Net Risk: ${formatCurrency(group.netCapitalAtRisk, 0)}`,
              `Premium: ${formatCurrency(group.premiumCollected, 0)}`,
              `Positions: ${group.tradeCount}`,
              `Entry AY: ${formatPctValue(group.originalAY)}`,
              `Weighted Avg Delta: ${formatDelta(group.weightedAverageDelta)}`,
              `Current AY: ${formatPctValue(group.currentAY)}`,
              `% Captured: ${formatGroupPercentCaptured(group)}`,
            ].join('\n');
            return (
              <button type="button" key={group.key} title={tooltip} onClick={() => onGroupClick?.(group)} className={`block w-full rounded px-1 py-0.5 text-left ${onGroupClick ? 'cursor-pointer hover:bg-white/5 focus:outline-none focus:ring-1 focus:ring-blue-400/40' : ''}`}>
                <div className="flex items-center justify-between gap-2 text-[12px] leading-none mb-1">
                  <span className="font-medium truncate" style={{ color: 'var(--text)' }}>{labelFormatter(group.label)}</span>
                  <span className="font-mono tabular-nums flex-shrink-0" style={{ color: 'var(--text-secondary)' }}>
                    {formatCompactCurrency(group.grossRisk)} <span style={{ color: 'var(--text-dim)' }}>{formatExposurePercent(group.grossRisk, totalGrossRisk)}</span>
                  </span>
                </div>
                <div className="h-2 rounded-full overflow-hidden" style={{ backgroundColor: 'var(--surface-alt)' }}>
                  <div className="motion-analytical-bar h-full rounded-full" style={{ width: `${width}%`, backgroundColor: 'var(--accent)' }} />
                </div>
                <div className="flex justify-between gap-2 mt-1 text-[11px] leading-none" style={{ color: 'var(--text-dim)' }}>
                  <span>{group.tradeCount} position{group.tradeCount === 1 ? '' : 's'}</span>
                  <span className="truncate tabular-nums">Prem {formatCompactCurrency(group.premiumCollected)} · Captured {formatGroupPercentCaptured(group)} · Δ {formatDelta(group.weightedAverageDelta)} · Current AY {formatPctValue(group.currentAY)}</span>
                </div>
              </button>
            );
          })}
        </div>
      )}
    </section>
  );
}

function NeedsAttentionList({
  items,
  onDetailsClick,
  onNavigate,
  optionsNavigationState,
  onOptionsNavigate,
}: {
  items: PortfolioTrade[];
  onDetailsClick: (trade: PortfolioTrade) => void;
  onNavigate: (trade: PortfolioTrade) => void;
  optionsNavigationState?: unknown;
  onOptionsNavigate?: PortfolioOptionsLinkClick;
}) {
  return (
    <section className="rounded-lg p-3 min-w-0 h-full flex flex-col" style={{ backgroundColor: 'var(--surface)', border: '1px solid var(--border)' }}>
      <div className="flex items-center justify-between mb-2 shrink-0">
        <h3 className="text-xs font-semibold" style={{ color: 'var(--text-muted)' }}>Needs Attention</h3>
        <span className="text-[10px]" style={{ color: 'var(--text-dim)' }}>Top {items.length}</span>
      </div>
      {items.length === 0 ? (
        <p className="text-xs" style={{ color: 'var(--text-dim)' }}>No positions need review.</p>
      ) : (
        <div className="space-y-1 max-h-[240px] overflow-y-auto pr-1 min-h-0">
          {items.map(trade => {
            const beDistance = getTradeDistanceToBreakeven(trade);
            const strikeDistance = getTradeDistanceToStrike(trade);
            const freshness = getPortfolioQuoteFreshness(trade);
            const quoteEligible = isPortfolioQuoteDecisionEligible(trade);
            const attentionAssessment = assessPortfolioAttention(trade);
            return (
              <div key={trade.id} className="portfolio-analytics-item grid grid-cols-[minmax(88px,1fr)_auto] gap-2 rounded px-2 py-1.5" style={{ backgroundColor: 'var(--surface-alt)', border: '1px solid var(--border)' }}>
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <Link to={buildOptionsPath(trade.ticker, trade.expiration)} state={optionsNavigationState ?? PORTFOLIO_DEFAULT_OPTIONS_STATE} onClick={event => onOptionsNavigate?.(event, trade)} className="font-mono text-[13px] leading-none font-bold truncate underline-offset-2 hover:underline" style={{ color: 'var(--accent-light)' }}>{trade.ticker}</Link>
                    <button onClick={() => onNavigate(trade)} className="font-mono text-[13px] leading-none truncate underline-offset-2 hover:underline" style={{ color: 'var(--text)' }}>{formatCurrency(trade.strike, 0)} Put</button>
                    <button onClick={() => onDetailsClick(trade)} className="rounded px-1 py-0.5 text-[9px]" title="Open option details" style={{ color: 'var(--text-muted)', border: '1px solid var(--border)' }}>Details</button>
                  </div>
                  <div className="text-[11px] leading-none truncate mt-1" style={{ color: 'var(--text-dim)' }}>{expiryLabel(trade.expiration)} · {formatDteValue(calculateRemainingDte(trade))}</div>
                </div>
                {quoteEligible ? <div className="text-right font-mono text-[11px] leading-none tabular-nums space-y-0.5">
                  <div style={{ color: percentColor(beDistance) }}>BE {formatPctValue(beDistance)}</div>
                  <div style={{ color: percentColor(strikeDistance) }}>Strike {formatPctValue(strikeDistance)}</div>
                  <div style={{ color: 'var(--text-muted)' }}>{formatCompactCurrency(getTradeGrossRisk(trade))}</div>
                  <div className="mt-1 max-w-[150px] whitespace-normal text-[10px] leading-tight" style={{ color: 'var(--yellow)' }}>{attentionAssessment.reasons.join(' · ') || 'Review position'}</div>
                </div> : <div className="text-right text-[11px] leading-tight" title={freshness.reason} style={{ color: 'var(--yellow)' }}>{attentionAssessment.reasons.join(' · ') || 'Needs fresh quote'}</div>}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}

function CloseCandidatesCard({ candidates, onNavigate, optionsNavigationState, onOptionsNavigate }: { candidates: CloseCandidate[]; onNavigate: (trade: PortfolioTrade) => void; optionsNavigationState?: unknown; onOptionsNavigate?: PortfolioOptionsLinkClick }) {
  return (
    <section className="rounded-lg p-3 min-w-0 h-full flex flex-col" style={{ backgroundColor: 'var(--surface)', border: '1px solid var(--border)' }}>
      <div className="flex items-start justify-between gap-2 mb-2 shrink-0">
        <div>
          <h3 className="text-xs font-semibold" style={{ color: 'var(--text-muted)' }}>Close Candidates</h3>
          <p className="text-[10px]" style={{ color: 'var(--text-dim)' }}>Potential close/redeploy candidates.</p>
        </div>
        <span className="text-[10px]" style={{ color: 'var(--text-dim)' }}>Top {candidates.length}</span>
      </div>
      {candidates.length === 0 ? (
        <p className="text-xs" style={{ color: 'var(--text-dim)' }}>No obvious close candidates at the selected mark.</p>
      ) : (
        <div className="space-y-1 max-h-[220px] overflow-y-auto pr-1 min-h-0">
          {candidates.map(candidate => (
            <div key={candidate.trade.id} className="portfolio-analytics-item block w-full rounded px-2 py-1.5 text-left" title={candidate.reasons.join(', ')} style={{ backgroundColor: 'var(--surface-alt)', border: '1px solid var(--border)' }}>
              <div className="grid grid-cols-[minmax(88px,1fr)_auto_auto] gap-2 items-baseline">
                <Link to={buildOptionsPath(candidate.trade.ticker, candidate.trade.expiration)} state={optionsNavigationState ?? PORTFOLIO_DEFAULT_OPTIONS_STATE} onClick={event => onOptionsNavigate?.(event, candidate.trade)} className="text-left font-mono text-[13px] leading-none font-bold truncate underline-offset-2 hover:underline" style={{ color: 'var(--accent-light)' }}>{candidate.trade.ticker}</Link>
                <span className="font-mono text-[12px] leading-none tabular-nums" style={{ color: pnlColor(candidate.percentCaptured) }}>{formatPctValue(candidate.percentCaptured)}</span>
                <span className="font-mono text-[12px] leading-none tabular-nums" style={{ color: 'var(--text-secondary)' }}>{formatCurrency(candidate.remainingPremium, 0)}</span>
              </div>
              <button type="button" onClick={() => onNavigate(candidate.trade)} className="grid w-full grid-cols-[minmax(88px,1fr)_auto_auto] gap-2 text-left text-[11px] leading-none mt-1 hover:opacity-80 focus:outline-none" title="Show in Schedule" style={{ color: 'var(--text-dim)' }}>
                <span className="truncate">{expiryLabel(candidate.trade.expiration)} {formatCurrency(candidate.trade.strike, 0)} Put</span>
                <span className="font-mono tabular-nums">{formatPctValue(candidate.currentAnnualizedYield)} Current AY</span>
                <span className="font-mono tabular-nums">{formatDteValue(candidate.dte)}</span>
              </button>
              <div className="mt-1 text-[10px] leading-4" style={{ color: 'var(--text-dim)' }}>{candidate.reasons.join(' · ')}</div>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

function ConcentrationBars({
  title,
  groups,
  totalGrossRisk,
  maxItems = 6,
  onGroupClick,
}: {
  title: string;
  groups: PortfolioExposureGroup[];
  totalGrossRisk: number;
  maxItems?: number;
  onGroupClick?: (group: PortfolioExposureGroup) => void;
}) {
  const visible = groups.slice(0, maxItems);
  const max = Math.max(...visible.map(group => group.grossRisk), 0);
  return (
    <section className="rounded-lg p-3 min-w-0 h-full flex flex-col" style={{ backgroundColor: 'var(--surface)', border: '1px solid var(--border)' }}>
      <div className="flex items-center justify-between mb-2 shrink-0">
        <h3 className="text-xs font-semibold" style={{ color: 'var(--text-muted)' }}>{title}</h3>
        <span className="text-[10px]" style={{ color: 'var(--text-dim)' }}>{groups.length} groups</span>
      </div>
      {visible.length === 0 ? (
        <p className="text-xs" style={{ color: 'var(--text-dim)' }}>No concentration data.</p>
      ) : (
        <div className="space-y-2 max-h-[240px] overflow-y-auto pr-1 min-h-0">
          {visible.map(group => {
            const width = max > 0 ? Math.max(4, group.grossRisk / max * 100) : 0;
            return (
              <button type="button" key={group.key} title={groupTooltip(group)} onClick={() => onGroupClick?.(group)} className={`block w-full rounded px-1 py-0.5 text-left ${onGroupClick ? 'cursor-pointer hover:bg-white/5 focus:outline-none focus:ring-1 focus:ring-blue-400/40' : ''}`}>
                <div className="flex items-center justify-between gap-2 text-[12px] leading-none mb-1">
                  <span className="font-medium truncate" style={{ color: 'var(--text)' }}>{group.label}</span>
                  <span className="font-mono tabular-nums flex-shrink-0" style={{ color: 'var(--text-secondary)' }}>{formatCompactCurrency(group.grossRisk)}</span>
                </div>
                <div className="h-2 rounded-full overflow-hidden" style={{ backgroundColor: 'var(--surface-alt)' }}>
                  <div className="motion-analytical-bar h-full rounded-full" style={{ width: `${width}%`, backgroundColor: 'var(--accent)' }} />
                </div>
                <div className="flex justify-between gap-2 mt-1 text-[11px] leading-none" style={{ color: 'var(--text-dim)' }}>
                  <span>{formatPctValue(percentOfTotal(group.grossRisk, totalGrossRisk))}</span>
                  <span className="truncate tabular-nums">{group.tradeCount} positions · Captured {formatGroupPercentCaptured(group)} · Δ {formatDelta(group.weightedAverageDelta)} · Current AY {formatPctValue(group.currentAY)}</span>
                </div>
              </button>
            );
          })}
        </div>
      )}
    </section>
  );
}

function percentOfTotal(value: number | null | undefined, total: number | null | undefined): number | null {
  return isFiniteNumber(value) && isFiniteNumber(total) && total > 0 ? value / total : null;
}

function groupTooltip(group: PortfolioExposureGroup): string {
  return [
    `Gross Risk: ${formatCurrency(group.grossRisk, 0)}`,
    `Net Risk: ${formatCurrency(group.netCapitalAtRisk, 0)}`,
    `Premium: ${formatCurrency(group.premiumCollected, 0)}`,
    `Gain/Loss: ${formatCurrency(group.totalGainLoss, 0)}`,
    `Delta Exposure: ${formatSignedNumber(group.deltaExposure)}`,
    `Underlying Eq.: ${formatCurrency(group.underlyingEquivalentExposure, 0)}`,
    `Weighted Avg Delta: ${formatDelta(group.weightedAverageDelta)}`,
    `Current AY: ${formatPctValue(group.currentAY)}`,
    `% Captured: ${formatGroupPercentCaptured(group)}`,
    `Positions: ${group.tradeCount}`,
  ].join('\n');
}

function getArchiveOutcomeLabel(trade: PortfolioTrade): string {
  return historyOutcomeLabel(trade);
}

function getArchiveOutcomeColor(trade: PortfolioTrade): string {
  if (trade.status === 'assigned') return 'var(--orange)';
  if (getArchiveOutcomeLabel(trade) === 'Mixed') return 'var(--yellow)';
  if (trade.status === 'expired_price_pending' || trade.resolutionType === 'expired_price_pending') return 'var(--yellow)';
  if (trade.resolutionType === 'expired_itm') return 'var(--red)';
  if (trade.resolutionType === 'expired_worthless' || trade.status === 'expired') return 'var(--green)';
  return 'var(--text-muted)';
}

function getArchivedPremium(trade: PortfolioTrade): number | null {
  return historyPremium(trade);
}

function getArchivedRealizedPnl(trade: PortfolioTrade): number | null {
  return historyRealizedPnl(trade);
}

function buildArchiveSummary(archivedTrades: PortfolioTrade[]) {
  const analytics = buildHistoryAnalytics(archivedTrades);
  return {
    ...analytics,
    archivedTrades: archivedTrades.length,
    avgPercentCaptured: analytics.blendedCapture,
    expiredWorthless: archivedTrades.filter(trade => trade.status === 'expired' && trade.resolutionType === 'expired_worthless').length,
    expiredItm: archivedTrades.filter(trade => trade.status === 'expired' && trade.resolutionType === 'expired_itm').length,
  };
}

function formatHistoryCoverage(value: number | null | undefined): string {
  return isFiniteNumber(value) ? `${(value * 100).toFixed(1)}%` : 'unavailable';
}

function parseNumber(value: string): number | null {
  if (value.trim() === '') return null;
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : null;
}

function formatEntryDeltaInput(value: number | null | undefined): string {
  if (!isFiniteNumber(value)) return '';
  // Four decimal places are enough for spreadsheet reconciliation without
  // turning a stored value into an uncontrolled 15–17 digit input string.
  if (value === 0) return '0';
  return value.toFixed(4).replace(/0+$/, '').replace(/\.$/, '');
}

function formatEntryIvInput(value: number | null | undefined): string {
  if (!isValidEntryIv(value)) return '';
  return value.toFixed(4).replace(/0+$/, '').replace(/\.$/, '');
}

function TradeModal({ trade, seed = null, onClose, onSave, onDelete, onAssign }: TradeModalProps) {
  const marketDate = usMarketDateIso();
  const [ticker, setTicker] = useState(trade?.ticker ?? seed?.ticker ?? '');
  const [expiration, setExpiration] = useState(trade?.expiration ?? seed?.expiration ?? '');
  const [strike, setStrike] = useState(trade ? String(trade.strike) : seed && Number.isFinite(seed.strike) ? String(seed.strike) : '');
  const [contracts, setContracts] = useState(trade ? String(trade.contracts) : seed ? '' : '1');
  const [soldPrice, setSoldPrice] = useState(trade ? String(trade.soldPrice) : '');
  const [soldDate, setSoldDate] = useState(trade?.soldDate ?? (seed ? '' : todayIso()));
  const [tradeMode, setTradeMode] = useState<ManualTradeMode>(() => trade ? inferManualTradeMode(trade, marketDate) : seed?.expiration ? inferManualTradeModeFromExpiration(seed.expiration, marketDate) : 'open');
  const [historicalOutcome, setHistoricalOutcome] = useState<HistoricalTradeOutcome>(() => inferHistoricalTradeOutcome(trade));
  const [notes, setNotes] = useState(trade?.notes ?? '');
  const [closePrice, setClosePrice] = useState(trade?.closePrice != null ? String(trade.closePrice) : '');
  const [closeDate, setCloseDate] = useState(trade?.closeDate ?? todayIso());
  const [entryDelta, setEntryDelta] = useState(formatEntryDeltaInput(trade?.entryDelta));
  const [entryDeltaValue, setEntryDeltaValue] = useState<number | null>(trade?.entryDelta ?? null);
  const [entryDeltaDirty, setEntryDeltaDirty] = useState(false);
  const [entryIv, setEntryIv] = useState(formatEntryIvInput(trade?.entryIv));
  const [entryIvDirty, setEntryIvDirty] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState('');
  const overlayRef = useRef<HTMLDivElement | null>(null);
  const dialogRef = useRef<HTMLElement | null>(null);
  useBlockingOverlayBehavior({
    panelRef: dialogRef,
    overlayRef,
    initialFocusRef: dialogRef,
    onEscape: onClose,
  });

  const parsed = {
    strike: parseNumber(strike),
    contracts: parseNumber(contracts),
    soldPrice: parseNumber(soldPrice),
    closePrice: parseNumber(closePrice),
    entryDelta: parseNumber(entryDelta),
    entryIv: parseNumber(entryIv),
  };

  const normalizedEntryDelta = entryDelta.trim() === ''
    ? null
    : tradeMode === 'historical' && entryDeltaValue != null && Math.abs(entryDeltaValue) <= 1
      ? normalizeManualHistoricalEntryDelta(entryDeltaValue)
      : entryDeltaValue;
  const isClosedHistorical = tradeMode === 'historical' && historicalOutcome === 'closed';
  const historicalRequiresPastExpiration = tradeMode === 'historical' && historicalOutcome !== 'closed';

  const validation = {
    ticker: ticker.trim().length > 0,
    expiration: /^\d{4}-\d{2}-\d{2}$/.test(expiration)
      && (tradeMode === 'open' ? expiration >= marketDate : !historicalRequiresPastExpiration || isPastExpirationDate(expiration, marketDate)),
    strike: parsed.strike != null && parsed.strike > 0,
    contracts: parsed.contracts != null && Number.isInteger(parsed.contracts) && parsed.contracts > 0,
    soldPrice: parsed.soldPrice != null && parsed.soldPrice >= 0,
    soldDate: /^\d{4}-\d{2}-\d{2}$/.test(soldDate) && (!expiration || soldDate <= expiration),
    closePrice: !isClosedHistorical || (parsed.closePrice != null && parsed.closePrice >= 0),
    closeDate: !isClosedHistorical || (/^\d{4}-\d{2}-\d{2}$/.test(closeDate) && closeDate >= soldDate && closeDate <= expiration && closeDate <= marketDate),
    entryDelta: entryDelta.trim() === '' || (tradeMode === 'historical'
      ? parsed.entryDelta != null && Math.abs(parsed.entryDelta) <= 1
      : isValidEntryDelta(parsed.entryDelta)),
    entryIv: entryIv.trim() === '' || isValidEntryIv(parsed.entryIv),
  };
  const isValid = Object.values(validation).every(Boolean);
  const showEntrySnapshots = trade != null || tradeMode === 'historical';
  const entryDeltaFields = showEntrySnapshots && validation.entryDelta
    ? buildEntryDeltaEditPatch(
      trade ?? { entryDelta: undefined, entryDeltaSource: undefined, entryDeltaCapturedAt: undefined },
      entryDeltaDirty ? normalizedEntryDelta : trade?.entryDelta ?? normalizedEntryDelta,
    )
    : {};
  const entryIvFields = showEntrySnapshots && validation.entryIv
    ? buildEntryIvEditPatch(
      trade ?? { entryIv: undefined, entryIvSource: undefined, entryIvCapturedAt: undefined },
      entryIvDirty ? parsed.entryIv : trade?.entryIv ?? parsed.entryIv,
    )
    : {};
  const saveIntent: ManualTradeSaveIntent = {
    mode: tradeMode,
    ...(tradeMode === 'historical' ? { historicalOutcome } : {}),
  };
  const draftInput: PortfolioTradeInput = {
    ticker: ticker.trim().toUpperCase(),
    optionType: 'put',
    strike: parsed.strike as number,
    expiration,
    contracts: parsed.contracts as number,
    soldPrice: parsed.soldPrice as number,
    soldDate,
    status: tradeMode === 'open' ? 'open' : historicalOutcome === 'closed' ? 'closed' : historicalOutcome === 'assigned' ? 'assigned' : 'open',
    notes,
    closePrice: isClosedHistorical ? parsed.closePrice ?? undefined : undefined,
    closeDate: isClosedHistorical ? closeDate : undefined,
    entryVixClose: trade?.soldDate === soldDate ? trade.entryVixClose : undefined,
    entryVixDate: trade?.soldDate === soldDate ? trade.entryVixDate : undefined,
    entryVixSource: trade?.soldDate === soldDate ? trade.entryVixSource : undefined,
    ...entryDeltaFields,
    ...entryIvFields,
    entrySnapshot: trade?.entrySnapshot,
    latestMarketData: trade?.latestMarketData,
    importedSnapshot: trade?.importedSnapshot,
  };

  const previewTrade: PortfolioTrade | null = isValid
    ? prepareManualTradeForSave(draftInput, trade, saveIntent).trade
    : null;

  const modeGuidance = !trade && tradeMode === 'historical' && historicalOutcome === 'held_to_expiration' && isPastExpirationDate(expiration, marketDate)
    ? 'This past expiration uses Historical / Realized mode, with Held to Expiration selected by default.'
    : tradeMode === 'open' && isPastExpirationDate(expiration, marketDate)
      ? 'Open trades require an unexpired expiration. Choose Historical / Realized to record how this trade ended.'
      : tradeMode === 'historical' && historicalRequiresPastExpiration && expiration && !isPastExpirationDate(expiration, marketDate)
        ? 'Held/assigned records need a past expiration. Choose Closed / Bought Back if this trade was exited before expiration.'
        : '';

  const handleModeChange = (mode: ManualTradeMode) => {
    setTradeMode(mode);
    setSubmitted(false);
    setSaveError('');
  };

  const handleEntryDeltaChange = (value: string) => {
    setEntryDelta(value);
    setEntryDeltaValue(parseNumber(value));
    setEntryDeltaDirty(true);
    setSaveError('');
  };

  const handleEntryDeltaBlur = () => {
    const value = parseNumber(entryDelta);
    if (value == null) return;
    const normalized = tradeMode === 'historical' && Math.abs(value) <= 1
      ? normalizeManualHistoricalEntryDelta(value)
      : value;
    if (normalized != null && (tradeMode === 'historical' ? Math.abs(value) <= 1 : isValidEntryDelta(value))) {
      setEntryDeltaValue(normalized);
      setEntryDelta(formatEntryDeltaInput(normalized));
    }
  };

  const resetForNextTrade = () => {
    setTicker('');
    setExpiration('');
    setStrike('');
    setContracts('1');
    setSoldPrice('');
    setSoldDate(todayIso());
    setNotes('');
    setClosePrice('');
    setCloseDate(todayIso());
    setEntryDelta('');
    setEntryDeltaValue(null);
    setEntryDeltaDirty(false);
    setEntryIv('');
    setEntryIvDirty(false);
    // Historical entry is the repeated workflow; start each next row at its
    // normal Held to Expiration outcome while retaining the selected mode.
    setHistoricalOutcome('held_to_expiration');
    setSubmitted(false);
    setSaveError('');
  };

  const submit = async (keepOpen = false) => {
    setSubmitted(true);
    if (!isValid || saving) return;
    setSaving(true);
    setSaveError('');
    try {
      const saved = await onSave(draftInput, saveIntent, trade?.id, { keepOpen });
      if (!saved) {
        setSaveError('Could not save this trade. Review the fields and try again.');
        setSaving(false);
      } else if (keepOpen) {
        resetForNextTrade();
        setSaving(false);
      }
    } catch {
      setSaveError('Could not save this trade. Review the fields and try again.');
      setSaving(false);
    }
  };

  const errorText = (ok: boolean, label: string) => submitted && !ok ? <p role="alert" className="mt-1 text-[11px]" style={{ color: 'var(--red)' }}>{label}</p> : null;
  const inputClass = 'w-full rounded-lg px-3 py-2 text-base sm:text-sm outline-none min-h-[44px]';
  const optionClass = 'trade-modal-choice flex min-h-11 cursor-pointer items-center gap-2 rounded-lg border px-3 py-2 text-xs';
  const choiceStyle = (selected: boolean) => ({
    backgroundColor: selected ? 'var(--accent-bg)' : 'var(--input-bg)',
    borderColor: selected ? 'var(--accent-border)' : 'var(--border)',
    color: selected ? 'var(--text)' : 'var(--text-muted)',
  });

  return (
    <div ref={overlayRef} className="fixed inset-0 z-[130]">
      <button type="button" aria-label="Close add trade modal" onClick={onClose} className="motion-backdrop absolute inset-0 bg-black/55" />
      <section ref={dialogRef} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby="trade-modal-title" className="portfolio-trade-sheet absolute inset-x-0 bottom-0 max-h-[96dvh] overflow-y-auto rounded-t-2xl p-3 shadow-2xl sm:inset-x-1/2 sm:top-1/2 sm:bottom-auto sm:max-h-[calc(100dvh-1rem)] sm:w-[760px] sm:-translate-x-1/2 sm:-translate-y-1/2 sm:rounded-xl sm:p-4" style={{ backgroundColor: 'var(--bg)', border: '1px solid var(--border)' }}>
        <div className="mx-auto mb-2 h-1 w-10 rounded-full sm:hidden" aria-hidden="true" style={{ backgroundColor: 'var(--border-strong)' }} />
        <div className="mb-3 flex items-start justify-between gap-3">
          <div>
            <h2 id="trade-modal-title" className="text-lg font-bold" style={{ color: 'var(--text)' }}>{trade ? 'Edit Sold Put' : seed ? 'Add to Position' : 'Add Sold Put'}</h2>
            <p className="mt-1 text-xs" style={{ color: 'var(--text-muted)' }}>{trade ? 'Correct this independently tracked entry lot.' : seed ? 'Create a new entry lot for this exact contract.' : 'Track a current or historical short put.'}</p>
          </div>
          <button type="button" onClick={onClose} aria-label="Close add trade modal" className="icon-button min-h-11 min-w-11 rounded-lg text-lg" style={{ color: 'var(--text-muted)', border: '1px solid var(--border)' }}>×</button>
        </div>

        {trade && <p className="mb-3 rounded-lg px-3 py-2 text-[11px] leading-4" style={{ color: 'var(--text-muted)', backgroundColor: 'var(--surface)', border: '1px solid var(--border)' }}>Editing changes this original entry. If contracts were entered separately later, add them as a new entry instead.</p>}

        <fieldset className="trade-modal-section mb-3 rounded-lg border p-2.5" style={{ borderColor: 'var(--border)', backgroundColor: 'var(--surface)' }}>
          <legend className="px-1 text-[10px] font-semibold uppercase tracking-wider" style={{ color: 'var(--text-dim)' }}>Trade mode</legend>
          <div role="radiogroup" aria-label="Trade mode" className="grid grid-cols-2 gap-2">
            {([{ value: 'open', label: 'Open', detail: 'Current position' }, { value: 'historical', label: 'Historical / Realized', detail: 'Already ended' }] as Array<{ value: ManualTradeMode; label: string; detail: string }>).map(option => {
              const selected = tradeMode === option.value;
              return <button type="button" key={option.value} role="radio" aria-checked={selected} onClick={() => handleModeChange(option.value)} className={optionClass} style={choiceStyle(selected)}><span className={`h-2 w-2 rounded-full ${selected ? 'bg-[var(--accent)]' : 'border'}`} style={selected ? undefined : { borderColor: 'var(--border-strong)' }} aria-hidden="true" /><span><b className="block font-semibold">{option.label}</b><span className="text-[10px]" style={{ color: 'var(--text-dim)' }}>{option.detail}</span></span></button>;
            })}
          </div>
          {modeGuidance && <p role="status" className="mt-2 text-[11px] leading-4" style={{ color: 'var(--yellow)' }}>{modeGuidance}</p>}
          {!trade && tradeMode === 'open' && <p className="mt-2 text-[11px]" style={{ color: 'var(--text-dim)' }}>Entry Delta and Entry IV are captured automatically from exact-contract data when available.</p>}
        </fieldset>

        <div className="trade-modal-fields grid grid-cols-1 gap-2 sm:grid-cols-2 sm:gap-2.5">
          <label>
            <span className="mb-1 block text-[10px] uppercase tracking-wider" style={{ color: 'var(--text-muted)' }}>Ticker</span>
            <input aria-label="Ticker" value={ticker} onChange={event => { setTicker(event.target.value.toUpperCase()); setSaveError(''); }} className={`${inputClass} font-mono`} style={{ backgroundColor: 'var(--input-bg)', border: '1px solid var(--border)', color: 'var(--text)' }} />
            {errorText(validation.ticker, 'Ticker is required.')}
          </label>
          <label>
            <span className="mb-1 block text-[10px] uppercase tracking-wider" style={{ color: 'var(--text-muted)' }}>Expiration</span>
            <input type="date" value={expiration} onChange={event => {
              const value = event.target.value;
              setExpiration(value);
              if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
                const nextMode = inferManualTradeModeFromExpiration(value, marketDate);
                setTradeMode(currentMode => {
                  if (nextMode === 'historical' && currentMode !== 'historical') setHistoricalOutcome('held_to_expiration');
                  return nextMode;
                });
              }
              setSaveError('');
            }} className={inputClass} style={{ backgroundColor: 'var(--input-bg)', border: '1px solid var(--border)', color: 'var(--text)' }} />
            {errorText(validation.expiration, tradeMode === 'open' ? 'Open positions require an unexpired expiration date.' : historicalRequiresPastExpiration ? 'Held/assigned historical positions require a past expiration date.' : 'Expiration is required.')}
          </label>
          <label>
            <span className="mb-1 block text-[10px] uppercase tracking-wider" style={{ color: 'var(--text-muted)' }}>Strike</span>
            <input aria-label="Strike" value={strike} inputMode="decimal" onChange={event => { setStrike(event.target.value); setSaveError(''); }} onBlur={() => parsed.strike != null && parsed.strike > 0 ? setStrike(String(parsed.strike)) : undefined} className={`${inputClass} font-mono`} style={{ backgroundColor: 'var(--input-bg)', border: '1px solid var(--border)', color: 'var(--text)' }} />
            {errorText(validation.strike, 'Strike must be greater than 0.')}
          </label>
          <label>
            <span className="mb-1 block text-[10px] uppercase tracking-wider" style={{ color: 'var(--text-muted)' }}>Contracts</span>
            <input aria-label="Contracts" value={contracts} inputMode="numeric" onChange={event => /^\d*$/.test(event.target.value) && (setContracts(event.target.value), setSaveError(''))} onBlur={() => validation.contracts ? setContracts(String(parsed.contracts)) : undefined} className={`${inputClass} font-mono`} style={{ backgroundColor: 'var(--input-bg)', border: '1px solid var(--border)', color: 'var(--text)' }} />
            {errorText(validation.contracts, 'Contracts must be a positive whole number.')}
          </label>
          <label>
            <span className="mb-1 block text-[10px] uppercase tracking-wider" style={{ color: 'var(--text-muted)' }}>{tradeMode === 'historical' ? 'Sold Price (Net)' : 'Sold Price'}</span>
            <input aria-label={tradeMode === 'historical' ? 'Sold Price (Net)' : 'Sold Price'} value={soldPrice} inputMode="decimal" onChange={event => { setSoldPrice(event.target.value); setSaveError(''); }} onBlur={() => parsed.soldPrice != null && parsed.soldPrice >= 0 ? setSoldPrice(String(parsed.soldPrice)) : undefined} className={`${inputClass} font-mono`} style={{ backgroundColor: 'var(--input-bg)', border: '1px solid var(--border)', color: 'var(--text)' }} />
            {errorText(validation.soldPrice, 'Sold price must be 0 or more.')}
          </label>
          <label>
            <span className="mb-1 block text-[10px] uppercase tracking-wider" style={{ color: 'var(--text-muted)' }}>{tradeMode === 'historical' ? 'Sold Date / Entry Date' : 'Sold Date'}</span>
            <input type="date" value={soldDate} onChange={event => setSoldDate(event.target.value)} className={inputClass} style={{ backgroundColor: 'var(--input-bg)', border: '1px solid var(--border)', color: 'var(--text)' }} />
            {errorText(validation.soldDate, 'Sold date is required.')}
          </label>
          {showEntrySnapshots && (
            <>
            <label>
              <span className="mb-1 block text-[10px] uppercase tracking-wider" style={{ color: 'var(--text-muted)' }}>Entry Delta (optional)</span>
              <input aria-label="Entry Delta (optional)" value={entryDelta} inputMode="decimal" placeholder={tradeMode === 'historical' ? '0.1235 or -0.1235' : '-0.20'} onChange={event => handleEntryDeltaChange(event.target.value)} onBlur={handleEntryDeltaBlur} className={`${inputClass} font-mono`} style={{ backgroundColor: 'var(--input-bg)', border: '1px solid var(--border)', color: 'var(--text)' }} />
              <p className="mt-1 text-[11px]" style={{ color: 'var(--text-dim)' }}>{tradeMode === 'historical' ? 'Historical put Delta. Enter 0.1235 or -0.1235; it is stored as the canonical put Delta.' : 'Stored historical Delta at entry. Edit to replace it, or clear it when unavailable.'}</p>
              {errorText(validation.entryDelta, tradeMode === 'historical' ? 'Entry Delta magnitude must be between 0 and 1.' : 'Entry Delta must be between -1 and 0.')}
            </label>
            <label>
              <span className="mb-1 block text-[10px] uppercase tracking-wider" style={{ color: 'var(--text-muted)' }}>Entry IV (%) (optional)</span>
              <input aria-label="Entry IV (%)" value={entryIv} inputMode="decimal" placeholder="65.4" onChange={event => { setEntryIv(event.target.value); setEntryIvDirty(true); setSaveError(''); }} onBlur={() => { const value = parseNumber(entryIv); if (isValidEntryIv(value)) setEntryIv(formatEntryIvInput(value)); }} className={`${inputClass} font-mono`} style={{ backgroundColor: 'var(--input-bg)', border: '1px solid var(--border)', color: 'var(--text)' }} />
              <p className="mt-1 text-[11px]" style={{ color: 'var(--text-dim)' }}>Enter percentage units: 65.4 means 65.4%. Current IV never replaces this historical value.</p>
              {errorText(validation.entryIv, 'Entry IV must be greater than 0%.')}
            </label>
            </>
          )}
          {tradeMode === 'historical' && (
            <fieldset className="trade-modal-outcome sm:col-span-2 rounded-lg border p-2" style={{ borderColor: 'var(--border)', backgroundColor: 'var(--surface)' }}>
              <legend className="px-1 text-[10px] font-semibold uppercase tracking-wider" style={{ color: 'var(--text-dim)' }}>How did it end?</legend>
              <div role="radiogroup" aria-label="Historical trade outcome" className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                {([
                  { value: 'held_to_expiration', label: 'Held to Expiration' },
                  { value: 'closed', label: 'Closed / Bought Back' },
                  { value: 'assigned', label: 'Assigned (Confirmed)' },
                ] as Array<{ value: HistoricalTradeOutcome; label: string }>).map(option => {
                  const selected = historicalOutcome === option.value;
                  return <button type="button" key={option.value} role="radio" aria-checked={selected} onClick={() => { setHistoricalOutcome(option.value); setSubmitted(false); setSaveError(''); }} className={optionClass} style={choiceStyle(selected)}><span className={`h-2 w-2 rounded-full ${selected ? 'bg-[var(--accent)]' : 'border'}`} style={selected ? undefined : { borderColor: 'var(--border-strong)' }} aria-hidden="true" /><span>{option.label}</span></button>;
                })}
              </div>
            </fieldset>
          )}
          {isClosedHistorical && (
            <>
              <label>
                <span className="mb-1 block text-[10px] uppercase tracking-wider" style={{ color: 'var(--text-muted)' }}>Close Date</span>
                <input type="date" value={closeDate} onChange={event => setCloseDate(event.target.value)} className={inputClass} style={{ backgroundColor: 'var(--input-bg)', border: '1px solid var(--border)', color: 'var(--text)' }} />
                {errorText(validation.closeDate, 'Close date must be on/after entry, on/before expiration, and not in the future.')}
              </label>
              <label>
                <span className="mb-1 block text-[10px] uppercase tracking-wider" style={{ color: 'var(--text-muted)' }}>Close Price</span>
                <input aria-label="Close Price" value={closePrice} inputMode="decimal" onChange={event => { setClosePrice(event.target.value); setSaveError(''); }} className={`${inputClass} font-mono`} style={{ backgroundColor: 'var(--input-bg)', border: '1px solid var(--border)', color: 'var(--text)' }} />
                {errorText(validation.closePrice, 'Close price must be 0 or more.')}
              </label>
            </>
          )}
          <label className="sm:col-span-2">
            <span className="mb-1 block text-[10px] uppercase tracking-wider" style={{ color: 'var(--text-muted)' }}>Notes</span>
            <textarea aria-label="Notes" value={notes} onChange={event => { setNotes(event.target.value); setSaveError(''); }} rows={1} className={`${inputClass} resize-y`} style={{ backgroundColor: 'var(--input-bg)', border: '1px solid var(--border)', color: 'var(--text)' }} />
          </label>
        </div>

        {tradeMode === 'historical' && historicalOutcome === 'held_to_expiration' && (
          <p className="mt-2 text-[11px] leading-4" style={{ color: 'var(--text-dim)' }}>Price @ Exp. and realized P&amp;L resolve on Save. Expiration price will be resolved through Portfolio Maintenance if pending.</p>
        )}
        {tradeMode === 'historical' && historicalOutcome === 'assigned' && (
          <p className="mt-2 text-[11px] leading-4" style={{ color: 'var(--text-dim)' }}>After saving, use Confirm assignment in History to enter the shares, cost and any sales from your broker.</p>
        )}

        <section className="trade-modal-preview mt-2 rounded-lg border p-2.5" aria-label="Derived trade preview" style={{ borderColor: 'var(--border)', backgroundColor: 'var(--surface)' }}>
          <div className="mb-2 flex items-baseline justify-between gap-2"><h3 className="text-[11px] font-semibold uppercase tracking-wider" style={{ color: 'var(--text)' }}>Derived preview</h3><span className="text-[10px]" style={{ color: 'var(--text-dim)' }}>Canonical values · updates as you type</span></div>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-7">
          <SummaryCard label="Premium" value={previewTrade ? formatCurrency(calculatePremiumCollected(previewTrade), 2) : DASH} color="var(--green)" />
          <SummaryCard label="Gross Risk" value={previewTrade ? formatCurrency(calculateEquityAtRisk(previewTrade), 0) : DASH} />
          <SummaryCard label="Net Risk" value={previewTrade ? formatCurrency(calculateNetCapitalAtRisk(previewTrade), 2) : DASH} />
          <SummaryCard label="Breakeven" value={previewTrade ? formatCurrency(calculateBreakeven(previewTrade)) : DASH} />
          <SummaryCard label="Original DTE" value={previewTrade ? formatDteValue(calculateOriginalDte(previewTrade)) : DASH} />
          <SummaryCard label="Entry NY" value={previewTrade ? formatPctValue(calculateOriginalNominalYield(previewTrade)) : DASH} />
          <SummaryCard label="Entry AY" value={previewTrade ? formatPctValue(calculateOriginalAnnualizedYield(previewTrade)) : DASH} />
          </div>
          {tradeMode === 'historical' && (
            <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-4">
              <SummaryCard label="Price @ Exp." value={previewTrade ? formatCurrency(historyPriceAtExpiration(previewTrade), 2) : DASH} />
              <SummaryCard label="Final Option Value" value={previewTrade ? formatCurrency(historyFinalValue(previewTrade), 2) : DASH} />
              <SummaryCard label="Realized P&L" value={previewTrade ? formatCurrency(historyRealizedPnl(previewTrade), 2) : DASH} color={previewTrade ? pnlColor(historyRealizedPnl(previewTrade)) : undefined} />
          <SummaryCard label="Realized AY" value={previewTrade ? formatPctValue(historyRealizedIrr(previewTrade)) : DASH} color={previewTrade ? pnlColor(historyRealizedIrr(previewTrade)) : undefined} />
            </div>
          )}
        </section>

        {saveError && <p role="alert" className="mt-2 rounded-lg px-3 py-2 text-[11px]" style={{ color: 'var(--red)', backgroundColor: 'rgba(239,68,68,0.10)', border: '1px solid rgba(239,68,68,0.24)' }}>{saveError}</p>}

        <div className="portfolio-trade-sheet__actions mt-2 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          {trade && (['open', 'assigned', 'expired_price_pending'].includes(trade.status) || trade.resolutionType === 'expired_itm')
            ? <button type="button" className="button-secondary min-h-11 rounded-lg px-3 text-xs" onClick={() => onAssign(trade)}>Record assignment</button> : null}
          {trade ? (
            <button type="button" onClick={() => onDelete(trade.id)} className="pressable inline-flex min-h-11 items-center justify-center gap-1.5 rounded-lg px-4 py-2 text-xs" style={{ backgroundColor: 'rgba(239,68,68,0.12)', color: 'var(--red)', border: '1px solid rgba(239,68,68,0.28)' }}>
              <Trash2 className="h-3.5 w-3.5" /> Delete
            </button>
          ) : <span className="hidden sm:block" />}
          <div className="portfolio-trade-sheet__action-group flex flex-col gap-2 sm:flex-row sm:items-center">
            <button type="button" onClick={onClose} className="pressable order-3 min-h-11 rounded-lg px-4 py-2 text-xs sm:order-1" style={{ backgroundColor: 'var(--surface)', color: 'var(--text-muted)', border: '1px solid var(--border)' }}>Cancel</button>
            {!trade && !seed && <button type="button" onClick={() => void submit(true)} disabled={saving} className="pressable order-2 min-h-11 rounded-lg px-4 py-2 text-xs disabled:opacity-60" style={{ backgroundColor: 'var(--surface)', color: 'var(--text)', border: '1px solid var(--border)' }}>{saving ? 'Saving…' : 'Save & Add Another'}</button>}
            <button type="button" onClick={() => void submit(false)} disabled={saving} className="pressable order-1 min-h-11 rounded-lg px-4 py-2 text-xs font-medium text-white disabled:opacity-60 sm:order-3" style={{ backgroundColor: 'var(--accent)' }}>{saving ? 'Saving…' : trade ? 'Save Changes' : 'Save Trade'}</button>
          </div>
        </div>
      </section>
    </div>
  );
}

function ContractPositionEditor({
  position,
  onClose,
  onEditLot,
  onAddToPosition,
}: {
  position: PortfolioContractPosition;
  onClose: () => void;
  onEditLot: (lot: PortfolioTrade) => void;
  onAddToPosition: (position: PortfolioContractPosition) => void;
}) {
  const overlayRef = useRef<HTMLDivElement | null>(null);
  const dialogRef = useRef<HTMLElement | null>(null);
  useBlockingOverlayBehavior({
    panelRef: dialogRef,
    overlayRef,
    initialFocusRef: dialogRef,
    onEscape: onClose,
  });

  return (
    <div ref={overlayRef} className="fixed inset-0 z-[125]">
      <button type="button" aria-label="Close contract position editor" onClick={onClose} className="motion-backdrop absolute inset-0 bg-black/55" />
      <section ref={dialogRef} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby="contract-position-editor-title" className="motion-modal absolute inset-x-0 bottom-0 max-h-[96dvh] overflow-y-auto rounded-t-2xl p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] shadow-2xl sm:pb-4 sm:inset-x-1/2 sm:top-1/2 sm:bottom-auto sm:max-h-[calc(100dvh-2rem)] sm:w-[680px] sm:-translate-x-1/2 sm:-translate-y-1/2 sm:rounded-xl sm:p-4" style={{ backgroundColor: 'var(--bg)', border: '1px solid var(--border)' }}>
        <div className="mb-3 flex items-start justify-between gap-3">
          <div>
            <h2 id="contract-position-editor-title" className="text-lg font-bold" style={{ color: 'var(--text)' }}>{position.ticker} {formatCurrency(position.strike)} Put</h2>
            <p className="mt-1 text-xs" style={{ color: 'var(--text-muted)' }}>{formatFullDate(position.expiration)} · {position.totalContracts} {position.totalContracts === 1 ? 'contract' : 'contracts'} · {position.lotCount} {position.lotCount === 1 ? 'entry' : 'entries'}</p>
          </div>
          <button type="button" onClick={onClose} aria-label="Close contract position editor" className="icon-button min-h-11 min-w-11 rounded-lg text-lg" style={{ color: 'var(--text-muted)', border: '1px solid var(--border)' }}>×</button>
        </div>

        <div className="mb-2 flex items-center justify-between gap-2">
          <h3 className="text-[11px] font-semibold uppercase tracking-wider" style={{ color: 'var(--text-muted)' }}>Entries</h3>
          <button type="button" onClick={() => onAddToPosition(position)} className="button-secondary inline-flex min-h-10 items-center gap-1.5 rounded-lg px-3 text-xs" style={{ color: 'var(--accent-light)', backgroundColor: 'var(--accent-bg)', border: '1px solid var(--accent-border)' }}><Plus className="h-3.5 w-3.5" /> Add to Position</button>
        </div>
        <div className="space-y-2">
          {position.lots.map(lot => (
            <article key={lot.id} className="grid gap-2 rounded-lg p-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center" style={{ backgroundColor: 'var(--surface)', border: '1px solid var(--border)' }}>
              <div className="min-w-0">
                <div className="grid grid-cols-2 gap-x-3 gap-y-1 text-[11px] sm:grid-cols-5">
                  <Metric label="Sold Date" value={formatHistoryDate(lot.soldDate)} />
                  <Metric label="Contracts" value={String(lot.contracts)} />
                  <Metric label="Sold Price" value={formatHistoricalOptionPrice(lot.soldPrice)} />
                  <Metric label="Entry Delta" value={formatDelta(lot.entryDelta)} />
                  <Metric label="Entry IV" value={formatPercentPoints(lot.entryIv, 1)} />
                </div>
                <p className="mt-2 truncate text-[10px]" title={lot.notes || undefined} style={{ color: 'var(--text-dim)' }}>{lot.status === 'open' ? 'Open entry' : historyOutcomeLabel(lot)}{lot.notes ? ` · ${lot.notes}` : ''}</p>
              </div>
              <button type="button" onClick={() => onEditLot(lot)} className="button-secondary inline-flex min-h-11 items-center justify-center gap-1.5 rounded-lg px-3 text-xs" style={{ color: 'var(--text-muted)', backgroundColor: 'var(--surface-alt)', border: '1px solid var(--border)' }}><Edit2 className="h-3.5 w-3.5" /> {lot.status === 'assigned' ? lot.assignment ? 'Manage Shares' : 'Confirm Assignment' : 'Edit Entry'}</button>
            </article>
          ))}
        </div>
        <p className="mt-3 text-[11px] leading-4" style={{ color: 'var(--text-dim)' }}>Close and delete actions remain entry-scoped. A partial close within one entry is not split automatically; correct or split the affected lot before recording its lifecycle.</p>
      </section>
    </div>
  );
}

function DeleteTradeConfirmation({
  trade,
  onCancel,
  onConfirm,
}: {
  trade: PortfolioTrade;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const overlayRef = useRef<HTMLDivElement | null>(null);
  const dialogRef = useRef<HTMLElement | null>(null);
  const cancelRef = useRef<HTMLButtonElement | null>(null);
  useBlockingOverlayBehavior({
    panelRef: dialogRef,
    overlayRef,
    initialFocusRef: cancelRef,
    onEscape: onCancel,
  });

  return (
    <div ref={overlayRef} className="fixed inset-0 z-[145] flex items-center justify-center p-4">
      <button type="button" aria-label="Cancel delete confirmation" onClick={onCancel} className="motion-backdrop absolute inset-0 bg-black/65" />
      <section ref={dialogRef} tabIndex={-1} role="alertdialog" aria-modal="true" aria-labelledby="delete-trade-confirm-title" aria-describedby="delete-trade-confirm-description" className="motion-modal relative z-10 w-full max-w-md rounded-xl p-4 shadow-2xl outline-none" style={{ backgroundColor: 'var(--bg)', border: '1px solid var(--border)' }}>
        <h2 id="delete-trade-confirm-title" className="text-base font-semibold" style={{ color: 'var(--text)' }}>Delete Portfolio lot?</h2>
        <p id="delete-trade-confirm-description" className="mt-2 text-sm leading-5" style={{ color: 'var(--text-muted)' }}>
          This permanently deletes one durable entry lot: <strong style={{ color: 'var(--text)' }}>{trade.ticker} {formatCurrency(trade.strike)} Put</strong>, expiring {formatFullDate(trade.expiration)}, entered {formatHistoryDate(trade.soldDate)}.
        </p>
        {trade.assignment && <p className="mt-2 text-sm">This also removes its assignment, share sales and remaining share balance.</p>}
        <div className="mt-4 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <button ref={cancelRef} type="button" onClick={onCancel} className="pressable min-h-11 rounded-lg px-4 py-2 text-xs font-medium" style={{ backgroundColor: 'var(--surface)', color: 'var(--text)', border: '1px solid var(--border)' }}>Cancel</button>
          <button type="button" onClick={onConfirm} className="pressable min-h-11 rounded-lg px-4 py-2 text-xs font-medium text-white" style={{ backgroundColor: 'var(--red)' }}>Delete</button>
        </div>
      </section>
    </div>
  );
}

export default function PortfolioPage() {
  const { isPhone, isPhoneLandscape } = useResponsiveMode();
  const location = useLocation();
  const navigate = useNavigate();
  const account = useAccountState();
  const [trades, setTrades] = useState<PortfolioTrade[]>([]);
  const [editingTrade, setEditingTrade] = useState<PortfolioTrade | null>(null);
  const [editingPosition, setEditingPosition] = useState<PortfolioContractPosition | null>(null);
  const [addPositionSeed, setAddPositionSeed] = useState<PortfolioTradeInput | null>(null);
  const [showAddModal, setShowAddModal] = useState(false);
  const [showHistoricalExcelImport, setShowHistoricalExcelImport] = useState(false);
  const [showDataBackup, setShowDataBackup] = useState(false);
  const [showMaintenance, setShowMaintenance] = useState(false);
  const [maintenanceBusy, setMaintenanceBusy] = useState<'lifecycle' | 'entry-vix' | 'entry-snapshot' | null>(null);
  const [maintenanceMessage, setMaintenanceMessage] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const [refreshWarning, setRefreshWarning] = useState(false);
  const [durableActivityNotice, setDurableActivityNotice] = useState('');
  const [lastRefreshed, setLastRefreshed] = useState<Date | null>(null);
  const [drawerSelection, setDrawerSelection] = useState<DrawerSelection | null>(null);
  const [markBasis, setMarkBasis] = useState<MarkBasis>(readPortfolioMarkBasis);
  const [showNominalYield, setShowNominalYield] = useState(readShowNominalYield);
  const [showEntryDeltas, setShowEntryDeltas] = useState(false);
  const [showNotesErrors, setShowNotesErrors] = useState(false);
  const [showOpenInterestVolume, setShowOpenInterestVolume] = useState(false);
  const [sortField, setSortField] = useState<PortfolioScheduleSortField>('expiration');
  const [sortDir, setSortDir] = useState<PortfolioScheduleSortDirection>('asc');
  const [groupMode, setGroupMode] = useState<PortfolioGroupMode>(readPortfolioGroupMode);
  const [collapsedExpiryGroups, setCollapsedExpiryGroups] = useState<Record<string, boolean>>(readCollapsedExpirationGroups);
  const [collapsedUnderlyingGroups, setCollapsedUnderlyingGroups] = useState<Record<string, boolean>>(readCollapsedUnderlyingGroups);
  const [resolvingArchiveIds, setResolvingArchiveIds] = useState<Set<string>>(() => new Set());
  const [worthlessConfirmationTrade, setWorthlessConfirmationTrade] = useState<PortfolioTrade | null>(null);
  const [activeScheduleTicker, setActiveScheduleTicker] = useState<string | null>(null);
  const [highlightedScheduleGroupKey, setHighlightedScheduleGroupKey] = useState<string | null>(null);
  const [highlightedTradeId, setHighlightedTradeId] = useState<string | null>(null);
  const [mobileAnalytics, setMobileAnalytics] = useState<'maturity' | 'ticker' | 'attention' | 'close'>('maturity');
  const [analyticsExpanded, setAnalyticsExpanded] = useState(false);
  const [mobileActionsOpen, setMobileActionsOpen] = useState(false);
  const [mobilePositionControlsOpen, setMobilePositionControlsOpen] = useState(false);
  const [mobileHistoryOpen, setMobileHistoryOpen] = useState(false);
  const [onlyShowEtfs, setOnlyShowEtfs] = useState(true);
  const [historyMetricsChoice, setHistoryMetricsChoice] = useState<HistoryMetricsMode>();
  const [historyOutcomeFilter, setHistoryOutcomeFilter] = useState<HistoryOutcome>('all');
  const [historyGroupMode, setHistoryGroupMode] = useState<HistoryGroupMode>('year');
  const [collapsedHistoryGroups, setCollapsedHistoryGroups] = useState<Record<string, boolean>>({});
  const [historySortField, setHistorySortField] = useState<HistorySortField | null>(null);
  const [historySortDir, setHistorySortDir] = useState<HistorySortDirection>('asc');
  const [historicalMetric, setHistoricalMetric] = useState<HistoricalMetric>('entryAy');
  const [historicalWindowMonths, setHistoricalWindowMonths] = useState<RollingWindowMonths>(6);
  const [deleteConfirmationTrade, setDeleteConfirmationTrade] = useState<PortfolioTrade | null>(null);
  const [assignmentManagerTrade, setAssignmentManagerTrade] = useState<PortfolioTrade | null>(null);
  const compactCollapsedHistoryGroups = useMemo(() => Object.fromEntries(Object.entries(collapsedHistoryGroups).slice(-32)), [collapsedHistoryGroups]);
  const optionsNavigationState = useMemo<OptionsNavigationState>(() => createOptionsNavigationState('portfolio', {
    presentation: {
      sortField,
      sortDir,
      groupMode,
      mobileAnalytics,
      analyticsExpanded,
      mobileHistoryOpen,
      onlyShowEtfs,
      historyMetricsMode: historyMetricsChoice,
      historyOutcomeFilter,
      historyGroupMode,
      historySortField,
      historySortDir,
      collapsedHistoryGroups: compactCollapsedHistoryGroups,
      historicalMetric,
      historicalWindowMonths,
    } satisfies PortfolioOriginPresentation,
  }), [analyticsExpanded, compactCollapsedHistoryGroups, groupMode, historicalMetric, historicalWindowMonths, historyGroupMode, historyMetricsChoice, historyOutcomeFilter, historySortDir, historySortField, mobileAnalytics, mobileHistoryOpen, onlyShowEtfs, sortDir, sortField]);
  const scheduleRef = useRef<HTMLDivElement | null>(null);
  const highlightTimerRef = useRef<number | null>(null);
  const quoteRefreshInFlightRef = useRef(false);
  const quoteRefreshGenerationRef = useRef(0);
  const quoteRefreshAbortRef = useRef<AbortController | null>(null);
  const assignmentQuoteAbortRef = useRef<AbortController | null>(null);
  const autoRefreshStartedRef = useRef(false);
  const autoRefreshStartTimerRef = useRef<number | null>(null);
  const lifecycleSweepInFlightRef = useRef(false);

  useEffect(() => {
    const origin = resolveOptionsReturnOrigin(location.state, 'portfolio');
    if (!origin) return;
    const presentation = origin.presentation as PortfolioOriginPresentation | undefined;
    if (!presentation) return;
    setSortField(presentation.sortField as PortfolioScheduleSortField);
    setSortDir(presentation.sortDir);
    setGroupMode(presentation.groupMode as PortfolioGroupMode);
    setMobileAnalytics(presentation.mobileAnalytics);
    setAnalyticsExpanded(presentation.analyticsExpanded);
    setMobileHistoryOpen(presentation.mobileHistoryOpen);
    if (presentation.onlyShowEtfs != null) setOnlyShowEtfs(presentation.onlyShowEtfs);
    setHistoryMetricsChoice(presentation.historyMetricsMode);
    if (presentation.historyOutcomeFilter != null) setHistoryOutcomeFilter(presentation.historyOutcomeFilter);
    if (presentation.historyGroupMode != null) setHistoryGroupMode(presentation.historyGroupMode);
    if (presentation.historySortField !== undefined) setHistorySortField(presentation.historySortField as HistorySortField | null);
    if (presentation.historySortDir != null) setHistorySortDir(presentation.historySortDir);
    if (presentation.collapsedHistoryGroups != null) setCollapsedHistoryGroups(presentation.collapsedHistoryGroups);
    if (presentation.historicalMetric != null) setHistoricalMetric(presentation.historicalMetric as HistoricalMetric);
    if (presentation.historicalWindowMonths != null) setHistoricalWindowMonths(presentation.historicalWindowMonths);
    if (origin.scrollY != null) window.requestAnimationFrame(() => window.scrollTo({ top: origin.scrollY, behavior: 'auto' }));
  }, [location.state]);

  const navigateToPortfolioOptions = useCallback((event: ReactMouseEvent<HTMLAnchorElement>, trade: PortfolioTrade) => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    navigate(buildOptionsPath(trade.ticker, trade.expiration), {
      state: createOptionsNavigationState('portfolio', {
        presentation: optionsNavigationState.optionsOrigin.presentation as PortfolioOriginPresentation,
        scrollY: window.scrollY,
        focusStrike: trade.strike,
      }),
    });
  }, [navigate, optionsNavigationState]);

  useEffect(() => {
    const stored = loadPortfolioTrades();
    setTrades(stored);
    const latest = Math.max(...stored.map(trade => trade.latestMarketData?.refreshedAt ? new Date(trade.latestMarketData.refreshedAt).getTime() : 0));
    if (latest > 0) setLastRefreshed(new Date(latest));
  }, [account.phase, account.renderVersion]);

  const summary = useMemo(() => calculatePortfolioSummary(trades), [trades]);
  const openTrades = useMemo(() => trades.filter(trade => trade.status === 'open'), [trades]);
  const refreshableAssignedTrades = useMemo(() => trades.filter(hasRefreshableAssignedShares), [trades]);
  const refreshTargetCount = openTrades.filter(trade => !isExpiredUnresolvedOpenTrade(trade)).length + refreshableAssignedTrades.length;
  const openPositions = useMemo(() => buildOpenContractPositions(openTrades, markBasis), [markBasis, openTrades]);
  const valuationLots = useMemo(() => buildPortfolioValuationLots(openPositions), [openPositions]);
  const allArchivedTrades = useMemo(() => trades.filter(isArchivedTrade).sort((a, b) => b.expiration.localeCompare(a.expiration)), [trades]);
  const historyInstrumentScope = useMemo(() => buildHistoryInstrumentScope(allArchivedTrades, onlyShowEtfs), [allArchivedTrades, onlyShowEtfs]);
  const scopedArchivedTrades = historyInstrumentScope.trades;
  const scopedHistoryTrades = useMemo(() => buildHistoryInstrumentScope(trades, onlyShowEtfs).trades, [onlyShowEtfs, trades]);
  const automaticHistoryMode = useMemo(() => hasConfirmedAssignedHolding(allArchivedTrades) ? 'shares' : 'options', [allArchivedTrades]);
  const historyMetricsMode = historyMetricsChoice ?? automaticHistoryMode;
  const mobileHistoryPopulation = useMemo(() => filterHistoryTrades(scopedArchivedTrades, historyOutcomeFilter), [scopedArchivedTrades, historyOutcomeFilter]);
  const mobileHistoryMarketDate = isPhone && historyMetricsMode === 'shares' ? todayIso() : undefined;
  const mobileHistoryCaption = useMemo(() => {
    if (!isPhone) return '';
    const positions = new Set(mobileHistoryPopulation.map(makePortfolioContractKey)).size;
    const population = `${positions} positions · ${mobileHistoryPopulation.length} entries`;
    if (historyMetricsMode === 'shares') {
      const metrics = buildAssignedShareStrategyAggregates(mobileHistoryPopulation, { marketDate: mobileHistoryMarketDate });
      return `${population} · ${formatCurrency(metrics.pnl)} total P&L${strategyCoverage(metrics)}`;
    }
    const summary = buildArchiveSummary(mobileHistoryPopulation);
    return `${population} · ${formatCurrency(summary.realizedPnl, 0)} ${summary.resolvedTrades < mobileHistoryPopulation.length ? 'known realized' : 'realized'}`;
  }, [isPhone, mobileHistoryPopulation, historyMetricsMode, mobileHistoryMarketDate]);
  const markSummary = useMemo(() => calculatePortfolioMarkSummary(valuationLots, markBasis), [valuationLots, markBasis]);
  const currentAyCoverage = useMemo(() => calculatePortfolioCurrentAyCoverage(valuationLots, markBasis), [valuationLots, markBasis]);
  const maintenanceAssessment = useMemo(() => assessPortfolioMaintenance(trades), [trades]);
  const lastFallbackCount = openPositions.filter(trade => resolvePortfolioMark(trade, markBasis).source === 'last_fallback').length;
  const unavailableMarkCount = openPositions.filter(trade => resolvePortfolioMark(trade, markBasis).value == null).length;
  const currentQuoteCount = openPositions.filter(trade => resolvePortfolioMark(trade, markBasis).source === 'selected' && getPortfolioQuoteFreshness(trade).state === 'fresh').length;
  const retainedMarkCount = openPositions.length - currentQuoteCount - lastFallbackCount - unavailableMarkCount;
  const marketHealthDetails = openPositions.map(trade => {
    const mark = resolvePortfolioMark(trade, markBasis);
    const freshness = getPortfolioQuoteFreshness(trade);
    return `${trade.ticker} ${trade.expiration} ${formatOptionPrice(trade.strike)} put: ${mark.source === 'last_fallback' ? 'Stale Last fallback; valuation only, not executable' : freshness.label}. ${freshness.reason}`;
  }).join('\n');
  const marketDetails = openPositions.length > 0 && <p role="status" className="my-1 text-xs" style={{ color: refreshWarning ? 'var(--yellow)' : 'var(--text-muted)' }} title={`${marketHealthDetails}${refreshWarning ? '\nSome trades could not be refreshed. Saved trade data was preserved.' : ''}`}>
    {currentQuoteCount} current quotes · {lastFallbackCount} stale Last fallback{retainedMarkCount > 0 ? ` · ${retainedMarkCount} prior marks retained` : ''}{unavailableMarkCount > 0 ? ` · ${unavailableMarkCount} unavailable` : ''}{refreshWarning ? ' · refresh issues; saved data preserved' : ''}
  </p>;
  const historicalExcelImportAvailable = account.phase === 'ready' && account.cloud !== null && account.userId !== null;

  const scheduleTotals = useMemo(() => buildScheduleTotals(valuationLots, markBasis), [valuationLots, markBasis]);

  useEffect(() => {
    persistPortfolioMarkBasis(markBasis);
  }, [markBasis]);

  useEffect(() => {
    persistCollapsedExpirationGroups(collapsedExpiryGroups);
  }, [collapsedExpiryGroups]);

  useEffect(() => {
    persistCollapsedUnderlyingGroups(collapsedUnderlyingGroups);
  }, [collapsedUnderlyingGroups]);

  useEffect(() => {
    persistPortfolioGroupMode(groupMode);
  }, [groupMode]);

  useEffect(() => () => {
    if (highlightTimerRef.current) window.clearTimeout(highlightTimerRef.current);
    quoteRefreshGenerationRef.current += 1;
    quoteRefreshAbortRef.current?.abort(new DOMException('Portfolio route closed', 'AbortError'));
    quoteRefreshAbortRef.current = null;
    assignmentQuoteAbortRef.current?.abort();
    quoteRefreshInFlightRef.current = false;
  }, []);

  const expirationGroups = useMemo(() => {
    const groups = buildExpirationScheduleGroups(openPositions, markBasis);
    return sortExpirationPortfolioScheduleGroups(groups, sortField, sortDir, markBasis);
  }, [openPositions, sortField, sortDir, markBasis]);

  const underlyingGroups = useMemo(() => sortUnderlyingPortfolioScheduleGroups(
    buildUnderlyingScheduleGroups(openPositions, markBasis), sortField, sortDir, markBasis
  ), [openPositions, sortField, sortDir, markBasis]);

  const flatScheduleTrades = useMemo(() => sortFlatPortfolioSchedule(
    buildFlatScheduleTrades(openPositions), sortField, sortDir, markBasis
  ), [openPositions, sortField, sortDir, markBasis]);
  const scheduleGroups = useMemo<PortfolioScheduleGroup[]>(() => (
    groupMode === 'expiration' ? expirationGroups : groupMode === 'underlying' ? underlyingGroups : []
  ), [expirationGroups, groupMode, underlyingGroups]);
  const desktopScheduleSections: Array<PortfolioScheduleGroup | { flat: true; trades: PortfolioTrade[] }> = groupMode === 'none'
    ? [{ flat: true, trades: flatScheduleTrades }]
    : scheduleGroups;
  const activeCollapsedGroups = groupMode === 'expiration' ? collapsedExpiryGroups : groupMode === 'underlying' ? collapsedUnderlyingGroups : {};
  const allScheduleGroupsCollapsed = groupMode !== 'none' && scheduleGroups.length > 0
    && scheduleGroups.every(group => activeCollapsedGroups[scheduleGroupKey(group)] === true);

  const toggleExpiryGroup = useCallback((expiration: string) => {
    setCollapsedExpiryGroups(current => toggleCollapsedExpirationGroup(current, expiration));
  }, []);

  const toggleScheduleGroup = useCallback((key: string) => {
    if (groupMode === 'expiration') setCollapsedExpiryGroups(current => toggleCollapsedExpirationGroup(current, key));
    else if (groupMode === 'underlying') setCollapsedUnderlyingGroups(current => toggleCollapsedExpirationGroup(current, key));
  }, [groupMode]);

  const toggleAllScheduleGroups = useCallback(() => {
    if (groupMode === 'none') return;
    const next = setAllExpirationGroupsCollapsed(scheduleGroups.map(scheduleGroupKey), !allScheduleGroupsCollapsed);
    if (groupMode === 'expiration') setCollapsedExpiryGroups(next);
    else setCollapsedUnderlyingGroups(next);
  }, [scheduleGroups, allScheduleGroupsCollapsed, groupMode]);

  const scrollToSchedule = useCallback((selector?: string) => {
    window.requestAnimationFrame(() => window.requestAnimationFrame(() => {
      const target = selector
        ? [...document.querySelectorAll<HTMLElement>(selector)].find(element => element.offsetParent !== null) ?? scheduleRef.current
        : scheduleRef.current;
      target?.scrollIntoView({ behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });
    }));
  }, []);

  const startTransientHighlight = useCallback((kind: 'group' | 'trade', value: string) => {
    if (highlightTimerRef.current) window.clearTimeout(highlightTimerRef.current);
    setHighlightedScheduleGroupKey(kind === 'group' ? value : null);
    setHighlightedTradeId(kind === 'trade' ? value : null);
    highlightTimerRef.current = window.setTimeout(() => {
      setHighlightedScheduleGroupKey(null);
      setHighlightedTradeId(null);
    }, 2000);
  }, []);

  const drillToExpiration = useCallback((group: PortfolioExposureGroup) => {
    setGroupMode('expiration');
    setActiveScheduleTicker(null);
    setCollapsedExpiryGroups(current => ({ ...current, [group.key]: false }));
    startTransientHighlight('group', group.key);
    scrollToSchedule(`[data-expiration="${group.key}"]`);
  }, [scrollToSchedule, startTransientHighlight]);

  const drillToTicker = useCallback((group: PortfolioExposureGroup) => {
    const ticker = group.key.trim().toUpperCase();
    setGroupMode('underlying');
    setActiveScheduleTicker(ticker);
    startTransientHighlight('group', ticker);
    setCollapsedUnderlyingGroups(current => ({ ...current, [ticker]: false }));
    scrollToSchedule(`[data-group-key="${ticker}"]`);
  }, [scrollToSchedule, startTransientHighlight]);

  const drillToTrade = useCallback((trade: PortfolioTrade) => {
    setActiveScheduleTicker(null);
    if (groupMode === 'expiration') setCollapsedExpiryGroups(current => ({ ...current, [trade.expiration]: false }));
    else if (groupMode === 'underlying') setCollapsedUnderlyingGroups(current => ({ ...current, [trade.ticker.trim().toUpperCase()]: false }));
    startTransientHighlight('trade', trade.id);
    scrollToSchedule(`[data-trade-id="${trade.id}"]`);
  }, [groupMode, scrollToSchedule, startTransientHighlight]);

  const editContractPosition = useCallback((trade: PortfolioTrade) => {
    if (isPortfolioContractPosition(trade) && trade.lotCount > 1) {
      setEditingPosition(trade);
      return;
    }
    const lot = isPortfolioContractPosition(trade) ? trade.lots[0] : trade;
    if (lot.assignment) setAssignmentManagerTrade(lot);
    else setEditingTrade(lot);
  }, []);

  const editPositionLot = useCallback((lot: PortfolioTrade) => {
    setEditingPosition(null);
    if (lot.status === 'assigned') setAssignmentManagerTrade(lot);
    else setEditingTrade(lot);
  }, []);

  const addToContractPosition = useCallback((position: PortfolioContractPosition) => {
    setEditingPosition(null);
    setEditingTrade(null);
    setAddPositionSeed(buildAddToPositionSeed(position));
    setShowAddModal(true);
  }, []);

  const persistTrades = useCallback((next: PortfolioTrade[]) => {
    const saved = savePortfolioTrades(next);
    if (saved.status !== 'ok') return false;
    setTrades(next);
    return true;
  }, []);

  useEffect(() => {
    if ((account.phase !== 'ready' && account.phase !== 'anonymous') || lifecycleSweepInFlightRef.current) return;
    const inspected = loadPortfolioTrades();
    if (!inspected.some(trade => isExpiredUnresolvedOpenTrade(trade))) return;

    lifecycleSweepInFlightRef.current = true;
    let cancelled = false;
    void archiveExpiredOpenTrades(inspected)
      .then(resolved => {
        if (cancelled) return;
        const latest = loadPortfolioTrades();
        const reconciled = resolved.changed
          ? mergePortfolioLifecycleResults(latest, inspected, resolved.trades)
          : latest;
        if (reconciled.some((trade, index) => trade !== latest[index])) persistTrades(reconciled);
        else setTrades(latest);
      })
      .catch(() => {
        // Preserve the existing trades when historical expiration evidence is unavailable.
      })
      .finally(() => {
        lifecycleSweepInFlightRef.current = false;
      });

    return () => {
      cancelled = true;
    };
  }, [account.phase, account.renderVersion, persistTrades]);

  const handleShowNominalYieldChange = useCallback((value: boolean) => {
    setShowNominalYield(value);
    persistShowNominalYield(value);
  }, []);

  const handleSaveTrade = useCallback(async (input: PortfolioTradeInput, intent: ManualTradeSaveIntent, id?: string, options?: { keepOpen?: boolean }): Promise<boolean> => {
    const before = loadPortfolioTrades();
    const existing = id ? before.find(trade => trade.id === id) ?? null : null;
    if (id && !existing) {
      setTrades(before);
      return false;
    }
    const prepared = prepareManualTradeForSave(input, existing, intent);
    const resolved = await resolvePreparedManualTrade(prepared);
    const snapshotResult = !id && intent.mode === 'open'
      ? await enrichCurrentTradeEntrySnapshot(
        resolved,
        (ticker, expirationTimestamp) => fetchOptions(ticker, expirationTimestamp, {
          source: 'Portfolio:entrySnapshotCapture',
          refreshMode: 'cache-first',
        }),
      )
      : null;
    const finalTrade = snapshotResult?.trade ?? resolved;
    if (id) {
      const latest = loadPortfolioTrades();
      const current = latest.find(trade => trade.id === id);
      if (!current || current.updatedAt !== existing?.updatedAt) {
        setTrades(latest);
        setDurableActivityNotice('This trade changed while the edit was open. Reopen it and apply the edit to the latest account state.');
        return false;
      }
    }
    const next = id ? updatePortfolioTrade(id, finalTrade) : addPortfolioTrade(finalTrade);
    const persistedMutation = id
      ? JSON.stringify(next.find(trade => trade.id === id)) !== JSON.stringify(before.find(trade => trade.id === id))
      : next.length > before.length;
    if (!persistedMutation) {
      setTrades(before);
      return false;
    }
    setTrades(next);
    if (!options?.keepOpen) {
      setShowAddModal(false);
      setEditingTrade(null);
      setAddPositionSeed(null);
    }
    if (finalTrade.status === 'expired_price_pending') {
      setDurableActivityNotice(finalTrade.resolutionWarning ?? 'Historical trade saved; expiration price remains pending for Portfolio Maintenance.');
    } else if (snapshotResult?.status === 'captured') {
      setDurableActivityNotice('Trade and exact-contract Entry Delta/IV snapshot saved together.');
    } else if (snapshotResult?.status === 'unavailable') {
      setDurableActivityNotice('Trade saved. Exact-contract Entry Delta/IV was unavailable.');
    }
    return true;
  }, []);

  const handleBackupImported = useCallback(() => {
    setTrades(loadPortfolioTrades());
    setMarkBasis(readPortfolioMarkBasis());
    setGroupMode(readPortfolioGroupMode());
    setCollapsedExpiryGroups(readCollapsedExpirationGroups());
    setCollapsedUnderlyingGroups(readCollapsedUnderlyingGroups());
  }, []);

  const handleResolveLifecycleMaintenance = useCallback(async () => {
    setMaintenanceBusy('lifecycle');
    setMaintenanceMessage('');
    try {
      const inspected = loadPortfolioTrades();
      const resolved = await archiveExpiredOpenTrades(inspected);
      const latest = loadPortfolioTrades();
      const reconciled = resolved.changed
        ? mergePortfolioLifecycleResults(latest, inspected, resolved.trades)
        : latest;
      const applied = reconciled.some((trade, index) => trade !== latest[index]);
      if (!applied) {
        setTrades(latest);
        setMaintenanceMessage('No unchanged expired positions required a lifecycle write.');
        return;
      }
      if (persistTrades(reconciled)) {
        setDurableActivityNotice('Explicit Portfolio maintenance updated expiration lifecycle history.');
        setMaintenanceMessage(`${reconciled.filter((trade, index) => trade !== latest[index]).length} lifecycle ${reconciled.filter((trade, index) => trade !== latest[index]).length === 1 ? 'position was' : 'positions were'} updated.`);
      } else {
        setMaintenanceMessage('Could not save lifecycle maintenance to your account.');
      }
    } catch {
      setMaintenanceMessage('Could not complete lifecycle maintenance. Existing positions were preserved.');
    } finally {
      setMaintenanceBusy(null);
    }
  }, [persistTrades]);

  const handleResolveEntryVixMaintenance = useCallback(async () => {
    setMaintenanceBusy('entry-vix');
    setMaintenanceMessage('');
    try {
      const inspected = loadPortfolioTrades();
      const resolved = await resolvePortfolioEntryVix(inspected);
      const latest = loadPortfolioTrades();
      const reconciled = resolved.changed
        ? mergePortfolioLifecycleResults(latest, inspected, resolved.trades)
        : latest;
      const applied = reconciled.some((trade, index) => trade !== latest[index]);
      if (applied && !persistTrades(reconciled)) {
        setMaintenanceMessage('Could not save Entry VIX maintenance to your account.');
        return;
      }
      setTrades(applied ? reconciled : latest);
      setMaintenanceMessage(`${resolved.resolved} Entry VIX ${resolved.resolved === 1 ? 'snapshot was' : 'snapshots were'} recovered${resolved.networkRequests === 0 ? ' from local cache' : ` with ${resolved.networkRequests} bounded market request`}${resolved.networkRequests === 1 ? '' : resolved.networkRequests > 1 ? 's' : ''}.`);
    } catch {
      setMaintenanceMessage('Could not complete Entry VIX maintenance. Existing snapshots were preserved.');
    } finally {
      setMaintenanceBusy(null);
    }
  }, [persistTrades]);

  const handleRecoverStoredEntrySnapshots = useCallback(() => {
    setMaintenanceBusy('entry-snapshot');
    setMaintenanceMessage('');
    try {
      const latest = loadPortfolioTrades();
      const recovered = backfillStoredEntrySnapshots(latest);
      if (!recovered.changed) {
        setTrades(latest);
        setMaintenanceMessage('No stored historical Entry Delta/IV snapshots were available to recover.');
        return;
      }
      if (persistTrades(recovered.trades)) {
        setMaintenanceMessage(`${recovered.resolvedDeltas} Entry Delta and ${recovered.resolvedIvs} Entry IV stored snapshot values were recovered with zero market requests.`);
      } else {
        setMaintenanceMessage('Could not save recovered Entry Delta/IV snapshots to your account.');
      }
    } finally {
      setMaintenanceBusy(null);
    }
  }, [persistTrades]);

  const executeDeleteTrade = useCallback((id: string) => {
    const before = loadPortfolioTrades();
    const next = deletePortfolioTrade(id);
    if (next.some(trade => trade.id === id)) {
      setTrades(before);
      return;
    }
    setTrades(next);
    setShowAddModal(false);
    setEditingTrade(null);
    setEditingPosition(null);
    setAddPositionSeed(null);
  }, []);

  const requestDeleteTrade = useCallback((id: string) => {
    const current = loadPortfolioTrades().find(trade => trade.id === id);
    if (current) setDeleteConfirmationTrade(current);
  }, []);

  const handleSaveAssignment = useCallback(async (trade: PortfolioTrade, assignedContracts: number, assignment: PortfolioAssignment) => {
    await account.savePortfolioAssignment(trade, assignedContracts, assignment);
    const all = loadPortfolioTrades();
    setTrades(all);
    setDurableActivityNotice('Confirmed assignment facts saved and verified against your account.');
    const saved = all.find(lot => lot.id === trade.id);
    if (!saved || !hasRefreshableAssignedShares(saved)) return;
    assignmentQuoteAbortRef.current?.abort();
    const controller = new AbortController();
    assignmentQuoteAbortRef.current = controller;
    void fetchBatchPricesResult([saved.ticker], { signal: controller.signal }).catch(() => null).then(async result => {
      if (controller.signal.aborted) return;
      const evidence = await collectAssignmentEvidence([saved], result, controller.signal);
      if (controller.signal.aborted) return;
      const { marked } = markAssignedShares(saved, result, evidence);
      persistTrades(mergePortfolioMarketRefresh(loadPortfolioTrades(), [marked]));
    }).catch(() => {
      if (!controller.signal.aborted) setRefreshWarning(true);
    }).finally(() => {
      if (assignmentQuoteAbortRef.current === controller) assignmentQuoteAbortRef.current = null;
    });
  }, [account, persistTrades]);

  const confirmDeleteTrade = useCallback(() => {
    const pending = deleteConfirmationTrade;
    if (!pending) return;
    setDeleteConfirmationTrade(null);
    executeDeleteTrade(pending.id);
  }, [deleteConfirmationTrade, executeDeleteTrade]);

  const handleHistoricalExcelImported = useCallback(() => {
    setTrades(loadPortfolioTrades());
  }, []);

  const handleRefreshOpenTrades = useCallback(async (mode: 'cache-first' | 'revalidate' = 'revalidate') => {
    if (quoteRefreshInFlightRef.current) return;
    quoteRefreshInFlightRef.current = true;
    const controller = new AbortController();
    quoteRefreshAbortRef.current = controller;
    const refreshGeneration = ++quoteRefreshGenerationRef.current;
    setRefreshing(true);
    setRefreshWarning(false);
    setDurableActivityNotice('');
    try {
      const sweepTrades = loadPortfolioTrades();
      const open = sweepTrades.filter(trade => trade.status === 'open' && !isExpiredUnresolvedOpenTrade(trade));
      const assignedHoldings = sweepTrades.filter(hasRefreshableAssignedShares);
      if (open.length === 0 && assignedHoldings.length === 0) {
        if (refreshGeneration !== quoteRefreshGenerationRef.current) return;
        setTrades(sweepTrades);
        return;
      }

      const nowIso = new Date().toISOString();
      const tickers = [...new Set([...open, ...assignedHoldings].map(trade => trade.ticker))];
      const pendingPrices = fetchBatchPricesResult(tickers, { mode, signal: controller.signal }).catch(error => {
        if ((error as { name?: unknown })?.name === 'AbortError') throw error;
        return null;
      });
      const requestItems = open.map(trade => {
        const timestamp = isoToUnixSeconds(trade.expiration);
        return timestamp == null ? null : { ticker: trade.ticker, expirationTimestamp: timestamp };
      }).filter((item): item is { ticker: string; expirationTimestamp: number } => item != null);
      const [[batchPriceResult, evidence], acquired] = await Promise.all([
        pendingPrices.then(async result => [result, await collectAssignmentEvidence(assignedHoldings, result, controller.signal)] as const),
        requestItems.length > 0 ? acquireOptionChains<OptionsChainData>(requestItems, {
          source: 'Portfolio:refreshOpenTrades',
          limit: 3,
          signal: controller.signal,
          pendingPrices: { result: pendingPrices, tickerCount: tickers.length },
          fetchChain: (ticker, timestamp) => acquirePortfolioValuationChain(() => fetchOptions(ticker, timestamp, { source: 'Portfolio:refreshOpenTrades', refreshMode: mode, signal: controller.signal })),
        }) : { byKey: new Map<string, OptionsChainData>(), failedKeys: new Set<string>() },
      ]);
      const batchPrices = batchPriceResult?.data ?? null;
      let partialFailure = batchPriceResult == null || batchPriceResult.staleFallbackUsed || batchPriceResult.missingTickers.length > 0;
      const optionsByKey = acquired.byKey;
      const failedKeys = new Set(acquired.failedKeys);
      acquired.byKey.forEach((data, key) => {
        if (data?.chainMeta?.staleFallbackUsed) failedKeys.add(key);
      });

      const refreshed = sweepTrades.map(trade => {
        if (hasRefreshableAssignedShares(trade)) {
          const { marked, unavailable } = markAssignedShares(trade, batchPriceResult, evidence);
          partialFailure ||= unavailable;
          return marked;
        }
        if (trade.status !== 'open') return trade;
        const remainingDte = calculateDte(trade.expiration);
        if (isFiniteNumber(remainingDte) && remainingDte < 0) {
          return applyTransientPortfolioMarketData(trade, {
            dte: remainingDte,
            refreshedAt: nowIso,
            availabilityStatus: 'expired',
          });
        }

        const timestamp = isoToUnixSeconds(trade.expiration);
        const key = timestamp == null ? '' : canonicalOptionChainKey(trade.ticker, timestamp);
        const optData = optionsByKey.get(key) ?? null;
        const failed = failedKeys.has(key);
        const ticker = trade.ticker.trim().toUpperCase();
        const priceEvidence = batchPriceResult?.byTicker[ticker];
        const batchQuote = batchPrices?.[ticker];
        const currentBatchPrice = priceEvidence?.freshness === 'fresh' ? sanitizePositive(batchQuote?.price) : null;
        const underlying = currentBatchPrice ?? (!failed ? sanitizePositive(optData?.currentPrice) : null);
        const providerMarketSeconds = currentBatchPrice != null ? batchQuote?.providerMarketTime : optData?.chainMeta?.providerMarketTime;
        const providerMarketTime = typeof providerMarketSeconds === 'number' && Number.isFinite(providerMarketSeconds) && providerMarketSeconds > 0
          ? new Date(providerMarketSeconds * 1000).toISOString() : undefined;
        const cachedAt = currentBatchPrice != null ? priceEvidence?.cachedAt : optData?.chainMeta?.cachedAt;
        const cacheTime = cachedAt != null ? new Date(cachedAt).toISOString() : undefined;

        const exactPut = findExactPortfolioPut(trade, optData);
        const exactLast = portfolioExactLast(exactPut, new Date(optData?.chainMeta?.fetchedAt ?? Date.now()).toISOString());
        if (failed || !optData) {
          partialFailure = true;
          return retainPortfolioMarketAfterUntrustedRefresh(trade, { underlyingPrice: underlying, dte: remainingDte, attemptedAt: nowIso, exactLast, kind: 'refresh_failed' });
        }

        const put = exactPut;
        if (!put) {
          partialFailure = true;
          return retainPortfolioMarketAfterUntrustedRefresh(trade, { underlyingPrice: underlying, dte: remainingDte, attemptedAt: nowIso, kind: 'unavailable' });
        }

        if (isOptionContractIntegrityInvalid(put)) {
          partialFailure = true;
          return retainPortfolioMarketAfterUntrustedRefresh(trade, {
            underlyingPrice: underlying,
            dte: remainingDte,
            attemptedAt: nowIso,
            kind: 'quote_inconsistent',
            exactLast,
            reasonCodes: put.integrity?.reasonCodes ?? [],
          });
        }

        const lastFallbackOnly = requiresPortfolioLastFallback(put);
        if (lastFallbackOnly) {
          return retainPortfolioMarketAfterUntrustedRefresh(trade, {
            underlyingPrice: underlying, dte: remainingDte, attemptedAt: nowIso, exactLast, kind: 'no_usable_price',
          });
        }
        const iv = put.impliedVolatility ?? null;
        const delta = resolvePutDelta({
          providerDelta: put.delta,
          underlyingPrice: underlying,
          strike: trade.strike,
          dte: remainingDte,
          impliedVolatilityPercent: iv,
        });

        const bid = put.bid ?? null;
        const ask = put.ask ?? null;
        const mid = isFiniteNumber(bid) && isFiniteNumber(ask) && ask >= bid ? (bid + ask) / 2 : null;
        return applyTransientPortfolioMarketData(trade, {
          underlyingPrice: underlying,
          optionBid: bid,
          optionAsk: ask,
          optionMid: mid,
          optionLast: exactLast?.price ?? trade.latestMarketData?.optionLast ?? null,
          lastTradeDate: exactLast ? exactLast.lastTradeDate : trade.latestMarketData?.lastTradeDate ?? null,
          lastObservedAt: exactLast?.observedAt ?? trade.latestMarketData?.lastObservedAt ?? trade.latestMarketData?.refreshedAt,
          iv,
          delta,
          volume: put.volume ?? null,
          openInterest: put.openInterest ?? null,
          dte: remainingDte,
          refreshedAt: new Date(optData.chainMeta?.fetchedAt ?? Date.now()).toISOString(),
          providerMarketAt: providerMarketTime,
          cachedAt: cacheTime,
          timestampSource: providerMarketTime ? 'provider_market_time' : 'observed_at',
          availabilityStatus: optData.chainMeta?.freshness === 'stale' ? 'stale' : 'live',
          lastFallbackOnly,
          refreshOutcome: 'current',
          optionIntegrityStatus: put.integrity?.status ?? 'clean',
          optionIntegrityReasonCodes: put.integrity?.reasonCodes ?? [],
          latestRefreshAttemptAt: nowIso,
        }, 'replace');
      });

      if (refreshGeneration !== quoteRefreshGenerationRef.current) return;
      const latest = loadPortfolioTrades();
      const reconciled = mergePortfolioMarketRefresh(latest, refreshed);
      const persisted = persistTrades(reconciled);
      setRefreshWarning(!persisted || partialFailure);
      if (persisted && !partialFailure) {
        const acquiredAt = Math.min(batchPriceResult?.fetchedAt || Infinity,
          ...[...optionsByKey.values()].map(chain => chain?.chainMeta?.fetchedAt ?? Infinity));
        if (Number.isFinite(acquiredAt)) setLastRefreshed(new Date(acquiredAt));
      }
    } catch {
      if (refreshGeneration === quoteRefreshGenerationRef.current && !controller.signal.aborted) setRefreshWarning(true);
    } finally {
      if (refreshGeneration === quoteRefreshGenerationRef.current) {
        quoteRefreshInFlightRef.current = false;
        if (quoteRefreshAbortRef.current === controller) quoteRefreshAbortRef.current = null;
        setRefreshing(false);
      }
    }
  }, [persistTrades]);

  // A quote sweep belongs to the account snapshot that started it. Do not let
  // an in-flight result cross a sign-out or account switch boundary.
  useEffect(() => {
    quoteRefreshGenerationRef.current += 1;
    quoteRefreshAbortRef.current?.abort();
    quoteRefreshAbortRef.current = null;
    assignmentQuoteAbortRef.current?.abort();
    quoteRefreshInFlightRef.current = false;
    setRefreshing(false);
  }, [account.userId]);

  useEffect(() => {
    if (autoRefreshStartedRef.current) return;
    if (account.phase !== 'ready' && account.phase !== 'anonymous') return;
    autoRefreshStartedRef.current = true;
    const timer = window.setTimeout(() => {
      if (autoRefreshStartTimerRef.current === timer) autoRefreshStartTimerRef.current = null;
      void handleRefreshOpenTrades('cache-first');
    }, 0);
    autoRefreshStartTimerRef.current = timer;

    return () => {
      if (autoRefreshStartTimerRef.current !== timer) return;
      window.clearTimeout(timer);
      autoRefreshStartTimerRef.current = null;
      autoRefreshStartedRef.current = false;
    };
  }, [account.phase, account.userId, handleRefreshOpenTrades]);

  const handleRetryResolve = useCallback(async (trade: PortfolioTrade) => {
    setResolvingArchiveIds(previous => new Set(previous).add(trade.id));
    try {
      const result = await getExpirationClosePrice(trade.ticker, trade.expiration, { forceRefresh: true, contractStartDate: trade.soldDate }).catch(() => null);
      const next = loadPortfolioTrades().map(current => {
        if (current.id !== trade.id || current.updatedAt !== trade.updatedAt || current.status !== 'expired_price_pending') return current;
        return result
          ? resolveExpiredTradeWithClose(current, result.closePrice, result.closeDate, 'expiration_close', result.warning, undefined, result)
          : {
            ...current,
            status: 'expired_price_pending' as const,
            resolutionType: 'expired_price_pending' as const,
            resolutionWarning: 'Expiration close unavailable',
            updatedAt: new Date().toISOString(),
          };
      });
      persistTrades(next);
    } finally {
      setResolvingArchiveIds(previous => {
        const next = new Set(previous);
        next.delete(trade.id);
        return next;
      });
    }
  }, [persistTrades]);

  const handleManualExpirationClose = useCallback((trade: PortfolioTrade) => {
    if (trade.status !== 'expired' && trade.status !== 'expired_price_pending') return;
    const raw = window.prompt(`Set ${trade.ticker} expiration close for ${formatFullDate(trade.expiration)}`, trade.expirationClosePrice != null ? String(trade.expirationClosePrice) : '');
    if (raw == null) return;
    const close = parseNumber(raw.replace(/[$,]/g, ''));
    if (!isFiniteNumber(close) || close < 0) {
      window.alert('Enter a valid non-negative expiration close.');
      return;
    }
    const next = loadPortfolioTrades().map(current => current.id === trade.id && current.updatedAt === trade.updatedAt && current.status === trade.status
      ? resolveExpiredTradeWithClose(current, close, trade.expiration, 'manual_expiration_close')
      : current);
    persistTrades(next);
  }, [persistTrades]);

  const handleConfirmExpiredWorthless = useCallback((trade: PortfolioTrade) => {
    const latest = loadPortfolioTrades();
    const current = latest.find(candidate => candidate.id === trade.id);
    if (!current || current.updatedAt !== trade.updatedAt || !isManualWorthlessConfirmationEligible(current)) {
      setTrades(latest);
      setWorthlessConfirmationTrade(null);
      setDurableActivityNotice('This trade changed or is no longer eligible. Review the latest account state before confirming it.');
      return;
    }
    const confirmed = confirmPortfolioTradeExpiredWorthless(current);
    if (!confirmed) {
      setWorthlessConfirmationTrade(null);
      return;
    }
    const next = latest.map(candidate => candidate.id === current.id ? confirmed : candidate);
    if (persistTrades(next)) {
      setDurableActivityNotice('Expired worthless confirmed. Final option value is $0; Price @ Exp. remains unavailable.');
    }
    setWorthlessConfirmationTrade(null);
  }, [persistTrades]);

  const openDrawer = useCallback((trade: PortfolioTrade) => {
    const market = trade.latestMarketData;
    const underlying = sanitizePositive(market?.underlyingPrice);
    const dte = calculateRemainingDte(trade);
    const moneyness = calculateMoneyness(underlying, trade.strike);
    const bid = market?.optionBid ?? null;
    const ask = market?.optionAsk ?? null;
    const lastFallbackOnly = market?.lastFallbackOnly === true;
    const last = lastFallbackOnly ? null : market?.optionLast ?? null;
    const lastTradeDate = lastFallbackOnly
      ? null
      : typeof market?.lastTradeDate === 'number'
        ? normalizeTimestampMs(market.lastTradeDate)
        : typeof market?.lastTradeDate === 'string'
          ? normalizeTimestampMs(Date.parse(market.lastTradeDate))
          : null;
    const bidYield = calculateYieldPercent(executableOptionPrice(bid), trade.strike, dte);
    const askYield = calculateYieldPercent(executableOptionPrice(ask), trade.strike, dte);
    const lastYield = calculateYieldPercent(executableOptionPrice(last), trade.strike, dte);
    setDrawerSelection({
      sourceRowKey: trade.id,
      ticker: trade.ticker,
      expirationLabel: expiryLabel(trade.expiration),
      dte,
      underlyingPrice: underlying,
      option: {
        strike: trade.strike,
        last,
        lastTradeDate,
        bid,
        ask,
        delta: market?.delta ?? null,
        impliedVolatility: market?.iv ?? null,
        volume: market?.volume ?? null,
        openInterest: market?.openInterest ?? null,
        volOI: calculateVolumeOpenInterestRatio(market?.volume, market?.openInterest),
        nomYieldBid: bidYield.nominal,
        annYieldBid: bidYield.annualized,
        nomYieldAsk: askYield.nominal,
        annYieldAsk: askYield.annualized,
        nomYieldLast: lastYield.nominal,
        annYieldLast: lastYield.annualized,
        otmItmPct: moneyness.pct,
        otmItmLabel: moneyness.label,
        otmItmColor: moneyness.color,
        otmItmState: moneyness.state,
        integrityStatus: market?.optionIntegrityStatus ?? (market ? 'degraded' : undefined),
        integrityReasonCodes: market?.optionIntegrityReasonCodes,
        lastFallbackOnly,
      },
    });
  }, []);

  const sortButton = (field: PortfolioScheduleSortField, label: string, align = 'text-right', title?: string, columnClass = '') => {
    const active = sortField === field;
    const nextDirection = active && sortDir === 'asc' ? 'descending' : 'ascending';
    return (
    <th scope="col" aria-sort={active ? (sortDir === 'asc' ? 'ascending' : 'descending') : 'none'} className={`px-2 py-2 text-[11px] font-medium whitespace-nowrap ${align} ${columnClass} ${field === 'ticker' ? 'portfolio-sticky-column portfolio-sticky-column--header' : ''}`} style={{ color: 'var(--text-muted)' }}>
      <button type="button" title={title} aria-label={`${label}, ${active ? `sorted ${sortDir === 'asc' ? 'ascending' : 'descending'}` : 'not sorted'}. Activate to sort ${nextDirection}.`} onClick={() => {
        if (sortField === field) setSortDir(dir => dir === 'asc' ? 'desc' : 'asc');
        else {
          setSortField(field);
          setSortDir('asc');
        }
      }} className={`inline-flex items-center gap-1 hover:opacity-80 ${align === 'text-left' ? '' : 'justify-end'}`}>
        <span>{label}</span><span aria-hidden="true" style={{ color: active ? 'var(--accent)' : 'var(--text-dim)' }}>{active ? (sortDir === 'asc' ? '↑' : '↓') : '↕'}</span>
      </button>
    </th>
    );
  };

  const renderMobileScheduleTrade = (trade: PortfolioTrade) => {
    const freshness = getPortfolioQuoteFreshness(trade);
    const visibleFreshness = resolvePortfolioMark(trade, markBasis).source === 'last_fallback' ? 'Stale Last' : freshness.state === 'stale' || freshness.state === 'unavailable' ? freshness.label : '';
    const entryDate = isPortfolioContractPosition(trade) ? formatPositionEntryDate(trade) : formatHistoryDate(trade.soldDate);
    return <MobilePositionRow key={trade.id} overlayActive={drawerSelection?.sourceRowKey === trade.id} ticker={trade.ticker} strike={formatCurrency(trade.strike)} contracts={trade.contracts} expiration={formatDteValue(calculateRemainingDte(trade))} entryDate={entryDate} pnl={formatCurrency(calculateTotalGainLoss(trade, markBasis), 0)} captured={formatPctValue(calculatePercentCaptured(trade, markBasis))} mark={formatOptionPrice(calculateCurrentOptionMark(trade, markBasis))} entryDelta={formatDelta(trade.entryDelta)} showEntryDelta={showEntryDeltas} currentDelta={formatDelta(trade.latestMarketData?.delta)} entryIv={formatPercentPoints(trade.entryIv, 1)} currentIv={formatPercentPoints(trade.latestMarketData?.iv, 1)} showEntryIv={showEntryDeltas} freshness={visibleFreshness} distance={formatPctValue(calculateDistanceToStrike(trade))} entryVix={isFiniteNumber(trade.entryVixClose) ? trade.entryVixClose.toFixed(2) : DASH} health={getPositionHealth(trade, markBasis)} onOpen={() => openDrawer(trade)} onEdit={() => editContractPosition(trade)} />;
  };

  if (isPhone && !isPhoneLandscape) {
    return (
      <div className="mobile-route-page portfolio-page min-h-[100dvh]" style={{ backgroundColor: 'var(--bg)' }}>
        {trades.length === 0 ? <div className="px-6 py-16 text-center"><Briefcase className="mx-auto mb-3 h-7 w-7" style={{ color: 'var(--text-dim)' }} /><p className="text-sm font-semibold" style={{ color: 'var(--text)' }}>No open positions</p><p className="mt-1 text-xs" style={{ color: 'var(--text-muted)' }}>Add a trade or import historical lots.</p><div className="mx-auto mt-4 grid max-w-xs grid-cols-2 gap-2"><button type="button" onClick={() => setShowAddModal(true)} className="mobile-sheet-action primary"><Plus className="h-4 w-4" /> Add Trade</button><button type="button" disabled={!historicalExcelImportAvailable} onClick={() => setShowHistoricalExcelImport(true)} className="mobile-sheet-action secondary col-span-2 disabled:opacity-40"><FileSpreadsheet className="h-4 w-4" /> Import / Export Historical Excel</button></div><button type="button" onClick={() => setShowDataBackup(true)} className="pressable mt-3 inline-flex min-h-11 items-center gap-2 rounded-lg px-3 text-xs font-semibold" style={{ color: 'var(--text-muted)' }}><Download className="h-4 w-4" /> Data Backup</button></div> : (
          <>
            <section className="mobile-portfolio-hero px-4 pb-3 pt-3" style={{ backgroundColor: 'var(--surface)', borderBottom: '1px solid var(--border)' }}>
              <div className="portfolio-mobile-headline flex items-start justify-between gap-3">
                <div className="min-w-0"><div className="text-[11px] font-semibold uppercase tracking-[0.08em]" style={{ color: 'var(--text-muted)' }}>Open trade book</div><div className="mt-0.5 text-[11px]" style={{ color: 'var(--text-dim)' }}>{openPositions.length} {openPositions.length === 1 ? 'position' : 'positions'} · {markBasis.charAt(0).toUpperCase() + markBasis.slice(1)} marks</div></div>
                <button type="button" onClick={() => void handleRefreshOpenTrades()} disabled={refreshing || refreshTargetCount === 0} className="pressable portfolio-mobile-refresh flex h-11 w-11 flex-none items-center justify-center rounded-full disabled:cursor-not-allowed disabled:opacity-40" aria-label={refreshableAssignedTrades.length ? 'Refresh market marks' : 'Refresh open trades'} title="Refresh market marks" style={{ color: 'var(--accent-contrast)', backgroundColor: 'var(--accent)' }}><RefreshCw className={`h-5 w-5 ${refreshing ? 'animate-spin' : ''}`} /></button>
              </div>
              <div className="portfolio-mobile-metrics motion-refresh-region mt-2 grid grid-cols-4 border-y" data-refreshing={refreshing} style={{ borderColor: 'var(--border)' }}>
                {[
                  ['Premium', formatCurrency(summary.totalPremiumCollected, 0), 'var(--text)'],
                  ['Gross Risk', formatCurrency(summary.totalEquityAtRisk, 0), 'var(--text)'],
                  ['Gain/Loss', formatCurrency(markSummary.totalGainLoss, 0), pnlColor(markSummary.totalGainLoss)],
                  ['Captured', formatPctValue(markSummary.percentCaptured), pnlColor(markSummary.percentCaptured)],
                  ['Entry AY', formatPctValue(markSummary.portfolioOriginalAnnualizedYield), 'var(--text)'],
                  ['Current AY', formatPctValue(markSummary.portfolioCurrentAnnualizedYield), 'var(--text)'],
                  ['Avg Delta', formatDelta(markSummary.weightedAverageDelta), 'var(--text)'],
                  ['Avg DTE', isFiniteNumber(summary.weightedAverageRemainingDte) ? `${Math.round(summary.weightedAverageRemainingDte)} DTE` : DASH, 'var(--text)'],
                ].map(([label, value, color], index) => <div key={label} className="portfolio-mobile-metric min-w-0" data-primary={index < 4 ? 'true' : 'false'}><div className="portfolio-mobile-metric-label uppercase tracking-wider" style={{ color: 'var(--text-dim)' }}>{label}</div><ChangedValue value={value} className="portfolio-mobile-metric-value font-mono font-semibold tabular-nums" style={{ color }} /></div>)}
              </div>
              <div className="portfolio-mobile-mark-control mt-2 flex items-center gap-3"><span className="portfolio-mobile-mark-label flex-none"><b>Mark basis</b><small>Revalues P&amp;L + Current AY</small></span><div className="min-w-0 flex-1"><MobileSegmentedControl value={markBasis} onChange={setMarkBasis} label="Portfolio mark basis" options={MARK_BASIS_OPTIONS.map(value => ({ value, label: value.charAt(0).toUpperCase() + value.slice(1) }))} /></div></div>
              {marketDetails}
              <DataFreshness className="portfolio-mobile-freshness" updatedAt={lastRefreshed} status={refreshing ? 'updating' : refreshWarning ? 'stale' : lastRefreshed ? 'cached' : 'stale'} label="Portfolio marks" />
              {openTrades.length > 0 && markSummary.totalGainLoss == null && <p className="portfolio-partial-mark" role="status">Partial marks · one or more open quotes are unavailable; aggregate P&amp;L stays — until refreshed.</p>}
              {durableActivityNotice && <p role="status" className="mt-2 text-[11px] leading-4" style={{ color: 'var(--yellow)' }}>{durableActivityNotice}</p>}
            </section>

            {!analyticsExpanded && <PortfolioPriorityStrip trades={openPositions} markBasis={markBasis} onOpenTrade={openDrawer} />}

            <div ref={scheduleRef} className="border-b px-3.5 py-2" style={{ borderColor: 'var(--border)' }}>
              <div className="mb-2 flex min-h-11 items-center justify-between gap-2">
                <h2 className="text-[16px] font-semibold" style={{ color: 'var(--text)' }}>Open Positions</h2>
                <div className="flex items-center gap-0.5"><span className="mr-1 font-mono text-[11px]" style={{ color: 'var(--text-muted)' }}>{openPositions.length} positions</span><button type="button" onClick={() => setMobilePositionControlsOpen(true)} className="pressable flex h-11 w-11 items-center justify-center rounded-full" aria-label="Position display and sort" title="Position display and sort" style={{ color: 'var(--text-muted)' }}><SlidersHorizontal className="h-4 w-4" /></button><button type="button" onClick={() => setMobileActionsOpen(true)} className="pressable flex h-11 w-11 items-center justify-center rounded-full" aria-label="Portfolio actions" title="Portfolio actions" style={{ color: 'var(--text-muted)' }}><MoreHorizontal className="h-5 w-5" /></button></div>
              </div>
              <div className="flex items-center gap-2"><span className="text-[10px] font-semibold uppercase tracking-wider" style={{ color: 'var(--text-dim)' }}>Group</span><div className="min-w-0 flex-1"><MobileSegmentedControl value={groupMode} onChange={setGroupMode} label="Group portfolio positions" options={[{ value: 'expiration', label: 'Expiry' }, { value: 'underlying', label: 'Underlying' }, { value: 'none', label: 'None' }]} /></div></div>
            </div>
            {openTrades.length === 0 ? <div className="px-4 py-10 text-center text-sm" style={{ color: 'var(--text-muted)' }}>No open positions.</div> : groupMode === 'none' ? <div className="space-y-2 px-2 py-2">{flatScheduleTrades.map(renderMobileScheduleTrade)}</div> : <div className="space-y-2 px-2 py-2">{scheduleGroups.map(group => {
              const key = scheduleGroupKey(group);
              const expanded = activeCollapsedGroups[key] !== true;
              const captured = group.premiumCollected > 0 && group.totalGainLoss != null ? group.totalGainLoss / group.premiumCollected : null;
              return <MobileExpirationGroup key={key} label={scheduleGroupLabel(group)} dte={groupMode === 'underlying' && 'expirationCount' in group ? `${group.expirationCount} ${group.expirationCount === 1 ? 'expiry' : 'expiries'}` : scheduleGroupDte(group)} positions={group.tradeCount} contracts={group.contractCount} risk={formatCurrency(group.grossRisk, 0)} pnl={formatCurrency(group.totalGainLoss, 0)} captured={formatPctValue(captured)} expanded={expanded} onToggle={() => toggleScheduleGroup(key)}>{group.trades.map(renderMobileScheduleTrade)}</MobileExpirationGroup>;
            })}</div>}

            {openPositions.length > 0 && <section className="portfolio-analytics-section border-t px-3.5 py-2" style={{ borderColor: 'var(--border)' }}><button type="button" onClick={() => setAnalyticsExpanded(expanded => !expanded)} aria-expanded={analyticsExpanded} aria-controls="portfolio-analytics-content" className="portfolio-analytics-disclosure pressable flex min-h-11 w-full items-center justify-between text-left"><span><h2 className="text-[16px] font-semibold" style={{ color: 'var(--text)' }}>Portfolio Analytics</h2><span className="portfolio-analytics-disclosure__hint">Concentration, timing, and policy signals</span></span><ChevronDown className={`h-4 w-4 transition-transform ${analyticsExpanded ? 'rotate-180' : ''}`} style={{ color: 'var(--text-muted)' }} aria-hidden="true" /></button><div id="portfolio-analytics-content">{analyticsExpanded && <div className="portfolio-analytics-content pb-2"><MobileSegmentedControl value={mobileAnalytics} onChange={setMobileAnalytics} label="Portfolio analytics" options={[{ value: 'maturity', label: 'Maturity' }, { value: 'ticker', label: 'Exposure' }, { value: 'attention', label: 'Attention' }, { value: 'close', label: 'Close' }]} /><div className="mt-2">{mobileAnalytics === 'maturity' && <CompactExposureBars title="Maturity Wall" groups={groupByExpiration(openPositions, markBasis)} labelFormatter={formatShortDate} emptyLabel="No maturities." onGroupClick={drillToExpiration} />}{mobileAnalytics === 'ticker' && <ConcentrationBars title="Exposure by Ticker" groups={groupByTicker(openPositions, markBasis)} totalGrossRisk={sumValues(openPositions.map(calculateEquityAtRisk))} maxItems={8} onGroupClick={drillToTicker} />}{mobileAnalytics === 'attention' && <NeedsAttentionList items={buildNeedsAttention(openPositions).slice(0, 5)} onDetailsClick={openDrawer} onNavigate={drillToTrade} optionsNavigationState={optionsNavigationState} onOptionsNavigate={navigateToPortfolioOptions} />}{mobileAnalytics === 'close' && <CloseCandidatesCard candidates={buildCloseCandidates(openPositions, markBasis).slice(0, 5)} onNavigate={drillToTrade} optionsNavigationState={optionsNavigationState} onOptionsNavigate={navigateToPortfolioOptions} />}</div></div>}</div></section>}

            {allArchivedTrades.length > 0 && <section className="border-t px-3.5 py-3" style={{ borderColor: 'var(--border)' }}><button type="button" onClick={() => setMobileHistoryOpen(current => !current)} className="pressable flex min-h-11 w-full items-center justify-between text-left" aria-expanded={mobileHistoryOpen}><span><b className="block text-[15px]" style={{ color: 'var(--text)' }}>History</b><span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>{mobileHistoryCaption}</span></span><ChevronDown className={`h-4 w-4 transition-transform ${mobileHistoryOpen ? 'rotate-180' : ''}`} /></button>{mobileHistoryOpen && <ArchiveHistorySection metricsMode={historyMetricsMode} onMetricsModeChange={setHistoryMetricsChoice} mobileLayout rollingTrades={scopedHistoryTrades} trades={scopedArchivedTrades} onlyShowEtfs={onlyShowEtfs} onOnlyShowEtfsChange={setOnlyShowEtfs} excludedUnknownTickers={historyInstrumentScope.excludedUnknownTickers} resolvingIds={resolvingArchiveIds} onRetryResolve={handleRetryResolve} onManualExpirationClose={handleManualExpirationClose} onRequestWorthlessConfirmation={setWorthlessConfirmationTrade} onManageAssignment={setAssignmentManagerTrade} onEdit={editContractPosition} onDelete={requestDeleteTrade} optionsNavigationState={optionsNavigationState} onOptionsNavigate={navigateToPortfolioOptions} outcomeFilter={historyOutcomeFilter} onOutcomeFilterChange={setHistoryOutcomeFilter} historyGroupMode={historyGroupMode} onHistoryGroupModeChange={setHistoryGroupMode} collapsedHistoryGroups={collapsedHistoryGroups} onCollapsedHistoryGroupsChange={setCollapsedHistoryGroups} historySortField={historySortField} onHistorySortFieldChange={setHistorySortField} historySortDir={historySortDir} onHistorySortDirChange={setHistorySortDir} historicalMetric={historicalMetric} onHistoricalMetricChange={setHistoricalMetric} historicalWindowMonths={historicalWindowMonths} onHistoricalWindowMonthsChange={setHistoricalWindowMonths} />}</section>}
          </>
        )}

        {mobilePositionControlsOpen && <MobileBottomSheet title="Position display & sort" description="Refine the open-position scan without reloading data" onClose={() => setMobilePositionControlsOpen(false)} footer={<button type="button" onClick={() => setMobilePositionControlsOpen(false)} className="mobile-sheet-action primary w-full">Done</button>}><div className="space-y-4"><label htmlFor="mobile-portfolio-sort" className="block"><span className="mobile-sheet-label">Sort positions</span><select id="mobile-portfolio-sort" value={sortField} onChange={event => setSortField(event.target.value as PortfolioScheduleSortField)} className="mobile-control-field w-full">{PORTFOLIO_SCHEDULE_SORT_OPTIONS.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}</select></label><div><span className="mobile-sheet-label">Direction</span><MobileSegmentedControl value={sortDir} onChange={setSortDir} label="Position sort direction" options={[{ value: 'asc', label: 'Ascending' }, { value: 'desc', label: 'Descending' }]} /></div><div><span className="mobile-sheet-label">Optional detail</span><DisplayToggle checked={showEntryDeltas} onChange={setShowEntryDeltas} label="Show Entry Deltas / IV" className="min-h-11 w-full" /></div></div></MobileBottomSheet>}
        {mobileActionsOpen && <MobileBottomSheet title="Portfolio actions" onClose={() => setMobileActionsOpen(false)}><div className="space-y-2"><button type="button" onClick={() => { setMobileActionsOpen(false); setShowAddModal(true); }} className="mobile-sheet-action primary w-full"><Plus className="h-4 w-4" /> Add Trade</button><PortfolioDataTools historicalAvailable={historicalExcelImportAvailable} onHistorical={() => { setMobileActionsOpen(false); setShowHistoricalExcelImport(true); }} onBackup={() => { setMobileActionsOpen(false); setShowDataBackup(true); }} /><button type="button" onClick={() => { setMobileActionsOpen(false); setShowMaintenance(true); setMaintenanceMessage(''); }} className="mobile-sheet-action secondary w-full"><Wrench className="h-4 w-4" /> Portfolio Maintenance</button></div></MobileBottomSheet>}
        {(showAddModal || editingTrade) && <TradeModal trade={editingTrade} seed={addPositionSeed} onClose={() => { setShowAddModal(false); setEditingTrade(null); setAddPositionSeed(null); }} onSave={handleSaveTrade} onAssign={lot => { setEditingTrade(null); setAssignmentManagerTrade(lot); }} onDelete={requestDeleteTrade} />}
        {editingPosition && <ContractPositionEditor position={editingPosition} onClose={() => setEditingPosition(null)} onEditLot={editPositionLot} onAddToPosition={addToContractPosition} />}
        {assignmentManagerTrade && <PortfolioAssignmentManager trade={assignmentManagerTrade} onClose={() => setAssignmentManagerTrade(null)} onSave={(contracts, assignment) => handleSaveAssignment(assignmentManagerTrade, contracts, assignment)} />}
        {drawerSelection && <ErrorBoundary title="Option sheet unavailable" message="Close it and try again."><Suspense fallback={null}><OptionDetailDrawer option={drawerSelection.option} ticker={drawerSelection.ticker} expirationLabel={drawerSelection.expirationLabel} dte={drawerSelection.dte} underlyingPrice={drawerSelection.underlyingPrice} onClose={() => setDrawerSelection(null)} /></Suspense></ErrorBoundary>}
        {showHistoricalExcelImport && <Suspense fallback={null}><PortfolioHistoricalExcelImportModal trades={trades} markBasis={markBasis} onClose={() => setShowHistoricalExcelImport(false)} onImported={handleHistoricalExcelImported} /></Suspense>}
        {showDataBackup && <Suspense fallback={null}><DataBackupModal onClose={() => setShowDataBackup(false)} onImported={handleBackupImported} /></Suspense>}
        {showMaintenance && <Suspense fallback={null}><PortfolioMaintenanceModal assessment={maintenanceAssessment} busy={maintenanceBusy} message={maintenanceMessage} onResolveLifecycle={() => { void handleResolveLifecycleMaintenance(); }} onResolveEntryVix={() => { void handleResolveEntryVixMaintenance(); }} onRecoverEntrySnapshots={handleRecoverStoredEntrySnapshots} onClose={() => setShowMaintenance(false)} /></Suspense>}
        {deleteConfirmationTrade && <DeleteTradeConfirmation trade={deleteConfirmationTrade} onCancel={() => setDeleteConfirmationTrade(null)} onConfirm={confirmDeleteTrade} />}
      </div>
    );
  }

  return (
    <div className="portfolio-page min-h-screen overflow-x-hidden" style={{ backgroundColor: 'var(--bg)' }}>
      <div className="page-frame page-frame--wide portfolio-page__frame">
        <PageHeader
          title="Portfolio"
          meta={<DataFreshness updatedAt={lastRefreshed} status={refreshing ? 'updating' : refreshWarning ? 'stale' : lastRefreshed ? 'cached' : 'stale'} label="Portfolio market marks" />}
          actions={<div className="portfolio-actions flex flex-wrap lg:flex-nowrap items-center justify-start lg:justify-end gap-2 lg:shrink-0">
            {trades.length > 0 && <MarkBasisToggle markBasis={markBasis} onChange={setMarkBasis} />}
            <button onClick={() => setShowAddModal(true)} className="button-primary inline-flex min-h-9 items-center justify-center gap-1.5 rounded-lg px-3 py-2 text-xs whitespace-nowrap" style={{ backgroundColor: 'var(--accent)' }}>
              <Plus className="w-3.5 h-3.5" /> Add Trade
            </button>
            <PortfolioDataTools historicalAvailable={historicalExcelImportAvailable} onHistorical={() => setShowHistoricalExcelImport(true)} onBackup={() => setShowDataBackup(true)} />
            <button onClick={() => { setShowMaintenance(true); setMaintenanceMessage(''); }} className="button-secondary inline-flex min-h-9 items-center justify-center gap-1.5 rounded-lg px-3 py-2 text-xs whitespace-nowrap" style={{ backgroundColor: 'var(--surface)', color: 'var(--text)', border: '1px solid var(--border)' }}>
              <Wrench className="w-3.5 h-3.5" /> Maintenance
            </button>
            <button onClick={() => void handleRefreshOpenTrades()} disabled={refreshing || refreshTargetCount === 0} data-action-tier="primary" className="button-primary portfolio-refresh-action inline-flex min-h-9 items-center justify-center gap-1.5 rounded-lg px-3 py-2 text-xs disabled:cursor-not-allowed disabled:opacity-50 whitespace-nowrap" style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-contrast)' }}>
              {refreshing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
              {refreshableAssignedTrades.length ? 'Refresh Market Marks' : 'Refresh Open Trades'}
            </button>
          </div>}
        />
        {durableActivityNotice && (
          <div role="status" className="flex items-center gap-2 rounded-lg px-3 py-2 mb-3 text-xs" style={{ backgroundColor: 'rgba(250,204,21,0.10)', color: 'var(--yellow)', border: '1px solid rgba(250,204,21,0.22)' }}>
            <AlertTriangle className="w-3.5 h-3.5" /> {durableActivityNotice}
          </div>
        )}
        {marketDetails}

        {trades.length === 0 ? (
          <div className="text-center py-20">
            <Briefcase className="w-9 h-9 mx-auto mb-3 opacity-30" style={{ color: 'var(--text-muted)' }} />
            <p className="text-sm mb-1" style={{ color: 'var(--text-muted)' }}>No sold puts added yet.</p>
            <p className="text-xs mb-4" style={{ color: 'var(--text-dim)' }}>Add a trade manually or add one from an option detail drawer.</p>
            <div className="flex flex-col sm:flex-row justify-center gap-2">
              <button onClick={() => setShowAddModal(true)} className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-lg text-xs font-medium text-white min-h-[44px]" style={{ backgroundColor: 'var(--accent)' }}>
                <Plus className="w-3.5 h-3.5" /> Add Trade
              </button>

              <button disabled={!historicalExcelImportAvailable} onClick={() => setShowHistoricalExcelImport(true)} className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-lg px-4 py-2 text-xs font-medium disabled:opacity-40" style={{ backgroundColor: 'var(--surface)', color: 'var(--text)', border: '1px solid var(--border)' }}>
                <FileSpreadsheet className="w-3.5 h-3.5" /> Import / Export Historical Excel
              </button>
            </div>
          </div>
        ) : (
          <>
            <div className="portfolio-summary-mobile mb-3 md:hidden">
              <div className="grid grid-cols-2 gap-1.5">
                <div className="col-span-2 rounded-xl p-3" style={{ backgroundColor: 'var(--surface)', border: '1px solid var(--border)' }}>
                  <div className="text-[10px] font-semibold uppercase tracking-wider" style={{ color: 'var(--text-dim)' }}>Gain / Loss</div>
                  <div className="mt-1 font-mono text-2xl font-bold tabular-nums" style={{ color: pnlColor(markSummary.totalGainLoss) }}>{formatCurrency(markSummary.totalGainLoss, 0)}</div>
                  <div className="mt-1 text-xs font-mono" style={{ color: pnlColor(markSummary.percentCaptured) }}>{formatPctValue(markSummary.percentCaptured)} captured</div>
                </div>
                <SummaryCard label="Premium" value={formatCurrency(summary.totalPremiumCollected, 0)} color="var(--green)" />
                <SummaryCard label="Gross Risk" value={formatCurrency(summary.totalEquityAtRisk, 0)} />
              </div>
              <details className="mt-1.5 rounded-lg" style={{ backgroundColor: 'var(--surface)', border: '1px solid var(--border)' }}>
                <summary className="flex min-h-[44px] cursor-pointer list-none items-center justify-between px-3 text-xs font-semibold" style={{ color: 'var(--text-muted)' }}>More portfolio metrics <ChevronDown className="h-4 w-4" /></summary>
                <div className="grid grid-cols-2 gap-1.5 border-t p-2" style={{ borderColor: 'var(--border)' }}>
                  <SummaryCard label="Entry Wtd. Avg. AY" value={formatPctValue(markSummary.portfolioOriginalAnnualizedYield)} color="var(--accent-light)" />
                  <SummaryCard label="Current Wtd. Avg. AY" value={formatPctValue(markSummary.portfolioCurrentAnnualizedYield)} color="var(--accent-light)" detail={`Current AY coverage: ${currentAyCoverage.eligibleCount}/${currentAyCoverage.totalCount} open entries by Gross Risk.`} />
                  <SummaryCard label="Weighted Avg Delta" value={formatDelta(markSummary.weightedAverageDelta)} color={pnlColor(markSummary.weightedAverageDelta)} />
                  <SummaryCard label="Weighted Avg DTE" value={isFiniteNumber(summary.weightedAverageRemainingDte) ? `${Math.round(summary.weightedAverageRemainingDte)} DTE` : DASH} />
                </div>
              </details>
            </div>

            <div className="portfolio-summary-grid motion-refresh-region hidden grid-cols-2 md:grid md:grid-cols-4 2xl:grid-cols-8 gap-1.5 mb-3" data-refreshing={refreshing}>
              <SummaryCard label="Premium" value={formatCurrency(summary.totalPremiumCollected, 0)} color="var(--green)" priority="primary" />
              <SummaryCard label="Gross Risk" value={formatCurrency(summary.totalEquityAtRisk, 0)} priority="primary" />
              <SummaryCard label="Gain/Loss" value={formatCurrency(markSummary.totalGainLoss, 0)} color={pnlColor(markSummary.totalGainLoss)} priority="primary" />
              <SummaryCard label="% Captured" value={formatPctValue(markSummary.percentCaptured)} color={pnlColor(markSummary.percentCaptured)} priority="primary" />
              <SummaryCard label="Entry Wtd. Avg. AY" value={formatPctValue(markSummary.portfolioOriginalAnnualizedYield)} color="var(--accent-light)" priority="secondary" />
              <SummaryCard label="Current Wtd. Avg. AY" value={formatPctValue(markSummary.portfolioCurrentAnnualizedYield)} color="var(--accent-light)" detail={`Current AY coverage: ${currentAyCoverage.eligibleCount}/${currentAyCoverage.totalCount} open entries by Gross Risk.`} priority="secondary" />
              <SummaryCard label="Weighted Avg Delta" value={formatDelta(markSummary.weightedAverageDelta)} color={pnlColor(markSummary.weightedAverageDelta)} priority="secondary" />
              <SummaryCard label="Weighted Avg DTE" value={isFiniteNumber(summary.weightedAverageRemainingDte) ? `${Math.round(summary.weightedAverageRemainingDte)} DTE` : DASH} priority="secondary" />
            </div>
            {openTrades.length > 0 && markSummary.totalGainLoss == null && <p className="portfolio-partial-mark mb-3" role="status">Partial marks · one or more open quotes are unavailable; aggregate P&amp;L stays — until refreshed.</p>}

            {!analyticsExpanded && <PortfolioPriorityStrip trades={openPositions} markBasis={markBasis} onOpenTrade={openDrawer} />}

            {openTrades.length === 0 && (
              <div className="rounded-lg px-3 py-2 mb-4 text-sm" style={{ backgroundColor: 'var(--surface)', border: '1px solid var(--border)', color: 'var(--text-muted)' }}>No open trades.</div>
            )}

            <section className="portfolio-analytics-section mt-4 mb-4 w-full max-w-full">
              <div className="portfolio-analytics-header flex items-center justify-between mb-2">
                <div><h2 className="text-xs uppercase tracking-wider font-semibold" style={{ color: 'var(--text-muted)' }}>Portfolio Analytics</h2><p className="portfolio-analytics-header__hint">Concentration, timing, and policy signals</p></div>
                <button type="button" onClick={() => setAnalyticsExpanded(expanded => !expanded)} aria-expanded={analyticsExpanded} aria-controls="portfolio-analytics-content" aria-label={`${analyticsExpanded ? 'Collapse' : 'Expand'} Portfolio Analytics`} className="pressable flex min-h-11 min-w-11 items-center justify-center rounded-lg sm:min-h-8 sm:min-w-8" style={{ color: 'var(--text-muted)', backgroundColor: 'var(--surface)', border: '1px solid var(--border)' }}><ChevronDown className={`h-4 w-4 transition-transform ${analyticsExpanded ? 'rotate-180' : ''}`} aria-hidden="true" /></button>
              </div>
              <div id="portfolio-analytics-content">{analyticsExpanded && (openTrades.length === 0 ? (
                <p className="portfolio-analytics-empty text-sm" style={{ color: 'var(--text-muted)' }}>No open positions for analytics.</p>
              ) : (
                <>
                <div className="mb-2 md:hidden">
                  <div className="mobile-scroll-row flex gap-1 overflow-x-auto rounded-xl p-1" style={{ backgroundColor: 'var(--surface)', border: '1px solid var(--border)' }} role="tablist" aria-label="Portfolio analytics view">
                    {([['maturity', 'Maturity'], ['ticker', 'Exposure'], ['attention', 'Attention'], ['close', 'Close']] as const).map(([value, label]) => (
                      <button key={value} type="button" role="tab" aria-selected={mobileAnalytics === value} onClick={() => setMobileAnalytics(value)} className="pressable min-h-[40px] flex-1 whitespace-nowrap rounded-lg px-3 text-xs font-semibold" style={{ backgroundColor: mobileAnalytics === value ? 'var(--accent)' : 'transparent', color: mobileAnalytics === value ? 'white' : 'var(--text-muted)' }}>{label}</button>
                    ))}
                  </div>
                  <div className="mt-2">
                    {mobileAnalytics === 'maturity' && <CompactExposureBars title="Maturity Wall" groups={groupByExpiration(openPositions, markBasis)} labelFormatter={formatShortDate} emptyLabel="No maturities." onGroupClick={drillToExpiration} />}
                    {mobileAnalytics === 'ticker' && <ConcentrationBars title="Exposure by Ticker" groups={groupByTicker(openPositions, markBasis)} totalGrossRisk={sumValues(openPositions.map(calculateEquityAtRisk))} maxItems={8} onGroupClick={drillToTicker} />}
                    {mobileAnalytics === 'attention' && <NeedsAttentionList items={buildNeedsAttention(openPositions).slice(0, 5)} onDetailsClick={openDrawer} onNavigate={drillToTrade} optionsNavigationState={optionsNavigationState} onOptionsNavigate={navigateToPortfolioOptions} />}
                    {mobileAnalytics === 'close' && <CloseCandidatesCard candidates={buildCloseCandidates(openPositions, markBasis).slice(0, 5)} onNavigate={drillToTrade} optionsNavigationState={optionsNavigationState} onOptionsNavigate={navigateToPortfolioOptions} />}
                  </div>
                </div>
                <div className="portfolio-analytics-grid hidden grid-cols-1 md:grid md:grid-cols-2 xl:grid-cols-12 auto-rows-auto items-stretch gap-2">
                  <div className="md:col-span-1 xl:col-span-6">
                    <CompactExposureBars title="Maturity Wall" groups={groupByExpiration(openPositions, markBasis)} labelFormatter={formatShortDate} emptyLabel="No maturities." onGroupClick={drillToExpiration} />
                  </div>
                  <div className="md:col-span-1 xl:col-span-6">
                    <ConcentrationBars title="Exposure by Ticker" groups={groupByTicker(openPositions, markBasis)} totalGrossRisk={sumValues(openPositions.map(calculateEquityAtRisk))} maxItems={8} onGroupClick={drillToTicker} />
                  </div>
                  <div className="md:col-span-1 xl:col-span-6">
                    <NeedsAttentionList items={buildNeedsAttention(openPositions).slice(0, 5)} onDetailsClick={openDrawer} onNavigate={drillToTrade} optionsNavigationState={optionsNavigationState} onOptionsNavigate={navigateToPortfolioOptions} />
                  </div>
                  <div className="md:col-span-1 xl:col-span-6">
                    <CloseCandidatesCard candidates={buildCloseCandidates(openPositions, markBasis).slice(0, 5)} onNavigate={drillToTrade} optionsNavigationState={optionsNavigationState} onOptionsNavigate={navigateToPortfolioOptions} />
                  </div>
                </div>
                </>
              ))}</div>
            </section>

            <div ref={scheduleRef} className="portfolio-schedule-header flex scroll-mt-20 flex-col sm:flex-row sm:items-center sm:justify-between gap-2 mb-2">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-xs uppercase tracking-wider font-semibold" style={{ color: 'var(--text-muted)' }}>Schedule of Positions</h2>
                {activeScheduleTicker && <span className="inline-flex items-center gap-1 rounded px-2 py-1 text-[10px]" style={{ backgroundColor: 'var(--accent-bg)', color: 'var(--accent-light)', border: '1px solid var(--accent-border)' }}>Showing: {activeScheduleTicker}<button type="button" onClick={() => setActiveScheduleTicker(null)} className="font-bold" aria-label="Clear ticker highlight">× Clear</button></span>}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <div className="inline-flex items-center gap-1 rounded-lg p-0.5" style={{ backgroundColor: 'var(--surface)', border: '1px solid var(--border)' }} role="group" aria-label="Group positions by">
                  <span className="px-1.5 text-[9px] font-semibold uppercase tracking-wider" style={{ color: 'var(--text-dim)' }}>Group by</span>
                  {([['expiration', 'Expiry'], ['underlying', 'Underlying'], ['none', 'None']] as const).map(([value, label]) => (
                    <button key={value} type="button" onClick={() => setGroupMode(value)} aria-pressed={groupMode === value} className="min-h-8 rounded-md px-2 py-1 text-[10px] font-semibold" style={{ backgroundColor: groupMode === value ? 'var(--accent-bg)' : 'transparent', color: groupMode === value ? 'var(--accent-light)' : 'var(--text-muted)' }}>{label}</button>
                  ))}
                </div>
                <DisplayToggle checked={showNominalYield} onChange={handleShowNominalYieldChange} label="Show Nominal Yield" />
                <DisplayToggle checked={showEntryDeltas} onChange={setShowEntryDeltas} label="Show Entry Deltas / IV" />
                <DisplayToggle checked={showOpenInterestVolume} onChange={setShowOpenInterestVolume} label="Show OI / Volume" />
                <DisplayToggle checked={showNotesErrors} onChange={setShowNotesErrors} label="Show Notes / Errors" />
                {scheduleGroups.length > 0 && <button onClick={toggleAllScheduleGroups} className="rounded-lg px-2 py-1.5 text-[11px] whitespace-nowrap" style={{ backgroundColor: 'var(--surface)', color: 'var(--text-muted)', border: '1px solid var(--border)' }}>
                  {allScheduleGroupsCollapsed ? 'Expand All' : 'Collapse All'}
                </button>}
              </div>
            </div>
            <div className="md:hidden space-y-2 mb-4">
              {expirationGroups.map(group => {
                const collapsed = collapsedExpiryGroups[group.expiration] === true;
                const captured = group.premiumCollected > 0 && group.totalGainLoss != null ? group.totalGainLoss / group.premiumCollected : null;
                return (
                  <section key={group.expiration} data-expiration={group.expiration} className={`portfolio-expiry-highlight scroll-mt-20 overflow-hidden rounded-lg ${highlightedScheduleGroupKey === group.expiration ? 'is-drill-highlight' : ''}`} style={{ border: `1px solid ${highlightedScheduleGroupKey === group.expiration ? 'var(--accent)' : 'var(--border)'}`, backgroundColor: highlightedScheduleGroupKey === group.expiration ? 'var(--accent-bg)' : undefined }}>
                    <button
                      onClick={() => toggleExpiryGroup(group.expiration)}
                      aria-expanded={!collapsed}
                      className="flex w-full items-start justify-between gap-2 px-2.5 py-2 text-left"
                      style={{ backgroundColor: 'var(--surface-alt)', color: 'var(--text)' }}
                    >
                      <span className="flex min-w-0 items-start gap-1.5">
                        {collapsed ? <ChevronRight className="mt-0.5 h-3.5 w-3.5 shrink-0" /> : <ChevronDown className="mt-0.5 h-3.5 w-3.5 shrink-0" />}
                        <span>
                          <span className="block text-xs font-semibold uppercase tracking-wide">{formatFullDate(group.expiration)}</span>
                          <span className="block text-[10px]" style={{ color: 'var(--text-muted)' }}>{formatDteValue(group.dte)} · {group.tradeCount} {group.tradeCount === 1 ? 'position' : 'positions'} · {group.contractCount} {group.contractCount === 1 ? 'contract' : 'contracts'}</span>
                        </span>
                      </span>
                      <span className="shrink-0 text-right font-mono text-[10px] tabular-nums">
                        <span className="block">Premium {formatCurrency(group.premiumCollected, 0)} · Risk {formatCurrency(group.grossRisk, 0)}</span>
                        <span className="block" style={{ color: pnlColor(group.totalGainLoss) }}>P&amp;L {formatCurrency(group.totalGainLoss, 0)} · {formatPctValue(captured)}</span>
                      </span>
                    </button>
                    {!collapsed && <div className="space-y-2 p-2" style={{ backgroundColor: 'var(--bg)' }}>
                    {group.trades.map(trade => (
                <div key={trade.id} data-trade-id={trade.id} data-trade-ticker={trade.ticker.trim().toUpperCase()} className={`portfolio-trade-highlight scroll-mt-20 rounded-lg p-3 ${highlightedTradeId === trade.id || highlightedScheduleGroupKey === trade.ticker.trim().toUpperCase() ? 'is-drill-highlight' : ''}`} style={{ backgroundColor: highlightedTradeId === trade.id || activeScheduleTicker === trade.ticker.trim().toUpperCase() ? 'var(--accent-bg)' : 'var(--surface)', border: `1px solid ${highlightedTradeId === trade.id ? 'var(--accent)' : 'var(--border)'}`, opacity: activeScheduleTicker && activeScheduleTicker !== trade.ticker.trim().toUpperCase() ? 0.72 : 1 }}>
                  {(() => {
                    const health = getPositionHealth(trade, markBasis);
                    return (
                      <div className="mb-2">
                        <span className="inline-flex items-center rounded px-1.5 py-0.5 text-[10px] font-semibold leading-none" title={health.title} style={{ color: health.color, backgroundColor: health.bg, border: `1px solid ${health.border}` }}>{health.label}</span>
                      </div>
                    );
                  })()}
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <div className="font-mono text-lg font-bold" style={{ color: 'var(--accent-light)' }}>{trade.ticker}</div>
                      <button onClick={() => openDrawer(trade)} className="font-mono text-sm underline-offset-2 hover:underline" style={{ color: 'var(--text)' }}>{formatCurrency(trade.strike)} Put</button>
                      <div className="text-xs" style={{ color: 'var(--text-muted)' }}>{expiryLabel(trade.expiration)} · {formatDteValue(calculateRemainingDte(trade))}</div>
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-2 mt-3 text-xs">
                    <Metric label="Premium" value={formatCurrency(calculatePremiumCollected(trade), 0)} color="var(--green)" />
                    <Metric label="Gross Risk" value={formatCurrency(calculateEquityAtRisk(trade), 0)} />
                    <Metric label="Current Mark" value={formatOptionPrice(calculateCurrentOptionMark(trade, markBasis))} />
                    <Metric label="Gain/Loss" value={formatCurrency(calculateTotalGainLoss(trade, markBasis), 0)} color={pnlColor(calculateTotalGainLoss(trade, markBasis))} />
                    <Metric label="% Captured" value={formatPctValue(calculatePercentCaptured(trade, markBasis))} color={pnlColor(calculatePercentCaptured(trade, markBasis))} />
                    <Metric label="Entry Delta" value={formatDelta(trade.entryDelta)} />
                    <Metric label="Current Delta" value={formatDelta(trade.latestMarketData?.delta)} color={pnlColor(trade.latestMarketData?.delta)} />
                    <Metric label="Entry IV" value={formatPercentPoints(trade.entryIv, 1)} />
                    <Metric label="Current IV" value={formatPercentPoints(trade.latestMarketData?.iv, 1)} />
                    <Metric label="Entry AY" value={formatPctValue(calculateOriginalAnnualizedYield(trade))} />
                    <Metric label="Current AY" value={formatPctValue(calculateCurrentAnnualizedYield(trade, markBasis))} />
                  </div>
                  {getRedeployBadges(trade, markBasis).length > 0 && (
                    <div className="flex flex-wrap gap-1 mt-3">
                      {getRedeployBadges(trade, markBasis).map(badge => (
                        <span key={badge} className="rounded px-1.5 py-0.5 text-[10px]" style={{ backgroundColor: 'var(--accent-bg)', color: 'var(--accent-light)', border: '1px solid var(--accent-border)' }}>{badge}</span>
                      ))}
                    </div>
                  )}
                  {trade.importedSnapshot && (
                    <p className="text-[11px] mt-2" style={{ color: 'var(--yellow)' }}>Entry date missing - using import date. Edit if needed.</p>
                  )}
                  {trade.notes && <p className="text-xs mt-3" style={{ color: 'var(--text-secondary)' }}>{trade.notes}</p>}
                  <div className="flex flex-wrap gap-2 mt-3">
                    <button onClick={() => editContractPosition(trade)} className="px-3 py-2 rounded-lg text-xs min-h-[40px]" style={{ backgroundColor: 'var(--surface-alt)', color: 'var(--text)', border: '1px solid var(--border)' }}>Edit</button>
                  </div>
                </div>
                    ))}
                    </div>}
                  </section>
                );
              })}
            </div>

            <div className="portfolio-schedule-surface hidden md:block rounded-lg overflow-hidden" style={{ backgroundColor: 'var(--surface)', border: '1px solid var(--border)' }}>
              <div onScroll={updateFinancialTableScroll} className="financial-table-scroll overflow-x-auto max-w-full overscroll-contain">
                <table className="financial-table min-w-max w-full text-[12px] leading-none">
                  <thead className="sticky top-0 z-10">
                    <tr style={{ backgroundColor: 'var(--surface-alt)', borderBottom: '1px solid var(--border)' }}>
                      {sortButton('ticker', 'Ticker', 'text-left')}
                      {sortButton('expiration', 'Expiry')}
                      {sortButton('entry', 'Entry')}
                      {sortButton('dte', 'DTE')}
                      {sortButton('health', 'Health', 'text-left')}
                      {sortButton('strike', 'Strike')}
                      {sortButton('contracts', 'Contracts')}
                      {sortButton('soldPrice', 'Sold Price')}
                      {sortButton('premium', 'Premium')}
                      {sortButton('grossRisk', 'Gross Risk', 'text-right', 'Strike × 100 × contracts.')}
                      {sortButton('currentMark', 'Current Mark')}
                      {sortButton('currentValue', 'Current Value')}
                      {sortButton('pnl', 'Gain/Loss')}
                      {sortButton('percentCaptured', '% Captured')}
                      {sortButton('delta', showEntryDeltas ? 'Entry / Current Delta' : 'Current Delta', 'text-right', showEntryDeltas ? 'Displays both values; sorting uses Current Delta.' : 'Current option-chain Delta; sorting uses Current Delta.', showEntryDeltas ? 'min-w-[112px]' : 'min-w-[76px]')}
                      {sortButton('breakeven', 'Breakeven')}
                      {sortButton('underlying', 'Underlying')}
                      {sortButton('distanceToStrike', 'Distance to Strike')}
                      {sortButton('iv', showEntryDeltas ? 'Entry / Current IV' : 'IV', 'text-right', showEntryDeltas ? 'Displays both Entry IV and current IV.' : 'Current option-chain IV.')}
                      {sortButton('entryVix', 'VIX @ Entry')}
                      {showOpenInterestVolume && sortButton('openInterest', 'OI / Volume', 'text-right', 'Sorts by Open Interest')}
                      {showNominalYield && sortButton('originalNy', 'Entry NY', 'text-right', 'Net sold price ÷ strike (Premium ÷ Gross Risk).')}
                      {sortButton('originalAy', 'Entry AY', 'text-right', 'Entry NY × 365 ÷ original DTE.')}
                      {showNominalYield && sortButton('currentNy', 'Current NY', 'text-right', 'Selected current mark ÷ strike (current liability ÷ Gross Risk).')}
                      {sortButton('currentAy', 'Current AY', 'text-right', 'Current NY × 365 ÷ remaining DTE.')}
                      {showNotesErrors && <th className="px-2 py-2 text-[11px] font-medium text-left min-w-[160px]" style={{ color: 'var(--text-muted)' }}>Notes / Errors</th>}
                      <th className="px-2 py-2 text-[11px] font-medium text-left" style={{ color: 'var(--text-muted)' }}>Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {desktopScheduleSections.map(section => {
                      const group = 'flat' in section ? null : section;
                      const groupKey = group ? scheduleGroupKey(group) : 'flat';
                      const collapsed = group ? activeCollapsedGroups[groupKey] === true : false;
                      const captured = group && group.premiumCollected > 0 && group.totalGainLoss != null ? group.totalGainLoss / group.premiumCollected : null;
                      const isHighlighted = group != null && highlightedScheduleGroupKey === groupKey;
                      return <Fragment key={groupKey}>
                        {group && <tr data-group-key={groupKey} data-expiration={'expiration' in group ? group.expiration : undefined} className={`portfolio-schedule-group-highlight scroll-mt-20 ${isHighlighted ? 'is-drill-highlight' : ''}`} style={{ backgroundColor: isHighlighted ? 'var(--accent-bg)' : 'var(--surface-alt)', borderTop: `1px solid ${isHighlighted ? 'var(--accent)' : 'var(--accent-border)'}`, borderBottom: '1px solid var(--border)', color: 'var(--text)' }}>
                          <td className="px-2 py-1.5 text-left font-semibold whitespace-nowrap">
                            <button onClick={() => toggleScheduleGroup(groupKey)} aria-expanded={!collapsed} className="inline-flex items-center gap-1 hover:opacity-80">
                              {collapsed ? <ChevronRight className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
                              <span className="uppercase tracking-wide">{scheduleGroupLabel(group)}</span>
                            </button>
                          </td>
                          <td className="px-2 py-1.5 text-right font-mono tabular-nums">{DASH}</td>
                          <td className="px-2 py-1.5 text-right font-mono tabular-nums">{DASH}</td>
                          <td className="px-2 py-1.5 text-right font-mono tabular-nums whitespace-nowrap">{scheduleGroupDte(group)}</td>
                          <td className="px-2 py-1.5 text-left whitespace-nowrap">{scheduleGroupMetadata(group)}</td>
                          <td className="px-2 py-1.5 text-right">{DASH}</td>
                          <td className="px-2 py-1.5 text-right font-mono tabular-nums font-semibold">{group.contractCount}</td>
                          <td className="px-2 py-1.5 text-right">{DASH}</td>
                          <td className="px-2 py-1.5 text-right font-mono tabular-nums font-semibold" style={{ color: 'var(--green)' }}>{formatCurrency(group.premiumCollected, 0)}</td>
                          <td className="px-2 py-1.5 text-right font-mono tabular-nums font-semibold">{formatCurrency(group.grossRisk, 0)}</td>
                          <td className="px-2 py-1.5 text-right">{DASH}</td>
                          <td className="px-2 py-1.5 text-right font-mono tabular-nums font-semibold">{formatCurrency(group.currentValue, 0)}</td>
                          <td className="px-2 py-1.5 text-right font-mono tabular-nums font-semibold" style={{ color: pnlColor(group.totalGainLoss) }}>{formatCurrency(group.totalGainLoss, 0)}</td>
                          <td className="px-2 py-1.5 text-right font-mono tabular-nums font-semibold" style={{ color: pnlColor(captured) }}>{formatPctValue(captured)}</td>
                          <td className="px-2 py-1.5 text-right font-mono tabular-nums font-semibold" style={{ color: pnlColor(group.weightedAverageDelta) }}>{formatDelta(group.weightedAverageDelta)}</td>
                          <td className="px-2 py-1.5 text-right">{DASH}</td>
                          <td className="px-2 py-1.5 text-right font-mono tabular-nums">{'underlyingPrice' in group ? formatCurrency(group.underlyingPrice) : DASH}</td>
                          <td className="px-2 py-1.5 text-right">{DASH}</td>
                          <td className="px-2 py-1.5 text-right">{DASH}</td>
                          <td className="px-2 py-1.5 text-right">{DASH}</td>
                          {showOpenInterestVolume && <td className="px-2 py-1.5 text-right">{DASH}</td>}
                          {showNominalYield && <td className="px-2 py-1.5 text-right font-mono tabular-nums font-semibold">{formatPctValue(group.originalNY)}</td>}
                          <td className="px-2 py-1.5 text-right font-mono tabular-nums font-semibold">{formatPctValue(group.originalAY)}</td>
                          {showNominalYield && <td className="px-2 py-1.5 text-right font-mono tabular-nums font-semibold">{formatPctValue(group.currentNY)}</td>}
                          <td className="px-2 py-1.5 text-right font-mono tabular-nums font-semibold">{formatPctValue(group.currentAY)}</td>
                          {showNotesErrors && <td className="px-2 py-1.5 text-left text-[10px]" style={{ color: 'var(--text-dim)' }}>{groupMode === 'expiration' ? 'Expiration' : 'Underlying'} subtotal</td>}
                          <td className="px-2 py-1.5 text-left">{DASH}</td>
                        </tr>}
                        {(!group || !collapsed) && section.trades.map((trade, index) => {
                      const totalGainLoss = calculateTotalGainLoss(trade, markBasis);
                      const currentValue = calculateCurrentPositionValue(trade, markBasis);
                      const currentMark = calculateCurrentOptionMark(trade, markBasis);
                      const delta = trade.latestMarketData?.delta ?? null;
                      const quoteFreshness = getPortfolioQuoteFreshness(trade);
                      const redeployBadges = getRedeployBadges(trade, markBasis);
                      const health = getPositionHealth(trade, markBasis);
                      return (
                        <tr key={trade.id} data-overlay-active={drawerSelection?.sourceRowKey === trade.id || undefined} data-trade-id={trade.id} data-trade-ticker={trade.ticker.trim().toUpperCase()} className={`portfolio-schedule-trade-highlight scroll-mt-20 ${highlightedTradeId === trade.id ? 'is-drill-highlight' : ''}`} style={{ borderBottom: '1px solid var(--border)', backgroundColor: highlightedTradeId === trade.id || activeScheduleTicker === trade.ticker.trim().toUpperCase() ? 'var(--accent-bg)' : index % 2 ? 'var(--row-alt)' : 'transparent', boxShadow: highlightedTradeId === trade.id ? 'inset 3px 0 var(--accent)' : undefined, opacity: activeScheduleTicker && activeScheduleTicker !== trade.ticker.trim().toUpperCase() ? 0.72 : 1 }}>
                          <td className="px-2 py-1 text-left font-mono font-bold whitespace-nowrap">
                            <Link to={buildOptionsPath(trade.ticker, trade.expiration)} state={optionsNavigationState} onClick={event => navigateToPortfolioOptions(event, isPortfolioContractPosition(trade) ? trade.lots[0] : trade)} className="underline-offset-2 hover:underline" style={{ color: 'var(--accent-light)' }}>{trade.ticker}</Link>
                          </td>
                          <td className="px-2 py-1 text-right font-mono tabular-nums whitespace-nowrap">{expiryLabel(trade.expiration)}</td>
                          <td className="px-2 py-1 text-right font-mono tabular-nums whitespace-nowrap">{isPortfolioContractPosition(trade) ? formatPositionEntryDate(trade) : formatHistoryDate(trade.soldDate)}</td>
                          <td className="px-2 py-1 text-right font-mono tabular-nums whitespace-nowrap">
                            <HoverTooltip content={<DteTooltipContent trade={trade} />} ariaLabel={`${trade.ticker} position timing details`}>
                              {formatDteValue(calculateRemainingDte(trade))}
                            </HoverTooltip>
                          </td>
                          <td className="px-2 py-1 text-left whitespace-nowrap">
                            <span className="inline-flex items-center rounded px-1.5 py-0.5 text-[10px] font-semibold leading-none" title={health.title} style={{ color: health.color, backgroundColor: health.bg, border: `1px solid ${health.border}` }}>{health.label}</span>
                          </td>
                          <td className="px-2 py-1 text-right font-mono tabular-nums whitespace-nowrap">
                            <button onClick={() => openDrawer(trade)} className="underline-offset-2 hover:underline">{formatCurrency(trade.strike)}</button>
                          </td>
                          <td className="px-2 py-1 text-right font-mono tabular-nums">{trade.contracts}</td>
                          <td className="px-2 py-1 text-right font-mono tabular-nums">{formatOptionPrice(trade.soldPrice)}</td>
                          <td className="px-2 py-1 text-right font-mono tabular-nums">{formatCurrency(calculatePremiumCollected(trade), 0)}</td>
                          <td className="px-2 py-1 text-right font-mono tabular-nums">{formatCurrency(calculateEquityAtRisk(trade), 0)}</td>
                          <td className="px-2 py-1 text-right font-mono tabular-nums">
                            <HoverTooltip content={<CurrentMarkTooltipContent trade={trade} markBasis={markBasis} />} ariaLabel={`${trade.ticker} current mark details`}>
                              {formatOptionPrice(currentMark)}
                            </HoverTooltip>
                          </td>
                          <td className="px-2 py-1 text-right font-mono tabular-nums">{formatCurrency(currentValue, 0)}</td>
                          <td className="px-2 py-1 text-right font-mono tabular-nums" style={{ color: pnlColor(totalGainLoss) }}>{formatCurrency(totalGainLoss, 0)}</td>
                          <td className="px-2 py-1 text-right font-mono tabular-nums" style={{ color: pnlColor(calculatePercentCaptured(trade, markBasis)) }}>{formatPctValue(calculatePercentCaptured(trade, markBasis))}</td>
                          <td className={`portfolio-paired-metric-cell px-2 py-1 text-right font-mono tabular-nums whitespace-nowrap ${showEntryDeltas ? 'min-w-[112px]' : 'min-w-[76px]'}`} title={quoteFreshness.reason}>
                            {showEntryDeltas && <span className="portfolio-paired-metric__line"><span className="portfolio-paired-metric__label">Entry</span> {isValidEntryDelta(trade.entryDelta) ? <HoverTooltip content={<EntryDeltaTooltipContent trade={trade} />} ariaLabel={`${trade.ticker} Entry Delta details`}>{formatDelta(trade.entryDelta)}</HoverTooltip> : DASH}</span>}
                            <span className="portfolio-paired-metric__line">{showEntryDeltas && <span className="portfolio-paired-metric__label">Current</span>} <span className="font-semibold" style={{ color: pnlColor(delta) }}>{formatDelta(delta)}</span></span>
                          </td>
                          <td className="px-2 py-1 text-right font-mono tabular-nums">{formatCurrency(calculateBreakeven(trade))}</td>
                          <td className="px-2 py-1 text-right font-mono tabular-nums">{formatCurrency(trade.latestMarketData?.underlyingPrice)}</td>
                          <td className="px-2 py-1 text-right font-mono tabular-nums" style={{ color: percentColor(calculateDistanceToStrike(trade)) }}>{formatPctValue(calculateDistanceToStrike(trade))}</td>
                          <td className="portfolio-paired-metric-cell px-2 py-1 text-right font-mono tabular-nums whitespace-nowrap">
                            {showEntryDeltas && <span className="portfolio-paired-metric__line"><span className="portfolio-paired-metric__label">Entry</span> {isValidEntryIv(trade.entryIv) ? <HoverTooltip content={<EntryIvTooltipContent trade={trade} />} ariaLabel={`${trade.ticker} Entry IV details`}>{formatPercentPoints(trade.entryIv, 1)}</HoverTooltip> : DASH}</span>}
                            <span className="portfolio-paired-metric__line">{showEntryDeltas && <span className="portfolio-paired-metric__label">Current</span>} {formatPercentPoints(trade.latestMarketData?.iv, 1)}</span>
                          </td>
                          <td className="px-2 py-1 text-right font-mono tabular-nums whitespace-nowrap">
                            {isFiniteNumber(trade.entryVixClose) ? <HoverTooltip content={<VixEntryTooltipContent trade={trade} />} ariaLabel={`${trade.ticker} VIX at entry details`}>{trade.entryVixClose.toFixed(2)}</HoverTooltip> : DASH}
                          </td>
                          {showOpenInterestVolume && <td className="px-2 py-1 text-right font-mono tabular-nums whitespace-nowrap">{isFiniteNumber(trade.latestMarketData?.openInterest) || isFiniteNumber(trade.latestMarketData?.volume) ? `${trade.latestMarketData?.openInterest ?? DASH} / ${trade.latestMarketData?.volume ?? DASH}` : DASH}</td>}
                          {showNominalYield && <td className="px-2 py-1 text-right font-mono tabular-nums">{formatPctValue(calculateOriginalNominalYield(trade))}</td>}
                          <td className="px-2 py-1 text-right font-mono tabular-nums">{formatPctValue(calculateOriginalAnnualizedYield(trade))}</td>
                          {showNominalYield && <td className="px-2 py-1 text-right font-mono tabular-nums">{formatPctValue(calculateCurrentNominalYield(trade, markBasis))}</td>}
                          <td className="px-2 py-1 text-right font-mono tabular-nums">{formatPctValue(calculateCurrentAnnualizedYield(trade, markBasis))}</td>
                          {showNotesErrors && <td className="px-2 py-1 text-left w-[240px] max-w-[240px]" style={{ color: trade.notes ? 'var(--text-secondary)' : 'var(--text-dim)' }}>
                            <div className="flex items-center gap-1 min-w-0 h-5 overflow-hidden whitespace-nowrap">
                              {redeployBadges.length > 0 && (
                                <>
                                  <span className="shrink-0 rounded px-1 py-0.5 text-[9px] leading-none whitespace-nowrap" title={redeployBadges.join(', ')} style={{ backgroundColor: 'var(--accent-bg)', color: 'var(--accent-light)', border: '1px solid var(--accent-border)' }}>{redeployBadges[0]}</span>
                                  {redeployBadges.length > 1 && (
                                    <span className="shrink-0 rounded px-1 py-0.5 text-[9px] leading-none whitespace-nowrap" title={redeployBadges.slice(1).join(', ')} style={{ backgroundColor: 'var(--surface-alt)', color: 'var(--text-muted)', border: '1px solid var(--border)' }}>+{redeployBadges.length - 1}</span>
                                  )}
                                </>
                              )}
                              <span className="truncate min-w-0" title={`${trade.importedSnapshot ? 'Entry date missing - import date used. ' : ''}${trade.notes || DASH}`}>
                                {trade.importedSnapshot ? 'Entry date missing - import date used. ' : ''}{trade.notes || DASH}
                              </span>
                            </div>
                          </td>}
                          <td className="px-2 py-1 whitespace-nowrap">
                            <div className="flex items-center gap-1">
                              <button onClick={() => editContractPosition(trade)} className="p-1.5 rounded" aria-label={`Edit ${trade.ticker} trade`} title={isPortfolioContractPosition(trade) && trade.lotCount > 1 ? 'Edit entries' : 'Edit'} style={{ color: 'var(--text-muted)' }}><Edit2 className="w-3.5 h-3.5" /></button>
                              {(!isPortfolioContractPosition(trade) || trade.lotCount === 1) && <button onClick={() => requestDeleteTrade(isPortfolioContractPosition(trade) ? trade.lots[0].id : trade.id)} className="p-1.5 rounded" aria-label={`Delete ${trade.ticker} trade`} title="Delete" style={{ color: 'var(--red)' }}><Trash2 className="w-3.5 h-3.5" /></button>}
                            </div>
                          </td>
                        </tr>
                      );
                        })}
                      </Fragment>;
                    })}
                    <tr style={{ backgroundColor: 'var(--surface-alt)', borderTop: '2px solid var(--accent-border)', color: 'var(--text)' }}>
                      <td className="px-2 py-2 text-left font-bold uppercase tracking-wider whitespace-nowrap">Totals</td>
                      <td className="px-2 py-2 text-right font-mono tabular-nums">{DASH}</td>
                      <td className="px-2 py-2 text-right font-mono tabular-nums">{DASH}</td>
                      <td className="px-2 py-2 text-right font-mono tabular-nums">{isFiniteNumber(scheduleTotals.dte) ? `${Math.round(scheduleTotals.dte)} DTE` : DASH}</td>
                      <td className="px-2 py-2 text-left font-mono tabular-nums">{DASH}</td>
                      <td className="px-2 py-2 text-right font-mono tabular-nums">{DASH}</td>
                      <td className="px-2 py-2 text-right font-mono tabular-nums">{DASH}</td>
                      <td className="px-2 py-2 text-right font-mono tabular-nums">{DASH}</td>
                      <td className="px-2 py-2 text-right font-mono tabular-nums font-semibold" style={{ color: 'var(--green)' }}>{formatCurrency(scheduleTotals.premium, 0)}</td>
                      <td className="px-2 py-2 text-right font-mono tabular-nums font-semibold">{formatCurrency(scheduleTotals.grossRisk, 0)}</td>
                      <td className="px-2 py-2 text-right font-mono tabular-nums">{DASH}</td>
                      <td className="px-2 py-2 text-right font-mono tabular-nums font-semibold">{formatCurrency(scheduleTotals.currentValue, 0)}</td>
                      <td className="px-2 py-2 text-right font-mono tabular-nums font-semibold" style={{ color: pnlColor(scheduleTotals.totalGainLoss) }}>{formatCurrency(scheduleTotals.totalGainLoss, 0)}</td>
                      <td className="px-2 py-2 text-right font-mono tabular-nums font-semibold" style={{ color: pnlColor(scheduleTotals.percentCaptured) }}>{formatPctValue(scheduleTotals.percentCaptured)}</td>
                      <td className="px-2 py-2 text-right font-mono tabular-nums font-semibold" style={{ color: pnlColor(scheduleTotals.weightedAverageDelta) }}>{formatDelta(scheduleTotals.weightedAverageDelta)}</td>
                      <td className="px-2 py-2 text-right font-mono tabular-nums">{DASH}</td>
                      <td className="px-2 py-2 text-right font-mono tabular-nums">{DASH}</td>
                      <td className="px-2 py-2 text-right font-mono tabular-nums">{DASH}</td>
                      <td className="px-2 py-2 text-right font-mono tabular-nums">{DASH}</td>
                      <td className="px-2 py-2 text-right font-mono tabular-nums">{DASH}</td>
                      {showOpenInterestVolume && <td className="px-2 py-2 text-right font-mono tabular-nums">{DASH}</td>}
                      {showNominalYield && <td className="px-2 py-2 text-right font-mono tabular-nums font-semibold">{formatPctValue(scheduleTotals.originalNominalYield)}</td>}
                      <td className="px-2 py-2 text-right font-mono tabular-nums font-semibold">{formatPctValue(scheduleTotals.originalAnnualizedYield)}</td>
                      {showNominalYield && <td className="px-2 py-2 text-right font-mono tabular-nums font-semibold">{formatPctValue(scheduleTotals.currentNominalYield)}</td>}
                      <td className="px-2 py-2 text-right font-mono tabular-nums font-semibold">{formatPctValue(scheduleTotals.currentAnnualizedYield)}</td>
                      {showNotesErrors && <td className="px-2 py-2 text-left text-[10px]" style={{ color: 'var(--text-dim)' }}>Portfolio yield totals are Gross-Risk-weighted averages of valid position yields.</td>}
                      <td className="px-2 py-2 text-left">{DASH}</td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </div>

            <div className="mt-3 text-[10px]" style={{ color: 'var(--text-dim)' }}>
              Resolved entries: {summary.totalClosedTrades} · Current mark-dependent metrics use {markBasis.toUpperCase()}, with exact Last fallback where needed, and show {DASH} when neither price is available.
            </div>

            {allArchivedTrades.length > 0 && <ArchiveHistorySection
              metricsMode={historyMetricsMode}
              onMetricsModeChange={setHistoryMetricsChoice}
              rollingTrades={scopedHistoryTrades}
              trades={scopedArchivedTrades}
              onlyShowEtfs={onlyShowEtfs}
              onOnlyShowEtfsChange={setOnlyShowEtfs}
              excludedUnknownTickers={historyInstrumentScope.excludedUnknownTickers}
              resolvingIds={resolvingArchiveIds}
              onRetryResolve={handleRetryResolve}
              onManualExpirationClose={handleManualExpirationClose}
              onRequestWorthlessConfirmation={setWorthlessConfirmationTrade}
              onManageAssignment={setAssignmentManagerTrade}
              onEdit={editContractPosition}
              onDelete={requestDeleteTrade}
              optionsNavigationState={optionsNavigationState}
              onOptionsNavigate={navigateToPortfolioOptions}
              outcomeFilter={historyOutcomeFilter}
              onOutcomeFilterChange={setHistoryOutcomeFilter}
              historyGroupMode={historyGroupMode}
              onHistoryGroupModeChange={setHistoryGroupMode}
              collapsedHistoryGroups={collapsedHistoryGroups}
              onCollapsedHistoryGroupsChange={setCollapsedHistoryGroups}
              historySortField={historySortField}
              onHistorySortFieldChange={setHistorySortField}
              historySortDir={historySortDir}
              onHistorySortDirChange={setHistorySortDir}
              historicalMetric={historicalMetric}
              onHistoricalMetricChange={setHistoricalMetric}
              historicalWindowMonths={historicalWindowMonths}
              onHistoricalWindowMonthsChange={setHistoricalWindowMonths}
            />}

          </>
        )}

        <footer className="mt-8 pb-6 text-center">
          <p className="text-xs" style={{ color: 'var(--text-dim)' }}>Portfolio durable data is cloud-backed when signed in. Not financial advice.</p>
        </footer>
      </div>

      {(showAddModal || editingTrade) && (
        <TradeModal
          trade={editingTrade}
          seed={addPositionSeed}
          onClose={() => {
            setShowAddModal(false);
            setEditingTrade(null);
            setAddPositionSeed(null);
          }}
          onSave={handleSaveTrade} onAssign={lot => { setEditingTrade(null); setAssignmentManagerTrade(lot); }}
          onDelete={requestDeleteTrade}
        />
      )}
      {editingPosition && <ContractPositionEditor position={editingPosition} onClose={() => setEditingPosition(null)} onEditLot={editPositionLot} onAddToPosition={addToContractPosition} />}
      {assignmentManagerTrade && <PortfolioAssignmentManager trade={assignmentManagerTrade} onClose={() => setAssignmentManagerTrade(null)} onSave={(contracts, assignment) => handleSaveAssignment(assignmentManagerTrade, contracts, assignment)} />}

      {drawerSelection && (
        <ErrorBoundary title="Option drawer unavailable" message="The option detail drawer could not render. Close it and try again.">
          <Suspense fallback={null}>
            <OptionDetailDrawer
              option={drawerSelection.option}
              ticker={drawerSelection.ticker}
              expirationLabel={drawerSelection.expirationLabel}
              dte={drawerSelection.dte}
              underlyingPrice={drawerSelection.underlyingPrice}
              onClose={() => setDrawerSelection(null)}
            />
          </Suspense>
        </ErrorBoundary>
      )}

      {showDataBackup && (
        <Suspense fallback={<div className="fixed inset-0 z-[100] flex items-center justify-center p-4" style={{ backgroundColor: 'rgba(0,0,0,0.72)' }}><div className="rounded-lg border px-4 py-3 text-sm" style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)', color: 'var(--text)' }}>Loading backup tools...</div></div>}>
          <DataBackupModal onClose={() => setShowDataBackup(false)} onImported={handleBackupImported} />
        </Suspense>
      )}
      {showMaintenance && (
        <Suspense fallback={null}>
          <PortfolioMaintenanceModal assessment={maintenanceAssessment} busy={maintenanceBusy} message={maintenanceMessage} onResolveLifecycle={() => { void handleResolveLifecycleMaintenance(); }} onResolveEntryVix={() => { void handleResolveEntryVixMaintenance(); }} onRecoverEntrySnapshots={handleRecoverStoredEntrySnapshots} onClose={() => setShowMaintenance(false)} />
        </Suspense>
      )}
      {showHistoricalExcelImport && (
        <Suspense fallback={<div className="fixed inset-0 z-[110] flex items-center justify-center p-4" style={{ backgroundColor: 'rgba(0,0,0,0.72)' }}><div className="rounded-lg border px-4 py-3 text-sm" style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)', color: 'var(--text)' }}>Loading historical import tools...</div></div>}>
          <PortfolioHistoricalExcelImportModal trades={trades} markBasis={markBasis} onClose={() => setShowHistoricalExcelImport(false)} onImported={handleHistoricalExcelImported} />
        </Suspense>
      )}
      {worthlessConfirmationTrade && (
        <MobileBottomSheet
          title="Confirm expired worthless?"
          description={`${worthlessConfirmationTrade.ticker} ${formatCurrency(worthlessConfirmationTrade.strike)} put · ${formatFullDate(worthlessConfirmationTrade.expiration)}`}
          onClose={() => setWorthlessConfirmationTrade(null)}
          footer={<div className="grid grid-cols-2 gap-2"><button type="button" onClick={() => setWorthlessConfirmationTrade(null)} className="mobile-sheet-action secondary">Cancel</button><button type="button" onClick={() => handleConfirmExpiredWorthless(worthlessConfirmationTrade)} className="mobile-sheet-action primary">Confirm Expired Worthless</button></div>}
        >
          <p className="text-sm leading-6" style={{ color: 'var(--text-muted)' }}>Confirm this put expired worthless? Put Scanner will record final option value as $0 and keep Price @ Exp. unavailable.</p>
        </MobileBottomSheet>
      )}
      {deleteConfirmationTrade && <DeleteTradeConfirmation trade={deleteConfirmationTrade} onCancel={() => setDeleteConfirmationTrade(null)} onConfirm={confirmDeleteTrade} />}
    </div>
  );
}

function Metric({ label, value, color, detail }: { label: string; value: string; color?: string; detail?: string }) {
  return (
    <div title={detail}>
      <div className="text-[10px] uppercase tracking-wider" style={{ color: 'var(--text-dim)' }}>{label}</div>
      <div className="font-mono tabular-nums" style={{ color: color ?? 'var(--text)' }}>{value}</div>
    </div>
  );
}

const HISTORY_FILTERS: Array<{ value: HistoryOutcome; label: string }> = [
  { value: 'all', label: 'All' }, { value: 'expired_worthless', label: 'Expired Worthless' },
  { value: 'closed', label: 'Closed' }, { value: 'expired_itm', label: 'Expired ITM' }, { value: 'assigned', label: 'Assigned' },
];

const HISTORY_GROUP_OPTIONS: Array<{ value: HistoryGroupMode; label: string }> = [
  { value: 'year', label: 'Year' },
  { value: 'expiration', label: 'Expiry' },
  { value: 'underlying', label: 'Underlying' },
  { value: 'none', label: 'None' },
];

const HISTORY_STRATEGY_LABELS = {
  realizedPnl: 'Total P&L', realizedIrr: 'Strategy AY', percentCaptured: 'P&L / Premium',
};

function strategyCoverage(metrics: Pick<StrategyPerformance, 'pnlCount' | 'lotCount' | 'staleAsOf'>) {
  const notes = [];
  if (metrics.pnlCount < metrics.lotCount) notes.push(`${metrics.pnlCount}/${metrics.lotCount} lots valued`);
  if (metrics.staleAsOf) notes.push(`stale as of ${formatHistoryDate(metrics.staleAsOf)}`);
  return notes.length ? ` · ${notes.join(' · ')}` : '';
}

function performanceForRow(trade: PortfolioTrade, strategy?: StrategyPerformance) {
  if (strategy) return strategy;
  return {
    pnl: getArchivedRealizedPnl(trade), ay: historyRealizedIrr(trade),
    pnlOverPremium: historyPercentCaptured(trade), daysHeld: historyDaysHeld(trade),
  };
}

function RealizedHistoryChart({ trades, preparedStrategy }: {
  trades: PortfolioTrade[];
  preparedStrategy: ReturnType<typeof prepareAssignedShareStrategy> | null;
}) {
  const [metric, setMetric] = useState<RealizedHistoryMetric>('realizedPnl');
  const [period, setPeriod] = useState<RealizedPnlPeriod>('month');
  const shareMetrics = preparedStrategy != null;
  const buckets = useMemo(() => preparedStrategy
    ? buildAssignedShareStrategyCohorts(trades, period, preparedStrategy).map(bucket => ({
      ...bucket, capture: bucket.pnlOverPremium, coverage: strategyCoverage(bucket),
    }))
    : buildExpirationPeriodRealizedPnl(trades, period).map(bucket => ({
      ...bucket, pnl: bucket.realizedPnl, capture: bucket.captured, coverage: '',
    })), [period, preparedStrategy, trades]);
  const hasBuckets = buckets.length > 0;
  const plotRef = useRef<HTMLDivElement>(null);
  const [plotWidth, setPlotWidth] = useState(0);
  useEffect(() => {
    const element = plotRef.current;
    if (!element) return undefined;
    const update = () => setPlotWidth(element.getBoundingClientRect().width);
    update();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, [hasBuckets]);
  if (buckets.length === 0) return null;
  const availableWidth = plotWidth || 640;
  const minimumSlotWidth = 62;
  const plotInset = 32;
  const contentWidth = Math.max(availableWidth, buckets.length * minimumSlotWidth + plotInset * 2);
  const scrolls = contentWidth > availableWidth + 1;
  const slotWidth = (contentWidth - plotInset * 2) / buckets.length;
  const barWidth = Math.min(58, Math.max(5, slotWidth * 0.62));
  const labelFontSize = 10;
  const metricValues = buckets.map(bucket => metric === 'realizedPnl' ? bucket.pnl : bucket.capture);
  const scale = buildRealizedHistoryChartScale(metricValues);
  const range = scale.max - scale.min || 1;
  const zeroTop = scale.zeroRatio * 100;
  const pnlLabel = shareMetrics ? 'Total P&L' : 'Realized P&L';
  const ratioLabel = shareMetrics ? 'P&L / Premium' : 'Blended Capture';
  const metricLabel = metric === 'realizedPnl' ? pnlLabel : ratioLabel;
  const periodLabel = period === 'month' ? 'Month' : period === 'quarter' ? 'Quarter' : 'Year';
  const chartTitle = shareMetrics ? `${metricLabel} by Investment Cohort` : `${metricLabel} by Expiration ${periodLabel}`;
  return (
    <section className="portfolio-realized-pnl-chart mb-2 min-w-0 rounded-lg p-3" style={{ backgroundColor: 'var(--surface)', border: '1px solid var(--border)' }}>
      <div className="portfolio-realized-pnl-chart__header"><div><h3>{chartTitle}</h3>{shareMetrics && <p className="portfolio-cohort-note">Options by expiration · Shares by assignment · Values include subsequent sales and marks.</p>}</div><div className="portfolio-realized-pnl-chart__controls"><label><span>Metric</span><select aria-label={shareMetrics ? 'Investment cohort metric' : 'Realized history metric'} value={metric} onChange={event => setMetric(event.target.value as RealizedHistoryMetric)}><option value="realizedPnl">{pnlLabel}</option><option value="blendedCapture">{ratioLabel}</option></select></label><label><span>Period</span><select aria-label={`${metricLabel} period`} value={period} onChange={event => setPeriod(event.target.value as RealizedPnlPeriod)}><option value="month">Month</option><option value="quarter">Quarter</option><option value="year">Year</option></select></label></div></div>
      <div ref={plotRef} className={`portfolio-realized-pnl-chart__plot ${scrolls ? 'is-scrollable' : ''}`} data-bucket-count={buckets.length} data-scroll-mode={scrolls ? 'contained' : 'fit'} data-chart-metric={metric}>
        <div className="portfolio-realized-pnl-chart__canvas" style={{ width: `${contentWidth}px`, gridTemplateColumns: `repeat(${buckets.length}, minmax(0, 1fr))` }}>
          <div className="portfolio-realized-pnl-chart__baseline" style={{ top: `${zeroTop}%`, left: `${plotInset}px`, right: `${plotInset}px` }} aria-hidden="true" />
          {buckets.map((bucket, index) => {
            const value = metricValues[index];
            const valueTop = value == null ? null : (scale.max - value) / range * 100;
            const top = valueTop == null ? null : Math.min(valueTop, zeroTop);
            const height = valueTop == null ? 0 : Math.max(1.5, Math.abs(valueTop - zeroTop));
            const valueLabel = formatRealizedHistoryValueLabel(value, metric);
            const nearZero = value != null && Math.abs(value) <= range * 0.02;
            const positive = value != null && value >= 0;
            const valueLabelTop = top == null ? undefined : nearZero
              ? `calc(${zeroTop}% - 14px)`
              : positive ? `calc(${top}% - 14px)` : `calc(${top + height}% + 3px)`;
            const valueClass = positive ? 'portfolio-realized-pnl-chart__value--positive' : 'portfolio-realized-pnl-chart__value--negative';
            const description = [
              bucket.label, bucket.periodKey === 'unknown' ? 'Assignment date unknown' : `${bucket.startDate} to ${bucket.endDate}`,
              `${bucket.tradeCount} entries`, `Premium ${formatCurrency(bucket.premium)}`,
              `${pnlLabel} ${formatCurrency(bucket.pnl)}${bucket.coverage}`, `${ratioLabel} ${formatPctValue(bucket.capture)}`,
            ].join(' · ');
            return <div key={bucket.periodKey} className="portfolio-realized-pnl-chart__slot" title={description} tabIndex={0} role="img" aria-label={description}>
              {shareMetrics && value == null && <span className="portfolio-realized-pnl-chart__value" style={{ top: `calc(${zeroTop}% - 14px)` }}>N/A</span>}
              {value != null && value !== 0 && top != null && <div className={`portfolio-realized-pnl-chart__bar ${value > 0 ? 'is-positive' : 'is-negative'}`} style={{ top: `${top}%`, height: `${height}%`, width: `${barWidth}px` }} />}
              {valueLabel && valueLabelTop && <span data-chart-pnl-label data-chart-value-label className={`portfolio-realized-pnl-chart__value ${valueClass}`} style={{ top: valueLabelTop, fontSize: uiTextCssPx(labelFontSize) }}>{valueLabel}</span>}
              <span data-chart-period-label className="portfolio-realized-pnl-chart__month" style={{ fontSize: uiTextCssPx(labelFontSize) }}>{bucket.label}</span>
            </div>;
          })}
        </div>
      </div>
    </section>
  );
}

function MobileHistoryTradeRow({
  trade,
  strategy,
  resolving,
  onRetryResolve,
  onManualExpirationClose,
  onRequestWorthlessConfirmation,
  onManageAssignment,
  onEdit,
  onDelete,
  optionsNavigationState,
  onOptionsNavigate,
}: {
  trade: PortfolioTrade;
  strategy?: StrategyPerformance;
  resolving: boolean;
  onRetryResolve: (trade: PortfolioTrade) => void;
  onManualExpirationClose: (trade: PortfolioTrade) => void;
  onRequestWorthlessConfirmation: (trade: PortfolioTrade) => void;
  onManageAssignment: (trade: PortfolioTrade) => void;
  onEdit: (trade: PortfolioTrade) => void;
  onDelete: (id: string) => void;
  optionsNavigationState?: unknown;
  onOptionsNavigate?: PortfolioOptionsLinkClick;
}) {
  const [expanded, setExpanded] = useState(false);
  const position = isPortfolioContractPosition(trade) ? trade : null;
  const multiLot = (position?.lotCount ?? 1) > 1;
  const lifecycleTrade = position?.lots[0] ?? trade;
  const pending = !multiLot && lifecycleTrade.status === 'expired_price_pending';
  const canEnterExpirationPrice = pending;
  const canCorrectExpirationClose = !multiLot && lifecycleTrade.status === 'expired' && !pending;
  const canConfirmWorthless = !multiLot && isManualWorthlessConfirmationEligible(lifecycleTrade);
  const canManageAssignment = !multiLot && (lifecycleTrade.status === 'assigned' || lifecycleTrade.resolutionType === 'expired_itm' || pending);
  const hasAssignment = (position?.lots ?? [trade]).some(lot => lot.status === 'assigned');
  const assignmentEconomics = !multiLot ? deriveAssignedLotEconomics(lifecycleTrade, { today: todayIso() }) : null;
  const performance = performanceForRow(trade, strategy);
  return (
    <article className="portfolio-history-mobile-row" data-expanded={expanded ? 'true' : 'false'}>
      <button type="button" className="portfolio-history-mobile-row__summary" aria-expanded={expanded} onClick={() => setExpanded(value => !value)}>
        <span className="portfolio-history-mobile-row__identity"><span className="portfolio-history-group-chevron" aria-hidden="true">{expanded ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}</span><strong className="font-mono">{trade.ticker}</strong><span>Exp. {formatHistoryDate(trade.expiration)}</span><span className="font-mono">{formatCurrency(trade.strike)}</span></span>
        <span className="portfolio-history-mobile-row__primary">
          <span><small>{strategy ? 'Total P&L' : 'Realized P&L'}</small><b className="font-mono" style={{ color: pnlColor(performance.pnl) }}>{formatCurrency(performance.pnl)}</b></span>
          <span><small>{strategy ? 'Strategy AY' : 'Realized AY'}</small><b className="font-mono" style={{ color: pnlColor(performance.ay) }}>{formatPctValue(performance.ay)}</b></span>
        </span>{strategy && strategyCoverage(strategy) && <small className="portfolio-performance-note">{strategyCoverage(strategy).slice(3)}</small>}
      </button>
      {expanded && <div className="portfolio-history-mobile-row__details motion-disclosure">
        <div className="portfolio-history-mobile-row__meta">Entry {position ? formatPositionEntryDate(position) : formatHistoryDate(trade.soldDate)} · {formatDays(performance.daysHeld)} held · {getArchiveOutcomeLabel(trade)}</div>
        <div className="flex flex-wrap items-center gap-2">
          {canManageAssignment && <button type="button" onClick={() => onManageAssignment(lifecycleTrade)} className="tap-target rounded-md px-2 text-[11px]" style={{ backgroundColor: 'var(--accent-bg)', color: 'var(--accent-light)', border: '1px solid var(--accent-border)' }}>{lifecycleTrade.assignment ? 'Manage shares' : 'Confirm assignment'}</button>}
          {multiLot && hasAssignment && <button type="button" onClick={() => onEdit(trade)} className="tap-target rounded-md px-2 text-[11px]" style={{ backgroundColor: 'var(--accent-bg)', color: 'var(--accent-light)' }}>Manage entries</button>}
          <Link to={buildOptionsPath(trade.ticker, trade.expiration)} state={optionsNavigationState ?? PORTFOLIO_DEFAULT_OPTIONS_STATE} onClick={event => onOptionsNavigate?.(event, lifecycleTrade)} className="inline-block text-[11px] font-semibold underline-offset-2 hover:underline" style={{ color: 'var(--accent-light)' }}>Open Options</Link>
        </div>
        <div className="portfolio-history-mobile-row__metrics">
          <Metric label="Sold Price" value={formatHistoricalOptionPrice(trade.soldPrice)} />
          <Metric label="Gross Risk" value={formatCurrency(historyGrossRisk(trade), 0)} />
          <Metric label="Premium" value={formatCurrency(getArchivedPremium(trade))} color="var(--green)" />
          <Metric label={strategy ? "P&L / Premium" : "Captured"} value={formatPctValue(performance.pnlOverPremium)} color={pnlColor(performance.pnlOverPremium)} />
          <Metric label="NY" value={formatPctValue(historyEntryNominalYield(trade))} />
          <Metric label="VIX @ Entry" value={isFiniteNumber(historyEntryVix(trade)) ? historyEntryVix(trade)!.toFixed(2) : DASH} />
          <Metric label="Entry IV" value={formatPercentPoints(historyEntryIv(trade), 1)} />
          <Metric label="Underlying @ Resolution" value={formatCurrency(historyPriceAtExpiration(trade))} detail="Underlying price at expiration for expired lots, or at the historical contract close for manually closed lots." />
          <Metric label="Entry Delta" value={formatDelta(trade.entryDelta)} />
          {assignmentEconomics && <><Metric label="Shares remaining" value={String(assignmentEconomics.derivedRemainingShares)} /><Metric label="Option days held" value={formatDays(historyDaysHeld(lifecycleTrade))} /></>}
        </div>
        {trade.resolutionWarning && <p className="mt-2 text-[10px]" style={{ color: 'var(--yellow)' }}>{trade.resolutionWarning}</p>}
        <div className="portfolio-history-mobile-row__actions">
          {pending && <button type="button" onClick={() => onRetryResolve(lifecycleTrade)} disabled={resolving} className="tap-target rounded-md px-2 text-[11px] disabled:opacity-50" style={{ backgroundColor: 'var(--surface-alt)', color: 'var(--text)', border: '1px solid var(--border)' }}>{resolving ? 'Resolving...' : 'Retry Resolve'}</button>}
          {canConfirmWorthless && <button type="button" onClick={() => onRequestWorthlessConfirmation(lifecycleTrade)} className="tap-target rounded-md px-2 text-[11px]" style={{ backgroundColor: 'var(--surface-alt)', color: 'var(--text)', border: '1px solid var(--border)' }}>Confirm Worthless</button>}
          {canEnterExpirationPrice && <button type="button" onClick={() => onManualExpirationClose(lifecycleTrade)} className="tap-target rounded-md px-2 text-[11px]" style={{ backgroundColor: 'var(--surface-alt)', color: 'var(--text)', border: '1px solid var(--border)' }}>Enter Exp. Price</button>}
          {canCorrectExpirationClose && <button type="button" onClick={() => onManualExpirationClose(lifecycleTrade)} className="tap-target flex items-center justify-center rounded-md px-2" aria-label={`Correct Price @ Exp. for ${trade.ticker}`} title="Correct Price @ Exp." style={{ color: 'var(--text-muted)', backgroundColor: 'var(--surface-alt)' }}><Wrench className="h-4 w-4" /></button>}
          <button type="button" onClick={() => onEdit(trade)} className="tap-target flex items-center justify-center rounded-md px-2" aria-label={`Edit ${trade.ticker} trade`} style={{ color: 'var(--text-muted)', backgroundColor: 'var(--surface-alt)' }}><Edit2 className="h-4 w-4" /></button>
          {!multiLot && <button type="button" onClick={() => onDelete(lifecycleTrade.id)} className="tap-target flex items-center justify-center rounded-md px-2" aria-label={`Delete ${trade.ticker} trade`} style={{ color: 'var(--red)', backgroundColor: 'rgba(239,68,68,0.1)' }}><Trash2 className="h-4 w-4" /></button>}
        </div>
      </div>}
    </article>
  );
}

function ArchiveHistorySection({
  metricsMode,
  onMetricsModeChange,
  mobileLayout = false,
  rollingTrades,
  trades,
  onlyShowEtfs,
  onOnlyShowEtfsChange,
  excludedUnknownTickers,
  resolvingIds,
  onRetryResolve,
  onManualExpirationClose,
  onRequestWorthlessConfirmation,
  onManageAssignment,
  onEdit,
  onDelete,
  optionsNavigationState,
  onOptionsNavigate,
  outcomeFilter,
  onOutcomeFilterChange,
  historyGroupMode: groupMode,
  onHistoryGroupModeChange,
  collapsedHistoryGroups,
  onCollapsedHistoryGroupsChange,
  historySortField,
  onHistorySortFieldChange,
  historySortDir,
  onHistorySortDirChange,
  historicalMetric,
  onHistoricalMetricChange,
  historicalWindowMonths,
  onHistoricalWindowMonthsChange,
}: {
  metricsMode: HistoryMetricsMode;
  onMetricsModeChange: (mode: HistoryMetricsMode) => void;
  mobileLayout?: boolean;
  rollingTrades: PortfolioTrade[];
  trades: PortfolioTrade[];
  onlyShowEtfs: boolean;
  onOnlyShowEtfsChange: (checked: boolean) => void;
  excludedUnknownTickers: string[];
  resolvingIds: Set<string>;
  onRetryResolve: (trade: PortfolioTrade) => void;
  onManualExpirationClose: (trade: PortfolioTrade) => void;
  onRequestWorthlessConfirmation: (trade: PortfolioTrade) => void;
  onManageAssignment: (trade: PortfolioTrade) => void;
  onEdit: (trade: PortfolioTrade) => void;
  onDelete: (id: string) => void;
  optionsNavigationState?: unknown;
  onOptionsNavigate?: PortfolioOptionsLinkClick;
  outcomeFilter: HistoryOutcome;
  onOutcomeFilterChange: (filter: HistoryOutcome) => void;
  historyGroupMode: HistoryGroupMode;
  onHistoryGroupModeChange: (mode: HistoryGroupMode) => void;
  collapsedHistoryGroups: Record<string, boolean>;
  onCollapsedHistoryGroupsChange: Dispatch<SetStateAction<Record<string, boolean>>>;
  historySortField: HistorySortField | null;
  onHistorySortFieldChange: Dispatch<SetStateAction<HistorySortField | null>>;
  historySortDir: HistorySortDirection;
  onHistorySortDirChange: Dispatch<SetStateAction<HistorySortDirection>>;
  historicalMetric: HistoricalMetric;
  onHistoricalMetricChange: (metric: HistoricalMetric) => void;
  historicalWindowMonths: RollingWindowMonths;
  onHistoricalWindowMonthsChange: (windowMonths: RollingWindowMonths) => void;
}) {
  const visibleTrades = useMemo(() => filterHistoryTrades(trades, outcomeFilter), [outcomeFilter, trades]);
  const shareMetrics = metricsMode === 'shares';
  const marketDate = shareMetrics ? todayIso() : '';
  const preparedStrategy = useMemo(() => shareMetrics ? prepareAssignedShareStrategy(visibleTrades, { marketDate }) : null,
    [marketDate, shareMetrics, visibleTrades]);
  const shares = useMemo(() => summarizeAssignedHoldings(visibleTrades, marketDate || undefined), [marketDate, visibleTrades]);

  const visiblePositions = useMemo(() => shareMetrics ? null : buildHistoricalContractPositions(visibleTrades), [shareMetrics, visibleTrades]);
  const visiblePositionCount = useMemo(() => visiblePositions?.length ?? new Set(visibleTrades.map(makePortfolioContractKey)).size,
    [visiblePositions, visibleTrades]);
  const visibleSummary = useMemo(() => buildArchiveSummary(visibleTrades), [visibleTrades]);
  const visibleGroups = useMemo<Array<HistoryGroup & { strategy?: ReturnType<typeof buildAssignedShareStrategyAggregates> }>>(() => preparedStrategy
    ? buildAssignedShareStrategyGroups(visibleTrades, groupMode, preparedStrategy)
    : buildHistoryGroups(visiblePositions ?? [], groupMode).map(group => ({ ...group, strategy: undefined })),
  [preparedStrategy, visibleTrades, visiblePositions, groupMode]);
  const strategyRows = useMemo(() => {
    const result = new Map<PortfolioTrade, StrategyPerformance>();
    if (preparedStrategy) for (const group of visibleGroups) {
      for (const row of group.trades) result.set(row, deriveAssignedShareStrategyRow(row, preparedStrategy));
    }
    return result;
  }, [preparedStrategy, visibleGroups]);
  const sortedHistoryGroups = useMemo(() => sortHistoryGroups(visibleGroups, historySortField, historySortDir, (row, field) => {
    const strategy = strategyRows.get(row);
    if (strategy) {
      if (field === 'realizedPnl') return strategy.pnl;
      if (field === 'realizedIrr') return strategy.ay;
      if (field === 'percentCaptured') return strategy.pnlOverPremium;
      if (field === 'daysHeld') return strategy.daysHeld;
    }
    return getHistorySortValue(row, field);
  }), [historySortDir, historySortField, visibleGroups, strategyRows]);
  const visibleGrandTotals = useMemo(() => buildHistoryGroupAggregates(visibleTrades), [visibleTrades]);
  const strategyTotals = useMemo(() => preparedStrategy ? buildAssignedShareStrategyAggregates(visibleTrades, preparedStrategy) : null,
    [preparedStrategy, visibleTrades]);
  const pnlLabel = shareMetrics ? 'Total P&L' : 'Realized P&L';
  const ayLabel = shareMetrics ? 'Strategy AY' : 'Realized AY';
  const ratioLabel = shareMetrics ? 'P&L / Premium' : '% Captured';
  const strategyAyDetail = 'Each sale and remaining marked balance earns a simple annualized return from put entry to its sale or valuation date, weighted by its share of original gross risk.';
  const ratioDetail = shareMetrics ? 'Combined strategy P&L divided by the original net premium of the same entries.' : 'Premium-weighted average of individual position capture values.';
  const sortLabel = (option: typeof HISTORY_SORT_OPTIONS[number]) => shareMetrics && option.value in HISTORY_STRATEGY_LABELS
    ? HISTORY_STRATEGY_LABELS[option.value as keyof typeof HISTORY_STRATEGY_LABELS] : option.label;
  const historyGroupLabel = (group: ReturnType<typeof buildHistoryGroups>[number]) => groupMode === 'expiration' ? formatHistoryDate(group.label) : group.label;
  const historyGroupKey = (group: ReturnType<typeof buildHistoryGroups>[number]) => `${groupMode}:${group.key}`;
  const assignmentFilters: HistoryOutcome[] = ['assigned', 'holding', 'sold', 'partially_sold', 'unconfirmed'];
  const showingAssignments = assignmentFilters.includes(outcomeFilter);
  const isHistoryGroupCollapsed = (group: ReturnType<typeof buildHistoryGroups>[number]) => (
    groupMode !== 'none' && (collapsedHistoryGroups[historyGroupKey(group)] ?? !showingAssignments)
  );
  const allHistoryGroupsCollapsed = groupMode !== 'none' && visibleGroups.length > 0
    && visibleGroups.every(isHistoryGroupCollapsed);
  const toggleHistoryGroup = (group: ReturnType<typeof buildHistoryGroups>[number]) => {
    const key = historyGroupKey(group);
    onCollapsedHistoryGroupsChange(current => ({ ...current, [key]: !isHistoryGroupCollapsed(group) }));
  };
  const toggleAllHistoryGroups = () => {
    if (groupMode === 'none' || visibleGroups.length === 0) return;
    const nextCollapsed = !allHistoryGroupsCollapsed;
    onCollapsedHistoryGroupsChange(current => ({
      ...current,
      ...Object.fromEntries(visibleGroups.map(group => [historyGroupKey(group), nextCollapsed])),
    }));
  };
  const selectHistorySortField = (field: HistorySortField) => {
    if (historySortField !== field) {
      onHistorySortFieldChange(field);
      onHistorySortDirChange('asc');
    }
  };
  const activateHistorySort = (field: HistorySortField) => {
    if (historySortField === field) onHistorySortDirChange(current => current === 'asc' ? 'desc' : 'asc');
    else {
      onHistorySortFieldChange(field);
      onHistorySortDirChange('asc');
    }
  };
  const historySortButton = (field: HistorySortField, label: string, align = 'text-right', title?: string) => {
    const active = historySortField === field;
    const nextDirection = active && historySortDir === 'asc' ? 'descending' : 'ascending';
    return (
      <th scope="col" aria-sort={active ? (historySortDir === 'asc' ? 'ascending' : 'descending') : 'none'} className={`px-2 py-2 text-[11px] font-medium whitespace-nowrap ${align} ${field === 'ticker' ? 'portfolio-sticky-column portfolio-sticky-column--header' : ''}`} style={{ color: 'var(--text-muted)' }}>
        <button type="button" title={title} aria-label={`${label}, ${active ? `sorted ${historySortDir === 'asc' ? 'ascending' : 'descending'}` : 'not sorted'}. Activate to sort ${nextDirection}.`} onClick={() => activateHistorySort(field)} className={`inline-flex items-center gap-1 hover:opacity-80 ${align === 'text-left' ? '' : 'justify-end'}`}>
          <span>{label}</span><span aria-hidden="true" style={{ color: active ? 'var(--accent)' : 'var(--text-dim)' }}>{active ? (historySortDir === 'asc' ? '↑' : '↓') : '↕'}</span>
        </button>
      </th>
    );
  };
  const selectedFilter = showingAssignments ? 'assigned' : outcomeFilter;
  const mobileHistoryClass = mobileLayout ? '' : 'md:hidden';
  const desktopHistoryClass = mobileLayout ? 'hidden' : 'hidden md:block';

  return (
    <section className="portfolio-history-section mt-5">
      <div className="portfolio-history-header flex flex-col gap-2 mb-2 sm:flex-row sm:items-center sm:justify-between">
        <h2 className="text-xs uppercase tracking-wider font-semibold" style={{ color: 'var(--text-muted)' }}>Expired / Closed History</h2>
        <div className="portfolio-history-controls flex max-w-full flex-col gap-1.5 sm:flex-row sm:items-center sm:justify-end">
          <div className={`portfolio-history-etf-status ${onlyShowEtfs && excludedUnknownTickers.length > 0 ? 'has-status' : ''}`} aria-live="polite">
            <span className={onlyShowEtfs && excludedUnknownTickers.length > 0 ? 'is-visible' : ''}>
              {onlyShowEtfs && excludedUnknownTickers.length > 0 ? `${excludedUnknownTickers.length} unclassified historical ${excludedUnknownTickers.length === 1 ? 'ticker' : 'tickers'} excluded` : 'No unclassified historical tickers excluded'}
            </span>
          </div>
          <label className="portfolio-history-etf-toggle inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-lg px-2 py-1 text-[10px] font-semibold whitespace-nowrap sm:min-h-8" title="ETF-only scope contains instruments confirmed as ETFs by Put Scanner metadata. Unclassified instruments return when All is selected." style={{ backgroundColor: 'var(--surface)', color: 'var(--text-muted)', border: '1px solid var(--border)' }}>
            <input type="checkbox" aria-label="Only Show ETFs" checked={onlyShowEtfs} onChange={event => onOnlyShowEtfsChange(event.target.checked)} style={{ accentColor: 'var(--accent)' }} />
            <span>Only Show ETFs</span>
          </label>
          <div className="portfolio-history-control-group inline-flex max-w-full items-center gap-1 overflow-x-auto rounded-lg p-0.5" role="group" aria-label="Filter history by" style={{ backgroundColor: 'var(--surface)', border: '1px solid var(--border)' }}>
            <span className="shrink-0 px-1.5 text-[9px] font-semibold uppercase tracking-wider" style={{ color: 'var(--text-dim)' }}>View</span>
            {HISTORY_FILTERS.map(filter => <button type="button" key={filter.value} onClick={() => onOutcomeFilterChange(filter.value)} aria-pressed={selectedFilter === filter.value} className="min-h-11 shrink-0 rounded-md px-2 py-1 text-[10px] font-semibold whitespace-nowrap sm:min-h-8" style={{ backgroundColor: selectedFilter === filter.value ? 'var(--accent-bg)' : 'transparent', color: selectedFilter === filter.value ? 'var(--accent-light)' : 'var(--text-muted)', border: `1px solid ${selectedFilter === filter.value ? 'var(--accent-border)' : 'transparent'}` }}>{filter.label}</button>)}
          </div>
          <div className="portfolio-history-control-group inline-flex max-w-full items-center gap-1 overflow-x-auto rounded-lg p-0.5" role="group" aria-label="Group history by" style={{ backgroundColor: 'var(--surface)', border: '1px solid var(--border)' }}>
            <span className="shrink-0 px-1.5 text-[9px] font-semibold uppercase tracking-wider" style={{ color: 'var(--text-dim)' }}>Group by</span>
            {HISTORY_GROUP_OPTIONS.map(option => <button type="button" key={option.value} onClick={() => onHistoryGroupModeChange(option.value)} aria-pressed={groupMode === option.value} className="min-h-11 shrink-0 rounded-md px-2 py-1 text-[10px] font-semibold whitespace-nowrap sm:min-h-8" style={{ backgroundColor: groupMode === option.value ? 'var(--accent-bg)' : 'transparent', color: groupMode === option.value ? 'var(--accent-light)' : 'var(--text-muted)', border: `1px solid ${groupMode === option.value ? 'var(--accent-border)' : 'transparent'}` }}>{option.label}</button>)}
          </div>
          {mobileLayout && <div className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-2 rounded-lg p-1.5" style={{ backgroundColor: 'var(--surface)', border: '1px solid var(--border)' }}>
            <label htmlFor="mobile-history-sort" className="px-1 text-[10px] font-semibold uppercase tracking-wider" style={{ color: 'var(--text-dim)' }}>Sort</label>
            <select id="mobile-history-sort" value={historySortField ?? ''} onChange={event => { const value = event.target.value as HistorySortField | ''; if (value) selectHistorySortField(value); else { onHistorySortFieldChange(null); onHistorySortDirChange('asc'); } }} className="mobile-control-field min-w-0 text-base">
              <option value="">Default order</option>
              {(shareMetrics ? HISTORY_SORT_OPTIONS : HISTORY_MOBILE_SORT_OPTIONS).map(option => <option key={option.value} value={option.value}>{sortLabel(option)}</option>)}
            </select>
            <button type="button" onClick={() => onHistorySortDirChange(current => current === 'asc' ? 'desc' : 'asc')} disabled={!historySortField} className="pressable mobile-control-button min-w-11 px-3 disabled:opacity-40" aria-label={historySortField ? `Sort ${historySortDir === 'asc' ? 'ascending; activate for descending' : 'descending; activate for ascending'}` : 'Choose a History sort field first'} title={historySortField ? (historySortDir === 'asc' ? 'Ascending' : 'Descending') : 'Choose a sort field first'}>{historySortDir === 'asc' ? '↑' : '↓'}</button>
          </div>}
          <select className="rounded-md border px-2 py-1 text-xs" aria-label="History performance mode" style={{ background: 'var(--surface)', borderColor: 'var(--border)' }} value={metricsMode} onChange={event => onMetricsModeChange(event.target.value as HistoryMetricsMode)}><option value="shares">Assigned share metrics</option><option value="options">Option entry metrics</option></select>
          {assignmentFilters.includes(outcomeFilter) && <select aria-label="Assigned ownership state" className="rounded-md border px-2 py-1 text-xs" style={{ background: 'var(--surface)', borderColor: 'var(--border)' }} value={outcomeFilter} onChange={event => onOutcomeFilterChange(event.target.value as HistoryOutcome)}><option value="assigned">All assignments</option><option value="unconfirmed">Unconfirmed ownership</option><option value="holding">Holding</option><option value="partially_sold">Partially sold</option><option value="sold">Sold</option></select>}
          {groupMode !== 'none' && visibleGroups.length > 0 && <button type="button" onClick={toggleAllHistoryGroups} className="min-h-11 shrink-0 rounded-lg px-2 py-1.5 text-[11px] whitespace-nowrap sm:min-h-8" style={{ backgroundColor: 'var(--surface)', color: 'var(--text-muted)', border: '1px solid var(--border)' }}>{allHistoryGroupsCollapsed ? 'Expand All' : 'Collapse All'}</button>}
        </div>
      </div>
      <div className="portfolio-history-summary-grid grid grid-cols-2 md:grid-cols-4 xl:grid-cols-8 gap-1.5 mb-2">
        {strategyTotals ? <>
          <SummaryCard label={`Total P&L${strategyCoverage(strategyTotals)}`} value={formatCurrency(strategyTotals.pnl)} color={pnlColor(strategyTotals.pnl)} />
          <SummaryCard label={strategyTotals.ayCount < strategyTotals.lotCount ? `Strategy AY · ${strategyTotals.ayCount}/${strategyTotals.lotCount}` : ayLabel} value={formatPctValue(strategyTotals.ay)} color={pnlColor(strategyTotals.ay)} detail={strategyAyDetail} />
          <SummaryCard label={ratioLabel} value={formatPctValue(strategyTotals.pnlOverPremium)} color={pnlColor(strategyTotals.pnlOverPremium)} detail={ratioDetail} />
        </> : <>
        <SummaryCard label={visibleSummary.resolvedTrades < visibleTrades.length ? `Known realized P&L (${visibleSummary.resolvedTrades}/${visibleTrades.length})` : "Realized P&L"} value={formatCurrency(visibleSummary.realizedPnl)} color={pnlColor(visibleSummary.realizedPnl)} />
        <SummaryCard label="Total Realized AY" value={formatPctValue(visibleSummary.totalRealizedIrr)} color={pnlColor(visibleSummary.totalRealizedIrr)} detail="Realized sales use their allocated original gross risk and calendar days from put entry to sale. Eligible returns are weighted by the gross risk they represent." />
        <SummaryCard label="Blended Capture" value={formatPctValue(visibleSummary.blendedCapture)} color={pnlColor(visibleSummary.blendedCapture)} />
        </>}
        <SummaryCard label="Total Historical Notional" value={formatCurrency(visibleSummary.totalHistoricalNotional, 0)} detail="Cumulative canonical Gross Risk across the currently visible closed and historical positions." />
        {shareMetrics ? <>
          <SummaryCard label="Remaining share basis" value={formatCurrency(shares.basis)} detail={`Economic basis of remaining assigned shares. ${shares.unknown} unreconciled lots.`} />
          <SummaryCard label={shares.stale ? "Share value · stale" : shares.unknown || shares.covered < shares.held ? "Share value · incomplete" : "Share market value"} value={formatCurrency(shares.marketValue)} detail={`${shares.covered}/${shares.held} held lots marked · ${shares.stale} stale · ${shares.unknown} unconfirmed.`} />
          <SummaryCard label="Share unrealized P&L" value={formatCurrency(shares.unrealized)} color={pnlColor(shares.unrealized)} />
          <SummaryCard label="Assigned combined P&L" value={formatCurrency(shares.combined)} color={pnlColor(shares.combined)} detail="Realized share sales plus remaining unrealized P&L, including allocated net put premium. Price returns exclude dividends." />
        </> : <>
        <SummaryCard label="Resolved Trades" value={String(visibleSummary.resolvedTrades)} />
        <SummaryCard label="Avg. Days Held" value={formatAverageDays(visibleSummary.averageDaysHeld)} />
        <SummaryCard label="Wtd. Avg. Entry Delta" value={formatDelta(visibleSummary.weightedAverageEntryDelta)} detail={visibleSummary.entryDeltaCoverage == null ? 'Entry Delta coverage is unavailable.' : `Based on ${(visibleSummary.entryDeltaCoverage * 100).toFixed(1)}% of historical Gross Risk with known Entry Delta.`} />
        <SummaryCard label="Wtd. Avg. Entry IV" value={formatPercentPoints(visibleSummary.weightedAverageEntryIv, 1)} detail={visibleSummary.entryIvCoverage == null ? 'Entry IV coverage is unavailable.' : `Based on ${(visibleSummary.entryIvCoverage * 100).toFixed(1)}% of historical Gross Risk with known Entry IV.`} />
        </>}
      </div>
      <div className="portfolio-history-outcome-bar mb-2 flex h-2 overflow-hidden rounded-full" style={{ backgroundColor: 'var(--surface-alt)' }} title={`Expired Worthless ${visibleSummary.counts.expired_worthless} · Closed ${visibleSummary.counts.closed} · Expired ITM ${visibleSummary.counts.expired_itm} · Assigned ${visibleSummary.counts.assigned}`}>
        {(['expired_worthless', 'closed', 'expired_itm', 'assigned'] as const).map((outcome, index) => <div key={outcome} style={{ width: `${visibleSummary.percentages[outcome] * 100}%`, backgroundColor: ['var(--green)', 'var(--accent)', 'var(--red)', 'var(--orange)'][index] }} />)}
      </div>
      <RealizedHistoryChart trades={visibleTrades} preparedStrategy={preparedStrategy} />
      <div className={`${mobileHistoryClass} space-y-2`}>
        {sortedHistoryGroups.map(group => {
          const collapsed = isHistoryGroupCollapsed(group);
          const label = historyGroupLabel(group);
          return <Fragment key={`mobile-history-group-${group.key}`}>
           {groupMode !== 'none' && (
              <button type="button" className="portfolio-history-mobile-group-header" aria-expanded={!collapsed} onClick={() => toggleHistoryGroup(group)}>
                <span className="portfolio-history-mobile-group-header__identity"><span className="portfolio-history-group-chevron" aria-hidden="true">{collapsed ? <ChevronRight className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}</span><span className="min-w-0"><strong>{label}</strong><small>{group.tradeCount} positions{group.strategy && strategyCoverage(group.strategy)}</small></span></span>
                <span className="portfolio-history-mobile-group-header__totals">
                  <span className="portfolio-history-mobile-group-header__primary"><span><small>Premium</small><strong>{formatCurrency(group.premium, 0)}</strong></span><span className="portfolio-history-mobile-group-header__pnl"><small>{pnlLabel}</small><strong style={{ color: pnlColor(group.strategy ? group.strategy.pnl : group.realizedPnl) }}>{formatCurrency(group.strategy ? group.strategy.pnl : group.realizedPnl)}</strong></span></span>
                  <span className="portfolio-history-mobile-group-header__secondary" title="Weighted metrics across entries in this group."><span>Risk {formatCurrency(group.grossRisk, 0)}</span><span>Days {formatAverageDays(group.strategy ? group.strategy.daysHeld : group.weightedAverageDaysHeld)} · NY {formatPctValue(group.weightedAverageNy)} · AY {formatPctValue(group.weightedAverageAy)}</span><span>VIX {isFiniteNumber(group.weightedAverageEntryVix) ? group.weightedAverageEntryVix.toFixed(1) : DASH} · IV {formatPercentPoints(group.weightedAverageEntryIv, 1)} · {ayLabel} {formatPctValue(group.strategy ? group.strategy.ay : group.weightedAverageRealizedIrr)} · {formatPctValue(group.strategy ? group.strategy.pnlOverPremium : group.weightedAveragePercentCaptured)} {shareMetrics ? 'P&L / premium' : 'cap'} · Δ {formatDelta(group.weightedAverageEntryDelta)}</span></span>
                </span>
              </button>
            )}
          {(groupMode === 'none' || !collapsed) && group.trades.map(trade => (
            <MobileHistoryTradeRow key={`history-${trade.id}`} trade={trade} strategy={strategyRows.get(trade)} resolving={resolvingIds.has(isPortfolioContractPosition(trade) ? trade.lots[0].id : trade.id)} onRetryResolve={onRetryResolve} onManualExpirationClose={onManualExpirationClose} onRequestWorthlessConfirmation={onRequestWorthlessConfirmation} onManageAssignment={onManageAssignment} onEdit={onEdit} onDelete={onDelete} optionsNavigationState={optionsNavigationState} onOptionsNavigate={onOptionsNavigate} />
          ))}
          </Fragment>;
        })}
        <div className="portfolio-history-mobile-grand-total" aria-label="History totals">
          <div><strong>Totals</strong><small>{visiblePositionCount} positions · {visibleGrandTotals.tradeCount} entries · {visibleGrandTotals.contractCount} contracts{strategyTotals && strategyCoverage(strategyTotals)}</small></div>
          <div><small>Gross Risk</small><strong>{formatCurrency(visibleGrandTotals.grossRisk, 0)}</strong></div>
          <div><small>Premium</small><strong>{formatCurrency(visibleGrandTotals.premium, 0)}</strong></div>
          <div><small>{pnlLabel}</small><strong style={{ color: pnlColor(strategyTotals ? strategyTotals.pnl : visibleGrandTotals.realizedPnl) }}>{formatCurrency(strategyTotals ? strategyTotals.pnl : visibleGrandTotals.realizedPnl)}</strong></div>
          <div className="portfolio-history-mobile-grand-total__secondary" title="Canonical weighted averages across the currently visible trades."><span>AY {formatPctValue(visibleGrandTotals.weightedAverageAy)}</span><span>NY {formatPctValue(visibleGrandTotals.weightedAverageNy)}</span><span>{ayLabel} {formatPctValue(strategyTotals ? strategyTotals.ay : visibleGrandTotals.weightedAverageRealizedIrr)}</span><span>Δ {formatDelta(visibleGrandTotals.weightedAverageEntryDelta)}</span><span>IV {formatPercentPoints(visibleGrandTotals.weightedAverageEntryIv, 1)}</span>{strategyTotals && <><span>Days {formatAverageDays(strategyTotals.daysHeld)}</span><span>{ratioLabel} {formatPctValue(strategyTotals.pnlOverPremium)}</span></>}</div>
        </div>
      </div>
      <div className={`${desktopHistoryClass} rounded-lg overflow-hidden`} style={{ backgroundColor: 'var(--surface)', border: '1px solid var(--border)' }}>
        <div onScroll={updateFinancialTableScroll} className="financial-table-scroll overflow-x-auto max-w-full overscroll-contain">
          <table className="portfolio-history-table financial-table min-w-max w-full text-[12px] leading-none">
            <thead>
              <tr style={{ backgroundColor: 'var(--surface-alt)', borderBottom: '1px solid var(--border)' }}>
                {HISTORY_SORT_OPTIONS.map(option => historySortButton(option.value, sortLabel(option), option.value === 'ticker' || option.value === 'outcome' ? 'text-left' : 'text-right', option.label === 'NY' ? 'Entry Nominal Yield: net sold price ÷ strike, equivalent to Premium ÷ Gross Risk.' : option.label === 'VIX @ Entry' ? 'Stored VIX close captured at the trade entry date.' : option.label === 'Realized AY' ? shareMetrics ? strategyAyDetail : 'Realized P&L ÷ Gross Risk × 365 ÷ actual days held. Simple annualization.' : undefined))}
                <th scope="col" className="px-2 py-2 text-[11px] font-medium text-left whitespace-nowrap" style={{ color: 'var(--text-muted)' }}>Actions</th>
              </tr>
            </thead>
            <tbody>
              {sortedHistoryGroups.map(group => {
                const collapsed = isHistoryGroupCollapsed(group);
                const label = historyGroupLabel(group);
                return <Fragment key={`desktop-history-group-${group.key}`}>
                {groupMode !== 'none' && (
                  <tr className="portfolio-history-group-subtotal" aria-label={`${label} subtotal`}>
                      <td className="px-2 py-1.5 text-left font-semibold whitespace-nowrap">
                        <button type="button" className="portfolio-history-group-toggle" aria-expanded={!collapsed} onClick={() => toggleHistoryGroup(group)}>
                          {collapsed ? <ChevronRight className="h-4 w-4" aria-hidden="true" /> : <ChevronDown className="h-4 w-4" aria-hidden="true" />}
                          <span>{label}</span><small>{group.tradeCount} positions{group.strategy && strategyCoverage(group.strategy)}</small>
                        </button>
                      </td>
                      <td /><td /><td className="px-2 py-2 text-right font-mono tabular-nums"><HistoryAggregateValue value={String(group.contractCount)} /></td>
                      <td className="px-2 py-2 text-right font-mono tabular-nums"><HistoryAggregateValue value={formatCurrency(group.grossRisk, 0)} /></td>
                      <td /><td className="px-2 py-2 text-right font-mono tabular-nums" title="Wtd. Avg. Days Held: Gross-Risk-weighted average of known holding periods."><HistoryAggregateValue value={formatAverageDays(group.strategy ? group.strategy.daysHeld : group.weightedAverageDaysHeld)} /></td>
                      <td /><td className="px-2 py-2 text-right font-mono tabular-nums" title="Wtd. Avg. NY: canonical Entry NY weighted by Gross Risk; reconciles to group Premium ÷ group Gross Risk."><HistoryAggregateValue value={formatPctValue(group.weightedAverageNy)} /></td>
                      <td className="px-2 py-2 text-right font-mono tabular-nums" title="Wtd. Avg. VIX @ Entry: Gross-Risk-weighted average of known stored entry VIX values."><HistoryAggregateValue value={isFiniteNumber(group.weightedAverageEntryVix) ? group.weightedAverageEntryVix.toFixed(1) : DASH} /></td>
                      <td className="px-2 py-2 text-right font-mono tabular-nums" title={`Wtd. Avg. Entry IV: Gross-Risk-weighted average of known stored contract Entry IV values. Coverage: ${formatHistoryCoverage(group.entryIvCoverage)}.`}><HistoryAggregateValue value={formatPercentPoints(group.weightedAverageEntryIv, 1)} /></td>
                      <td /><td className="px-2 py-2 text-right font-mono tabular-nums"><HistoryAggregateValue value={formatCurrency(group.premium, 0)} /></td>
                      <td className="px-2 py-2 text-right font-mono tabular-nums portfolio-history-group-subtotal__pnl" style={{ color: pnlColor(group.strategy ? group.strategy.pnl : group.realizedPnl) }}><HistoryAggregateValue value={formatCurrency(group.strategy ? group.strategy.pnl : group.realizedPnl)} /></td>
                      <td className="px-2 py-2 text-right font-mono tabular-nums" title={shareMetrics ? strategyAyDetail : "Gross-risk-weighted average of individual realized AY values."}><HistoryAggregateValue value={formatPctValue(group.strategy ? group.strategy.ay : group.weightedAverageRealizedIrr)} /></td>
                      <td className="px-2 py-2 text-right font-mono tabular-nums" title={ratioDetail}><HistoryAggregateValue value={formatPctValue(group.strategy ? group.strategy.pnlOverPremium : group.weightedAveragePercentCaptured)} /></td>
                      <td className="px-2 py-2 text-right font-mono tabular-nums" title="Wtd. Avg. Entry Delta: Gross-Risk-weighted average of known historical Entry Delta values."><HistoryAggregateValue value={formatDelta(group.weightedAverageEntryDelta)} /></td>
                      <td /><td />
                  </tr>
                )}
                {(groupMode === 'none' || !collapsed) && group.trades.map((trade, index) => {
                const position = isPortfolioContractPosition(trade) ? trade : null;
                const multiLot = (position?.lotCount ?? 1) > 1;
                const lifecycleTrade = position?.lots[0] ?? trade;
                const pending = !multiLot && lifecycleTrade.status === 'expired_price_pending';
                const canEnterExpirationPrice = pending;
                const canCorrectExpirationClose = !multiLot && lifecycleTrade.status === 'expired' && !pending;
                const canConfirmWorthless = !multiLot && isManualWorthlessConfirmationEligible(lifecycleTrade);
                const canManageAssignment = !multiLot && (lifecycleTrade.status === 'assigned' || lifecycleTrade.resolutionType === 'expired_itm' || pending);
                const hasAssignment = (position?.lots ?? [trade]).some(lot => lot.status === 'assigned');
                const resolving = resolvingIds.has(lifecycleTrade.id);
                const strategy = strategyRows.get(trade);
                const { pnl: realizedPnl, ay: realizedIrr, pnlOverPremium: percentCaptured, daysHeld } = performanceForRow(trade, strategy);
                return (
                  <tr key={trade.id} title={`${trade.ticker} ${formatCurrency(trade.strike)} Put\nEntry: ${position ? formatPositionEntryDate(position) : formatHistoryDate(trade.soldDate)}\nResolved: ${position ? formatPositionResolvedDate(position) : formatHistoryDate(trade.closeDate ?? trade.resolvedDate ?? trade.expiration)}\nDays held: ${formatDays(daysHeld)}\nSold: ${formatHistoricalOptionPrice(trade.soldPrice)}\nUnderlying @ Resolution: ${formatCurrency(historyPriceAtExpiration(trade))}\nPremium: ${formatCurrency(getArchivedPremium(trade))}\n${pnlLabel}: ${formatCurrency(realizedPnl)}\n${ayLabel}: ${formatPctValue(realizedIrr)}\n${ratioLabel}: ${formatPctValue(percentCaptured)}\nNY: ${formatPctValue(historyEntryNominalYield(trade))}\nVIX @ Entry: ${isFiniteNumber(historyEntryVix(trade)) ? historyEntryVix(trade)!.toFixed(2) : DASH}\nEntry IV: ${formatPercentPoints(historyEntryIv(trade), 1)}\nOutcome: ${getArchiveOutcomeLabel(trade)}`} style={{ borderBottom: '1px solid var(--border)', backgroundColor: index % 2 ? 'var(--row-alt)' : 'transparent' }}>
                    <td className="px-2 py-1 text-left whitespace-nowrap">
                      <Link to={buildOptionsPath(trade.ticker, trade.expiration)} state={optionsNavigationState ?? PORTFOLIO_DEFAULT_OPTIONS_STATE} onClick={event => onOptionsNavigate?.(event, lifecycleTrade)} className="font-mono font-bold underline-offset-2 hover:underline" style={{ color: 'var(--accent-light)' }}>{trade.ticker}</Link>
                    </td>
                    <td className="px-2 py-1 text-right font-mono tabular-nums whitespace-nowrap">{formatHistoryDate(trade.expiration)}</td>
                    <td className="px-2 py-1 text-right font-mono tabular-nums whitespace-nowrap">{formatCurrency(trade.strike)}</td>
                    <td className="px-2 py-1 text-right font-mono tabular-nums">{trade.contracts}</td>
                    <td className="px-2 py-1 text-right font-mono tabular-nums whitespace-nowrap">{formatCurrency(historyGrossRisk(trade), 0)}</td>
                    <td className="px-2 py-1 text-right font-mono tabular-nums whitespace-nowrap">{position ? formatPositionEntryDate(position) : formatHistoryDate(trade.soldDate)}</td>
                    <td className="px-2 py-1 text-right font-mono tabular-nums">{formatDays(daysHeld)}</td>
                    <td className="px-2 py-1 text-right font-mono tabular-nums">{formatHistoricalOptionPrice(trade.soldPrice)}</td>
                    <td className="px-2 py-1 text-right font-mono tabular-nums">{formatPctValue(historyEntryNominalYield(trade))}</td>
                    <td className="px-2 py-1 text-right font-mono tabular-nums">{isFiniteNumber(historyEntryVix(trade)) ? historyEntryVix(trade)!.toFixed(2) : DASH}</td>
                    <td className="px-2 py-1 text-right font-mono tabular-nums">{formatPercentPoints(historyEntryIv(trade), 1)}</td>
                    <td className="px-2 py-1 text-right font-mono tabular-nums" title="Underlying price at expiration for expired lots, or at the historical contract close for manually closed lots.">{formatCurrency(historyPriceAtExpiration(trade))}</td>
                    <td className="px-2 py-1 text-right font-mono tabular-nums">{formatCurrency(getArchivedPremium(trade))}</td>
                    <td className="px-2 py-1 text-right font-mono tabular-nums" style={{ color: pnlColor(realizedPnl) }}>{formatCurrency(realizedPnl)}{strategy && <small className="portfolio-performance-note">{strategyCoverage(strategy)}</small>}</td>
                    <td className="px-2 py-1 text-right font-mono tabular-nums" style={{ color: pnlColor(realizedIrr) }}>{formatPctValue(realizedIrr)}</td>
                    <td className="px-2 py-1 text-right font-mono tabular-nums" style={{ color: pnlColor(percentCaptured) }}>{formatPctValue(percentCaptured)}</td>
                    <td className="px-2 py-1 text-right font-mono tabular-nums">{formatDelta(trade.entryDelta)}</td>
                    <td className="px-2 py-1 text-left whitespace-nowrap">
                      <span className="inline-flex items-center rounded px-1.5 py-0.5 text-[10px] font-semibold leading-none" title={trade.resolutionWarning ?? getArchiveOutcomeLabel(trade)} style={{ color: getArchiveOutcomeColor(trade), backgroundColor: 'var(--surface-alt)', border: '1px solid var(--border)' }}>
                        {getArchiveOutcomeLabel(trade)}
                      </span>
                      {trade.resolutionWarning && <span className="ml-1 inline-block max-w-[260px] truncate align-middle text-[10px]" style={{ color: 'var(--text-dim)' }}>{trade.resolutionWarning}</span>}
                    </td>
                    <td className="px-2 py-1 whitespace-nowrap">
                      <div className="portfolio-history-actions flex items-center gap-1">
                        {pending && (
                          <button type="button" onClick={() => onRetryResolve(lifecycleTrade)} disabled={resolving} className="h-7 rounded px-2 text-[11px] leading-none disabled:opacity-50" style={{ backgroundColor: 'var(--surface-alt)', color: 'var(--text)', border: '1px solid var(--border)' }}>
                            {resolving ? 'Resolving...' : 'Retry Resolve'}
                          </button>
                        )}
                        {canConfirmWorthless && (
                          <button type="button" onClick={() => onRequestWorthlessConfirmation(lifecycleTrade)} className="h-7 rounded px-2 text-[11px] leading-none" style={{ backgroundColor: 'var(--surface-alt)', color: 'var(--text)', border: '1px solid var(--border)' }}>Confirm Worthless</button>
                        )}
                        {(canManageAssignment || (multiLot && hasAssignment)) && <button type="button"
                          onClick={() => multiLot ? onEdit(trade) : onManageAssignment(lifecycleTrade)}
                          className="portfolio-shares-action rounded px-2 text-[11px] leading-none"
                          style={{ backgroundColor: 'var(--accent-bg)', color: 'var(--accent-light)', border: '1px solid var(--accent-border)' }}>
                          {multiLot ? 'Manage entries' : lifecycleTrade.assignment ? 'Manage shares' : 'Confirm assignment'}
                        </button>}
                        {canEnterExpirationPrice && (
                          <button type="button" onClick={() => onManualExpirationClose(lifecycleTrade)} className="h-7 rounded px-2 text-[11px] leading-none" title="Enter the underlying price at expiration" style={{ backgroundColor: 'var(--surface-alt)', color: 'var(--text)', border: '1px solid var(--border)' }}>Enter Exp. Price</button>
                        )}
                        {canCorrectExpirationClose && (
                          <button type="button" onClick={() => onManualExpirationClose(lifecycleTrade)} className="icon-button h-7 w-7 rounded-md" aria-label={`Correct Price @ Exp. for ${trade.ticker}`} title="Correct Price @ Exp." style={{ color: 'var(--text-muted)', backgroundColor: 'var(--surface-alt)' }}><Wrench className="h-3.5 w-3.5" /></button>
                        )}
                        <button type="button" onClick={() => onEdit(trade)} className="icon-button h-7 w-7 rounded-md" aria-label={`Edit ${trade.ticker} trade`} title="Edit" style={{ color: 'var(--text-muted)' }}><Edit2 className="w-3.5 h-3.5" /></button>
                        {!multiLot && <button type="button" onClick={() => onDelete(lifecycleTrade.id)} className="icon-button h-7 w-7 rounded-md" aria-label={`Delete ${trade.ticker} trade`} title="Delete" style={{ color: 'var(--red)' }}><Trash2 className="w-3.5 h-3.5" /></button>}
                      </div>
                    </td>
                  </tr>
                );
                })}
              </Fragment>;
                })}
              <tr className="portfolio-history-grand-total" aria-label="History totals">
                <td className="px-2 py-1.5 text-left font-semibold whitespace-nowrap"><HistoryAggregateValue value="TOTALS" />{strategyTotals && <small className="portfolio-performance-note">{strategyCoverage(strategyTotals)}</small>}</td>
                <td /><td />
                <td className="px-2 py-1.5 text-right font-mono tabular-nums"><HistoryAggregateValue value={String(visibleGrandTotals.contractCount)} /></td>
                <td className="px-2 py-1.5 text-right font-mono tabular-nums"><HistoryAggregateValue value={formatCurrency(visibleGrandTotals.grossRisk, 0)} /></td>
                <td />
                <td className="px-2 py-1.5 text-right font-mono tabular-nums" title="Gross-Risk-weighted average of known holding periods."><HistoryAggregateValue value={formatAverageDays(strategyTotals ? strategyTotals.daysHeld : visibleGrandTotals.weightedAverageDaysHeld)} /></td>
                <td />
                <td className="px-2 py-1.5 text-right font-mono tabular-nums" title="Canonical Entry NY weighted by Gross Risk."><HistoryAggregateValue value={formatPctValue(visibleGrandTotals.weightedAverageNy)} /></td>
                <td className="px-2 py-1.5 text-right font-mono tabular-nums" title={`Gross-Risk-weighted average of known entry VIX values. Coverage: ${formatHistoryCoverage(visibleGrandTotals.entryVixCoverage)}.`}><HistoryAggregateValue value={isFiniteNumber(visibleGrandTotals.weightedAverageEntryVix) ? visibleGrandTotals.weightedAverageEntryVix.toFixed(1) : DASH} /></td>
                <td className="px-2 py-1.5 text-right font-mono tabular-nums" title={`Gross-Risk-weighted average of known contract Entry IV values. Coverage: ${formatHistoryCoverage(visibleGrandTotals.entryIvCoverage)}.`}><HistoryAggregateValue value={formatPercentPoints(visibleGrandTotals.weightedAverageEntryIv, 1)} /></td>
                <td />
                <td className="px-2 py-1.5 text-right font-mono tabular-nums"><HistoryAggregateValue value={formatCurrency(visibleGrandTotals.premium, 0)} /></td>
                <td className="px-2 py-1.5 text-right font-mono tabular-nums portfolio-history-grand-total__pnl" style={{ color: pnlColor(strategyTotals ? strategyTotals.pnl : visibleGrandTotals.realizedPnl) }}><HistoryAggregateValue value={formatCurrency(strategyTotals ? strategyTotals.pnl : visibleGrandTotals.realizedPnl)} /></td>
                <td className="px-2 py-1.5 text-right font-mono tabular-nums" title={shareMetrics ? strategyAyDetail : "Gross-risk-weighted average of individual realized AY values."}><HistoryAggregateValue value={formatPctValue(strategyTotals ? strategyTotals.ay : visibleGrandTotals.weightedAverageRealizedIrr)} /></td>
                <td className="px-2 py-1.5 text-right font-mono tabular-nums" title={ratioDetail}><HistoryAggregateValue value={formatPctValue(strategyTotals ? strategyTotals.pnlOverPremium : visibleGrandTotals.weightedAveragePercentCaptured)} /></td>
                <td className="px-2 py-1.5 text-right font-mono tabular-nums" title={`Gross-Risk-weighted average of known Entry Delta values. Coverage: ${formatHistoryCoverage(visibleGrandTotals.entryDeltaCoverage)}.`}><HistoryAggregateValue value={formatDelta(visibleGrandTotals.weightedAverageEntryDelta)} /></td>
                <td /><td />
              </tr>
            </tbody>
          </table>
        </div>
      </div>
      <RollingHistoricalAnalyticsChart trades={rollingTrades} metric={historicalMetric} onMetricChange={onHistoricalMetricChange} windowMonths={historicalWindowMonths} onWindowMonthsChange={onHistoricalWindowMonthsChange} />
    </section>
  );
}

function buildScheduleTotals(openTrades: PortfolioTrade[], basis: MarkBasis) {
  const premium = sumValues(openTrades.map(calculatePremiumCollected));
  const grossRisk = sumValues(openTrades.map(calculateEquityAtRisk));
  const netRisk = sumValues(openTrades.map(calculateNetCapitalAtRisk));
  const currentValue = completeSumValues(openTrades.map(trade => calculateCurrentPositionValue(trade, basis)));
  const totalGainLoss = currentValue != null ? premium + currentValue : null;
  const yields = calculatePortfolioMarkSummary(openTrades, basis);

  return {
    premium,
    grossRisk,
    netRisk,
    currentValue,
    totalGainLoss,
    percentCaptured: premium > 0 && totalGainLoss != null ? totalGainLoss / premium : null,
    weightedAverageDelta: yields.weightedAverageDelta,
    originalNominalYield: yields.portfolioOriginalNominalYield,
    originalAnnualizedYield: yields.portfolioOriginalAnnualizedYield,
    currentNominalYield: yields.portfolioCurrentNominalYield,
    currentAnnualizedYield: yields.portfolioCurrentAnnualizedYield,
    dte: calculateGrossRiskWeightedRemainingDte(openTrades),
  };
}
