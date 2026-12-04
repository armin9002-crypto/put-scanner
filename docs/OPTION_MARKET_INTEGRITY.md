# Canonical Option Market Integrity

Option-chain retrieval now has four separate concepts:

1. **Retrieval provenance/freshness** records network or cache source, `fetchedAt`, cache age, and stale fallback. It says when Put Scanner obtained the payload, not when an option quote was executable.
2. **Transaction recency** comes from an exact contract's last-trade timestamp and the canonical U.S. trading-session calendar.
3. **Structural validity** verifies ticker/expiration/contract identity and that the provider response is usable.
4. **Surface integrity** assesses normalized same-expiration puts as `clean`, `degraded`, or `invalid` before any consumer calculates trusted economics.

Raw provider Bid, Ask, Last, IV, Delta, volume, open interest, and raw normalization fields remain unchanged and auditable. Integrity is compact derived metadata on the contract and chain.

Hard invalid conditions are a materially crossed same-contract market, lower-strike Bid above a higher-strike Ask, a put-vertical executable value above its strike width, and existing structural identity/expiration contradictions. Very wide markets are a soft degraded signal. The assessment sorts once and uses suffix/prefix envelopes, so each expiration costs `O(n log n) + O(n)` and stores no pairwise graph.

Contract-local failures do not remove the chain or ETF. Options and detail views show the raw quote with a compact warning while executable yields are unavailable. Screener rows remain represented but cannot pass quote-yield filters. Scanner excludes invalid contracts from IV and liquidity evidence without changing expiration availability. Recommendations consume the same metadata; Phase A does not change verdict or ranking policy for clean inputs.

Cache admission requires structural validity and a non-invalid chain summary. A materially invalid fresh chain cannot replace a trusted cached chain. Localized degraded chains remain admissible so healthy strikes stay usable. Watchlist and Portfolio exact-contract refreshes retain a prior trusted quote and its original observation timestamp when the new contract is invalid, record the failed refresh separately, and mark it degraded/stale. With no trusted prior quote, current economics remain unavailable. New trades may still be saved, but invalid exact-contract Delta/IV is never captured as durable entry history.

The assessment reuses already acquired chains and creates no requests, retries, polling, provider calls, or new endpoints.

Yahoo admission checks the returned `underlyingSymbol` and `quote.symbol` before using the quote, dates or contracts. At least one must be present and every supplied symbol must identify the requested security. An authoritative empty response also requires explicit empty provider collections. A response containing only incompatible contracts leaves optionability unknown.

For share-put economics, Yahoo must identify an equity or ETF. The put must have a USD regular-size contract, a matching standard OCC root, the exact encoded strike and expiration, and consistent reported fields. A supplied nonstandard flag excludes the contract. Yahoo `BRK-B` and the Class B OCC root `BRKB` are compatible. Numeric-suffix adjusted roots and cash-settled index contracts cannot establish a standard share deliverable. Filtering occurs before strike deduplication, quote-surface checks and ATM IV selection. The Screener batch preserves the provider identity and size fields. The adapter keeps a validation warning for each excluded contract. [Cboe option classes](https://cdn.cboe.com/resources/options/penny_class_archive/rg10-051.pdf) and [OCC adjustment symbols](https://infomemo.theocc.com/infomemos?number=26853).

New market-cache versions exclude pre-validation evidence. User-saved historical facts and existing Watchlist and Portfolio IDs are preserved.

The server and browser checks admitted all 166 puts in a recorded Yahoo QQQ chain and all 40 in an AAPL chain. The existing quote-surface assessment classified QQQ as clean and AAPL as degraded. [QQQ recording](https://github.com/gadicc/yahoo-finance2/blob/7cbcf45703cf8d9171186e0f708a3c16cd2d5689/tests/fixtures/http/options-QQQ.json) and [AAPL recording](https://github.com/gadicc/yahoo-finance2/blob/7cbcf45703cf8d9171186e0f708a3c16cd2d5689/tests/fixtures/http/options-AAPL.json).
