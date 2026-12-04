# Measured performance pass — December 2026

Baseline `aca5ce730100279d3d5286b9e0c81a1ceee4dc64` was Ready on the Vercel production alias and returned HTTP 200 on December 4. It includes the verified-assignment and ticker-level refresh-provenance changes. The working tree contained five unrelated edits, excluded from this pass.

## Bottlenecks and decisions

1. **Loaded Portfolio History dominated browser work.** In the baseline desktop sequence, Portfolio had the largest main-thread task and most sampled application JavaScript. A separate Node 24.15 benchmark with 202 fabricated lots, including 24 assignments, measured marked History computation at **32.18 → 14.91 ms** across five interleaved samples of 60 derivations after warmup. The distinct contract count fell **5.68 → 0.52 ms** by using the canonical key directly. Marked groups, rows, totals and cohorts fell **22.09 → 11.97 ms** by sharing canonical lot calculations for the filtered population and valuation date. Strict date validation also dropped repeat parsing. The isolated output comparison was deeply equal across counts, lot and position rows, group and grand totals, realized economics, and assignment cohorts. New regressions exercise dated marks, partial sales, invalid dates, and canonical holding-day calculations.
2. **Expiration discovery was the slowest observed production origin call.** Two existing December 4 function logs for the baseline SHA reported **2,325 and 2,498 ms**, 78 returned tickers, and 85 provider HTTP attempts apiece. Four observed batch-price calls took **63–287 ms**, with one attempt on the one-symbol calls and five on the 84-symbol calls. Origin logs exclude edge hits. This short window contained no Screener-batch, Pulse, or Options origin calls and supports neither a live cache hit rate nor a before-and-after origin speed claim.
3. **ETF Pulse repeated history preparation.** At 86 tickers × 504 fabricated daily closes, 15 interleaved batches after three warmups fell **388.0 → 184.9 ms** elapsed and **344.0 → 156.0 ms** process CPU. Each ticker now shares its cleaned series across indicators, and YTD uses one canonical normalization. All 254 comparisons matched complete output rows and shared technical assessments, including short and malformed series, duplicates, as-of clipping, extreme values, and live-price overrides. The SMA preserves accumulation order at floating-point boundaries. A sliding sum was rejected because it can change comparisons at equality.
4. **Independent price and option-chain acquisitions waited in series.** Portfolio and Watchlist now reserve part of the three-slot logical provider budget for batch prices and start only the chains that fit while prices are pending. A price batch can occupy up to three slots, so a broad refresh still waits. Chain deduplication, request counts, refresh modes, and route cancellation remain in effect. Assigned-share basis evidence still follows price observation. The new scheduler gates application acquisition slots while the existing provider circuit and retry rules continue to apply.

## Requests, workload bounds and cache findings

- The batch-price endpoint accepts up to 100 unique valid tickers, matching client segmentation and accommodating the 84-symbol Scanner universe in one request. Larger custom collections are split by the client. Custom daily chart requests require real ordered dates and share the existing 100-year basis-evidence horizon. The named `All` chart and supported assignment/expiration-basis requests stay available. Tests confirm early validation without provider work, 100+1 client chunking, and unchanged basis evidence.
- Screener and Recommendations share eligible exact option-chain evidence with downstream option views. Their whole-batch keys differ across nearest, date and representative acquisition modes. Within each mode, a mocked one-selected-then-full-chunk sequence made one browser request, with the second selection reusing the fixed-key memory entry. In cold synthetic batches with 100 puts per chain, one selected ticker occupied 3 of 9 logical nearest operations and 54,731 of 163,839 JSON bytes. For representative acquisition it occupied 5 of 15 operations and 108,920 of 326,604 bytes. In a mixed rising/falling synthetic universe the real qualification path admitted 55 of 84 tickers across all 28 chunks, leaving 29 cold batch slots unused. These fixtures bound potential waste. They do not estimate its frequency in live markets.
- Target-specific batch keys were rejected. For the synthetic representative batch, targeting one member and later all three would require 20 operations across two misses versus 15 for a shared warm key. Strict per-ticker origin reuse would need comparable live hit-rate and provenance evidence. A bounded scheduling model for a single slow discovery member was 267 → 196 ms at the median, while balanced input was 153 → 152 ms. There was no live latency distribution to justify changing batch scheduling and partial-failure behavior in this release. Yahoo cookie/crumb reuse and reuse of discovery in volatility acquisition already exist. Volatility remains an input to Recommendations.
- Scanner, Portfolio and Watchlist reuse eligible ticker prices through the existing broker. Pulse and Recommendations share technical history/row evidence. The Vercel last-known-good expiration dataset supports availability rather than mark freshness. The short warm-navigation heap check and fixed storage footprint do not justify evicting eligible entries or risking extra network calls.

