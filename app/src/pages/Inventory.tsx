import { Serials } from './inventory/Serials'
import { AlertTriangle, ClipboardCheck, Download, SlidersHorizontal } from 'lucide-react'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { useConfirm } from '../components/Confirm'
import { QuickAdd } from '../components/QuickAdd'
import { Empty, Modal, useApproval } from '../components/ui'
import { loc, useT } from '../lib/i18n'
import { fmt, num, toMinor } from '../lib/money'
import { Production, Transfers } from './inventory/Moves'
import { downloadCsv } from '../lib/reports'
import { useSession } from '../lib/session'
import { norm } from '../lib/shift'
import { rpc, supabase } from '../lib/supabase'
import { daysAgo, shopTz, today } from '../lib/tz'

interface Row { item_id: string; name: string; name_ar: string | null; sku: string | null; barcode: string | null; item_type: string; unit: string; cost: number; reorder_point: number | null; on_hand: number; value: number; last_movement: string | null; used_30d: number }
interface Batch { id: string; item_id: string; name: string; name_ar: string | null; unit: string; cost: number; batch_no: string; expiry_date: string | null; on_hand: number; days_left: number | null }
interface Move { created_at: string; reason: string; qty: number | null; unit_cost: number | null; balance: number; note: string | null; by_name: string | null }

const REASON: Record<string, string> = { opening: 'Opening balance', sale: 'Sale', refund: 'Refund', adjustment: 'Adjustment', receipt: 'Goods received', count: 'Stock count', transfer_in: 'Transfer in', transfer_out: 'Transfer out', production: 'Production' }
const LOAD_FAILED = 'Could not load this. Check the connection and try again.'
/** "1,5" and "1.5" both read as one and a half; NaN when it is not a number. */
const qtyOf = (v: string) => toMinor(v, 3) / 1000

