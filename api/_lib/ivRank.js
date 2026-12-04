import { isShareOptionInstrument, isStandardYahooPut, verifiedYahooOptionInstrument } from '../../shared/yahooOptionIdentity.js';
import {
  fetchYahooOptions,
  getYahooSession,
  normalizeFiniteNumber,
  normalizePositiveNumber,
  readYahooJson,
  yahooFetch,
} from './yahoo.js';

export function currentAtmIvFromOptionData(optionData, ticker) {
  const result = optionData?.optionChain?.result?.[0];
  if (!verifiedYahooOptionInstrument(result, ticker) || !isShareOptionInstrument(result)) return null;
  const currentPrice = normalizePositiveNumber(result.quote?.regularMarketPrice);
  const puts = Array.isArray(result.options?.[0]?.puts) ? result.options[0].puts : [];
  let atmIV = null;
  let minDistance = Infinity;
  if (currentPrice != null) {
    for (const put of puts) {
      if (!isStandardYahooPut(put, ticker, result.options[0].expirationDate)) continue;
      const strike = normalizePositiveNumber(put.strike);
      const rawIv = normalizePositiveNumber(put.impliedVolatility);
      if (strike == null || rawIv == null) continue;
      const distance = Math.abs(strike - currentPrice);
      if (distance < minDistance) {
        minDistance = distance;
        atmIV = rawIv < 5 ? rawIv * 100 : rawIv;
      }
    }
  }
  return atmIV;
}

export function calculateIvVsRealizedVolFromCloses(atmIV, closes) {
  const validCloses = closes.map(normalizeFiniteNumber).filter(value => value != null);
  if (validCloses.length < 20) return emptyVolatilityContext(atmIV);

  const weeklyVols = [];
  for (let index = 4; index < validCloses.length; index += 1) {
    const window = validCloses.slice(index - 4, index + 1);
    const returns = [];
    for (let offset = 1; offset < window.length; offset += 1) {
      if (window[offset - 1] > 0) returns.push(Math.log(window[offset] / window[offset - 1]));
    }
    if (returns.length < 3) continue;
    const mean = returns.reduce((total, value) => total + value, 0) / returns.length;
    const variance = returns.reduce((total, value) => total + (value - mean) ** 2, 0) / returns.length;
    weeklyVols.push(Math.sqrt(variance) * Math.sqrt(52) * 100);
  }

  if (weeklyVols.length < 5) return emptyVolatilityContext(atmIV);
  const realizedVolLow = Math.min(...weeklyVols);
  const realizedVolHigh = Math.max(...weeklyVols);
  const observationPercent = weeklyVols.filter(value => value < atmIV).length / weeklyVols.length * 100;
  const rangePosition = realizedVolHigh > realizedVolLow ? (atmIV - realizedVolLow) / (realizedVolHigh - realizedVolLow) * 100 : 50;
  return {
    currentIV: Math.round(atmIV * 100) / 100,
    rangePosition: Math.round(Math.max(0, Math.min(100, rangePosition)) * 10) / 10,
    observationPercent: Math.round(observationPercent * 10) / 10,
    realizedVolLow: Math.round(realizedVolLow * 10) / 10,
    realizedVolHigh: Math.round(realizedVolHigh * 10) / 10,
    observationCount: weeklyVols.length,
  };
}

function emptyVolatilityContext(currentIV) {
  return { currentIV, rangePosition: null, observationPercent: null, realizedVolLow: null, realizedVolHigh: null, observationCount: 0 };
}

export async function fetchYahooVolatilityContext(ticker, options = {}) {
  const optionData = options.optionData ?? await fetchYahooOptions(ticker, null, options);
  const atmIV = currentAtmIvFromOptionData(optionData, ticker);
  if (atmIV == null) return emptyVolatilityContext(null);

  const session = await getYahooSession(ticker, false, { onAttempt: options.onAttempt, timeoutMs: options.timeoutMs, signal: options.signal });
  const now = Math.floor(Date.now() / 1000);
  const oneYearAgo = now - 365 * 24 * 60 * 60;
  const chartUrl = `https://query2.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(ticker)}?period1=${oneYearAgo}&period2=${now}&interval=1wk&crumb=${encodeURIComponent(session.crumb)}`;
  const chartResponse = await yahooFetch(chartUrl, {
    endpoint: 'chart',
    timeoutMs: options.timeoutMs,
    signal: options.signal,
    onAttempt: options.onAttempt,
    fetchOptions: { headers: { Cookie: session.cookie } },
  });
  if (!chartResponse.ok) {
    const error = new Error(`Yahoo chart request failed for ${ticker}`);
    error.status = chartResponse.status;
    throw error;
  }
  const chartData = await readYahooJson(chartResponse, 'chart');
  const closes = chartData?.chart?.result?.[0]?.indicators?.quote?.[0]?.close || [];
  return calculateIvVsRealizedVolFromCloses(atmIV, closes);
}