## Browser measurements

Milliseconds, medians of two runs. First content means a visible route heading or view-specific content (the option table or Portfolio schedule), plus two animation frames for client-side navigation. Sampled application script time sums Chrome samples attributed to bundled JavaScript, including framework code. The largest task covers the full recorded interaction sequence.

| Route | First content | Sampled app script | Largest task | Loaded table rows |
| --- | ---: | ---: | ---: | ---: |
| Scanner | 1,748 → 1,753 | 2 → 3 after startup | 0 → 0 after startup | — |
| Portfolio | 3,967 → 3,583 | 13,211 → 14,088 | 1,993 → 1,746 | 262 |
| Options | 808 → 525 | 411 → 383 | 198 → 189 | 81 |
| Watchlist | 1,631 → 1,643 | 879 → 954 | 283 → 282 | 81 |
| Screener | 1,566 → 1,396 | 2,228 → 2,509 | 1,404 → 1,602 | 1,344 |
| ETF Pulse | 1,476 → 1,316 | 1,598 → 882 | 974 → 565 | 86 |
| Recommendations | 1,113 → 1,178 | 1,446 → 904 | 894 → 484 | 8 |

| Explicit refresh | Click through completed UI | Price request start through final option response |
| --- | ---: | ---: |
| Portfolio | 5,696 → 5,067 | 2,728 → 2,312 |
| Watchlist | 987 → 954 | 561 → 391 |
| Recommendations | 2,533 → 1,959 | — |

Price and option requests overlapped on both refreshed routes in both after samples. Portfolio's mode-and-filter sequence took 3,715 → 4,624 ms even though the isolated calculations fell. Rendering and test automation still dominate large History interactions. Pulse's window interaction took 914 → 748 ms. Screener still has a large loaded-table task. Options and other route differences without attributable changes are descriptive only. A separate warm Pulse cycle measured a first loaded table of 989 → 743 ms and subsequent median 311 → 293 ms. Over four cycles, forced-GC JavaScript heap went from 7.09 to 8.10 MB before and 6.94 to 8.06 MB after. Local storage held steady at about 496 KB (estimated UTF-16 bytes). This was a short repeated workflow with fixed fixture cardinality, so it cannot rule out long-running growth with many unique selections.

The browser request and logical fixture-attempt counts matched. Scanner made seven market requests. After Scanner, Portfolio made two price and eight chain requests across auto and explicit refresh, Options made two requests, Watchlist made three across auto and explicit refresh, Screener made 28 batches, Pulse made one aggregate request, and Recommendations made one Pulse request and 28 representative batches. Scenario headers include Scanner startup and report 52, 62, 56, 55, 304, 138, and 390 attempts by table order. Those are fixture counters, with no live upstream traffic. In the fixture, Pulse's response was 1,915,383 encoded bytes and the 28 Screener batch responses totaled 645,110 bytes, both unchanged. Total fixture-build JS/CSS grew by 157 bytes (2,183,821 → 2,183,978), including a 497-byte Portfolio route increase. The entry bundle and CSS sizes matched, and lazy-startup assertions passed.

## Verification

