import { CalendarPlus, ChevronLeft, ChevronRight, Pencil, ShoppingBag } from 'lucide-react'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { useConfirm } from '../components/Confirm'
import { CustomerPicker } from '../components/CustomerPicker'
import { QuickAdd } from '../components/QuickAdd'
import { Empty, Modal } from '../components/ui'
import { useName, useT } from '../lib/i18n'
import { fmt } from '../lib/money'
import { PRIORITIES, PRIORITY_LABEL, priorityRank, type Priority } from '../lib/priority'
import { useSession } from '../lib/session'
import { parseError, rpc, supabase } from '../lib/supabase'
import type { CartLine, Customer, Item } from '../lib/types'
import type { CheckoutContext } from './Pos'
import { partsIn, shopTz, timeIn, todayIn, zoned } from '../lib/tz'

interface Staff { user_id: string; display_name: string; color: string | null }
interface Appt {
  id: string; branch_id: string; customer_id: string | null; staff_id: string; starts_at: string; ends_at: string; status: string; source: string; note: string | null; priority: string | null
  appointment_services: { item_id: string; name: string; duration_min: number; price: number }[]; customers: Customer | null
}
interface FormInit { staff_id: string; date: string; time: string; appt?: Appt }
const START = 8, END = 23, SLOT = 15, PX = 14   // 08:00–23:00, 15-minute rows, 14 px per row
const STATUS: Record<string, string> = { booked: 'Booked', confirmed: 'Confirmed', arrived: 'Arrived', in_service: 'In service', completed: 'Paid', no_show: 'No-show', cancelled: 'Cancelled' }
const pressing = (p: string | null | undefined): p is 'urgent' | 'high' => p === 'urgent' || p === 'high'

