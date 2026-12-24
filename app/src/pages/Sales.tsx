import { ReceiptShare } from './Pos'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useConfirm } from '../components/Confirm'
import { parseQty } from '../components/pos/qty'
import { PrintReceipt, tenderLabel, type ReceiptData } from '../components/Receipt'
import { Empty, Modal, useApproval } from '../components/ui'
import { dateLocale, useT } from '../lib/i18n'
import { fmt, num, toMinor } from '../lib/money'
import { useOnline } from '../lib/net'
import { dropOutboxEntry, flushOutbox, sendEntry, useOutbox, type OutboxEntry } from '../lib/offline'
import { useSession } from '../lib/session'
import { getShift } from '../lib/shift'
import { openDrawer } from '../lib/hub'
import { copyText, friendly, parseError, publicAppUrl, rpc, supabase, uuid } from '../lib/supabase'
import { taxLabel } from '../lib/tax'
import { shopTz, today, zoned } from '../lib/tz'
import type { Sale, Tender } from '../lib/types'

const PAGE = 500
type Row = Sale & { customer?: { id: string; name: string; phone: string | null } | null }
/** the filter uses plain words; the list keeps the status as the invoice carries it */
const STATUSES: [string, string][] = [['completed', 'Completed'], ['partially_refunded', 'Partly refunded'], ['refunded', 'Fully refunded'], ['cancelled', 'Cancelled']]

