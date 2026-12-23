import { Copy, Pencil, Plus, QrCode, Trash2 } from 'lucide-react'
import QRCode from 'qrcode'
import { useCallback, useEffect, useState } from 'react'
import { useConfirm } from '../../components/Confirm'
import { Modal } from '../../components/ui'
import { useT } from '../../lib/i18n'
import { num, toMinor } from '../../lib/money'
import { useSession } from '../../lib/session'
import { publicAppUrl, rpc, supabase } from '../../lib/supabase'
import type { DiningTable, Membership } from '../../lib/types'
import { Msg, badNote, copyText, failNote, okNote, refused, type Note } from './shared'

const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']

/** Scale labels, loyalty points and the online booking page — shown only when their module is on. */
export function ModuleSettings() {
  const { t } = useT()
  const s = useSession()
  const tn = s.tenant!
  const st = tn.settings ?? {}
  const d = tn.currency_decimals
  const [f, setF] = useState({
    scale_prefix: st.scale_prefix ?? '20', scale_plu_len: String(st.scale_plu_len ?? 5), scale_mode: st.scale_mode ?? 'weight',
    loyalty_earn: String(st.loyalty_earn ?? 1), loyalty_point_value: num(Math.round(Number(st.loyalty_point_value ?? 0)), d), loyalty_min_points: String(st.loyalty_min_points ?? 0),
    booking_online: Boolean(st.booking_online), booking_slug: (tn as { booking_slug?: string | null }).booking_slug ?? '',
    gift_card_months: String(st.gift_card_months ?? 0),
    lat: s.branch?.lat != null ? String(s.branch.lat) : '', lng: s.branch?.lng != null ? String(s.branch.lng) : '', geofence_m: String(s.branch?.geofence_m ?? 150),
  })
  const slugUsed = s.has('appointments') || s.has('qr_ordering')
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const [busy, setBusy] = useState(false)
  if (!s.has('weighed') && !s.has('loyalty') && !slugUsed && !s.has('gift_cards') && !s.has('attendance')) return null
  /** a whole number between min and max, or NaN */
  const whole = (v: string, min: number, max: number) => { const x = Number(v.trim()); return v.trim() !== '' && Number.isInteger(x) && x >= min && x <= max ? x : NaN }
  async function save() {
    if (busy) return
    setMsg(null)
    const stop = (text: string) => setMsg({ ok: false, text })
    // check everything first: nothing is saved while one field is wrong
    const plu = whole(f.scale_plu_len, 4, 6)
    if (s.has('weighed') && (!f.scale_prefix || Number.isNaN(plu))) return stop(t('Scale labels need a starting number and an item code of 4 to 6 digits.'))
    const earn = Number(f.loyalty_earn.trim().replace(',', '.')), point = toMinor(f.loyalty_point_value || '0', d), minPoints = whole(f.loyalty_min_points || '0', 0, 1_000_000_000)
    if (s.has('loyalty')) {
      if (f.loyalty_earn.trim() === '' || !Number.isFinite(earn) || earn < 0 || Number.isNaN(minPoints)) return stop(t('Points must be numbers, 0 or more.'))
      if (!Number.isFinite(point) || point < 0) return stop(t('Enter a valid amount'))
    }
    const months = whole(f.gift_card_months || '0', 0, 120)
    if (s.has('gift_cards') && Number.isNaN(months)) return stop(t('Gift card validity is a whole number of months, from 0 to 120.'))
    const lat = Number(f.lat.trim().replace(',', '.')), lng = Number(f.lng.trim().replace(',', '.')), radius = whole(f.geofence_m || '150', 20, 100_000)
    const placed = f.lat.trim() !== '' || f.lng.trim() !== ''
    if (s.has('attendance')) {
      if (placed && (f.lat.trim() === '' || f.lng.trim() === '' || !Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180)) {
        return stop(t('Enter both the latitude and the longitude as numbers, or leave both empty.'))
      }
      if (Number.isNaN(radius)) return stop(t('The allowed distance is a whole number of metres, 20 or more.'))
    }
    const slug = f.booking_slug.trim().toLowerCase()
    if (slugUsed && slug && !/^[a-z0-9][a-z0-9-]{2,40}$/.test(slug)) return stop(t('This booking address is taken or invalid. Use 3–40 letters, digits or hyphens.'))
    setBusy(true)
    const settings = { ...st,
      ...(s.has('weighed') ? { scale_prefix: f.scale_prefix, scale_plu_len: plu, scale_mode: f.scale_mode } : {}),
      ...(s.has('loyalty') ? { loyalty_earn: earn, loyalty_point_value: point, loyalty_min_points: minPoints } : {}),
      ...(s.has('appointments') ? { booking_online: f.booking_online } : {}),
      ...(s.has('gift_cards') ? { gift_card_months: months } : {}) }
    const res = await supabase.from('tenants').update({ settings, ...(slugUsed ? { booking_slug: slug || null } : {}) }).eq('id', tn.id).select('id')
    const bad = refused(res)
    if (bad) {
      setBusy(false)
      return stop(/booking_slug/.test((bad as { message?: string }).message ?? '') ? t('This booking address is taken or invalid. Use 3–40 letters, digits or hyphens.') : failNote(t, bad).text)
    }
    if (s.has('attendance') && s.branch) {
      const b = await supabase.from('branches').update({ lat: placed ? lat : null, lng: placed ? lng : null, geofence_m: radius }).eq('id', s.branch.id).select('id')
      const badBranch = refused(b)
      if (badBranch) { setBusy(false); await s.reload(); return stop(t('The branch location was not saved: {why}', { why: failNote(t, badBranch).text })) }
    }
    setBusy(false); setMsg({ ok: true, text: t('Saved') })
    await s.reload()
  }
  function locate() {
    setMsg(null)
    const fail = () => setMsg({ ok: false, text: t('This device did not give its location. Allow location for this page, or type the numbers.') })
    if (!navigator.geolocation) return fail()
    navigator.geolocation.getCurrentPosition((p) => setF((cur) => ({ ...cur, lat: p.coords.latitude.toFixed(6), lng: p.coords.longitude.toFixed(6) })), fail)
  }
  const link = f.booking_slug ? `${publicAppUrl}/book/${f.booking_slug.trim().toLowerCase()}` : ''
  return (
    <div className="card grid2">
      <h2 className="span2">{t('Selling rules')}</h2>
      {s.has('weighed') && <>
        <h3 className="span2 sub-h">{t('Scale labels')}</h3>
        <label className="field"><span>{t('Label starts with')}</span><input id="scale-prefix" value={f.scale_prefix} onChange={(e) => setF({ ...f, scale_prefix: e.target.value.replace(/\D/g, '') })} /></label>
        <label className="field"><span>{t('Digits in the item code (PLU)')}</span><input id="scale-plu" type="number" min={4} max={6} value={f.scale_plu_len} onChange={(e) => setF({ ...f, scale_plu_len: e.target.value })} /></label>
        <label className="field"><span>{t('The label carries')}</span><select id="scale-mode" value={f.scale_mode} onChange={(e) => setF({ ...f, scale_mode: e.target.value as 'weight' | 'price' })}>
          <option value="weight">{t('The weight in grams')}</option><option value="price">{t('The price')}</option></select></label>
        <p className="muted small">{t('Example: 20 00042 01250 7 = item 00042, 1.250 kg (13 digits: prefix, item code, value, check digit). Check the format printed by your scale.')}</p>
      </>}
      {s.has('loyalty') && <>
        <h3 className="span2 sub-h">{t('Loyalty points')}</h3>
        <label className="field"><span>{t('Points earned per 1 {c}', { c: tn.currency })}</span><input id="loy-earn" inputMode="decimal" value={f.loyalty_earn} onChange={(e) => setF({ ...f, loyalty_earn: e.target.value })} /></label>
        <label className="field"><span>{t('Value of one point ({c})', { c: tn.currency })}</span><input id="loy-value" inputMode="decimal" value={f.loyalty_point_value} onChange={(e) => setF({ ...f, loyalty_point_value: e.target.value })} /></label>
        <label className="field"><span>{t('Minimum points to redeem')}</span><input id="loy-min" type="number" min={0} value={f.loyalty_min_points} onChange={(e) => setF({ ...f, loyalty_min_points: e.target.value })} /></label>
        <p className="muted small">{t('Points are earned on what the customer pays with money, and taken back on refunds. Redeemed points are booked as a loyalty expense.')}</p>
      </>}
      {s.has('gift_cards') && <>
        <h3 className="span2 sub-h">{t('Gift cards')}</h3>
        <label className="field"><span>{t('Valid for (months, 0 = no expiry)')}</span><input id="gc-months" type="number" min={0} value={f.gift_card_months} onChange={(e) => setF({ ...f, gift_card_months: e.target.value })} /></label>
        <p className="muted small">{t('Check the rules in your country before setting an expiry.')}</p>
      </>}
      {s.has('attendance') && <>
        <h3 className="span2 sub-h">{t('Attendance: branch location')}</h3>
        <label className="field"><span>{t('Latitude')}</span><input id="br-lat" inputMode="decimal" value={f.lat} onChange={(e) => setF({ ...f, lat: e.target.value })} /></label>
        <label className="field"><span>{t('Longitude')}</span><input id="br-lng" inputMode="decimal" value={f.lng} onChange={(e) => setF({ ...f, lng: e.target.value })} /></label>
        <label className="field"><span>{t('Allowed distance (m)')}</span><input id="br-radius" type="number" min={20} value={f.geofence_m} onChange={(e) => setF({ ...f, geofence_m: e.target.value })} /></label>
        <div><button type="button" className="ghost" onClick={locate}>{t('Use this device’s location (stand in the branch)')}</button></div>
        <p className="muted small span2">{t('Staff can clock in only within this distance. Leave empty to allow clocking in from anywhere.')}</p>
      </>}
      {slugUsed && <>
        <h3 className="span2 sub-h">{t(s.has('appointments') ? 'Online booking' : 'Public ordering page')}</h3>
        <label className="field"><span>{t('Public page address')}</span><input id="book-slug" placeholder="my-salon" value={f.booking_slug} onChange={(e) => setF({ ...f, booking_slug: e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, '') })} /></label>
        {s.has('appointments') && <label className="check"><input id="book-online" type="checkbox" checked={f.booking_online} onChange={(e) => setF({ ...f, booking_online: e.target.checked })} />{t('Customers can book online')}</label>}
        {link && s.has('appointments') && <div className="linkbox span2"><code>{link}</code><button type="button" onClick={async () => setMsg((await copyText(link)) ? { ok: true, text: t('Copied') } : { ok: false, text: t('Could not copy. Select the text and copy it yourself.') })}><Copy size={14} />{t('Copy')}</button></div>}
        <p className="muted small span2">{t('Put this link on Instagram, Google Maps or your website. Customers see your services and free times; staff who take bookings and their hours are set in Staff.')}</p>
      </>}
      <div className="row end span2">{msg && <span className={msg.ok ? 'success' : 'error'} role="status">{msg.text}</span>}<button className="primary" disabled={busy} onClick={() => void save()}>{t('Save')}</button></div>
    </div>
  )
}

