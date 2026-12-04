import { getSymbolMetadata } from './symbolRegistry.js';

// OCC class roots are distinct from Yahoo instrument symbols. Only map known
// share classes; stripping arbitrary punctuation could equate different securities.
const classRoots = new Map([
  ['BRK-B', 'BRKB'], ['BF-A', 'BFA'], ['BF-B', 'BFB'],
]);

function instrumentSymbol(value) {
  if (typeof value !== 'string') return '';
  const symbol = value.trim().toUpperCase();
  const dashed = symbol.replace('.', '-');
  if (dashed === 'BRK-A' || classRoots.has(dashed)) return dashed;
  return getSymbolMetadata(symbol)?.ticker ?? symbol;
}

export function sameYahooInstrument(left, right) {
  const expected = instrumentSymbol(left);
  return expected !== '' && expected === instrumentSymbol(right);
}

export function yahooOptionRootMatches(ticker, root) {
  const expected = instrumentSymbol(ticker);
  return typeof root === 'string' && !/\d$/.test(root)
    && (sameYahooInstrument(root, expected) || root === classRoots.get(expected));
}

/** Every supplied symbol must agree. A requested ticker alone proves nothing. */
export function verifiedYahooOptionInstrument(result, ticker) {
  const symbols = [result?.underlyingSymbol, result?.quote?.symbol].filter(symbol => symbol != null);
  return symbols.length > 0 && symbols.every(symbol => sameYahooInstrument(ticker, symbol)) ? symbols[0] : null;
}

export function parseYahooOptionContractIdentity(symbol) {
  const match = typeof symbol === 'string' && symbol.match(/^(.+?)(\d{6})([CP])(\d{8})$/);
  if (!match) return { ticker: null, expiration: null, type: null, strike: null };
  const [, ticker, yymmdd, type, strikeRaw] = match;
  const year = 2000 + Number(yymmdd.slice(0, 2));
  const month = Number(yymmdd.slice(2, 4));
  const day = Number(yymmdd.slice(4, 6));
  const expirationMs = Date.UTC(year, month - 1, day);
  const canonicalDate = new Date(expirationMs).toISOString().slice(2, 10).replace(/-/g, '');
  if (canonicalDate !== yymmdd) return { ticker: null, expiration: null, type: null, strike: null };
  return {
    ticker: ticker.trim().toUpperCase(),
    expiration: Math.floor(expirationMs / 1_000),
    type,
    strike: Number(strikeRaw) / 1_000,
  };
}

export function isStandardYahooPut(contract, ticker, expiration) {
  if (contract?.contractSize !== 'REGULAR' || contract.currency !== 'USD'
    || (contract.nonStandard != null && contract.nonStandard !== false)) return false;
  const identity = parseYahooOptionContractIdentity(contract.contractSymbol);
  return identity.type === 'P' && yahooOptionRootMatches(ticker, identity.ticker)
    && Number.isFinite(contract.strike) && contract.strike > 0 && identity.strike === contract.strike
    && (expiration == null || identity.expiration === expiration)
    && (contract.expiration == null || identity.expiration === contract.expiration);
}

export function isShareOptionInstrument(result) {
  return ['ETF', 'EQUITY'].includes(result?.quote?.quoteType)
    && (result.quote.currency == null || result.quote.currency === 'USD');
}

export function isExplicitEmptyYahooChain(result) {
  return Array.isArray(result?.expirationDates) && result.expirationDates.length === 0
    && Array.isArray(result.options) && result.options.every(chain => chain != null
      && chain.expirationDate == null
      && Array.isArray(chain.puts) && chain.puts.length === 0
      && Array.isArray(chain.calls) && chain.calls.length === 0);
}
