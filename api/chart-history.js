import { fetchYahooChartHistory } from './_lib/chartHistory.js';
import { observeMarketRequest } from './_lib/requestObservability.js';

// Preserve the existing assignment and expiration evidence horizon for
// custom daily charts as well.
const MAX_CUSTOM_RANGE_SECONDS = 366 * 100 * 86_400;

const TIMEFRAME_CONFIG = {
  '1D': {
    range: '1d',
    interval: '1m',
    maxPoints: 800,
    cacheControl: 'public, s-maxage=120, stale-while-revalidate=300',
  },
  '5D': {
    range: '5d',
    interval: '5m',
    maxPoints: 900,
    cacheControl: 'public, s-maxage=300, stale-while-revalidate=900',
  },
  '30D': {
    range: '1mo',
    interval: '1h',
    maxPoints: 800,
    cacheControl: 'public, s-maxage=1800, stale-while-revalidate=3600',
  },
  YTD: {
    range: '1y',
    interval: '1d',
    maxPoints: 800,
    filterYtd: true,
    cacheControl: 'public, s-maxage=14400, stale-while-revalidate=21600',
  },
  '3M': {
    range: '3mo',
    interval: '1d',
    maxPoints: 800,
    cacheControl: 'public, s-maxage=7200, stale-while-revalidate=21600',
  },
  '6M': {
    range: '6mo',
    interval: '1d',
    maxPoints: 800,
    cacheControl: 'public, s-maxage=7200, stale-while-revalidate=21600',
  },
  '1Y': {
    range: '1y',
    interval: '1d',
    maxPoints: 800,
    cacheControl: 'public, s-maxage=7200, stale-while-revalidate=21600',
  },
  '2Y': {
    range: '2y',
    interval: '1d',
    maxPoints: 800,
    cacheControl: 'public, s-maxage=3600, stale-while-revalidate=21600',
  },
  '3Y': {
    range: '3y',
    interval: '1wk',
    maxPoints: 800,
    cacheControl: 'public, s-maxage=43200, stale-while-revalidate=86400',
  },
  '5Y': {
    range: '5y',
    interval: '1wk',
    maxPoints: 800,
    cacheControl: 'public, s-maxage=43200, stale-while-revalidate=86400',
  },
  All: {
    range: 'max',
    interval: '1mo',
    maxPoints: 1000,
    cacheControl: 'public, s-maxage=43200, stale-while-revalidate=86400',
  },
};

function parseDateOnly(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const timestamp = Date.parse(`${value}T00:00:00Z`);
  const seconds = Math.floor(timestamp / 1000);
  return Number.isFinite(seconds) && isoDateFromSeconds(seconds) === value ? seconds : null;
}

function isoDateFromSeconds(value) {
  return new Date(value * 1000).toISOString().slice(0, 10);
}

function assignmentBasisResponse(body, ticker, from, through) {
  // Do not turn an empty/partial chart response into evidence that no split
  // occurred. The client verifies every expected market session before using
  // this public provider evidence to admit a newer share mark.
  return {
    ticker,
    providerSymbol: body.providerSymbol,
    from,
    through,
    sessions: body.points.map(point => point.date.slice(0, 10)),
    splitEvidenceComplete: body.splitEvidenceComplete === true,
    splits: body.corporateActions.filter(action => action.type === 'split').map(action => ({
      date: action.date.slice(0, 10),
      numerator: action.numerator,
      denominator: action.denominator,
      splitRatio: action.splitRatio,
    })),
    fetchedAt: body.fetchedAt,
  };
}

export default async function handler(req, res) {
  const observation = observeMarketRequest(req, res, { endpoint: 'chart-history', tickerCount: 1 });
  const ticker = typeof req.query.ticker === 'string' ? req.query.ticker.trim().toUpperCase() : '';
  const timeframe = typeof req.query.timeframe === 'string' ? req.query.timeframe : '1D';
  const mode = typeof req.query.mode === 'string' ? req.query.mode : null;
  const start = parseDateOnly(req.query.start);
  const end = parseDateOnly(req.query.end);
  const assignmentBasis = mode === 'assignment-basis';
  const verifyingBasis = assignmentBasis || mode === 'expiration-basis';
  const hasDateRange = verifyingBasis || req.query.start != null || req.query.end != null;
  res.setHeader('Access-Control-Allow-Origin', '*');
  if (hasDateRange && (start == null || end == null || end <= start || end - start > MAX_CUSTOM_RANGE_SECONDS)) {
    return res.status(400).json({ error: 'Custom history requires two valid dates in order, at most 100 years apart.' });
  }
  const config = hasDateRange
    ? {
      interval: '1d',
      maxPoints: verifyingBasis ? 36600 : 10000,
      cacheControl: 'public, s-maxage=86400, stale-while-revalidate=604800',
      period1: start,
      period2: end,
      rangeLabel: `${req.query.start}:${req.query.end}`,
    }
    : Object.hasOwn(TIMEFRAME_CONFIG, timeframe) ? TIMEFRAME_CONFIG[timeframe] : null;

  if (!ticker) {
    return res.status(400).json({ error: 'Missing ticker' });
  }

  if (!config) {
    return res.status(400).json({ error: 'Invalid timeframe' });
  }
  res.setHeader('X-PutScanner-Upstream-Requests', '1');

  try {
    const body = await fetchYahooChartHistory({ ticker, timeframe, config, signal: observation.signal });
    if (verifyingBasis) config.cacheControl = 'private, no-store';
    res.setHeader('Cache-Control', config.cacheControl);
    res.setHeader('X-PutScanner-Cache-Strategy', config.cacheControl);
    return res.status(200).json(assignmentBasis
      ? assignmentBasisResponse(body, ticker, String(req.query.start), isoDateFromSeconds(end - 86_400))
      : body);
  } catch (e) {
    return res.status(500).json({ error: e.message || 'Failed to fetch chart history' });
  }
}