const dayAfter = (d: string) => { const x = new Date(`${d}T12:00:00Z`); x.setUTCDate(x.getUTCDate() + 1); return x.toISOString().slice(0, 10) }
/** a value inside a PostgREST or=(…) filter: quoted, so commas and brackets in a name are text */
const quoted = (v: string) => `"${v.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
/** "contains this text", with the wildcard characters of the typed text taken literally */
const contains = (v: string) => quoted(`%${v.replace(/[\\%_]/g, (c) => `\\${c}`)}%`)

export default function Sales() {
  const { t, lang } = useT()
  const s = useSession()
  const tenant = s.tenant!
  const confirm = useConfirm()
  const tz = shopTz(s.branch?.timezone)
  const [params] = useSearchParams()
  const [from, setFrom] = useState(today())
  const [to, setTo] = useState(today())
  const [q, setQ] = useState(() => params.get('q') ?? '')
  const [term, setTerm] = useState(() => (params.get('q') ?? '').trim())
  // a link to one invoice (from a customer statement, the search palette) must find it whatever its date
  const [allDates, setAllDates] = useState(() => Boolean(params.get('q')))
  const [status, setStatus] = useState('')
  const [cashier, setCashier] = useState('')
  const [cashiers, setCashiers] = useState<{ user_id: string; display_name: string }[]>([])
  const [cashErr, setCashErr] = useState(false)
  const [rows, setRows] = useState<Row[]>([])
  const [total, setTotal] = useState(0)
  const [state, setState] = useState<'loading' | 'ready' | 'failed'>('loading')
  const [err, setErr] = useState<string | null>(null)
  const [more, setMore] = useState(false)
  const [open, setOpen] = useState<Sale | null>(null)
  const [opening, setOpening] = useState<string | null>(null)
  const [openErr, setOpenErr] = useState<string | null>(null)
  const outbox = useOutbox()
  const branchId = s.branch?.id
  const allBranches = s.can('reports.all')
  const seq = useRef(0)

  useEffect(() => { const id = window.setTimeout(() => setTerm(q.trim()), 300); return () => clearTimeout(id) }, [q])
  useEffect(() => {
    void supabase.from('memberships').select('user_id, display_name').eq('tenant_id', tenant.id).order('display_name')
      .then(({ data, error }) => { setCashErr(Boolean(error)); if (!error) setCashiers((data ?? []) as { user_id: string; display_name: string }[]) })
  }, [tenant.id])

  /** One page of invoices, newest first. Every filter is applied by the server, so a match on an older page is still found. */
  const fetchPage = useCallback(async (offset: number) => {
    let query = supabase.from('sales').select('*, customer:customers!sales_customer_id_fkey(id, name, phone)', { count: 'exact' }).eq('tenant_id', tenant.id)
    // the shop's calendar day, not the device's and not UTC
    if (!allDates) query = query.gte('created_at', zoned(from, '00:00', tz).toISOString()).lt('created_at', zoned(dayAfter(to), '00:00', tz).toISOString())
    if (branchId && !allBranches) query = query.eq('branch_id', branchId)
    if (status) query = query.eq('status', status)
    if (cashier) query = query.eq('created_by', cashier)
    if (term) {
      // customers by name or phone first, then invoices by number or by one of those customers
      let ids: string[] = []
      if (term.length >= 2) {
        const digits = term.replace(/\D/g, '')
        const { data: cs, error: ce } = await supabase.from('customers').select('id').eq('tenant_id', tenant.id)
          .or(`name.ilike.${contains(term)},phone.ilike.${contains(term)}${digits.length >= 4 && digits !== term ? `,phone.ilike.${contains(digits)}` : ''}`).limit(100)
        if (ce) return { error: ce.message }
        ids = ((cs ?? []) as { id: string }[]).map((x) => x.id)
      }
      query = query.or(`number.ilike.${contains(term)}${ids.length ? `,customer_id.in.(${ids.join(',')})` : ''}`)
    }
    const { data, error, count } = await query.order('created_at', { ascending: false }).order('id', { ascending: false }).range(offset, offset + PAGE - 1)
    if (error) return { error: error.message }
    return { rows: (data ?? []) as Row[], count: count ?? 0 }
  }, [tenant.id, from, to, tz, allDates, branchId, allBranches, status, cashier, term])

  const load = useCallback(async () => {
    const me = ++seq.current
    setState('loading'); setErr(null)
    const r = await fetchPage(0)
    if (me !== seq.current) return   // a newer search has started
    if ('error' in r) { setErr(friendly(r.error ?? '')); setState('failed'); return }
    setRows(r.rows); setTotal(r.count); setState('ready')
  }, [fetchPage])
  useEffect(() => { void load() }, [load])

  async function loadMore() {
    if (more) return
    const me = seq.current
    setMore(true); setErr(null)
    const r = await fetchPage(rows.length)
    setMore(false)
    if (me !== seq.current) return
    if ('error' in r) { setErr(friendly(r.error ?? '')); return }
    setRows((cur) => [...cur, ...r.rows.filter((x) => !cur.some((y) => y.id === x.id))]); setTotal(r.count)
  }

  async function openSale(id: string) {
    if (opening) return
    setOpening(id); setOpenErr(null)
    try { setOpen(await rpc<Sale>('sale_json', { p_sale: id })) }
    catch (e) { const p = parseError(e); setOpenErr(t(p.kind === 'message' ? p.message : 'Not allowed')) }
    finally { setOpening(null) }
  }

  const when = (iso: string) => new Date(iso).toLocaleString(dateLocale(), { timeZone: tz })

  return (
    <div className="page">
      <h1>{t('Sales')}</h1>
      {outbox.length > 0 && <Waiting entries={outbox} tz={tz} onChanged={load} />}
      <div className="filters">
        <label className="field"><span>{t('From')}</span><input id="sales-from" type="date" value={from} max={to} disabled={allDates} onChange={(e) => { const v = e.target.value || today(); setFrom(v); if (v > to) setTo(v) }} /></label>
        <label className="field"><span>{t('To')}</span><input id="sales-to" type="date" value={to} disabled={allDates} onChange={(e) => { const v = e.target.value || today(); setTo(v); if (v < from) setFrom(v) }} /></label>
        <label className="field grow"><span>{t('Search number, customer or phone')}</span><input id="sales-q" type="search" value={q} onChange={(e) => setQ(e.target.value)} /></label>
        <label className="field"><span>{t('Status')}</span>
          <select id="sales-status" value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="">{t('All')}</option>{STATUSES.map(([k, label]) => <option key={k} value={k}>{t(label)}</option>)}
          </select></label>
        <label className="field"><span>{t('Cashier')}</span>
          <select id="sales-cashier" value={cashier} onChange={(e) => setCashier(e.target.value)}>
            <option value="">{t('All')}</option>{cashiers.map((c) => <option key={c.user_id} value={c.user_id}>{c.display_name}</option>)}
          </select></label>
        <label className="check"><input id="sales-alldates" type="checkbox" checked={allDates} onChange={(e) => setAllDates(e.target.checked)} />{t('All dates')}</label>
      </div>
      {cashErr && <p className="muted small" role="status">{t('The list of cashiers could not be loaded, so that filter is empty for now.')}</p>}
      {openErr && <p className="error" role="alert">{t('This invoice could not be opened.')} {openErr}</p>}
      {opening && <p className="muted small" role="status">{t('Opening the invoice…')}</p>}
      {state === 'failed' ? (
        <div className="stack tight"><p className="error" role="alert">{t('The sales could not be loaded.')} {err ? t(err) : ''}</p>
          <div className="row"><button onClick={() => void load()}>{t('Try again')}</button></div></div>
      ) : state === 'loading' && rows.length === 0 ? <p className="muted" role="status">{t('Loading…')}</p>
        : rows.length === 0 ? (
          <div className="stack tight">
            <Empty title={term || status || cashier ? t('No invoice matches these filters') : t('No sales in this period')}
                   hint={term && !allDates ? t('Only the chosen dates were searched.') : undefined} />
            {term && !allDates && <div className="row"><button id="sales-search-all" onClick={() => setAllDates(true)}>{t('Search all dates')}</button></div>}
          </div>
        ) : (
          <>
            <div className="table-wrap"><table className="list" aria-busy={state === 'loading'}>
              <thead><tr><th>{t('Number')}</th><th>{t('Time')}</th><th>{t('Customer')}</th><th>{t('Type')}</th><th>{t('Status')}</th><th className="num">{t('Total')}</th><th className="num">{t('Balance due')}</th></tr></thead>
              <tbody>{rows.map((r) => {
                const due = r.doc_type === 'invoice' ? r.total - r.paid_total - r.refunded_total : 0
                return (
                  <tr key={r.id} tabIndex={0} onClick={() => void openSale(r.id)} onKeyDown={(e) => { if (e.key === 'Enter') void openSale(r.id) }}>
                    <td className="mono">{r.number}</td><td>{when(r.created_at)}</td>
                    <td>{r.customer ? <>{r.customer.name}{r.customer.phone && <span className="muted small"> · {r.customer.phone}</span>}</> : <span className="muted">—</span>}</td>
                    <td>{r.doc_type === 'invoice' ? t('Invoice') : t('Credit note')}</td>
                    <td><span className={`pill ${r.status}`}>{t(r.status)}</span></td>
                    <td className="num">{fmt(r.total, tenant, lang)}</td>
                    <td className="num">{due > 0 ? fmt(due, tenant, lang) : '—'}</td>
                  </tr>)
              })}</tbody>
            </table></div>
            {total > rows.length && (
              <div className="row wrap">
                <span className="amber-note" role="status">{t('Showing the newest {n} of {total}. Narrow the dates or search to find an older one.', { n: rows.length, total })}</span>
                <button id="sales-more" disabled={more} onClick={() => void loadMore()}>{more ? t('Please wait…') : t('Load more')}</button>
              </div>)}
            {err && <p className="error" role="alert">{t(err)}</p>}
          </>
        )}
      {open && <SaleDetail sale={open} tz={tz} onClose={() => setOpen(null)} onChanged={async (id) => { await load(); await openSale(id) }} />}
      {confirm.element}
    </div>
  )
}

/** Sales made on this device without internet that have not reached the cloud. */
function Waiting({ entries, tz, onChanged }: { entries: OutboxEntry[]; tz: string; onChanged: () => Promise<void> }) {
  const { t, lang } = useT()
  const s = useSession()
  const online = useOnline()
  const me = s.session!.user.id
  const approval = useApproval()
  const [removing, setRemoving] = useState<OutboxEntry | null>(null)
  const [reason, setReason] = useState('')
  const [syncing, setSyncing] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const isMine = (e: OutboxEntry) => !e.user_id || e.user_id === me
  const why = (e: OutboxEntry) => (e.error?.startsWith('approval') || e.error?.startsWith('denied') ? t('Needs a manager PIN') : e.error && t(e.error))

  async function sync() {
    if (syncing) return
    setSyncing(true); setMsg(null)
    try {
      const r = await flushOutbox()
      setMsg(r.failed ? { ok: false, text: t('{n} could not be sent. The reason is shown beside each one.', { n: r.failed }) } : { ok: true, text: t('{n} sent', { n: r.sent }) })
      await onChanged()
    } catch { setMsg({ ok: false, text: t('Sync failed. Try again.') }) }
    finally { setSyncing(false) }
  }
  async function send(e: OutboxEntry) {
    const note = isMine(e) ? undefined : t('Sold offline by {name}', { name: e.user_name ?? '?' })
    if (await approval.run((pin) => sendEntry(e, pin, note))) await onChanged()
  }
  async function remove(e: OutboxEntry) {
    const ok = await approval.run(async () => {
      await rpc('discard_offline_sale', { p_branch: e.payload.branch_id, p_client_id: e.client_id, p_amount: e.total ?? null, p_reason: reason.trim(), p_meta: { payload: e.payload, sold_by: e.user_name, error: e.error } })
      await dropOutboxEntry(e.client_id); return true
    })
    if (ok) { setRemoving(null); setReason('') }
  }
  return (
    <section className="card warn">
      <h2>{t('Waiting to sync')} ({entries.length})</h2>
      <ul className="plain">{entries.map((e) => (
        <li key={e.client_id} className="row between wrap" data-waiting>
          <span>{new Date(e.created_at).toLocaleString(dateLocale(), { timeZone: tz })} · OFF-{e.client_id.slice(0, 8).toUpperCase()}{e.total != null && ` · ${fmt(e.total, s.tenant!, lang)}`}
            {!isMine(e) && <> · {t('Sold by {name}. It is sent when they sign in on this device.', { name: e.user_name ?? '?' })}</>}
            {e.error && <em className="error"> · {why(e)}</em>}</span>
          {online && <span className="row">
            {(isMine(e) ? e.needs_approval : s.can('sale.cancel')) && <button className="small" onClick={() => void send(e)}>{isMine(e) ? t('Approve and send') : t('Send under my name')}</button>}
            {(e.error || !isMine(e)) && s.can('sale.cancel') && <button className="ghost small" onClick={() => { setRemoving(e); setReason('') }}>{t('Discard')}</button>}
          </span>}
        </li>))}
      </ul>
      {approval.error && <p className="error">{approval.error}</p>}
      <div className="row wrap"><button disabled={!online || syncing} onClick={() => void sync()}>{syncing ? t('Please wait…') : t('Sync now')}</button>
        {!online ? <span>{t('No internet yet. The sales stay on this device and sync when it is back.')}</span> : msg && <span className={msg.ok ? 'success' : 'error'} role="status">{msg.text}</span>}</div>
      {approval.dialog}
      {removing && (
        <Modal title={t('Remove this sale?')} onClose={() => setRemoving(null)}>
          <div className="stack">
            <p>{t('It will never reach your books. The removal, its amount and your reason are kept in the audit log.')}</p>
            <label className="field"><span>{t('Reason')}</span><input id="discard-reason" autoFocus value={reason} onChange={(x) => setReason(x.target.value)} /></label>
            <button className="danger" disabled={!reason.trim()} onClick={() => void remove(removing)}>{t('Remove sale')}</button>
          </div>
        </Modal>
      )}
    </section>
  )
}

function SaleDetail({ sale, tz, onClose, onChanged }: { sale: Sale; tz: string; onClose: () => void; onChanged: (id: string) => Promise<void> }) {
  const { t, lang } = useT()
  const s = useSession()
  const tenant = s.tenant!
  const d = tenant.currency_decimals
  const tax = taxLabel(tenant)
  const approval = useApproval()
  const confirm = useConfirm()
  const [mode, setModeRaw] = useState<null | 'refund' | 'cancel' | 'collect' | 'link' | 'exchange'>(null)
  const go = useNavigate()
  const [qty, setQty] = useState<Record<string, string>>({})
  const [tender, setTender] = useState<Tender>('cash')
  const [reason, setReason] = useState('')
  const [amount, setAmount] = useState('')
  const [busy, setBusy] = useState(false)
  const [copied, setCopied] = useState<string | null>(null)
  const [printing, setPrinting] = useState<ReceiptData | null>(null)
  // a tip left with this invoice (kept apart from the invoice itself)
  const [tip, setTip] = useState<{ amount: number; tender: string } | null>(null)
  useEffect(() => {
    let live = true
    setTip(null)
    if (sale.doc_type === 'invoice' && tenant.settings?.tips_enabled) void supabase.from('sale_tips').select('amount, tender').eq('sale_id', sale.id).maybeSingle().then(({ data }) => { if (live && data) setTip(data as { amount: number; tender: string }) })
    return () => { live = false }
  }, [sale.id, sale.doc_type, tenant.settings?.tips_enabled])
  const due = sale.doc_type === 'invoice' ? sale.total - sale.paid_total - sale.refunded_total : 0
  const shift = getShift(s.branch?.id, s.session?.user.id)
  const setMode = (m: typeof mode) => { approval.setError(null); setModeRaw(m) }

  /** the lines with a quantity typed, checked against what was sold; null (with the reason shown) when something is wrong */
  function pickedLines(): { line_id: string; qty: number; net: number; tax: number }[] | null {
    const out: { line_id: string; qty: number; net: number; tax: number }[] = []
    for (const l of sale.lines ?? []) {
      const raw = (qty[l.id] ?? '').trim()
      if (!raw) continue
      const n = parseQty(raw)
      if (!Number.isFinite(n)) { approval.setError(t('{name}: enter the quantity as a number', { name: l.name })); return null }
      if (n === 0) continue
      if (n > Number(l.qty)) { approval.setError(t('{name}: only {n} was sold on this invoice', { name: l.name, n: Number(l.qty) })); return null }
      // same rounding as the server: net and tax of the returned share
      out.push({ line_id: l.id, qty: n, net: Math.round(Number(l.net_amount) * n / Number(l.qty)), tax: Math.round(Number(l.tax_amount) * n / Number(l.qty)) })
    }
    return out
  }

  async function refund(cancel: boolean) {
    if (busy) return
    let lines: { line_id: string; qty: number }[] | undefined
    if (!cancel) {
      const picked = pickedLines()
      if (!picked) return
      if (!picked.length) { approval.setError(t('Choose at least one line to refund')); return }
      lines = picked.map((x) => ({ line_id: x.line_id, qty: x.qty }))
    } else if (!(await confirm({ title: t('Cancel invoice {n}?', { n: sale.number }), body: t('The whole invoice is reversed with a credit note and the amount goes back to the customer. This cannot be undone.'), confirmLabel: t('Cancel invoice'), danger: true }))) return
    const client_id = uuid()
    setBusy(true)
    try {
      const r = await approval.run((pin) => rpc<Sale>('refund_sale', { p: { sale_id: sale.id, client_id, tender, reason: reason.trim(), cancel, lines, shift_id: shift, approver_pin: pin ?? null } }))
      // cash goes back to the customer: the drawer on this device's printer opens
      if (r && tender === 'cash') void openDrawer(client_id)
      if (r) { setModeRaw(null); await onChanged(sale.id) }
    } finally { setBusy(false) }
  }
  /** Exchange: choose what comes back, then sell the new items at the till; the returned value pays for them. */
  function exchange() {
    const picked = pickedLines()
    if (!picked) return
    if (!picked.length) { approval.setError(t('Choose at least one line to return')); return }
    const credit = picked.reduce((a, x) => a + x.net + x.tax, 0)
    go('/pos', { state: { checkout: { lines: [], customer: sale.customer ?? null, label: `${t('Exchange')} · ${sale.number}`,
      exchange: { sale_id: sale.id, number: sale.number, credit, reason: reason.trim(), lines: picked.map((x) => ({ line_id: x.line_id, qty: x.qty })) } } } })
  }
  /** the amount typed for a payment or a payment link: above zero and not above what is still owed */
  function validAmount(): number | null {
    const v = toMinor(amount, d)
    if (!amount.trim() || !Number.isFinite(v)) { approval.setError(t('Enter a valid amount')); return null }
    if (v <= 0) { approval.setError(t('Enter an amount above zero')); return null }
    if (v > due) { approval.setError(t('The amount cannot be more than what is still owed: {v}', { v: fmt(due, tenant, lang) })); return null }
    return v
  }
  async function collect() {
    if (busy) return
    const v = validAmount(); if (v === null) return
    setBusy(true)
    try {
      const r = await approval.run(() => rpc<Sale>('receive_payment', { p_sale: sale.id, p_tender: tender, p_amount: v, p_reference: null, p_shift: shift }))
      if (r && tender === 'cash') void openDrawer(uuid())
      if (r) { setModeRaw(null); await onChanged(sale.id) }
    } finally { setBusy(false) }
  }
  async function link() {
    if (busy) return
    const v = validAmount(); if (v === null) return
    setBusy(true)
    try {
      const r = await approval.run(() => rpc('create_payment_link', { p_sale: sale.id, p_amount: v }))
      if (r) { setModeRaw(null); await onChanged(sale.id) }
    } finally { setBusy(false) }
  }
  const copy = (url: string) => { void copyText(url).then((ok) => setCopied(ok ? url : `!${url}`)) }

  const receipt: ReceiptData = {
    number: sale.number, doc_type: sale.doc_type, created_at: sale.created_at, copy: true,
    lines: (sale.lines ?? []).map((l) => ({ name: l.name, qty: l.qty, line_total: l.line_total })),
    subtotal: sale.subtotal, tax_total: sale.tax_total, total: sale.total, discount_total: sale.discount_total,
    payments: (sale.payments ?? []).map((p) => ({ tender: p.tender, amount: p.amount, status: p.status })),
    customer: sale.customer ?? null, reason: sale.reason, tip,
  }

  return (
    <Modal title={`${sale.doc_type === 'invoice' ? t('Invoice') : t('Credit note')} ${sale.number}`} onClose={onClose} wide>
      <div className="stack">
        <div className="row between wrap">
          <span className={`pill ${sale.status}`}>{t(sale.status)}</span>
          <span className="muted">{new Date(sale.created_at).toLocaleString(dateLocale(), { timeZone: tz })}{sale.customer ? ` · ${sale.customer.name}` : ''}</span>
        </div>
        {sale.reason && <p className="muted">{t('Reason')}: {sale.reason}</p>}
        <div className="table-wrap"><table className="list">
          <thead><tr><th>{t('Item')}</th><th className="num">{t('Qty')}</th><th className="num">{t('Price')}</th><th className="num">{tax}</th><th className="num">{t('Total')}</th>{(mode === 'refund' || mode === 'exchange') && <th>{mode === 'exchange' ? t('Return qty') : t('Refund qty')}</th>}</tr></thead>
          <tbody>{(sale.lines ?? []).map((l) => (
            <tr key={l.id}><td>{l.name}</td><td className="num">{Number(l.qty)}</td><td className="num">{num(l.unit_price, d)}</td>
              <td className="num">{num(l.tax_amount, d)}</td><td className="num">{num(l.line_total, d)}</td>
              {(mode === 'refund' || mode === 'exchange') && <td><input id={`rq-${l.id}`} className="qty-in" inputMode="decimal" value={qty[l.id] ?? ''} onChange={(e) => { setQty({ ...qty, [l.id]: e.target.value }); approval.setError(null) }} /></td>}
            </tr>))}</tbody>
        </table></div>
        <dl className="dl">
          <dt>{t('Subtotal excl. {tax}', { tax })}</dt><dd>{fmt(sale.subtotal, tenant, lang)}</dd>
          <dt>{tax}</dt><dd>{fmt(sale.tax_total, tenant, lang)}</dd>
          <dt>{t('Total')}</dt><dd><b>{fmt(sale.total, tenant, lang)}</b></dd>
          {sale.refunded_total > 0 && <><dt>{t('Refunded')}</dt><dd>{fmt(sale.refunded_total, tenant, lang)}</dd></>}
          {due > 0 && <><dt>{t('Balance due')}</dt><dd className="bad">{fmt(due, tenant, lang)}</dd></>}
        </dl>
        <ul className="plain">{(sale.payments ?? []).map((p) => (
          <li key={p.id}>{tenderLabel(p.tender, lang)} · {fmt(p.amount, tenant, lang)} · {t(p.status)}{p.reference ? ` · ${p.reference}` : ''}</li>))}
          {tip && <li id="sale-tip">{t('Tip')} · {tenderLabel(tip.tender, lang)} · {fmt(tip.amount, tenant, lang)}</li>}</ul>
        {sale.doc_type === 'invoice' && (sale as Sale & { public_token?: string }).public_token && <ReceiptShare token={(sale as Sale & { public_token?: string }).public_token!} phone={sale.customer?.phone ?? ''} />}
        {(sale.links ?? []).filter((k) => k.status === 'pending').map((k) => {
          const url = `${publicAppUrl}/pay/${k.token}`
          return (
            <div key={k.token} className="linkbox"><code>{url}</code>
              <button onClick={() => copy(url)}>{t('Copy link')}</button>
              {copied === url && <span className="success small" role="status">{t('Copied')}</span>}
              {copied === `!${url}` && <span className="error small" role="alert">{t('Could not copy. Select the link and copy it by hand.')}</span>}</div>)
        })}

        {mode === 'exchange' && (
          <div className="card stack">
            <label className="field"><span>{t('Reason (required)')}</span><input id="exchange-reason" value={reason} onChange={(e) => setReason(e.target.value)} /></label>
            <p className="muted small">{t('Enter what the customer returns, then add the new items at the till. The returned value pays for them; any difference is paid or given back in cash.')}</p>
            <button className="primary" disabled={!reason.trim()} onClick={exchange}>{t('Continue to the till')}</button>
          </div>
        )}
        {mode && mode !== 'link' && mode !== 'collect' && mode !== 'exchange' && (
          <div className="card stack">
            <label className="field"><span>{t('Refund to')}</span>
              <select id="refund-tender" value={tender} onChange={(e) => setTender(e.target.value as Tender)}>
                {(['cash', 'card', 'store_credit', 'on_account', 'bank_transfer'] as Tender[]).map((x) => <option key={x} value={x}>{tenderLabel(x, lang)}</option>)}
              </select></label>
            <label className="field"><span>{t('Reason (required)')}</span><input id="refund-reason" value={reason} onChange={(e) => setReason(e.target.value)} /></label>
            <p className="muted small">{t('A credit note is issued. The original invoice is never edited or deleted.')}</p>
            <button className="primary" disabled={!reason.trim() || busy} onClick={() => void refund(mode === 'cancel')}>{busy ? t('Please wait…') : mode === 'cancel' ? t('Cancel invoice') : t('Issue refund')}</button>
          </div>
        )}
        {(mode === 'collect' || mode === 'link') && (
          <div className="card stack">
            {mode === 'collect' && <label className="field"><span>{t('Payment method')}</span>
              <select id="collect-tender" value={tender} onChange={(e) => setTender(e.target.value as Tender)}>
                {(['cash', 'card', 'bank_transfer', 'other'] as Tender[]).map((x) => <option key={x} value={x}>{tenderLabel(x, lang)}</option>)}
              </select></label>}
            <label className="field"><span>{t('Amount')}</span><input id="collect-amount" inputMode="decimal" value={amount} onChange={(e) => { setAmount(e.target.value); approval.setError(null) }} /></label>
            <button className="primary" disabled={busy} onClick={() => void (mode === 'collect' ? collect() : link())}>{busy ? t('Please wait…') : mode === 'collect' ? t('Record payment') : t('Create payment link')}</button>
          </div>
        )}
        {approval.error && <p className="error" role="alert">{approval.error}</p>}
        <div className="row end wrap">
          <button onClick={() => setPrinting(receipt)}>{t('Reprint (COPY)')}</button>
          {sale.doc_type === 'invoice' && sale.status !== 'cancelled' && sale.status !== 'refunded' && <>
            {due > 0 && <button onClick={() => { setMode('collect'); setTender('cash'); setAmount(num(due, d)) }}>{t('Receive payment')}</button>}
            {due > 0 && sale.customer_id && <button onClick={() => { setMode('link'); setAmount(num(due, d)) }}>{t('Send payment link')}</button>}
            <button onClick={() => { setMode('refund'); setTender(due > 0 ? 'on_account' : 'cash') }}>{t('Refund items')}</button>
            {due <= 0 && shift && <button onClick={() => setMode('exchange')}>{t('Exchange')}</button>}
            <button className="danger" onClick={() => { setMode('cancel'); setTender(due > 0 ? 'on_account' : 'cash') }}>{t('Cancel invoice')}</button>
          </>}
        </div>
      </div>
      {approval.dialog}
      {confirm.element}
      {printing && <PrintReceipt data={printing} tenant={tenant} branch={s.branch} onDone={() => setPrinting(null)} />}
    </Modal>
  )
}
