import { useRef, useState, type ReactNode } from 'react';
import { Plus, X } from 'lucide-react';
import { assignmentDaysBetween, deriveAssignedLotEconomics, validatePortfolioAssignment, type PortfolioAssignment, type PortfolioAssignmentEvent } from '../lib/portfolioAssignment';
import { useBlockingOverlayBehavior } from '../lib/blockingOverlay';
import { formatCurrency } from '../lib/format';
import { usMarketDateIso } from '../lib/portfolioEntryDelta';
import { calculatePremiumCollected } from '../lib/portfolioMetrics';
import type { PortfolioTrade } from '../lib/portfolioStorage';

interface Props {
  trade: PortfolioTrade;
  onSave: (contracts: number, assignment: PortfolioAssignment) => Promise<void>;
  onClose: () => void;
}

type DraftNumber = number | '';
function inputNumber(value: string): DraftNumber {
  return value.trim() === '' ? '' : Number(value);
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return <label className="assignment-field"><span>{label}</span>{children}</label>;
}

function NumericField({ label, value, onChange, step = 'any' }: {
  label: string; value: DraftNumber; onChange: (value: DraftNumber) => void; step?: string;
}) {
  return <Field label={label}><input type="number" min="0" step={step} value={Number.isFinite(value) ? value : ''}
    onChange={event => onChange(inputNumber(event.target.value))} /></Field>;
}

function asNumber(value: DraftNumber) { return value === '' ? NaN : value; }