/** Booking and commission details per staff member, and weekly working hours. */
export function StaffExtras({ m, onSaved }: { m: Membership & { bookable?: boolean; commission_pct?: number | null }; onSaved: () => void }) {
  const { t } = useT()
  const s = useSession()
  const [hours, setHours] = useState(false)
  const [bookable, setBookable] = useState(Boolean(m.bookable))
  const [driver, setDriver] = useState(Boolean((m as { is_driver?: boolean }).is_driver))
  // the reason a change was refused, shown under the control that was touched
  const [err, setErr] = useState<{ on: 'bookable' | 'driver' | 'commission'; text: string } | null>(null)
  const set = async (on: 'bookable' | 'driver' | 'commission', p: Record<string, unknown>, undo?: () => void) => {
    setErr(null)
    try { await rpc('set_staff_profile', { p_tenant: s.tenant!.id, p_user: m.user_id, p }); onSaved() }
    catch (x) { undo?.(); setErr({ on, text: failNote(t, x).text }) }
  }
  function saveCommission(raw: string) {
    const text = raw.trim().replace(',', '.'), v = Number(text)
    if (text !== '' && (!Number.isFinite(v) || v < 0 || v > 100)) { setErr({ on: 'commission', text: t('Enter a commission between 0 and 100.') }); return }
    if ((text === '' ? null : v) === (m.commission_pct == null ? null : Number(m.commission_pct))) { setErr(null); return }
    void set('commission', { commission_pct: text })
  }
  const why = (on: 'bookable' | 'driver' | 'commission') => err?.on === on && <p className="error small" role="status">{err.text}</p>
  return (
    <>
      {s.has('appointments') && <td><input aria-label={t('Takes bookings')} type="checkbox" checked={bookable} onChange={(e) => { const v = e.target.checked; setBookable(v); void set('bookable', { bookable: v }, () => setBookable(!v)) }} />
        {bookable && <button className="ghost small" onClick={() => setHours(true)}>{t('Hours')}</button>}{why('bookable')}</td>}
      {s.has('own_delivery') && <td><input aria-label={t('Driver')} type="checkbox" checked={driver} onChange={(e) => { const v = e.target.checked; setDriver(v); void set('driver', { is_driver: v }, () => setDriver(!v)) }} />{why('driver')}</td>}
      {s.has('commissions') && <td><input aria-label={t('Commission %')} className="qty-in" inputMode="decimal" defaultValue={m.commission_pct ?? ''} placeholder="0" onBlur={(e) => saveCommission(e.target.value)} />{why('commission')}</td>}
      {hours && <HoursDialog userId={m.user_id} name={m.display_name} onClose={() => setHours(false)} />}
    </>
  )
}

