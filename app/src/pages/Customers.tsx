import { useSearchParams } from 'react-router-dom'
import { useCallback, useEffect, useState } from 'react'
import { useConfirm } from '../components/Confirm'
import { Statement } from '../components/Statement'
import { Empty, Modal, useApproval } from '../components/ui'
import { loc, useT } from '../lib/i18n'
import { fmt, num, toMinor } from '../lib/money'
import { useSession } from '../lib/session'
import { friendly, rpc, supabase } from '../lib/supabase'
import { partsIn, shopTz, today } from '../lib/tz'
import type { Customer, CustomerPackage } from '../lib/types'
import { parseError } from '../lib/supabase'

const LOAD_FAILED = 'Could not load this. Check the connection and try again.'

export default function Customers() {
  const { t, lang } = useT()
  const s = useSession()
  const tenant = s.tenant!
  const [rows, setRows] = useState<Customer[]>([])
  const [bal, setBal] = useState<Record<string, number>>({})
  const [q, setQ] = useState('')
  const [edit, setEdit] = useState<Partial<Customer> | null>(null)
  const [view, setView] = useState<Customer | null>(null)
  const [tab, setTab] = useState<'customers' | 'gift'>('customers')
  const [tagF, setTagF] = useState('')
  const [bdays, setBdays] = useState(false)
  const [loadFailed, setLoadFailed] = useState(false)
  const [archived, setArchived] = useState(false)
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null)
  const confirm = useConfirm()
  const [params, setParams] = useSearchParams()
  const month = today().slice(5, 7)   // the shop's month, for birthdays
  useEffect(() => {
    const c = params.get('c'), n = params.get('new')
    if (n) { setEdit({ credit_limit: 0 }); setParams({}, { replace: true }) }
    if (c) void supabase.from('customers').select('*').eq('id', c).maybeSingle().then(({ data, error }) => { if (data) setView(data as Customer); else if (error) setLoadFailed(true); setParams({}, { replace: true }) })
  }, [params, setParams])

  const load = useCallback(async () => {
    let query = supabase.from('customers').select('*').eq('tenant_id', tenant.id).eq('is_active', !archived).order('name').limit(300)
    if (q) query = query.or(`name.ilike.%${q.replace(/[%,()]/g, '')}%,phone.ilike.%${q.replace(/[%,()]/g, '')}%`)
    const { data, error } = await query
    if (error) { setLoadFailed(true); return }
    const list = (data ?? []) as Customer[]
    setRows(list)
    const b: Record<string, number> = {}
    let failed = false
    // a balance that could not be read shows "—", never a zero
    await Promise.all(list.filter((c) => c.credit_limit > 0).map(async (c) => { try { b[c.id] = await rpc<number>('customer_balance', { p_customer: c.id }) } catch { failed = true } }))
    setBal(b); setLoadFailed(failed)
  }, [tenant.id, q, archived])
  useEffect(() => { void load() }, [load])
  async function act(fn: string, args: Record<string, unknown>, done: string) {
    try { await rpc(fn, args); setView(null); setNote({ ok: true, text: t(done) }); await load() }
    catch (e) { const p = parseError(e); setView(null); setNote({ ok: false, text: t(p.kind === 'message' ? p.message : 'Not allowed') }) }
  }
  async function setActive(c: Customer, active: boolean) {
    setNote(null)
    if (!active && !(await confirm({ title: t('Archive {name}?', { name: c.name }), confirmLabel: t('Archive'),
      body: t('They leave the customer lists and the till. Their sales and statement stay, and a new sale, order or booking brings them back.') }))) return
    await act('archive_customer', { p_id: c.id, p_active: active }, active ? 'Customer restored.' : 'Customer archived.')
  }
  async function remove(c: Customer) {
    setNote(null)
    if (!(await confirm({ title: t('Delete {name} for good?', { name: c.name }), danger: true, confirmLabel: t('Delete'),
      body: t('Only a customer with no sales, orders, bookings or other records can be deleted. This cannot be undone.') }))) return
    await act('delete_customer', { p_id: c.id }, 'Customer deleted.')
  }
  // the form starts from what is saved now (the price list may have been changed on the customer card a moment ago)
  async function openEdit(c: Customer) {
    const { data } = await supabase.from('customers').select('*').eq('id', c.id).maybeSingle()
    setEdit((data as Customer | null) ?? c)
  }

  return (
    <div className="page">
      <div className="row between"><h1>{t('Customers')}</h1><button className="primary" onClick={() => setEdit({ credit_limit: 0 })}>{t('Add customer')}</button></div>
      {s.has('gift_cards') && <div className="tabs"><button className={tab === 'customers' ? 'on' : ''} onClick={() => setTab('customers')}>{t('Customers')}</button><button className={tab === 'gift' ? 'on' : ''} onClick={() => setTab('gift')}>{t('Gift cards')}</button></div>}
      {tab === 'gift' ? <GiftCards /> : <>
      <div className="row wrap"><input id="customers-q" className="search" placeholder={t('Search by name or phone')} value={q} onChange={(e) => setQ(e.target.value)} />
        <button className={`chipbtn ${bdays ? 'on' : ''}`} onClick={() => setBdays(!bdays)}>{t('Birthdays this month')}</button>
        <button id="customers-archived" className={`chipbtn ${archived ? 'on' : ''}`} aria-pressed={archived} onClick={() => setArchived(!archived)}>{t('Archived')}</button>
        {[...new Set(rows.flatMap((c) => c.tags ?? []))].map((g) => <button key={g} className={`chipbtn ${tagF === g ? 'on' : ''}`} onClick={() => setTagF(tagF === g ? '' : g)}>#{g}</button>)}</div>
      {loadFailed && <p className="error" role="alert">{t(LOAD_FAILED)} <button className="ghost small" onClick={() => void load()}>{t('Try again')}</button></p>}
      {note && <p className={note.ok ? 'success' : 'error'} role={note.ok ? 'status' : 'alert'}>{note.text}</p>}
      {rows.length === 0 ? (loadFailed ? null : <Empty title={q ? t('No customer matches this search.') : archived ? t('No archived customers.') : t('No customers yet.')} />) : (
        <div className="table-wrap"><table className="list">
          <thead><tr><th>{t('Name')}</th><th>{t('Phone')}</th><th className="num">{t('Credit limit')}</th><th className="num">{t('Balance owed')}</th><th /></tr></thead>
          <tbody>{rows.filter((c) => (!tagF || c.tags?.includes(tagF)) && (!bdays || (c.birthday ?? '').slice(5, 7) === month)).map((c) => (
            <tr key={c.id} tabIndex={0} className="clickable" onClick={() => setView(c)}><td>{c.name}{c.tags?.map((g) => <span key={g} className="tag">#{g}</span>)}{c.birthday && c.birthday.slice(5, 7) === month && <span className="tag promo">🎂 {c.birthday.slice(8, 10)}/{c.birthday.slice(5, 7)}</span>}</td><td className="mono">{c.phone}</td><td className="num">{c.credit_limit ? fmt(c.credit_limit, tenant, lang) : '—'}</td>
              <td className={`num ${(bal[c.id] ?? 0) > 0 ? 'bad' : ''}`}>{bal[c.id] != null ? fmt(bal[c.id], tenant, lang) : '—'}</td>
              <td>{s.can('customers.manage') && (archived ? <button className="ghost small" data-restore={c.id} onClick={(e) => { e.stopPropagation(); void setActive(c, true) }}>{t('Restore')}</button>
                : <button className="ghost small" onClick={(e) => { e.stopPropagation(); void openEdit(c) }}>{t('Edit')}</button>)}</td></tr>))}</tbody>
        </table></div>
      )}
      </>}
      {view && <CustomerCard c={view} onClose={() => setView(null)} onEdit={() => { void openEdit(view); setView(null) }} onActive={(a) => void setActive(view, a)} onDelete={() => void remove(view)} />}
      {edit && <CustomerForm c={edit} onClose={() => setEdit(null)} onSaved={async () => { setEdit(null); await load() }} />}
      {confirm.element}
    </div>
  )
}

function CustomerForm({ c, onClose, onSaved }: { c: Partial<Customer>; onClose: () => void; onSaved: () => void }) {
  const { t, lang } = useT()
  const s = useSession()
  const d = s.tenant!.currency_decimals
  // changing a saved customer, their credit limit and their price list all need "Manage customers" in the database
  const manage = s.can('customers.manage')
  const [f, setF] = useState({ name: c.name ?? '', phone: c.phone ?? '', email: c.email ?? '', address: c.address ?? '', credit_limit: num(c.credit_limit ?? 0, d),
    birthday: c.birthday ?? '', tags: (c.tags ?? []).join(', '), preferences: c.preferences ?? '', price_list_id: c.price_list_id ?? '' })
  const [lists, setLists] = useState<{ id: string; name: string; name_ar: string | null }[]>([])
  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    if (manage) void supabase.from('price_lists').select('id, name, name_ar').eq('tenant_id', s.tenant!.id).eq('is_active', true).order('name').then(({ data }) => setLists(data ?? []))
  }, [manage, s.tenant])
  async function save(e: React.FormEvent) {
    e.preventDefault()
    if (busy) return
    if (!f.name.trim()) { setErr(t('Enter the customer name')); return }
    const limit = toMinor(f.credit_limit.trim() || '0', d)
    if (manage && (!Number.isFinite(limit) || limit < 0)) { setErr(t('Enter a valid amount')); return }
    if (f.birthday && f.birthday > today()) { setErr(t('The birthday cannot be in the future')); return }
    const row = { tenant_id: s.tenant!.id, name: f.name.trim(), phone: f.phone.trim() || null, email: f.email.trim() || null, address: f.address.trim() || null,
      birthday: f.birthday || null, tags: [...new Set(f.tags.split(/[,،]/).map((x) => x.trim().replace(/^#/, '')).filter(Boolean))], preferences: f.preferences.trim() || null,
      ...(manage ? { credit_limit: limit, price_list_id: f.price_list_id || null } : {}) }
    setErr(null); setBusy(true)
    // .select() after an update: no row back means the database refused it without raising an error
    const r = c.id ? await supabase.from('customers').update(row).eq('id', c.id).select('id').maybeSingle() : await supabase.from('customers').insert(row).select('id').single()
    if (r.error && row.phone && /duplicate key value.*customers.*phone/.test(r.error.message)) {
      // the number may belong to someone who was archived and is no longer on the list
      const { data: old } = await supabase.from('customers').select('name, is_active').eq('tenant_id', s.tenant!.id).eq('phone', row.phone).maybeSingle()
      if (old && old.is_active === false) { setBusy(false); setErr(t('This phone number belongs to {name}, who is archived. Open Archived to bring them back.', { name: old.name })); return }
    }
    setBusy(false)
    if (r.error) { setErr(t(friendly(r.error.message))); return }
    if (!r.data) { setErr(t('Not allowed')); return }
    onSaved()
  }
  return (
    <Modal title={c.id ? t('Edit customer') : t('Add customer')} onClose={onClose}>
      <form className="stack" onSubmit={save}>
        <label className="field"><span>{t('Name')}</span><input id="c-name" required value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></label>
        <label className="field"><span>{t('Phone')}</span><input id="c-phone" inputMode="tel" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} placeholder="+965…" /></label>
        <label className="field"><span>{t('E-mail')}</span><input id="c-email" type="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></label>
        <label className="field"><span>{t('Delivery address')}</span><textarea id="c-address" rows={2} value={f.address} onChange={(e) => setF({ ...f, address: e.target.value })} /></label>
        <label className="field"><span>{t('Birthday')}</span><input id="c-birthday" type="date" max={today()} value={f.birthday} onChange={(e) => setF({ ...f, birthday: e.target.value })} /></label>
        <label className="field"><span>{t('Tags (e.g. VIP, corporate)')}</span><input id="c-tags" value={f.tags} onChange={(e) => setF({ ...f, tags: e.target.value })} /></label>
        <label className="field"><span>{t('Preferences (sizes, favourite items, allergies)')}</span><textarea id="c-pref" rows={2} value={f.preferences} onChange={(e) => setF({ ...f, preferences: e.target.value })} /></label>
        {manage && <label className="field"><span>{t('Credit limit (0 = no credit sales)')}</span><input id="c-limit" inputMode="decimal" value={f.credit_limit} onChange={(e) => setF({ ...f, credit_limit: e.target.value })} /></label>}
        {manage && lists.length > 0 && <label className="field"><span>{t('Price list')}</span>
          <select id="c-pricelist" value={f.price_list_id} onChange={(e) => setF({ ...f, price_list_id: e.target.value })}><option value="">{t('Standard prices')}</option>
            {lists.map((l) => <option key={l.id} value={l.id}>{lang === 'ar' && l.name_ar ? l.name_ar : l.name}</option>)}</select></label>}
        {err && <p className="error" role="alert">{err}</p>}
        <div className="row end"><button type="button" className="ghost" onClick={onClose}>{t('Cancel')}</button><button id="c-save" className="primary" disabled={busy}>{t('Save')}</button></div>
      </form>
    </Modal>
  )
}

/** One customer: points, prepaid packages and memberships (with check-in), gift cards. */
function CustomerCard({ c, onClose, onEdit, onActive, onDelete }: { c: Customer; onClose: () => void; onEdit: () => void; onActive: (active: boolean) => void; onDelete: () => void }) {
  const { t, lang } = useT()
  const s = useSession()
  const tn = s.tenant!
  const [pkgs, setPkgs] = useState<(CustomerPackage & { visits?: number })[]>([])
  const [points, setPoints] = useState<number | null>(null)
  const [cards, setCards] = useState<{ code: string; balance: number; status: string; expires_on: string | null }[]>([])
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const [tab, setTab] = useState<'overview' | 'statement' | 'purchases'>('overview')
  const [loadFailed, setLoadFailed] = useState(false)
  const [busy, setBusy] = useState(false)
  const canMoney = s.can('payments.receive') || s.can('customers.manage') || s.can('finance.view')
  const load = useCallback(async () => {
    const [p, g] = await Promise.all([
      supabase.from('customer_packages').select('*, package_uses(count)').eq('customer_id', c.id).order('created_at', { ascending: false }),
      supabase.from('gift_cards').select('code, balance, status, expires_on').eq('customer_id', c.id),
    ])
    if (!p.error) setPkgs(((p.data ?? []) as (CustomerPackage & { package_uses: { count: number }[] })[]).map((x) => ({ ...x, visits: x.package_uses?.[0]?.count ?? 0 })))
    if (!g.error) setCards(g.data ?? [])
    let failed = Boolean(p.error || g.error)
    if (s.has('loyalty')) setPoints(await rpc<number>('customer_points', { p_customer: c.id }).catch(() => { failed = true; return null }))
    setLoadFailed(failed)
  }, [c.id, s])
  useEffect(() => { void load() }, [load])
  async function checkIn(id: string) {
    if (busy) return
    setMsg(null); setBusy(true)
    try { const r = await rpc<{ visits: number; expires_on: string }>('use_membership', { p_id: id }); setMsg({ ok: true, text: t('Checked in · visit {n} · valid until {d}', { n: r.visits, d: r.expires_on }) }); await load() }
    catch (e) { const p = parseError(e); setMsg({ ok: false, text: p.kind === 'message' ? t(p.message) : t('Not allowed') }) }
    finally { setBusy(false) }
  }
  return (
    <Modal title={c.name} onClose={onClose} wide>
      <div className="tabs" role="tablist">{(['overview', 'statement', 'purchases'] as const).filter((x) => x === 'overview' || canMoney).map((x) => (
        <button key={x} role="tab" aria-selected={tab === x} className={tab === x ? 'on' : ''} onClick={() => setTab(x)}>{t(x === 'overview' ? 'Overview' : x === 'statement' ? 'Statement' : 'Purchases')}</button>))}</div>
      {tab === 'statement' && <Statement kind="ar" partyId={c.id} partyName={c.name} />}
      {tab === 'purchases' && <Purchases customerId={c.id} />}
      {tab === 'overview' && <div className="stack">
        <div className="row between wrap"><p className="muted">{c.is_active === false && <span className="tag">{t('Archived')}</span>} {[c.phone, c.email, c.address].filter(Boolean).join(' · ')}</p>
          {s.can('customers.manage') && <span className="row wrap">
            <button id="cust-edit" className="ghost small" onClick={onEdit}>{t('Edit')}</button>
            {c.is_active === false ? <button id="cust-restore" className="ghost small" onClick={() => onActive(true)}>{t('Restore')}</button>
              : <button id="cust-archive" className="ghost small" onClick={() => onActive(false)}>{t('Archive')}</button>}
            <button id="cust-delete" className="ghost small" onClick={onDelete}>{t('Delete')}</button></span>}</div>
        {loadFailed && <p className="error" role="alert">{t(LOAD_FAILED)} <button className="ghost small" onClick={() => void load()}>{t('Try again')}</button></p>}
        <CustomerTerms c={c} />
        {c.preferences && <p className="amber-note">{c.preferences}</p>}
        <ClientNotes customerId={c.id} />
        {points != null && <div className="kpi2"><span className="kpi2-label">{t('Loyalty points')}</span><b className="kpi2-value">{points}</b></div>}
        {pkgs.length > 0 && <>
          <h3 className="sub-h">{t('Packages and memberships')}</h3>
          <ul className="mod-list">{pkgs.map((p) => {
            const active = p.status === 'active' && p.expires_on >= today()
            return (
              <li key={p.id}><div><b>{p.name}</b><p className="muted small">{p.kind === 'unlimited' ? t('{n} visits', { n: p.visits ?? 0 }) : t('{u} of {n} sessions used', { u: p.sessions_used, n: p.sessions_total ?? 0 })} · {t('valid until {d}', { d: p.expires_on })}</p></div>
                {p.kind === 'unlimited' && active ? <button className="primary" disabled={busy} onClick={() => void checkIn(p.id)}>{t('Check in')}</button> : <span className={`pill ${active ? '' : 'muted-pill'}`}>{t(active ? 'Active' : p.status === 'used' ? 'Used' : 'Expired')}</span>}</li>)
          })}</ul></>}
        {cards.length > 0 && <>
          <h3 className="sub-h">{t('Gift cards')}</h3>
          <ul className="mod-list">{cards.map((g) => <li key={g.code}><span className="mono">{g.code}</span><b>{fmt(g.balance, tn, lang)}</b></li>)}</ul></>}
        {msg && <p className={msg.ok ? 'success' : 'error'} role="status">{msg.text}</p>}
        {pkgs.length === 0 && cards.length === 0 && points == null && !loadFailed && <p className="muted">{t('No packages, points or gift cards yet.')}</p>}
      </div>}
    </Modal>
  )
}

function GiftCards() {
  const { t, lang } = useT()
  const s = useSession()
  const tn = s.tenant!
  const [rows, setRows] = useState<{ id: string; code: string; initial: number; balance: number; status: string; expires_on: string | null; created_at: string }[]>([])
  const [q, setQ] = useState('')
  const [failed, setFailed] = useState(false)
  const tz = shopTz(s.branch?.timezone)
  useEffect(() => {
    let x = supabase.from('gift_cards').select('*').eq('tenant_id', tn.id).order('created_at', { ascending: false }).limit(300)
    if (q) x = x.ilike('code', `%${q.replace(/[%,()]/g, '')}%`)
    void x.then(({ data, error }) => { setFailed(Boolean(error)); if (!error) setRows(data ?? []) })
  }, [tn.id, q])
  const out = rows.filter((r) => r.status === 'active').reduce((a, r) => a + r.balance, 0)
  return (
    <section className="stack">
      <div className="kpi-row"><div className="kpi2"><span className="kpi2-label">{t('Cards')}</span><b className="kpi2-value">{rows.length}</b></div>
        <div className="kpi2"><span className="kpi2-label">{t('Outstanding balance (owed to card holders)')}</span><b className="kpi2-value">{fmt(out, tn, lang)}</b></div></div>
      <p className="muted small">{t('Sell a gift card from the till (Products → type “Gift card”). Customers pay with it by choosing “Gift card” and entering the code.')}</p>
      <input id="gc-q" className="search" placeholder={t('Search code')} value={q} onChange={(e) => setQ(e.target.value)} />
      {failed && <p className="error" role="alert">{t(LOAD_FAILED)}</p>}
      <div className="table-wrap"><table className="list">
        <thead><tr><th>{t('Code')}</th><th className="num">{t('Value')}</th><th className="num">{t('Balance')}</th><th>{t('Valid until')}</th><th>{t('Issued')}</th></tr></thead>
        <tbody>{rows.map((r) => <tr key={r.id}><td className="mono">{r.code}</td><td className="num">{fmt(r.initial, tn, lang)}</td><td className="num"><b>{fmt(r.balance, tn, lang)}</b></td><td>{r.expires_on ?? '—'}</td><td>{new Date(r.created_at).toLocaleDateString(lang === 'en' ? undefined : loc(lang), { timeZone: tz })}</td></tr>)}</tbody>
      </table></div>
    </section>
  )
}

/** Every invoice and credit note of this customer, newest first. */
function Purchases({ customerId }: { customerId: string }) {
  const { t, lang } = useT()
  const s = useSession()
  const tn = s.tenant!
  const [rows, setRows] = useState<{ id: string; number: string; doc_type: string; total: number; paid_total: number; refunded_total: number; status: string; created_at: string }[] | null>(null)
  const [failed, setFailed] = useState(false)
  const tz = shopTz(s.branch?.timezone)
  useEffect(() => {
    void supabase.from('sales').select('id, number, doc_type, total, paid_total, refunded_total, status, created_at').eq('customer_id', customerId)
      .order('created_at', { ascending: false }).limit(200).then(({ data, error }) => { if (error) setFailed(true); else setRows(data ?? []) })
  }, [customerId])
  if (failed) return <p className="error" role="alert">{t(LOAD_FAILED)}</p>
  if (!rows) return <p className="muted">{t('Loading…')}</p>
  if (!rows.length) return <Empty title={t('No purchases yet')} />
  const spent = rows.reduce((a, r) => a + (r.doc_type === 'invoice' ? r.total : -r.total), 0)
  return (
    <div className="stack">
      <p className="muted">{t('{n} documents', { n: rows.length })} · {t('Net purchases')}: <b>{fmt(spent, tn, lang)}</b></p>
      <div className="table-wrap"><table className="list compact">
        <thead><tr><th>{t('Date')}</th><th>{t('Number')}</th><th>{t('Status')}</th><th className="num">{t('Total')}</th><th className="num">{t('Balance due')}</th></tr></thead>
        <tbody>{rows.map((r) => <tr key={r.id}><td>{partsIn(new Date(r.created_at), tz).date}</td><td><a href={`/sales?q=${encodeURIComponent(r.number)}`}>{r.number}</a></td><td>{t(r.status)}</td>
          <td className="num">{r.doc_type === 'invoice' ? '' : '−'}{fmt(r.total, tn, lang)}</td>
          <td className="num">{r.doc_type === 'invoice' && r.total - r.paid_total - r.refunded_total > 0 ? fmt(r.total - r.paid_total - r.refunded_total, tn, lang) : ''}</td></tr>)}</tbody>
      </table></div>
    </div>
  )
}

/** Price list and extra charges (debit note) for one customer. */
function CustomerTerms({ c }: { c: Customer }) {
  const { t, lang } = useT()
  const s = useSession()
  const tn = s.tenant!
  const approval = useApproval()
  const confirm = useConfirm()
  const [lists, setLists] = useState<{ id: string; name: string; name_ar: string | null }[]>([])
  const [listId, setListId] = useState(c.price_list_id ?? '')
  const [dn, setDn] = useState<null | { amount: string; reason: string }>(null)
  const [msg, setMsg] = useState<string | null>(null)
  const [bad, setBad] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  useEffect(() => { void supabase.from('price_lists').select('id, name, name_ar').eq('tenant_id', tn.id).eq('is_active', true).order('name').then(({ data }) => setLists(data ?? [])) }, [tn.id])
  async function setList(v: string) {
    const before = listId
    setListId(v); setMsg(null); setBad(null)
    const r = await approval.run(() => rpc('set_customer_price_list', { p_customer: c.id, p_list: v || null }).then(() => true))
    // a refused change goes back to what is really saved
    if (r) setMsg(t('Saved')); else setListId(before)
  }
  async function debit() {
    if (!dn || busy) return
    const amount = toMinor(dn.amount, tn.currency_decimals)
    setMsg(null)
    if (!Number.isFinite(amount) || amount <= 0) { setBad(t('Enter a valid amount')); return }
    setBad(null)
    if (!(await confirm({ title: t('Issue this debit note?'), body: t('{v} is added to what {name} owes. It cannot be deleted afterwards.', { v: fmt(amount, tn, lang), name: c.name }), confirmLabel: t('Issue debit note') }))) return
    setBusy(true)
    const r = await approval.run(() => rpc<{ number: string }>('customer_debit_note', { p: { tenant_id: tn.id, branch_id: s.branch!.id, customer_id: c.id, amount, reason: dn.reason } }))
    setBusy(false)
    if (r) { setDn(null); setMsg(t('Debit note {n} issued', { n: r.number })) }
  }
  const error = bad ?? approval.error
  return (
    <div className="row wrap">
      {s.can('customers.manage') && lists.length > 0 && <label className="field"><span>{t('Price list')}</span>
        <select id="cust-pricelist" value={listId} onChange={(e) => void setList(e.target.value)}><option value="">{t('Standard prices')}</option>
          {lists.map((l) => <option key={l.id} value={l.id}>{lang === 'ar' && l.name_ar ? l.name_ar : l.name}</option>)}</select></label>}
      {s.can('finance.journal') && s.branch && !dn && <button className="ghost" onClick={() => { setDn({ amount: '', reason: '' }); setMsg(null); setBad(null) }}>{t('Debit note')}</button>}
      {dn && <form className="row wrap" onSubmit={(e) => { e.preventDefault(); void debit() }}>
        <label className="field"><span>{t('Amount')}</span><input id="dn-amount" inputMode="decimal" value={dn.amount} onChange={(e) => setDn({ ...dn, amount: e.target.value })} /></label>
        <label className="field"><span>{t('Reason')}</span><input id="dn-reason" value={dn.reason} onChange={(e) => setDn({ ...dn, reason: e.target.value })} placeholder={t('e.g. Delivery charge, price correction')} /></label>
        <button className="primary" disabled={busy || !dn.amount.trim() || !dn.reason.trim()}>{t('Issue debit note')}</button><button type="button" className="ghost" onClick={() => setDn(null)}>{t('Cancel')}</button></form>}
      {(msg || error) && <p className={error ? 'error' : 'success'} role="status">{error ?? msg}</p>}
      {approval.dialog}
      {confirm.element}
    </div>
  )
}

/** Clienteling: notes and follow-ups on a customer, newest first, with who wrote them. */
function ClientNotes({ customerId }: { customerId: string }) {
  const { t } = useT()
  const s = useSession()
  const [rows, setRows] = useState<{ id: number; note: string; follow_up: string | null; created_at: string; created_by: string | null }[]>([])
  const [people, setPeople] = useState<Record<string, string>>({})
  const [f, setF] = useState({ note: '', follow_up: '' })
  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const tz = shopTz(s.branch?.timezone)
  const load = useCallback(async () => {
    const { data, error } = await supabase.from('customer_notes').select('*').eq('customer_id', customerId).order('created_at', { ascending: false }).limit(50)
    if (error) setErr(LOAD_FAILED); else setRows(data ?? [])
  }, [customerId])
  useEffect(() => { void load(); void supabase.from('memberships').select('user_id, display_name').eq('tenant_id', s.tenant!.id).then(({ data }) => setPeople(Object.fromEntries((data ?? []).map((m) => [m.user_id, m.display_name])))) }, [load, s.tenant])
  async function add() {
    if (busy || !f.note.trim()) return
    setErr(null); setBusy(true)
    const { error } = await supabase.from('customer_notes').insert({ tenant_id: s.tenant!.id, customer_id: customerId, note: f.note.trim(), follow_up: f.follow_up || null })
    setBusy(false)
    // what was typed stays in the box when the note could not be saved
    if (error) { setErr(error.code === '42501' ? 'Not allowed' : friendly(error.message)); return }
    setF({ note: '', follow_up: '' }); void load()
  }
  return (
    <section className="stack">
      <h3 className="sub-h">{t('Notes and follow-ups')}</h3>
      <form className="row wrap" onSubmit={(e) => { e.preventDefault(); void add() }}>
        <input id="cn-note" aria-label={t('Note')} placeholder={t('e.g. Wants the blue one in size M when it arrives')} value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} />
        <input id="cn-follow" type="date" aria-label={t('Follow up on')} value={f.follow_up} onChange={(e) => setF({ ...f, follow_up: e.target.value })} />
        <button className="primary" disabled={busy || !f.note.trim()}>{t('Add note')}</button></form>
      {err && <p className="error" role="alert">{t(err)}</p>}
      {rows.length > 0 && <ul className="feed">{rows.map((r) => <li key={r.id}><span className="feed-ico" aria-hidden="true">✎</span>
        <div><b>{r.note}</b><p className="muted small">{people[r.created_by ?? ''] ?? ''} · {partsIn(new Date(r.created_at), tz).date}{r.follow_up ? ` · ${t('Follow up on')} ${r.follow_up}` : ''}</p></div></li>)}</ul>}
    </section>
  )
}