/** Detailed stock for every item and ingredient: on hand, value, usage, days of cover, stock card and counts. */
export default function Inventory() {
  const { t, lang } = useT()
  const s = useSession()
  const tn = s.tenant!
  const d = tn.currency_decimals
  const [tab, setTab] = useState<'stock' | 'card' | 'count' | 'expiry' | 'transfers' | 'production' | 'serials'>('stock')
  const [batches, setBatches] = useState<Batch[]>([])
  const [writeOff, setWriteOff] = useState<Batch | null>(null)
  const [rows, setRows] = useState<Row[]>([])
  const [q, setQ] = useState('')
  const [onlyLow, setOnlyLow] = useState(false)
  const [cardItem, setCardItem] = useState<string>('')
  const [from, setFrom] = useState(() => daysAgo(30))
  const [to, setTo] = useState(() => today())
  const [moves, setMoves] = useState<Move[]>([])
  const [counts, setCounts] = useState<Record<string, string>>({})
  const [note, setNote] = useState('')
  const [msg, setMsg] = useState<string | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [loadFailed, setLoadFailed] = useState(false)
  const [cardFailed, setCardFailed] = useState(false)
  const [batchFailed, setBatchFailed] = useState(false)
  const [cardTick, setCardTick] = useState(0)
  const [adjust, setAdjust] = useState<Row | null>(null)
  const [posting, setPosting] = useState(false)
  const approval = useApproval()
  const confirm = useConfirm()
  const tz = shopTz(s.branch?.timezone)
  const canCost = s.can('reports.costs') || s.can('catalog.manage')
  const name = (r: { name: string; name_ar: string | null }) => (lang === 'ar' && r.name_ar ? r.name_ar : r.name)

  const load = useCallback(async () => {
    if (!s.branch) return
    const { data, error } = await supabase.from('v_inventory').select('*').eq('branch_id', s.branch.id).order('name')
    setLoadFailed(Boolean(error))
    if (!error) setRows(((data ?? []) as Row[]).map((r) => ({ ...r, on_hand: Number(r.on_hand), used_30d: Number(r.used_30d) })))
  }, [s.branch])
  useEffect(() => { void load() }, [load])
  const loadBatches = useCallback(async () => {
    if (!s.branch || !s.has('batches')) return
    const { data, error } = await supabase.from('v_batches').select('*').eq('branch_id', s.branch.id).gt('on_hand', 0).order('expiry_date', { nullsFirst: false })
    setBatchFailed(Boolean(error))
    if (!error) setBatches(((data ?? []) as Batch[]).map((b) => ({ ...b, on_hand: Number(b.on_hand) })))
  }, [s])
  useEffect(() => { if (tab === 'expiry') void loadBatches() }, [tab, loadBatches])
  useEffect(() => {
    if (tab !== 'card' || !cardItem || !s.branch || !from || !to) return
    let live = true
    void rpc<Move[]>('stock_card', { p_item: cardItem, p_branch: s.branch.id, p_from: from, p_to: to })
      .then((m) => { if (live) { setMoves(m ?? []); setCardFailed(false) } }).catch(() => { if (live) { setMoves([]); setCardFailed(true) } })
    return () => { live = false }
  }, [tab, cardItem, from, to, s.branch, cardTick])

  const isLow = (r: Row) => (r.reorder_point != null && r.on_hand <= Number(r.reorder_point)) || r.on_hand <= 0
  const shown = useMemo(() => {
    const n = norm(q)
    return rows.filter((r) => (!onlyLow || isLow(r)) && (!n || norm(r.name).includes(n) || norm(r.name_ar ?? '').includes(n) || r.barcode === q || r.sku === q))
  }, [rows, q, onlyLow])
  const total = rows.reduce((a, r) => a + Math.max(0, Number(r.value)), 0)
  const lowCount = rows.filter(isLow).length
  const cover = (r: Row) => (r.used_30d > 0 ? Math.floor(r.on_hand / (r.used_30d / 30)) : null)

  const counted = Object.entries(counts).filter(([, v]) => v.trim() !== '')
  async function postCount() {
    if (posting || !counted.length || !s.branch) return
    setMsg(null); setErr(null)
    const lines = counted.map(([item_id, v]) => ({ item_id, counted: qtyOf(v) }))
    // a line that is not a number would be skipped by the server without a word: stop here instead
    const wrong = lines.filter((l) => !Number.isFinite(l.counted) || l.counted < 0)
    if (wrong.length) { setErr(t('Check the counted quantity of: {items}', { items: wrong.map((l) => { const r = rows.find((x) => x.item_id === l.item_id); return r ? name(r) : '?' }).join(', ') })); return }
    const changed = lines.filter((l) => { const r = rows.find((x) => x.item_id === l.item_id); return r != null && Math.abs(l.counted - r.on_hand) > 1e-9 }).length
    if (!(await confirm({ title: t('Post this stock count?'), confirmLabel: t('Post count'),
      body: t('{n} items counted, {c} with a difference. The differences go to stock and to the accounts and cannot be taken back; a mistake is corrected with a new count.', { n: lines.length, c: changed }) }))) return
    setPosting(true)
    const r = await approval.run(() => rpc<{ adjusted_lines: number; gain: number; loss: number }>('post_stock_count', { p_branch: s.branch!.id, p_lines: lines, p_note: note || 'Stock count' }))
    setPosting(false)
    if (r) { setMsg(t('{n} items adjusted · gain {g} · loss {l}', { n: r.adjusted_lines, g: num(r.gain, d), l: num(r.loss, d) })); setCounts({}); await load() }
  }

  return (
    <div className="page">
      <div className="tabs">
        <button className={tab === 'stock' ? 'on' : ''} onClick={() => setTab('stock')}>{t('Stock on hand')}</button>
        <button className={tab === 'card' ? 'on' : ''} onClick={() => setTab('card')}>{t('Stock card')}</button>
        {s.can('inventory.adjust') && <button className={tab === 'count' ? 'on' : ''} onClick={() => setTab('count')}>{t('Stock count')}</button>}
        {s.has('batches') && <button className={tab === 'expiry' ? 'on' : ''} onClick={() => setTab('expiry')}>{t('Expiry')}</button>}
        {s.has('transfers') && <button className={tab === 'transfers' ? 'on' : ''} onClick={() => setTab('transfers')}>{t('Transfers')}</button>}
        {s.has('production') && s.can('inventory.adjust') && <button className={tab === 'production' ? 'on' : ''} onClick={() => setTab('production')}>{t('Production')}</button>}
        {s.has('serials') && <button className={tab === 'serials' ? 'on' : ''} onClick={() => setTab('serials')}>{t('Serial numbers')}</button>}
      </div>

      {loadFailed && <p className="error" role="alert">{t(LOAD_FAILED)} <button className="ghost small" onClick={() => void load()}>{t('Try again')}</button></p>}
      {tab === 'stock' && (
        <>
          <div className="kpi-row">
            <div className="kpi2"><span className="kpi2-label">{t('Items tracked')}</span><b className="kpi2-value">{rows.length}</b></div>
            {canCost && <div className="kpi2"><span className="kpi2-label">{t('Stock value')}</span><b className="kpi2-value">{fmt(total, tn, lang)}</b></div>}
            <button className={`kpi2 ${onlyLow ? 'on' : ''}`} onClick={() => setOnlyLow(!onlyLow)}><span className="kpi2-label">{t('Low or out of stock')}</span>
              <b className={`kpi2-value ${lowCount ? 'bad' : ''}`}>{lowCount}</b></button>
          </div>
          <div className="filters">
            <input id="inv-q" className="search grow" placeholder={t('Search name, barcode or SKU')} value={q} onChange={(e) => setQ(e.target.value)} />
            <button onClick={() => downloadCsv(`inventory-${today()}.csv`, shown.map((r) => ({ item: r.name, type: r.item_type, unit: r.unit, on_hand: r.on_hand, reorder_point: r.reorder_point ?? '', unit_cost: num(r.cost, d), value: num(Number(r.value), d), used_30_days: r.used_30d, days_cover: cover(r) ?? '' })))}><Download size={16} />{t('Export CSV')}</button>
          </div>
          {shown.length === 0 ? (loadFailed ? null : <Empty title={t('No stock items')} />) : (
            <div className="table-wrap"><table className="list">
              <thead><tr><th>{t('Item')}</th><th>{t('Type')}</th><th className="num">{t('On hand')}</th><th className="num">{t('Reorder at')}</th><th className="num">{t('Used (30 days)')}</th><th className="num">{t('Days of cover')}</th>
                {canCost && <th className="num">{t('Unit cost')}</th>}{canCost && <th className="num">{t('Value')}</th>}<th>{t('Last movement')}</th></tr></thead>
              <tbody>{shown.map((r) => (
                <tr key={r.item_id} tabIndex={0} onClick={() => { setCardItem(r.item_id); setTab('card') }} onKeyDown={(e) => { if (e.key === 'Enter') { setCardItem(r.item_id); setTab('card') } }}>
                  <td>{isLow(r) && <AlertTriangle size={14} className="warn-ico" aria-label={t('Needs attention')} />} {name(r)}</td>
                  <td><span className={`pill type-${r.item_type}`}>{t(r.item_type === 'ingredient' ? 'Ingredient' : 'Product')}</span></td>
                  <td className={`num ${isLow(r) ? 'bad' : ''}`}><b>{Number(r.on_hand.toFixed(3))}</b> {t(r.unit)}</td>
                  <td className="num">{r.reorder_point ?? '—'}</td>
                  <td className="num">{Number(r.used_30d.toFixed(3))}</td>
                  <td className={`num ${cover(r) != null && cover(r)! < 3 ? 'bad' : ''}`}>{cover(r) ?? '—'}</td>
                  {canCost && <td className="num">{num(r.cost, d)}</td>}{canCost && <td className="num">{num(Number(r.value), d)}</td>}
                  <td className="muted small">{r.last_movement ? new Date(r.last_movement).toLocaleDateString(lang === 'en' ? undefined : loc(lang), { timeZone: tz }) : '—'}</td>
                </tr>))}</tbody>
            </table></div>)}
        </>
      )}

      {tab === 'card' && (
        <>
          <div className="filters">
            <label className="field grow"><span>{t('Item')}</span><select id="card-item" value={cardItem} onChange={(e) => setCardItem(e.target.value)}>
              <option value="">—</option>{rows.map((r) => <option key={r.item_id} value={r.item_id}>{name(r)}</option>)}</select></label>
            <label className="field"><span>{t('From')}</span><input id="card-from" type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
            <label className="field"><span>{t('To')}</span><input id="card-to" type="date" value={to} onChange={(e) => setTo(e.target.value)} /></label>
            {cardItem && s.can('inventory.adjust') && rows.some((r) => r.item_id === cardItem) &&
              <button id="card-adjust" onClick={() => setAdjust(rows.find((r) => r.item_id === cardItem) ?? null)}><SlidersHorizontal size={16} />{t('Adjust stock')}</button>}
          </div>
          {cardFailed && <p className="error" role="alert">{t(LOAD_FAILED)} <button className="ghost small" onClick={() => setCardTick((n) => n + 1)}>{t('Try again')}</button></p>}
          {!cardItem ? <Empty title={t('Choose an item to see every movement')} /> : cardFailed ? null : (
            <div className="table-wrap"><table className="list">
              <thead><tr><th>{t('Date')}</th><th>{t('Movement')}</th><th>{t('Note')}</th><th>{t('By')}</th><th className="num">{t('In')}</th><th className="num">{t('Out')}</th><th className="num">{t('Balance')}</th></tr></thead>
              <tbody>{moves.map((m, i) => (
                <tr key={i} className={m.reason === 'opening' ? 'st-sec' : ''}><td>{m.reason === 'opening' ? from : new Date(m.created_at).toLocaleString(lang === 'en' ? undefined : loc(lang), { dateStyle: 'short', timeStyle: 'short', timeZone: tz })}</td><td>{t(REASON[m.reason] ?? m.reason)}</td>
                  <td className="muted small">{m.note}</td><td className="muted small">{m.by_name}</td>
                  <td className="num good">{m.qty != null && m.qty > 0 ? Number(Number(m.qty).toFixed(3)) : ''}</td><td className="num bad">{m.qty != null && m.qty < 0 ? Number((-m.qty).toFixed(3)) : ''}</td>
                  <td className="num"><b>{Number(Number(m.balance).toFixed(3))}</b></td></tr>))}</tbody>
            </table></div>)}
          {adjust && <Adjust r={adjust} label={name(adjust)} onClose={() => setAdjust(null)} onDone={async () => { setAdjust(null); setCardTick((n) => n + 1); await load() }} />}
        </>
      )}

      {tab === 'count' && (
        <>
          <p className="muted small">{t('Enter what you physically counted. Only the differences are posted, valued at average cost, to stock and to the ledger (inventory adjustments).')}</p>
          <div className="filters">
            <input id="count-q" className="search grow" placeholder={t('Search name, barcode or SKU')} value={q} onChange={(e) => setQ(e.target.value)} />
            <input id="count-note" placeholder={t('Note, e.g. Night count')} value={note} onChange={(e) => setNote(e.target.value)} />
            <button className="primary" disabled={posting || !counted.length} onClick={() => void postCount()}><ClipboardCheck size={16} />{t('Post count')}</button>
          </div>
          {/* something on the shelf that is not in the list yet */}
          <div className="row wrap"><QuickAdd<{ id: string }> kind="item" label preset={{ track_stock: true }} onCreated={() => void load()} />
            {s.has('recipes') && <QuickAdd<{ id: string }> kind="ingredient" label onCreated={() => void load()} />}</div>
          {msg && <p className="success" role="status">{msg}</p>}
          {(err || approval.error) && <p className="error" role="alert">{err || approval.error}</p>}
          <div className="table-wrap"><table className="list">
            <thead><tr><th>{t('Item')}</th><th className="num">{t('System')}</th><th>{t('Counted')}</th><th className="num">{t('Difference')}</th>{canCost && <th className="num">{t('Value')}</th>}</tr></thead>
            <tbody>{shown.map((r) => {
              const c = counts[r.item_id]; const typed = c != null && c.trim() !== ''; const n = typed ? qtyOf(c) : NaN
              const wrong = typed && (!Number.isFinite(n) || n < 0); const diff = typed && !wrong ? n - r.on_hand : null
              return (
                <tr key={r.item_id}><td>{name(r)} <span className="muted small">{t(r.unit)}</span></td><td className="num">{Number(r.on_hand.toFixed(3))}</td>
                  <td><input id={`cnt-${r.item_id}`} className="qty-in" inputMode="decimal" aria-label={t('Counted')} aria-invalid={wrong || undefined} value={c ?? ''} onChange={(e) => setCounts({ ...counts, [r.item_id]: e.target.value })} /></td>
                  <td className={`num ${wrong || (diff != null && diff < 0) ? 'bad' : diff != null && diff > 0 ? 'good' : ''}`}>{wrong ? t('Not a number') : diff == null ? '' : Number(diff.toFixed(3))}</td>
                  {canCost && <td className="num">{diff == null ? '' : num(Math.round(diff * r.cost), d)}</td>}</tr>)
            })}</tbody>
          </table></div>
        </>
      )}
      {tab === 'expiry' && (() => {
        const val = (b: Batch) => Math.round(b.on_hand * b.cost)
        const expired = batches.filter((b) => b.days_left != null && b.days_left < 0), soon = batches.filter((b) => b.days_left != null && b.days_left >= 0 && b.days_left <= 7)
        return (
          <>
            <div className="kpi-row">
              <div className="kpi2"><span className="kpi2-label">{t('Expired')}</span><b className={`kpi2-value ${expired.length ? 'bad' : ''}`}>{expired.length}</b>{canCost && <span className="kpi2-sub">{fmt(expired.reduce((a, b) => a + val(b), 0), tn, lang)}</span>}</div>
              <div className="kpi2"><span className="kpi2-label">{t('Expiring within 7 days')}</span><b className={`kpi2-value ${soon.length ? 'warn' : ''}`}>{soon.length}</b>{canCost && <span className="kpi2-sub">{fmt(soon.reduce((a, b) => a + val(b), 0), tn, lang)}</span>}</div>
              <div className="kpi2"><span className="kpi2-label">{t('Batches in stock')}</span><b className="kpi2-value">{batches.length}</b></div>
            </div>
            <p className="muted small">{t('Sales take stock from the batch that expires first. Write off expired or damaged stock here; it is posted to inventory adjustments.')}</p>
            {batchFailed && <p className="error" role="alert">{t(LOAD_FAILED)} <button className="ghost small" onClick={() => void loadBatches()}>{t('Try again')}</button></p>}
            {batches.length === 0 ? batchFailed ? null : <Empty title={t('No batches yet')} hint={t('Tick “Track batches and expiry dates” on an item, then receive it with a batch number and expiry date.')} /> : (
              <div className="table-wrap"><table className="list">
                <thead><tr><th>{t('Item')}</th><th>{t('Batch')}</th><th>{t('Expiry date')}</th><th className="num">{t('Days left')}</th><th className="num">{t('On hand')}</th>{canCost && <th className="num">{t('Value')}</th>}<th /></tr></thead>
                <tbody>{batches.map((b) => (
                  <tr key={b.id} className={b.days_left != null && b.days_left < 0 ? 'row-bad' : b.days_left != null && b.days_left <= 7 ? 'row-warn' : ''}>
                    <td>{name(b)}</td><td className="mono small">{b.batch_no}</td><td>{b.expiry_date ?? '—'}</td>
                    <td className={`num ${b.days_left != null && b.days_left < 0 ? 'bad' : ''}`}>{b.days_left ?? '—'}</td>
                    <td className="num"><b>{Number(b.on_hand.toFixed(3))}</b> {t(b.unit)}</td>{canCost && <td className="num">{num(val(b), d)}</td>}
                    <td>{s.can('inventory.adjust') && <button className="ghost small" onClick={() => setWriteOff(b)}>{t('Write off')}</button>}</td></tr>))}</tbody>
              </table></div>)}
            {writeOff && <WriteOff b={writeOff} label={name(writeOff)} onClose={() => setWriteOff(null)} onDone={async () => { setWriteOff(null); await loadBatches(); await load() }} />}
          </>
        )
      })()}
      {tab === 'transfers' && <Transfers />}
      {tab === 'production' && <Production />}
      {tab === 'serials' && <Serials />}
      {approval.dialog}
      {confirm.element}
    </div>
  )
}

