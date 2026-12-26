import { useCallback, useEffect, useMemo, useState } from 'react'
import { useConfirm } from '../components/Confirm'
import { QuickAdd } from '../components/QuickAdd'
import { Statement } from '../components/Statement'
import { Empty, Modal, useApproval } from '../components/ui'
import { dateLocale, useName, useT } from '../lib/i18n'
import { fmt, num, toMinor } from '../lib/money'
import { useSession } from '../lib/session'
import { fetchAll, parseError, rpc, supabase } from '../lib/supabase'
import { taxLabel } from '../lib/tax'
import { today } from '../lib/tz'
import type { Item, PurchaseOrder, Supplier } from '../lib/types'

const STATUS: Record<string, string> = { draft: 'Draft', approved: 'Approved', partially_received: 'Partially received', received: 'Received', cancelled: 'Cancelled' }
const PO_SELECT = '*, suppliers(name), purchase_order_lines(*)'

/** A plain message for a failed save or load (translated by the caller). */
const keyOf = (e: unknown) => { const p = parseError(e); return p.kind === 'message' ? p.message : 'Not allowed' }
/** "12,5" and "12.5" both mean twelve and a half; anything else that is not a number is NaN. */
const qtyOf = (v: string) => Number(v.trim().replace(',', '.'))

/** Purchasing officer creates → manager approves (never the creator) → storekeeper receives. */
export default function Purchasing() {
  const { t } = useT()
  const s = useSession()
  const [tab, setTab] = useState<'orders' | 'requests' | 'returns' | 'suppliers'>('orders')
  return (
    <div className="page">
      <h1>{t('Purchasing')}</h1>
      <div className="tabs">
        <button className={tab === 'requests' ? 'on' : ''} onClick={() => setTab('requests')}>{t('Purchase requests')}</button>
        <button className={tab === 'orders' ? 'on' : ''} onClick={() => setTab('orders')}>{t('Purchase orders')}</button>
        {s.can('inventory.adjust') && <button className={tab === 'returns' ? 'on' : ''} onClick={() => setTab('returns')}>{t('Returns to suppliers')}</button>}
        {(s.can('suppliers.manage') || s.can('purchase.create')) && <button className={tab === 'suppliers' ? 'on' : ''} onClick={() => setTab('suppliers')}>{t('Suppliers')}</button>}
      </div>
      {tab === 'orders' ? <Orders /> : tab === 'requests' ? <Requests /> : tab === 'returns' ? <Returns /> : <Suppliers />}
    </div>
  )
}

function Orders() {
  const { t, lang } = useT()
  const s = useSession()
  const tn = s.tenant!
  const [rows, setRows] = useState<PurchaseOrder[]>([])
  const [status, setStatus] = useState<string>('open')
  const [open, setOpen] = useState<PurchaseOrder | null>(null)
  const [editing, setEditing] = useState<PurchaseOrder | 'new' | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const load = useCallback(async () => {
    let q = supabase.from('purchase_orders').select(PO_SELECT).eq('tenant_id', tn.id).order('created_at', { ascending: false }).limit(300)
    if (status === 'open') q = q.in('status', ['draft', 'approved', 'partially_received'])
    else if (status) q = q.eq('status', status)
    const { data, error } = await q
    if (error) { setErr(t(keyOf(error))); return }
    setErr(null); setRows((data ?? []) as PurchaseOrder[])
  }, [tn.id, status, t])
  useEffect(() => { void load() }, [load])
  async function refresh(id: string) {
    await load()
    const { data, error } = await supabase.from('purchase_orders').select(PO_SELECT).eq('id', id).single()
    if (error) setErr(t(keyOf(error))); else setOpen(data as PurchaseOrder)
  }

  return (
    <section className="stack">
      <div className="row between wrap">
        <div className="seg">{[['open', 'Open'], ['draft', 'Draft'], ['approved', 'Approved'], ['received', 'Received'], ['', 'All']].map(([k, l]) => (
          <button key={k} className={status === k ? 'on' : ''} onClick={() => setStatus(k)}>{t(l)}</button>))}</div>
        {s.can('purchase.create') && <button className="primary" onClick={() => setEditing('new')}>{t('New purchase order')}</button>}
      </div>
      {err && <p className="error" role="alert">{err}</p>}
      {rows.length === 0 ? <Empty title={t('No purchase orders')} hint={s.can('purchase.create') ? t('Create one to order stock from a supplier.') : undefined} /> : (
        <div className="table-wrap"><table className="list">
          <thead><tr><th>{t('Number')}</th><th>{t('Supplier')}</th><th>{t('Date')}</th><th>{t('Status')}</th><th className="num">{t('Total')}</th><th className="num">{t('Received')}</th></tr></thead>
          <tbody>{rows.map((r) => {
            const ordered = (r.purchase_order_lines ?? []).reduce((a, l) => a + Number(l.qty), 0)
            const got = (r.purchase_order_lines ?? []).reduce((a, l) => a + Number(l.received_qty), 0)
            return (
              <tr key={r.id} tabIndex={0} onClick={() => setOpen(r)} onKeyDown={(e) => { if (e.key === 'Enter') setOpen(r) }}>
                <td className="mono">{r.number}</td><td>{r.suppliers?.name}</td><td>{new Date(r.created_at).toLocaleDateString(dateLocale())}</td>
                <td><span className={`pill po-${r.status}`}>{t(STATUS[r.status])}</span></td>
                <td className="num">{fmt(r.total, tn, lang)}</td><td className="num">{ordered ? `${Math.round((got / ordered) * 100)}%` : '—'}</td>
              </tr>)
          })}</tbody>
        </table></div>
      )}
      {editing && <PoForm po={editing === 'new' ? null : editing} onClose={() => setEditing(null)} onSaved={async () => { setEditing(null); await load() }} />}
      {open && <PoDetail po={open} onClose={() => setOpen(null)} onEdit={() => { setEditing(open); setOpen(null) }} onChanged={() => refresh(open.id)} />}
    </section>
  )
}

