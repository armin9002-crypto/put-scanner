import { ETF_PULSE_TICKERS } from '../../shared/etfPulseUniverse.js';
import { SCREENER_CHUNKS, SCREENER_TICKERS } from '../../shared/screenerUniverse.js';

export type RequestBudgetWorkflow =
  | 'scanner-load'
  | 'scanner-market-refresh'
  | 'screener-entry'
  | 'screener-full-scan'
  | 'watchlist-refresh'
  | 'portfolio-refresh'
  | 'portfolio-assignment-mark'
  | 'portfolio-assignment-basis'
  | 'portfolio-rolling-historical-analytics'
  | 'portfolio-entry-delta-capture'
  | 'portfolio-historical-expiration-save'
  | 'portfolio-manual-worthless-confirmation'
  | 'portfolio-entry-vix-maintenance'
  | 'portfolio-historical-excel-import'
  | 'portfolio-historical-csv-export'
  | 'portfolio-lifecycle-maintenance'
  | 'ticker-detail'
  | 'expiration-change'
  | 'option-drawer'
  | 'etf-pulse'
  | 'recommendations-refresh'
  | 'recommendations-local-interactions';

export interface RequestBudgetCounts {
  browserRequests: number;
  functionInvocations: number;
  providerAcquisitions: number;
}

export interface RequestBudgetLedgerEntry {
  expected: RequestBudgetCounts;
  ceiling: RequestBudgetCounts;
  providerHttpAttemptCeiling: number;
  fixture: string;
}

const DISCOVERY_TICKER_COUNT = SCREENER_TICKERS.length;
const SCREENER_BATCH_COUNT = SCREENER_CHUNKS.length;
const PULSE_TICKER_COUNT = ETF_PULSE_TICKERS.length;
const SCANNER_PRICE_BATCH_COUNT = Math.ceil(DISCOVERY_TICKER_COUNT / 20);