export default function PortfolioAssignmentManager({ trade, onSave, onClose }: Props) {
  const existing = trade.assignment;
  const allowUnknownDate = (trade.assignmentSource?.status ?? trade.status) === 'assigned';
  const today = usMarketDateIso();
  const [quantity, setQuantity] = useState<DraftNumber>(trade.contracts);
  const [date, setDate] = useState(existing?.date ?? '');
  // A standard listed contract delivers 100 shares at strike. These are
  // suggestions, not inferred broker facts: a separate confirmation is still
  // required before a new assignment can be saved.
  const [shares, setShares] = useState<DraftNumber>(existing?.acquiredShares ?? trade.contracts * 100);
  const [cost, setCost] = useState<DraftNumber>(existing?.grossCost ?? trade.contracts * 100 * trade.strike);
  const [fees, setFees] = useState<DraftNumber>(existing?.acquisitionFees ?? 0);
  const [through, setThrough] = useState(existing?.basisConfirmedThrough ?? '');
  const [events, setEvents] = useState<PortfolioAssignmentEvent[]>(existing?.events ?? []);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const overlay = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLElement>(null);
  const submitting = useRef(false);
  useBlockingOverlayBehavior({ panelRef: panel, overlayRef: overlay, initialFocusRef: panel, onEscape: onClose, escapeEnabled: !saving });

  const contracts = asNumber(quantity);
  const assignment = { date: date || null, acquiredShares: asNumber(shares), grossCost: asNumber(cost), acquisitionFees: asNumber(fees), basisConfirmedThrough: through, events };
  const validQuantity = Number.isSafeInteger(contracts) && contracts > 0 && contracts <= trade.contracts;
  const suggestedPremium = validQuantity ? calculatePremiumCollected({ ...trade, contracts }) : null;
  const previewBasis = suggestedPremium != null && Number.isFinite(asNumber(cost)) && Number.isFinite(asNumber(fees))
    ? asNumber(cost) + asNumber(fees) - suggestedPremium : null;
  const market = trade.latestMarketData?.assignmentMark;
  const derivedSplits = market?.derivedSplits ?? [];
  const shareEventsChanged = JSON.stringify(events) !== JSON.stringify(existing?.events ?? []);
  const draft = deriveAssignedLotEconomics({ ...trade, status: 'assigned', contracts, assignment,
    assignmentSource: trade.assignmentSource ?? (allowUnknownDate ? { contracts: trade.contracts, status: 'assigned' } : undefined) },
  { today, ...(derivedSplits.length > 0 && shareEventsChanged ? { mark: null } : {}) });
  const hasUnreconciledDerivedSplit = derivedSplits.some(derived => !events.some(event => event.kind === 'split'
    && event.date === derived.date && event.numerator === derived.numerator && event.denominator === derived.denominator));
  const lastSale = draft?.sales[draft.sales.length - 1];
  const end = draft?.remainingShares === 0 && lastSale ? lastSale.date : draft?.mark?.basisDate;
  const issue = trade.latestMarketData?.assignmentBasisIssue;
  const markStatus = issue === 'split_conflict' ? 'Broker and provider split histories differ. Review the broker events in Advanced.'
    : issue === 'fractional_shares' ? 'Check the post-split share balance and any cash in lieu against the broker record in Advanced.'
    : !draft ? '' : draft.remainingShares === 0 ? 'Liquidated' : draft.mark ? (draft.mark.stale ? 'Stale quote' : 'Current quote')
    : draft.markCoverage === 'uncovered' ? 'Market history does not yet cover this quote'
    : draft.markCoverage === 'incompatible' ? 'Quote and share basis differ' : existing ? 'Quote unavailable' : 'Quote fetched after confirmation';
  const updateEvent = (index: number, patch: Partial<PortfolioAssignmentEvent>) =>
    setEvents(current => current.map((event, i) => i === index ? { ...event, ...patch } as PortfolioAssignmentEvent : event));

  function confirmOwnership() {
    if (hasUnreconciledDerivedSplit) {
      setError('Provider split evidence needs broker reconciliation before confirming ownership through today. Record the verified split in Advanced or review it with your broker.');
      setAdvancedOpen(true);
      return;
    }
    setError('');
    setThrough(today);
  }

  function addSale() {
    if (hasUnreconciledDerivedSplit) {
      setError('Review the provider split evidence with your broker and record the verified split before adding a sale. Provider evidence is not saved as a broker event.');
      setAdvancedOpen(true);
      return;
    }
    setEvents(current => [...current, { kind: 'sale', date: today, shares: draft?.remainingShares ?? NaN, price: NaN, fees: 0 }]);
  }

  async function save() {
    if (submitting.current) return;
    const validation = validatePortfolioAssignment(assignment, { ...trade, today, allowUnknownDate });
    if (!validQuantity) return setError('Enter a whole contract quantity within this lot.');
    if (hasUnreconciledDerivedSplit && (shareEventsChanged || through !== existing?.basisConfirmedThrough)) {
      setAdvancedOpen(true);
      return setError('Provider split evidence needs broker reconciliation before changing share facts. Record the verified split in Advanced first.');
    }
    if (!through) return setError('Confirm your share ownership or record the reconciled activity in Advanced.');
    if (!validation.valid || !draft) return setError(validation.errors[0] ?? 'The acquisition or sale economics are invalid.');
    submitting.current = true;
    setSaving(true);
    setError('');
    try {
      await onSave(contracts, assignment);
      onClose();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Assignment save could not be verified.');
    } finally {
      submitting.current = false;
      setSaving(false);
    }
  }

  return <div ref={overlay} className="assignment-backdrop motion-backdrop-surface" onMouseDown={event => { if (!saving && event.currentTarget === event.target) onClose(); }}>
    <section ref={panel} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby="assignment-title" className="assignment-panel motion-modal">
      <header>
        <div><h2 id="assignment-title">Assigned shares</h2><p>{trade.ticker} · {formatCurrency(trade.strike)} put · expires {trade.expiration}</p></div>
        <button type="button" disabled={saving} aria-label="Close assignment" onClick={onClose}><X size={18} /></button>
      </header>
      <div className="assignment-body">
        <p className="assignment-intro">Put sold {trade.soldDate} at {trade.soldPrice} net per share. Confirm the shares and cash actually exchanged for this lot.</p>
        {(trade.assignmentSource || trade.resolvedDate || trade.expirationClosePrice != null || trade.realizedPnl != null) &&
          <details className="my-2 text-xs">
            <summary className="cursor-pointer">Original option record</summary>
            <p>{trade.assignmentSource?.contracts ?? trade.contracts} contracts · {(trade.assignmentSource?.status ?? trade.status).replace(/_/g, ' ')}
              {trade.resolvedDate && ' · resolved ' + trade.resolvedDate}
              {trade.expirationClosePrice != null && ' · expiration close ' + formatCurrency(trade.expirationClosePrice)}
              {trade.finalOptionValue != null && ' · recorded final option value ' + formatCurrency(trade.finalOptionValue)}
              {trade.realizedPnl != null && ' · previously recorded P&L ' + formatCurrency(trade.realizedPnl)}</p>
          </details>}
        <section className="assignment-standard" aria-labelledby="assignment-standard-title">
          <div className="assignment-section-heading"><div><h3 id="assignment-standard-title">{existing ? 'Confirmed acquisition' : 'Suggested delivery'}</h3><p>{contracts} {contracts === 1 ? 'contract' : 'contracts'} · {shares || '—'} shares · {formatCurrency(asNumber(cost))} before fees</p></div></div>
        <div className="assignment-grid">
          <Field label={allowUnknownDate ? 'Assignment date (if known)' : 'Assignment date'}><input type="date" min={trade.soldDate} max={today < trade.expiration ? today : trade.expiration} value={date} onChange={e => setDate(e.target.value)} /></Field>
          <NumericField label="Acquisition fees ($)" value={fees} onChange={setFees} />
        </div>
        <dl className="assignment-preview" aria-label="Assignment basis preview">
          <div><dt>Original net premium</dt><dd>{formatCurrency(suggestedPremium)}</dd></div>
          <div><dt>Effective economic basis</dt><dd>{formatCurrency(previewBasis)}</dd></div>
          <div><dt>Basis / acquired share</dt><dd>{formatCurrency(previewBasis != null && Number.isFinite(asNumber(shares)) && asNumber(shares) > 0 ? previewBasis / asNumber(shares) : null, 4)}</dd></div>
        </dl>
        {(!existing || advancedOpen) && <button type="button" className="assignment-confirmation" aria-pressed={through === today} onClick={confirmOwnership}>
          {through === today ? 'Ownership confirmed through today' : events.length ? 'Confirm recorded shares and activity through today' : 'I still hold all acquired shares with no sales or splits through today'}
        </button>}
        </section>
        <details className="assignment-advanced" open={advancedOpen} onToggle={event => setAdvancedOpen(event.currentTarget.open)}>
          <summary>Advanced reconciliation</summary>
          <p>Use for partial assignments, nonstandard delivery, historical sales, splits, or corrections.</p>
          {derivedSplits.length > 0 && <p className="assignment-split-warning" role="status">Provider evidence shows {derivedSplits.map(split => `${split.numerator}-for-${split.denominator} on ${split.date}`).join(', ')}. It is not a broker record; add the verified split below before recording a sale or advancing ownership confirmation.</p>}
          <div className="assignment-grid">
            <NumericField label="Assigned contracts" value={quantity} onChange={value => {
              if (quantity !== value) {
                if (existing) { setShares(''); setCost(''); }
                else {
                  const next = asNumber(value);
                  setShares(Number.isFinite(next) ? next * 100 : '');
                  setCost(Number.isFinite(next) ? next * 100 * trade.strike : '');
                }
              }
              setQuantity(value);
            }} step="1" />
            <NumericField label="Acquired shares" value={shares} onChange={setShares} step="1" />
            <NumericField label="Gross acquisition cost ($)" value={cost} onChange={setCost} />
            <Field label="Basis confirmed through"><input type="date" value={through} min={date} max={today} onChange={e => setThrough(e.target.value)} /></Field>
          </div>
          {validQuantity && contracts < trade.contracts && <p>{trade.contracts - contracts} contract(s) keep their recorded option status.</p>}
        <div className="assignment-events-heading"><h3>Sales and splits</h3><div>
          <button type="button" onClick={addSale}><Plus size={13}/> Sale</button>
          <button type="button" onClick={() => setEvents([...events, { kind: 'split', date: today, numerator: NaN, denominator: NaN }])}><Plus size={13}/> Split</button>
        </div></div>
        {events.map((event, i) => <fieldset key={i} className="assignment-event">
          <legend>{event.kind === 'sale' ? 'Share sale' : 'Share split'} {i + 1}</legend>
          <div className="assignment-grid">
            <Field label="Event date"><input type="date" min={date || trade.soldDate} max={today} value={event.date} onChange={e => updateEvent(i, { date: e.target.value })} /></Field>
            {event.kind === 'sale' ? <>
              <NumericField label="Shares sold" value={event.shares} onChange={v => updateEvent(i, { shares: asNumber(v) })} />
              <NumericField label="Sale price per share ($)" value={event.price} onChange={v => updateEvent(i, { price: asNumber(v) })} />
              <NumericField label="Sale fees ($)" value={event.fees} onChange={v => updateEvent(i, { fees: asNumber(v) })} />
            </> : <>
              <NumericField label="New shares" value={event.numerator} step="1" onChange={v => updateEvent(i, { numerator: asNumber(v) })} />
              <NumericField label="For old shares" value={event.denominator} step="1" onChange={v => updateEvent(i, { denominator: asNumber(v) })} />
            </>}
          </div>
          <button type="button" className="assignment-link" onClick={() => setEvents(events.filter((_, index) => i !== index))}>Remove {event.kind}</button>
        </fieldset>)}
        </details>
        {draft && (existing || advancedOpen) && <section aria-label="Assigned lot economics" className="assignment-economics">
          <h3>Lot economics</h3><p>{markStatus}{draft.mark ? ' · ' + new Date(draft.mark.observedAt).toLocaleString(undefined, { timeZoneName: 'short' }) : ''}</p>
          <dl>{[
            ['Remaining shares', draft.derivedRemainingShares.toLocaleString('en-US', { maximumFractionDigits: 8 })],
            ['Underlying price', formatCurrency(draft.mark?.price)],
            ['Economic basis', formatCurrency(draft.acquiredEconomicBasis)],
            ['Basis / acquired share', formatCurrency(draft.effectiveBasisPerShare, 4)],
            ['Remaining basis', formatCurrency(draft.remainingEconomicBasis)],
            ['Basis / remaining share', formatCurrency(draft.derivedEffectiveBasisPerShare, 4)],
            ['Market value', formatCurrency(draft.marketValue)],
            ['Realized P&L', formatCurrency(draft.realizedPnl)], ['Unrealized P&L', formatCurrency(draft.unrealizedPnl)],
            ['Combined P&L', formatCurrency(draft.combinedPnl)],
            ['Put duration', date ? assignmentDaysBetween(trade.soldDate, date) + ' days' : '—'],
            ['Equity duration', date && end ? assignmentDaysBetween(date, end) + ' days' : '—'],
            ['Investment duration', end ? assignmentDaysBetween(trade.soldDate, end) + ' days' : '—'],
          ].map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
          {draft.sales.map((sale, i) => <p key={i}>{sale.date} · {formatCurrency(sale.netProceeds)} net proceeds · {formatCurrency(sale.realizedPnl)} realized · {sale.investmentHoldingDays} investment days</p>)}
          <p>Price-based strategy returns exclude dividends. Economic basis includes allocated net option premium and acquisition fees. Tax basis can differ.</p>
        </section>}
        {error && <p role="alert" className="assignment-error">{error}</p>}
      </div>
      <footer><button type="button" disabled={saving} onClick={onClose}>Cancel</button><button type="button" disabled={saving} onClick={() => void save()}>
        {saving ? 'Verifying…' : existing ? 'Save assignment' : 'Confirm assignment'}
      </button></footer>
    </section>
  </div>;
}
