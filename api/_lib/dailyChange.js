import { usMarketDateIso } from '../../shared/marketDate.js';
import { usEquitySessionOnOrBefore } from '../../shared/usEquitySessions.js';
import { normalizePositiveNumber, normalizeProviderTimestampSeconds } from './yahoo.js';

function sessionDate(timestamp) {
  const seconds = normalizeProviderTimestampSeconds(timestamp);
  return seconds == null ? null : usMarketDateIso(seconds);
}

function previousCloseForQuote(result, quoteDate) {
  const meta = result?.meta;
  const explicitClose = normalizePositiveNumber(meta?.previousClose);
  if (explicitClose != null) return explicitClose;

  const timestamps = result?.timestamp;
  if (!quoteDate || !Array.isArray(timestamps) || !timestamps.length) return null;
  // chartPreviousClose precedes the *range*. It is a session reference only
  // when the provider returned a one-day chart for this quote's session.
  if (meta.range === '1d' && sessionDate(timestamps[0]) === quoteDate) {
    return normalizePositiveNumber(meta.chartPreviousClose);
  }
  if (meta.dataGranularity !== '1d' || meta.exchangeTimezoneName !== 'America/New_York') return null;
  const dayBefore = new Date(Date.parse(quoteDate + 'T12:00:00Z') - 86400000).toISOString().slice(0, 10);
  const priorSession = usEquitySessionOnOrBefore(dayBefore);
  const closes = result.indicators?.quote?.[0]?.close;
  if (!priorSession || !Array.isArray(closes) || closes.length !== timestamps.length) return null;
  for (let index = timestamps.length - 1; index >= 0; index--) {
    const date = sessionDate(timestamps[index]);
    if (date === priorSession) return normalizePositiveNumber(closes[index]);
    if (date && date < priorSession) break;
  }
  return null;
}

export function yahooDailyChange(result, intraday) {
  const price = normalizePositiveNumber(result?.meta?.regularMarketPrice);
  const quoteDate = sessionDate(result?.meta?.regularMarketTime);
  const sameQuoteSession = quoteDate && result?.meta?.symbol && intraday?.meta?.symbol === result.meta.symbol
    && sessionDate(intraday.meta.regularMarketTime) === quoteDate;
  const intradayClose = sameQuoteSession ? previousCloseForQuote(intraday, quoteDate) : null;
  const previousClose = intradayClose ?? previousCloseForQuote(result, quoteDate);
  const change = price != null && previousClose != null ? price - previousClose : null;
  const changePct = change == null ? null : change / previousClose * 100;
  return { previousClose, change, changePct };
}