function HoursDialog({ userId, name, onClose }: { userId: string; name: string; onClose: () => void }) {
  const { t } = useT()
  const s = useSession()
  const [rows, setRows] = useState<{ weekday: number; start_time: string; end_time: string; on: boolean }[]>(
    DAYS.map((_, i) => ({ weekday: i + 1, start_time: '09:00', end_time: '21:00', on: false })))
  const [note, setNote] = useState<Note | null>(null)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    void supabase.from('staff_hours').select('weekday, start_time, end_time').eq('branch_id', s.branch!.id).eq('user_id', userId).then(({ data, error }) => {
      if (error) { setNote(failNote(t, error)); return }
      if (!data?.length) return
      setRows(DAYS.map((_, i) => { const h = data.find((x) => x.weekday === i + 1); return { weekday: i + 1, start_time: (h?.start_time ?? '09:00').slice(0, 5), end_time: (h?.end_time ?? '21:00').slice(0, 5), on: Boolean(h) } }))
    })
  }, [userId, s.branch, t])
  async function save() {
    if (busy) return
    const on = rows.filter((r) => r.on)
    // checked before anything is removed: the old hours are replaced only by hours the database will take
    if (on.some((r) => !r.start_time || !r.end_time || r.end_time <= r.start_time)) { setNote(badNote(t('On each working day, the end time must be after the start time.'))); return }
    setBusy(true); setNote(null)
    const del = await supabase.from('staff_hours').delete().eq('branch_id', s.branch!.id).eq('user_id', userId)
    if (del.error) { setBusy(false); setNote(failNote(t, del.error)); return }
    if (on.length) {
      const { error } = await supabase.from('staff_hours').insert(on.map((r) => ({ tenant_id: s.tenant!.id, branch_id: s.branch!.id, user_id: userId, weekday: r.weekday, start_time: r.start_time, end_time: r.end_time })))
      if (error) { setBusy(false); setNote(failNote(t, error)); return }
    }
    onClose()
  }
  return (
    <Modal title={t('Working hours · {name}', { name })} onClose={onClose}>
      <div className="stack">
        {rows.map((r, i) => (
          <div key={r.weekday} className="row hours-row">
            <label className="check"><input type="checkbox" checked={r.on} onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, on: e.target.checked } : x)))} />{t(DAYS[i])}</label>
            <input type="time" aria-label={t('From')} disabled={!r.on} value={r.start_time} onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, start_time: e.target.value } : x)))} />
            <input type="time" aria-label={t('To')} disabled={!r.on} value={r.end_time} onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, end_time: e.target.value } : x)))} />
          </div>))}
        <Msg note={note} />
        <div className="row end"><button className="ghost" onClick={onClose}>{t('Cancel')}</button><button className="primary" disabled={busy} onClick={() => void save()}>{t('Save')}</button></div>
      </div>
    </Modal>
  )
}