/** Stock items and active suppliers for the pickers, with a way to put a record added in place straight into the list. */
function useCatalog() {
  const { t } = useT()
  const s = useSession()
  const tid = s.tenant!.id
  const [items, setItems] = useState<Item[]>([])
  const [suppliers, setSuppliers] = useState<Supplier[]>([])
  const [ready, setReady] = useState(false)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    void Promise.all([
      fetchAll<Item>((a, b) => supabase.from('items').select('*').eq('tenant_id', tid).eq('track_stock', true).order('name').order('id').range(a, b)).then((data) => ({ data, error: null }), (error: unknown) => ({ data: null, error })),
      supabase.from('suppliers').select('*').eq('tenant_id', tid).eq('is_active', true).order('name'),
    ]).then(([i, sup]) => {
      if (!live) return
      setItems(i.data ?? []); setSuppliers((sup.data ?? []) as Supplier[])
      const bad = i.error ?? sup.error
      setError(bad ? t(keyOf(bad)) : null); setReady(true)
    })
    return () => { live = false }
  }, [tid, t])
  const byName = <T extends { name: string }>(list: T[]) => [...list].sort((a, b) => a.name.localeCompare(b.name))
  return {
    items, suppliers, ready, error,
    addItem: (row: Item) => setItems((cur) => byName([...cur.filter((x) => x.id !== row.id), row])),
    addSupplier: (row: Supplier) => setSuppliers((cur) => byName([...cur.filter((x) => x.id !== row.id), row])),
    // kitchens buy ingredients; shops buy what they sell
    addKind: (s.has('recipes') ? 'ingredient' : 'item') as 'ingredient' | 'item',
  }
}

function PoForm({ po, onClose, onSaved }: { po: PurchaseOrder | null; onClose: () => void; onSaved: () => void }) {
  const { t, lang } = useT()
  const nameOf = useName()
  const s = useSession()
  const tn = s.tenant!
  const d = tn.currency_decimals
  const { items, suppliers, ready, error: loadErr, addItem, addSupplier, addKind } = useCatalog()
  const [supplier, setSupplier] = useState(po?.supplier_id ?? '')
  const [note, setNote] = useState(po?.note ?? '')
  const [lines, setLines] = useState<{ item_id: string; qty: string; cost: string }[]>(
    po?.purchase_order_lines?.map((l) => ({ item_id: l.item_id, qty: String(Number(l.qty)), cost: num(l.unit_cost, d) })) ?? [{ item_id: '', qty: '', cost: '' }])
  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const lineTotal = (l: (typeof lines)[number]) => Math.round((qtyOf(l.qty) || 0) * (toMinor(l.cost || '0', d) || 0))
  const total = lines.reduce((a, l) => a + lineTotal(l), 0)
  // the only supplier there is needs no choosing
  useEffect(() => { if (!supplier && suppliers.length === 1) setSupplier(suppliers[0].id) }, [suppliers, supplier])

  async function save(e: React.FormEvent) {
    e.preventDefault()
    if (busy) return
    setErr(null)
    if (!supplier) { setErr(t('Choose a supplier')); return }
    const out: { item_id: string; qty: number; unit_cost: number }[] = []
    for (const l of lines) {
      if (!l.item_id && !l.qty.trim() && !l.cost.trim()) continue
      if (!l.item_id) { setErr(t('Choose an item on every line')); return }
      const q = qtyOf(l.qty), c = toMinor(l.cost.trim() || '0', d)
      if (!(q > 0)) { setErr(t('Enter a quantity above zero')); return }
      if (!Number.isFinite(c) || c < 0) { setErr(t('Enter a valid amount')); return }
      out.push({ item_id: l.item_id, qty: q, unit_cost: c })
    }
    if (!out.length) { setErr(t('Add at least one item')); return }
    setBusy(true)
    try {
      await rpc('save_po', { p: { id: po?.id ?? null, tenant_id: tn.id, branch_id: s.branch!.id, supplier_id: supplier, note, lines: out } })
      onSaved()
    } catch (x) { setErr(t(keyOf(x))); setBusy(false) }
  }
  const set = (i: number, patch: Partial<(typeof lines)[number]>) => setLines((cur) => cur.map((l, j) => (j === i ? { ...l, ...patch } : l)))
  const pick = (i: number, id: string, it?: Item) => { const x = it ?? items.find((y) => y.id === id); set(i, { item_id: id, cost: lines[i].cost || (x ? num(x.cost, d) : '') }) }
  return (
    <Modal title={po ? `${t('Edit')} ${po.number}` : t('New purchase order')} onClose={onClose} wide>
      <form className="stack" onSubmit={save}>
        {loadErr && <p className="error" role="alert">{loadErr}</p>}
        {ready && suppliers.length === 0 && <p className="amber-note">{s.can('suppliers.manage') ? t('No suppliers yet. Add the first one with the + button.') : t('Add a supplier first (Suppliers tab).')}</p>}
        <div className="grid2">
          <div className="field"><span><label htmlFor="po-supplier">{t('Supplier')}</label></span>
            <div className="with-add">
              <select id="po-supplier" required value={supplier} onChange={(e) => setSupplier(e.target.value)}>
                <option value="">{t('Choose a supplier')}</option>
                {suppliers.map((x) => <option key={x.id} value={x.id}>{nameOf(x)}</option>)}
                {po && supplier === po.supplier_id && !suppliers.some((x) => x.id === supplier) && <option value={supplier}>{po.suppliers?.name ?? '…'}</option>}
              </select>
              <QuickAdd<Supplier> kind="supplier" onCreated={(row) => { addSupplier(row); setSupplier(row.id) }} />
            </div></div>
          <label className="field"><span>{t('Note')}</span><input id="po-note" value={note} onChange={(e) => setNote(e.target.value)} /></label>
        </div>
        <div className="table-wrap"><table className="list">
          <thead><tr><th>{t('Item')}</th><th className="num">{t('Qty')}</th><th className="num">{t('Unit cost')}</th><th className="num">{t('Total')}</th><th /></tr></thead>
          <tbody>{lines.map((l, i) => (
            <tr key={i}>
              {/* keep room for the item name on a phone; the table scrolls sideways instead */}
              <td><div className="with-add" style={{ minInlineSize: 190 }}>
                <select id={`po-item-${i}`} aria-label={t('Item')} value={l.item_id} onChange={(e) => pick(i, e.target.value)}>
                  <option value="">—</option>{items.map((x) => <option key={x.id} value={x.id}>{nameOf(x)}</option>)}</select>
                <QuickAdd<Item> kind={addKind} onCreated={(row) => { addItem(row); pick(i, row.id, row) }} />
              </div></td>
              <td><input id={`po-qty-${i}`} className="qty-in" aria-label={t('Qty')} inputMode="decimal" value={l.qty} onChange={(e) => set(i, { qty: e.target.value })} /></td>
              <td><input id={`po-cost-${i}`} className="qty-in" aria-label={t('Unit cost')} inputMode="decimal" value={l.cost} onChange={(e) => set(i, { cost: e.target.value })} /></td>
              <td className="num">{num(lineTotal(l), d)}</td>
              <td><button type="button" className="icon" aria-label={t('Remove')} onClick={() => setLines(lines.filter((_, j) => j !== i))}>✕</button></td>
            </tr>))}</tbody>
        </table></div>
        <div className="row between"><button type="button" onClick={() => setLines([...lines, { item_id: '', qty: '', cost: '' }])}>{t('Add line')}</button>
          <b>{t('Total')}: {fmt(total, tn, lang)}</b></div>
        {err && <p className="error" role="alert">{err}</p>}
        <div className="row end"><button type="button" className="ghost" onClick={onClose}>{t('Cancel')}</button><button className="primary" disabled={!supplier || busy}>{t('Save draft')}</button></div>
      </form>
    </Modal>
  )
}