/** Day view by staff member: book, move through the visit, and check out at the till. */
export default function Calendar() {
  const { t, lang } = useT()
  const nameOf = useName()
  const s = useSession()
  const nav = useNavigate()
  const confirm = useConfirm()
  const tn = s.tenant!
  const tz = shopTz(s.branch?.timezone)
  const [day, setDay] = useState(() => todayIn(tz))
  const [staff, setStaff] = useState<Staff[]>([])
  const [services, setServices] = useState<Item[]>([])
  const [appts, setAppts] = useState<Appt[]>([])
  const [customers, setCustomers] = useState<Customer[]>([])
  const [create, setCreate] = useState<FormInit | null>(null)
  const [open, setOpen] = useState<Appt | null>(null)
  const [msg, setMsg] = useState<string | null>(null)
  const [loadFailed, setLoadFailed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [params, setParams] = useSearchParams()

  const load = useCallback(async () => {
    if (!s.branch || !day) return
    const from = zoned(day, '00:00', tz), to = new Date(from.getTime() + 86_400_000)
    const [st, sv, ap, cu] = await Promise.all([
      supabase.from('memberships').select('user_id, display_name, color').eq('tenant_id', tn.id).eq('is_active', true).eq('bookable', true).order('display_name'),
      supabase.from('items').select('*').eq('tenant_id', tn.id).eq('item_type', 'service').eq('is_active', true).order('name'),
      supabase.from('appointments').select('*, appointment_services(item_id, name, duration_min, price), customers(*)').eq('branch_id', s.branch.id)
        .gte('starts_at', from.toISOString()).lt('starts_at', to.toISOString()).order('starts_at'),
      supabase.from('customers').select('*').eq('tenant_id', tn.id).order('name').limit(2000),
    ])
    // a failed refresh keeps what is on screen and says so, instead of showing an empty day
    if (!st.error) setStaff((st.data ?? []) as Staff[])
    if (!sv.error) setServices((sv.data ?? []) as Item[])
    if (!ap.error) setAppts((ap.data ?? []) as Appt[])
    if (!cu.error) setCustomers((cu.data ?? []) as Customer[])
    setLoadFailed(Boolean(st.error || sv.error || ap.error || cu.error))
  }, [day, s.branch, tn.id, tz])
  useEffect(() => { void load(); const id = window.setInterval(() => void load(), 30_000); return () => clearInterval(id) }, [load])
  const nextHour = useCallback(() => `${String(Math.min(Math.max(partsIn(new Date(), tz).h + 1, START), END - 1)).padStart(2, '0')}:00`, [tz])
  useEffect(() => { if (params.get('new') && staff.length) { setCreate({ staff_id: staff[0].user_id, date: day, time: nextHour() }); setParams({}, { replace: true }) } }, [params, setParams, staff, day, nextHour])

  const shift = (n: number) => { const d = new Date(`${day}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); setDay(d.toISOString().slice(0, 10)) }
  const top = (iso: string) => { const p = partsIn(new Date(iso), tz); return ((p.h - START) * 60 + p.m) / SLOT * PX }
  const hm = (iso: string) => timeIn(iso, tz)
  const height = (a: Appt) => Math.max(((new Date(a.ends_at).getTime() - new Date(a.starts_at).getTime()) / 60000) / SLOT * PX, PX)
  // by start time; at the same time the more pressing one comes first
  const live = useMemo(() => appts.filter((a) => a.status !== 'cancelled')
    .sort((a, b) => new Date(a.starts_at).getTime() - new Date(b.starts_at).getTime() || priorityRank(a.priority) - priorityRank(b.priority)), [appts])
  const kpi = useMemo(() => ({
    booked: live.length, done: live.filter((a) => a.status === 'completed').length, noShow: live.filter((a) => a.status === 'no_show').length,
    value: live.filter((a) => a.status !== 'no_show').reduce((x, a) => x + a.appointment_services.reduce((y, v) => y + v.price, 0), 0),
  }), [live])
  const who = (a: Appt) => a.customers?.name ?? t('Walk-in')
  const serviceName = (v: { item_id: string; name: string }) => nameOf(services.find((x) => x.id === v.item_id) ?? { name: v.name })

  async function status(a: Appt, st: string) {
    if (busy) return
    if (st === 'cancelled' && !(await confirm({ title: t('Cancel this appointment?'), body: `${who(a)} · ${hm(a.starts_at)}`, confirmLabel: t('Cancel appointment'), danger: true }))) return
    if (st === 'no_show' && !(await confirm({ title: t('Mark as a no-show?'), body: `${who(a)} · ${hm(a.starts_at)}`, confirmLabel: t('No-show') }))) return
    setMsg(null); setBusy(true)
    try { await rpc('set_appointment_status', { p_id: a.id, p_status: st }); setOpen(null); await load() }
    catch (e) { const p = parseError(e); setMsg(p.kind === 'message' ? t(/appointments_no_overlap/.test(p.message) ? 'This staff member is already booked at that time' : p.message) : t('Not allowed')) }
    finally { setBusy(false) }
  }
  function checkout(a: Appt) {
    const lines: CartLine[] = a.appointment_services.map((v, i) => {
      const it = services.find((x) => x.id === v.item_id)
      return { key: `${a.id}-${i}`, item_id: v.item_id, name: v.name, name_ar: it?.name_ar ?? null, qty: 1, unit_price: it?.price ?? v.price, list_price: it?.price ?? v.price,
               discount: 0, tax_rate: it?.tax_rate ?? tn.vat_rate, staff_id: a.staff_id }
    })
    const ctx: CheckoutContext = { lines, customer: a.customers, appointment_id: a.id, label: `${t('Appointment')} · ${hm(a.starts_at)}` }
    nav('/pos', { state: { checkout: ctx } })
  }
  const hours = Array.from({ length: END - START }, (_, i) => START + i)
  const nowTop = day === todayIn(tz) ? top(new Date().toISOString()) : null

  return (
    <div className="page">
      <div className="row between wrap">
        <div className="row"><button className="icon" aria-label={t('Previous day')} onClick={() => shift(-1)}><ChevronLeft size={18} className="flip-rtl" /></button>
          <input id="cal-day" aria-label={t('Day')} type="date" value={day} onChange={(e) => { if (e.target.value) setDay(e.target.value) }} />
          <button className="icon" aria-label={t('Next day')} onClick={() => shift(1)}><ChevronRight size={18} className="flip-rtl" /></button>
          <button className="ghost" onClick={() => setDay(todayIn(tz))}>{t('Today')}</button></div>
        <button className="primary" disabled={!staff.length} onClick={() => setCreate({ staff_id: staff[0]?.user_id, date: day, time: nextHour() })}><CalendarPlus size={16} />{t('New appointment')}</button>
      </div>
      <div className="kpi-row">
        <div className="kpi2"><span className="kpi2-label">{t('Appointments')}</span><b className="kpi2-value">{kpi.booked}</b></div>
        <div className="kpi2"><span className="kpi2-label">{t('Paid')}</span><b className="kpi2-value">{kpi.done}</b></div>
        <div className="kpi2"><span className="kpi2-label">{t('No-shows')}</span><b className={`kpi2-value ${kpi.noShow ? 'bad' : ''}`}>{kpi.noShow}</b></div>
        <div className="kpi2"><span className="kpi2-label">{t('Booked value')}</span><b className="kpi2-value">{fmt(kpi.value, tn, lang)}</b></div>
      </div>
      {loadFailed && <p className="error" role="alert">{t('Could not load the calendar. Check the connection; it will try again shortly.')}</p>}
      {msg && !open && <p className="error" role="alert">{msg}</p>}
      {staff.length === 0 ? (loadFailed ? null : <Empty title={t('Nobody takes bookings yet')} hint={t('In Settings → Staff, tick “Takes bookings” and set the working hours.')} />) : (
        <div className="cal-wrap">
          <div className="cal" style={{ gridTemplateColumns: `56px repeat(${staff.length}, minmax(150px, 1fr))` }}>
            <div className="cal-corner" />
            {staff.map((m) => <div key={m.user_id} className="cal-head" style={{ borderTopColor: m.color ?? 'var(--accent)' }}>{m.display_name}</div>)}
            <div className="cal-times">{hours.map((h) => <div key={h} style={{ height: PX * 4 }}>{String(h).padStart(2, '0')}:00</div>)}</div>
            {staff.map((m) => (
              <div key={m.user_id} className="cal-col" style={{ height: (END - START) * 4 * PX }}
                onClick={(e) => {
                  const y = e.clientY - (e.currentTarget as HTMLElement).getBoundingClientRect().top
                  const mins = Math.floor(y / PX) * SLOT
                  setCreate({ staff_id: m.user_id, date: day, time: `${String(START + Math.floor(mins / 60)).padStart(2, '0')}:${String(mins % 60).padStart(2, '0')}` })
                }}>
                {nowTop != null && nowTop > 0 && <i className="cal-now" style={{ top: nowTop }} />}
                {live.filter((a) => a.staff_id === m.user_id).map((a) => (
                  <button key={a.id} className={`appt st-${a.status}`} data-priority={a.priority ?? 'normal'} style={{ top: top(a.starts_at), height: height(a) }} onClick={(e) => { e.stopPropagation(); setMsg(null); setOpen(a) }}>
                    <b>{pressing(a.priority) && <><span className={`pill pr-${a.priority}`}>{t(PRIORITY_LABEL[a.priority])}</span>{' '}</>}{hm(a.starts_at)} {who(a)}</b>
                    <span>{a.appointment_services.map(serviceName).join(' + ')}</span>
                    {a.source === 'online' && <em>{t('Online')}</em>}
                  </button>))}
              </div>))}
          </div>
        </div>)}
      {create && <AppointmentForm init={create} staff={staff} services={services} customers={customers} onClose={() => setCreate(null)} onSaved={async () => { setCreate(null); await load() }}
        onCustomerCreated={(c) => setCustomers((l) => [...l.filter((x) => x.id !== c.id), c])} onServiceCreated={(x) => setServices((l) => [...l, x])} />}
      {open && (
        <Modal title={`${who(open)} · ${hm(open.starts_at)}`} onClose={() => setOpen(null)}>
          <div className="stack">
            <p className="row wrap"><span className={`pill st-${open.status}`}>{t(STATUS[open.status] ?? open.status)}</span>
              {pressing(open.priority) && <span className={`pill pr-${open.priority}`}>{t(PRIORITY_LABEL[open.priority])}</span>}
              {open.source === 'online' && <span className="pill">{t('Booked online')}</span>}
              <span className="muted">{staff.find((m) => m.user_id === open.staff_id)?.display_name}</span></p>
            <ul className="mod-list">{open.appointment_services.map((v, i) => <li key={i}><span>{serviceName(v)} · {v.duration_min} {t('min')}</span><b>{fmt(v.price, tn, lang)}</b></li>)}</ul>
            {open.customers?.phone && <p className="muted">{open.customers.phone}</p>}
            {open.note && <p className="muted">{open.note}</p>}
            {msg && <p className="error" role="alert">{msg}</p>}
            {open.status !== 'completed' && (
              <div className="row wrap">
                {open.status === 'booked' && <button disabled={busy} onClick={() => void status(open, 'confirmed')}>{t('Confirm')}</button>}
                {['booked', 'confirmed'].includes(open.status) && <button disabled={busy} onClick={() => void status(open, 'arrived')}>{t('Arrived')}</button>}
                {['arrived', 'confirmed', 'booked'].includes(open.status) && <button disabled={busy} onClick={() => void status(open, 'in_service')}>{t('Start')}</button>}
                {/* the database only lets a booked or confirmed appointment be changed */}
                {['booked', 'confirmed'].includes(open.status) && s.can('sale.create') && (
                  <button id="appt-edit" className="ghost" disabled={busy} onClick={() => { const p = partsIn(new Date(open.starts_at), tz); setCreate({ staff_id: open.staff_id, date: p.date, time: p.hhmm, appt: open }); setOpen(null) }}><Pencil size={15} />{t('Edit')}</button>)}
                {['booked', 'confirmed'].includes(open.status) && <button className="ghost" disabled={busy} onClick={() => void status(open, 'no_show')}>{t('No-show')}</button>}
                {open.status === 'no_show' && <button className="ghost" disabled={busy} onClick={() => void status(open, 'booked')}>{t('Bring back')}</button>}
                <button id="appt-cancel" className="ghost danger" disabled={busy} onClick={() => void status(open, 'cancelled')}>{t('Cancel appointment')}</button>
                {s.can('sale.create') && <button className="primary" disabled={busy} onClick={() => checkout(open)}><ShoppingBag size={16} />{t('Checkout')}</button>}
              </div>)}
          </div>
        </Modal>)}
      {confirm.element}
    </div>
  )
}

/** Book a new appointment, or change one that is still booked or confirmed (the same form, saved with its id). */
function AppointmentForm({ init, staff, services, customers, onClose, onSaved, onCustomerCreated, onServiceCreated }: {
  init: FormInit; staff: Staff[]; services: Item[]; customers: Customer[]
  onClose: () => void; onSaved: () => void; onCustomerCreated: (c: Customer) => void; onServiceCreated: (x: Item) => void
}) {
  const { t, lang } = useT()
  const nameOf = useName()
  const s = useSession()
  const tz = shopTz(s.branch?.timezone)
  const a = init.appt
  const [f, setF] = useState({ staff_id: init.staff_id, date: init.date, time: init.time, service_ids: [...new Set((a?.appointment_services ?? []).map((v) => v.item_id))],
    note: a?.note ?? '', priority: (PRIORITIES.includes(a?.priority as Priority) ? a!.priority : 'normal') as Priority })
  const [customer, setCustomer] = useState<Customer | null>(a?.customers ?? null)
  const [picking, setPicking] = useState(false)
  const [hint, setHint] = useState<string | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  // services of this appointment that are no longer offered stay ticked, so saving does not drop them unnoticed
  const gone = (a?.appointment_services ?? []).filter((v, i, l) => !services.some((x) => x.id === v.item_id) && l.findIndex((y) => y.item_id === v.item_id) === i)
  const mins = services.filter((x) => f.service_ids.includes(x.id)).reduce((n, x) => n + (x.duration_min ?? 30), 0) + gone.filter((v) => f.service_ids.includes(v.item_id)).reduce((n, v) => n + v.duration_min, 0)
  const tick = (id: string, on: boolean) => setF((p) => ({ ...p, service_ids: on ? [...p.service_ids, id] : p.service_ids.filter((v) => v !== id) }))
  async function save(e: React.FormEvent) {
    e.preventDefault()
    if (busy) return
    if (!f.date || !f.time) { setErr(t('Choose the date and the time')); return }
    setErr(null); setBusy(true)
    try {
      await rpc('save_appointment', { p: { ...(a ? { id: a.id } : {}), branch_id: a?.branch_id ?? s.branch!.id, staff_id: f.staff_id, customer_id: customer?.id ?? null,
        starts_at: zoned(f.date, f.time, tz).toISOString(), service_ids: f.service_ids, note: f.note, priority: f.priority } })
      onSaved()
    } catch (x) { const p = parseError(x); setErr(p.kind === 'message' ? t(p.message) : t('Not allowed')); setBusy(false) }
  }
  return (
    <Modal title={a ? t('Edit appointment') : t('New appointment')} onClose={onClose} wide>
      <form className="grid2" onSubmit={save}>
        <div className="span2 row wrap"><button type="button" id="appt-customer" className="ghost" onClick={() => setPicking(true)}>{customer ? customer.name : t('Choose customer')}</button>{customer?.phone && <span className="muted">{customer.phone}</span>}
          {hint && <span className="muted small">{hint}</span>}</div>
        <label className="field"><span>{t('Staff')}</span><select id="appt-staff" value={f.staff_id} onChange={(e) => setF({ ...f, staff_id: e.target.value })}>
          {!staff.some((m) => m.user_id === f.staff_id) && <option value={f.staff_id}>—</option>}
          {staff.map((m) => <option key={m.user_id} value={m.user_id}>{m.display_name}</option>)}</select></label>
        <div className="row"><label className="field"><span>{t('Date')}</span><input id="appt-date" type="date" required value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} /></label>
          <label className="field"><span>{t('Time')}</span><input id="appt-time" type="time" step={300} required value={f.time} onChange={(e) => setF({ ...f, time: e.target.value })} /></label></div>
        <label className="field"><span>{t('Priority')}</span><select id="appt-priority" value={f.priority} onChange={(e) => setF({ ...f, priority: e.target.value as Priority })}>
          {PRIORITIES.map((p) => <option key={p} value={p}>{t(PRIORITY_LABEL[p])}</option>)}</select></label>
        <fieldset className="span2 events-pick"><legend>{t('Services')}{mins ? ` · ${mins} ${t('min')}` : ''}</legend>
          {services.map((x) => <label key={x.id} className="check"><input type="checkbox" checked={f.service_ids.includes(x.id)} onChange={(e) => tick(x.id, e.target.checked)} />
            {nameOf(x)} <span className="muted small">{x.duration_min} {t('min')} · {fmt(x.price, s.tenant!, lang)}</span></label>)}
          {gone.map((v) => <label key={v.item_id} className="check"><input type="checkbox" checked={f.service_ids.includes(v.item_id)} onChange={(e) => tick(v.item_id, e.target.checked)} />
            {v.name} <span className="muted small">{v.duration_min} {t('min')} · {t('No longer offered')}</span></label>)}
          {services.length === 0 && gone.length === 0 && <span className="muted">{t('Add services in Products first.')}</span>}
          <QuickAdd<Item> kind="service" label onCreated={(x) => { onServiceCreated(x); tick(x.id, true) }} />
        </fieldset>
        <label className="field span2"><span>{t('Note')}</span><input id="appt-note" value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} /></label>
        {err && <p className="error span2" role="alert">{err}</p>}
        <div className="row end span2"><button type="button" className="ghost" onClick={onClose}>{t('Cancel')}</button><button id="appt-save" className="primary" disabled={busy || !f.service_ids.length}>{a ? t('Save') : t('Book')}</button></div>
      </form>
      {picking && <CustomerPicker tenantId={s.tenant!.id} customers={customers} online onClose={() => setPicking(false)} onCreated={onCustomerCreated}
        onPick={(c) => {
          // the database keeps the customer of a saved appointment when none is sent: it can be replaced, not removed
          if (!c && a?.customer_id) setHint(t('A saved appointment keeps its customer. Choose another customer to replace them.'))
          else { setCustomer(c); setHint(null) }
          setPicking(false)
        }} />}
    </Modal>
  )
}