// Provider acquisitions are logical market-data operations. Provider HTTP attempts are
// reported separately because Yahoo session/crumb acquisition and a 401/403 retry can
// add transport attempts without multiplying the product workflow.
export const REQUEST_BUDGET_LEDGER: Record<RequestBudgetWorkflow, RequestBudgetLedgerEntry> = {
  'scanner-load': {
    expected: { browserRequests: 7, functionInvocations: 7, providerAcquisitions: DISCOVERY_TICKER_COUNT + SCANNER_PRICE_BATCH_COUNT + 5 },
    ceiling: { browserRequests: 7, functionInvocations: 7, providerAcquisitions: DISCOVERY_TICKER_COUNT + SCANNER_PRICE_BATCH_COUNT + 5 },
    providerHttpAttemptCeiling: DISCOVERY_TICKER_COUNT + SCANNER_PRICE_BATCH_COUNT + 10,
    fixture: `${DISCOVERY_TICKER_COUNT} Scanner symbols, one full-universe expiration dataset, ${SCANNER_PRICE_BATCH_COUNT} internal price batches, one fund-metadata request, and four market charts`,
  },
  'scanner-market-refresh': {
    expected: { browserRequests: 4, functionInvocations: 4, providerAcquisitions: 4 },
    ceiling: { browserRequests: 4, functionInvocations: 4, providerAcquisitions: 4 },
    providerHttpAttemptCeiling: 24,
    fixture: 'one explicit Scanner market-context revalidation for SPY, QQQ, VIX, and VXN',
  },
  'screener-entry': {
    expected: { browserRequests: 2, functionInvocations: 2, providerAcquisitions: DISCOVERY_TICKER_COUNT + 1 },
    ceiling: { browserRequests: 2, functionInvocations: 2, providerAcquisitions: DISCOVERY_TICKER_COUNT + 1 },
    providerHttpAttemptCeiling: DISCOVERY_TICKER_COUNT + 6,
    fixture: 'one expiration dataset plus VIX',
  },
  'screener-full-scan': {
    expected: { browserRequests: SCREENER_BATCH_COUNT, functionInvocations: SCREENER_BATCH_COUNT, providerAcquisitions: SCREENER_BATCH_COUNT * 9 },
    ceiling: { browserRequests: SCREENER_BATCH_COUNT, functionInvocations: SCREENER_BATCH_COUNT, providerAcquisitions: SCREENER_BATCH_COUNT * 9 },
    providerHttpAttemptCeiling: SCREENER_BATCH_COUNT * 14,
    fixture: `${DISCOVERY_TICKER_COUNT} ETFs in ${SCREENER_BATCH_COUNT} fixed three-symbol batches, nine logical acquisitions each`,
  },
  'watchlist-refresh': {
    expected: { browserRequests: 2, functionInvocations: 2, providerAcquisitions: 2 },
    ceiling: { browserRequests: 2, functionInvocations: 2, providerAcquisitions: 2 },
    providerHttpAttemptCeiling: 7,
    fixture: 'one ticker and one unique option chain',
  },
  'portfolio-refresh': {
    expected: { browserRequests: 3, functionInvocations: 3, providerAcquisitions: 3 },
    ceiling: { browserRequests: 3, functionInvocations: 3, providerAcquisitions: 3 },
    providerHttpAttemptCeiling: 13,
    fixture: 'two unique eligible tickers in one price batch and two unique open-trade option chains; any holdings already covered use the same batch and add no chains',
  },
  'portfolio-assignment-mark': {
    expected: { browserRequests: 0, functionInvocations: 0, providerAcquisitions: 0 },
    ceiling: { browserRequests: 1, functionInvocations: 1, providerAcquisitions: 1 },
    providerHttpAttemptCeiling: 6,
    fixture: 'a newly confirmed holding uses a cached underlying quote or one targeted prices request; liquidations do not refresh',
  },
  'portfolio-assignment-basis': {
    expected: { browserRequests: 1, functionInvocations: 1, providerAcquisitions: 1 },
    ceiling: { browserRequests: 1, functionInvocations: 1, providerAcquisitions: 1 },
    providerHttpAttemptCeiling: 6,
    fixture: 'one newly uncovered regular quote session for one distinct assigned ticker, in addition to the shared price batch; same-session cache hits require zero history requests',
  },
  'portfolio-rolling-historical-analytics': {
    expected: { browserRequests: 0, functionInvocations: 0, providerAcquisitions: 0 },
    ceiling: { browserRequests: 0, functionInvocations: 0, providerAcquisitions: 0 },
    providerHttpAttemptCeiling: 0,
    fixture: 'rolling metric/window, portfolio-state metric, P&L period, hover, and chart-date changes derive from in-memory Portfolio trades only',
  },
  'portfolio-entry-delta-capture': {
    expected: { browserRequests: 0, functionInvocations: 0, providerAcquisitions: 0 },
    ceiling: { browserRequests: 1, functionInvocations: 1, providerAcquisitions: 1 },
    providerHttpAttemptCeiling: 6,
    fixture: 'one same-market-date exact contract observation carrying Entry Delta plus Entry IV; a loaded chain costs zero and a cold capture costs one bounded chain acquisition',
  },
  'portfolio-historical-expiration-save': {
    expected: { browserRequests: 0, functionInvocations: 0, providerAcquisitions: 0 },
    ceiling: { browserRequests: 1, functionInvocations: 1, providerAcquisitions: 1 },
    providerHttpAttemptCeiling: 6,
    fixture: 'one explicit held-to-expiration save; verified cached chart costs zero and a cold corporate-action-aware chart costs one acquisition',
  },
  'portfolio-manual-worthless-confirmation': {
    expected: { browserRequests: 0, functionInvocations: 0, providerAcquisitions: 0 },
    ceiling: { browserRequests: 0, functionInvocations: 0, providerAcquisitions: 0 },
    providerHttpAttemptCeiling: 0,
    fixture: 'one explicit user attestation for an already-pending expired put; only the durable account mutation is performed',
  },
  'portfolio-entry-vix-maintenance': {
    expected: { browserRequests: 1, functionInvocations: 1, providerAcquisitions: 1 },
    ceiling: { browserRequests: 1, functionInvocations: 1, providerAcquisitions: 1 },
    providerHttpAttemptCeiling: 6,
    fixture: 'one explicit historical VIX date-range maintenance request; local history cache can reduce this to zero',
  },
  'portfolio-historical-excel-import': {
    expected: { browserRequests: 1, functionInvocations: 1, providerAcquisitions: 1 },
    ceiling: { browserRequests: 1, functionInvocations: 1, providerAcquisitions: 1 },
    providerHttpAttemptCeiling: 6,
    fixture: 'one staged V5 workbook: zero expiration-price acquisitions and at most one cache-first Entry VIX date-range acquisition for all rows',
  },
  'portfolio-historical-csv-export': {
    expected: { browserRequests: 0, functionInvocations: 0, providerAcquisitions: 0 },
    ceiling: { browserRequests: 0, functionInvocations: 0, providerAcquisitions: 0 },
    providerHttpAttemptCeiling: 0,
    fixture: 'one lot-fidelity CSV built only from currently loaded Portfolio data',
  },
  'portfolio-lifecycle-maintenance': {
    expected: { browserRequests: 1, functionInvocations: 1, providerAcquisitions: 1 },
    ceiling: { browserRequests: 1, functionInvocations: 1, providerAcquisitions: 1 },
    providerHttpAttemptCeiling: 6,
    fixture: 'one explicit expired-position history acquisition; richer local history cache can reduce this to zero',
  },
  'ticker-detail': {
    expected: { browserRequests: 1, functionInvocations: 1, providerAcquisitions: 4 },
    ceiling: { browserRequests: 1, functionInvocations: 1, providerAcquisitions: 4 },
    providerHttpAttemptCeiling: 9,
    fixture: 'one consolidated detail request: options, daily price, intraday price, and volatility history',
  },
  'expiration-change': {
    expected: { browserRequests: 1, functionInvocations: 1, providerAcquisitions: 1 },
    ceiling: { browserRequests: 1, functionInvocations: 1, providerAcquisitions: 1 },
    providerHttpAttemptCeiling: 6,
    fixture: 'one explicit option-chain expiration',
  },
  'option-drawer': {
    expected: { browserRequests: 0, functionInvocations: 0, providerAcquisitions: 0 },
    ceiling: { browserRequests: 0, functionInvocations: 0, providerAcquisitions: 0 },
    providerHttpAttemptCeiling: 0,
    fixture: 'calculator and quote-basis interactions use the selected row',
  },
  'etf-pulse': {
    expected: { browserRequests: 2, functionInvocations: 2, providerAcquisitions: PULSE_TICKER_COUNT + DISCOVERY_TICKER_COUNT },
    ceiling: { browserRequests: 2, functionInvocations: 2, providerAcquisitions: PULSE_TICKER_COUNT + DISCOVERY_TICKER_COUNT },
    providerHttpAttemptCeiling: PULSE_TICKER_COUNT + DISCOVERY_TICKER_COUNT,
    fixture: `one aggregate dataset with ${PULSE_TICKER_COUNT} cold history acquisitions plus one canonical ${DISCOVERY_TICKER_COUNT}-ticker optionability dataset; warm availability cache hits reduce actual work`,
  },
  'recommendations-refresh': {
    expected: { browserRequests: SCREENER_BATCH_COUNT + 1, functionInvocations: SCREENER_BATCH_COUNT + 1, providerAcquisitions: PULSE_TICKER_COUNT + DISCOVERY_TICKER_COUNT * 5 },
    ceiling: { browserRequests: SCREENER_BATCH_COUNT + 1, functionInvocations: SCREENER_BATCH_COUNT + 1, providerAcquisitions: PULSE_TICKER_COUNT + DISCOVERY_TICKER_COUNT * 5 },
    providerHttpAttemptCeiling: PULSE_TICKER_COUNT + SCREENER_BATCH_COUNT * 20,
    fixture: `cold upper bound: one cache-aware ${PULSE_TICKER_COUNT}-symbol Pulse dataset plus ${DISCOVERY_TICKER_COUNT} qualified ETFs with one metadata/discovery chain, at most three selected representative chains, and one volatility-context acquisition each; warm cache hits and hard-fails reduce actual work`,
  },
  'recommendations-local-interactions': {
    expected: { browserRequests: 0, functionInvocations: 0, providerAcquisitions: 0 },
    ceiling: { browserRequests: 0, functionInvocations: 0, providerAcquisitions: 0 },
    providerHttpAttemptCeiling: 0,
    fixture: 'board sort/expand/show-all, recommendation selection, evidence, Decision Trace, methodology, near misses, hover, and evaluation export use the in-memory run',
  },
};

