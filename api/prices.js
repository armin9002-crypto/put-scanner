import { normalizeFiniteNumber, normalizePositiveNumber, normalizeProviderTimestampSeconds, readYahooJson, yahooFetch } from './_lib/yahoo.js';
import { mapWithConcurrency } from '../shared/concurrency.js';
import { observeMarketRequest } from './_lib/requestObservability.js';
import { yahooDailyChange } from './_lib/dailyChange.js';
import { sameYahooInstrument } from '../shared/yahooOptionIdentity.js';
import { MAX_PRICE_BATCH_TICKERS, PRICE_PROVIDER_CHUNK_SIZE, PRICE_PROVIDER_CONCURRENCY } from '../shared/batchPriceLimits.js';

function percentChange(current, past) {
  return current != null && past != null && past > 0 ? (current - past) / past * 100 : null;
}

export default async function handler(req, res) {
  const observation = observeMarketRequest(req, res, { endpoint: 'prices' });
  res.setHeader('Access-Control-Allow-Origin', '*');
  const rawTickers = Array.isArray(req.query.tickers) ? req.query.tickers[0] : req.query.tickers;
  if (!rawTickers) return res.status(400).json({ error: 'Missing tickers parameter' });

  const symbols = [...new Set(String(rawTickers).split(',').map(symbol => symbol.trim().toUpperCase()).filter(symbol => /^[A-Z0-9.^-]{1,12}$/.test(symbol)))];
  observation.setCounts({ tickerCount: symbols.length });
  if (symbols.length === 0) return res.status(400).json({ error: 'No valid ticker symbols' });
  if (symbols.length > MAX_PRICE_BATCH_TICKERS) {
    return res.status(400).json({ error: `A price batch supports up to ${MAX_PRICE_BATCH_TICKERS} unique tickers.` });
  }

  const chunks = [];
  for (let index = 0; index < symbols.length; index += PRICE_PROVIDER_CHUNK_SIZE) {
    chunks.push(symbols.slice(index, index + PRICE_PROVIDER_CHUNK_SIZE));
  }
  res.setHeader('X-PutScanner-Upstream-Requests', String(chunks.length));

  const errors = [];
  const settled = await mapWithConcurrency(chunks, PRICE_PROVIDER_CONCURRENCY, async chunk => {
    try {
      const url = `https://query2.finance.yahoo.com/v7/finance/spark?symbols=${encodeURIComponent(chunk.join(','))}&range=3mo&interval=1d`;
      const response = await yahooFetch(url, { endpoint: 'prices', signal: observation.signal });
      if (!response.ok) throw Object.assign(new Error(`Yahoo prices failed (${response.status})`), { status: response.status });
      const data = await readYahooJson(response, 'prices');
      const acquiredAt = Date.now();
      return Array.isArray(data?.spark?.result) ? data.spark.result.map(item => ({ item, acquiredAt })) : [];
    } catch (error) {
      errors.push({ symbols: chunk, status: error?.status, error: error?.message || 'Yahoo prices failed' });
      return [];
    }
  }, { signal: observation.signal });
  const responses = settled.map(result => result.status === 'fulfilled' ? result.value : []);

  const results = responses.flat();
  const requested = new Set(symbols);
  const prices = {};
  for (const { item, acquiredAt } of results) {
    const symbol = item?.symbol;
    if (!requested.has(symbol)) continue;
    const response = item?.response?.[0];
    const meta = response?.meta || {};
    if (meta.symbol != null && !sameYahooInstrument(meta.symbol, symbol)) continue;
    const closes = (response?.indicators?.quote?.[0]?.close || []).map(normalizeFiniteNumber).filter(value => value != null);
    const regularMarketPrice = normalizePositiveNumber(meta.regularMarketPrice);
    const regularMarketTime = normalizeProviderTimestampSeconds(meta.regularMarketTime);
    const price = regularMarketPrice ?? normalizePositiveNumber(closes.at(-1));
    if (price == null) continue;
    // Historical chart closes may be restated after a split. Only date the
    // as-traded regular quote for share-basis-sensitive assignment marks.
    const compatibleShareQuote = meta.symbol === item.symbol && meta.currency === 'USD'
      && meta.exchangeTimezoneName === 'America/New_York';
    const priceObservedAt = compatibleShareQuote && regularMarketPrice != null ? regularMarketTime : null;
    const high52w = normalizePositiveNumber(meta.fiftyTwoWeekHigh);
    const low52w = normalizePositiveNumber(meta.fiftyTwoWeekLow);
    const fiveDayBase = closes.length >= 6 ? closes[closes.length - 6] : null;
    const oneMonthBase = closes.length >= 22 ? closes[closes.length - 22] : null;
    const threeMonthBase = closes.length >= 2 ? closes[0] : null;
    const { change, changePct } = yahooDailyChange(response);

    prices[symbol] = {
      // The batched request key is not provenance. Carry Yahoo's normalized
      // symbol so share-basis-sensitive consumers can require exact identity.
      providerSymbol: typeof meta.symbol === 'string' ? meta.symbol.trim().toUpperCase() : null,
      price,
      change,
      changePct,
      high52w,
      low52w,
      fiveDay: percentChange(price, fiveDayBase),
      oneMonth: percentChange(price, oneMonthBase),
      threeMonth: percentChange(price, threeMonthBase),
      fiftyTwoWeekHighPct: percentChange(price, high52w),
      posIn52wRange: price != null && high52w != null && low52w != null && high52w > low52w
        ? (price - low52w) / (high52w - low52w) * 100
        : null,
      providerMarketTime: regularMarketTime,
      priceObservedAt,
      acquiredAt,
    };
  }

  const count = Object.keys(prices).length;
  const cacheControl = req.query.revalidate === '1' || count !== symbols.length
    ? 'private, no-store' : 'public, s-maxage=300, stale-while-revalidate=900';
  res.setHeader('Cache-Control', cacheControl);
  res.setHeader('X-PutScanner-Fetched-At', String(Date.now()));
  res.setHeader('X-Upstream-Requests', String(chunks.length));
  res.setHeader('X-PutScanner-Cache-Strategy', cacheControl);
  if (count === 0) {
    const providerFailure = errors.some(error => error.status == null || error.status === 429 || error.status >= 500);
    return res.status(providerFailure ? 502 : 422).json({ error: 'No usable prices from Yahoo', errors });
  }
  return res.status(200).json(prices);
}