function PoDetail({ po, onClose, onEdit, onChanged }: { po: PurchaseOrder; onClose: () => void; onEdit: () => void; onChanged: () => Promise<void> }) {
  const { t, lang } = useT()
  const nameOf = useName()
  const s = useSession()
  const tn = s.tenant!
  const d = tn.currency_decimals
  const tax = taxLabel(tn)
  const { items } = useCatalog()
  const approval = useApproval()
  const confirm = useConfirm()
  const [mode, setMode] = useState<null | 'receive' | 'cancel' | 'bill'>(null)
  const [busy, setBusy] = useState(false)
  const [serials, setSerials] = useState<Record<string, string>>({})
  const [bill, setBill] = useState<{ no: string; date: string; vat: string; lines: Record<string, { qty: string; cost: string }> }>({ no: '', date: today(), vat: '', lines: {} })
  const [billMsg, setBillMsg] = useState<string | null>(null)
  const [qty, setQty] = useState<Record<string, string>>({})
  const [batch, setBatch] = useState<Record<string, { batch_no: string; expiry: string }>>({})
  const [ref, setRef] = useState('')
  const [reason, setReason] = useState('')
  const [people, setPeople] = useState<Record<string, string>>({})
  useEffect(() => {
    void supabase.from('memberships').select('user_id, display_name').eq('tenant_id', tn.id).then(({ data }) => {
      const m: Record<string, string> = {}; for (const x of data ?? []) m[x.user_id] = x.display_name; setPeople(m)
    })
  }, [tn.id])
  const itemName = useMemo(() => { const m = new Map(items.map((i) => [i.id, i])); return (id: string) => nameOf(m.get(id)) || '…' }, [items, nameOf])
  const polines = po.purchase_order_lines ?? []
  /** one action at a time: a second tap while the first is still saving does nothing */
  async function once<T>(fn: () => Promise<T>): Promise<T | null> { if (busy) return null; setBusy(true); try { return await fn() } finally { setBusy(false) } }

  async function approve() { const r = await once(() => approval.run((pin) => rpc('approve_po', { p_po: po.id, p_pin: pin ?? null }))); if (r) await onChanged() }
  async function cancel() {
    if (!reason.trim()) return
    if (!(await confirm({ title: t('Cancel order {n}?', { n: po.number }), body: t('A cancelled order cannot be reopened. Create a new one if you still need the goods.'), confirmLabel: t('Cancel order'), danger: true }))) return
    const r = await once(() => approval.run(() => rpc('cancel_po', { p_po: po.id, p_reason: reason.trim() }).then(() => true)))
    if (r) { setMode(null); await onChanged() }
  }
  async function receive() {
    const lines: { line_id: string; qty: number; serials?: string[] }[] = []
    for (const l of polines) {
      const raw = (qty[l.id] ?? '').trim()
      if (!raw) continue
      const q = qtyOf(raw)
      if (!Number.isFinite(q) || q < 0) { approval.setError(t('Enter a valid quantity')); return }
      if (q === 0) continue
      lines.push({ line_id: l.id, qty: q, serials: serials[l.id] ? serials[l.id].split(/[\s,;]+/).map((x) => x.trim()).filter(Boolean) : undefined })
    }
    if (!lines.length) { approval.setError(t('Enter at least one received quantity')); return }
    // items with expiry tracking: batch number and expiry date per received line (keyed by item)
    const got = new Set(lines.map((x) => x.line_id))
    const batches = Object.fromEntries(polines.filter((l) => batch[l.id]?.batch_no && got.has(l.id)).map((l) => [l.item_id, { batch_no: batch[l.id].batch_no, expiry: batch[l.id].expiry || null }]))
    const r = await once(() => approval.run(() => rpc(s.has('batches') ? 'receive_po_batches' : 'receive_po', { p: { po_id: po.id, supplier_ref: ref, lines, ...(s.has('batches') ? { batches } : {}) } })))
    if (r) { setMode(null); setQty({}); await onChanged() }
  }
  function startBill() {
    setBill({ no: '', date: today(), vat: '', lines: Object.fromEntries(polines
      .map((l) => [l.id, { qty: String(Math.max(Number(l.received_qty) - Number(l.billed_qty ?? 0), 0)), cost: num(l.unit_cost, d) }])) })
    setBillMsg(null); approval.setError(null); setMode('bill')
  }
  async function saveBill() {
    const vat = bill.vat.trim() ? toMinor(bill.vat, d) : 0
    if (!Number.isFinite(vat) || vat < 0) { approval.setError(t('Enter a valid amount')); return }
    const lines: { po_line_id: string; qty: number; unit_cost: number }[] = []
    for (const [po_line_id, v] of Object.entries(bill.lines)) {
      const q = qtyOf(v.qty ?? '')
      if (!Number.isFinite(q) || q < 0) { approval.setError(t('Enter a valid quantity')); return }
      if (q === 0) continue
      const c = toMinor(v.cost ?? '', d)
      if (!Number.isFinite(c) || c < 0) { approval.setError(t('Enter a valid amount')); return }
      lines.push({ po_line_id, qty: q, unit_cost: c })
    }
    if (!lines.length) { approval.setError(t('Enter at least one billed quantity')); return }
    const r = await once(() => approval.run((pin) => rpc<{ number: string; match_status: string; variance: number }>('record_supplier_invoice', { p: { po_id: po.id, supplier_no: bill.no.trim(), invoice_date: bill.date,
      vat, approver_pin: pin ?? null, lines } })))
    if (r) { setMode(null); setBillMsg(r.match_status === 'matched' ? t('Bill {n} matches the order and the receipt.', { n: r.number }) : t('Bill {n} recorded with a price difference of {v} (approved).', { n: r.number, v: fmt(r.variance, tn, lang) })); await onChanged() }
  }
  const remainingAll = () => setQty(Object.fromEntries(polines.map((l) => [l.id, String(Number(l.qty) - Number(l.received_qty))])))
  const show = (m: 'receive' | 'cancel') => { approval.setError(null); setMode(m) }

  return (
    <Modal title={`${t('Purchase order')} ${po.number}`} onClose={onClose} wide>
      <div className="stack">
        <div className="row between wrap">
          <span className={`pill po-${po.status}`}>{t(STATUS[po.status])}</span>
          <span className="muted small">{po.suppliers?.name} · {t('Created by')} {people[po.created_by] ?? '…'}{po.approved_by ? ` · ${t('Approved by')} ${people[po.approved_by] ?? '…'}` : ''}</span>
        </div>
        {po.note && <p className="muted">{po.note}</p>}
        {po.cancelled_reason && <p className="error">{t('Cancelled')}: {po.cancelled_reason}</p>}
        <div className="table-wrap"><table className="list">
          <thead><tr><th>{t('Item')}</th><th className="num">{t('Ordered')}</th><th className="num">{t('Received')}</th><th className="num">{t('Billed')}</th><th className="num">{t('Unit cost')}</th><th className="num">{t('Total')}</th>{mode === 'receive' && <th>{t('Receive now')}</th>}{mode === 'receive' && items.some((i) => i.track_serial) && <th>{t('Serial numbers')}</th>}{mode === 'bill' && <><th>{t('Billed qty')}</th><th>{t('Billed price')}</th></>}{mode === 'receive' && s.has('batches') && <th>{t('Batch / expiry')}</th>}</tr></thead>
          <tbody>{polines.map((l) => (
            <tr key={l.id}><td>{itemName(l.item_id)}</td><td className="num">{Number(l.qty)}</td><td className="num">{Number(l.received_qty)}</td><td className="num">{Number(l.billed_qty ?? 0)}</td>
              <td className="num">{num(l.unit_cost, d)}</td><td className="num">{num(Math.round(Number(l.qty) * l.unit_cost), d)}</td>
              {mode === 'receive' && <td><input id={`rcv-${l.id}`} className="qty-in" aria-label={t('Receive now')} inputMode="decimal" value={qty[l.id] ?? ''} placeholder={String(Number(l.qty) - Number(l.received_qty))} onChange={(e) => setQty({ ...qty, [l.id]: e.target.value })} /></td>}
              {mode === 'receive' && items.some((i) => i.track_serial) && <td>{items.find((i) => i.id === l.item_id)?.track_serial
                ? <textarea id={`rcv-serials-${l.id}`} rows={2} aria-label={t('Serial numbers')} placeholder={t('Scan one per line')} value={serials[l.id] ?? ''} onChange={(e) => setSerials({ ...serials, [l.id]: e.target.value })} /> : '—'}</td>}
              {mode === 'bill' && <><td><input id={`bill-qty-${l.id}`} className="qty-in" aria-label={t('Billed qty')} inputMode="decimal" value={bill.lines[l.id]?.qty ?? ''} onChange={(e) => setBill({ ...bill, lines: { ...bill.lines, [l.id]: { ...bill.lines[l.id], qty: e.target.value } } })} /></td>
                <td><input id={`bill-cost-${l.id}`} className="qty-in" aria-label={t('Billed price')} inputMode="decimal" value={bill.lines[l.id]?.cost ?? ''} onChange={(e) => setBill({ ...bill, lines: { ...bill.lines, [l.id]: { ...bill.lines[l.id], cost: e.target.value } } })} /></td></>}
              {mode === 'receive' && s.has('batches') && <td>{items.find((i) => i.id === l.item_id)?.track_expiry ? <div className="row">
                <input id={`rcv-batch-${l.id}`} className="batch-in" aria-label={t('Batch')} placeholder={t('Batch')} value={batch[l.id]?.batch_no ?? ''} onChange={(e) => setBatch({ ...batch, [l.id]: { batch_no: e.target.value, expiry: batch[l.id]?.expiry ?? '' } })} />
                <input id={`rcv-exp-${l.id}`} type="date" aria-label={t('Expiry date')} value={batch[l.id]?.expiry ?? ''} onChange={(e) => setBatch({ ...batch, [l.id]: { batch_no: batch[l.id]?.batch_no ?? '', expiry: e.target.value } })} /></div> : '—'}</td>}
            </tr>))}</tbody>
        </table></div>
        <div className="row end"><b>{t('Total')}: {fmt(po.total, tn, lang)}</b></div>

        {mode === 'receive' && (
          <div className="card stack">
            <div className="row between"><h2>{t('Receive goods')}</h2><button className="ghost small" onClick={remainingAll}>{t('Receive everything outstanding')}</button></div>
            <label className="field"><span>{t('Supplier delivery / invoice number')}</span><input id="rcv-ref" value={ref} onChange={(e) => setRef(e.target.value)} /></label>
            <p className="muted small">{t('Stock and average cost update immediately; the amount owed to the supplier is posted to accounts payable.')}</p>
            <button className="primary" disabled={busy} onClick={() => void receive()}>{t('Confirm receipt')}</button>
          </div>
        )}
        {mode === 'bill' && (
          <div className="card stack">
            <h2>{t('Supplier invoice')}</h2>
            <div className="grid2">
              <label className="field"><span>{t('Supplier invoice number')}</span><input id="bill-no" value={bill.no} onChange={(e) => setBill({ ...bill, no: e.target.value })} /></label>
              <label className="field"><span>{t('Invoice date')}</span><input id="bill-date" type="date" value={bill.date} onChange={(e) => setBill({ ...bill, date: e.target.value })} /></label>
              <label className="field"><span>{t('{tax} on the bill', { tax })}</span><input id="bill-vat" inputMode="decimal" value={bill.vat} onChange={(e) => setBill({ ...bill, vat: e.target.value })} placeholder="0" /></label>
            </div>
            <p className="muted small">{t("Three-way match: each line is checked against the order price and the quantity received. A difference needs a manager's approval and goes to purchase price variance.")}</p>
            <button className="primary" disabled={!bill.no.trim() || busy} onClick={() => void saveBill()}>{t('Record supplier invoice')}</button>
          </div>
        )}
        {billMsg && <p className="success" role="status">{billMsg}</p>}
        {mode === 'cancel' && (
          <div className="card stack">
            <label className="field"><span>{t('Reason (required)')}</span><input id="po-cancel-reason" value={reason} onChange={(e) => setReason(e.target.value)} /></label>
            <div className="row end"><button className="ghost" onClick={() => setMode(null)}>{t('Keep the order')}</button>
              <button className="danger" disabled={!reason.trim() || busy} onClick={() => void cancel()}>{t('Cancel order')}</button></div>
          </div>
        )}
        {approval.error && <p className="error" role="alert">{approval.error}</p>}
        <div className="row end wrap">
          {po.status === 'draft' && s.can('purchase.create') && (s.role === 'owner' || po.created_by === s.member?.user_id) && <button onClick={onEdit}>{t('Edit')}</button>}
          {mode !== 'cancel' && (po.status === 'draft' || po.status === 'approved') && (s.can('purchase.create') || s.can('purchase.approve')) && <button className="danger" onClick={() => show('cancel')}>{t('Cancel order')}</button>}
          {/* approvers approve directly; the person who prepared the order asks another manager for their PIN */}
          {po.status === 'draft' && (s.can('purchase.approve') || s.can('purchase.create')) && <button className="primary" disabled={busy} onClick={() => void approve()}>{t('Approve')}</button>}
          {(po.status === 'approved' || po.status === 'partially_received') && s.can('inventory.receive') && <button className="primary" onClick={() => show('receive')}>{t('Receive goods')}</button>}
          {(po.status === 'partially_received' || po.status === 'received') && (s.can('payables.pay') || s.can('purchase.create')) && polines.some((l) => Number(l.received_qty) > Number(l.billed_qty ?? 0)) &&
            <button onClick={startBill}>{t('Record supplier invoice')}</button>}
        </div>
        {po.status === 'draft' && <p className="muted small">{t('The person who created an order cannot approve it. Another manager approves with their PIN.')}</p>}
      </div>
      {approval.dialog}
      {confirm.element}
    </Modal>
  )
}

