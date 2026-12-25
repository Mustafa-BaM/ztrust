import { dateLocale, loc, printLangs } from '../lib/i18n'
import { Banknote, Plus, Printer, ShoppingBag } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { useConfirm } from '../components/Confirm'
import { CustomerPicker } from '../components/CustomerPicker'
import { QuickAdd } from '../components/QuickAdd'
import { fontStack, labeler } from '../components/Receipt'
import { Empty, Modal, useApproval } from '../components/ui'
import { useName, useT } from '../lib/i18n'
import { fmt, num, toMinor } from '../lib/money'
import { PRIORITIES, PRIORITY_LABEL, type Priority } from '../lib/priority'
import { useSession } from '../lib/session'
import { getShift, norm } from '../lib/shift'
import { openDrawer } from '../lib/hub'
import { useDevicePrint } from '../lib/paperPrint'
import { allRows, friendly, parseError, rpc, supabase, uuid } from '../lib/supabase'
import { partsIn, shopTz, zoned } from '../lib/tz'
import type { CartLine, Customer, Item, Tender, WorkOrder as BaseOrder } from '../lib/types'
import type { CheckoutContext } from './Pos'

type WorkOrder = BaseOrder & { priority?: string | null }
const COLS: WorkOrder['status'][] = ['received', 'in_progress', 'ready']
const STATUS: Record<string, string> = { received: 'Received', in_progress: 'In progress', ready: 'Ready', collected: 'Collected', cancelled: 'Cancelled' }
const pressing = (p: string | null | undefined): p is 'urgent' | 'high' => p === 'urgent' || p === 'high'
// urgent, then high, then everything else; inside each group the earliest due time first (no due time last)
const group = (w: WorkOrder) => (w.priority === 'urgent' ? 0 : w.priority === 'high' ? 1 : 2)
const dueMs = (w: WorkOrder) => (w.due_at ? new Date(w.due_at).getTime() : Number.MAX_SAFE_INTEGER)
const byUrgency = (a: WorkOrder, b: WorkOrder) => group(a) - group(b) || dueMs(a) - dueMs(b) || a.created_at.localeCompare(b.created_at)
/** "1,5" and "1.5" both read as one and a half; NaN when it is not a number. */
const qtyOf = (v: string) => toMinor(v, 3) / 1000

