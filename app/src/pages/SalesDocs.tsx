import { Plus, Printer, Search, Trash2 } from 'lucide-react'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { useConfirm } from '../components/Confirm'
import { CustomerPicker } from '../components/CustomerPicker'
import { PrintDoc } from '../components/PrintDoc'
import { QuickAdd } from '../components/QuickAdd'
import { Empty, Modal, useApproval } from '../components/ui'
import { useName, useT } from '../lib/i18n'
import { fmt, num, toMinor } from '../lib/money'
import { useSession } from '../lib/session'
import { isCloudUp } from '../lib/net'
import { allRows, parseError, rpc, supabase, uuid } from '../lib/supabase'
import { taxLabel } from '../lib/tax'
import { partsIn, shopTz } from '../lib/tz'
import type { CartLine, Customer, Item } from '../lib/types'

type Kind = 'quotation' | 'order' | 'delivery'
interface DocLine { item_id: string; name: string; name_ar: string | null; qty: number; unit_price: number; discount: number; tax_rate: number; net: number; tax: number; total: number; note?: string | null }
interface Doc { id: string; kind: Kind; number: string; customer_id: string | null; status: string; valid_until: string | null; lines: DocLine[]
  subtotal: number; discount: number; tax: number; total: number; note: string | null; source_id: string | null; sale_id: string | null; created_at: string }
const KIND_LABEL: Record<Kind, string> = { quotation: 'Quotations', order: 'Sales orders', delivery: 'Delivery notes' }
const ONE: Record<Kind, string> = { quotation: 'Quotation', order: 'Sales order', delivery: 'Delivery note' }
/** The shop's calendar day a document was written on (not the UTC day). */
const dayOf = (iso: string, tz?: string | null) => partsIn(new Date(iso), shopTz(tz)).date

/** B2B selling: quotation → sales order → delivery note → invoice (issued at the till, on account or paid). */
export default function SalesDocs() {
  const { t, lang } = useT()
  const s = useSession()
  const tn = s.tenant!
  const [params, setParams] = useSearchParams()
  const [kind, setKind] = useState<Kind>((params.get('kind') as Kind) || 'quotation')
  const [rows, setRows] = useState<Doc[]>([])
  const [customers, setCustomers] = useState<Customer[]>([])
  const [edit, setEdit] = useState<Partial<Doc> | null>(params.get('new') ? { kind: 'quotation', lines: [] } : null)
  const [view, setView] = useState<Doc | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const load = useCallback(async () => {
    const [d, c] = await Promise.all([
      supabase.from('sales_docs').select('*').eq('tenant_id', tn.id).eq('kind', kind).order('created_at', { ascending: false }).limit(300),
      allRows<Customer>((a, b) => supabase.from('customers').select('*').eq('tenant_id', tn.id).order('name').order('id').range(a, b))])
    const bad = d.error ?? c.error
    if (bad) { const p = parseError(bad); setErr(t(p.kind === 'message' ? p.message : 'Not allowed')) } else setErr(null)
    if (!d.error) setRows((d.data ?? []) as Doc[])
    if (!c.error) setCustomers((c.data ?? []) as Customer[])
  }, [tn.id, kind, t])
  useEffect(() => { void load() }, [load])
  const cname = (id: string | null) => customers.find((c) => c.id === id)?.name ?? '—'
  const addCustomer = (c: Customer) => setCustomers((cur) => [...cur.filter((x) => x.id !== c.id), c].sort((a, b) => a.name.localeCompare(b.name)))
  return (
    <div className="page">
      <div className="row between wrap">
        <div className="tabs" role="tablist">{(['quotation', 'order', 'delivery'] as Kind[]).map((k) => (
          <button key={k} role="tab" aria-selected={kind === k} className={kind === k ? 'on' : ''} onClick={() => { setKind(k); setParams({ kind: k }) }}>{t(KIND_LABEL[k])}</button>))}</div>
        <button className="primary" onClick={() => setEdit({ kind, lines: [] })}><Plus size={16} />{t('New')} {t(ONE[kind])}</button>
      </div>
      {err && <p className="error" role="alert">{err}</p>}
      {rows.length === 0 ? <Empty title={t('Nothing here yet')} hint={kind === 'quotation' ? t('A quotation becomes a sales order, then a delivery note, then an invoice.') : undefined} /> : (
        <div className="table-wrap"><table className="list">
          <thead><tr><th>{t('Number')}</th><th>{t('Date')}</th><th>{t('Customer')}</th><th>{t('Status')}</th><th className="num">{t('Total')}</th></tr></thead>
          <tbody>{rows.map((r) => <tr key={r.id} className="clickable" onClick={() => setView(r)}><td>{r.number}</td><td>{dayOf(r.created_at, s.branch?.timezone)}</td><td>{cname(r.customer_id)}</td>
            <td><span className={`pill ${r.status}`}>{t(r.status)}</span></td><td className="num">{fmt(r.total, tn, lang)}</td></tr>)}</tbody>
        </table></div>)}
      {edit && <DocEditor doc={edit} customers={customers} onCustomer={addCustomer} onClose={() => setEdit(null)} onSaved={(d) => { setEdit(null); setView(d); void load() }} />}
      {view && <DocView doc={view} customer={customers.find((c) => c.id === view.customer_id) ?? null} onClose={() => setView(null)}
        onEdit={() => { setEdit(view); setView(null) }} onChanged={(d) => { if (d) { setKind(d.kind); setView(d) } else setView(null); void load() }} />}
    </div>
  )
}

