import { useRef, useState, type ReactNode } from 'react';
import { Plus, X } from 'lucide-react';
import { assignmentDaysBetween, deriveAssignedLotEconomics, validatePortfolioAssignment, type PortfolioAssignment, type PortfolioAssignmentEvent } from '../lib/portfolioAssignment';
import { useBlockingOverlayBehavior } from '../lib/blockingOverlay';
import { formatCurrency } from '../lib/format';
import { usMarketDateIso } from '../lib/portfolioEntryDelta';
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
  const [shares, setShares] = useState<DraftNumber>(existing?.acquiredShares ?? '');
  const [cost, setCost] = useState<DraftNumber>(existing?.grossCost ?? '');
  const [fees, setFees] = useState<DraftNumber>(existing?.acquisitionFees ?? '');
  const [through, setThrough] = useState(existing?.basisConfirmedThrough ?? '');
  const [events, setEvents] = useState<PortfolioAssignmentEvent[]>(existing?.events ?? []);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const overlay = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLElement>(null);
  const submitting = useRef(false);
  useBlockingOverlayBehavior({ panelRef: panel, overlayRef: overlay, initialFocusRef: panel, onEscape: onClose, escapeEnabled: !saving });

  const contracts = asNumber(quantity);
  const assignment = { date: date || null, acquiredShares: asNumber(shares), grossCost: asNumber(cost), acquisitionFees: asNumber(fees), basisConfirmedThrough: through, events };
  const validQuantity = Number.isSafeInteger(contracts) && contracts > 0 && contracts <= trade.contracts;
  const draft = deriveAssignedLotEconomics({ ...trade, status: 'assigned', contracts, assignment,
    assignmentSource: trade.assignmentSource ?? (allowUnknownDate ? { contracts: trade.contracts, status: 'assigned' } : undefined) }, { today });
  const market = trade.latestMarketData?.assignmentMark;
  const lastSale = draft?.sales[draft.sales.length - 1];
  const end = draft?.remainingShares === 0 && lastSale ? lastSale.date : today;
  const markStatus = !draft ? '' : draft.remainingShares === 0 ? 'Liquidated' : draft.mark ? (draft.mark.stale ? 'Stale quote · review the confirmed share basis' : 'Current quote')
    : draft.markCoverage === 'uncovered' ? 'Confirm share basis through ' + market?.basisDate
    : draft.markCoverage === 'incompatible' ? 'Quote and share basis differ' : existing ? 'Quote unavailable' : 'Quote fetched after confirmation';
  const updateEvent = (index: number, patch: Partial<PortfolioAssignmentEvent>) =>
    setEvents(current => current.map((event, i) => i === index ? { ...event, ...patch } as PortfolioAssignmentEvent : event));

  async function save() {
    if (submitting.current) return;
    const validation = validatePortfolioAssignment(assignment, { ...trade, today, allowUnknownDate });
    if (!validQuantity) return setError('Enter a whole contract quantity within this lot.');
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
        <div className="assignment-grid">
          <NumericField label="Assigned contracts" value={quantity} onChange={value => {
            if (quantity !== value) {
              setShares('');
              setCost('');
            }
            setQuantity(value);
          }} step="1" />
          <Field label={allowUnknownDate ? 'Assignment date (if known)' : 'Assignment date'}><input type="date" min={trade.soldDate} max={today < trade.expiration ? today : trade.expiration} value={date} onChange={e => setDate(e.target.value)} /></Field>
          <NumericField label="Acquired shares" value={shares} onChange={setShares} step="1" />
          <NumericField label="Gross acquisition cost ($)" value={cost} onChange={setCost} />
          <NumericField label="Acquisition fees ($)" value={fees} onChange={setFees} />
          <Field label="Basis confirmed through"><input type="date" value={through} min={date} max={today} onChange={e => setThrough(e.target.value)} /></Field>
        </div>
        {!existing && validQuantity && <button type="button" className="assignment-link" onClick={() => { setShares(contracts * 100); setCost(contracts * 100 * trade.strike); }}>
          Use standard delivery · {contracts * 100} shares at {formatCurrency(trade.strike)}
        </button>}
        {validQuantity && contracts < trade.contracts && <p>{trade.contracts - contracts} contract(s) keep their recorded option status.</p>}
        <button type="button" className="assignment-link" onClick={() => setThrough(today)}>{events.length ? 'Confirm recorded sales and splits through today' : 'I still hold all these shares with no splits through today'}</button>
        <p>Include any sales or splits before confirming. Prices use the last share basis you confirmed. Mixed or cash-only deliverables require broker reconciliation.</p>
        <div className="assignment-events-heading"><h3>Sales and splits</h3><div>
          <button type="button" onClick={() => setEvents([...events, { kind: 'sale', date: today, shares: draft?.remainingShares ?? NaN, price: NaN, fees: 0 }])}><Plus size={13}/> Sale</button>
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
        {draft && <section aria-label="Assigned lot economics" className="assignment-economics">
          <h3>Lot economics</h3><p>{markStatus}{draft.mark ? ' · ' + new Date(draft.mark.observedAt).toLocaleString(undefined, { timeZoneName: 'short' }) : ''}</p>
          <dl>{[
            ['Remaining shares', draft.remainingShares.toLocaleString('en-US', { maximumFractionDigits: 8 })],
            ['Underlying price', formatCurrency(draft.mark?.price)],
            ['Economic basis', formatCurrency(draft.acquiredEconomicBasis)],
            ['Basis / acquired share', formatCurrency(draft.effectiveBasisPerShare, 4)],
            ['Remaining basis', formatCurrency(draft.remainingEconomicBasis)],
            ['Market value', formatCurrency(draft.marketValue)],
            ['Realized P&L', formatCurrency(draft.realizedPnl)], ['Unrealized P&L', formatCurrency(draft.unrealizedPnl)],
            ['Combined P&L', formatCurrency(draft.combinedPnl)],
            ['Put duration', date ? assignmentDaysBetween(trade.soldDate, date) + ' days' : '—'],
            ['Equity duration', date ? assignmentDaysBetween(date, end) + ' days' : '—'],
            ['Investment duration', assignmentDaysBetween(trade.soldDate, end) + ' days'],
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