/** seats as the database takes them: a whole number from 1 to 50, or NaN */
const seatsOf = (raw: string) => { const v = Number(raw.trim()); return raw.trim() !== '' && Number.isInteger(v) && v >= 1 && v <= 50 ? v : NaN }
const SHAPES = [['square', 'Square'], ['round', 'Round'], ['long', 'Long']] as const

/** Tables per area for the floor plan in the POS. */
export function TablesSetup() {
  const { t } = useT()
  const s = useSession()
  const confirm = useConfirm()
  const [list, setList] = useState<DiningTable[]>([])
  const [f, setF] = useState({ area: t('Main'), name: '', seats: '4', shape: 'square' })
  const [note, setNote] = useState<Note | null>(null)
  const [busy, setBusy] = useState(false)
  const [editing, setEditing] = useState<DiningTable | null>(null)
  const slug = (s.tenant as { booking_slug?: string | null }).booking_slug ?? null
  const [qrs, setQrs] = useState<{ name: string; url: string; img: string }[] | null>(null)
  async function printQr() {
    setNote(null)
    try {
      const rows = await Promise.all(list.filter((x) => x.is_active).map(async (x) => {
        const url = `${publicAppUrl}/order/${slug}?t=${x.qr_token}`
        return { name: x.name, url, img: await QRCode.toDataURL(url, { margin: 1, width: 360 }) }
      }))
      setQrs(rows)
    } catch { setNote(badNote(t('The QR codes could not be made. Try again.'))) }
  }
  const load = useCallback(async () => {
    const { data, error } = await supabase.from('dining_tables').select('*').eq('branch_id', s.branch!.id).order('area').order('name')
    if (error) setNote(failNote(t, error)); else setList((data ?? []) as DiningTable[])
  }, [s.branch, t])
  useEffect(() => { void load() }, [load])
  async function add(e: React.FormEvent) {
    e.preventDefault()
    if (busy) return
    const seats = seatsOf(f.seats || '4')
    if (Number.isNaN(seats)) { setNote(badNote(t('Seats must be a whole number from 1 to 50.'))); return }
    // "T1-T10" adds ten tables at once
    const m = f.name.trim().match(/^(.*?)(\d+)\s*-\s*\D*(\d+)$/)
    const count = m ? Number(m[3]) - Number(m[2]) + 1 : 1
    if (count < 1) { setNote(badNote(t('The range must go up, for example T1-T10.'))); return }
    if (count > 100) { setNote(badNote(t('Add at most 100 tables at a time.'))); return }
    const names = m ? Array.from({ length: count }, (_, i) => `${m[1]}${Number(m[2]) + i}`) : [f.name.trim()]
    setBusy(true); setNote(null)
    const { error } = await supabase.from('dining_tables').insert(names.filter(Boolean).map((name) => ({ tenant_id: s.tenant!.id, branch_id: s.branch!.id, area: f.area.trim() || 'Main', name, seats, shape: f.shape })))
    setBusy(false)
    if (error) { setNote(failNote(t, error, { duplicate: t('A table with this name already exists') })); return }
    setF({ ...f, name: '' }); await load()
  }
  async function setActive(x: DiningTable, on: boolean) {
    if (busy) return
    setNote(null)
    if (!on) {
      const open = await supabase.from('open_orders').select('id', { count: 'exact', head: true }).eq('table_id', x.id).eq('status', 'open')
      if (open.error) { setNote(failNote(t, open.error)); return }
      if ((open.count ?? 0) > 0) { setNote(badNote(t('The table {name} has an open order. Close or move the order first.', { name: x.name }))); return }
      if (!(await confirm({ title: t('Switch off the table {name}?', { name: x.name }), danger: true, confirmLabel: t('Switch off'),
        body: t('It leaves the floor plan and its QR code stops working. Past orders are kept, and you can restore the table.') }))) return
    }
    setBusy(true)
    const r = await supabase.from('dining_tables').update({ is_active: on }).eq('id', x.id).select('id')
    const bad = refused(r)
    setBusy(false)
    if (bad) setNote(failNote(t, bad))
    await load()
  }
  return (
    <section className="stack">
      <form className="card row wrap" onSubmit={add}>
        <label className="field"><span>{t('Area')}</span><input id="tb-area" value={f.area} onChange={(e) => setF({ ...f, area: e.target.value })} /></label>
        <label className="field"><span>{t('Table name or range')}</span><input id="tb-name" placeholder="T1-T10" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></label>
        <label className="field"><span>{t('Seats')}</span><input id="tb-seats" className="qty-in" type="number" min={1} max={50} value={f.seats} onChange={(e) => setF({ ...f, seats: e.target.value })} /></label>
        <label className="field"><span>{t('Shape')}</span><select id="tb-shape" value={f.shape} onChange={(e) => setF({ ...f, shape: e.target.value })}>
          {SHAPES.map(([k, l]) => <option key={k} value={k}>{t(l)}</option>)}</select></label>
        <button className="primary" disabled={!f.name.trim() || busy}><Plus size={16} />{t('Add')}</button>
      </form>
      <Msg note={note} />
      {s.has('qr_ordering') && slug && list.length > 0 && <div className="row"><button onClick={() => void printQr()}><QrCode size={16} />{t('QR codes for all tables')}</button>
        <a className="button ghost" href={`${publicAppUrl}/order/${slug}?kiosk=1`} target="_blank" rel="noreferrer">{t('Open kiosk')}</a></div>}
      {qrs && (
        <Modal title={t('QR codes for the tables')} onClose={() => setQrs(null)} wide>
          <div className="qr-sheet">{qrs.map((q) => <figure key={q.url}><img src={q.img} alt={q.url} /><figcaption><b>{q.name}</b><span>{t('Scan to order')}</span></figcaption></figure>)}</div>
          <div className="row end"><button className="primary" onClick={() => window.print()}>{t('Print')}</button></div>
        </Modal>)}
      <div className="card table-wrap"><table className="list">
        <thead><tr><th>{t('Area')}</th><th>{t('Table')}</th><th className="num">{t('Seats')}</th><th>{t('Shape')}</th>{s.has('qr_ordering') && <th>{t('QR ordering')}</th>}<th /></tr></thead>
        <tbody>{list.map((x) => (
          <tr key={x.id} className={x.is_active ? '' : 'muted'}><td>{x.area}</td><td><b>{x.name}</b></td><td className="num">{x.seats}</td><td>{t(x.shape === 'square' ? 'Square' : x.shape === 'round' ? 'Round' : 'Long')}</td>{s.has('qr_ordering') && <td>{slug ? <a className="small" href={`${publicAppUrl}/order/${slug}?t=${x.qr_token}`} target="_blank" rel="noreferrer">{t('Open')}</a> : <span className="muted small">{t('Set the public page address first')}</span>}</td>}
            <td><div className="row end nowrap">
              {!x.is_active && <span className="pill muted-pill">{t('Inactive')}</span>}
              <button id={`tb-edit-${x.id}`} className="ghost small" aria-label={t('Edit')} onClick={() => { setNote(null); setEditing(x) }}><Pencil size={14} /></button>
              {x.is_active
                ? <button id={`tb-off-${x.id}`} className="ghost small danger" aria-label={t('Switch off')} disabled={busy} onClick={() => void setActive(x, false)}><Trash2 size={14} /></button>
                : <button id={`tb-on-${x.id}`} className="ghost small" disabled={busy} onClick={() => void setActive(x, true)}>{t('Restore')}</button>}
            </div></td></tr>))}</tbody>
      </table></div>
      {editing && <TableDialog table={editing} onClose={() => setEditing(null)} onSaved={async () => { setEditing(null); setNote(okNote(t('Saved'))); await load() }} />}
      {confirm.element}
    </section>
  )
}