/** The dialog is the confirmation: the quantity and the reason are checked here, then it is posted to inventory adjustments. */
function WriteOff({ b, label, onClose, onDone }: { b: Batch; label: string; onClose: () => void; onDone: () => void }) {
  const { t } = useT()
  const approval = useApproval()
  const [qty, setQty] = useState(String(b.on_hand))
  const [reason, setReason] = useState(b.days_left != null && b.days_left < 0 ? t('Expired') : t('Damaged'))
  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  async function go() {
    if (busy) return
    const n = qtyOf(qty)
    if (!Number.isFinite(n) || n <= 0 || n > b.on_hand) { setErr(t('Enter a quantity between 0 and {max}', { max: Number(b.on_hand.toFixed(3)) })); return }
    if (!reason.trim()) { setErr(t('A reason is required')); return }
    setErr(null); setBusy(true)
    const r = await approval.run(() => rpc('write_off_batch', { p_batch: b.id, p_qty: n, p_reason: reason.trim() }).then(() => true))
    setBusy(false)
    if (r) onDone()
  }
  return (
    <Modal title={`${t('Write off')} · ${label} · ${b.batch_no}`} onClose={onClose}>
      <form className="stack" onSubmit={(e) => { e.preventDefault(); void go() }}>
        <label className="field"><span>{t('Quantity')} ({t(b.unit)})</span><input id="wo-qty" inputMode="decimal" value={qty} onChange={(e) => setQty(e.target.value)} /></label>
        <label className="field"><span>{t('Reason')}</span><input id="wo-reason" value={reason} onChange={(e) => setReason(e.target.value)} /></label>
        <p className="muted small">{t('This takes the stock out for good and posts its value to inventory adjustments.')}</p>
        {(err || approval.error) && <p className="error" role="alert">{err || approval.error}</p>}
        <div className="row end"><button type="button" className="ghost" onClick={onClose}>{t('Cancel')}</button><button className="danger" disabled={busy}>{t('Write off')}</button></div>
      </form>
      {approval.dialog}
    </Modal>
  )
}