/** Job cards (laundry, repairs, car wash) and pre-orders (cakes, flowers): intake, deposit, ready, collect and pay. */
export default function Orders() {
  const { t, lang } = useT()
  const nameOf = useName()
  const s = useSession()
  const nav = useNavigate()
  const tn = s.tenant!
  const tz = shopTz(s.branch?.timezone)
  const kinds = [...(s.has('job_cards') ? ['job' as const] : []), ...(s.has('preorders') ? ['preorder' as const] : [])]
  const [kind, setKind] = useState<'job' | 'preorder'>(kinds[0] ?? 'job')
  const [list, setList] = useState<WorkOrder[]>([])
  const [customers, setCustomers] = useState<Customer[]>([])
  const [items, setItems] = useState<Item[]>([])
  const [params, setParams] = useSearchParams()
  const [q, setQ] = useState(() => params.get('q') ?? '')
  const [edit, setEdit] = useState<Partial<WorkOrder> | null>(null)
  const [open, setOpen] = useState<WorkOrder | null>(null)
  const [printing, setPrinting] = useState<WorkOrder | null>(null)
  const [loadFailed, setLoadFailed] = useState(false)
  const load = useCallback(async () => {
    if (!s.branch) return
    const [w, c, i] = await Promise.all([
      supabase.from('work_orders').select('*').eq('branch_id', s.branch.id).eq('kind', kind).in('status', ['received', 'in_progress', 'ready']).order('due_at', { nullsFirst: false }).order('created_at'),
      allRows<Customer>((a, b) => supabase.from('customers').select('*').eq('tenant_id', tn.id).order('name').order('id').range(a, b)),
      allRows<Item>((a, b) => supabase.from('items').select('*').eq('tenant_id', tn.id).eq('is_active', true).not('item_type', 'in', '(ingredient,package)').eq('is_template', false).order('name').order('id').range(a, b)),
    ])
    // a failed load keeps what is on screen and says so
    if (!w.error) setList((w.data ?? []) as WorkOrder[])
    if (!c.error) setCustomers((c.data ?? []) as Customer[])
    if (!i.error) setItems((i.data ?? []) as Item[])
    setLoadFailed(Boolean(w.error || c.error || i.error))
  }, [s.branch, kind, tn.id])
  useEffect(() => { void load() }, [load])
  useEffect(() => { if (params.get('new')) { setEdit({ kind, lines: [] }); setParams({}, { replace: true }) } }, [params, setParams, kind])
  const cust = (id: string | null) => customers.find((c) => c.id === id)
  const shown = useMemo(() => { const n = norm(q); return list.filter((w) => !n || norm(w.number).includes(n) || norm(cust(w.customer_id)?.name ?? '').includes(n) || (cust(w.customer_id)?.phone ?? '').includes(q) || norm(w.reference ?? '').includes(n) || norm(w.tags ?? '').includes(n)).sort(byUrgency) }, [list, q, customers])
  const balance = (w: WorkOrder) => Math.max(w.total - (w.deposit_paid - w.deposit_used), 0)
  const late = (w: WorkOrder) => w.due_at && new Date(w.due_at) < new Date() && w.status !== 'ready'

  function checkout(w: WorkOrder) {
    const lines: CartLine[] = w.lines.map((l, i) => {
      const it = items.find((x) => x.id === l.item_id)
      return { key: `${w.id}-${i}`, item_id: l.item_id, name: l.name, name_ar: l.name_ar, qty: Number(l.qty), unit_price: it?.price ?? l.unit_price, list_price: it?.price ?? l.unit_price,
               discount: 0, tax_rate: it?.tax_rate ?? tn.vat_rate, note: l.note ?? undefined }
    })
    const ctx: CheckoutContext = { lines, customer: cust(w.customer_id) ?? null, work_order_id: w.id, deposit: w.deposit_paid - w.deposit_used, label: w.number }
    nav('/pos', { state: { checkout: ctx } })
  }

  return (
    <div className="page">
      <div className="row between wrap">
        {kinds.length > 1 ? <div className="seg">{kinds.map((k) => <button key={k} className={kind === k ? 'on' : ''} onClick={() => setKind(k)}>{t(k === 'job' ? 'Job cards' : 'Pre-orders')}</button>)}</div> : <h1 className="keep">{t(kind === 'job' ? 'Job cards' : 'Pre-orders')}</h1>}
        <div className="row"><input id="orders-q" className="search" placeholder={t('Number, name, phone, plate or tag')} value={q} onChange={(e) => setQ(e.target.value)} />
          <button className="primary" onClick={() => setEdit({ kind, lines: [] })}><Plus size={16} />{t(kind === 'job' ? 'New job card' : 'New pre-order')}</button></div>
      </div>
      <div className="kpi-row">
        {COLS.map((c) => <div key={c} className="kpi2"><span className="kpi2-label">{t(STATUS[c])}</span><b className="kpi2-value">{list.filter((w) => w.status === c).length}</b></div>)}
        <div className="kpi2"><span className="kpi2-label">{t('Late')}</span><b className={`kpi2-value ${list.some(late) ? 'bad' : ''}`}>{list.filter(late).length}</b></div>
        <div className="kpi2"><span className="kpi2-label">{t('Deposits held')}</span><b className="kpi2-value">{fmt(list.reduce((a, w) => a + w.deposit_paid - w.deposit_used, 0), tn, lang)}</b></div>
      </div>
      {loadFailed && <p className="error" role="alert">{t('Could not load the orders. Check the connection and try again.')} <button className="ghost small" onClick={() => void load()}>{t('Try again')}</button></p>}
      {list.length === 0 ? loadFailed ? null : <Empty title={t('Nothing open')} hint={t(kind === 'job' ? 'Create a job card when a customer drops something off.' : 'Create a pre-order for a date in the future.')} /> : (
        <div className="board">{COLS.map((c) => (
          <div key={c} className="board-col"><h3>{t(STATUS[c])} <em>{shown.filter((w) => w.status === c).length}</em></h3>
            {shown.filter((w) => w.status === c).map((w) => (
              <button key={w.id} className={`job ${late(w) ? 'late' : ''}`} data-priority={w.priority ?? 'normal'} onClick={() => setOpen(w)}>
                <span className="row between"><span className="row"><b className="mono">{w.number}</b>{pressing(w.priority) && <span className={`pill pr-${w.priority}`}>{t(PRIORITY_LABEL[w.priority])}</span>}</span>
                  {w.due_at && <small>{new Date(w.due_at).toLocaleString(lang === 'en' ? undefined : loc(lang), { weekday: 'short', hour: '2-digit', minute: '2-digit', timeZone: tz })}</small>}</span>
                <span>{cust(w.customer_id)?.name ?? t('Walk-in')}{w.reference ? ` · ${w.reference}` : ''}</span>
                <small className="muted">{w.lines.map((l) => `${Number(l.qty)}× ${nameOf(l)}`).join(', ')}</small>
                <span className="row between"><small>{w.tags ? `#${w.tags}` : ''}</small><b>{fmt(balance(w), tn, lang)}</b></span>
              </button>))}
          </div>))}
        </div>)}
      {edit && <OrderForm init={edit} items={items} customers={customers} onClose={() => setEdit(null)} onCustomer={(c) => setCustomers((l) => [...l.filter((x) => x.id !== c.id), c])} onItem={(x) => setItems((l) => [...l, x])}
        onSaved={async (w) => { setEdit(null); await load(); setOpen(w) }} />}
      {open && <OrderDetail w={open} customer={cust(open.customer_id) ?? null} onClose={() => setOpen(null)} onChanged={async (w) => { await load(); setOpen(w) }}
        onCustomer={(c) => setCustomers((l) => l.map((x) => (x.id === c.id ? c : x)))}
        onEdit={() => { setEdit(open); setOpen(null) }} onCheckout={() => checkout(open)} onPrint={() => setPrinting(open)} />}
      {printing && <TicketPrint w={printing} customer={cust(printing.customer_id) ?? null} onDone={() => setPrinting(null)} />}
    </div>
  )
}