interface SupForm { id?: string; name: string; name_ar: string; phone: string; email: string; tax_number: string; terms: string; is_active: boolean }
const NEW_SUPPLIER: SupForm = { name: '', name_ar: '', phone: '', email: '', tax_number: '', terms: '30', is_active: true }

function Suppliers() {
  const { t } = useT()
  const nameOf = useName()
  const s = useSession()
  const tn = s.tenant!
  const confirm = useConfirm()
  const [rows, setRows] = useState<Supplier[]>([])
  const [edit, setEdit] = useState<SupForm | null>(null)
  const [stmt, setStmt] = useState<Supplier | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [listErr, setListErr] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const load = useCallback(async () => {
    const { data, error } = await supabase.from('suppliers').select('*').eq('tenant_id', tn.id).order('name')
    if (error) { setListErr(t(keyOf(error))); return }
    setRows((data ?? []) as Supplier[])
  }, [tn.id, t])
  useEffect(() => { void load() }, [load])
  const canEdit = s.can('suppliers.manage')
  const start = (r?: Supplier) => {
    setErr(null)
    setEdit(r ? { id: r.id, name: r.name, name_ar: r.name_ar ?? '', phone: r.phone ?? '', email: r.email ?? '', tax_number: r.tax_number ?? '', terms: String(r.payment_terms_days ?? 30), is_active: r.is_active } : NEW_SUPPLIER)
  }
  async function save(e: React.FormEvent) {
    e.preventDefault()
    if (!edit || busy) return
    const terms = edit.terms.trim() === '' ? 0 : Number(edit.terms)
    if (!edit.name.trim()) { setErr(t('Fill in the required fields')); return }
    if (!Number.isInteger(terms) || terms < 0 || terms > 3650) { setErr(t('Enter the payment terms as a number of days')); return }
    const row = { tenant_id: tn.id, name: edit.name.trim(), name_ar: edit.name_ar.trim() || null, phone: edit.phone.trim() || null, email: edit.email.trim() || null,
      tax_number: edit.tax_number.trim() || null, payment_terms_days: terms, is_active: edit.is_active }
    setBusy(true); setErr(null)
    const r = edit.id ? await supabase.from('suppliers').update(row).eq('id', edit.id) : await supabase.from('suppliers').insert(row)
    setBusy(false)
    if (r.error) setErr(t(keyOf(r.error))); else { setEdit(null); await load() }
  }
  async function toggle(r: Supplier) {
    if (r.is_active && !(await confirm({ title: t('Deactivate {name}?', { name: nameOf(r) }), body: t('It will no longer be offered on new orders and expenses. Its history and balance stay.'), confirmLabel: t('Deactivate'), danger: true }))) return
    setListErr(null)
    const { error } = await supabase.from('suppliers').update({ is_active: !r.is_active }).eq('id', r.id)
    if (error) setListErr(t(keyOf(error))); else await load()
  }
  return (
    <section className="stack">
      {canEdit && <div className="row end"><button className="primary" onClick={() => start()}>{t('Add supplier')}</button></div>}
      {listErr && <p className="error" role="alert">{listErr}</p>}
      {rows.length === 0 ? <Empty title={t('No suppliers yet.')} /> : (
        <div className="table-wrap"><table className="list">
          <thead><tr><th>{t('Name')}</th><th>{t('Phone')}</th><th>{t('Email')}</th><th>{t('Tax number')}</th><th className="num">{t('Payment terms (days)')}</th><th /></tr></thead>
          <tbody>{rows.map((r) => (
            <tr key={r.id} className={r.is_active ? '' : 'dim'}><td>{nameOf(r)}{!r.is_active && <> <span className="pill">{t('Inactive')}</span></>}</td><td className="mono">{r.phone}</td><td>{r.email}</td><td>{r.tax_number}</td><td className="num">{r.payment_terms_days}</td>
              <td className="row">{(s.can('payables.pay') || canEdit || s.can('finance.view')) && <button className="ghost small" onClick={() => setStmt(r)}>{t('Statement')}</button>}
                {canEdit && <button className="ghost small" onClick={() => start(r)}>{t('Edit')}</button>}
                {canEdit && <button className="ghost small" onClick={() => void toggle(r)}>{r.is_active ? t('Deactivate') : t('Reactivate')}</button>}</td></tr>))}</tbody>
        </table></div>)}
      {stmt && <Modal title={`${t('Statement')} · ${nameOf(stmt)}`} onClose={() => setStmt(null)} wide><Statement kind="ap" partyId={stmt.id} partyName={nameOf(stmt)} /></Modal>}
      {edit && (
        <Modal title={edit.id ? t('Edit supplier') : t('Add supplier')} onClose={() => setEdit(null)}>
          <form className="stack" onSubmit={save}>
            <label className="field"><span>{t('Name')}</span><input id="sup-name" required value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} /></label>
            <label className="field"><span>{t('Name (Arabic)')}</span><input id="sup-name-ar" dir="rtl" value={edit.name_ar} onChange={(e) => setEdit({ ...edit, name_ar: e.target.value })} /></label>
            <label className="field"><span>{t('Phone')}</span><input id="sup-phone" type="tel" value={edit.phone} onChange={(e) => setEdit({ ...edit, phone: e.target.value })} /></label>
            <label className="field"><span>{t('Email')}</span><input id="sup-email" type="email" value={edit.email} onChange={(e) => setEdit({ ...edit, email: e.target.value })} /></label>
            <label className="field"><span>{t('Tax number')}</span><input id="sup-tax" value={edit.tax_number} onChange={(e) => setEdit({ ...edit, tax_number: e.target.value })} /></label>
            <label className="field"><span>{t('Payment terms (days)')}</span><input id="sup-terms" inputMode="numeric" value={edit.terms} onChange={(e) => setEdit({ ...edit, terms: e.target.value.replace(/\D/g, '') })} /></label>
            <label className="check"><input id="sup-active" type="checkbox" checked={edit.is_active} onChange={(e) => setEdit({ ...edit, is_active: e.target.checked })} />{t('Active')}</label>
            {err && <p className="error" role="alert">{err}</p>}
            <div className="row end"><button type="button" className="ghost" onClick={() => setEdit(null)}>{t('Cancel')}</button><button className="primary" disabled={busy}>{t('Save')}</button></div>
          </form>
        </Modal>)}
      {confirm.element}
    </section>
  )
}