function DocEditor({ doc, customers, onCustomer, onClose, onSaved }: { doc: Partial<Doc>; customers: Customer[]; onCustomer: (c: Customer) => void; onClose: () => void; onSaved: (d: Doc) => void }) {
  const { t } = useT()
  const nameOf = useName()
  const s = useSession()
  const tn = s.tenant!
  const d = tn.currency_decimals
  const approval = useApproval()
  const [items, setItems] = useState<Item[]>([])
  const [q, setQ] = useState('')
  const [busy, setBusy] = useState(false)
  const [finding, setFinding] = useState(false)
  const [f, setF] = useState({ customer_id: doc.customer_id ?? '', valid_until: doc.valid_until ?? '', note: doc.note ?? '' })
  const [lines, setLines] = useState<{ key: string; item_id: string; name: string; qty: string; price: string; discount: string }[]>(
    (doc.lines ?? []).map((l) => ({ key: uuid(), item_id: l.item_id, name: nameOf(l), qty: String(l.qty), price: num(l.unit_price, d), discount: l.discount ? num(l.discount, d) : '' })))
  const setError = approval.setError
  useEffect(() => {
    void supabase.from('items').select('*').eq('tenant_id', tn.id).eq('is_active', true).neq('item_type', 'ingredient').eq('is_template', false).order('name').limit(1000).then(({ data, error }) => {
      if (error) { const p = parseError(error); setError(t(p.kind === 'message' ? p.message : 'Not allowed')) }
      setItems((data ?? []) as Item[])
    })
  }, [tn.id, t, setError])
  const found = useMemo(() => (q.trim().length < 1 ? [] : items.filter((i) => [i.name, i.name_ar, i.barcode, i.sku].some((x) => x?.toLowerCase().includes(q.trim().toLowerCase()))).slice(0, 8)), [q, items])
  const add = (i: Item) => { setLines((cur) => [...cur, { key: uuid(), item_id: i.id, name: nameOf(i), qty: '1', price: '', discount: '' }]); setQ('') }
  const set = (i: number, patch: Partial<(typeof lines)[number]>) => setLines((cur) => cur.map((x, j) => (j === i ? { ...x, ...patch } : x)))
  async function save() {
    if (busy) return
    if (doc.kind !== 'quotation' && !f.customer_id) { setError(t('Choose the customer')); return }
    // a mistyped price must not quietly become the list price
    const out: { item_id: string; qty: number; unit_price: number | null; discount: number }[] = []
    for (const l of lines) {
      const qty = Number(l.qty.trim().replace(',', '.'))
      if (!(qty > 0)) { setError(t('Enter a quantity above zero')); return }
      const price = l.price.trim() ? toMinor(l.price, d) : null
      const disc = l.discount.trim() ? toMinor(l.discount, d) : 0
      if ((price !== null && (!Number.isFinite(price) || price < 0)) || !Number.isFinite(disc) || disc < 0) { setError(t('Enter a valid amount')); return }
      out.push({ item_id: l.item_id, qty, unit_price: price, discount: disc })
    }
    if (!out.length) { setError(t('Add at least one item')); return }
    setBusy(true)
    const r = await approval.run(() => rpc<Doc>('save_sales_doc', { p: { id: doc.id ?? null, tenant_id: tn.id, branch_id: s.branch!.id, kind: doc.kind, customer_id: f.customer_id || null,
      valid_until: f.valid_until || null, note: f.note || null, lines: out } }))
    setBusy(false)
    if (r) onSaved(r)
  }
  return (
    <Modal title={`${doc.id ? t('Edit') : t('New')} ${t(ONE[doc.kind ?? 'quotation'])}${doc.number ? ` ${doc.number}` : ''}`} onClose={onClose} wide>
      <form className="stack" onSubmit={(e) => { e.preventDefault(); void save() }}>
        <div className="grid2">
          <div className="field"><span><label htmlFor="sd-customer">{t('Customer')}</label></span>
            <div className="with-add">
              <select id="sd-customer" value={f.customer_id} onChange={(e) => setF({ ...f, customer_id: e.target.value })}>
                <option value="">{doc.kind === 'quotation' ? t('— not yet —') : '—'}</option>{customers.filter((c) => c.is_active !== false || c.id === f.customer_id).map((c) => <option key={c.id} value={c.id}>{c.name}{c.phone ? ` · ${c.phone}` : ''}</option>)}</select>
              <button type="button" className="icon-btn" aria-label={t('Find a customer')} title={t('Find a customer')} onClick={() => setFinding(true)}><Search size={16} aria-hidden="true" /></button>
              <QuickAdd<Customer> kind="customer" onCreated={(c) => { onCustomer(c); setF((cur) => ({ ...cur, customer_id: c.id })) }} />
            </div></div>
          {doc.kind === 'quotation' && <label className="field"><span>{t('Valid until')}</span><input id="sd-valid" type="date" value={f.valid_until} onChange={(e) => setF({ ...f, valid_until: e.target.value })} /></label>}
        </div>
        <div className="field"><span><label htmlFor="sd-search">{t('Add item')}</label></span>
          <div className="with-add">
            <input id="sd-search" placeholder={t('Search name, barcode or SKU')} value={q} onChange={(e) => setQ(e.target.value)} />
            <QuickAdd<Item> kind="item" onCreated={(i) => { setItems((cur) => [...cur, i]); add(i) }} />
          </div></div>
        {found.length > 0 && <div className="chips">{found.map((i) => <button type="button" key={i.id} className="chipbtn" onClick={() => add(i)}>{nameOf(i)} · {num(i.price, d)}</button>)}</div>}
        {q.trim() && found.length === 0 && items.length > 0 && <p className="muted small">{t('Nothing matches. Add it with the + button.')}</p>}
        <div className="table-wrap"><table className="list compact">
          <thead><tr><th>{t('Item')}</th><th className="num">{t('Qty')}</th><th className="num">{t('Price')}</th><th className="num">{t('Discount')}</th><th /></tr></thead>
          <tbody>{lines.map((l, i) => <tr key={l.key}><td>{l.name}</td>
            <td className="num"><input className="qty-in" aria-label={t('Qty')} inputMode="decimal" value={l.qty} onChange={(e) => set(i, { qty: e.target.value })} /></td>
            <td className="num"><input className="qty-in" aria-label={t('Price')} inputMode="decimal" placeholder={t('List')} value={l.price} onChange={(e) => set(i, { price: e.target.value })} /></td>
            <td className="num"><input className="qty-in" aria-label={t('Discount')} inputMode="decimal" value={l.discount} onChange={(e) => set(i, { discount: e.target.value })} /></td>
            <td><button type="button" className="icon" aria-label={t('Remove')} onClick={() => setLines(lines.filter((_, j) => j !== i))}><Trash2 size={15} /></button></td></tr>)}</tbody>
        </table></div>
        <p className="muted small">{t("Leave the price empty to use the customer's price list or the catalogue price. Totals and {tax} are worked out when you save.", { tax: taxLabel(tn) })}</p>
        <label className="field"><span>{t('Note')}</span><input id="sd-note" value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} /></label>
        {approval.error && <p className="error" role="alert">{approval.error}</p>}
        <div className="row end"><button type="button" className="ghost" onClick={onClose}>{t('Cancel')}</button><button className="primary" disabled={!lines.length || busy}>{t('Save')}</button></div>
      </form>
      {approval.dialog}
      {finding && createPortal(
        <CustomerPicker tenantId={tn.id} customers={customers} online={isCloudUp()} onClose={() => setFinding(false)}
          onPick={(c) => { setF((cur) => ({ ...cur, customer_id: c?.id ?? '' })); setFinding(false) }} onCreated={onCustomer} />, document.body)}
    </Modal>
  )
}