function OrderForm({ init, items, customers, onClose, onSaved, onCustomer, onItem }: {
  init: Partial<WorkOrder>; items: Item[]; customers: Customer[]; onClose: () => void; onSaved: (w: WorkOrder) => void; onCustomer: (c: Customer) => void; onItem: (x: Item) => void
}) {
  const { t, lang } = useT()
  const nameOf = useName()
  const s = useSession()
  const tz = shopTz(s.branch?.timezone)
  const [customer, setCustomer] = useState<Customer | null>(customers.find((c) => c.id === init.customer_id) ?? null)
  const [picking, setPicking] = useState(false)
  const [lines, setLines] = useState<{ item_id: string; qty: string; note: string }[]>((init.lines ?? []).map((l) => ({ item_id: l.item_id, qty: String(Number(l.qty)), note: l.note ?? '' })))
  // the due time is typed and shown in the branch's time, whatever the device is set to
  const due0 = init.due_at ? partsIn(new Date(init.due_at), tz) : null
  const [f, setF] = useState({ due_at: due0 ? `${due0.date}T${due0.hhmm}` : '', reference: init.reference ?? '', tags: init.tags ?? '', note: init.note ?? '' })
  const [pri, setPri] = useState<string>(init.priority ?? 'normal')
  const [q, setQ] = useState('')
  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const isJob = init.kind === 'job'
  const price = (id: string) => items.find((i) => i.id === id)?.price ?? 0
  const lineTotal = (l: { item_id: string; qty: string }) => { const n = qtyOf(l.qty); return Number.isFinite(n) ? Math.round(n * price(l.item_id)) : 0 }
  const total = lines.reduce((a, l) => a + lineTotal(l), 0)
  const found = q ? items.filter((i) => norm(i.name).includes(norm(q)) || norm(i.name_ar ?? '').includes(norm(q)) || i.barcode === q).slice(0, 8) : []
  async function save(e: React.FormEvent) {
    e.preventDefault()
    if (busy) return
    if (lines.some((l) => !(qtyOf(l.qty) > 0))) { setErr(t('Enter a valid quantity')); return }
    const [dDate, dTime] = f.due_at.split('T')
    setErr(null); setBusy(true)
    try {
      const w = await rpc<WorkOrder>('save_work_order', { p: { id: init.id ?? null, branch_id: init.branch_id ?? s.branch!.id, kind: init.kind, customer_id: customer?.id ?? null,
        due_at: dDate && dTime ? zoned(dDate, dTime.slice(0, 5), tz).toISOString() : null,
        reference: f.reference, tags: f.tags, note: f.note, lines: lines.map((l) => ({ item_id: l.item_id, qty: qtyOf(l.qty), note: l.note || null })) } })
      // the priority is kept by its own call; an order that saved is not lost if that call fails
      if (pri !== (w.priority ?? 'normal')) { try { await rpc('set_work_order_priority', { p_id: w.id, p_priority: pri }); w.priority = pri } catch { /* the order is saved; the priority can be set from the order itself */ } }
      onSaved(w)
    } catch (x) { const p = parseError(x); setErr(p.kind === 'message' ? t(p.message) : t('Not allowed')); setBusy(false) }
  }
  return (
    <Modal title={init.id ? `${init.number}` : t(isJob ? 'New job card' : 'New pre-order')} onClose={onClose} wide>
      <form className="grid2" onSubmit={save}>
        <div className="span2 row"><button type="button" className="ghost" onClick={() => setPicking(true)}>{customer ? customer.name : t('Choose customer')}</button>{customer?.phone && <span className="muted">{customer.phone}</span>}</div>
        <label className="field"><span>{t(isJob ? 'Ready by' : 'For (date and time)')}</span><input id="wo-due" type="datetime-local" required={!isJob} value={f.due_at} onChange={(e) => setF({ ...f, due_at: e.target.value })} /></label>
        <label className="field"><span>{t(isJob ? 'Reference (plate, device, IMEI)' : 'Message / details (e.g. text on the cake)')}</span><input id="wo-ref" value={f.reference} onChange={(e) => setF({ ...f, reference: e.target.value })} /></label>
        {isJob && <label className="field"><span>{t('Tag numbers')}</span><input id="wo-tags" placeholder="101-106" value={f.tags} onChange={(e) => setF({ ...f, tags: e.target.value })} /></label>}
        <label className="field"><span>{t('Priority')}</span><select id="wo-new-priority" value={pri} onChange={(e) => setPri(e.target.value)}>
          {PRIORITIES.map((p: Priority) => <option key={p} value={p}>{t(PRIORITY_LABEL[p])}</option>)}</select></label>
        <label className="field"><span>{t('Note')}</span><input id="wo-note" value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} /></label>
        <div className="span2 stack">
          <div className="with-add"><input id="wo-item-q" placeholder={t('Add item or service…')} value={q} onChange={(e) => setQ(e.target.value)} />
            <QuickAdd<Item> kind={isJob ? 'service' : 'item'} onCreated={(x) => { onItem(x); setLines((l) => [...l, { item_id: x.id, qty: '1', note: '' }]); setQ('') }} /></div>
          {found.length > 0 && <div className="chip-pick wrap">{found.map((i) => <button type="button" key={i.id} onClick={() => { setLines([...lines, { item_id: i.id, qty: '1', note: '' }]); setQ('') }}>{nameOf(i)} · {num(i.price, s.tenant!.currency_decimals)}</button>)}</div>}
          <table className="list compact"><tbody>{lines.map((l, i) => (
            <tr key={i}><td>{nameOf(items.find((x) => x.id === l.item_id)) || (init.lines ?? []).find((x) => x.item_id === l.item_id)?.name}</td>
              <td><input className="qty-in" aria-label={t('Qty')} inputMode="decimal" value={l.qty} onChange={(e) => setLines(lines.map((x, j) => (j === i ? { ...x, qty: e.target.value } : x)))} /></td>
              <td><input aria-label={t('Note')} placeholder={t('Note')} value={l.note} onChange={(e) => setLines(lines.map((x, j) => (j === i ? { ...x, note: e.target.value } : x)))} /></td>
              <td className="num">{fmt(lineTotal(l), s.tenant!, lang)}</td>
              <td><button type="button" className="ghost small danger" aria-label={t('Remove')} onClick={() => setLines(lines.filter((_, j) => j !== i))}>✕</button></td></tr>))}</tbody></table>
          <p className="row between"><span className="muted">{t('Estimated total')}</span><b>{fmt(total, s.tenant!, lang)}</b></p>
        </div>
        {err && <p className="error span2" role="alert">{err}</p>}
        <div className="row end span2"><button type="button" className="ghost" onClick={onClose}>{t('Cancel')}</button><button className="primary" disabled={busy || !lines.length}>{t('Save')}</button></div>
      </form>
      {picking && <CustomerPicker tenantId={s.tenant!.id} customers={customers} online onClose={() => setPicking(false)} onPick={(c) => { setCustomer(c); setPicking(false) }} onCreated={onCustomer} />}
    </Modal>
  )
}

