import { updateFinancialTableScroll } from '../lib/financialTableScroll';
import { lazy, Suspense, useState, useMemo, useCallback, useRef, useEffect } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { ETF_LIST } from '../lib/etfs';
import type { ETFInfo } from '../lib/types';
import { fetchSparklineResult, formatPrice, formatNumber } from '../lib/api';
import { formatDateTime, formatOptionLastTradeDate } from '../lib/format';
import { CALCULATED_PUT_DELTA_MODEL } from '../lib/putDelta';
import type { SparklineData } from '../lib/api';
import { getExpirationsCache, setExpirationsCache } from '../lib/cache';
import { createLatestScreenerScanGate, emptyScreenerCoverage, fetchScreenerExpirations, retryFailedScreenerBatches, runScreenerBatchScan, screenerDatasetScopeKey, type ScreenerCoverage, type ScreenerScanResult } from '../lib/screenerAcquisition';
import type { EvidenceFreshness } from '../lib/evidence';
import { applyScreenerFilters, buildScreenerRows, type ScreenerRow } from '../lib/screenerRows';
import { calculateDte } from '../lib/optionMetrics';
import { getOptionLastTradeFreshness } from '../lib/optionLastTradeFreshness';
import SparklineChart from '../components/SparklineChart';
import ExpirationFilter, { buildExpirationOptions, formatExpirationDropdownLabel } from '../components/ExpirationFilter';
import ErrorBoundary from '../components/ErrorBoundary';
import type { OptionDetail } from '../components/OptionDetailDrawer';
import { Search, X, ChevronUp, ChevronDown, Loader2, AlertTriangle, RefreshCw, SlidersHorizontal } from 'lucide-react';
import { useResponsiveMode } from '../lib/responsive';
import MobileBottomSheet from '../components/mobile/MobileBottomSheet';
import MobileFinancialTable, { type MobileFinancialColumn } from '../components/mobile/MobileFinancialTable';
import { annualizedYieldFieldForNominal, OPTION_QUOTE_TABLE_DISPLAY_ORDER, OPTION_YIELD_DISPLAY_LABELS, OPTION_YIELD_DISPLAY_ORDER, formatOptionQuoteValue, isNominalYieldField, visibleOptionYieldFields, type OptionQuoteTableDisplayField, type OptionYieldDisplayField } from '../lib/optionQuoteDisplay';
import { compareNullableValue } from '../lib/metricValue';
import { PageHeader } from '../components/ui/PageHeader';
import { SCREENER_CHUNKS } from '../../shared/screenerUniverse.js';
import { buildOptionsPath, createOptionsNavigationState, resolveOptionsReturnOrigin, type OptionsNavigationState, type ScreenerOriginPresentation } from '../lib/optionsNavigation';
import { shortPutMoneynessPresentation } from '../lib/moneynessPresentation';
import { useBlockingOverlayBehavior } from '../lib/blockingOverlay';
import { formatScreenerDelta } from '../lib/screenerPresentation';

const OptionDetailDrawer = lazy(() => import('../components/OptionDetailDrawer'));
const FULL_SCAN_BATCH_COUNT = SCREENER_CHUNKS.length;

type ScreenerSortField = 'ticker' | 'price' | 'expDate' | 'strike' | 'moneyness' | 'delta' | 'bid' | 'last' | 'ask' | 'iv' | 'lastTradeDate' | 'nomYieldBid' | 'nomYieldAsk' | 'nomYieldLast' | 'annYieldBid' | 'annYieldAsk' | 'annYieldLast' | 'volume' | 'openInterest' | 'volOI' | 'ivVsRealizedRange';
type SortDir = 'asc' | 'desc';

interface ScreenerCriteria {
  selectedETFs: ETFInfo[];
  expFilter: string;
  deltaFilter: string;
  moneynessFilter: string;
  yieldFilter: string;
  yieldLastFilter: string;
  oiFilter: string;
  volFilter: string;
  ivVsRealizedRangeFilter: string;
  recentTradesOnly: boolean;
}

interface DrawerSelection {
  sourceRowKey: string;
  option: OptionDetail;
  ticker: string;
  expirationLabel: string;
  dte: number | null;
  underlyingPrice: number | null;
}

interface ScreenerReturnSnapshot {
  viewSignature: string;
  rawRows: ScreenerRow[];
  criteria: ScreenerCriteria;
  lastLoadedCriteria: ScreenerCriteria;
  availableExps: { date: number; label: string; dte: number }[];
  datesLoaded: boolean;
  datasetObservedAt: number | null;
  datasetFreshness: EvidenceFreshness;
  scanFailureCount: number;
  coverage: ScreenerCoverage;
  loadError: string | null;
  sortField: ScreenerSortField;
  sortDir: SortDir;
  scrollY: number;
}

let latestScreenerReturnSnapshot: ScreenerReturnSnapshot | null = null;

function saveScreenerReturnSnapshot(snapshot: ScreenerReturnSnapshot): void {
  latestScreenerReturnSnapshot = snapshot;
}

function consumeScreenerReturnSnapshot(viewSignature: string): ScreenerReturnSnapshot | null {
  const snapshot = latestScreenerReturnSnapshot;
  latestScreenerReturnSnapshot = null;
  return snapshot?.viewSignature === viewSignature ? snapshot : null;
}

function normalizeAvailableExpirations(expirations: Array<{ date: number; label: string; dte: number }>): { date: number; label: string; dte: number }[] {
  return expirations
    .map(expiration => {
      const dte = calculateDte(expiration.date);
      return dte == null || dte < 0 ? null : { ...expiration, dte };
    })
    .filter((expiration): expiration is { date: number; label: string; dte: number } => expiration != null)
    .sort((left, right) => left.date - right.date);
}

// --- Filter options ---

const DELTA_OPTIONS = [
  { value: 'all', label: 'All' },
  { value: 'below_0.05', label: 'Below 0.05' },
  { value: 'below_0.10', label: 'Below 0.10' },
  { value: 'below_0.15', label: 'Below 0.15' },
  { value: 'below_0.20', label: 'Below 0.20' },
  { value: 'below_0.25', label: 'Below 0.25' },
  { value: 'below_0.30', label: 'Below 0.30' },
  { value: 'below_0.40', label: 'Below 0.40' },
  { value: 'delta_0.05_to_0.10', label: '0.05 to 0.10' },
  { value: '0.05_to_0.15', label: '0.05 to 0.15' },
  { value: '0.10_to_0.20', label: '0.10 to 0.20' },
  { value: '0.15_to_0.25', label: '0.15 to 0.25' },
  { value: '0.20_to_0.30', label: '0.20 to 0.30' },
  { value: '0.30_to_0.50', label: '0.30 to 0.50' },
  { value: 'above_0.50', label: 'Above 0.50' },
];

const MONEYNESS_OPTIONS = [
  { value: 'all', label: 'All' },
  { value: 'otm_only', label: 'OTM Only' },
  { value: 'itm_only', label: 'ITM Only' },
  { value: '5+_otm', label: '5%+ OTM' },
  { value: '10+_otm', label: '10%+ OTM' },
  { value: '15+_otm', label: '15%+ OTM' },
  { value: '20+_otm', label: '20%+ OTM' },
  { value: '25+_otm', label: '25%+ OTM' },
  { value: '30+_otm', label: '30%+ OTM' },
  { value: '40+_otm', label: '40%+ OTM' },
  { value: '50+_otm', label: '50%+ OTM' },
  { value: '60+_otm', label: '60%+ OTM' },
  { value: '0-10_otm', label: '0-10% OTM' },
  { value: '10-20_otm', label: '10-20% OTM' },
  { value: '20-30_otm', label: '20-30% OTM' },
  { value: '30-40_otm', label: '30-40% OTM' },
  { value: '40-50_otm', label: '40-50% OTM' },
  { value: '50-60_otm', label: '50-60% OTM' },
  { value: 'any_itm', label: 'Any ITM' },
  { value: '0-10_itm', label: '0-10% ITM' },
  { value: '10+_itm', label: '10%+ ITM' },
];

const YIELD_OPTIONS = [
  { value: 'all', label: 'All' },
  { value: '>5', label: '>5%' },
  { value: '5_to_10', label: '5-10%' },
  { value: '5_to_15', label: '5-15%' },
  { value: '>10', label: '>10%' },
  { value: '10_to_15', label: '10-15%' },
  { value: '10_to_20', label: '10-20%' },
  { value: '>15', label: '>15%' },
  { value: '15_to_20', label: '15-20%' },
  { value: '>20', label: '>20%' },
  { value: '>30', label: '>30%' },
  { value: '>50', label: '>50%' },
  { value: '>75', label: '>75%' },
  { value: '>100', label: '>100%' },
];

const OI_OPTIONS = [
  { value: 'all', label: 'All' },
  { value: '>10', label: '>10' },
  { value: '>25', label: '>25' },
  { value: '>50', label: '>50' },
  { value: '>100', label: '>100' },
  { value: '>250', label: '>250' },
  { value: '>500', label: '>500' },
];

const VOL_OPTIONS = [
  { value: 'all', label: 'All' },
  { value: '>0', label: '>0 (has volume)' },
  { value: '>10', label: '>10' },
  { value: '>25', label: '>25' },
  { value: '>50', label: '>50' },
  { value: '>100', label: '>100' },
];

const IV_VS_REALIZED_RANGE_OPTIONS = [
  { value: 'all', label: 'All' },
  { value: 'below_20', label: 'Below 20%' },
  { value: 'below_40', label: 'Below 40%' },
  { value: 'below_60', label: 'Below 60%' },
  { value: 'above_50', label: 'Above 50%' },
  { value: 'above_70', label: 'Above 70%' },
  { value: 'above_80', label: 'Above 80%' },
  { value: 'above_90', label: 'Above 90%' },
  { value: '20_to_50', label: '20% to 50%' },
  { value: '50_to_80', label: '50% to 80%' },
];

// --- Helpers ---

function optionDetailFromScreenerRow(row: ScreenerRow): OptionDetail {
  return {
    strike: row.strike,
    last: row.last,
    lastTradeDate: row.lastTradeDate,
    bid: row.bid,
    ask: row.ask,
    delta: row.delta,
    deltaSource: row.deltaSource,
    deltaModelVersion: row.deltaSource === 'calculated' ? CALCULATED_PUT_DELTA_MODEL.version : null,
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
    integrityStatus: row.integrityStatus,
    integrityReasonCodes: row.integrityReasonCodes,
  };
}

function selectedEtfKey(etfs: ETFInfo[]): string {
  if (etfs.length === 0 || etfs.length === ETF_LIST.length) return '__ALL__';
  return etfs.map(etf => etf.ticker).sort().join('|');
}

function optionLabel(options: { value: string; label: string }[], value: string): string {
  return options.find(option => option.value === value)?.label ?? value;
}

function deltaColor(d: number | null): string {
  if (d == null || !Number.isFinite(d)) return 'var(--text-dim)';
  const abs = Math.abs(d);
  if (abs >= 0.7) return '#dc2626';
  if (abs >= 0.5) return '#ef4444';
  if (abs >= 0.3) return '#f97316';
  if (abs >= 0.15) return '#eab308';
  return 'var(--text-muted)';
}

function annYieldColor(y: number | null): string {
  if (y == null) return 'var(--text-dim)';
  if (y > 50) return 'var(--green)';
  if (y >= 25) return 'var(--orange)';
  if (y >= 10) return 'var(--yellow)';
  return 'var(--text-muted)';
}

function ivColor(iv: number | null): string {
  if (iv == null) return 'var(--text-dim)';
  if (iv < 50) return 'var(--green)';
  if (iv < 100) return 'var(--yellow)';
  if (iv < 150) return 'var(--orange)';
  return 'var(--red)';
}

function ivVsRealizedRangeColor(value: number): string {
  if (value >= 70) return 'var(--red)';
  if (value >= 50) return 'var(--orange)';
  if (value >= 30) return 'var(--yellow)';
  return 'var(--green)';
}

function vixColor(vix: number): string {
  if (vix < 15) return 'var(--green)';
  if (vix < 20) return 'var(--yellow)';
  if (vix < 30) return 'var(--orange)';
  return 'var(--red)';
}

function vixLabel(vix: number): { text: string; color: string } {
  if (vix < 15) return { text: 'Low', color: 'var(--green)' };
  if (vix < 20) return { text: 'Moderate', color: 'var(--yellow)' };
  if (vix < 30) return { text: 'Elevated', color: 'var(--orange)' };
  return { text: 'High', color: 'var(--red)' };
}

// --- Component ---