/** Correct the stock of one item by a difference (+ found, − lost or damaged), with a reason; posted to inventory adjustments. */
function Adjust({ r, label, onClose, onDone }: { r: Row; label: string; onClose: () => void; onDone: () => void }) {
  const { t } = useT()
  const s = useSession()
  const approval = useApproval()
  const [qty, setQty] = useState('')
  const [reason, setReason] = useState('')
  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  // a leading minus (also the typographic one) takes stock out
  const typed = qty.trim().replace(/^[−–]/, '-')
  const n = typed.startsWith('-') ? -qtyOf(typed.slice(1)) : qtyOf(typed.replace(/^\+/, ''))
  const after = Number.isFinite(n) ? r.on_hand + n : null
  async function go() {
    if (busy || !s.branch) return
    if (!Number.isFinite(n) || n === 0) { setErr(t('Enter the difference, for example 2 or -1.5')); return }
    if (!reason.trim()) { setErr(t('A reason is required')); return }
    setErr(null); setBusy(true)
    const ok = await approval.run(() => rpc('adjust_stock', { p_branch: s.branch!.id, p_item: r.item_id, p_qty: n, p_note: reason.trim() }).then(() => true))
    setBusy(false)
    if (ok) onDone()
  }
  return (
    <Modal title={`${t('Adjust stock')} · ${label}`} onClose={onClose}>
      <form className="stack" onSubmit={(e) => { e.preventDefault(); void go() }}>
        <p className="muted">{t('On hand')}: <b>{Number(r.on_hand.toFixed(3))}</b> {t(r.unit)}{after != null && n !== 0 && <> → <b className={after < 0 ? 'bad' : ''}>{Number(after.toFixed(3))}</b></>}</p>
        <label className="field"><span>{t('Difference (+ adds, − takes out)')}</span><input id="adj-qty" inputMode="text" autoFocus value={qty} onChange={(e) => setQty(e.target.value)} placeholder="-1" /></label>
        <label className="field"><span>{t('Reason')}</span><input id="adj-reason" value={reason} onChange={(e) => setReason(e.target.value)} placeholder={t('e.g. Damaged, found on the shelf')} /></label>
        <p className="muted small">{t('The difference is posted to stock and to inventory adjustments at average cost. It cannot be deleted; correct a mistake with the opposite adjustment.')}</p>
        {(err || approval.error) && <p className="error" role="alert">{err || approval.error}</p>}
        <div className="row end"><button type="button" className="ghost" onClick={onClose}>{t('Cancel')}</button><button id="adj-save" className="primary" disabled={busy}>{t('Adjust stock')}</button></div>
      </form>
      {approval.dialog}
    </Modal>
  )
}
