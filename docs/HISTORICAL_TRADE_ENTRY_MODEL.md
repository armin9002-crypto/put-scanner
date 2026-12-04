# Historical Trade Entry Model

## User-facing lifecycle

Manual entry separates the user's intent from internal lifecycle states:

- **Open** is an unexpired current position.
- **Historical / Realized** offers **Held to Expiration**, **Closed / Bought Back**, and **Assigned (Confirmed)**.

A newly entered past expiration switches to Historical / Realized and defaults to Held to Expiration. `expired`, `expired_price_pending`, `expired_worthless`, and `expired_itm` remain compatible internal states; they are not manual outcome choices.

## Historical outcomes

### Held to Expiration

Save performs one cache-first canonical expiration-close lookup. The underlying price is Yahoo chart `indicators.quote[0].close` for the expected U.S. equity session. A weekend or holiday expiration uses the preceding session. A missing expected session leaves the lot pending. The adjusted-close series is not used.

Once the close is safe, the existing expiration resolver derives:

- `finalOptionValue = max(strike - expirationClose, 0) * contracts * 100`
- Expired Worthless when final option value is zero
- Expired ITM when final option value is positive
- realized short-put P&L from canonical Premium less final option value

Moneyness never implies assignment.

### Corporate-action safety

A single daily Yahoo snapshot supplies both closing prices and the requested split, dividend and capital-gain events. Two checks apply. First, the option's original deliverable must be compatible from sale through expiration. An action effective on the sale date is assumed to precede that day's trade. Second, the returned expiration close must still be on the strike's share basis as of the snapshot. A subsequent split or reverse split blocks automatic resolution even though the option had already expired. Post-expiration cash distributions do not adjust Yahoo's ordinary Close.

A cache hit must carry the actual provider symbol, validated U.S. dollar equity or ETF daily bars and event evidence, and all expected observations from entry through the snapshot's New York retrieval date. The snapshot must have been obtained after the expiration date. A chart fetched before a later split can still verify the original close. A legacy chart without the evidence flag cannot. A cold sweep groups lots by ticker and requests one range from the earliest relevant sale through acquisition, using the assignment verifier's session coverage rule. Each distinct sale/expiration window retains its own deliverable assessment.

| Provider result during the contract window | Policy |
|---|---|
| No normalized action and valid event coverage | Resolve when the returned underlying close also passes the share-basis check. |
| Forward split or reverse split | Pending. Strike, contract count, multiplier, or deliverable may have changed. |
| Yahoo `dividend` | Pending. Ordinary dividends normally do not adjust listed options, but Yahoo supplies only date and amount and does not distinguish ordinary, special, liquidation, return-of-capital, or other potentially adjustable cash distributions. |
| Yahoo `capital_gain` | Pending. OCC generally adjusts fund-share options for qualifying capital-gain distributions even when regularly scheduled. |
| Missing/invalid event coverage | Pending. |

This policy knowingly prefers some false-positive pending states over false historical P&L. OCC generally does not adjust options for ordinary cash dividends, but makes non-ordinary and special-distribution decisions case by case. The current Yahoo payload cannot prove that a `dividend` event was ordinary: known ordinary and OCC-adjusting special distributions have the same `{ amount, date }` shape, and an ETF capital-gain distribution may also be aggregated under Yahoo `dividends`. Whitelisting that label would therefore be unsafe.

The provider taxonomy is not an OCC contract-adjustment record and does not identify every merger, spinoff, rights distribution, liquidation, symbol/security change, or nonstandard deliverable. `provider_no_actions` means no normalized split/dividend/capital-gain event in the checked window; it is not a universal guarantee that no other contract event existed. Put Scanner does not guess an adjusted strike or deliverable.

Successful automatic resolution stores `provider_no_actions` basis provenance and the checked-from entry date. A later economic edit may reuse that close only when the marker covers the contract life. Any surfaced action or unverifiable coverage saves the trade as Expiration Price Pending for explicit Portfolio Maintenance. Existing realized History is never rewritten automatically.

Yahoo's November 19, 2025 TQQQ daily Close was 50.025 in both a query ending before the November 20 split and one spanning it. The contemporaneous underlying price in Optionistics' November 19 option history is 100.05. SQQQ's November 19 Close was 75.60 in both queries despite the subsequent reverse split. ProShares confirmed a 2-for-1 TQQQ split and a 1-for-5 SQQQ reverse split effective before the November 20 open. The ordinary Close can therefore be restated even when the response contains no split event. No reconstructed, ratio-rounded price is stored. [ProShares split announcement](https://www.proshares.com/press-releases/proshares-announces-etf-share-splits5) ? [TQQQ option price history](https://www.optionistics.com/quotes/option-prices?optsym=TQQQ++270115P00078000)