export default function ScreenerPage() {
  const { isPhone, isPhoneLandscape } = useResponsiveMode();
  const location = useLocation();

  // Filters — default expiry to ≤30 DTE (Opt 3)
  const [selectedETFs, setSelectedETFs] = useState<ETFInfo[]>([]);
  const [etfSearch, setEtfSearch] = useState('');
  const [showEtfDropdown, setShowEtfDropdown] = useState(false);
  const [expFilter, setExpFilter] = useState('lte_30dte');
  const [availableExps, setAvailableExps] = useState<{ date: number; label: string; dte: number }[]>([]);
  const [datesLoaded, setDatesLoaded] = useState(false);
  const [loadingDates, setLoadingDates] = useState(false);
  const [deltaFilter, setDeltaFilter] = useState('all');
  const [moneynessFilter, setMoneynessFilter] = useState('all');
  const [yieldFilter, setYieldFilter] = useState('all');
  const [yieldLastFilter, setYieldLastFilter] = useState('all');
  const [oiFilter, setOiFilter] = useState('all');
  const [volFilter, setVolFilter] = useState('all');
  const [ivVsRealizedRangeFilter, setIvVsRealizedRangeFilter] = useState('all');
  const [recentTradesOnly, setRecentTradesOnly] = useState(true);
  const [showNominalYields, setShowNominalYields] = useState(false);
  const [showVolOI, setShowVolOI] = useState(false);
  const [mobileFiltersOpen, setMobileFiltersOpen] = useState(false);

  // Data state
  const [rows, setRows] = useState<ScreenerRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [lastLoadedCriteria, setLastLoadedCriteria] = useState<ScreenerCriteria | null>(null);
  const [progress, setProgress] = useState({ current: 0, total: 0 });
  const [datasetObservedAt, setDatasetObservedAt] = useState<number | null>(null);
  const [datasetFreshness, setDatasetFreshness] = useState<EvidenceFreshness>('unavailable');
  const [coverage, setCoverage] = useState<ScreenerCoverage>(() => emptyScreenerCoverage());
  const [slowWarning, setSlowWarning] = useState(false);
  const [scanFailureCount, setScanFailureCount] = useState(0);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [retryState, setRetryState] = useState<{ criteria: ScreenerCriteria; acquired: ScreenerScanResult } | null>(null);
  const [selectedOption, setSelectedOption] = useState<DrawerSelection | null>(null);

  // Confirmation dialog
  const [showConfirm, setShowConfirm] = useState(false);

  // Sort
  const [sortField, setSortField] = useState<ScreenerSortField>('annYieldBid');
  const [sortDir, setSortDir] = useState<SortDir>('desc');

  // Raw rows support network-free changes to non-structural filters.
  const rawRowsRef = useRef<ScreenerRow[]>([]);
  const scanGateRef = useRef(createLatestScreenerScanGate());
  const scanInFlightRef = useRef(false);
  const confirmOverlayRef = useRef<HTMLDivElement | null>(null);
  const confirmPanelRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => () => scanGateRef.current.cancel(), []);
  useBlockingOverlayBehavior({
    isOpen: showConfirm && !isPhone,
    panelRef: confirmPanelRef,
    overlayRef: confirmOverlayRef,
    onEscape: () => setShowConfirm(false),
  });

  // VIX data — manual refresh only
  const [vixData, setVixData] = useState<SparklineData | null>(null);
  const [vixLoading, setVixLoading] = useState(true);
  const [vixEvidence, setVixEvidence] = useState<{
    freshness: 'fresh' | 'stale' | 'expired';
    source: 'memory' | 'persistent' | 'network' | 'stale-fallback';
    observedAt: number;
    cachedAt?: number;
    staleFallbackUsed: boolean;
  } | null>(null);
  const vixAbortRef = useRef<AbortController | null>(null);

  const loadVix = useCallback(async () => {
    vixAbortRef.current?.abort(new DOMException('Superseded Screener VIX request', 'AbortError'));
    const controller = new AbortController();
    vixAbortRef.current = controller;
    setVixLoading(true);
    try {
      const result = await fetchSparklineResult('^VIX', { signal: controller.signal });
      if (controller.signal.aborted) return;
      setVixData(result.data);
      setVixEvidence({ freshness: result.freshness, source: result.source, observedAt: result.observedAt, cachedAt: result.cachedAt, staleFallbackUsed: result.staleFallbackUsed });
    } catch { /* ignore */ }
    if (vixAbortRef.current === controller) {
      vixAbortRef.current = null;
      setVixLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadVix();
    return () => {
      vixAbortRef.current?.abort(new DOMException('Screener route closed', 'AbortError'));
      vixAbortRef.current = null;
    };
  }, [loadVix]);

  const vixLineColor = vixData ? vixColor(vixData.price) : 'var(--yellow)';
  const vixStatus = vixData ? vixLabel(vixData.price) : { text: '', color: '' };
  const vixEvidenceLabel = !vixData
    ? 'Unavailable'
    : vixEvidence?.staleFallbackUsed || vixEvidence?.source === 'stale-fallback'
      ? 'Retained stale'
      : vixEvidence?.source === 'network'
        ? 'Current'
        : 'Cached-current';
  const vixObservationLabel = vixData?.providerMarketTime != null
    ? `Market observation ${formatDateTime(vixData.providerMarketTime)}`
    : 'Market observation unavailable';

  useEffect(() => {
    const cached = getExpirationsCache();
    if (cached && cached.expirations.length > 0) {
      setAvailableExps(normalizeAvailableExpirations(cached.expirations));
      setDatesLoaded(true);
      return;
    }

    const controller = new AbortController();
    (async () => {
      setLoadingDates(true);
      try {
        const expirations = await fetchScreenerExpirations({ signal: controller.signal });
        if (controller.signal.aborted) return;
        const sorted = normalizeAvailableExpirations(expirations.map(expiration => ({
          ...expiration,
          label: formatExpirationDropdownLabel(expiration.date),
        })));
        setAvailableExps(sorted);
        setExpirationsCache(sorted);
      } catch { /* keep the date filter usable with its generic options */ }
      finally {
        if (!controller.signal.aborted) {
          setDatesLoaded(true);
          setLoadingDates(false);
        }
      }
    })();
    return () => controller.abort(new DOMException('Screener route closed', 'AbortError'));
  }, []);

  // ETF dropdown
  const etfOptions = useMemo(() => {
    const q = etfSearch.toLowerCase().trim();
    if (!q) return ETF_LIST.filter(e => !selectedETFs.find(s => s.ticker === e.ticker));
    return ETF_LIST.filter(e =>
      !selectedETFs.find(s => s.ticker === e.ticker) &&
      (e.ticker.toLowerCase().includes(q) || e.name.toLowerCase().includes(q))
    );
  }, [etfSearch, selectedETFs]);

  const addETF = (etf: ETFInfo) => {
    setSelectedETFs(prev => [...prev, etf]);
    setEtfSearch('');
    setShowEtfDropdown(false);
  };

  const removeETF = (ticker: string) => {
    setSelectedETFs(prev => prev.filter(e => e.ticker !== ticker));
  };

  // Build expiration dropdown options from availableExps
  const expDropdownOptions = useMemo(() => {
    return buildExpirationOptions(availableExps);
  }, [availableExps]);

  // Nearest only shortcut
  const selectNearestOnly = () => {
    if (availableExps.length > 0) setExpFilter('nearest');
  };

  // Clear filters — reset to lte_30dte default
  const clearFilters = () => {
    setSelectedETFs([]);
    setEtfSearch('');
    setExpFilter('lte_30dte');
    setDeltaFilter('all');
    setMoneynessFilter('all');
    setYieldFilter('all');
    setYieldLastFilter('all');
    setOiFilter('all');
    setVolFilter('all');
    setIvVsRealizedRangeFilter('all');
    setRecentTradesOnly(true);
  };

  // Snapshot the visible criteria so Load always uses the current controls.
  const getCurrentCriteria = useCallback((): ScreenerCriteria => ({
    selectedETFs,
    expFilter,
    deltaFilter,
    moneynessFilter,
    yieldFilter,
    yieldLastFilter,
    oiFilter,
    volFilter,
    ivVsRealizedRangeFilter,
    recentTradesOnly,
  }), [selectedETFs, expFilter, deltaFilter, moneynessFilter, yieldFilter, yieldLastFilter, oiFilter, volFilter, ivVsRealizedRangeFilter, recentTradesOnly]);

  const currentCriteria = useMemo(() => getCurrentCriteria(), [getCurrentCriteria]);

  useEffect(() => {
    const origin = resolveOptionsReturnOrigin(location.state, 'screener');
    const presentation = origin?.presentation as ScreenerOriginPresentation | undefined;
    if (!presentation) return;
    const snapshot = consumeScreenerReturnSnapshot(presentation.viewSignature);
    if (!snapshot) return;

    setSelectedETFs(snapshot.criteria.selectedETFs);
    setExpFilter(snapshot.criteria.expFilter);
    setDeltaFilter(snapshot.criteria.deltaFilter);
    setMoneynessFilter(snapshot.criteria.moneynessFilter);
    setYieldFilter(snapshot.criteria.yieldFilter);
    setYieldLastFilter(snapshot.criteria.yieldLastFilter ?? 'all');
    setOiFilter(snapshot.criteria.oiFilter);
    setVolFilter(snapshot.criteria.volFilter);
    setIvVsRealizedRangeFilter(snapshot.criteria.ivVsRealizedRangeFilter);
    setRecentTradesOnly(snapshot.criteria.recentTradesOnly);
    setAvailableExps(snapshot.availableExps);
    setDatesLoaded(snapshot.datesLoaded);
    rawRowsRef.current = snapshot.rawRows;
    setRows(applyScreenerFilters(snapshot.rawRows, snapshot.criteria));
    setLoaded(true);
    setLastLoadedCriteria(snapshot.lastLoadedCriteria);
    setDatasetObservedAt(snapshot.datasetObservedAt);
    setDatasetFreshness(snapshot.datasetFreshness);
    setScanFailureCount(snapshot.scanFailureCount);
    setCoverage(snapshot.coverage ?? emptyScreenerCoverage());
    setLoadError(snapshot.loadError);
    setRetryState(null);
    setSortField(snapshot.sortField);
    setSortDir(snapshot.sortDir);
    window.requestAnimationFrame(() => window.requestAnimationFrame(() => window.scrollTo({ top: snapshot.scrollY, behavior: 'auto' })));
  }, [location.state]);

  const criteriaSummary = useMemo(() => {
    const selectedTickers = currentCriteria.selectedETFs.length === 0
      ? 'All ETFs'
      : currentCriteria.selectedETFs.map(etf => etf.ticker).join(', ');
    return [
      ['ETFs', selectedTickers],
      ['Expiration', optionLabel(expDropdownOptions, currentCriteria.expFilter)],
      ['Delta', optionLabel(DELTA_OPTIONS, currentCriteria.deltaFilter)],
      ['Moneyness', optionLabel(MONEYNESS_OPTIONS, currentCriteria.moneynessFilter)],
      ['Annualized Yield Bid', optionLabel(YIELD_OPTIONS, currentCriteria.yieldFilter)],
      ['Annualized Yield Last', optionLabel(YIELD_OPTIONS, currentCriteria.yieldLastFilter)],
      ['Min OI', optionLabel(OI_OPTIONS, currentCriteria.oiFilter)],
      ['Min Volume', optionLabel(VOL_OPTIONS, currentCriteria.volFilter)],
      ['IV vs 1Y Realized Range', optionLabel(IV_VS_REALIZED_RANGE_OPTIONS, currentCriteria.ivVsRealizedRangeFilter)],
      ['Recent Trades Only', currentCriteria.recentTradesOnly ? 'Yes' : 'No'],
    ];
  }, [currentCriteria, expDropdownOptions]);

  const hasStructuralCriteriaChanged = loaded && lastLoadedCriteria != null
    && screenerDatasetScopeKey(selectedEtfKey(selectedETFs), expFilter)
      !== screenerDatasetScopeKey(selectedEtfKey(lastLoadedCriteria.selectedETFs), lastLoadedCriteria.expFilter);

  useEffect(() => {
    if (hasStructuralCriteriaChanged) setRetryState(null);
  }, [hasStructuralCriteriaChanged]);

  // Client-side re-filtering — when filters change but data is already loaded
  useEffect(() => {
    if (!loaded || rawRowsRef.current.length === 0) return;
    setRows(applyScreenerFilters(rawRowsRef.current, currentCriteria));
  }, [currentCriteria, loaded]);

  // Load data
  const executeLoad = useCallback(async (criteria: ScreenerCriteria) => {
    if (scanInFlightRef.current) return;
    const scopeKey = screenerDatasetScopeKey(selectedEtfKey(criteria.selectedETFs), criteria.expFilter);
    const forceRefresh = loadError != null || (lastLoadedCriteria != null && scopeKey === screenerDatasetScopeKey(
      selectedEtfKey(lastLoadedCriteria.selectedETFs), lastLoadedCriteria.expFilter));
    scanInFlightRef.current = true;
    latestScreenerReturnSnapshot = null;
    const scan = scanGateRef.current.begin();
    const hadPriorDataset = rawRowsRef.current.length > 0;
    setShowConfirm(false);
    setLoading(true);
    setSlowWarning(false);
    setScanFailureCount(0);
    setLoadError(null);
    setRetryState(null);
    if (!hadPriorDataset) {
      setLoaded(false);
      rawRowsRef.current = [];
      setLastLoadedCriteria(null);
      setRows([]);
      setCoverage(emptyScreenerCoverage());
    } else {
      setLoaded(true);
    }
    setProgress({ current: 0, total: 0 });
    const startTime = Date.now();
    const slowCheck = setInterval(() => {
      if (scan.isCurrent() && Date.now() - startTime > 30000) setSlowWarning(true);
    }, 1000);

    try {
      const acquired = await runScreenerBatchScan({
        scanId: scan.id,
        selectedTickers: criteria.selectedETFs.map(etf => etf.ticker),
        expFilter: criteria.expFilter,
        forceRefresh,
        signal: scan.signal,
        onProgress: (current, total) => {
          if (scan.isCurrent()) setProgress({ current, total });
        },
      });
      if (!scan.isCurrent()) return;

      const built = buildScreenerRows(acquired, criteria.expFilter);
      const sortedExps = normalizeAvailableExpirations(built.expirations.map(expiration => ({
        ...expiration,
        label: formatExpirationDropdownLabel(expiration.date),
      })));
      if (acquired.initialResults.size > 0) {
        setAvailableExps(sortedExps);
        setDatesLoaded(true);
        setExpirationsCache(sortedExps);
        rawRowsRef.current = built.rows;
        setRows(applyScreenerFilters(built.rows, criteria));
        setLastLoadedCriteria(criteria);
      }
      setScanFailureCount(acquired.failedBatchIds.length);
      setCoverage(acquired.coverage ?? emptyScreenerCoverage());
      const provenance = acquired.batchProvenance ?? [];
      if (provenance.length > 0) {
        setDatasetFreshness(provenance.some(item => item.staleFallbackUsed || item.freshness === 'stale') ? 'retained-stale'
          : provenance.every(item => item.source === 'network' && !item.httpCacheHit) ? 'current' : 'cached-current');
        setDatasetObservedAt(Math.min(...provenance.map(item => item.fetchedAt)));
      } else if (hadPriorDataset) {
        setDatasetFreshness('retained-stale');
      } else {
        setDatasetFreshness('unavailable');
        setDatasetObservedAt(null);
      }
      setRetryState(acquired.failedBatchIds.length > 0 ? { criteria, acquired } : null);
      setLoaded(acquired.initialResults.size > 0 || hadPriorDataset);
      if (acquired.initialResults.size === 0) {
        setLoadError(acquired.errors[0]?.message ?? 'No confirmed Screener data was returned. Retry the failed scope.');
      }

    } catch (error) {
      if (scan.isCurrent() && (error as Error)?.name !== 'AbortError') {
        if (hadPriorDataset) setDatasetFreshness('retained-stale');
        setScanFailureCount(current => hadPriorDataset ? current : 0);
        setLoadError(error instanceof Error ? error.message : 'The Screener could not load market data. Try again.');
      }
    } finally {
      clearInterval(slowCheck);
      if (scan.isCurrent()) {
        scanInFlightRef.current = false;
        setLoading(false);
      }
    }
  }, [lastLoadedCriteria, loadError]);

  const handleRetryFailedResults = useCallback(async () => {
    if (!retryState || scanInFlightRef.current) return;
    scanInFlightRef.current = true;
    const scan = scanGateRef.current.begin();
    const { criteria, acquired: previous } = retryState;
    setLoading(true);
    setLoadError(null);
    setProgress({ current: 0, total: 0 });
    try {
      const acquired = await retryFailedScreenerBatches({
        scanId: scan.id,
        selectedTickers: criteria.selectedETFs.map(etf => etf.ticker),
        expFilter: criteria.expFilter,
        failedBatchIds: previous.failedBatchIds,
        previous,
        signal: scan.signal,
        onProgress: (current, total) => {
          if (scan.isCurrent()) setProgress({ current, total });
        },
      });
      if (!scan.isCurrent()) return;
      const built = buildScreenerRows(acquired, criteria.expFilter);
      if (acquired.initialResults.size > 0) {
        rawRowsRef.current = built.rows;
        setRows(applyScreenerFilters(built.rows, criteria));
      }
      setScanFailureCount(acquired.failedBatchIds.length);
      setCoverage(acquired.coverage ?? emptyScreenerCoverage());
      const provenance = acquired.batchProvenance ?? [];
      if (provenance.length > 0) {
        setDatasetFreshness(provenance.some(item => item.staleFallbackUsed || item.freshness === 'stale') ? 'retained-stale'
          : provenance.every(item => item.source === 'network' && !item.httpCacheHit) ? 'current' : 'cached-current');
        setDatasetObservedAt(Math.min(...provenance.map(item => item.fetchedAt)));
      } else if (rawRowsRef.current.length > 0) {
        setDatasetFreshness('retained-stale');
      } else {
        setDatasetFreshness('unavailable');
        setDatasetObservedAt(null);
      }
      setRetryState(acquired.failedBatchIds.length > 0 ? { criteria, acquired } : null);
      setLoaded(acquired.initialResults.size > 0 || rawRowsRef.current.length > 0);
      if (acquired.initialResults.size === 0) {
        setLoadError('Retry failed; showing the previously loaded Screener data. Retry the failed scope again when ready.');
      }
    } catch (error) {
      if (scan.isCurrent() && (error as { name?: unknown })?.name !== 'AbortError') {
        setLoadError('The failed Screener batches could not be retried.');
      }
    } finally {
      if (scan.isCurrent()) {
        scanInFlightRef.current = false;
        setLoading(false);
      }
    }
  }, [retryState]);

  const handleLoad = useCallback(async () => {
    const criteria = getCurrentCriteria();
    if (criteria.selectedETFs.length === 0) {
      setShowConfirm(true);
      return;
    }
    await executeLoad(criteria);
    setMobileFiltersOpen(false);
  }, [executeLoad, getCurrentCriteria]);

  const screenerViewSignature = lastLoadedCriteria
    ? screenerDatasetScopeKey(selectedEtfKey(lastLoadedCriteria.selectedETFs), lastLoadedCriteria.expFilter)
    : screenerDatasetScopeKey(selectedEtfKey(selectedETFs), expFilter);
  const optionsNavigationState = useMemo<OptionsNavigationState>(() => createOptionsNavigationState('screener', {
    stateKey: 'latest',
    presentation: {
      sortField,
      sortDir,
      viewSignature: screenerViewSignature,
    } satisfies ScreenerOriginPresentation,
    scrollY: typeof window === 'undefined' ? undefined : window.scrollY,
  }), [screenerViewSignature, sortDir, sortField]);
  const rememberScreenerNavigation = useCallback(() => {
    if (!loaded || !lastLoadedCriteria || rawRowsRef.current.length === 0) return;
    saveScreenerReturnSnapshot({
      viewSignature: screenerViewSignature,
      rawRows: rawRowsRef.current,
      criteria: currentCriteria,
      lastLoadedCriteria,
      availableExps,
      datesLoaded,
      datasetObservedAt,
      datasetFreshness,
      scanFailureCount,
      coverage,
      loadError,
      sortField,
      sortDir,
      scrollY: typeof window === 'undefined' ? 0 : window.scrollY,
    });
  }, [availableExps, coverage, currentCriteria, datasetFreshness, datasetObservedAt, datesLoaded, lastLoadedCriteria, loaded, loadError, scanFailureCount, screenerViewSignature, sortDir, sortField]);

  // Sorted rows
  const sortedRows = useMemo(() => {
    const sorted = [...rows];
    sorted.sort((a, b) => {
      let aVal: number | string | null, bVal: number | string | null;
      switch (sortField) {
        case 'ticker': aVal = a.ticker; bVal = b.ticker; break;
        case 'price': aVal = a.currentPrice; bVal = b.currentPrice; break;
        case 'expDate': aVal = a.dte; bVal = b.dte; break;
        case 'strike': aVal = a.strike; bVal = b.strike; break;
        case 'moneyness': aVal = a.moneynessPct; bVal = b.moneynessPct; break;
        case 'delta': aVal = a.delta; bVal = b.delta; break;
        case 'bid': aVal = a.bid; bVal = b.bid; break;
        case 'last': aVal = a.last; bVal = b.last; break;
        case 'ask': aVal = a.ask; bVal = b.ask; break;
        case 'iv': aVal = a.iv; bVal = b.iv; break;
        case 'lastTradeDate': aVal = a.lastTradeDate; bVal = b.lastTradeDate; break;
        case 'nomYieldBid': aVal = a.nomYieldBid; bVal = b.nomYieldBid; break;
        case 'nomYieldAsk': aVal = a.nomYieldAsk; bVal = b.nomYieldAsk; break;
        case 'nomYieldLast': aVal = a.nomYieldLast; bVal = b.nomYieldLast; break;
        case 'annYieldBid': aVal = a.annYieldBid; bVal = b.annYieldBid; break;
        case 'annYieldAsk': aVal = a.annYieldAsk; bVal = b.annYieldAsk; break;
        case 'annYieldLast': aVal = a.annYieldLast; bVal = b.annYieldLast; break;
        case 'volume': aVal = a.volume; bVal = b.volume; break;
        case 'openInterest': aVal = a.openInterest; bVal = b.openInterest; break;
        case 'volOI': aVal = a.volOI; bVal = b.volOI; break;
        case 'ivVsRealizedRange': aVal = a.ivVsRealizedRange; bVal = b.ivVsRealizedRange; break;
        default: aVal = a.annYieldBid; bVal = b.annYieldBid;
      }
      const comparison = compareNullableValue(aVal, bVal, sortDir);
      if (comparison !== 0 || sortField !== 'lastTradeDate') return comparison;
      return compareNullableValue(a.ticker, b.ticker, 'asc')
        || compareNullableValue(a.expDate, b.expDate, 'asc')
        || compareNullableValue(a.strike, b.strike, 'asc');
    });
    return sorted;
  }, [rows, sortField, sortDir]);

  function handleSort(field: ScreenerSortField) {
    if (sortField === field) {
      setSortDir(d => d === 'asc' ? 'desc' : 'asc');
    } else {
      setSortField(field);
      setSortDir('desc');
    }
  }

  function handleNominalYieldToggle(show: boolean) {
    setShowNominalYields(show);
    if (!show) setSortField(field => annualizedYieldFieldForNominal(field as OptionYieldDisplayField) as ScreenerSortField);
  }

  function SortIcon({ field }: { field: ScreenerSortField }) {
    if (sortField !== field) return <ChevronUp className="w-3 h-3 opacity-40" style={{ color: 'var(--text-muted)' }} />;
    return sortDir === 'asc'
      ? <ChevronUp className="w-3 h-3" style={{ color: 'var(--accent)' }} />
      : <ChevronDown className="w-3 h-3" style={{ color: 'var(--accent)' }} />;
  }

  type ScreenerColumn = { field: ScreenerSortField; label: string; align: string; hideOnMobile?: boolean; hideOnTablet?: boolean };
  const quoteColumns: Record<OptionQuoteTableDisplayField, ScreenerColumn> = {
    last: { field: 'last', label: 'Last', align: 'text-right', hideOnMobile: true },
    bid: { field: 'bid', label: 'Bid', align: 'text-right' },
    ask: { field: 'ask', label: 'Ask', align: 'text-right', hideOnMobile: true },
  };
  const yieldColumns: Record<OptionYieldDisplayField, ScreenerColumn> = {
    nomYieldLast: { field: 'nomYieldLast', label: OPTION_YIELD_DISPLAY_LABELS.nomYieldLast.short, align: 'text-right', hideOnMobile: true, hideOnTablet: true },
    annYieldLast: { field: 'annYieldLast', label: OPTION_YIELD_DISPLAY_LABELS.annYieldLast.short, align: 'text-right', hideOnMobile: true, hideOnTablet: true },
    nomYieldBid: { field: 'nomYieldBid', label: OPTION_YIELD_DISPLAY_LABELS.nomYieldBid.short, align: 'text-right', hideOnMobile: true, hideOnTablet: true },
    annYieldBid: { field: 'annYieldBid', label: OPTION_YIELD_DISPLAY_LABELS.annYieldBid.short, align: 'text-right' },
    nomYieldAsk: { field: 'nomYieldAsk', label: OPTION_YIELD_DISPLAY_LABELS.nomYieldAsk.short, align: 'text-right', hideOnMobile: true, hideOnTablet: true },
    annYieldAsk: { field: 'annYieldAsk', label: OPTION_YIELD_DISPLAY_LABELS.annYieldAsk.short, align: 'text-right', hideOnMobile: true },
  };
  const baseColumns: ScreenerColumn[] = [
    { field: 'ticker', label: 'Symbol', align: 'text-left' },
    { field: 'expDate', label: 'Exp Date', align: 'text-right' },
    { field: 'strike', label: 'Strike', align: 'text-right' },
    { field: 'price', label: 'Price', align: 'text-right', hideOnMobile: true },
    { field: 'moneyness', label: 'Moneyness', align: 'text-right', hideOnMobile: true },
    { field: 'delta', label: 'Delta', align: 'text-right' },
    ...OPTION_QUOTE_TABLE_DISPLAY_ORDER.map(field => quoteColumns[field]),
    { field: 'iv', label: 'Imp Vol', align: 'text-right', hideOnMobile: true },
    { field: 'lastTradeDate', label: 'Last Trade', align: 'text-right', hideOnMobile: true },
    ...visibleOptionYieldFields(showNominalYields).map(field => yieldColumns[field]),
    { field: 'ivVsRealizedRange', label: 'IV vs 1Y RV', align: 'text-right', hideOnMobile: true },
  ];

  const volOIColumns: ScreenerColumn[] = [
    { field: 'volume', label: 'Volume', align: 'text-right', hideOnMobile: true },
    { field: 'openInterest', label: 'Open Int', align: 'text-right', hideOnMobile: true },
    { field: 'volOI', label: 'Vol/OI', align: 'text-right', hideOnMobile: true, hideOnTablet: true },
  ];

  const columns = showVolOI ? [...baseColumns, ...volOIColumns] : baseColumns;
  // Yield audit order: OPTION_YIELD_DISPLAY_ORDER.map(field => yieldColumns[field]); visibleYieldFields.map(field => {

  const progressPct = progress.total > 0 ? Math.round((progress.current / progress.total) * 100) : 0;
  const activeFilterCount = [
    selectedETFs.length > 0,
    expFilter !== 'all',
    deltaFilter !== 'all',
    moneynessFilter !== 'all',
    yieldFilter !== 'all',
    yieldLastFilter !== 'all',
    oiFilter !== 'all',
    volFilter !== 'all',
    ivVsRealizedRangeFilter !== 'all',
    recentTradesOnly,
  ].filter(Boolean).length;
  const localFilterCount = [deltaFilter !== 'all', moneynessFilter !== 'all', yieldFilter !== 'all', yieldLastFilter !== 'all', oiFilter !== 'all', volFilter !== 'all', ivVsRealizedRangeFilter !== 'all', recentTradesOnly].filter(Boolean).length;
  const scopeLabel = selectedETFs.length === 0 ? 'All ETFs' : selectedETFs.map(etf => etf.ticker).join(', ');
  const loadedScopeLabel = lastLoadedCriteria ? (lastLoadedCriteria.selectedETFs.length === 0 ? 'All ETFs' : lastLoadedCriteria.selectedETFs.map(etf => etf.ticker).join(', ')) : scopeLabel;
  const loadedExpirationLabel = lastLoadedCriteria ? optionLabel(expDropdownOptions, lastLoadedCriteria.expFilter) : optionLabel(expDropdownOptions, expFilter);
  const hasIncompleteCoverage = loaded && (coverage.failedBatches > 0 || coverage.incompleteUnderlyings > 0);
  const coverageSummary = `${coverage.successfulBatches}/${coverage.plannedBatches} batches successful · ${coverage.analyzedUnderlyings}/${coverage.plannedUnderlyings} underlyings analyzed · ${coverage.acquiredChains} chains · ${coverage.acquiredContracts.toLocaleString('en-US')} contracts`;
  const noMatchTitle = hasIncompleteCoverage ? 'No confirmed matches in the completed scan' : 'No contracts match these criteria';
  const noMatchDescription = hasIncompleteCoverage
    ? 'Some acquisition work is incomplete, so this is not proof that no qualifying contracts exist.'
    : `Loaded ${rawRowsRef.current.length.toLocaleString('en-US')} contracts before local filters.`;

  const mobileScreenerColumns: MobileFinancialColumn[] = [
    { key: 'ticker', label: 'Ticker', width: 6.5 },
    { key: 'expDate', label: 'Exp', width: 6.25 },
    { key: 'strike', label: 'Strike', width: 6 },
    { key: 'delta', label: 'Delta', width: 4.5 },
    { key: 'annYieldLast', label: 'AY Last', width: 5 },
    { key: 'annYieldBid', label: 'AY Bid', width: 5 },
    { key: 'moneyness', label: 'Moneyness', width: 7 },
    { key: 'last', label: 'Last', width: 4.5 },
    { key: 'bid', label: 'Bid', width: 4.5 },
    { key: 'ask', label: 'Ask', width: 4.5 },
    { key: 'iv', label: 'IV', width: 4 },
    { key: 'lastTradeDate', label: 'Last Trade', width: 7 },
    { key: 'price', label: 'Price', width: 5.5 },
    { key: 'annYieldAsk', label: 'AY Ask', width: 5 },
    ...(showNominalYields ? OPTION_YIELD_DISPLAY_ORDER.filter(isNominalYieldField).map(field => ({ key: field, label: OPTION_YIELD_DISPLAY_LABELS[field].short, width: 5 })) : []),
    { key: 'ivVsRealizedRange', label: 'IV vs 1Y RV', width: 7.5 },
    ...(showVolOI ? [{ key: 'volume', label: 'Volume', width: 5 }, { key: 'openInterest', label: 'Open Int', width: 5 }, { key: 'volOI', label: 'Vol/OI', width: 4.5 }] : []),
  ];

  if (isPhone && !isPhoneLandscape) {
    const activeCriteria = [
      deltaFilter !== 'all' ? `Δ ${DELTA_OPTIONS.find(option => option.value === deltaFilter)?.label}` : null,
      moneynessFilter !== 'all' ? MONEYNESS_OPTIONS.find(option => option.value === moneynessFilter)?.label : null,
      yieldFilter !== 'all' ? `AY ${YIELD_OPTIONS.find(option => option.value === yieldFilter)?.label}` : null,
      yieldLastFilter !== 'all' ? `AY Last ${YIELD_OPTIONS.find(option => option.value === yieldLastFilter)?.label}` : null,
      oiFilter !== 'all' ? `OI ${OI_OPTIONS.find(option => option.value === oiFilter)?.label}` : null,
      recentTradesOnly ? 'Recent trades' : null,
    ].filter(Boolean).join(' · ') || 'All deltas · All moneyness · All yields';
    const resetFilters = () => clearFilters();

    return (
      <div className="mobile-route-page mobile-financial-table-route min-h-[100dvh]" style={{ backgroundColor: 'var(--bg)' }}>
        <div className="screener-mobile-context border-b px-3.5 pb-3 pt-3" style={{ borderColor: 'var(--border)', backgroundColor: 'var(--surface)' }}>
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0"><div className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-[0.07em]" style={{ color: 'var(--text-dim)' }}><span>Screening criteria</span>{loaded && <span className="status-badge" data-status={loadError ? 'failed' : hasIncompleteCoverage ? 'updating' : 'fresh'}>{loadError ? 'Needs retry' : hasIncompleteCoverage ? 'Partial coverage' : `${rawRowsRef.current.length} loaded`}</span>}</div><p className="truncate text-[13px]" style={{ color: 'var(--text)' }}>{activeCriteria}</p></div>
            <button type="button" onClick={() => setMobileFiltersOpen(true)} className="pressable mobile-control-button" aria-haspopup="dialog"><SlidersHorizontal className="h-4 w-4" /> Filters {activeFilterCount}</button>
          </div>
          <button type="button" onClick={() => void handleLoad()} disabled={loading} className="mobile-sheet-action primary mt-3 w-full disabled:opacity-50">{loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Search className="h-4 w-4" />}{loading ? progress.total > 0 ? `Scanning ${progress.current}/${progress.total} ETFs` : 'Scanning...' : 'Run Screener'}</button>
          {loaded && <div className="mt-2 text-[10px]" data-evidence-freshness={datasetFreshness} style={{ color: datasetFreshness === 'retained-stale' ? 'var(--yellow)' : 'var(--text-muted)' }}>{loading ? datasetObservedAt ? `Updating · showing retained data observed ${new Date(datasetObservedAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}` : 'Updating · showing prior dataset' : loadError ? datasetObservedAt ? `Refresh failed · showing retained data observed ${new Date(datasetObservedAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}` : 'Refresh failed · showing prior dataset' : datasetFreshness === 'retained-stale' ? `Showing retained evidence ? observed ${datasetObservedAt ? new Date(datasetObservedAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : '?'}` : datasetFreshness === 'cached-current' ? `Cached · observed ${datasetObservedAt ? new Date(datasetObservedAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : '—'}` : `Current · observed ${datasetObservedAt ? new Date(datasetObservedAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : '—'}`}</div>}
          {loading && progress.total > 0 && <div className="screener-progress mt-2"><div className="flex items-center justify-between text-[10px]" style={{ color: 'var(--text-muted)' }}><span>Settled ETF acquisition</span><span className="font-mono">{progress.current}/{progress.total}</span></div><div className="mt-1 h-1 overflow-hidden rounded-full" style={{ backgroundColor: 'var(--border)' }}><div role="progressbar" aria-label="Screener ETF acquisition progress" aria-valuemin={0} aria-valuemax={progress.total} aria-valuenow={progress.current} className="h-full rounded-full" style={{ width: `${progressPct}%`, backgroundColor: 'var(--accent)' }} /></div></div>}
          {slowWarning && <p className="mt-2 flex items-center gap-1 text-[11px]" style={{ color: 'var(--yellow)' }}><AlertTriangle className="h-3.5 w-3.5" /> Narrow filters for a faster scan.</p>}
          {scanFailureCount > 0 && <div className="mt-2 flex flex-wrap items-center gap-2 text-[11px]" style={{ color: 'var(--yellow)' }}><span className="flex items-center gap-1"><AlertTriangle className="h-3.5 w-3.5" /> {coverage.failedBatches} batch{coverage.failedBatches === 1 ? '' : 'es'} incomplete; loaded rows remain visible.</span>{retryState && !hasStructuralCriteriaChanged && !loading && <button type="button" onClick={() => void handleRetryFailedResults()} className="mobile-sheet-action secondary min-h-9 px-3 py-1"><RefreshCw className="h-3.5 w-3.5" /> Retry failed results</button>}</div>}
          {loadError && !loading && <p role="alert" className="mt-2 flex items-start gap-1 text-[11px]" style={{ color: 'var(--red)' }}><AlertTriangle className="mt-0.5 h-3.5 w-3.5 flex-none" /> <span>{loadError} Run Screener to retry.</span></p>}
        </div>

        {loaded && <div className="screener-loaded-context flex flex-wrap items-center gap-x-3 gap-y-1 border-b px-3.5 py-2 text-[11px]" style={{ borderColor: 'var(--border)' }}><span className="font-semibold" style={{ color: 'var(--text)' }}>{rawRowsRef.current.length} contracts loaded</span><span style={{ color: 'var(--text-muted)' }}>Showing {sortedRows.length} after local filters</span><span className="screener-scope-context" style={{ color: 'var(--text-muted)' }}>Loaded scope: {loadedScopeLabel} · {loadedExpirationLabel}</span>{hasStructuralCriteriaChanged && <span className="status-badge" data-status="updating">Pending scope change</span>}{scanFailureCount > 0 && <span className="status-badge" data-status="failed">{scanFailureCount} batch{scanFailureCount === 1 ? '' : 'es'} incomplete</span>}</div>}

        {loaded && <div className="screener-coverage-context border-b px-3.5 py-2 text-[10px]" role="status">{coverageSummary}</div>}

        <div className="screener-results-header flex min-h-[46px] items-center gap-2 border-b px-3.5" style={{ borderColor: 'var(--border)' }}>
          <h2 className="mr-auto text-[15px] font-semibold" style={{ color: 'var(--text)' }}>Results <span className="font-mono font-normal" style={{ color: 'var(--text-muted)' }}>{loaded ? sortedRows.length : '—'}</span></h2>
          <select value={sortField} onChange={event => setSortField(event.target.value as ScreenerSortField)} className="min-h-11 min-w-0 rounded-lg px-2 text-[12px] outline-none" style={{ backgroundColor: 'var(--input-bg)', border: '1px solid var(--border)', color: 'var(--text)' }} aria-label="Sort screener results"><option value="annYieldBid">AY Bid</option><option value="ticker">Ticker</option><option value="expDate">Expiration</option><option value="strike">Strike</option><option value="delta">Delta</option><option value="last">Last</option><option value="bid">Bid</option><option value="ask">Ask</option><option value="iv">IV</option><option value="openInterest">Open interest</option></select>
          <button type="button" onClick={() => setSortDir(current => current === 'asc' ? 'desc' : 'asc')} className="pressable flex h-11 w-11 items-center justify-center rounded-lg text-sm font-semibold" aria-label={`Sort ${sortDir === 'asc' ? 'descending' : 'ascending'}`} style={{ color: 'var(--accent-light)' }}>{sortDir === 'asc' ? '↑' : '↓'}</button>
        </div>

        {hasStructuralCriteriaChanged && <div role="status" className="border-b px-3.5 py-2 text-[11px]" style={{ borderColor: 'var(--border)', color: 'var(--yellow)', backgroundColor: 'rgba(250,204,21,0.08)' }}>ETF or expiration changed since the last Load. Run Screener to refresh the dataset.</div>}

        {loadError && !loading && !loaded ? <div className="screener-mobile-state screener-mobile-state--error px-6 text-center"><AlertTriangle className="mx-auto mb-3 h-6 w-6" style={{ color: 'var(--red)' }} /><p className="text-sm font-semibold" style={{ color: 'var(--text)' }}>Screener load failed</p><p className="mt-1 text-xs" style={{ color: 'var(--text-muted)' }}>{loadError}</p><button type="button" onClick={() => void handleLoad()} className="mobile-sheet-action secondary mt-4"><RefreshCw className="h-4 w-4" /> Retry</button></div> : !loaded && !loading ? <div className="screener-mobile-state screener-mobile-state--ready px-6 text-center"><Search className="mx-auto mb-3 h-6 w-6" style={{ color: 'var(--text-dim)' }} /><p className="text-sm font-semibold" style={{ color: 'var(--text)' }}>Ready to screen</p><p className="mt-1 text-xs" style={{ color: 'var(--text-muted)' }}>Choose criteria, then run the screener.</p></div> : loaded && sortedRows.length === 0 ? <div className="screener-mobile-state screener-mobile-state--empty px-6 text-center" data-incomplete={hasIncompleteCoverage}><p className="text-sm font-semibold" style={{ color: 'var(--text)' }}>{noMatchTitle}</p><p className="mt-1 text-xs" style={{ color: 'var(--text-muted)' }}>{noMatchDescription}</p><button type="button" onClick={() => setMobileFiltersOpen(true)} className="mobile-sheet-action secondary mt-4">Adjust filters</button></div> : (
          <MobileFinancialTable label="Screener results" columns={mobileScreenerColumns} busy={loading}>
            {sortedRows.map(row => {
              const openDetails = () => setSelectedOption({ sourceRowKey: `${row.ticker}-${row.expDate}-${row.strike}`, option: optionDetailFromScreenerRow(row), ticker: row.ticker, expirationLabel: row.expLabel, dte: row.dte, underlyingPrice: row.currentPrice != null && row.currentPrice > 0 ? row.currentPrice : null });
              const freshness = getOptionLastTradeFreshness(row.lastTradeDate);
              const integrity = row.integrityStatus && row.integrityStatus !== 'clean' ? `${row.integrityStatus === 'invalid' ? 'Invalid quote' : 'Degraded quote'}${row.integrityReasonCodes?.length ? ` · ${row.integrityReasonCodes.join(', ')}` : ''}` : undefined;
              return (
                <tr key={`${row.ticker}-${row.expDate}-${row.strike}`} className="mobile-financial-table-row" data-overlay-active={selectedOption?.sourceRowKey === `${row.ticker}-${row.expDate}-${row.strike}` || undefined} tabIndex={0} aria-label={`Open ${row.ticker} ${row.expDate} ${formatPrice(row.strike)} put details${integrity ? `. ${integrity}` : ''}`} onClick={openDetails} onKeyDown={event => {
                  if (event.target !== event.currentTarget) return;
                  if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); openDetails(); }
                }}>
                  <th scope="row" className="mobile-financial-table-identity" title={integrity}>
                    <Link to={buildOptionsPath(row.ticker, row.expDate)} state={optionsNavigationState} onClick={event => { event.stopPropagation(); rememberScreenerNavigation(); }} className="font-mono font-semibold" style={{ color: 'var(--accent-light)' }}>{row.ticker}</Link>
                  </th>
                  <td title={`${row.dte} DTE`}>{row.expLabel}</td>
                  <td>
                    <button type="button" onClick={event => { event.stopPropagation(); openDetails(); }} className="font-mono font-semibold underline-offset-2 hover:underline" style={{ color: row.moneynessColor }} aria-label={`Open option details for ${row.ticker} ${formatPrice(row.strike)} put`}>{formatPrice(row.strike)}</button>
                  </td>
                  <td title={row.deltaSource === 'calculated' ? `Calculated Delta · ${CALCULATED_PUT_DELTA_MODEL.version}` : row.deltaSource === 'provider' ? 'Provider Delta' : 'Delta unavailable'} style={{ color: deltaColor(row.delta) }}>{formatScreenerDelta(row.delta)}</td>
                  <td style={{ color: annYieldColor(row.annYieldLast) }}>{row.annYieldLast != null ? `${row.annYieldLast.toFixed(2)}%` : '—'}</td>
                  <td style={{ color: annYieldColor(row.annYieldBid) }}>{row.annYieldBid != null ? `${row.annYieldBid.toFixed(2)}%` : '—'}</td>
                  <td title={row.moneynessState ? shortPutMoneynessPresentation(row.moneynessState).accessibleLabel : undefined} style={{ color: row.moneynessColor }}>{row.moneynessLabel || '—'}</td>
                  <td>{formatOptionQuoteValue('last', row.last, formatPrice)}</td>
                  <td style={{ color: 'var(--green)' }}>{formatOptionQuoteValue('bid', row.bid, formatPrice)}</td>
                  <td>{formatOptionQuoteValue('ask', row.ask, formatPrice)}</td>
                  <td style={{ color: ivColor(row.iv) }}>{row.iv != null ? `${row.iv.toFixed(1)}%` : '—'}</td>
                  <td title={freshness.label ?? 'Last trade age unavailable'} aria-label={formatOptionLastTradeDate(row.lastTradeDate)} style={{ color: freshness.color }}>{formatOptionLastTradeDate(row.lastTradeDate)}</td>
                  <td>{formatPrice(row.currentPrice)}</td>
                  <td style={{ color: annYieldColor(row.annYieldAsk) }}>{row.annYieldAsk != null ? `${row.annYieldAsk.toFixed(2)}%` : '—'}</td>
                  {showNominalYields && OPTION_YIELD_DISPLAY_ORDER.filter(isNominalYieldField).map(field => <td key={field}>{row[field] != null ? `${row[field]!.toFixed(2)}%` : '—'}</td>)}
                  <td title="Current ATM put IV positioned in the trailing 1-year range of 4-week realized volatility." style={{ color: row.ivVsRealizedRange != null ? ivVsRealizedRangeColor(row.ivVsRealizedRange) : 'var(--text-dim)' }}>{row.ivVsRealizedRange != null ? `${row.ivVsRealizedRange.toFixed(0)}%` : '—'}</td>
                  {showVolOI && <><td>{formatNumber(row.volume)}</td><td>{formatNumber(row.openInterest)}</td><td>{row.volOI != null ? row.volOI.toFixed(2) : '—'}</td></>}
                </tr>
              );
            })}
          </MobileFinancialTable>
        )}

        {mobileFiltersOpen && <MobileBottomSheet title="Screener filters" description="Define the contracts you want to find" onClose={() => setMobileFiltersOpen(false)} footer={<div className="grid grid-cols-2 gap-2"><button type="button" onClick={resetFilters} className="mobile-sheet-action secondary">Reset</button><button type="button" onClick={() => setMobileFiltersOpen(false)} className="mobile-sheet-action primary">Done</button></div>}>
          <div className="space-y-4">
            <div><label htmlFor="screener-etf-search" className="mobile-sheet-label">ETFs</label><div className="flex min-h-11 flex-wrap gap-1.5 rounded-lg border p-1.5" style={{ borderColor: 'var(--border)', backgroundColor: 'var(--input-bg)' }}>{selectedETFs.map(etf => <span key={etf.ticker} className="inline-flex items-center gap-1 rounded-md px-2 text-xs" style={{ backgroundColor: 'var(--accent-bg)', color: 'var(--accent-light)' }}>{etf.ticker}<button type="button" onClick={() => removeETF(etf.ticker)} className="flex h-7 w-7 items-center justify-center" aria-label={`Remove ${etf.ticker}`}><X className="h-3 w-3" /></button></span>)}<input id="screener-etf-search" value={etfSearch} onChange={event => { setEtfSearch(event.target.value); setShowEtfDropdown(true); }} onFocus={() => setShowEtfDropdown(true)} placeholder={selectedETFs.length ? 'Add ETF' : 'All ETFs'} className="min-w-[100px] flex-1 bg-transparent px-2 text-base outline-none" style={{ color: 'var(--text)' }} /></div>{showEtfDropdown && etfOptions.length > 0 && <div className="motion-popover mt-1 max-h-40 overflow-y-auto rounded-lg border" style={{ borderColor: 'var(--border)', backgroundColor: 'var(--surface)' }}>{etfOptions.slice(0, 20).map(etf => <button type="button" key={etf.ticker} onClick={() => addETF(etf)} className="flex min-h-11 w-full items-center gap-2 border-b px-3 text-left" style={{ borderColor: 'var(--border)', color: 'var(--text)' }}><b className="font-mono">{etf.ticker}</b><span className="truncate text-xs" style={{ color: 'var(--text-muted)' }}>{etf.name}</span></button>)}</div>}</div>
            <ExpirationFilter value={expFilter} onChange={setExpFilter} options={expDropdownOptions} loadingDates={loadingDates} datesLoaded={datesLoaded} />
            {([['Delta (abs)', deltaFilter, setDeltaFilter, DELTA_OPTIONS], ['Moneyness', moneynessFilter, setMoneynessFilter, MONEYNESS_OPTIONS], ['Annualized Yield Bid', yieldFilter, setYieldFilter, YIELD_OPTIONS], ['Annualized Yield Last', yieldLastFilter, setYieldLastFilter, YIELD_OPTIONS], ['Minimum OI', oiFilter, setOiFilter, OI_OPTIONS], ['Minimum Volume', volFilter, setVolFilter, VOL_OPTIONS], ['IV vs 1Y Realized Range', ivVsRealizedRangeFilter, setIvVsRealizedRangeFilter, IV_VS_REALIZED_RANGE_OPTIONS]] as const).map(([label, value, setter, options]) => <label key={label} className="block"><span className="mobile-sheet-label">{label}</span><select value={value} onChange={event => setter(event.target.value)} className="mobile-control-field w-full">{options.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}</select></label>)}
            <details className="screener-iv-help screener-iv-help--mobile">
              <summary>What does IV vs 1Y realized range mean?</summary>
              <p>Current ATM put IV positioned in the trailing 1-year range of 4-week realized volatility. This is not traditional historical IV Rank.</p>
            </details>
            <label className="block"><span className="mobile-sheet-label">Recent Trades Only</span><select value={recentTradesOnly ? 'yes' : 'no'} onChange={event => setRecentTradesOnly(event.target.value === 'yes')} className="mobile-control-field w-full"><option value="yes">Yes</option><option value="no">No</option></select></label>
            <label className="flex min-h-11 items-center gap-2 text-sm" style={{ color: 'var(--text-secondary)' }}><input type="checkbox" checked={showNominalYields} onChange={event => handleNominalYieldToggle(event.target.checked)} className="rounded" />Show Nominal Yields</label>
          </div>
        </MobileBottomSheet>}

        {showConfirm && <MobileBottomSheet title="Scan all ETFs?" description={`This uses ${FULL_SCAN_BATCH_COUNT} shared market-data batch requests.`} onClose={() => setShowConfirm(false)} footer={<div className="grid grid-cols-2 gap-2"><button type="button" onClick={() => setShowConfirm(false)} className="mobile-sheet-action secondary">Cancel</button><button type="button" onClick={() => executeLoad({ ...currentCriteria, selectedETFs: ETF_LIST })} className="mobile-sheet-action primary">Run scan</button></div>}><p className="text-sm leading-6" style={{ color: 'var(--text-muted)' }}>Select specific ETFs for a faster result, or continue to scan the full universe.</p></MobileBottomSheet>}
        {selectedOption && <ErrorBoundary title="Option sheet unavailable" message="Close it and try again."><Suspense fallback={null}><OptionDetailDrawer option={selectedOption.option} ticker={selectedOption.ticker} expirationLabel={selectedOption.expirationLabel} dte={selectedOption.dte} underlyingPrice={selectedOption.underlyingPrice} onClose={() => setSelectedOption(null)} /></Suspense></ErrorBoundary>}
      </div>
    );
  }

  return (
    <div className="min-h-screen overflow-x-hidden" style={{ backgroundColor: 'var(--bg)' }}>
      <div className="page-frame">
        <PageHeader title="Screener" description="Define a bounded universe, load it once, then refine the contracts locally." meta={<div className="screener-header-meta"><span className="status-badge" data-status={loaded ? (loadError ? 'failed' : hasIncompleteCoverage ? 'updating' : 'fresh') : 'stale'}>{loaded ? loadError ? 'Needs retry' : hasIncompleteCoverage ? 'Partial coverage' : `${rawRowsRef.current.length} contracts loaded` : 'Ready to load'}</span><span>{activeFilterCount} active criteria</span><span>{localFilterCount} local</span></div>} />
        {/* Filter Bar */}
        <div className="screener-filter-surface surface-card p-3 mb-3 sm:mb-4" style={{ backgroundColor: 'var(--surface)', border: '1px solid var(--border)' }}>
          <div className="screener-filter-heading"><div><div className="screener-eyebrow">Define the scan</div><h2>Universe and criteria</h2><p>Choose what to fetch, then refine the loaded rows without another request.</p></div><div className="screener-scope-badge"><span>Scope</span><strong>{scopeLabel}</strong><small>{optionLabel(expDropdownOptions, expFilter)}</small></div></div>
          <button
            type="button"
            className="pressable flex min-h-11 w-full items-center justify-between gap-3 sm:hidden"
            aria-expanded={mobileFiltersOpen}
            aria-controls="screener-filter-controls"
            onClick={() => setMobileFiltersOpen(current => !current)}
          >
            <span className="flex items-center gap-2">
              <span className="flex h-9 w-9 items-center justify-center rounded-lg" style={{ backgroundColor: 'var(--accent-bg)', color: 'var(--accent-light)' }}><SlidersHorizontal className="h-4 w-4" /></span>
              <span className="text-left">
                <span className="block text-sm font-semibold" style={{ color: 'var(--text)' }}>Scan filters</span>
                <span className="block text-[11px]" style={{ color: 'var(--text-muted)' }}>{activeFilterCount} active · {selectedETFs.length || 'All'} ETFs</span>
              </span>
            </span>
            <ChevronDown className={`h-4 w-4 transition-transform ${mobileFiltersOpen ? 'rotate-180' : ''}`} style={{ color: 'var(--text-muted)' }} />
          </button>

          <div className="screener-filter-body">
          <div id="screener-filter-controls" className={`screener-filter-controls grid grid-cols-1 min-[430px]:grid-cols-2 sm:grid-cols-[repeat(auto-fit,minmax(200px,1fr))] gap-2 ${mobileFiltersOpen ? 'is-open' : ''}`}>
            {/* ETF Selector */}
            <div className="screener-filter-field screener-filter-field--structural w-full sm:min-w-[180px] sm:w-auto min-w-0 min-[430px]:col-span-2 sm:col-span-1">
              <div className="screener-filter-group-tag"><strong>Fetch scope</strong><span>Changes require Load</span></div>
              <label htmlFor="screener-etf-search" className="block text-[10px] uppercase tracking-wider mb-1" style={{ color: 'var(--text-muted)' }}>ETFs</label>
              <div className="relative">
                <div className="flex flex-wrap gap-1 p-1.5 rounded-lg min-h-[44px] sm:min-h-[32px]" style={{ backgroundColor: 'var(--input-bg)', border: '1px solid var(--border)' }}>
                  {selectedETFs.map(e => (
                    <span key={e.ticker} className="inline-flex items-center gap-1 px-1.5 py-0.5 text-xs rounded" style={{ backgroundColor: 'var(--accent-bg)', color: 'var(--accent-light)', border: '1px solid var(--accent-border)' }}>
                      {e.ticker}
                      <button onClick={() => removeETF(e.ticker)} className="hover:opacity-70"><X className="w-3 h-3" /></button>
                    </span>
                  ))}
                  <input
                    id="screener-etf-search"
                    type="text"
                    value={etfSearch}
                    onChange={e => { setEtfSearch(e.target.value); setShowEtfDropdown(true); }}
                    onFocus={() => setShowEtfDropdown(true)}
                    placeholder={selectedETFs.length === 0 ? 'Select ETFs...' : ''}
                    className="bg-transparent text-base sm:text-xs outline-none flex-1 min-w-[90px]"
                    style={{ color: 'var(--text)' }}
                  />
                </div>
                {showEtfDropdown && etfOptions.length > 0 && (
                  <div className="motion-popover absolute z-50 top-full left-0 right-0 mt-1 max-h-40 overflow-y-auto shadow-xl rounded-lg" style={{ backgroundColor: 'var(--surface)', border: '1px solid var(--border)' }}>
                    {etfOptions.slice(0, 20).map(e => (
                      <button
                        key={e.ticker}
                        onClick={() => addETF(e)}
                        className="w-full text-left px-3 py-1.5 text-xs transition-colors"
                        style={{ color: 'var(--text)' }}
                        onMouseEnter={e => (e.currentTarget.style.backgroundColor = 'var(--accent-bg)')}
                        onMouseLeave={e => (e.currentTarget.style.backgroundColor = 'transparent')}
                      >
                        <span className="font-mono font-semibold">{e.ticker}</span>
                        <span className="ml-2" style={{ color: 'var(--text-muted)' }}>{e.name}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>

            {/* Expiration - single-select dropdown; nearest modes acquire at most two expiries. */}
            <div className="screener-filter-field screener-filter-field--structural w-full sm:w-auto min-w-0">
              <ExpirationFilter
                value={expFilter}
                onChange={setExpFilter}
                options={expDropdownOptions}
                loadingDates={loadingDates}
                datesLoaded={datesLoaded}
              />
              {datesLoaded && (
                <button
                  onClick={selectNearestOnly}
                  className="mt-1 sm:ml-1 text-[10px] px-2 py-1 rounded transition-colors min-h-[32px]"
                  style={{ color: 'var(--accent-light)', backgroundColor: 'var(--accent-bg)' }}
                >
                  Nearest per ETF
                </button>
              )}
            </div>

            {/* Delta (abs) */}
            <div className="screener-filter-field screener-filter-field--local w-full sm:w-auto min-w-0">
              <div className="screener-filter-group-tag"><strong>Refine loaded data</strong><span>Updates instantly</span></div>
              <label className="block text-[10px] uppercase tracking-wider mb-1" style={{ color: 'var(--text-muted)' }}>Delta (abs)</label>
              <select value={deltaFilter} onChange={e => setDeltaFilter(e.target.value)}
                className="w-full sm:w-auto rounded-lg px-3 py-2 sm:py-1.5 text-base sm:text-xs outline-none cursor-pointer min-h-[44px] sm:min-h-0"
                style={{ backgroundColor: 'var(--input-bg)', border: '1px solid var(--border)', color: 'var(--text)' }}>
                {DELTA_OPTIONS.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
              </select>
            </div>

            {/* Moneyness */}
            <div className="screener-filter-field screener-filter-field--local w-full sm:w-auto min-w-0">
              <label className="block text-[10px] uppercase tracking-wider mb-1" style={{ color: 'var(--text-muted)' }}>Moneyness</label>
              <select value={moneynessFilter} onChange={e => setMoneynessFilter(e.target.value)}
                className="w-full sm:w-auto rounded-lg px-3 py-2 sm:py-1.5 text-base sm:text-xs outline-none cursor-pointer min-h-[44px] sm:min-h-0"
                style={{ backgroundColor: 'var(--input-bg)', border: '1px solid var(--border)', color: 'var(--text)' }}>
                {MONEYNESS_OPTIONS.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
              </select>
            </div>

            {/* Ann Yield */}
            <div className="screener-filter-field screener-filter-field--local w-full sm:w-auto min-w-0">
              <label htmlFor="screener-yield-bid" className="block text-[10px] uppercase tracking-wider mb-1" style={{ color: 'var(--text-muted)' }}>Annualized Yield Bid</label>
              <select id="screener-yield-bid" value={yieldFilter} onChange={e => setYieldFilter(e.target.value)}
                className="w-full sm:w-auto rounded-lg px-3 py-2 sm:py-1.5 text-base sm:text-xs outline-none cursor-pointer min-h-[44px] sm:min-h-0"
                style={{ backgroundColor: 'var(--input-bg)', border: '1px solid var(--border)', color: 'var(--text)' }}>
                {YIELD_OPTIONS.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
              </select>
            </div>

            {/* Ann Yield at Last: local refinement against the canonical AY-at-Last field. */}
            <div className="screener-filter-field screener-filter-field--local w-full sm:w-auto min-w-0">
              <label htmlFor="screener-yield-last" className="block text-[10px] uppercase tracking-wider mb-1" style={{ color: 'var(--text-muted)' }}>Annualized Yield Last</label>
              <select id="screener-yield-last" value={yieldLastFilter} onChange={e => setYieldLastFilter(e.target.value)}
                className="w-full rounded-lg px-3 py-2 sm:py-1.5 text-base sm:text-xs outline-none cursor-pointer min-h-[44px] sm:min-h-0"
                style={{ backgroundColor: 'var(--input-bg)', border: '1px solid var(--border)', color: 'var(--text)' }}>
                {YIELD_OPTIONS.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
              </select>
            </div>

            {/* Min OI */}
            <div className="screener-filter-field screener-filter-field--local w-full sm:w-auto min-w-0">
              <label className="block text-[10px] uppercase tracking-wider mb-1" style={{ color: 'var(--text-muted)' }}>Min OI</label>
              <select value={oiFilter} onChange={e => setOiFilter(e.target.value)}
                className="w-full sm:w-auto rounded-lg px-3 py-2 sm:py-1.5 text-base sm:text-xs outline-none cursor-pointer min-h-[44px] sm:min-h-0"
                style={{ backgroundColor: 'var(--input-bg)', border: '1px solid var(--border)', color: 'var(--text)' }}>
                {OI_OPTIONS.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
              </select>
            </div>

            {/* Min Volume */}
            <div className="screener-filter-field screener-filter-field--local w-full sm:w-auto min-w-0">
              <label className="block text-[10px] uppercase tracking-wider mb-1" style={{ color: 'var(--text-muted)' }}>Min Vol</label>
              <select value={volFilter} onChange={e => setVolFilter(e.target.value)}
                className="w-full sm:w-auto rounded-lg px-3 py-2 sm:py-1.5 text-base sm:text-xs outline-none cursor-pointer min-h-[44px] sm:min-h-0"
                style={{ backgroundColor: 'var(--input-bg)', border: '1px solid var(--border)', color: 'var(--text)' }}>
                {VOL_OPTIONS.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
              </select>
            </div>

            {/* Current ATM implied volatility versus trailing realized-volatility range. */}
            <div className="screener-filter-field screener-filter-field--local w-full sm:w-auto min-w-0">
              <div className="flex items-end gap-1 mb-1">
                <label className="block text-[10px] uppercase tracking-wider" style={{ color: 'var(--text-muted)' }}>IV vs 1Y Realized Range</label>
                <details className="screener-iv-help relative">
                  <summary aria-label="Explain IV versus 1Y realized range">?</summary>
                  <p className="motion-popover" role="tooltip">Current ATM put IV positioned in the trailing 1-year range of 4-week realized volatility. This is not traditional historical IV Rank.</p>
                </details>
              </div>
              <select value={ivVsRealizedRangeFilter} onChange={e => setIvVsRealizedRangeFilter(e.target.value)}
                className="w-full sm:w-auto rounded-lg px-3 py-2 sm:py-1.5 text-base sm:text-xs outline-none cursor-pointer min-h-[44px] sm:min-h-0"
                style={{ backgroundColor: 'var(--input-bg)', border: '1px solid var(--border)', color: 'var(--text)' }}>
                {IV_VS_REALIZED_RANGE_OPTIONS.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
              </select>
            </div>

            {/* Recent-trade evidence filter. */}
            <label className="screener-filter-field screener-filter-field--local flex min-h-[44px] sm:min-h-0 items-center gap-1.5 text-xs cursor-pointer" style={{ color: 'var(--text-muted)' }}>
              <input type="checkbox" checked={recentTradesOnly} onChange={event => setRecentTradesOnly(event.target.checked)} className="rounded" />
              <span>Recent Trades Only</span>
              <span className="text-[10px]" style={{ color: 'var(--text-dim)' }}>≤15 sessions</span>
            </label>

            {/* Buttons */}
            <div className="flex gap-2 w-full sm:w-auto">
              <button
                onClick={handleLoad}
                disabled={loading}
                className="button-primary flex-1 sm:flex-none justify-center px-4 py-2 sm:py-1.5 text-white text-xs rounded-lg disabled:opacity-50 disabled:cursor-not-allowed flex items-center gap-1.5 min-h-[44px] sm:min-h-0"
                style={{ backgroundColor: 'var(--accent)' }}
              >
                {loading ? <Loader2 className="w-3 h-3 animate-spin" /> : <Search className="w-3 h-3" />}
                {loading ? progress.total > 0 ? `Scanning ETFs (${progress.current} of ${progress.total})` : 'Scanning...' : 'Load'}
              </button>
              <button
                onClick={clearFilters}
                className="button-secondary px-3 py-2 sm:py-1.5 text-xs rounded-lg min-h-[44px] sm:min-h-0"
                style={{ backgroundColor: 'var(--border)', color: 'var(--text-secondary)' }}
              >
                Clear
              </button>
            </div>

          </div>
          <aside className="screener-vix-panel hidden sm:flex" aria-label="VIX market context">
            <div className="screener-vix-panel__header">
              <span className="text-[10px] font-medium uppercase tracking-wider" style={{ color: 'var(--text-muted)' }}>VIX</span>
              <button type="button" onClick={loadVix} disabled={vixLoading} className="p-0.5 rounded transition-opacity hover:opacity-70 disabled:opacity-50" aria-label="Refresh VIX market data">
                <RefreshCw className={`w-3 h-3 ${vixLoading ? 'animate-spin' : ''}`} style={{ color: 'var(--text-muted)' }} />
              </button>
            </div>
            <div className="screener-vix-panel__plot">
              {vixLoading && !vixData ? (
                <div className="flex h-full items-center justify-center">
                  <Loader2 className="w-4 h-4 animate-spin" style={{ color: 'var(--text-muted)' }} />
                </div>
              ) : vixData ? (
                <SparklineChart data={vixData.sparkline} color={vixLineColor} width={320} height={96} />
              ) : (
                <div className="flex h-full items-center justify-center text-xs" style={{ color: 'var(--text-muted)' }}>N/A</div>
              )}
            </div>
            {vixData && <>
              <div className="flex items-center justify-between gap-2 mt-1">
                <span className="text-xs font-mono font-semibold" style={{ color: 'var(--text)' }}>{vixData.price.toFixed(2)}</span>
                <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded" style={{ color: vixStatus.color, backgroundColor: `${vixStatus.color}15` }}>{vixStatus.text}</span>
              </div>
              <div className="text-[9px] mt-0.5" data-evidence-freshness={vixEvidenceLabel.toLowerCase().replace(/ /g, '-')} style={{ color: vixEvidenceLabel === 'Retained stale' ? 'var(--yellow)' : 'var(--text-dim)' }}>
                {vixEvidenceLabel} · {vixObservationLabel}
              </div>
            </>}
          </aside>
          </div>

          {/* Progress bar (Opt 6) */}
          {loading && progress.total > 0 && (
            <div className="mt-3">
              <div className="h-1.5 rounded-full overflow-hidden" style={{ backgroundColor: 'var(--border)' }}>
                <div
                  role="progressbar"
                  aria-label="Screener ETF acquisition progress"
                  aria-valuemin={0}
                  aria-valuemax={progress.total}
                  aria-valuenow={progress.current}
                  className="h-full rounded-full"
                  style={{ width: `${progressPct}%`, backgroundColor: 'var(--accent)' }}
                />
              </div>
              <div className="text-[10px] mt-1" style={{ color: 'var(--text-muted)' }}>
                {progressPct}% of ETF acquisition settled
              </div>
            </div>
          )}

          {loaded && <div className="mt-2 text-[10px]" data-evidence-freshness={datasetFreshness} style={{ color: datasetFreshness === 'retained-stale' ? 'var(--yellow)' : 'var(--text-muted)' }}>{loading ? datasetObservedAt ? `Updating · showing retained data observed ${new Date(datasetObservedAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}` : 'Updating · showing prior dataset' : loadError ? datasetObservedAt ? `Refresh failed · showing retained data observed ${new Date(datasetObservedAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}` : 'Refresh failed · showing prior dataset' : datasetFreshness === 'retained-stale' ? `Showing retained evidence ? observed ${datasetObservedAt ? new Date(datasetObservedAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : '?'}` : datasetFreshness === 'cached-current' ? `Cached · observed ${datasetObservedAt ? new Date(datasetObservedAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : '—'}` : `Current · observed ${datasetObservedAt ? new Date(datasetObservedAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : '—'}`}</div>}

          {slowWarning && (
            <div className="flex items-center gap-2 mt-3 text-xs" style={{ color: 'var(--yellow)' }}>
              <AlertTriangle className="w-3.5 h-3.5" />
              This is taking longer than expected — try narrowing your filters
            </div>
          )}
          {scanFailureCount > 0 && (
            <div className="flex flex-wrap items-center gap-2 mt-3 text-xs" style={{ color: 'var(--yellow)' }}>
              <span className="flex items-center gap-2"><AlertTriangle className="w-3.5 h-3.5" /> Some results could not be loaded.</span>
              {retryState && !hasStructuralCriteriaChanged && !loading && <button type="button" onClick={() => void handleRetryFailedResults()} className="inline-flex min-h-10 items-center gap-1.5 rounded-lg border px-3 py-1.5 font-semibold" style={{ borderColor: 'var(--border)', color: 'var(--text)' }}><RefreshCw className="h-3.5 w-3.5" /> Retry failed results</button>}
            </div>
          )}
          {loadError && !loading && (
            <div role="alert" className="flex items-center gap-2 mt-3 text-xs" style={{ color: 'var(--red)' }}>
              <AlertTriangle className="w-3.5 h-3.5" />
              <span>{loadError} Click Load to retry.</span>
            </div>
          )}
        </div>

        {/* Confirmation dialog */}
        {showConfirm && (
          <div ref={confirmOverlayRef} className="motion-backdrop-surface fixed inset-0 z-50 flex items-end justify-center p-0 sm:items-center sm:p-3" style={{ backgroundColor: 'rgba(0,0,0,0.5)' }}>
            <div ref={confirmPanelRef} role="dialog" aria-modal="true" aria-labelledby="screener-confirm-title" tabIndex={-1} className="motion-modal mobile-confirm-sheet max-h-[85dvh] w-full max-w-sm overflow-y-auto rounded-t-2xl p-4 outline-none sm:rounded-xl sm:p-6" style={{ backgroundColor: 'var(--surface)', border: '1px solid var(--border)' }}>
              <h3 id="screener-confirm-title" className="text-sm font-semibold mb-2" style={{ color: 'var(--text)' }}>Scan All ETFs?</h3>
              <p className="text-xs mb-4" style={{ color: 'var(--text-muted)' }}>
                Scanning all ETFs uses {FULL_SCAN_BATCH_COUNT} shared market-data batch requests. Proceed?
              </p>
              <div className="flex gap-2 justify-end">
                <button
                  onClick={() => setShowConfirm(false)}
                  className="pressable px-3 py-1.5 text-xs font-medium rounded-lg"
                  style={{ backgroundColor: 'var(--border)', color: 'var(--text-secondary)' }}
                >
                  Cancel
                </button>
                <button
                  onClick={() => executeLoad({ ...currentCriteria, selectedETFs: ETF_LIST })}
                  className="pressable px-4 py-1.5 text-white text-xs font-medium rounded-lg"
                  style={{ backgroundColor: 'var(--accent)' }}
                >
                  Confirm
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Results header */}
        <div className="screener-results-toolbar flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 mb-2 px-1">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1"><span className="screener-results-kicker">Loaded contracts</span><span className="font-mono text-sm font-semibold" style={{ color: 'var(--text)' }}>{loaded ? sortedRows.length : '—'}</span>{loaded && <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>visible after local filters</span>}</div>
            {hasStructuralCriteriaChanged && (
              <div className="text-[10px] mt-0.5" style={{ color: 'var(--yellow)' }}>
                Inputs changed - click Load to refresh results.
              </div>
            )}
          </div>
          <label className="screener-volume-toggle flex items-center gap-1.5 text-xs cursor-pointer min-h-[40px]" style={{ color: 'var(--text-muted)' }}>
            <input
              type="checkbox"
              checked={showVolOI}
              onChange={e => setShowVolOI(e.target.checked)}
              className="rounded"
            />
            Show Volume / OI columns
          </label>
          <label className="screener-volume-toggle flex items-center gap-1.5 text-xs cursor-pointer min-h-[40px]" style={{ color: 'var(--text-muted)' }}>
            <input type="checkbox" checked={showNominalYields} onChange={event => handleNominalYieldToggle(event.target.checked)} className="rounded" />
            Show Nominal Yields
          </label>
        </div>

        <div className="mb-3 grid grid-cols-[1fr_auto] gap-2 md:hidden">
          <label className="min-w-0">
            <span className="sr-only">Sort results</span>
            <select value={sortField} onChange={event => setSortField(event.target.value as ScreenerSortField)} className="min-h-[44px] w-full rounded-lg px-3 text-base outline-none" style={{ backgroundColor: 'var(--surface)', border: '1px solid var(--border)', color: 'var(--text)' }}>
              <option value="annYieldBid">AY Bid</option>
              <option value="ticker">Ticker</option>
              <option value="expDate">Expiration</option>
              <option value="strike">Strike</option>
              <option value="delta">Delta</option>
              <option value="last">Last</option>
              <option value="bid">Bid</option>
              <option value="ask">Ask</option>
              <option value="iv">IV</option>
              <option value="lastTradeDate">Last Trade</option>
              <option value="openInterest">Open interest</option>
            </select>
          </label>
          <button type="button" onClick={() => setSortDir(current => current === 'asc' ? 'desc' : 'asc')} className="pressable tap-target rounded-lg px-3 text-xs font-semibold" style={{ backgroundColor: 'var(--surface)', border: '1px solid var(--border)', color: 'var(--text-muted)' }} aria-label={`Sort ${sortDir === 'asc' ? 'descending' : 'ascending'}`}>
            {sortDir === 'asc' ? 'Low → High' : 'High → Low'}
          </button>
        </div>

        <div className="space-y-2 md:hidden">
          {!loaded && !loading && (
            <div className="rounded-xl px-5 py-12 text-center" style={{ backgroundColor: 'var(--surface)', border: '1px solid var(--border)' }}>
              <Search className="mx-auto mb-3 h-6 w-6" style={{ color: 'var(--text-dim)' }} />
              <p className="text-sm font-semibold" style={{ color: 'var(--text)' }}>Ready to scan</p>
              <p className="mt-1 text-xs" style={{ color: 'var(--text-muted)' }}>Choose filters above, then tap Load.</p>
            </div>
          )}
           {loaded && sortedRows.length === 0 && (
             <div className={`rounded-xl px-5 ${hasIncompleteCoverage ? 'py-10' : 'py-4'} text-center`} style={{ backgroundColor: 'var(--surface)', border: '1px solid var(--border)' }}>
               <p className="text-sm font-semibold" style={{ color: 'var(--text)' }}>{noMatchTitle}</p>
               <p className="mt-1 text-xs" style={{ color: 'var(--text-muted)' }}>{noMatchDescription}</p>
               <button type="button" onClick={() => setMobileFiltersOpen(true)} className="tap-target mt-4 rounded-lg px-4 text-xs font-semibold" style={{ backgroundColor: 'var(--accent-bg)', color: 'var(--accent-light)', border: '1px solid var(--accent-border)' }}>Adjust filters</button>
            </div>
          )}
          {sortedRows.map(row => (
            <article key={`mobile-${row.ticker}-${row.expDate}-${row.strike}`} className="pressable rounded-xl p-3" style={{ backgroundColor: 'var(--surface)', border: '1px solid var(--border)' }}>
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <Link to={buildOptionsPath(row.ticker, row.expDate)} state={optionsNavigationState} onClick={rememberScreenerNavigation} className="tap-target inline-flex items-center font-mono text-base font-bold" style={{ color: 'var(--accent-light)' }}>{row.ticker}</Link>
                    <span className="rounded-md px-1.5 py-0.5 text-[10px] font-semibold" title={row.moneynessState ? shortPutMoneynessPresentation(row.moneynessState).accessibleLabel : undefined} style={{ color: row.moneynessColor, backgroundColor: row.moneynessState ? shortPutMoneynessPresentation(row.moneynessState).backgroundColor ?? 'var(--surface-alt)' : 'var(--surface-alt)', border: `1px solid ${row.moneynessState ? shortPutMoneynessPresentation(row.moneynessState).borderColor : 'var(--border)'}` }}>{row.moneynessLabel}</span>
                    {row.integrityStatus === 'invalid' && <span className="text-[10px] font-semibold" style={{ color: 'var(--yellow)' }}>Quote inconsistent</span>}
                  </div>
                  <p className="text-[11px]" style={{ color: 'var(--text-muted)' }}>{row.expLabel} · {row.dte} DTE · Underlying ${formatPrice(row.currentPrice)}</p>
                </div>
                <button
                  type="button"
                  onClick={() => setSelectedOption({ sourceRowKey: `${row.ticker}-${row.expDate}-${row.strike}`, option: optionDetailFromScreenerRow(row), ticker: row.ticker, expirationLabel: row.expLabel, dte: row.dte, underlyingPrice: row.currentPrice != null && row.currentPrice > 0 ? row.currentPrice : null })}
                  className="pressable tap-target rounded-lg px-3 text-right"
                  style={{ backgroundColor: 'var(--accent-bg)', border: '1px solid var(--accent-border)' }}
                  aria-label={`Open option details for ${row.ticker} ${formatPrice(row.strike)} put`}
                >
                  <span className="block text-[9px] uppercase tracking-wider" style={{ color: 'var(--text-dim)' }}>Strike</span>
                  <span className="font-mono text-sm font-bold" style={{ color: 'var(--accent-light)' }}>${formatPrice(row.strike)}</span>
                </button>
              </div>
              <div className="mt-2 grid grid-cols-4 gap-1.5 border-t pt-2" style={{ borderColor: 'var(--border)' }}>
                {[
                  ['Last', formatOptionQuoteValue('last', row.last, value => `$${formatPrice(value)}`), 'var(--text)'],
                  ['Bid', formatOptionQuoteValue('bid', row.bid, value => `$${formatPrice(value)}`), 'var(--green)'],
                  ['Ask', formatOptionQuoteValue('ask', row.ask, value => `$${formatPrice(value)}`), 'var(--text)'],
                  ['AY Bid', row.annYieldBid != null ? `${row.annYieldBid.toFixed(1)}%` : '—', annYieldColor(row.annYieldBid)],
                ].map(([label, value, color]) => (
                  <div key={label} className="min-w-0 rounded-lg p-2 text-center" style={{ backgroundColor: 'var(--surface-alt)' }}>
                    <div className="truncate text-[9px] uppercase tracking-wider" style={{ color: 'var(--text-dim)' }}>{label}</div>
                    <div className="truncate font-mono text-xs font-semibold tabular-nums" style={{ color }}>{value}</div>
                  </div>
                ))}
              </div>
              <p className="mt-2 text-[11px] font-mono" style={{ color: 'var(--text-muted)' }}>Δ {formatScreenerDelta(row.delta)} · IV {row.iv != null ? `${row.iv.toFixed(1)}%` : '—'}</p>
              <p className="mt-1 text-[10px] font-mono" style={{ color: 'var(--text-dim)' }}>Last trade {formatOptionLastTradeDate(row.lastTradeDate)}</p>
              {showNominalYields && <p className="mt-1 text-[10px] font-mono" style={{ color: 'var(--text-secondary)' }}>NY Last {row.nomYieldLast != null ? `${row.nomYieldLast.toFixed(2)}%` : '—'} · Bid {row.nomYieldBid != null ? `${row.nomYieldBid.toFixed(2)}%` : '—'} · Ask {row.nomYieldAsk != null ? `${row.nomYieldAsk.toFixed(2)}%` : '—'}</p>}
              {showVolOI && <p className="mt-2 text-[11px] font-mono" style={{ color: 'var(--text-muted)' }}>Vol {formatNumber(row.volume)} · OI {formatNumber(row.openInterest)} · Vol/OI {row.volOI?.toFixed(2) ?? '—'}</p>}
            </article>
          ))}
        </div>

        {/* Table */}
        <div className="hidden rounded-xl overflow-hidden max-w-full md:block" style={{ backgroundColor: 'var(--surface)', border: '1px solid var(--border)' }}>
          <div onScroll={updateFinancialTableScroll} className="financial-table-scroll overflow-x-auto max-w-full overscroll-contain">
            <table className="screener-table financial-table min-w-[560px] md:min-w-[1120px] xl:min-w-0 w-full text-xs">
              <thead className="sticky top-0 z-10">
                <tr style={{ backgroundColor: 'var(--surface-alt)', borderBottom: '1px solid var(--border)' }}>
                  {columns.map(col => (
                    <th
                      key={col.field}
                      aria-sort={sortField === col.field ? sortDir === 'asc' ? 'ascending' : 'descending' : 'none'}
                      className={`px-2 py-1.5 text-[10px] uppercase tracking-wider font-medium select-none whitespace-nowrap ${col.align} ${
                        col.field === 'ticker' ? 'sticky left-0 z-[3] border-r' : ''
                      } ${col.hideOnMobile ? 'hidden md:table-cell' : ''} ${col.hideOnTablet ? 'hidden lg:table-cell' : ''}`}
                      style={{
                        color: 'var(--text-muted)',
                        backgroundColor: col.field === 'ticker' ? 'var(--surface-alt)' : undefined,
                        borderColor: 'var(--border)',
                      }}
                    >
                      <button type="button" onClick={() => handleSort(col.field)} className="inline-flex min-h-8 items-center gap-0.5 rounded px-1 text-inherit hover:text-[var(--text)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--accent)]">
                        {col.label}
                        <SortIcon field={col.field} />
                      </button>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {!loaded && !loading && (
                  <tr>
                    <td colSpan={columns.length} className="py-16 text-center text-sm" style={{ color: 'var(--text-muted)' }}>
                      Select your filters and click Load to scan options
                    </td>
                  </tr>
                )}
                {loaded && sortedRows.length === 0 && (
                  <tr>
                    <td colSpan={columns.length} className={`${hasIncompleteCoverage ? 'py-12' : 'py-4'} px-4 text-center`} style={{ color: 'var(--text-muted)' }}>
                      <div className="text-sm font-medium mb-2" style={{ color: 'var(--text)' }}>{noMatchTitle}</div>
                      <div className="text-xs mb-4" style={{ color: 'var(--text-muted)' }}>
                        {noMatchDescription} {hasIncompleteCoverage ? 'Retry the incomplete batches before treating this as a true no-match result.' : 'Try relaxing Delta, Moneyness, or Ann. Yield Bid.'}
                      </div>
                      <div className="mx-auto grid max-w-2xl grid-cols-1 sm:grid-cols-2 gap-1.5 text-left">
                        {criteriaSummary.map(([label, value]) => (
                          <div key={label} className="rounded-md px-2 py-1.5" style={{ backgroundColor: 'var(--surface-alt)', border: '1px solid var(--border)' }}>
                            <span className="text-[10px] uppercase tracking-wider" style={{ color: 'var(--text-dim)' }}>{label}: </span>
                            <span className="text-xs font-mono" style={{ color: 'var(--text-secondary)' }}>{value}</span>
                          </div>
                        ))}
                      </div>
                      {hasStructuralCriteriaChanged && (
                        <div className="mt-3 text-xs" style={{ color: 'var(--yellow)' }}>
                          Inputs changed since the last scan. Click Load to refresh results for the current ETF/expiration selection.
                        </div>
                      )}
                    </td>
                  </tr>
                )}
                {sortedRows.map((row, idx) => {
                  const bgStyle = idx % 2 !== 0 ? { backgroundColor: 'var(--row-alt)' } : {};

                  return (
                    <tr key={`${row.ticker}-${row.expDate}-${row.strike}`} data-overlay-active={selectedOption?.sourceRowKey === `${row.ticker}-${row.expDate}-${row.strike}` || undefined} className="transition-colors" style={{ borderBottom: '1px solid var(--border)', ...bgStyle }}>
                      <td className="screener-identity-cell px-2 py-1 text-left whitespace-nowrap sticky left-0 z-[2] border-r" style={{ borderColor: 'var(--border)', backgroundColor: bgStyle.backgroundColor || 'var(--surface)' }}>
                        <div className="flex min-h-[24px] items-center gap-1.5 whitespace-nowrap">
                          <Link
                            to={buildOptionsPath(row.ticker, row.expDate)}
                            state={optionsNavigationState}
                            onClick={rememberScreenerNavigation}
                            className="inline-flex items-center font-mono font-bold hover:opacity-80 transition-opacity"
                            style={{ color: 'var(--accent-light)' }}
                          >
                            {row.ticker}
                          </Link>
                          {row.integrityStatus === 'invalid' && <span className="text-[9px] font-semibold" style={{ color: 'var(--yellow)' }} title={row.integrityReasonCodes?.join(', ')}>Quote inconsistent</span>}
                        </div>
                      </td>
                      <td className="px-2 py-1 text-right font-mono whitespace-nowrap" style={{ color: 'var(--text-secondary)' }}>{row.expLabel}</td>
                      <td className="px-2 py-1 text-right font-mono font-semibold">
                        <button
                          type="button"
                          onClick={() => setSelectedOption({ sourceRowKey: `${row.ticker}-${row.expDate}-${row.strike}`,
                            option: optionDetailFromScreenerRow(row),
                            ticker: row.ticker,
                            expirationLabel: row.expLabel,
                            dte: row.dte,
                            underlyingPrice: row.currentPrice != null && row.currentPrice > 0 ? row.currentPrice : null,
                          })}
                          className="underline-offset-2 hover:underline transition-opacity hover:opacity-85"
                          style={{ color: row.moneynessColor }}
                          title="Open option details"
                          aria-label={`Open option details for ${row.ticker} ${formatPrice(row.strike)} put`}
                        >
                          {formatPrice(row.strike)}
                        </button>
                      </td>
                      <td className="px-2 py-1 text-right font-mono hidden md:table-cell" style={{ color: 'var(--text)' }}>{formatPrice(row.currentPrice)}</td>
                      <td className="px-2 py-1 text-right font-mono hidden md:table-cell" style={{ color: row.moneynessColor }}>
                        {row.moneynessLabel}
                      </td>
                      <td className="px-2 py-1 text-right font-mono" style={{ color: deltaColor(row.delta) }} title={row.deltaSource === 'calculated' ? `Calculated Delta · ${CALCULATED_PUT_DELTA_MODEL.version}` : row.deltaSource === 'provider' ? 'Provider Delta' : 'Delta unavailable'}>
                        {formatScreenerDelta(row.delta)}
                        <span className="sr-only"> {row.deltaSource === 'calculated' ? `Calculated Delta, ${CALCULATED_PUT_DELTA_MODEL.version}` : row.deltaSource === 'provider' ? 'Provider Delta' : 'Delta unavailable'}</span>
                      </td>
                      {OPTION_QUOTE_TABLE_DISPLAY_ORDER.map(field => <td key={field} className={`px-2 py-1 text-right font-mono ${field === 'bid' ? '' : 'hidden md:table-cell'}`} style={{ color: 'var(--text)' }}>{formatOptionQuoteValue(field, row[field], formatPrice)}</td>)}
                      <td className="px-2 py-1 text-right font-mono hidden md:table-cell" style={{ color: ivColor(row.iv) }}>
                        {row.iv != null ? row.iv.toFixed(1) + '%' : '—'}
                      </td>
                      <td className="px-2 py-1 text-right font-mono hidden md:table-cell whitespace-nowrap" title={getOptionLastTradeFreshness(row.lastTradeDate).label ?? 'Last trade age unavailable'} style={{ color: getOptionLastTradeFreshness(row.lastTradeDate).color }}>{formatOptionLastTradeDate(row.lastTradeDate)}</td>
                      {visibleOptionYieldFields(showNominalYields).map(field => {
                        const value = row[field];
                        const column = yieldColumns[field];
                        const nominal = isNominalYieldField(field);
                        return <td key={field} className={`px-2 py-1 text-right font-mono ${nominal ? '' : 'font-medium'} ${column.hideOnMobile ? 'hidden md:table-cell' : ''} ${column.hideOnTablet ? 'hidden lg:table-cell' : ''}`} style={{ color: nominal ? 'var(--text-secondary)' : annYieldColor(value) }}>{value != null ? value.toFixed(2) + '%' : '—'}</td>;
                      })}
                      <td className="px-2 py-1 text-right font-mono hidden md:table-cell" title="Current ATM put IV positioned in the trailing 1-year range of 4-week realized volatility. Not traditional historical IV Rank." style={{ color: row.ivVsRealizedRange != null ? ivVsRealizedRangeColor(row.ivVsRealizedRange) : 'var(--text-dim)' }}>
                        {row.ivVsRealizedRange != null ? row.ivVsRealizedRange.toFixed(0) + '%' : '—'}
                      </td>
                      {showVolOI && (
                        <>
                          <td className="px-2 py-1 text-right font-mono" style={{ color: 'var(--text-secondary)' }}>{formatNumber(row.volume)}</td>
                          <td className="px-2 py-1 text-right font-mono" style={{ color: 'var(--text-secondary)' }}>{formatNumber(row.openInterest)}</td>
                          <td className="px-2 py-1 text-right font-mono" style={{ color: 'var(--text-secondary)' }}>{row.volOI != null ? row.volOI.toFixed(2) : '—'}</td>
                        </>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>

        <footer className="mt-6 pb-4 text-center">
          <p className="text-[10px]" style={{ color: 'var(--text-dim)' }}>Data delayed up to 15 minutes. Not financial advice.</p>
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