/** Staff ask for stock; a buyer approves it and marks it ordered once the purchase order is out. */
function Requests() {
  const { t } = useT()
  const nameOf = useName()
  const s = useSession()
  const tn = s.tenant!
  const { items, error: loadErr, addItem, addKind } = useCatalog()
  const approval = useApproval()
  const confirm = useConfirm()
  const [rows, setRows] = useState<{ id: string; number: string; lines: { item_id: string; qty: number }[]; note: string | null; status: string; created_at: string }[]>([])
  const [lines, setLines] = useState<{ item_id: string; qty: string }[]>([{ item_id: '', qty: '' }])
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [listErr, setListErr] = useState<string | null>(null)
  const load = useCallback(async () => {
    const { data, error } = await supabase.from('purchase_requests').select('*').eq('tenant_id', tn.id).order('created_at', { ascending: false }).limit(200)
    if (error) { setListErr(t(keyOf(error))); return }
    setListErr(null); setRows(data ?? [])
  }, [tn.id, t])
  useEffect(() => { void load() }, [load])
  const set = (i: number, patch: Partial<(typeof lines)[number]>) => setLines((cur) => cur.map((x, j) => (j === i ? { ...x, ...patch } : x)))
  async function save() {
    if (busy) return
    const out: { item_id: string; qty: number }[] = []
    for (const l of lines) {
      if (!l.item_id && !l.qty.trim()) continue
      if (!l.item_id) { approval.setError(t('Choose an item on every line')); return }
      const q = qtyOf(l.qty)
      if (!(q > 0)) { approval.setError(t('Enter a quantity above zero')); return }
      out.push({ item_id: l.item_id, qty: q })
    }
    if (!out.length) { approval.setError(t('Add at least one item')); return }
    setBusy(true)
    const r = await approval.run(() => rpc('save_purchase_request', { p: { tenant_id: tn.id, branch_id: s.branch!.id, note, lines: out } }))
    setBusy(false)
    if (r) { setLines([{ item_id: '', qty: '' }]); setNote(''); await load() }
  }
  async function decide(r: (typeof rows)[number], status: string) {
    if (status === 'rejected' && !(await confirm({ title: t('Reject request {n}?', { n: r.number }), body: t('A rejected request is closed. The person who asked has to send a new one.'), confirmLabel: t('Reject'), danger: true }))) return
    const ok = await approval.run(() => rpc('decide_purchase_request', { p_id: r.id, p_status: status, p_po: null }).then(() => true))
    if (ok) await load()
  }
  const name = (id: string) => nameOf(items.find((i) => i.id === id)) || '…'
  return (
    <section className="stack">
      {(s.can('purchase.request') || s.can('purchase.create')) && <form className="card stack" onSubmit={(e) => { e.preventDefault(); void save() }}>
        <h2>{t('New purchase request')}</h2>
        {loadErr && <p className="error" role="alert">{loadErr}</p>}
        {lines.map((l, i) => <div key={i} className="row">
          <div className="with-add">
            <select id={`pr-item-${i}`} aria-label={t('Item')} value={l.item_id} onChange={(e) => set(i, { item_id: e.target.value })}><option value="">—</option>{items.map((it) => <option key={it.id} value={it.id}>{nameOf(it)}</option>)}</select>
            <QuickAdd<Item> kind={addKind} onCreated={(row) => { addItem(row); set(i, { item_id: row.id }) }} />
          </div>
          <input id={`pr-qty-${i}`} className="qty-in" aria-label={t('Qty')} placeholder={t('Qty')} inputMode="decimal" value={l.qty} onChange={(e) => set(i, { qty: e.target.value })} />
          {lines.length > 1 && <button type="button" className="icon" aria-label={t('Remove')} onClick={() => setLines(lines.filter((_, j) => j !== i))}>✕</button>}</div>)}
        <div className="row wrap"><button type="button" className="ghost" onClick={() => setLines([...lines, { item_id: '', qty: '' }])}>{t('Add line')}</button>
          <input id="pr-note" aria-label={t('Note')} placeholder={t('Note')} value={note} onChange={(e) => setNote(e.target.value)} /><button className="primary" disabled={busy}>{t('Send request')}</button></div>
      </form>}
      {approval.error && <p className="error" role="alert">{approval.error}</p>}
      {listErr && <p className="error" role="alert">{listErr}</p>}
      {rows.length === 0 ? <Empty title={t('No purchase requests')} /> : <div className="table-wrap"><table className="list">
        <thead><tr><th>{t('Number')}</th><th>{t('Date')}</th><th>{t('Items')}</th><th>{t('Status')}</th><th /></tr></thead>
        <tbody>{rows.map((r) => <tr key={r.id}><td>{r.number}</td><td>{r.created_at.slice(0, 10)}</td><td>{r.lines.map((l) => `${name(l.item_id)} × ${l.qty}`).join(' · ')}{r.note ? ` — ${r.note}` : ''}</td>
          <td><span className={`pill ${r.status}`}>{t(r.status)}</span></td>
          <td className="row">{s.can('purchase.create') && r.status === 'pending' && <><button className="ghost small" onClick={() => void decide(r, 'approved')}>{t('Approve')}</button><button className="ghost small" onClick={() => void decide(r, 'rejected')}>{t('Reject')}</button></>}
            {s.can('purchase.create') && r.status === 'approved' && <><button className="ghost small" onClick={() => void decide(r, 'ordered')}>{t('Mark as ordered')}</button><button className="ghost small" onClick={() => void decide(r, 'rejected')}>{t('Reject')}</button></>}</td></tr>)}</tbody></table></div>}
      {approval.dialog}
      {confirm.element}
    </section>
  )
}