- `npm run verify` passed typecheck, all 676 Node tests, all 94 self-checks, responsive source guardrails, the production build, and lint with zero errors. `npm run build:report` and `npm run request:ledger` passed.
- The fixture production builds passed 16 desktop/mobile Playwright scenarios per version and the additional warm-session case on each build. Screenshot review included desktop marked History and Pulse and mobile Portfolio and History.
- The release build passed 10 targeted desktop and eight targeted phone regression scenarios, including assignment reconciliation, retained market evidence, Watchlist sorting, and refresh intent. Two further development Strict Mode checks held the price response and verified exactly one option chain could start while it was pending. Scanner price-budget assertions ran on the production build because development effect replay can produce an additional canceled request. Cold desktop Scanner used one 84-symbol request. Portfolio → Scanner → Portfolio refresh used batches of 1, 83, and 1 ticker.

## December reproduction

Build the baseline application at `aca5ce7` and the current application into separate fixture dist directories. Run the **current** Playwright spec against both builds so populations and request conditions match. From the repository in PowerShell:

```powershell
$env:VITE_SUPABASE_URL='https://visual-fixture.supabase.co'
$env:VITE_SUPABASE_PUBLISHABLE_KEY='sb_publishable_visual_fixture'
npm.cmd run build -- --outDir e2e-artifacts/perf-dist --sourcemap
$env:PERF_LABEL='dec-before'
$env:PERF_DIST_DIR='e2e-artifacts/perf-dist'
npx.cmd --no-install playwright test --config playwright.performance.config.ts --grep 'first navigation|mobile route visual' --repeat-each=2
npx.cmd --no-install playwright test --config playwright.performance.config.ts --grep 'warm routes'
# Repeat with the optimized build in perf-after-dist and label dec-after.
node scripts/performance-summary.mjs dec-before dec-after
npm.cmd run request:ledger
```

Chrome 158, Node 24.15, 1440×900, 4× CPU slowdown, 60 ms configured latency, and 1.5 MB/s download were used for desktop cases. The fixture intercepts market/account traffic and blocks external requests. Refresh injects 100 ms for prices and 250 ms for options. Desktop starts in a fresh browser context on Scanner, then navigates to the named route. Mobile 390×844 opens routes directly and checks overflow, loaded Options rows, and Portfolio History. The separate unthrottled warm test cycles Scanner, Pulse and Watchlist with repeated Pulse refresh and forced GC. Browser profile durations include instrumentation and scheduling effects. Browser counters and provider-attempt headers come from the fixture. Live origin timings above come from pre-existing production logs.

The ignored workspace artifacts include the Chrome profiles, screenshots, logs, fixture builds, and the isolated `e2e-artifacts/etf-pulse-benchmark.mjs` and `e2e-artifacts/history-performance-comparison.mjs` programs with their baseline source snapshots. In a clean shell, `npm run verify` and `npm run build:report` verify the release build without fixture values.

---

# Measured performance pass — September 2026

Baseline: `b02822d` on `main`, after retired Portfolio OCR removal. Measurements were collected September 21; final visual/build checks resumed September 26 after an execution usage limit. Unrelated local documentation changes were preserved.

## Scope and method

Four hot paths now reuse fixed `Intl.DateTimeFormat` instances. No dates, quotes, derived financial values, account state, or API results are cached by this change. Locale/timezone/options, input validation, current-time evaluation, and calculations remain the same.

The production Vite build was profiled with local Chrome 152.0.7977.83, Node 24.15.0, a 1440×900 viewport, 4× CPU throttling, 60 ms network latency, and 1.5 MB/s download throughput. Each route started in a fresh browser context on Scanner; three before and three after samples were collected per lazy route. Market and cloud endpoints used the existing fabricated fixtures; all other external traffic was blocked. Benchmark builds used source maps for CPU attribution and a fake account endpoint, with the production React runtime and no visual-fixture feature flag. Release builds omit source maps/instrumentation.