function TableDialog({ table, onClose, onSaved }: { table: DiningTable; onClose: () => void; onSaved: () => void }) {
  const { t } = useT()
  const [f, setF] = useState({ area: table.area, name: table.name, seats: String(table.seats), shape: table.shape as string })
  const [note, setNote] = useState<Note | null>(null)
  const [busy, setBusy] = useState(false)
  async function save(e: React.FormEvent) {
    e.preventDefault()
    if (busy) return
    const name = f.name.trim(), seats = seatsOf(f.seats)
    if (!name) { setNote(badNote(t('Enter the table name.'))); return }
    if (Number.isNaN(seats)) { setNote(badNote(t('Seats must be a whole number from 1 to 50.'))); return }
    setBusy(true); setNote(null)
    const r = await supabase.from('dining_tables').update({ area: f.area.trim() || 'Main', name, seats, shape: f.shape }).eq('id', table.id).select('id')
    const bad = refused(r)
    if (bad) { setBusy(false); setNote(failNote(t, bad, { duplicate: t('A table with this name already exists') })); return }
    onSaved()
  }
  return (
    <Modal title={t('Edit table')} onClose={onClose}>
      <form className="stack" onSubmit={save}>
        <label className="field"><span>{t('Table')}</span><input id="tbe-name" required value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></label>
        <label className="field"><span>{t('Area')}</span><input id="tbe-area" value={f.area} onChange={(e) => setF({ ...f, area: e.target.value })} /></label>
        <label className="field"><span>{t('Seats')}</span><input id="tbe-seats" className="qty-in" type="number" min={1} max={50} value={f.seats} onChange={(e) => setF({ ...f, seats: e.target.value })} /></label>
        <label className="field"><span>{t('Shape')}</span><select id="tbe-shape" value={f.shape} onChange={(e) => setF({ ...f, shape: e.target.value })}>
          {SHAPES.map(([k, l]) => <option key={k} value={k}>{t(l)}</option>)}</select></label>
        <Msg note={note} />
        <div className="row end"><button type="button" className="ghost" onClick={onClose}>{t('Cancel')}</button><button id="tbe-save" className="primary" disabled={busy}>{t('Save')}</button></div>
      </form>
    </Modal>
  )
}