**Reviewing existing lots.** In a read-only account backup, inspect lots with `resolutionSource === 'expiration_close'`. Compare their stored close and close date with broker records when a split occurred after expiration but before the chart was obtained, the expected session observation was missing, or the instrument was uncertain. The older `provider_no_actions` marker describes the contract window and cannot establish the chart's retrieval date. A split after a verified as-traded observation does not invalidate it. For a confirmed discrepancy, use History's **Correct Price @ Exp.** on the individual expired lot with the broker-verified price. Pending lots use **Enter Exp. Price**. There is no automatic migration or account scan.

References: [Yahoo adjusted-close definition](https://help.yahoo.com/kb/SLN28256.html), [OCC Characteristics and Risks of Standardized Options](https://www.theocc.com/company-information/documents-and-archives/options-disclosure-document), [OCC cash-dividend and distribution guidance](https://www.theocc.com/getmedia/21ed2c99-ab15-472a-aef1-a142f140e2b7/Interpretative-Guidance-on-the-Adjustment-Policy-for-Cash-Dividends-and-Distributions.pdf), [OCC contract-adjustment information memos](https://infomemo.theocc.com/infomemo/search).

### Manual worthless confirmation

Automatic resolution and user attestation use intentionally different trust models. The automatic resolver still requires a trustworthy, corporate-action-safe underlying close. For an already-pending held-to-expiration put whose expiration has passed, **Confirm Expired Worthless** lets the user attest to the known outcome after a confirmation prompt. The durable record uses the canonical `expired_worthless` lifecycle, stores `manual_worthless_confirmation` provenance, sets final option value to zero, resolves on the expiration date, and derives realized P&L, percent captured, days held, and Realized AY through the existing canonical helpers.

The attestation proves zero option intrinsic value, not the exact underlying close. `expirationClosePrice` and Price @ Exp. therefore remain unavailable; no strike-derived, current, or other synthetic price is stored. The action makes no provider request and does not retry Yahoo. Retry Resolve remains the separate provider path.

There is no generic **Confirm Expired ITM** shortcut because an ITM label alone cannot establish intrinsic value or realized loss. A user who later learns the actual underlying expiration close can still use **Set Expiration Close**. That explicit correction reuses the canonical expiration resolver, replaces the manual-outcome provenance, and safely recalculates worthless or ITM economics. Ordinary notes or entry-snapshot edits preserve an existing manual worthless attestation and do not silently launch automatic re-resolution.

### Closed / Bought Back

Close Price and Close Date are required. Close Date is the realized exit date, including when a buyback occurs on the expiration date. A known buyback never requests an expiration close. Realized P&L is `(Sold Price - Close Price) * contracts * 100`.

### Assigned (Confirmed)

A legacy Assigned record confirms the option event. Its ownership and disposition remain **unconfirmed** until the user reconciles it against broker records in History. Expired ITM remains a distinct inferred outcome. Both records can be reviewed using **Confirm assignment**. An outstanding put can be assigned early through its entry editor.

**Confirm assignment** suggests full delivery at 100 shares per contract, strike-price cash cost and zero editable fees. Review the premium and effective basis, enter the actual assignment date if known, confirm continued ownership and save. An existing Assigned record may retain an unknown assignment date. Its put and equity durations and assignment cohort then remain unknown, while the total investment duration can still run from the original put sale. **Advanced reconciliation** supports partial quantities, nonstandard share delivery, broker sales, splits and corrections. Mixed deliverables require broker reconciliation.

Partial assignment splits one independent entry in a single revision. The assigned slice retains the original ID, contract identity, entry snapshot, and pre-assignment resolution evidence. A linked remainder keeps its recorded outcome, entry price and proportionate quantity-dependent values. Unknown legacy proceeds cannot be allocated to that remainder. Original source quantity and status describe the scope of retained evidence. Reducing the assigned quantity creates a remainder under that source status. To assign more contracts later, select the remaining entry. Changes to the assignment date, confirmed economics, sales or splits go through **Manage shares**.

#### Share economics and corporate actions

Allocated net premium equals full-precision sold price times 100 times assigned contracts. Economic basis equals actual gross acquisition cost plus acquisition fees minus allocated premium. It is a strategy measure and may differ from brokerage tax basis. For each sale, allocate remaining economic basis in proportion to shares disposed, subtract sale fees from proceeds, and recognize the difference once. A confirmed holding with no dispositions has zero realized share P&L. Remaining value uses a compatible observed share price. Unrealized P&L equals value less remaining basis. Combined P&L adds realized and unrealized P&L. On final sale the remaining value, basis and unrealized P&L are zero without a quote. These price returns exclude distributions.

Enter ordinary splits in actual execution order, including the order of same-day events. The new-to-old ratio changes the share balance and per-share basis while preserving total remaining basis and deployed capital. A reverse split can leave fractional shares. Record any actual cash-in-lieu sale separately with its execution price and fees. Original option terms remain historical. No split or equity purchase is inferred from price movement.

A mark uses the identified USD regular-market quote and its observation time. After the last ownership confirmation, History requests Yahoo daily split events for the same symbol through the quote's market session. It verifies session coverage, response freshness, event order and split ratios before admitting the price. A verified split adjusts the displayed remaining quantity and per-share basis. Total remaining basis stays intact. Fractional entitlements, cash in lieu and conflicting broker records require reconciliation. A compatible retained quote keeps its original as-of time and is labeled stale. Missing coverage leaves dependent values unavailable. These checks and quotes are transient.

In **Option Entry Metrics**, the chart uses expiration cohorts and realized results. In **Assigned Share Metrics**, confirmed assignments use their actual assignment date, including after final liquidation. Unknown assignment dates appear as **Unallocated**. **Assigned**, **Holding**, **Partially sold**, and **Sold** filters select lot-level outcomes before contract grouping. The original option duration ends at confirmed assignment. Equity duration starts at assignment, and total investment duration starts at the put sale. The assigned editor shows both intervals, dated net proceeds and realized P&L. CSV includes durable lineage, raw sales and splits, and any available transient marks. Full-fidelity restore uses the account JSON backup.

## Historical Entry Delta

Current/Open Add does not expose a manual Entry Delta; contemporaneous capture remains unchanged. Historical Add and all Edit flows expose the optional field.

Historical manual entry accepts either a positive magnitude or a negative put Delta. A finite magnitude from 0 through 1 is normalized to the canonical negative put convention; explicitly entered zero remains valid. A changed value is stored with `manual` provenance and a capture timestamp. Quote refresh, maintenance, and lifecycle resolution preserve it.

Contract-identity edits clear automatically captured contract Delta and entry/market snapshots. An explicitly manual Delta remains durable unless the user clears or replaces it.

## Sources of truth and precision

- **Sold Price** is the canonical net per-share option premium and retains JavaScript numeric precision, including four or more decimals.
- **Premium** is derived as `Sold Price * contracts * 100`.
- **Gross Risk** is `strike * contracts * 100`.
- Premium is not independently editable. Legacy stored Premium, realized P&L, percent captured, final value, and days-held fields are reconciled from canonical trade/lifecycle fields on Add/Edit.

A broker's exact aggregate Premium can differ by a cent from a rounded per-share Sold Price. Entering the more precise net Sold Price is the supported reconciliation path; there is no second Premium override.

The form previews Premium, Gross Risk, Net Risk, Breakeven, Original DTE, Entry NY, and Entry AY. Historical records also preview Price @ Exp., final option value, realized P&L, and Realized AY when those values are already resolved or directly known.

## Pending resolution and requests

- Cached held-to-expiration Save: zero provider acquisitions.
- Cold held-to-expiration Save: at most one chart-history acquisition.
- Closed / Bought Back Save: zero expiration acquisitions.
- Opening Edit or History: zero expiration acquisitions.
- Notes/Entry Delta edits on an unchanged resolved or pending trade: zero expiration acquisitions.
- Confirm Expired Worthless: zero market-data/provider acquisitions; only the normal durable Portfolio mutation occurs.

Lookup failure never blocks trade creation. The durable record enters `expired_price_pending` with a warning and remains eligible for explicit Portfolio Maintenance.

## Edit persistence architecture

The prior bug came from spreading an edited trade over archived redundant fields. Sold Price changed, but stale stored `premiumCollected`, `realizedPnl`, `percentCaptured`, and `daysHeld` still won in History helpers after the cloud write.

All Add/Edit writes now pass through canonical realized-economics reconciliation before Portfolio persistence. History/group/summary helpers also calculate from canonical Sold Price, contracts, close economics, and expiration resolution first, using stored realized values only where the model has no derivation (such as established assignment economics or limited legacy fallback).

The resulting Portfolio namespace mutation continues through the Stage 7A in-memory account adapter, revision/CAS update, rollback on conflict, and cloud-authoritative bootstrap. There is no durable browser fallback or local/cloud merge path.