Populations: 40 open Portfolio lots plus 202 archived entries; 80 Option Chain contracts; 80 Watchlist entries; 672 loaded Screener rows; 86 Pulse rows. Portfolio profiling includes opening/closing Analytics and expanding History. Screener uses All scanned dates and disables Recent Trades Only in the test so the historical fabricated quotes remain represented. These are test actions, not changes to application defaults. The Options fixture includes an expired chain; the measurement covers row rendering and unavailable-value handling, not live-market latency.

Navigation timing is click-to-visible route content plus two animation frames, including browser automation observation overhead. It is not an isolated React commit duration or a guarantee that every data request has completed. CPU profiles and long-task observation cover the subsequent loaded-table work. Three samples on one workstation are descriptive, not a statistical performance SLA.

An exploratory fake-clock run was discarded: Playwright's clock wraps `Intl.DateTimeFormat` and distorted its cost. Only `native-before` and `native-after` artifacts support the tables below. Earlier empty-table fixture runs were also excluded.

## Retained optimizations

Median sampled self CPU in milliseconds across matching three-run interaction sequences:

| Hot path | Representative profile | Before | After | Change |
| --- | --- | ---: | ---: | --- |
| `shared/marketDate.js`: `usMarketDateIso` | Pulse | 22,623 | 787 | Reuse exact New York date formatter |
| `src/lib/portfolioQuoteFreshness.ts`: `marketDateKey` | Portfolio | 11,693 | 619 | Reuse exact date/weekday formatter |
| `src/lib/portfolioHistoryAnalytics.ts`: `expirationPeriodIdentity` | Portfolio History | 382 | 10 | Reuse UTC short-month formatter |
| `src/lib/format.ts`: `formatOptionLastTradeDate` | Loaded Screener | 1,061 | 31 | Reuse exact New York Last Trade formatter |

The shared market-date improvement also reduced Portfolio sampled self CPU from 3,885 to 265 ms and Screener from 3,223 to 167 ms. The four changes affect only formatter construction. They preserve original conversions, default arguments, date parts, invalid/future timestamp handling, and trading-session calculation. Tests explicitly advance the clock to ensure current date and timestamp admission do not become stale.

## Route and rendering results

Milliseconds, medians of three samples. Largest task is the median of each sample's largest observed task after navigation, including loaded-table/Portfolio interactions.

| Route | Navigation before | Navigation after | Largest task before | Largest task after |
| --- | ---: | ---: | ---: | ---: |
| Portfolio | 8,301 | 5,604 | 5,683 | 2,894 |
| Options | 895 | 806 | 287 | 223 |
| Watchlist | 3,016 | 2,501 | 558 | 338 |
| Screener | 1,807 | 2,137 | 3,482 | 1,293 |
| ETF Pulse | 2,530 | 2,305 | 25,218 | 1,337 |
| Recommendations | 2,058 | 1,591 | 166 | 121 |

Do not interpret every navigation difference as a causal improvement. Portfolio before ranged 2,836–8,567 ms and after 5,375–6,406 ms. Screener navigation did not improve (before 1,341–2,446; after 1,967–2,261); its loaded-table CPU and long tasks did. Recommendations had no dedicated optimization and overlapping timing ranges. The strongest evidence is the directly attributed formatter CPU reduction and shorter heavy long tasks. Long tasks remain in large Portfolio/Screener views; this pass does not claim to eliminate all jank.

## Loading and bundle audit

Scanner startup still loads the application/account bootstrap and Home route plus their shared dependencies. Browser assertions verify that the other six route chunks and XLSX do not load at startup. First navigation loads its route module; one native baseline sample measured main route asset transfers of 182 ms Portfolio, 131 Options, 165 Watchlist, 120 Screener, 113 Pulse, and 158 Recommendations. CPU profiles identified repeated formatter work rather than module transfer as the dominant measured problem. No isolated parse/evaluation benchmark is claimed.

