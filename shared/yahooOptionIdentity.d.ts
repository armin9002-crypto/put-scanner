export interface YahooOptionContractIdentity {
  ticker: string | null;
  expiration: number | null;
  type: 'C' | 'P' | null;
  strike: number | null;
}

export function parseYahooOptionContractIdentity(symbol: unknown): YahooOptionContractIdentity;
export function sameYahooInstrument(left: unknown, right: unknown): boolean;
export function yahooOptionRootMatches(ticker: unknown, root: unknown): boolean;
export function verifiedYahooOptionInstrument(result: unknown, ticker: string): string | null;
export function isStandardYahooPut(contract: unknown, ticker: string, expiration: number | null): boolean;
export function isShareOptionInstrument(result: unknown): boolean;
export function isExplicitEmptyYahooChain(result: unknown): boolean;