export function assertWithinRequestBudget(workflow: RequestBudgetWorkflow, observed: RequestBudgetCounts): void {
  const budget = REQUEST_BUDGET_LEDGER[workflow].ceiling;
  (Object.keys(budget) as Array<keyof RequestBudgetCounts>).forEach(metric => {
    if (!Number.isFinite(observed[metric]) || observed[metric] < 0 || observed[metric] > budget[metric]) {
      throw new Error(`${workflow} ${metric} request budget exceeded: ${observed[metric]} > ${budget[metric]}`);
    }
  });
}

export function failedScreenerRetryBudget(failedBatchCount: number): RequestBudgetCounts {
  const batches = Math.max(0, Math.min(SCREENER_BATCH_COUNT, Math.floor(failedBatchCount)));
  return { browserRequests: batches, functionInvocations: batches, providerAcquisitions: batches * 9 };
}

export function uniqueChainRefreshBudget(tickerCount: number, uniqueChainCount: number): RequestBudgetCounts {
  const tickers = Math.max(0, Math.floor(tickerCount));
  const chains = Math.max(0, Math.floor(uniqueChainCount));
  const priceBatches = tickers === 0 ? 0 : Math.ceil(tickers / 20);
  return {
    browserRequests: (tickers === 0 ? 0 : 1) + chains,
    functionInvocations: (tickers === 0 ? 0 : 1) + chains,
    providerAcquisitions: priceBatches + chains,
  };
}