function OrderDetail({ w, customer, onClose, onChanged, onCustomer, onEdit, onCheckout, onPrint }: {
  w: WorkOrder; customer: Customer | null; onClose: () => void; onChanged: (w: WorkOrder) => void; onCustomer: (c: Customer) => void; onEdit: () => void; onCheckout: () => void; onPrint: () => void
}) {
  const { t, lang } = useT()
  const nameOf = useName()
  const s = useSession()
  const tn = s.tenant!
  const tz = shopTz(s.branch?.timezone)
  const approval = useApproval()
  const confirm = useConfirm()
  const [dep, setDep] = useState('')
  const [tender, setTender] = useState<Tender>('cash')
  const [msg, setMsg] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [pri, setPri] = useState<string>(w.priority ?? 'normal')
  const [phone, setPhone] = useState<string | null>(null)   // null = not editing
  const shift = getShift(s.branch?.id, s.session?.user.id)
  const held = w.deposit_paid - w.deposit_used
  const refresh = async () => { const { data, error } = await supabase.from('work_orders').select('*').eq('id', w.id).single(); if (error) throw error; onChanged(data as WorkOrder) }
  /** true when the action went through; a failure leaves the dialog as it was and says why */
  const run = async (f: () => Promise<unknown>): Promise<boolean> => {
    if (busy) return false
    setMsg(null); setBusy(true)
    try { await f(); await refresh(); return true }
    catch (e) { const p = parseError(e); setMsg(p.kind === 'message' ? t(p.message) : t('Not allowed')); return false }
    finally { setBusy(false) }
  }
  async function takeDeposit() {
    const m = toMinor(dep, tn.currency_decimals)
    if (!Number.isFinite(m) || m <= 0) { setMsg(t('Enter a valid amount')); return }
    if (await run(async () => { await rpc('take_deposit', { p_order: w.id, p_tender: tender, p_amount: m, p_shift: shift }); if (tender === 'cash') void openDrawer(uuid()) })) setDep('')
  }
  async function refundDeposit() {
    if (!(await confirm({ title: t('Refund the deposit?'), body: t('{v} goes back to the customer in cash.', { v: fmt(held, tn, lang) }), confirmLabel: t('Refund deposit'), danger: true }))) return
    await run(() => approval.run(async (pin) => { await rpc('refund_deposit', { p_order: w.id, p_tender: 'cash', p_reason: t('Order cancelled'), p_shift: shift, p_approver_pin: pin ?? null }); void openDrawer(uuid()); return true }))
  }
  async function cancel() {
    if (!(await confirm({ title: t('Cancel this order?'), body: `${w.number} · ${customer?.name ?? t('Walk-in')}`, confirmLabel: t('Cancel order'), danger: true }))) return
    await run(() => rpc('set_work_order_status', { p_id: w.id, p_status: 'cancelled' }))
  }
  async function priority(v: string) {
    setPri(v)
    if (!(await run(() => rpc('set_work_order_priority', { p_id: w.id, p_priority: v })))) setPri(w.priority ?? 'normal')
  }
  async function savePhone() {
    if (!customer || phone === null || busy) return
    setMsg(null); setBusy(true)
    // no row back means the role may not change customers (the database skips the update without an error)
    const { data, error } = await supabase.from('customers').update({ phone: phone.trim() || null }).eq('id', customer.id).select().maybeSingle()
    setBusy(false)
    if (error) { setMsg(t(friendly(error.message))); return }
    if (!data) { setMsg(t('Not allowed')); return }
    onCustomer(data as Customer); setPhone(null)
  }
  const wa = customer?.phone ? `https://wa.me/${customer.phone.replace(/\D/g, '')}?text=${encodeURIComponent(t('{biz}: your order {no} is ready. Amount due {due}.', { biz: tn.name, no: w.number, due: fmt(Math.max(w.total - held, 0), tn, lang) }))}` : null
  return (
    <Modal title={`${w.number} · ${customer?.name ?? t('Walk-in')}`} onClose={onClose} wide>
      <div className="stack">
        <p><span className={`pill wo-${w.status}`}>{t(STATUS[w.status])}</span>{pressing(w.priority) && <> <span className={`pill pr-${w.priority}`}>{t(PRIORITY_LABEL[w.priority])}</span></>}
          {w.due_at && <span className="muted"> · {t('Due')} {new Date(w.due_at).toLocaleString(lang === 'en' ? undefined : loc(lang), { dateStyle: 'medium', timeStyle: 'short', timeZone: tz })}</span>}{w.reference && <span className="muted"> · {w.reference}</span>}{w.tags && <span className="muted"> · #{w.tags}</span>}</p>
        {w.note && <p className="muted">{w.note}</p>}
        <div className="row wrap">
          {s.can('sale.create') && <label className="field"><span>{t('Priority')}</span><select id="wo-priority" value={pri} disabled={busy} onChange={(e) => void priority(e.target.value)}>
            {PRIORITIES.map((p: Priority) => <option key={p} value={p}>{t(PRIORITY_LABEL[p])}</option>)}</select></label>}
          {customer && (phone === null ? (
            <span className="row"><span className="muted">{customer.phone || t('No phone number')}</span>
              {s.can('customers.manage') && <button type="button" id="wo-phone-edit" className="ghost small" onClick={() => setPhone(customer.phone ?? '')}>{t('Change phone')}</button>}</span>
          ) : (
            <form className="row wrap" onSubmit={(e) => { e.preventDefault(); void savePhone() }}>
              <input id="wo-phone" inputMode="tel" aria-label={t('Phone')} autoFocus value={phone} onChange={(e) => setPhone(e.target.value)} />
              <button className="primary small" disabled={busy}>{t('Save phone')}</button><button type="button" className="ghost small" onClick={() => setPhone(null)}>{t('Go back')}</button>
            </form>))}
        </div>
        <ul className="mod-list">{w.lines.map((l, i) => <li key={i}><span>{Number(l.qty)}× {nameOf(l)}{l.note ? ` · ${l.note}` : ''}</span><b>{fmt(Math.round(Number(l.qty) * l.unit_price), tn, lang)}</b></li>)}</ul>
        <div className="kpi-row">
          <div className="kpi2"><span className="kpi2-label">{t('Total')}</span><b className="kpi2-value">{fmt(w.total, tn, lang)}</b></div>
          <div className="kpi2"><span className="kpi2-label">{t('Deposit paid')}</span><b className="kpi2-value">{fmt(held, tn, lang)}</b></div>
          <div className="kpi2"><span className="kpi2-label">{t('Balance due')}</span><b className="kpi2-value">{fmt(Math.max(w.total - held, 0), tn, lang)}</b></div>
        </div>
        {s.can('payments.receive') && (
          <form className="row wrap deposit-row" onSubmit={(e) => { e.preventDefault(); void takeDeposit() }}>
            <input id="wo-dep" className="qty-in" inputMode="decimal" aria-label={t('Deposit')} placeholder={num(0, tn.currency_decimals)} value={dep} onChange={(e) => setDep(e.target.value)} />
            <select id="wo-dep-tender" aria-label={t('Payment method')} value={tender} onChange={(e) => setTender(e.target.value as Tender)}><option value="cash">{t('Cash')}</option><option value="card">{t('Card')}</option><option value="bank_transfer">{t('Bank transfer')}</option></select>
            <button className="ghost" disabled={busy || !dep.trim()}><Banknote size={15} />{t('Take deposit')}</button>
            {held > 0 && <button type="button" className="ghost danger" disabled={busy} onClick={() => void refundDeposit()}>{t('Refund deposit')}</button>}
          </form>)}
        {msg && <p className="error" role="alert">{msg}</p>}
        {approval.error && <p className="error" role="alert">{approval.error}</p>}
        <div className="row wrap">
          {w.status === 'received' && <button disabled={busy} onClick={() => void run(() => rpc('set_work_order_status', { p_id: w.id, p_status: 'in_progress' }))}>{t('Start work')}</button>}
          {w.status !== 'ready' && <button disabled={busy} onClick={() => void run(() => rpc('set_work_order_status', { p_id: w.id, p_status: 'ready' }))}>{t('Mark ready')}</button>}
          {w.status === 'ready' && wa && <a className="button" href={wa} target="_blank" rel="noreferrer">{t('Tell the customer on WhatsApp')}</a>}
          <button className="ghost" onClick={onPrint}><Printer size={15} />{t('Print ticket')}</button>
          <button className="ghost" onClick={onEdit}>{t('Edit')}</button>
          {held === 0 && <button className="ghost danger" disabled={busy} onClick={() => void cancel()}>{t('Cancel order')}</button>}
          {s.can('sale.create') && <button className="primary" onClick={onCheckout}><ShoppingBag size={16} />{t('Collect and pay')}</button>}
        </div>
      </div>
      {approval.dialog}
      {confirm.element}
    </Modal>
  )
}

/** Drop-off ticket for the customer (and a copy for the bag): number, tags, items, due time, deposit. */
function TicketPrint({ w, customer, onDone }: { w: WorkOrder; customer: Customer | null; onDone: () => void }) {
  const s = useSession()
  const tn = s.tenant!
  const tz = shopTz(s.branch?.timezone)
  const st = tn.settings ?? {}
  const L = labeler(printLangs(tn))
  const root = useRef<HTMLDivElement>(null)
  // straight to this device's receipt printer when it has one; the print dialog otherwise
  const { dialog } = useDevicePrint(root, onDone)
  useEffect(() => {
    if (!dialog) return
    document.documentElement.dataset.paper = '80'
    const after = () => onDone()
    window.addEventListener('afterprint', after)
    const id = window.setTimeout(() => window.print(), 250)
    return () => { clearTimeout(id); window.removeEventListener('afterprint', after) }
  }, [onDone, dialog])
  return createPortal(
    <div id="print-root" ref={root}><div className="receipt" style={{ fontFamily: fontStack(st.receipt_font) }}>
      <div className="r-center">{st.logo_show !== false && (st.logo_mono_url || tn.logo_url) && <img className="r-logo r-logo-s" src={st.logo_mono_url || tn.logo_url!} alt="" />}
        <strong className="r-big">{tn.name_ar || tn.name}</strong>{st.receipt_phones && <div>☎ {st.receipt_phones}</div>}
        <div className="r-big">{w.number}</div>{w.tags && <div className="r-big">TAG # {w.tags}</div>}</div>
      <hr />
      {customer && <div className="r-row"><span>{customer.name}</span><span>{customer.phone}</span></div>}
      {w.due_at && <div className="r-row"><span>{L('Ready', 'جاهز')}</span><span>{new Date(w.due_at).toLocaleString(dateLocale(), { dateStyle: 'medium', timeStyle: 'short', timeZone: tz })}</span></div>}
      {w.reference && <div className="r-pre">{w.reference}</div>}
      <hr />
      {w.lines.map((l, i) => <div key={i} className="r-line"><span>{l.name}</span><span>{Number(l.qty)} ×</span><span>{num(Math.round(Number(l.qty) * l.unit_price), tn.currency_decimals)}</span></div>)}
      <hr />
      <div className="r-row"><span>{L('Total', 'الإجمالي')}</span><span>{num(w.total, tn.currency_decimals)}</span></div>
      <div className="r-row"><span>{L('Deposit', 'العربون')}</span><span>{num(w.deposit_paid - w.deposit_used, tn.currency_decimals)}</span></div>
      <div className="r-row r-big"><span>{L('Due', 'المتبقي')}</span><span>{num(Math.max(w.total - (w.deposit_paid - w.deposit_used), 0), tn.currency_decimals)}</span></div>
      {st.receipt_terms && <><hr /><div className="r-pre r-terms">{st.receipt_terms}</div></>}
    </div></div>, document.body)
}

