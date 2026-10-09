# Mobile scroll and interaction audit

Starting commit: `f39e19f40e0047da1bd3c07054d16060bce447fd` (`main`).

Scope: incremental mobile reliability fixes, preserving the existing dense tables,
financial behavior, and design. All browser account and market data were invented,
isolated fixtures; the import test stages a fabricated workbook without importing it.

## Findings and implemented changes

| Priority | Reproduced finding | Narrow fix |
| --- | --- | --- |
| P0 | Pulse Heatmap inherited the fixed-height, overflow-hidden table route although it had no table scroll child. A native wheel gesture left document scroll at zero and lower tiles unreachable. Momentum used the same incorrect containment. | Apply `mobile-financial-table-route` only to List; remove the Pulse root's unconditional viewport minimum height. Heatmap and Momentum use document scrolling. |
| P1 | Shared List/table routes allocated a full viewport below the app header, leaving final rows beneath the fixed navigation and creating competing document/table scrolling. At 390×844, the table ended at 900px while navigation began at 783px. | Allocate the viewport at the app root; flex the route into the remaining space after header and navigation, including safe-area padding. |
| P1 | Horizontal `overflow:hidden` on mobile ancestors prevented document sticky controls from tracking the viewport. The landscape Pulse offset also underestimated the rendered header by 5px. | Use horizontal `clip`, which does not create another scroll container; align the landscape controls to the actual 45px header. |
| P1 | Pulse segmented labels spilled into adjacent controls at narrow widths/text sizes. | Use unequal tab tracks and slightly smaller local horizontal padding; stack Filters at 320px Medium, as already done for Large. |
| P1 | Native safe-area emulation placed Methodology actions and final Portfolio sheet content within the bottom home-indicator area. | Add local safe-area padding to Methodology header/footer, Backup, Maintenance, contract-position editor, and staged historical-import footer. |
| P2 | No additional defect justified a speculative change. | No additional polish or redesign. |

## Scroll ownership

| Surface | Result |
| --- | --- |
| Pulse List, mobile Screener, mobile Watchlist | One contained table scroll owner for both axes, inside the available app height; fixed route controls, sticky table headings and frozen identity cells. |
| Pulse Heatmap | Document scroll; sticky Pulse controls below the app header; final tile clears navigation. |
| Pulse Momentum | Document scroll for the visual; existing bounded companion list retains its native internal scroll. Both final visual content and final list item are reachable. |
| Scanner, Recommendations, Portfolio | Existing document/content scrolling retained. No reproduced route-level scroll trap. |
| Option Chain | Existing dedicated contained table and route header retained. Option-route navigation suppression retained. |
| Option Detail, Account, shared bottom sheets | Existing overlay scroll and focus model retained. Closing restores body scrolling and focus where applicable. |

The viewport flex contract is limited to mobile table routes. Desktop layout is
outside this change. No JavaScript scroll listeners, observers, timers, dependencies,
or new scrolling abstraction were added.

## Audit coverage and decisions

- Audited Scanner, Screener, Recommendations, Watchlist, Portfolio, Pulse's three
  views, Option Chain/Detail, Account, filters, Methodology, and relevant Portfolio
  sheets. Route/overlay captures cover 320×844, 375×812, 390×844, 430×932 and 844×390
  with Small, Medium and Large text.
- Native browser wheel regressions reach final table rows/columns, Heatmap tiles,
  and Momentum list items. Existing option-table tests exercise native horizontal
  touch, keyboard navigation, frozen strike identity, and retained selection/state.
- Pulse regressions cycle List → Heatmap → Momentum → List at every requested
  viewport/text size; check selected tabs, sticky bounds, reachable period controls,
  navigation clearance and no page-level horizontal overflow.
- Safe-area tests use Chromium's native `Emulation.setSafeAreaInsetsOverride`
  (59px top, 34px bottom), asserting computed insets and final actionable bounds.
  Account tests also cover reduced viewport height, focus, close and body unlock.
- Preserved current financial table density and compact row actions. Broadly
  enlarging adjacent small icons or adding invisible hit regions was rejected:
  the audit did not demonstrate a malfunction warranting overlap/density risk.
- Preserved the Momentum companion list, Account's overlay implementation,
  existing shared BottomSheet and option drawer. No infrastructure rewrite was
  justified by the browser evidence.
- Text sizes remain presentation-only. Theme tokens and financial colors were
  preserved; no theme-specific color adjustment was needed.
- Physical iOS Safari/PWA and a real software keyboard were unavailable. Native
  Chromium insets, phone landscape, reduced viewport and browser interactions
  provide coverage, but are not represented as physical-device testing.

## Verification

- Typecheck, 614 Node tests, 94 self-checks, responsive source guardrails and request
  ledger passed. Lint has zero errors and four pre-existing Fast Refresh warnings.
- Focused browser coverage includes the new native-scroll/safe-area regressions,
  existing option-table, Screener/Watchlist, Pulse, Recommendations execution,
  Portfolio density, and Account viewport regressions.
- The Account geometry helper now waits for the existing entrance animation to
  finish before measuring. Its prior failures sampled the sheet mid-animation;
  no Account runtime change was needed.
- A combined final visual run and the original all-in-one Pulse matrix hit their
  total time limits. The Pulse test was split into independent viewport cases;
  all five passed. The remaining 320px route/overlay matrix passed when rerun
  sequentially. The other four route/overlay viewport cases also passed.
- Request counters remain exactly unchanged across Pulse presentation switches.
  Source changes add **zero market-data requests**, provider acquisitions or
  financial recalculations. Financial formulas, ranking, persistence, import
  semantics and account data are untouched.

The production build and bundle report passed; fixture-only account surfaces are
excluded from production assets. Final commit/deployment identity is reported
with the release. Local screenshots and traces remain in ignored
`e2e-artifacts/`; they contain only fabricated fixtures.

## Files and unrelated work

Runtime changes: `src/pages/EtfPulsePage.tsx`, `src/index.css`,
`src/pages/PortfolioPage.tsx`, `src/components/DataBackupModal.tsx`,
`src/components/PortfolioMaintenanceModal.tsx`, and
`src/components/PortfolioHistoricalExcelImportModal.tsx`.

Regression changes: `e2e/mobile-scroll-reliability.spec.ts` and
`e2e/account-dialog-viewport.regression.spec.ts`. This document records the audit.

Pre-existing edits in `.bolt/prompt`, `README.md`,
`docs/LEGACY_SUPABASE_ARTIFACTS.md`, `docs/SUPABASE_STAGE4_LIVE_TEST.md`, and
`docs/UI_MOTION_QA.md` are excluded from this release and preserved in the worktree.
