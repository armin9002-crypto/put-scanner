import { normalizeFiniteNumber, normalizeProviderTimestampSeconds, normalizeTimestampSeconds, readYahooJson, yahooFetch } from './yahoo.js';
import { buildCanonicalYtdView } from '../../shared/ytdBaseline.js';

function downsample(points, maxPoints) {
  if (points.length <= maxPoints) return points;
  const sampled = [];
  const step = (points.length - 1) / (maxPoints - 1);
  let lastIndex = -1;
  for (let index = 0; index < maxPoints; index += 1) {
    const sourceIndex = Math.min(points.length - 1, Math.round(index * step));
    if (sourceIndex !== lastIndex) sampled.push(points[sourceIndex]);
    lastIndex = sourceIndex;
  }
  return sampled;
}

function displayTickerFor(ticker) {
  if (ticker === '^VIX') return 'VIX';
  if (ticker === '^VXN') return 'VXN';
  return ticker;
}

export async function fetchYahooChartHistory({ ticker, timeframe, config, endpoint = 'chart', timeoutMs, signal }) {
  const hasDateRange = config.period1 != null && config.period2 != null;
  const rangeParams = hasDateRange ? `period1=${config.period1}&period2=${config.period2}` : `range=${config.range}`;
  const url = `https://query2.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(ticker)}?interval=${config.interval}&${rangeParams}&events=div%2Csplits%2CcapitalGains`;
  const yahooRes = await yahooFetch(url, { endpoint, signal, ...(timeoutMs ? { timeoutMs } : {}) });
  if (!yahooRes.ok) throw new Error(`Yahoo chart request failed with ${yahooRes.status}`);
  const data = await readYahooJson(yahooRes, endpoint);
  const result = data?.chart?.result?.[0];
  if (!result) throw new Error(data?.chart?.error?.description || 'No chart data returned');

  const timestamps = result.timestamp || [];
  const closes = result.indicators?.quote?.[0]?.close || [];
  const allPoints = timestamps.map((timestamp, index) => {
    const normalizedTimestamp = normalizeTimestampSeconds(timestamp);
    const normalizedPrice = normalizeFiniteNumber(closes[index]);
    if (normalizedTimestamp == null || normalizedPrice == null) return null;
    return { timestamp: normalizedTimestamp, date: new Date(normalizedTimestamp * 1000).toISOString(), price: normalizedPrice };
  }).filter(Boolean);
  const ytdView = config.filterYtd ? buildCanonicalYtdView(allPoints, new Date()) : null;
  const rawPoints = ytdView?.points ?? allPoints;
  const points = downsample(rawPoints, config.maxPoints);
  const corporateActions = [
    ...Object.values(result.events?.splits || {}).map(event => ({
      type: 'split',
      timestamp: normalizeTimestampSeconds(event?.date),
      date: normalizeTimestampSeconds(event?.date) == null ? null : new Date(normalizeTimestampSeconds(event.date) * 1000).toISOString(),
      splitRatio: typeof event?.splitRatio === 'string' ? event.splitRatio : null,
      numerator: normalizeFiniteNumber(event?.numerator),
      denominator: normalizeFiniteNumber(event?.denominator),
    })),
    ...Object.values(result.events?.dividends || {}).map(event => ({
      type: 'dividend',
      timestamp: normalizeTimestampSeconds(event?.date),
      date: normalizeTimestampSeconds(event?.date) == null ? null : new Date(normalizeTimestampSeconds(event.date) * 1000).toISOString(),
      amount: normalizeFiniteNumber(event?.amount),
    })),
    ...Object.values(result.events?.capitalGains || {}).map(event => ({
      type: 'capital_gain',
      timestamp: normalizeTimestampSeconds(event?.date),
      date: normalizeTimestampSeconds(event?.date) == null ? null : new Date(normalizeTimestampSeconds(event.date) * 1000).toISOString(),
      amount: normalizeFiniteNumber(event?.amount),
    })),
  ].filter(event => event.timestamp != null && event.date != null);
  const rawSplits = Object.entries(result.events?.splits || {});
  // A malformed provider split must survive as an incomplete-evidence signal,
  // rather than being filtered out and misread as "no split" downstream.
  const record = value => value != null && typeof value === 'object' && !Array.isArray(value);
  const meta = result.meta || {};
  // A successful Yahoo events-requested range omits the optional events object
  // on no-action intervals. Truncated daily observations are never sufficient.
  const splitEvidenceComplete = !data.chart.error && data.chart.result.length === 1
    && timestamps.length > 0 && closes.length === timestamps.length && allPoints.length === timestamps.length
    && allPoints.every((point, index) => point.price > 0 && (!index || point.timestamp > allPoints[index - 1].timestamp))
    && meta.currency === 'USD' && meta.exchangeTimezoneName === 'America/New_York' && meta.dataGranularity === '1d'
    && (result.events === undefined || (record(result.events) && (result.events.splits === undefined || record(result.events.splits))))
    && rawSplits.every(([key, event]) => {
    const numerator = normalizeFiniteNumber(event?.numerator);
    const denominator = normalizeFiniteNumber(event?.denominator);
    const date = normalizeTimestampSeconds(event?.date);
    const dateKey = normalizeTimestampSeconds(key);
    if (date == null || dateKey == null || date !== dateKey || numerator == null || denominator == null || numerator <= 0 || denominator <= 0) return false;
    if (typeof event?.splitRatio === 'string') {
      const ratio = /^(\d+(?:\.\d+)?)\s*:\s*(\d+(?:\.\d+)?)$/.exec(event.splitRatio);
      if (!ratio || Number(ratio[1]) !== numerator || Number(ratio[2]) !== denominator) return false;
    }
    return true;
  });
  // An unreadable distribution date cannot be silently dropped when assessing
  // the option deliverable. The ordinary chart can still display its prices.
  const corporateActionEvidenceComplete = splitEvidenceComplete && ['ETF', 'EQUITY'].includes(meta.instrumentType)
    && closes.every(price => typeof price === 'number' && Number.isFinite(price) && price > 0)
    && ['dividends', 'capitalGains'].every(kind => {
      const events = result.events?.[kind];
      return events === undefined || (record(events) && Object.entries(events).every(([key, event]) => {
        const timestamp = normalizeTimestampSeconds(event?.date);
        return timestamp != null && timestamp === normalizeTimestampSeconds(key);
      }));
    });
  return {
    ticker,
    // Kept separately from the requested ticker so consumers that require an
    // exact instrument identity can reject aliases or provider substitutions.
    providerSymbol: typeof meta.symbol === 'string' ? meta.symbol.toUpperCase() : null,
    displayTicker: displayTickerFor(ticker),
    timeframe: hasDateRange ? 'custom' : timeframe,
    points,
    corporateActions,
    splitEvidenceComplete,
    corporateActionEvidenceComplete,
    previousClose: normalizeFiniteNumber(meta.chartPreviousClose) ?? normalizeFiniteNumber(meta.previousClose) ?? null,
    latestPrice: normalizeFiniteNumber(meta.regularMarketPrice) ?? points.at(-1)?.price ?? null,
    providerMarketTime: normalizeProviderTimestampSeconds(meta.regularMarketTime),
    fetchedAt: Date.now(),
    ...(ytdView ? { ytdBaseline: ytdView.baseline, ytdPreYearPoints: ytdView.preYearPoints } : {}),
    metadata: {
      range: hasDateRange ? config.rangeLabel : config.range,
      interval: config.interval,
      filter: config.filterYtd ? 'year-to-date' : undefined,
      sourcePoints: rawPoints.length,
      ...(ytdView ? { ytdMarketYear: ytdView.marketYear } : {}),
    },
  };
}
