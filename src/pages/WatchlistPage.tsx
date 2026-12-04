import { updateFinancialTableScroll } from '../lib/financialTableScroll';
import { Fragment, lazy, Suspense, useState, useEffect, useCallback, useMemo, useRef, type MouseEvent } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import {
  isPastWatchlistExpirationDte,
  markWatchlistItems,
  removeFromWatchlist,
  pruneExpiredWatchlist,
  updateWatchlistNote,
  type WatchlistItem,
} from '../lib/watchlist';
import { loadPortfolioTrades } from '../lib/portfolioStorage';
import { subscribeToDurableMutations } from '../lib/cloudState/syncEvents';
import { buildOpenPortfolioContractKeys, isWatchlistContractInOpenPortfolio } from '../lib/watchlistPortfolioMembership';
import { fetchOptions, fetchBatchPricesResult } from '../lib/api';
import type { BatchPriceEvidence } from '../lib/batchPrices';
import type { OptionsChainData } from '../lib/types';
import { calculateDte, isFiniteNumber } from '../lib/optionMetrics';
import { formatDate as formatDisplayDate, formatOptionLastTradeDate, formatOptionPrice, formatPercentPoints } from '../lib/format';
import { getOptionLastTradeFreshness } from '../lib/optionLastTradeFreshness';
import ErrorBoundary from '../components/ErrorBoundary';
import type { OptionDetail } from '../components/OptionDetailDrawer';
import { Star, StickyNote, RefreshCw, Download, Loader2, ChevronUp, ChevronDown, AlertTriangle } from 'lucide-react';
import { useResponsiveMode } from '../lib/responsive';
import MobileBottomSheet from '../components/mobile/MobileBottomSheet';
import MobileFinancialTable, { MobileFinancialTableDivider, type MobileFinancialColumn } from '../components/mobile/MobileFinancialTable';
import { annualizedYieldFieldForNominal, OPTION_QUOTE_DISPLAY_LABELS, OPTION_QUOTE_TABLE_DISPLAY_ORDER, OPTION_YIELD_DISPLAY_LABELS, OPTION_YIELD_DISPLAY_ORDER, formatOptionQuoteValue, isNominalYieldField, visibleOptionYieldFields, type OptionQuoteTableDisplayField, type OptionYieldDisplayField } from '../lib/optionQuoteDisplay';
import { acquireOptionChains, canonicalOptionChainKey } from '../lib/optionChainRequests';
import { buildWatchlistGroups, type WatchlistGroupMode, type WatchlistSortOverride, type WatchlistGroupableRow } from '../lib/watchlistPresentation';
import { PageHeader } from '../components/ui/PageHeader';
import { buildOptionsPath, createOptionsNavigationState, resolveOptionsReturnOrigin, type OptionsNavigationState, type WatchlistOriginPresentation } from '../lib/optionsNavigation';
import { isWatchlistRefreshCurrent, mergeWatchlistRefreshItem } from '../lib/watchlistRefresh';
import { buildWatchlistRow, type WatchlistLiveRow } from '../lib/watchlistRows';
import { buildWatchlistExcelExport, downloadWatchlistExcelExport } from '../lib/watchlistExcelExport';

const OptionDetailDrawer = lazy(() => import('../components/OptionDetailDrawer'));

type LiveRow = WatchlistLiveRow;

function priceStatusLabel(status: BatchPriceEvidence | null): string | null {
  if (!status) return null;
  if (status.source === 'unavailable') return 'Batch price unavailable';
  if (status.retained) return 'Batch price retained';
  if (status.freshness === 'stale' || status.freshness === 'expired') return 'Batch price stale';
  return null;
}

function PortfolioMembershipDot({ inOpenPortfolio }: { inOpenPortfolio: boolean }) {
  const label = inOpenPortfolio ? 'In open Portfolio' : 'Not in open Portfolio';
  return <span role="img" aria-label={label} title={label} className="watchlist-portfolio-dot inline-block h-1.5 w-1.5 shrink-0 rounded-full" style={{ backgroundColor: inOpenPortfolio ? 'var(--green)' : 'var(--yellow)' }} />;
}

type SortField = 'ticker' | 'strike' | 'expiry' | 'dte' | 'moneyness' | 'bid' | 'ask' | 'last' | 'lastTradeDate' | 'delta' | 'iv' | 'nomYieldBid' | 'annYieldBid' | 'nomYieldAsk' | 'annYieldAsk' | 'nomYieldLast' | 'annYieldLast' | 'added';
type SortDir = 'asc' | 'desc';

interface DrawerSelection {
  sourceRowKey: string;
  option: OptionDetail;
  ticker: string;
  expirationLabel: string;
  dte: number | null;
  underlyingPrice: number | null;
}

function formatMoney(value: number | null | undefined): string {
  return formatOptionPrice(value);
}

function formatPercentValue(value: number | null | undefined): string {
  return formatPercentPoints(value);
}

function formatDate(ts: number): string {
  return formatDisplayDate(ts);
}

function annYieldColor(yieldValue: number | null): string {
  if (!isFiniteNumber(yieldValue)) return 'var(--text-dim)';
  if (yieldValue > 50) return 'var(--green)';
  if (yieldValue >= 25) return 'var(--orange)';
  if (yieldValue >= 10) return 'var(--yellow)';
  return 'var(--text-muted)';
}

function deltaColor(delta: number | null): string {
  if (!isFiniteNumber(delta)) return 'var(--text-dim)';
  const abs = Math.abs(delta);
  if (abs >= 0.7) return 'var(--red)';
  if (abs >= 0.4) return 'var(--orange)';
  if (abs >= 0.2) return 'var(--yellow)';
  return 'var(--text-muted)';
}

function ivColor(iv: number | null): string {
  if (!isFiniteNumber(iv)) return 'var(--text-dim)';
  if (iv < 50) return 'var(--green)';
  if (iv < 100) return 'var(--yellow)';
  if (iv < 150) return 'var(--orange)';
  return 'var(--red)';
}

function lastTradeStatusLabel(value: number | null | undefined): string {
  const freshness = getOptionLastTradeFreshness(value);
  if (freshness.ageSessions == null) return 'Unavailable';
  const age = freshness.ageSessions === 0 ? '0 sessions' : `${freshness.ageSessions} session${freshness.ageSessions === 1 ? '' : 's'} ago`;
  return `${freshness.label ?? 'Recent'} · ${age}`;
}

function optionDetailFromWatchlistRow(row: LiveRow): OptionDetail {
  return {
    strike: row.strike,
    last: row.last,
    lastTradeDate: row.lastTradeDate,
    bid: row.bid,
    ask: row.ask,
    delta: row.delta,
    deltaSource: row.deltaSource,
    deltaModelVersion: row.deltaModelVersion,
    impliedVolatility: row.iv,
    volume: row.volume,
    openInterest: row.openInterest,
    volOI: row.volOI,
    nomYieldBid: row.nomYieldBid,
    annYieldBid: row.annYieldBid,
    nomYieldAsk: row.nomYieldAsk,
    annYieldAsk: row.annYieldAsk,
    nomYieldLast: row.nomYieldLast,
    annYieldLast: row.annYieldLast,
    otmItmPct: row.moneynessPct,
    otmItmLabel: row.moneynessLabel,
    otmItmColor: row.moneynessColor,
    otmItmState: row.moneynessState,
    integrityStatus: row.snapshot?.integrityStatus,
    integrityReasonCodes: row.snapshot?.integrityReasonCodes as OptionDetail['integrityReasonCodes'],
  };
}