Intent prefetch was considered but not implemented or claimed as a measured win. Eliminating a roughly 0.1–0.2 second module transfer did not justify broadening this pass while much larger CPU costs had direct evidence. There is no new hover/focus/touch fetch, early mount, or market-data prefetch. No production optimization was implemented and then rejected; all four selected edits passed the before/after CPU check. Portfolio splitting, extra memoization, virtualization, storage caches, and altered acquisition were not attempted.

On-disk release asset bytes, before → after:

| Asset | Before | After |
| --- | ---: | ---: |
| Main JS | 360,501 | 360,501 |
| CSS | 168,658 | 168,658 |
| Home | 60,918 | 60,918 |
| Portfolio | 214,971 | 214,996 |
| Options | 57,065 | 57,065 |
| Watchlist | 46,702 | 46,702 |
| Screener | 65,185 | 65,185 |
| Pulse | 57,370 | 57,370 |
| Recommendations | 118,000 | 118,000 |
| XLSX | 500,390 | 500,390 |

Total built JS/CSS increased by 77 bytes (2,095,866 → 2,095,943). CSS is byte-identical. XLSX remains dynamically imported in Excel workflows, and existing optional modal chunks remain lazy. No dependencies or chunking configuration changed. `build:report` passes the existing retired-code/account-bootstrap guards.

## Request and behavior verification

All three before/after samples have matching row populations and navigation/action request counts. From an already loaded Scanner: Portfolio performs one prices request and four unique option-chain requests automatically; Options performs one ticker-detail plus one options request; Watchlist one shared options request; Screener Load 28 batch requests; Pulse one aggregate request; Recommendations zero market requests. The availability and initial price/chart requests are warm from Scanner in this sequence. This does not replace cold-route ceilings in `requestBudgets.ts`.

The request ledger and its unit regressions pass. No provider, retry, cache-admission, optionability, freshness, refresh, ranking/evidence, Pulse breadth, persistence, formula, sorting/filter default, layout, typography, or animation policy changed. The four source diffs contain only formatter lifetime changes. Automatic Portfolio refresh remains present and was observed in every benchmark sample.

Verification completed:

- 609/609 normal Node unit tests, including five new date/session equivalence tests and affected request/freshness/history regressions.
- Typecheck; targeted TypeScript lint; JavaScript syntax checks.
- Production build and `build:report`; request ledger.
- 18 before and 18 after production-browser benchmark cases; request/row comparison passes.
- Mobile production-browser sanity check of all seven routes and opened Portfolio History, with no page errors or page-level horizontal overflow.
- Visual review of desktop Options, Watchlist, Screener, Portfolio Schedule/History, Pulse, Recommendations; mobile Scanner and all six other routes. The changes are not visually distinguishable aside from normal observation-time/date differences.

## Reproduction and artifacts

From the repository directory in PowerShell (use a fresh shell so fake account environment variables are not carried into a release build):

```powershell
$env:VITE_SUPABASE_URL='https://visual-fixture.supabase.co'
$env:VITE_SUPABASE_PUBLISHABLE_KEY='sb_publishable_visual_fixture'
npm.cmd run build -- --outDir e2e-artifacts/perf-dist --sourcemap
$env:PERF_LABEL='before' # choose a distinct label after the change
npx.cmd playwright test --config playwright.performance.config.ts --grep 'first navigation' --repeat-each=3
npx.cmd playwright test --config playwright.performance.config.ts --grep 'mobile route visual'
node scripts/performance-summary.mjs before after
```

The script compares row counts and request counts without brittle millisecond CI thresholds. The benchmark also guards lazy startup assets. Fixtures have dated expirations; refresh fabricated dates before benchmarking after those expirations. Do not use private account/workbook data.

Local ignored artifacts are under `e2e-artifacts/performance/`: native before/after JSON, Chrome CPU profiles, screenshots, profile summaries, and unit-test output. Before-build maps are retained locally in `e2e-artifacts/perf-baseline/`; after-build maps are in `e2e-artifacts/perf-dist/`. No profiling hook is shipped in application code. The changed production files are the four hot-path files listed above; supporting changes are the benchmark spec/config, summary script, two equivalence test files, and this report.
