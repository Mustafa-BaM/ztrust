import { Check, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { dateLocale, useName, useT } from '../../lib/i18n'
import { fmt, num, toMinor } from '../../lib/money'
import { useSession } from '../../lib/session'
import { parseError, rpc, supabase } from '../../lib/supabase'
import { taxLabel } from '../../lib/tax'
import type { Customer, Item, OnlineOrder, Tenant } from '../../lib/types'
import { useConfirm } from '../Confirm'
import { Modal } from '../ui'

/** Sell a gift card: the amount, and the code if a pre-printed card is used (otherwise a code is made). */
export function GiftCardDialog({ item, decimals, onAdd, onClose }: { item: Item; decimals: number; onAdd: (amount: number, code: string) => void; onClose: () => void }) {
  const { t } = useT()
  const s = useSession()
  const [amount, setAmount] = useState(item.price ? num(item.price, decimals) : '')
  const [code, setCode] = useState('')
  const [err, setErr] = useState<string | null>(null)
  function save() {
    const v = toMinor(amount, decimals)
    if (!amount.trim() || !Number.isFinite(v)) { setErr(t('Enter a valid amount')); return }
    if (v <= 0) { setErr(t('Enter an amount above zero')); return }
    onAdd(v, code.trim().toUpperCase())
  }
  return (
    <Modal title={t('Gift card')} onClose={onClose}>
      <form className="stack" onSubmit={(e) => { e.preventDefault(); save() }}>
        <label className="field"><span>{t('Amount')}</span><input id="gc-amount" autoFocus inputMode="decimal" value={amount} onChange={(e) => { setAmount(e.target.value); setErr(null) }} /></label>
        <label className="field"><span>{t('Card code (scan a pre-printed card, or leave empty for a new code)')}</span><input id="gc-code" value={code} onChange={(e) => setCode(e.target.value)} /></label>
        {err && <p className="error" role="alert">{err}</p>}
        <p className="muted small">{t('No {tax} is charged on a gift card; {tax} applies when it is spent.', { tax: taxLabel(s.tenant) })}</p>
        <div className="row end"><button type="button" className="ghost" onClick={onClose}>{t('Cancel')}</button><button className="primary">{t('Add to sale')}</button></div>
      </form>
    </Modal>
  )
}

export interface DeliveryInfo { address: string; phone: string; note: string; driver_id: string | null; zone_id?: string | null; fee?: number; zone_name?: string }
export interface DeliveryZone { id: string; name: string; name_ar: string | null; fee: number; min_order: number; eta_min: number | null }

/** Delivery by our own driver: where to, which driver (or later), and the payment can be cash on delivery. */
export function DeliveryDialog({ customer, drivers, initial, onSave, onClose, onPickCustomer, zones = [], decimals = 3 }: {
  customer: Customer | null; drivers: { user_id: string; display_name: string }[]; initial: DeliveryInfo | null; zones?: DeliveryZone[]; decimals?: number
  onSave: (d: DeliveryInfo | null) => void; onClose: () => void; onPickCustomer: () => void
}) {
  const { t } = useT()
  const nameOf = useName()
  const [f, setF] = useState<DeliveryInfo>(initial ?? { address: customer?.address ?? '', phone: customer?.phone ?? '', note: '', driver_id: null })
  const [err, setErr] = useState<string | null>(null)
  // a customer chosen while this is open fills what is still empty; what was typed stays
  const seen = useRef(customer?.id ?? null)
  useEffect(() => {
    if ((customer?.id ?? null) === seen.current) return
    seen.current = customer?.id ?? null
    if (customer) setF((cur) => ({ ...cur, address: cur.address.trim() ? cur.address : customer.address ?? '', phone: cur.phone.trim() ? cur.phone : customer.phone ?? '' }))
  }, [customer])
  function save() {
    if (!f.address.trim()) { setErr(t('Enter the delivery address')); return }
    onSave({ ...f, address: f.address.trim(), phone: f.phone.trim() })
  }
  return (
    <Modal title={t('Own delivery')} onClose={onClose}>
      <form className="stack" noValidate onSubmit={(e) => { e.preventDefault(); save() }}>
        <div className="row"><button type="button" className="ghost" onClick={onPickCustomer}>{customer ? customer.name : t('Choose customer')}</button></div>
        <label className="field"><span>{t('Address')}</span><textarea id="dl-address" rows={2} required value={f.address} onChange={(e) => { setF({ ...f, address: e.target.value }); setErr(null) }} placeholder={t('Area, block, street, house, floor')} /></label>
        {zones.length > 0 && <label className="field"><span>{t('Delivery zone')}</span><select id="dl-zone" value={f.zone_id ?? ''} onChange={(e) => { const z = zones.find((x) => x.id === e.target.value); setF({ ...f, zone_id: z?.id ?? null, fee: z?.fee ?? 0, zone_name: z?.name }) }}>
          <option value="">—</option>{zones.map((z) => <option key={z.id} value={z.id}>{nameOf(z)} · {t('fee')} {num(z.fee, decimals)}{z.min_order ? ` · ${t('min.')} ${num(z.min_order, decimals)}` : ''}{z.eta_min ? ` · ${z.eta_min} ${t('min')}` : ''}</option>)}</select></label>}
        <label className="field"><span>{t('Phone')}</span><input id="dl-phone" inputMode="tel" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} /></label>
        <label className="field"><span>{t('Driver')}</span><select id="dl-driver" value={f.driver_id ?? ''} onChange={(e) => setF({ ...f, driver_id: e.target.value || null })}>
          <option value="">{t('Assign later')}</option>{drivers.map((m) => <option key={m.user_id} value={m.user_id}>{m.display_name}</option>)}</select></label>
        <label className="field"><span>{t('Note for the driver')}</span><input id="dl-note" value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} /></label>
        <p className="muted small">{t('To let the customer pay the driver, choose “Cash on delivery” when paying.')}</p>
        {err && <p className="error" role="alert">{err}</p>}
        <div className="row end">{initial && <button type="button" className="ghost danger" onClick={() => onSave(null)}>{t('Not a delivery')}</button>}
          <button type="button" className="ghost" onClick={onClose}>{t('Cancel')}</button><button className="primary">{t('Save')}</button></div>
      </form>
    </Modal>
  )
}