function DocView({ doc, customer, onClose, onEdit, onChanged }: { doc: Doc; customer: Customer | null; onClose: () => void; onEdit: () => void; onChanged: (d: Doc | null) => void }) {
  const { t, lang } = useT()
  const s = useSession()
  const tn = s.tenant!
  const d = tn.currency_decimals
  const go = useNavigate()
  const nameOf = useName()
  const approval = useApproval()
  const confirm = useConfirm()
  const tax = taxLabel(tn)
  const day = dayOf(doc.created_at, s.branch?.timezone)
  const [printing, setPrinting] = useState(false)
  const [busy, setBusy] = useState(false)
  const closed = ['invoiced', 'cancelled', 'rejected'].includes(doc.status)
  async function act(a: string) {
    if (busy) return
    const label = `${t(ONE[doc.kind])} ${doc.number}`
    // both close the document for good
    if (a === 'cancelled' && !(await confirm({ title: t('Cancel {doc}?', { doc: label }), body: t('A cancelled document cannot be reopened or invoiced.'), confirmLabel: t('Yes, cancel it'), cancelLabel: t('Keep it'), danger: true }))) return
    if (a === 'rejected' && !(await confirm({ title: t('Mark {doc} as rejected by the customer?', { doc: label }), body: t('A rejected quotation is closed. Write a new one if the customer changes their mind.'), danger: true }))) return
    setBusy(true)
    const r = await approval.run(() => rpc<Doc>('advance_sales_doc', { p_id: doc.id, p_action: a }))
    setBusy(false)
    if (r) onChanged(r)
  }
  function invoice() {
    const lines: CartLine[] = doc.lines.map((l) => ({ key: uuid(), item_id: l.item_id, name: l.name, name_ar: l.name_ar, qty: Number(l.qty), unit_price: l.unit_price, list_price: l.unit_price, discount: l.discount, tax_rate: l.tax_rate, note: l.note ?? undefined }))
    go('/pos', { state: { checkout: { lines, customer, label: `${t(ONE[doc.kind])} ${doc.number}`, sales_doc_id: doc.id } } })
  }
  const body = (t: ReturnType<typeof useT>['t']) => (
    <>
      <div className="table-wrap"><table className="list compact">
        <thead><tr><th>{t('Item')}</th><th className="num">{t('Qty')}</th>{doc.kind !== 'delivery' && <><th className="num">{t('Price')}</th><th className="num">{t('Discount')}</th><th className="num">{t('Total')}</th></>}</tr></thead>
        <tbody>{doc.lines.map((l, i) => <tr key={i}><td>{nameOf(l)}</td><td className="num">{Number(l.qty)}</td>
          {doc.kind !== 'delivery' && <><td className="num">{num(l.unit_price, d)}</td><td className="num">{l.discount ? num(l.discount, d) : ''}</td><td className="num">{num(l.total, d)}</td></>}</tr>)}</tbody>
      </table></div>
      {doc.kind !== 'delivery' && <dl className="dl">
        <dt>{t('Subtotal excl. {tax}', { tax })}</dt><dd>{fmt(doc.subtotal, tn, lang)}</dd><dt>{tax}</dt><dd>{fmt(doc.tax, tn, lang)}</dd><dt>{t('Total')}</dt><dd><b>{fmt(doc.total, tn, lang)}</b></dd></dl>}
      {doc.note && <p className="muted">{doc.note}</p>}
    </>)
  return (
    <Modal title={`${t(ONE[doc.kind])} ${doc.number}`} onClose={onClose} wide>
      <div className="stack">
        <div className="row between wrap"><span className={`pill ${doc.status}`}>{t(doc.status)}</span>
          <span className="muted">{customer?.name ?? '—'} · {day}{doc.valid_until ? ` · ${t('valid until {d}', { d: doc.valid_until })}` : ''}</span></div>
        {body(t)}
        {doc.kind === 'quotation' && !closed && doc.status !== 'accepted' && !doc.customer_id && <p className="muted small">{t('Choose the customer (Edit) before the quotation can become a sales order.')}</p>}
        {approval.error && <p className="error" role="alert">{approval.error}</p>}
        <div className="row end wrap">
          <button className="ghost" onClick={() => setPrinting(true)}><Printer size={16} />{t('Print')}</button>
          {!closed && ['draft', 'sent', 'open'].includes(doc.status) && <button onClick={onEdit}>{t('Edit')}</button>}
          {doc.kind === 'quotation' && doc.status === 'draft' && <button onClick={() => void act('sent')}>{t('Mark as sent')}</button>}
          {doc.kind === 'quotation' && !closed && doc.status !== 'accepted' && <button onClick={() => void act('rejected')}>{t('Rejected by customer')}</button>}
          {doc.kind === 'quotation' && !closed && doc.status !== 'accepted' && <button className="primary" disabled={!doc.customer_id || busy} onClick={() => void act('to_order')}>{t('Accepted → sales order')}</button>}
          {doc.kind === 'order' && doc.status === 'open' && <button onClick={() => void act('to_delivery')}>{t('Create delivery note')}</button>}
          {doc.kind === 'delivery' && doc.status === 'open' && <button onClick={() => void act('delivered')}>{t('Mark as delivered')}</button>}
          {!closed && doc.status !== 'accepted' && s.can('sale.create') && <button className="primary" onClick={invoice}>{t('Invoice at the till')}</button>}
          {!closed && doc.status !== 'accepted' && <button className="danger" disabled={busy} onClick={() => void act('cancelled')}>{t('Cancel')}</button>}
        </div>
      </div>
      {approval.dialog}
      {confirm.element}
      {printing && (
        <PrintDoc paper="a4" onDone={() => setPrinting(false)}>{(t) => (
          <div className="a4-doc">
            <header className="a4-head"><div><h1>{lang === 'ar' && tn.name_ar ? tn.name_ar : tn.name}</h1>{tn.tax_number && <div>{t('Tax number')}: {tn.tax_number}</div>}<div>{s.branch?.name}</div></div>
              <div><h2>{t(ONE[doc.kind])}</h2><div>{doc.number}</div><div>{day}</div>{doc.valid_until && <div>{t('valid until {d}', { d: doc.valid_until })}</div>}</div></header>
            <section className="a4-to"><b>{t('Customer')}</b><div>{customer?.name ?? '—'}</div>{customer?.phone && <div>{customer.phone}</div>}{customer?.address && <div>{customer.address}</div>}</section>
            {body(t)}
            {doc.kind === 'delivery' && <div className="a4-sign"><span>{t('Received by')}: ____________</span><span>{t('Signature')}: ____________</span><span>{t('Date')}: ________</span></div>}
          </div>)}
        </PrintDoc>)}
    </Modal>
  )
}