export default function WatchlistPage() {
  const { isPhone, isPhoneLandscape } = useResponsiveMode();
  const location = useLocation();
  const navigate = useNavigate();
  const [items, setItems] = useState<WatchlistItem[]>([]);
  const [openPortfolioContractKeys, setOpenPortfolioContractKeys] = useState<ReadonlySet<string>>(() => new Set());
  const [loading, setLoading] = useState(false);
  const [refreshError, setRefreshError] = useState<string | null>(null);
  const [priceStatuses, setPriceStatuses] = useState<Record<string, BatchPriceEvidence>>({});
  const [priceRefreshSummary, setPriceRefreshSummary] = useState<string | null>(null);
  const [lastRefreshed, setLastRefreshed] = useState<Date | null>(null);
  const [sortField, setSortField] = useState<SortField>('dte');
  const [sortDir, setSortDir] = useState<SortDir>('asc');
  const [sortOverride, setSortOverride] = useState<WatchlistSortOverride | null>(null);
  const [groupMode, setGroupMode] = useState<WatchlistGroupMode>('underlying');
  const [showNominalYields, setShowNominalYields] = useState(false);
  const [editingNote, setEditingNote] = useState<string | null>(null);
  const [noteText, setNoteText] = useState('');
  const [selectedOption, setSelectedOption] = useState<DrawerSelection | null>(null);
  const initialLoadDone = useRef(false);
  const refreshInFlightRef = useRef(false);
  const refreshGenerationRef = useRef(0);
  const refreshAbortRef = useRef<AbortController | null>(null);
  const noteInputActionRef = useRef<string | null>(null);

  const refreshPortfolioMembership = useCallback(() => {
    setOpenPortfolioContractKeys(buildOpenPortfolioContractKeys(loadPortfolioTrades()));
  }, []);

  const watchlistOriginPresentation = useMemo<WatchlistOriginPresentation>(() => ({
    sortField,
    sortDir,
    sortOverrideField: sortOverride?.field ?? null,
    sortOverrideDirection: sortOverride?.direction ?? null,
    groupMode,
    showNominalYields,
  }), [groupMode, showNominalYields, sortDir, sortField, sortOverride]);
  const optionsNavigationState = useMemo<OptionsNavigationState>(() => createOptionsNavigationState('watchlist', {
    presentation: watchlistOriginPresentation,
  }), [watchlistOriginPresentation]);
  const handleOptionsNavigation = useCallback((event: MouseEvent<HTMLAnchorElement>, path: string) => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    navigate(path, {
      state: createOptionsNavigationState('watchlist', {
        presentation: watchlistOriginPresentation,
        scrollY: typeof window === 'undefined' ? undefined : window.scrollY,
      }),
    });
  }, [navigate, watchlistOriginPresentation]);

  useEffect(() => {
    const origin = resolveOptionsReturnOrigin(location.state, 'watchlist');
    if (!origin) return;
    const presentation = origin.presentation as WatchlistOriginPresentation | undefined;
    if (!presentation) return;
    setSortField(presentation.sortField as SortField);
    setSortDir(presentation.sortDir);
    setSortOverride(presentation.sortOverrideField ? { field: presentation.sortOverrideField as SortField, direction: presentation.sortOverrideDirection ?? 'asc' } : null);
    setGroupMode(presentation.groupMode as WatchlistGroupMode);
    setShowNominalYields(presentation.showNominalYields);
    if (origin.scrollY != null) window.requestAnimationFrame(() => window.scrollTo({ top: origin.scrollY, behavior: 'auto' }));
  }, [location.state]);

  useEffect(() => {
    const stored = pruneExpiredWatchlist();
    setItems(stored);
    setLastRefreshed(null);
  }, []);

  useEffect(() => {
    refreshPortfolioMembership();
    return subscribeToDurableMutations(event => {
      if (event.namespace === 'portfolio') refreshPortfolioMembership();
    });
  }, [refreshPortfolioMembership]);

  useEffect(() => {
    const prune = () => { if (document.visibilityState === 'visible') setItems(pruneExpiredWatchlist()); };
    window.addEventListener('focus', prune);
    document.addEventListener('visibilitychange', prune);
    return () => { window.removeEventListener('focus', prune); document.removeEventListener('visibilitychange', prune); };
  }, []);

  const rows = useMemo(() => items.map(buildWatchlistRow), [items]);

  const handleRefresh = useCallback(async (explicit = true) => {
    if (refreshInFlightRef.current) return;
    const currentItems = pruneExpiredWatchlist();
    if (currentItems.length === 0) {
      setItems([]);
      return;
    }

    refreshInFlightRef.current = true;
    const controller = new AbortController();
    refreshAbortRef.current = controller;
    const refreshGeneration = ++refreshGenerationRef.current;
    setItems(currentItems);
    setLoading(true);
    setRefreshError(null);
    try {
      const uniqueTickers = [...new Set(currentItems.map(item => item.ticker))];
      const refreshMode = explicit ? 'revalidate' : 'cache-first';
      const pendingPrices = fetchBatchPricesResult(uniqueTickers, { mode: refreshMode, signal: controller.signal }).catch(error => {
        if ((error as { name?: unknown })?.name === 'AbortError') throw error;
        return null;
      });
      const requestItems = currentItems
        .filter(item => {
          const rawDte = calculateDte(item.expiry);
          return !isPastWatchlistExpirationDte(rawDte);
        })
        .map(item => ({ ticker: item.ticker, expirationTimestamp: item.expiryTimestamp }));
      const [batchResult, acquired] = await Promise.all([pendingPrices, acquireOptionChains<OptionsChainData>(requestItems, {
        source: explicit ? 'Watchlist:refreshAll' : 'Watchlist:autoRefresh',
        limit: 3,
        signal: controller.signal,
        pendingPrices: { result: pendingPrices, tickerCount: uniqueTickers.length },
        fetchChain: (ticker, timestamp) => fetchOptions(ticker, timestamp, {
          source: explicit ? 'Watchlist:refreshAll' : 'Watchlist:autoRefresh',
          refreshMode,
          signal: controller.signal,
        }),
      })]);
      const nextPriceStatuses = batchResult?.byTicker ?? {};
      const missingTickers = batchResult?.missingTickers ?? [];
      const retainedTickers = batchResult?.retainedTickers ?? [];
      const optionsByKey = acquired.byKey;
      let partialFailure = batchResult == null || batchResult?.staleFallbackUsed === true || missingTickers.length > 0 || retainedTickers.length > 0;

      const refreshed = currentItems.map(item => {
        const key = canonicalOptionChainKey(item.ticker, item.expiryTimestamp);
        const hasRequest = optionsByKey.has(key);
        const optData = optionsByKey.get(key) ?? null;
        if (hasRequest && (optData == null || optData.chainMeta?.staleFallbackUsed === true)) partialFailure = true;
        const ticker = item.ticker.trim().toUpperCase();
        const priceStatus = nextPriceStatuses[ticker];
        const price = batchResult?.data[ticker]?.price ?? null;
        const merged = mergeWatchlistRefreshItem(item, optData, price, hasRequest && (optData == null || optData.chainMeta?.staleFallbackUsed === true), priceStatus?.freshness !== 'fresh');
        if (merged.status === 'quote_inconsistent') partialFailure = true;
        return merged;
      });

      if (!isWatchlistRefreshCurrent(refreshGeneration, refreshGenerationRef.current, controller.signal)) return;
      const stored = markWatchlistItems(refreshed);
      setItems(stored);
      setPriceStatuses(nextPriceStatuses);
      setLastRefreshed(new Date());
      const summaryParts = [
        missingTickers.length ? `${missingTickers.length} unavailable` : null,
        retainedTickers.length ? `${retainedTickers.length} retained` : null,
      ].filter(Boolean);
      setPriceRefreshSummary(summaryParts.length ? `Prices: ${summaryParts.join(' · ')}` : null);
      if (partialFailure) setRefreshError(summaryParts.length ? `Watchlist refresh completed with partial prices. ${summaryParts.join(' · ')}. Saved contracts were preserved.` : 'Watchlist refresh could not be completed. Saved contracts were preserved.');
    } catch {
      if (isWatchlistRefreshCurrent(refreshGeneration, refreshGenerationRef.current, controller.signal)) {
        setRefreshError('Watchlist refresh could not be completed. Saved contracts were preserved.');
      }
    } finally {
      if (refreshGeneration === refreshGenerationRef.current) {
        refreshInFlightRef.current = false;
        if (refreshAbortRef.current === controller) refreshAbortRef.current = null;
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => () => {
    refreshGenerationRef.current += 1;
    refreshAbortRef.current?.abort(new DOMException('Watchlist route closed', 'AbortError'));
    refreshAbortRef.current = null;
    refreshInFlightRef.current = false;
  }, []);

  useEffect(() => {
    if (initialLoadDone.current) return;
    if (items.length === 0) return;
    initialLoadDone.current = true;
    void handleRefresh(false);
  }, [items.length, handleRefresh]);

  const handleRemove = useCallback((id: string) => {
    const updated = removeFromWatchlist(id);
    setItems(updated);
  }, []);

  const handleNoteSave = useCallback((id: string) => {
    const updated = updateWatchlistNote(id, noteText);
    setItems(updated);
    setEditingNote(null);
    setNoteText('');
  }, [noteText]);

  const handleNoteCancel = useCallback((id: string) => {
    noteInputActionRef.current = id;
    setEditingNote(null);
    setNoteText('');
  }, []);

  const handleNoteBlur = useCallback((id: string) => {
    if (noteInputActionRef.current === id) {
      noteInputActionRef.current = null;
      return;
    }
    handleNoteSave(id);
  }, [handleNoteSave]);

  const groupedRows = useMemo(() => buildWatchlistGroups(rows as unknown as WatchlistGroupableRow[], groupMode, sortOverride), [rows, groupMode, sortOverride]);
  const sortedRows = useMemo(() => groupedRows.flatMap(group => group.rows as unknown as LiveRow[]), [groupedRows]);
  const editingRow = editingNote ? rows.find(row => row.id === editingNote) ?? null : null;
  const [exportLoading, setExportLoading] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);

  const handleExport = useCallback(async () => {
    if (items.length === 0 || exportLoading) return;
    setExportLoading(true);
    setExportError(null);
    try {
      const exportData = buildWatchlistExcelExport(sortedRows, openPortfolioContractKeys);
      await downloadWatchlistExcelExport(exportData);
    } catch {
      setExportError('Watchlist export could not be created. Please try again.');
    } finally {
      setExportLoading(false);
    }
  }, [exportLoading, items.length, openPortfolioContractKeys, sortedRows]);

  function handleSort(field: SortField) {
    const nextDirection = sortOverride?.field === field ? (sortOverride.direction === 'asc' ? 'desc' : 'asc') : 'asc';
    setSortField(field);
    setSortDir(nextDirection);
    setSortOverride({ field, direction: nextDirection });
  }

  function handleNominalYieldToggle(show: boolean) {
    setShowNominalYields(show);
    if (!show && sortOverride) {
      const field = annualizedYieldFieldForNominal(sortOverride.field as OptionYieldDisplayField) as SortField;
      setSortField(field);
      setSortOverride({ ...sortOverride, field });
    }
  }

  function handleGroupModeChange(mode: WatchlistGroupMode) {
    setGroupMode(mode);
    setSortOverride(mode === 'none' ? { field: 'dte', direction: 'asc' } : null);
    setSortField('dte');
    setSortDir('asc');
  }

  function handleSortSelection(field: SortField) {
    setSortField(field);
    setSortDir('asc');
    setSortOverride({ field, direction: 'asc' });
  }

  function toggleSortDirection() {
    const direction = sortDir === 'asc' ? 'desc' : 'asc';
    setSortDir(direction);
    setSortOverride(current => ({ field: current?.field ?? sortField, direction }));
  }

  function SortIcon({ field }: { field: SortField }) {
    if (sortField !== field) return null;
    return sortDir === 'asc'
      ? <ChevronUp className="w-3 h-3" style={{ color: 'var(--accent)' }} />
      : <ChevronDown className="w-3 h-3" style={{ color: 'var(--accent)' }} />;
  }

  type WatchlistColumn = { field: SortField; label: string; align: string };
  const quoteColumns: Record<OptionQuoteTableDisplayField, WatchlistColumn> = {
    last: { field: 'last', label: 'Last', align: 'text-right' },
    bid: { field: 'bid', label: 'Bid', align: 'text-right' },
    ask: { field: 'ask', label: 'Ask', align: 'text-right' },
  };
  const yieldColumns: Record<OptionYieldDisplayField, WatchlistColumn> = Object.fromEntries(
    visibleOptionYieldFields(showNominalYields).map(field => [field, { field, label: OPTION_YIELD_DISPLAY_LABELS[field].short, align: 'text-right' }]),
  ) as Record<OptionYieldDisplayField, WatchlistColumn>;
  const columns: WatchlistColumn[] = [
    { field: 'ticker', label: 'Ticker', align: 'text-left' },
    { field: 'strike', label: 'Strike', align: 'text-right' },
    { field: 'expiry', label: 'Expiry', align: 'text-right' },
    ...OPTION_QUOTE_TABLE_DISPLAY_ORDER.map(field => quoteColumns[field]),
    { field: 'delta', label: 'Delta', align: 'text-right' },
    { field: 'moneyness', label: 'Moneyness', align: 'text-right' },
    { field: 'iv', label: 'IV', align: 'text-right' },
    { field: 'lastTradeDate', label: 'Last Trade', align: 'text-right' },
    ...visibleOptionYieldFields(showNominalYields).map(field => yieldColumns[field]),
    { field: 'added', label: 'Added', align: 'text-right' },
  ];
  const mobileWatchlistColumns: MobileFinancialColumn[] = [
    { key: 'ticker', label: 'Ticker', width: 8.25 },
    { key: 'expiry', label: 'Exp', width: 6.25 },
    { key: 'strike', label: 'Strike', width: 6 },
    { key: 'last', label: 'Last', width: 4.5 },
    { key: 'bid', label: 'Bid', width: 4.5 },
    { key: 'ask', label: 'Ask', width: 4.5 },
    { key: 'delta', label: 'Delta', width: 4.5 },
    { key: 'moneyness', label: 'Moneyness', width: 7 },
    { key: 'iv', label: 'IV', width: 4 },
    { key: 'lastTradeDate', label: 'Last Trade', width: 7 },
    { key: 'annYieldLast', label: 'AY Last', width: 5 },
    { key: 'annYieldBid', label: 'AY Bid', width: 5 },
    { key: 'annYieldAsk', label: 'AY Ask', width: 5 },
    ...(showNominalYields ? OPTION_YIELD_DISPLAY_ORDER.filter(isNominalYieldField).map(field => ({ key: field, label: OPTION_YIELD_DISPLAY_LABELS[field].short, width: 5 })) : []),
    { key: 'status', label: 'State', width: 6.5 },
    { key: 'added', label: 'Added', width: 6 },
  ];
  // Yield audit order: OPTION_YIELD_DISPLAY_ORDER.map(field => yieldColumns[field]); visibleYieldFields.map(field => {
  // Legacy sort-field audit: case 'nomYieldLast': aVal = a.nomYieldLast; bVal = b.nomYieldLast; break; case 'annYieldLast': aVal = a.annYieldLast; bVal = b.annYieldLast; break; case 'nomYieldBid': aVal = a.nomYieldBid; bVal = b.nomYieldBid; break; case 'annYieldBid': aVal = a.annYieldBid; bVal = b.annYieldBid; break; case 'nomYieldAsk': aVal = a.nomYieldAsk; bVal = b.nomYieldAsk; break; case 'annYieldAsk': aVal = a.annYieldAsk; bVal = b.annYieldAsk; break;

  if (isPhone && !isPhoneLandscape) {
    return (
      <div className="mobile-route-page mobile-financial-table-route watchlist-page min-h-[100dvh]" style={{ backgroundColor: 'var(--bg)' }}>
        <div className="flex min-h-[52px] items-center gap-2 border-b px-3.5" style={{ borderColor: 'var(--border)', backgroundColor: 'var(--surface)' }}>
          <div className="mr-auto min-w-0"><div className="truncate text-[13px] font-semibold" style={{ color: 'var(--text)' }}>{items.length} saved {items.length === 1 ? 'contract' : 'contracts'}</div><div className="truncate text-[10px]" style={{ color: priceRefreshSummary ? 'var(--yellow)' : 'var(--text-dim)' }}>{priceRefreshSummary ?? (lastRefreshed ? `Refresh completed ${lastRefreshed.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}` : 'Saved snapshots')}</div></div>
          <span className="sr-only" aria-live="polite">Watchlist sorted by {sortField} {sortDir === 'asc' ? 'ascending' : 'descending'}</span>
          <select value={sortField} onChange={event => handleSortSelection(event.target.value as SortField)} className="min-h-11 min-w-0 max-w-[112px] flex-none rounded-lg px-2 text-[12px] outline-none" aria-label="Sort watchlist" style={{ backgroundColor: 'var(--input-bg)', border: '1px solid var(--border)', color: 'var(--text)' }}><option value="dte">DTE</option><option value="ticker">Ticker</option><option value="annYieldBid">AY Bid</option><option value="lastTradeDate">Last Trade</option><option value="strike">Strike</option><option value="delta">Delta</option><option value="iv">IV</option><option value="added">Added</option></select>
          <button type="button" onClick={toggleSortDirection} className="pressable flex h-11 w-11 flex-none items-center justify-center rounded-lg text-sm font-semibold" aria-label={`Sort ${sortDir === 'asc' ? 'descending' : 'ascending'}`} style={{ color: 'var(--accent-light)' }}>{sortDir === 'asc' ? '↑' : '↓'}</button>
          <button type="button" onClick={() => void handleRefresh(true)} disabled={loading || items.length === 0} className="pressable flex h-11 w-11 items-center justify-center rounded-lg disabled:opacity-40" aria-label="Refresh watchlist" style={{ color: 'var(--accent-light)' }}>{loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}</button>
        </div>
        <div className="flex items-center gap-2 border-b px-3.5 py-2" style={{ borderColor: 'var(--border)', backgroundColor: 'var(--surface)' }}>
          <label className="flex min-w-0 flex-1 items-center gap-2 text-[11px]" style={{ color: 'var(--text-muted)' }}>Group by <select value={groupMode} onChange={event => handleGroupModeChange(event.target.value as WatchlistGroupMode)} aria-label="Group watchlist by" className="mobile-control-field min-h-9 min-w-0 flex-1 text-xs"><option value="none">None</option><option value="underlying">Underlying</option><option value="expiry">Expiry</option></select></label>
          <label className="flex min-h-9 items-center gap-1.5 whitespace-nowrap text-[11px]" style={{ color: 'var(--text-muted)' }}><input type="checkbox" checked={showNominalYields} onChange={event => handleNominalYieldToggle(event.target.checked)} aria-label="Show nominal yields" className="rounded" /> NY</label>
          <button type="button" onClick={() => void handleExport()} disabled={exportLoading || items.length === 0} className="pressable inline-flex min-h-9 flex-none items-center gap-1 rounded-lg px-2 text-[11px] disabled:cursor-not-allowed disabled:opacity-40" aria-label="Export watchlist to Excel" aria-busy={exportLoading} data-testid="watchlist-export-excel" style={{ backgroundColor: 'var(--surface-alt)', border: '1px solid var(--border)', color: 'var(--accent-light)' }}>
            {exportLoading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
            Export
          </button>
        </div>
        {refreshError && <div role="alert" className="flex items-start gap-2 border-b px-3.5 py-2 text-[11px]" style={{ borderColor: 'var(--border)', color: 'var(--red)', backgroundColor: 'rgba(239,68,68,0.08)' }}><AlertTriangle className="mt-0.5 h-3.5 w-3.5 flex-none" /><span>{refreshError} Tap refresh to retry.</span></div>}
        {exportError && <div role="alert" className="flex items-start gap-2 border-b px-3.5 py-2 text-[11px]" style={{ borderColor: 'var(--border)', color: 'var(--red)', backgroundColor: 'rgba(239,68,68,0.08)' }}><AlertTriangle className="mt-0.5 h-3.5 w-3.5 flex-none" /><span>{exportError}</span></div>}
        {items.length === 0 ? <div className="px-6 py-16 text-center"><Star className="mx-auto mb-3 h-7 w-7" style={{ color: 'var(--text-dim)' }} /><p className="text-sm font-semibold" style={{ color: 'var(--text)' }}>No saved puts</p><p className="mt-1 text-xs" style={{ color: 'var(--text-muted)' }}>Star a contract from an option chain to save it here.</p></div> : (
          <MobileFinancialTable label="Watchlist contracts" columns={mobileWatchlistColumns} busy={loading}>
            {groupedRows.flatMap(group => [
              groupMode !== 'none' ? <MobileFinancialTableDivider key={`${group.key}-divider`} columns={mobileWatchlistColumns.length}>{groupMode === 'underlying' ? group.label : `${group.label} · ${group.rows.length} saved`}</MobileFinancialTableDivider> : null,
              ...(group.rows as unknown as LiveRow[]).map(row => {
                const openDetails = () => setSelectedOption({ sourceRowKey: row.id, option: optionDetailFromWatchlistRow(row), ticker: row.ticker, expirationLabel: row.expiryFormatted, dte: row.dte, underlyingPrice: row.currentPrice });
                const inOpenPortfolio = isWatchlistContractInOpenPortfolio(row, openPortfolioContractKeys);
                const muted = row.expired || row.status === 'unavailable';
                const tickerPriceStatus = priceStatusLabel(priceStatuses[row.ticker]);
                const freshness = getOptionLastTradeFreshness(row.lastTradeDate);
                const path = buildOptionsPath(row.ticker, row.expiryTimestamp);
                return (
                  <tr key={row.id} className="mobile-financial-table-row" data-overlay-active={selectedOption?.sourceRowKey === row.id || undefined} style={{ opacity: muted ? 0.65 : 1 }} tabIndex={0} aria-label={`Open ${row.ticker} ${row.expiry} ${formatMoney(row.strike)} put details`} onClick={openDetails} onKeyDown={event => {
                    if (event.target !== event.currentTarget) return;
                    if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); openDetails(); }
                  }}>
                    <th scope="row" className="mobile-financial-table-identity">
                      <div className="flex items-center gap-0.5">
                        <Link to={path} state={optionsNavigationState} onClick={event => { event.stopPropagation(); handleOptionsNavigation(event, path); }} className="font-mono font-semibold" style={{ color: 'var(--accent-light)' }}>{row.ticker}</Link>
                        <button type="button" className="mobile-financial-table-action" aria-label={`Remove ${row.ticker} ${row.expiryFormatted} ${formatMoney(row.strike)} put from watchlist`} title="Remove from watchlist" onClick={event => { event.stopPropagation(); handleRemove(row.id); }}>
                          <Star className="h-3.5 w-3.5 fill-current" style={{ color: 'var(--accent-light)' }} />
                        </button>
                        <PortfolioMembershipDot inOpenPortfolio={inOpenPortfolio} />
                        <button type="button" className="mobile-financial-table-action" aria-label={`${row.note ? 'Edit' : 'Add'} note for ${row.ticker}`} title={row.note ? row.note : 'Add note'} onClick={event => { event.stopPropagation(); noteInputActionRef.current = null; setEditingNote(row.id); setNoteText(row.note); }}>
                          <StickyNote className={`h-3.5 w-3.5 ${row.note ? 'fill-current' : ''}`} style={{ color: row.note ? 'var(--accent-light)' : 'var(--text-dim)' }} />
                        </button>
                        {tickerPriceStatus && <span title={tickerPriceStatus} aria-label={tickerPriceStatus} className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: 'var(--yellow)' }} />}
                      </div>
                    </th>
                    <td title={row.dte != null ? `${row.dte} DTE` : undefined}>{row.expiryFormatted}</td>
                    <td><button type="button" onClick={event => { event.stopPropagation(); openDetails(); }} className="font-mono font-semibold underline-offset-2 hover:underline" style={{ color: row.moneynessColor }} aria-label={`Open option details for ${row.ticker} ${formatMoney(row.strike)} put`}>{formatMoney(row.strike)}</button></td>
                    <td>{formatOptionQuoteValue('last', row.last, formatMoney)}</td>
                    <td style={{ color: 'var(--green)' }}>{formatOptionQuoteValue('bid', row.bid, formatMoney)}</td>
                    <td>{formatOptionQuoteValue('ask', row.ask, formatMoney)}</td>
                    <td title={row.deltaSource === 'calculated' && row.deltaModelVersion ? `Calculated Delta · ${row.deltaModelVersion}` : row.deltaSource === 'provider' ? 'Provider Delta' : 'Delta unavailable'} style={{ color: deltaColor(row.delta) }}>{isFiniteNumber(row.delta) ? row.delta.toFixed(2) : '—'}</td>
                    <td style={{ color: row.moneynessColor }} title={row.moneynessState ? row.moneynessState : undefined}>{row.moneynessLabel || '—'}</td>
                    <td style={{ color: ivColor(row.iv) }}>{isFiniteNumber(row.iv) ? `${row.iv.toFixed(1)}%` : '—'}</td>
                    <td title={lastTradeStatusLabel(row.lastTradeDate)} aria-label={formatOptionLastTradeDate(row.lastTradeDate)} style={{ color: freshness.color }}>{formatOptionLastTradeDate(row.lastTradeDate)}</td>
                    <td style={{ color: annYieldColor(row.annYieldLast) }}>{formatPercentValue(row.annYieldLast)}</td>
                    <td style={{ color: annYieldColor(row.annYieldBid) }}>{formatPercentValue(row.annYieldBid)}</td>
                    <td style={{ color: annYieldColor(row.annYieldAsk) }}>{formatPercentValue(row.annYieldAsk)}</td>
                    {showNominalYields && OPTION_YIELD_DISPLAY_ORDER.filter(isNominalYieldField).map(field => <td key={field}>{formatPercentValue(row[field])}</td>)}
                    <td title={row.statusDetail ? `${row.statusLabel} · ${row.statusDetail}` : row.statusLabel} style={{ color: row.statusColor }}>{row.statusLabel}</td>
                    <td style={{ color: 'var(--text-dim)' }}>{formatDate(row.addedAt)}</td>
                  </tr>
                );
              }),
            ])}
          </MobileFinancialTable>
        )}
        {editingRow && <MobileBottomSheet title={`${editingRow.note ? 'Edit' : 'Add'} note for ${editingRow.ticker}`} description="Keep a short reminder with this saved contract." onClose={() => handleNoteCancel(editingRow.id)} footer={<div className="grid grid-cols-2 gap-2"><button type="button" onClick={() => handleNoteCancel(editingRow.id)} className="mobile-sheet-action secondary">Cancel</button><button type="button" onClick={() => handleNoteSave(editingRow.id)} className="mobile-sheet-action primary">Save note</button></div>}>
          <label className="mobile-sheet-label" htmlFor="watchlist-mobile-note">Note</label>
          <input id="watchlist-mobile-note" type="text" value={noteText} onChange={event => setNoteText(event.target.value.slice(0, 60))} onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); handleNoteSave(editingRow.id); } if (event.key === 'Escape') handleNoteCancel(editingRow.id); }} autoFocus className="mobile-control-field w-full text-base" maxLength={60} aria-label={`Note for ${editingRow.ticker}`} />
          <p className="mt-2 text-[11px]" style={{ color: 'var(--text-dim)' }}>{noteText.length}/60</p>
        </MobileBottomSheet>}
        {selectedOption && <ErrorBoundary title="Option sheet unavailable" message="Close it and try again."><Suspense fallback={null}><OptionDetailDrawer option={selectedOption.option} ticker={selectedOption.ticker} expirationLabel={selectedOption.expirationLabel} dte={selectedOption.dte} underlyingPrice={selectedOption.underlyingPrice} onClose={() => setSelectedOption(null)} /></Suspense></ErrorBoundary>}
      </div>
    );
  }

  return (
    <div className="watchlist-page min-h-screen overflow-x-hidden" style={{ backgroundColor: 'var(--bg)' }}>
      <div className="page-frame page-frame--wide watchlist-page__frame">
        <PageHeader
          title="Watchlist"
          description="Saved puts with durable notes and quote snapshots."
          meta={<span className="text-[10px]" style={{ color: 'var(--text-tertiary)' }}>{lastRefreshed ? `Last refreshed ${lastRefreshed.toLocaleString()}` : 'Showing saved snapshots'}</span>}
          actions={(
          <div className="flex flex-wrap items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => void handleExport()}
              disabled={exportLoading || items.length === 0}
              className="pressable button-ghost flex flex-none items-center justify-center gap-1.5 rounded-lg px-3 py-2 text-xs disabled:cursor-not-allowed disabled:opacity-50 min-h-9"
              aria-label="Export watchlist to Excel"
              aria-busy={exportLoading}
              data-testid="watchlist-export-excel"
            >
              {exportLoading ? <Loader2 className="w-3 h-3 animate-spin" /> : <Download className="w-3 h-3" />}
              {exportLoading ? 'Exporting…' : 'Export Excel'}
            </button>
            <button
              type="button"
              onClick={() => void handleRefresh(true)}
              disabled={loading || items.length === 0}
              className="pressable button-primary flex flex-none items-center justify-center gap-1.5 rounded-lg px-3 py-2 text-xs disabled:cursor-not-allowed disabled:opacity-50 min-h-9"
              style={{ backgroundColor: 'var(--accent)' }}
            >
              {loading ? <Loader2 className="w-3 h-3 animate-spin" /> : <RefreshCw className="w-3 h-3" />}
              Refresh All
            </button>
          </div>
          )}
        />
        {refreshError && <div role="alert" className="mb-3 flex items-center gap-2 rounded-lg px-3 py-2 text-xs" style={{ backgroundColor: 'rgba(239,68,68,0.08)', color: 'var(--red)', border: '1px solid rgba(239,68,68,0.24)' }}><AlertTriangle className="h-4 w-4 flex-none" /> <span>{refreshError} Click Refresh All to retry.</span></div>}
        {exportError && <div role="alert" className="mb-3 flex items-center gap-2 rounded-lg px-3 py-2 text-xs" style={{ backgroundColor: 'rgba(239,68,68,0.08)', color: 'var(--red)', border: '1px solid rgba(239,68,68,0.24)' }}><AlertTriangle className="h-4 w-4 flex-none" /> <span>{exportError}</span></div>}

        {items.length > 0 && <div className="mb-3 flex flex-wrap items-center justify-end gap-2" data-testid="watchlist-presentation-controls">
          <label className="flex min-h-9 items-center gap-2 rounded-lg px-2 text-xs" style={{ backgroundColor: 'var(--surface)', border: '1px solid var(--border)', color: 'var(--text-muted)' }}>Group by <select value={groupMode} onChange={event => handleGroupModeChange(event.target.value as WatchlistGroupMode)} aria-label="Group watchlist by" className="rounded px-1.5 py-1 text-xs outline-none" style={{ backgroundColor: 'var(--input-bg)', color: 'var(--text)' }}><option value="none">None</option><option value="underlying">Underlying</option><option value="expiry">Expiry</option></select></label>
          <label className="flex min-h-9 items-center gap-1.5 rounded-lg px-2 text-xs" style={{ backgroundColor: 'var(--surface)', border: '1px solid var(--border)', color: 'var(--text-muted)' }}><input type="checkbox" checked={showNominalYields} onChange={event => handleNominalYieldToggle(event.target.checked)} aria-label="Show nominal yields" className="rounded" /> Show Nominal Yields</label>
        </div>}
        {items.length > 0 && (
          <div className="watchlist-sort-mobile mb-3 grid grid-cols-[1fr_auto] gap-2 md:hidden">
            <select value={sortField} onChange={event => handleSortSelection(event.target.value as SortField)} className="min-h-[44px] min-w-0 rounded-lg px-3 text-base outline-none" aria-label="Sort watchlist" style={{ backgroundColor: 'var(--surface)', color: 'var(--text)', border: '1px solid var(--border)' }}>
              <option value="dte">Days to expiry</option><option value="ticker">Ticker</option><option value="annYieldBid">AY Bid</option><option value="lastTradeDate">Last Trade</option><option value="strike">Strike</option><option value="delta">Delta</option><option value="iv">IV</option><option value="added">Recently added</option>
            </select>
            <button type="button" onClick={toggleSortDirection} className="pressable tap-target rounded-lg px-3 text-xs font-semibold" style={{ backgroundColor: 'var(--surface)', border: '1px solid var(--border)', color: 'var(--text-muted)' }}>{sortDir === 'asc' ? 'Low → High' : 'High → Low'}</button>
          </div>
        )}

        {items.length === 0 ? (
          <div className="text-center py-20">
            <Star className="w-8 h-8 mx-auto mb-3 opacity-30" style={{ color: 'var(--text-muted)' }} />
            <p className="text-sm mb-1" style={{ color: 'var(--text-muted)' }}>No saved puts yet. Star an option to add it to your Watchlist.</p>
            <p className="text-xs" style={{ color: 'var(--text-dim)' }}>Open an options chain and click the star on any strike to save it here.</p>
          </div>
        ) : (
          <>
            <div className="md:hidden space-y-2">
              {sortedRows.map(row => {
                const mutedStyle = row.expired || row.status === 'unavailable' ? { opacity: 0.65 } : {};
                const inOpenPortfolio = isWatchlistContractInOpenPortfolio(row, openPortfolioContractKeys);
                const tickerPriceStatus = priceStatusLabel(priceStatuses[row.ticker]);
                return (
                  <div
                    key={row.id}
                    className="watchlist-mobile-card rounded-xl p-3"
                    style={{ backgroundColor: 'var(--surface)', border: '1px solid var(--border)', ...mutedStyle }}
                  >
                    <div className="flex items-start justify-between gap-3">
                      <Link
                        to={buildOptionsPath(row.ticker, row.expiryTimestamp)}
                        state={optionsNavigationState}
                        onClick={event => handleOptionsNavigation(event, buildOptionsPath(row.ticker, row.expiryTimestamp))}
                        className="min-w-0 text-left"
                      >
                        <div className="font-mono text-lg font-bold" style={{ color: 'var(--accent-light)' }}>{row.ticker}</div>
                        <div className="text-xs font-mono" style={{ color: 'var(--text-muted)' }}>
                          {row.expiryFormatted} {isFiniteNumber(row.dte) ? `(${row.dte} DTE)` : ''}
                        </div>
                      </Link>
                      <div className="flex items-center gap-2 flex-shrink-0">
                        <span
                          className="watchlist-status inline-flex items-center gap-1 text-[9px] font-bold px-1.5 py-0.5 rounded"
                          data-status={row.status}
                          style={{ color: row.statusColor, backgroundColor: 'var(--surface-alt)', border: '1px solid var(--border)' }}
                        >
                          {(row.status === 'refresh_failed' || row.status === 'unavailable') && <AlertTriangle className="w-3 h-3" />}
                          {row.statusLabel}
                        </span>
                        {tickerPriceStatus && <span className="text-[9px]" style={{ color: 'var(--yellow)' }} title={tickerPriceStatus}>{tickerPriceStatus}</span>}
                        <button
                          onClick={event => {
                            event.stopPropagation();
                            handleRemove(row.id);
                          }}
                          aria-label={`Remove ${row.ticker} ${row.expiryFormatted} ${formatMoney(row.strike)} put from watchlist`}
                          className="watchlist-remove min-h-[44px] min-w-[44px] flex items-center justify-center rounded-lg transition-opacity hover:opacity-75 pressable"
                          title="Remove from watchlist"
                          style={{ backgroundColor: 'var(--surface-alt)', border: '1px solid var(--border)' }}
                        >
                          <Star className="w-4 h-4 fill-current" style={{ color: 'var(--accent-light)' }} />
                        </button>
                        <PortfolioMembershipDot inOpenPortfolio={inOpenPortfolio} />
                      </div>
                    </div>

                    <div className="grid grid-cols-2 gap-x-3 gap-y-2 mt-3 text-xs">
                      <div>
                        <div className="text-[10px] uppercase tracking-wider" style={{ color: 'var(--text-dim)' }}>Strike</div>
                        <button
                          type="button"
                          onClick={() => setSelectedOption({ sourceRowKey: row.id,
                            option: optionDetailFromWatchlistRow(row),
                            ticker: row.ticker,
                            expirationLabel: row.expiryFormatted,
                            dte: row.dte,
                            underlyingPrice: row.currentPrice,
                          })}
                          className="font-mono underline-offset-2 hover:underline transition-opacity hover:opacity-85"
                          style={{ color: 'var(--text)' }}
                          title="Open option details"
                          aria-label={`Open option details for ${row.ticker} ${formatMoney(row.strike)} put`}
                        >
                          {formatMoney(row.strike)}
                        </button>
                      </div>
                      <div className="text-right">
                        <div className="text-[10px] uppercase tracking-wider" style={{ color: 'var(--text-dim)' }}>Price</div>
                        <div className="font-mono" style={{ color: tickerPriceStatus ? 'var(--yellow)' : 'var(--text)' }} title={tickerPriceStatus ?? undefined}>{formatMoney(row.currentPrice)}</div>
                      </div>
                      <div>
                        <div className="text-[10px] uppercase tracking-wider" style={{ color: 'var(--text-dim)' }}>Last / Bid / Ask</div>
                        <div className="font-mono" style={{ color: 'var(--text)' }}>{formatOptionQuoteValue('last', row.last, formatMoney)} / {formatOptionQuoteValue('bid', row.bid, formatMoney)} / {formatOptionQuoteValue('ask', row.ask, formatMoney)}</div>
                      </div>
                      <div className="text-right">
                        <div className="text-[10px] uppercase tracking-wider" style={{ color: 'var(--text-dim)' }}>Ann Yld Bid</div>
                        <div className="font-mono font-medium" style={{ color: annYieldColor(row.annYieldBid) }}>{formatPercentValue(row.annYieldBid)}</div>
                      </div>
                      <div>
                        <div className="text-[10px] uppercase tracking-wider" style={{ color: 'var(--text-dim)' }}>Moneyness</div>
                        <div className="font-mono" style={{ color: row.moneynessColor }}>{row.moneynessLabel}</div>
                      </div>
                      <div className="text-right">
                        <div className="text-[10px] uppercase tracking-wider" style={{ color: 'var(--text-dim)' }}>Delta / IV</div>
                        <div className="font-mono" style={{ color: 'var(--text)' }}>
                          {isFiniteNumber(row.delta) ? row.delta.toFixed(2) : '—'} / {isFiniteNumber(row.iv) ? row.iv.toFixed(1) + '%' : '—'}
                        </div>
                      </div>
                      <div className="col-span-2 text-[10px] font-mono" style={{ color: 'var(--text-dim)' }}>Last Trade {formatOptionLastTradeDate(row.lastTradeDate)}{showNominalYields && <> · NY L/B/A {formatPercentValue(row.nomYieldLast)} / {formatPercentValue(row.nomYieldBid)} / {formatPercentValue(row.nomYieldAsk)}</>}</div>
                    </div>

                    <div className="watchlist-note-cell mt-3 pt-2" style={{ borderTop: '1px solid var(--border)' }}>
                      {editingNote === row.id ? (
                        <input
                          type="text"
                          value={noteText}
                          onChange={event => setNoteText(event.target.value.slice(0, 60))}
                          onBlur={() => handleNoteSave(row.id)}
                          onKeyDown={event => {
                            if (event.key === 'Enter') handleNoteSave(row.id);
                            if (event.key === 'Escape') {
                              setEditingNote(null);
                              setNoteText('');
                            }
                          }}
                          autoFocus
                          className="w-full bg-transparent text-base outline-none border-b"
                          style={{ color: 'var(--text)', borderColor: 'var(--accent)' }}
                          maxLength={60}
                        />
                      ) : (
                        <button
                          onClick={() => {
                            setEditingNote(row.id);
                            setNoteText(row.note);
                          }}
                          className="w-full min-h-[40px] text-left text-xs"
                          style={{ color: row.note ? 'var(--text-secondary)' : 'var(--text-dim)' }}
                        >
                          {row.note || 'Add note...'}
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>

          <div className="watchlist-table-surface hidden md:block rounded-xl overflow-hidden" style={{ backgroundColor: 'var(--surface)', border: '1px solid var(--border)' }}>
            <div className="watchlist-table-toolbar">
              <div><h2>Saved contracts</h2><p>Quotes, yield context, and the next review note.</p></div>
              <div className="watchlist-table-toolbar__meta"><span className="watchlist-table-scroll-hint">Scroll for status &amp; notes →</span><span>{sortedRows.length} saved</span></div>
            </div>
            <div onScroll={updateFinancialTableScroll} className="financial-table-scroll watchlist-table-scroll overflow-x-auto max-w-full overscroll-contain" tabIndex={0} aria-label="Saved contracts table. Scroll horizontally for status and notes.">
              <table className="financial-table min-w-max w-full text-[11px]">
                <thead className="sticky top-0 z-10">
                  <tr style={{ backgroundColor: 'var(--surface-alt)', borderBottom: '1px solid var(--border)' }}>
                    <th className="watchlist-actions-column px-1.5 py-1 text-[9px] uppercase tracking-wider font-medium" style={{ color: 'var(--text-muted)' }}></th>
                    {columns.map(col => (
                      <th
                        key={col.field}
                        aria-sort={sortField === col.field ? sortDir === 'asc' ? 'ascending' : 'descending' : 'none'}
                        className={`px-1.5 py-1 text-[9px] uppercase tracking-wider font-medium select-none whitespace-nowrap ${col.align}`}
                        style={{ color: 'var(--text-muted)' }}
                      >
                        <button
                          type="button"
                          onClick={() => handleSort(col.field)}
                          className="inline-flex min-h-8 items-center gap-0.5 rounded px-1 text-inherit hover:text-[var(--text)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--accent)]"
                          aria-label={`${col.label}; sort ${sortField === col.field && sortDir === 'asc' ? 'descending' : 'ascending'}`}
                        >
                          {col.label}
                          <SortIcon field={col.field} />
                        </button>
                      </th>
                    ))}
                    <th className="px-1.5 py-1 text-[9px] uppercase tracking-wider font-medium text-left whitespace-nowrap" style={{ color: 'var(--text-muted)' }}>State</th>
                    <th className="px-1.5 py-1 text-[9px] uppercase tracking-wider font-medium text-left min-w-[180px]" style={{ color: 'var(--text-muted)' }}>Note</th>
                  </tr>
                </thead>
                <tbody>
                  {sortedRows.map((row, idx) => {
                    const bgStyle = idx % 2 !== 0 ? { backgroundColor: 'var(--row-alt)' } : {};
                    const mutedStyle = row.expired || row.status === 'unavailable' ? { opacity: 0.65 } : {};
                    const inOpenPortfolio = isWatchlistContractInOpenPortfolio(row, openPortfolioContractKeys);
                    const tickerPriceStatus = priceStatusLabel(priceStatuses[row.ticker]);
                    const group = groupedRows.find(candidate => candidate.rows.some(candidateRow => candidateRow.id === row.id));
                    const groupStart = group?.rows[0]?.id === row.id;

                    return (
                      <Fragment key={row.id}>
                      {groupMode !== 'none' && groupStart && <tr className="watchlist-group-header" style={{ backgroundColor: 'var(--surface-alt)', borderBottom: '1px solid var(--border)' }}><th colSpan={columns.length + 3} className="px-2 py-1 text-left text-[10px] font-semibold uppercase tracking-wider" style={{ color: 'var(--text-muted)' }}>{groupMode === 'underlying' ? group?.label : `${group?.label} · ${group?.rows.length} saved`}</th></tr>}
                      <tr data-overlay-active={selectedOption?.sourceRowKey === row.id || undefined} className="transition-colors" style={{ borderBottom: '1px solid var(--border)', ...bgStyle }}>
                        <td className="watchlist-actions-column px-1.5 py-0.5 text-center" style={mutedStyle}>
                          <div className="watchlist-actions-cell__content">
                          <button
                            type="button"
                            onClick={event => {
                              event.stopPropagation();
                              handleRemove(row.id);
                            }}
                            aria-label={`Remove ${row.ticker} ${row.expiryFormatted} ${formatMoney(row.strike)} put from watchlist`}
                            className="watchlist-remove transition-opacity hover:opacity-75 pressable min-h-[28px] min-w-[28px] flex items-center justify-center rounded"
                            title="Remove from watchlist"
                          >
                            <Star className="w-3.5 h-3.5 fill-current" style={{ color: 'var(--accent-light)' }} />
                          </button>
                          <PortfolioMembershipDot inOpenPortfolio={inOpenPortfolio} />
                          </div>
                        </td>
                        <td className="watchlist-ticker-cell px-1.5 py-0.5 text-left whitespace-nowrap" style={mutedStyle}>
                          <Link
                          to={buildOptionsPath(row.ticker, row.expiryTimestamp)}
                          state={optionsNavigationState}
                          onClick={event => handleOptionsNavigation(event, buildOptionsPath(row.ticker, row.expiryTimestamp))}
                            className="inline-flex items-center font-mono font-bold hover:opacity-80 transition-opacity min-h-[28px]"
                            style={{ color: 'var(--accent-light)' }}
                          >
                            {row.ticker}{tickerPriceStatus && <span className="ml-1 inline-block h-1.5 w-1.5 rounded-full" title={tickerPriceStatus} aria-label={tickerPriceStatus} style={{ backgroundColor: 'var(--yellow)' }} />}
                          </Link>
                        </td>
                        <td className="px-1.5 py-0.5 text-right font-mono tabular-nums whitespace-nowrap" style={mutedStyle}>
                          <button
                            type="button"
                            onClick={() => setSelectedOption({ sourceRowKey: row.id,
                              option: optionDetailFromWatchlistRow(row),
                              ticker: row.ticker,
                              expirationLabel: row.expiryFormatted,
                              dte: row.dte,
                              underlyingPrice: row.currentPrice,
                            })}
                            className="underline-offset-2 hover:underline transition-opacity hover:opacity-85"
                            title="Open option details"
                            aria-label={`Open option details for ${row.ticker} ${formatMoney(row.strike)} put`}
                          >
                            {formatMoney(row.strike)}
                          </button>
                        </td>
                        <td className="px-1.5 py-0.5 text-right font-mono tabular-nums whitespace-nowrap" style={mutedStyle}>
                          {row.expiryFormatted} {isFiniteNumber(row.dte) ? `(${row.dte} DTE)` : ''}
                        </td>
                        {OPTION_QUOTE_TABLE_DISPLAY_ORDER.map(field => <td key={field} className="px-1.5 py-0.5 text-right font-mono tabular-nums whitespace-nowrap" style={mutedStyle} title={OPTION_QUOTE_DISPLAY_LABELS[field]}>{formatOptionQuoteValue(field, row[field], formatMoney)}</td>)}
                        <td className="px-1.5 py-0.5 text-right font-mono tabular-nums whitespace-nowrap" style={{ ...mutedStyle, color: deltaColor(row.delta) }} title={row.deltaSource === 'calculated' && row.deltaModelVersion ? `Calculated Delta · ${row.deltaModelVersion}` : row.deltaSource === 'provider' ? 'Provider Delta' : 'Delta unavailable'}>
                          <span className="block">{isFiniteNumber(row.delta) ? row.delta.toFixed(2) : '—'}</span>
                        </td>
                        <td className="px-1.5 py-0.5 text-right font-mono tabular-nums whitespace-nowrap" style={{ ...mutedStyle, color: row.moneynessColor }}>{row.moneynessLabel}</td>
                        <td className="px-1.5 py-0.5 text-right font-mono tabular-nums whitespace-nowrap" style={{ ...mutedStyle, color: ivColor(row.iv) }}>{isFiniteNumber(row.iv) ? row.iv.toFixed(1) + '%' : '—'}</td>
                        <td className="px-1.5 py-0.5 text-right font-mono tabular-nums whitespace-nowrap" style={{ ...mutedStyle, color: getOptionLastTradeFreshness(row.lastTradeDate).color }} title={lastTradeStatusLabel(row.lastTradeDate)}>
                          <span className="block">{formatOptionLastTradeDate(row.lastTradeDate)}</span>
                        </td>
                        {visibleOptionYieldFields(showNominalYields).map(field => {
                          const value = row[field];
                          const nominal = isNominalYieldField(field);
                          return <td key={field} className={`px-1.5 py-0.5 text-right font-mono tabular-nums whitespace-nowrap ${nominal ? '' : 'font-medium'}`} style={nominal ? mutedStyle : { ...mutedStyle, color: annYieldColor(value) }}>{formatPercentValue(value)}</td>;
                        })}
                        <td className="px-1.5 py-0.5 text-right text-[10px] whitespace-nowrap" style={{ ...mutedStyle, color: 'var(--text-dim)' }}>{formatDate(row.addedAt)}</td>
                        <td className="px-1.5 py-0.5 text-left whitespace-nowrap" style={mutedStyle}>
                          <div className="watchlist-state" title={row.statusDetail ? `${row.statusLabel} · ${row.statusDetail}` : row.statusLabel}>
                            <span className="watchlist-status inline-flex items-center rounded px-1.5 py-0.5 text-[9px] font-semibold" data-status={row.status} style={{ color: row.statusColor }}>{row.statusLabel}</span>
                          </div>
                        </td>
                        <td className="watchlist-note-cell px-1.5 py-0.5 text-left min-w-[180px] max-w-[260px]" style={mutedStyle}>
                          {editingNote === row.id ? (
                            <input
                              type="text"
                              value={noteText}
                              onChange={event => setNoteText(event.target.value.slice(0, 60))}
                              onBlur={() => handleNoteBlur(row.id)}
                              onKeyDown={event => {
                                if (event.key === 'Enter') {
                                  noteInputActionRef.current = row.id;
                                  handleNoteSave(row.id);
                                }
                                if (event.key === 'Escape') handleNoteCancel(row.id);
                              }}
                              autoFocus
                              className="w-full bg-transparent text-xs outline-none border-b"
                              style={{ color: 'var(--text)', borderColor: 'var(--accent)' }}
                              maxLength={60}
                              aria-label={`Note for ${row.ticker}`}
                            />
                          ) : (
                            <button
                              type="button"
                              onClick={() => {
                                noteInputActionRef.current = null;
                                setEditingNote(row.id);
                                setNoteText(row.note);
                              }}
                              aria-label={`${row.note ? 'Edit' : 'Add'} note for ${row.ticker}`}
                              className="watchlist-note rounded text-left text-xs hover:opacity-80 transition-opacity focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--accent)]"
                              style={{ color: row.note ? 'var(--text-secondary)' : 'var(--text-dim)' }}
                            >
                              {row.note || 'Add note...'}
                            </button>
                          )}
                        </td>
                      </tr>
                      </Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
          </>
        )}

        <footer className="mt-8 pb-6 text-center">
          <p className="text-xs" style={{ color: 'var(--text-dim)' }}>Data delayed up to 15 minutes. Not financial advice.</p>
        </footer>
      </div>
      {selectedOption && (
        <ErrorBoundary title="Option drawer unavailable" message="The option detail drawer could not render. Close it and try again.">
          <Suspense fallback={null}>
            <OptionDetailDrawer
              option={selectedOption.option}
              ticker={selectedOption.ticker}
              expirationLabel={selectedOption.expirationLabel}
              dte={selectedOption.dte}
              underlyingPrice={selectedOption.underlyingPrice}
              onClose={() => setSelectedOption(null)}
            />
          </Suspense>
        </ErrorBoundary>
      )}
    </div>
  );
}