/** Orders customers placed from the table QR or the kiosk: accept (to the kitchen / table), reject, or take payment. */
export function IncomingOrders({ orders, tenant, onClose, onChanged, onPay }: {
  orders: OnlineOrder[]; tenant: Tenant; onClose: () => void; onChanged: () => void; onPay: (o: OnlineOrder) => void
}) {
  const { t, lang } = useT()
  const nameOf = useName()
  const confirm = useConfirm()
  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [tables, setTables] = useState<Record<string, string>>({})
  useEffect(() => { void supabase.from('dining_tables').select('id, name').eq('tenant_id', tenant.id).then(({ data }) => setTables(Object.fromEntries((data ?? []).map((x) => [x.id, x.name])))) }, [tenant.id])
  const fail = (e: unknown) => { const p = parseError(e); setErr(p.kind === 'message' ? t(p.message) : t('Not allowed')) }
  async function handle(o: OnlineOrder, accept: boolean) {
    if (busy) return
    if (!accept && !(await confirm({ title: t('Reject order #{n}?', { n: o.number }), body: t('The customer is told the order was not accepted. This cannot be undone.'), confirmLabel: t('Reject order'), danger: true }))) return
    setErr(null); setBusy(o.id)
    try { await rpc('handle_online_order', { p_id: o.id, p_accept: accept }); onChanged() } catch (e) { fail(e) } finally { setBusy(null) }
  }
  /** kiosk: the order is accepted first, then its lines go to the till */
  async function pay(o: OnlineOrder) {
    if (busy) return
    setErr(null)
    if (o.status === 'pending') {
      setBusy(o.id)
      try { await rpc('handle_online_order', { p_id: o.id, p_accept: true }) } catch (e) { fail(e); return } finally { setBusy(null) }
    }
    onPay(o)
  }
  return (
    <Modal title={t('Online orders')} onClose={onClose} wide>
      <div className="stack">
        {orders.length === 0 && <p className="muted">{t('No orders waiting.')}</p>}
        {orders.map((o) => (
          <div key={o.id} className="card incoming">
            <div className="row between"><b>#{o.number} · {o.source === 'qr' ? `${t('Table')} ${o.table_id ? tables[o.table_id] ?? '' : ''}` : t('Kiosk')}</b>
              <span className="muted small">{new Date(o.created_at).toLocaleTimeString(dateLocale(), { hour: '2-digit', minute: '2-digit' })}{o.name ? ` · ${o.name}` : ''}</span></div>
            <ul className="plain-list">{o.lines.map((l, i) => <li key={i}>{Number(l.qty)}× {nameOf(l)}{l.note ? ` · ${l.note}` : ''}</li>)}</ul>
            {o.note && <p className="muted small">» {o.note}</p>}
            <div className="row between"><b>{fmt(o.total, tenant, lang)}</b>
              <div className="row">
                {o.status === 'pending' && <button className="ghost danger" disabled={busy === o.id} onClick={() => void handle(o, false)}><X size={15} />{t('Reject')}</button>}
                {o.status === 'pending' && o.source === 'qr' && <button className="primary" disabled={busy === o.id} onClick={() => void handle(o, true)}><Check size={15} />{t('Accept and send to kitchen')}</button>}
                {o.source === 'kiosk' && <button className="primary" disabled={busy === o.id} onClick={() => void pay(o)}>{t('Take payment')}</button>}
              </div></div>
          </div>))}
        {err && <p className="error" role="alert">{err}</p>}
      </div>
      {confirm.element}
    </Modal>
  )
}