/** Goods sent back to a supplier: stock goes out at average cost, the supplier's balance goes down by the credit price. */
function Returns() {
  const { t, lang } = useT()
  const nameOf = useName()
  const s = useSession()
  const tn = s.tenant!
  const d = tn.currency_decimals
  const tax = taxLabel(tn)
  const { items, suppliers, error: loadErr, addItem, addSupplier, addKind } = useCatalog()
  const approval = useApproval()
  const confirm = useConfirm()
  const [rows, setRows] = useState<{ id: string; number: string; supplier_id: string; reason: string; total: number; created_at: string; lines: { name: string; qty: number }[] }[]>([])
  const [f, setF] = useState({ supplier_id: '', reason: '', vat: '' })
  const empty = { item_id: '', qty: '', cost: '', serials: '' }
  const [lines, setLines] = useState([empty])
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState<string | null>(null)
  const [listErr, setListErr] = useState<string | null>(null)
  const load = useCallback(async () => {
    const { data, error } = await supabase.from('purchase_returns').select('*').eq('tenant_id', tn.id).order('created_at', { ascending: false }).limit(200)
    if (error) { setListErr(t(keyOf(error))); return }
    setListErr(null); setRows(data ?? [])
  }, [tn.id, t])
  useEffect(() => { void load() }, [load])
  const upd = (i: number, k: keyof typeof empty, v: string) => setLines((cur) => cur.map((x, j) => (j === i ? { ...x, [k]: v } : x)))
  async function save() {
    if (busy) return
    setDone(null)
    const vat = f.vat.trim() ? toMinor(f.vat, d) : 0
    if (!Number.isFinite(vat) || vat < 0) { approval.setError(t('Enter a valid amount')); return }
    const out: { item_id: string; qty: number; unit_cost?: number; serials?: string[] }[] = []
    for (const l of lines) {
      if (!l.item_id && !l.qty.trim()) continue
      if (!l.item_id) { approval.setError(t('Choose an item on every line')); return }
      const q = qtyOf(l.qty)
      if (!(q > 0)) { approval.setError(t('Enter a quantity above zero')); return }
      const c = l.cost.trim() ? toMinor(l.cost, d) : undefined
      if (c !== undefined && (!Number.isFinite(c) || c < 0)) { approval.setError(t('Enter a valid amount')); return }
      out.push({ item_id: l.item_id, qty: q, unit_cost: c, serials: l.serials ? l.serials.split(/[\s,;]+/).filter(Boolean) : undefined })
    }
    if (!out.length) { approval.setError(t('Add at least one item')); return }
    const sup = suppliers.find((x) => x.id === f.supplier_id)
    // stock and the supplier's balance change at once and there is no undo
    if (!(await confirm({ title: t('Return these goods to {name}?', { name: nameOf(sup) }), body: t('The stock leaves now and the supplier balance goes down. This cannot be undone here.'), confirmLabel: t('Return to supplier') }))) return
    setBusy(true)
    const r = await approval.run(() => rpc<{ number: string }>('return_to_supplier', { p: { tenant_id: tn.id, branch_id: s.branch!.id, supplier_id: f.supplier_id, reason: f.reason.trim(), vat, lines: out } }))
    setBusy(false)
    if (r) { setLines([empty]); setF({ supplier_id: '', reason: '', vat: '' }); setDone(t('Return {n} recorded.', { n: r.number })); await load() }
  }
  return (
    <section className="stack">
      <form className="card stack" onSubmit={(e) => { e.preventDefault(); void save() }}>
        {loadErr && <p className="error" role="alert">{loadErr}</p>}
        <div className="grid2">
          <div className="field"><span><label htmlFor="rtv-sup">{t('Supplier')}</label></span>
            <div className="with-add">
              <select id="rtv-sup" value={f.supplier_id} onChange={(e) => setF({ ...f, supplier_id: e.target.value })}><option value="">—</option>{suppliers.map((x) => <option key={x.id} value={x.id}>{nameOf(x)}</option>)}</select>
              <QuickAdd<Supplier> kind="supplier" onCreated={(row) => { addSupplier(row); setF((cur) => ({ ...cur, supplier_id: row.id })) }} />
            </div></div>
          <label className="field"><span>{t('Reason')}</span><input id="rtv-reason" value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} placeholder={t('e.g. Damaged on arrival')} /></label>
        </div>
        {lines.map((l, i) => { const it = items.find((x) => x.id === l.item_id)
          return <div key={i} className="row wrap">
            <div className="with-add">
              <select id={`rtv-item-${i}`} aria-label={t('Item')} value={l.item_id} onChange={(e) => upd(i, 'item_id', e.target.value)}><option value="">—</option>{items.map((x) => <option key={x.id} value={x.id}>{nameOf(x)}</option>)}</select>
              <QuickAdd<Item> kind={addKind} onCreated={(row) => { addItem(row); upd(i, 'item_id', row.id) }} />
            </div>
            <input id={`rtv-qty-${i}`} className="qty-in" aria-label={t('Qty')} placeholder={t('Qty')} inputMode="decimal" value={l.qty} onChange={(e) => upd(i, 'qty', e.target.value)} />
            <input id={`rtv-cost-${i}`} className="qty-in" aria-label={t('Credit price')} placeholder={it ? num(it.cost, d) : t('Price')} inputMode="decimal" value={l.cost} onChange={(e) => upd(i, 'cost', e.target.value)} />
            {it?.track_serial && <input id={`rtv-ser-${i}`} aria-label={t('Serial numbers')} placeholder={t('Serial numbers')} value={l.serials} onChange={(e) => upd(i, 'serials', e.target.value)} />}
            {lines.length > 1 && <button type="button" className="icon" aria-label={t('Remove')} onClick={() => setLines(lines.filter((_, j) => j !== i))}>✕</button>}</div> })}
        <div className="row wrap"><button type="button" className="ghost" onClick={() => setLines([...lines, empty])}>{t('Add line')}</button>
          <input id="rtv-vat" className="qty-in" aria-label={tax} placeholder={tax} inputMode="decimal" value={f.vat} onChange={(e) => setF({ ...f, vat: e.target.value })} />
          <button className="primary" disabled={!f.supplier_id || !f.reason.trim() || busy}>{t('Return to supplier')}</button></div>
        <p className="muted small">{t("Stock leaves at its average cost; the supplier's balance goes down by the credit price. Any difference goes to purchase price variance.")}</p>
      </form>
      {approval.error && <p className="error" role="alert">{approval.error}</p>}
      {done && <p className="success" role="status">{done}</p>}
      {listErr && <p className="error" role="alert">{listErr}</p>}
      {rows.length > 0 && <div className="table-wrap"><table className="list">
        <thead><tr><th>{t('Number')}</th><th>{t('Date')}</th><th>{t('Supplier')}</th><th>{t('Items')}</th><th>{t('Reason')}</th><th className="num">{t('Total')}</th></tr></thead>
        <tbody>{rows.map((r) => <tr key={r.id}><td>{r.number}</td><td>{r.created_at.slice(0, 10)}</td><td>{nameOf(suppliers.find((x) => x.id === r.supplier_id))}</td>
          <td>{r.lines.map((l) => `${l.name} × ${l.qty}`).join(' · ')}</td><td>{r.reason}</td><td className="num">{fmt(r.total, tn, lang)}</td></tr>)}</tbody></table></div>}
      {approval.dialog}
      {confirm.element}
    </section>
  )
}
