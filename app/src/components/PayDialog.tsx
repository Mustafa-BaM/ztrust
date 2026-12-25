import { useEffect, useMemo, useRef, useState } from 'react'
import { useT } from '../lib/i18n'
import { fmt, num, toMinor } from '../lib/money'
import { parseError, rpc } from '../lib/supabase'
import type { Customer, Tenant, Tender, TenderEntry } from '../lib/types'
import { tenderLabel } from './Receipt'
import { Modal } from './ui'

const TENDERS: Tender[] = ['cash', 'card', 'on_account', 'payment_link', 'bank_transfer', 'store_credit']

/** Default card networks and wallets per country (first = default). A business can replace the list in Settings. Stored with the payment so the tender report splits them. */
export const CARD_METHODS: Record<string, string[]> = {
  KW: ['K-Net', 'Visa / Mastercard', 'Apple Pay'],
  SA: ['mada', 'Visa / Mastercard', 'Apple Pay', 'STC Pay'],
  AE: ['Visa / Mastercard', 'Apple Pay', 'Google Pay'],
  BH: ['BenefitPay', 'Visa / Mastercard', 'Apple Pay'],
  QA: ['NAPS', 'Visa / Mastercard', 'Apple Pay'],
  OM: ['OmanNet', 'Visa / Mastercard', 'Apple Pay'],
}
export const cardMethods = (country: string) => CARD_METHODS[country] ?? ['Visa / Mastercard', 'Apple Pay']
/** What this business offers: its own list from Settings, else the country's usual networks. */
export const methodsFor = (t: Pick<Tenant, 'country_code' | 'settings'>) => (t.settings?.card_methods?.length ? t.settings.card_methods : cardMethods(t.country_code))

/** Banknotes per currency (major units); a business can set its own in Settings. */
const CASH_NOTES: Record<string, number[]> = {
  KWD: [0.25, 0.5, 1, 5, 10, 20], BHD: [0.5, 1, 5, 10, 20], OMR: [0.1, 0.5, 1, 5, 10, 20, 50], JOD: [1, 5, 10, 20, 50],
  SAR: [5, 10, 50, 100, 200, 500], AED: [5, 10, 20, 50, 100, 200, 500], QAR: [1, 5, 10, 50, 100, 500], EGP: [5, 10, 20, 50, 100, 200],
  USD: [1, 5, 10, 20, 50, 100], EUR: [5, 10, 20, 50, 100, 200], GBP: [5, 10, 20, 50], JPY: [1000, 5000, 10000],
}
export const notesFor = (t: Pick<Tenant, 'currency' | 'settings'>) => (t.settings?.cash_notes?.length ? t.settings.cash_notes : CASH_NOTES[t.currency] ?? [1, 5, 10, 20, 50, 100])

/** Suggests the next banknotes above the amount due. */
function quickCash(due: number, decimals: number, notes: number[]): number[] {
  const unit = 10 ** decimals
  const out = new Set<number>([due])
  for (const n of notes) { const v = Math.ceil(due / (n * unit)) * n * unit; if (v >= due) out.add(v) }
  return [...out].sort((a, b) => a - b).slice(0, 5)
}

export interface Tip { amount: number; tender: 'cash' | 'card' }

/**
 * Split payment: any number of tenders until the remaining amount is zero.
 * Cash may be over-tendered; the difference is change. On account, payment link and store credit need a customer.
 */
export function PayDialog({ total, tenant, customer, online, creditOffline, channels = [], points = null, cod = false, giftCards = false, initial, covered = false, tips = false, initialTip = null, onClose, onConfirm, onPickCustomer }: {
  total: number; tenant: Tenant; customer: Customer | null; online: boolean
  /** may sell above credit limits, so the balance does not have to be checked with the server */
  creditOffline: boolean
  channels?: { id: string; display_name: string }[]
  /** the customer's loyalty points (null = loyalty off or no customer) */
  points?: number | null
  /** own delivery: the driver collects cash on delivery */
  cod?: boolean
  giftCards?: boolean
  /** payments entered before the sale was refused, put back so they are not keyed twice */
  initial?: { entries: TenderEntry[]; change: number }
  /** another dialog (the customer picker) is open on top: Enter belongs to it */
  covered?: boolean
  /** the business records staff tips: a tip can be keyed with the payment (it is not part of the invoice) */
  tips?: boolean; initialTip?: Tip | null
  onClose: () => void; onConfirm: (t: TenderEntry[], change: number, tip?: Tip | null) => void; onPickCustomer: () => void
}) {
  const { t, lang } = useT()
  const pv = Number(tenant.settings?.loyalty_point_value ?? 0), minPts = Number(tenant.settings?.loyalty_min_points ?? 0)
  const pointsValue = points != null && pv > 0 ? Math.floor(points * pv) : 0
  const tenders: Tender[] = [...TENDERS.filter((x) => x !== 'on_account' || tenant.features?.credit), ...(points != null && pv > 0 ? ['loyalty' as Tender] : []), ...(giftCards ? ['gift_card' as Tender] : []), ...(cod ? ['cod' as Tender] : [])]
  const shown: Tender[] = [...tenders, ...(channels.length ? (['platform'] as Tender[]) : [])]
  const d = tenant.currency_decimals
  const [entries, setEntries] = useState<TenderEntry[]>(initial?.entries ?? [])
  const [tender, setTender] = useState<Tender>('cash')
  const [change, setChange] = useState(initial?.change ?? 0)
  const [err, setErr] = useState<string | null>(null)
  const paid = entries.reduce((a, e) => a + e.amount, 0)
  const remaining = total - paid
  const [amount, setAmount] = useState(num(total, d))
  const [ref, setRef] = useState('')
  const [channel, setChannel] = useState(channels[0]?.id ?? '')
  const methods = methodsFor(tenant)
  const [method, setMethod] = useState(methods[0])
  const input = useRef<HTMLInputElement>(null)
  // the tip: what the guest leaves on top of the bill, in cash or on the card
  const [tipText, setTipText] = useState(initialTip?.amount ? num(initialTip.amount, d) : '')
  const [tipTender, setTipTender] = useState<'cash' | 'card' | null>(initialTip?.tender ?? null)
  const tipValue = tips && tipText.trim() ? toMinor(tipText, d) : 0
  const tipBad = tips && tipText.trim() !== '' && (!Number.isFinite(tipValue) || tipValue < 0)
  const tipHow: 'cash' | 'card' = tipTender ?? (entries.some((e) => e.tender === 'card') || (entries.length === 0 && tender === 'card') ? 'card' : 'cash')
  const tip: Tip | null = tips && !tipBad && tipValue > 0 ? { amount: tipValue, tender: tipHow } : null
  // a cash tip comes out of the change first
  const changeOut = tip?.tender === 'cash' ? Math.max(change - tip.amount, 0) : change
  const confirm = () => { if (remaining === 0 && !tipBad) onConfirm(entries, changeOut, tip) }

  useEffect(() => { setAmount(num(Math.max(remaining, 0), d)); input.current?.select() }, [remaining, d])
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === 'Enter' && remaining === 0 && !covered && !tipBad) { e.preventDefault(); onConfirm(entries, changeOut, tip) } }
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  }, [remaining, entries, changeOut, onConfirm, covered, tipBad, tip?.amount, tip?.tender])   // eslint-disable-line react-hooks/exhaustive-deps

  const needsCustomer = (x: Tender) => x === 'on_account' || x === 'payment_link' || x === 'store_credit'
  // the customer was taken off the sale: payments that belong to a customer go with them
  useEffect(() => {
    if (customer) return
    setEntries((cur) => (cur.some((e) => needsCustomer(e.tender)) ? cur.filter((e) => !needsCustomer(e.tender)) : cur))
    setTender((cur) => (needsCustomer(cur) ? 'cash' : cur))
  }, [customer])
  const [giftBal, setGiftBal] = useState<string | null>(null)
  async function checkGift() {
    if (!ref.trim()) return setGiftBal(null)
    try {
      const r = await rpc<{ balance: number; status: string; expires_on: string | null } | null>('gift_card_check', { p_tenant: tenant.id, p_code: ref })
      setGiftBal(r ? (r.status === 'active' ? t('Balance {v}', { v: fmt(r.balance, tenant, lang) }) : t('This card is not active')) : t('Card not found'))
      if (r && r.status === 'active') setAmount(num(Math.min(r.balance, Math.max(remaining, 0)), d))
    } catch (e) { const p = parseError(e); setGiftBal(t(p.kind === 'message' ? p.message : 'The card could not be checked. Try again.')) }
  }
  const usedPts = entries.filter((e) => e.tender === 'loyalty').reduce((a, e) => a + e.amount, 0)
  /** why a payment method cannot be used right now (null = it can) */
  const blocked = (x: Tender): string | null => {
    if (needsCustomer(x) && !customer) return t('Choose a customer first')
    // only the server knows what the customer owes or has left; without it these cannot be promised
    if (!online && (['payment_link', 'loyalty', 'store_credit', 'gift_card', 'cod'].includes(x) || (x === 'on_account' && !creditOffline))) return t('Needs internet')
    if (x === 'loyalty' && (points ?? 0) < Math.max(minPts, 1)) return t('Not enough points to pay with yet')
    if (x === 'loyalty' && pointsValue - usedPts <= 0) return t('All the points are already used on this sale')
    return null
  }
  const disabled = (x: Tender) => blocked(x) !== null
  const suggestions = useMemo(() => quickCash(Math.max(remaining, 0), d, notesFor(tenant)), [remaining, d])

  // cash ceiling per invoice (Settings → Business): warn or block above it
  const cashLimit = Number(tenant.settings?.cash_limit ?? 0), cashMode = String(tenant.settings?.cash_limit_mode ?? 'off')
  const cashSoFar = entries.filter((e) => e.tender === 'cash').reduce((a, e) => a + e.amount, 0)
  const overCash = (add: number) => cashMode !== 'off' && cashLimit > 0 && cashSoFar + add > cashLimit
  const [cashWarn, setCashWarn] = useState<string | null>(null)

  function add(value?: number) {
    if (remaining <= 0) return
    const v = value ?? toMinor(amount, d)
    setErr(null); setCashWarn(null)
    const why = blocked(tender)
    if (why) { setErr(why); return }
    if (!Number.isFinite(v)) { setErr(t('Enter a valid amount')); input.current?.select(); return }
    if (v <= 0) { setErr(t('Enter an amount above zero')); input.current?.select(); return }
    if (tender === 'cash' && overCash(Math.min(v, remaining))) {
      const msg = t('Cash on one invoice is limited to {v}. Take the rest by card or another method.', { v: fmt(cashLimit, tenant, lang) })
      if (cashMode === 'block') { setCashWarn(msg); setAmount(num(Math.max(cashLimit - cashSoFar, 0), d)); return }
      setCashWarn(msg)
    }
    if (tender === 'cash' && v > remaining) {
      setChange(v - remaining)
      setEntries([...entries, { tender: 'cash', amount: remaining }])
    } else {
      if (tender === 'platform' && !channel) { setErr(t('Choose the delivery platform')); return }
      if (tender === 'gift_card' && !ref.trim()) { setErr(t('Scan or type the gift card code')); return }
      const cap = tender === 'loyalty' ? Math.min(v, remaining, pointsValue - usedPts) : Math.min(v, remaining)
      setEntries([...entries, { tender, amount: cap, reference: ref || undefined, channel_id: tender === 'platform' ? channel : undefined, method: tender === 'card' ? method : undefined }])
    }
    setRef('')
  }

  return (
    <Modal title={t('Payment')} onClose={onClose} wide>
      <div className="pay">
        <div className="pay-total">
          <span>{t('Total')}</span><b>{fmt(total, tenant, lang)}</b>
          <span>{t('Remaining')}</span><b className={remaining === 0 ? 'ok' : ''}>{fmt(Math.max(remaining, 0), tenant, lang)}</b>
          {change > 0 && <><span>{tip?.tender === 'cash' ? t('Change after the tip') : t('Change')}</span><b className="amber">{fmt(changeOut, tenant, lang)}</b></>}
        </div>

        <div className="tender-row" role="radiogroup" aria-label={t('Payment method')}>
          {shown.map((x) => (
            <button key={x} role="radio" aria-checked={tender === x} className={`tender ${tender === x ? 'on' : ''}`}
                    disabled={disabled(x)} onClick={() => { setTender(x); setErr(null) }} title={blocked(x) ?? ''}>
              {tenderLabel(x, lang)}
            </button>
          ))}
        </div>
        {tender === 'card' && (
          <div className="method-row" role="radiogroup" aria-label={t('Card or wallet')}>
            {methods.map((m) => <button key={m} type="button" role="radio" aria-checked={method === m} className={`chipbtn ${method === m ? 'on' : ''}`} onClick={() => setMethod(m)}>{m}</button>)}
          </div>)}
        {points != null && <p className="muted small">{t('{n} points available, worth {v}', { n: points, v: fmt(pointsValue, tenant, lang) })}{minPts > 0 ? ` · ${t('minimum {n} points', { n: minPts })}` : ''}</p>}
        {shown.filter((x) => blocked(x) && !(needsCustomer(x) && !customer)).map((x) => <p key={x} className="muted small">{tenderLabel(x, lang)}: {blocked(x)}</p>)}
        {!customer && <button className="link" onClick={onPickCustomer}>{t('Add a customer to use on account, payment link or store credit')}</button>}

        {remaining > 0 && (
          <form className="pay-entry" onSubmit={(e) => { e.preventDefault(); add() }}>
            <label className="field"><span>{tender === 'cash' ? t('Cash received') : t('Amount')}</span>
              <input id="pay-amount" ref={input} inputMode="decimal" autoFocus value={amount} onChange={(e) => { setAmount(e.target.value); setErr(null) }} /></label>
            {tender === 'platform' && (
              <label className="field"><span>{t('Platform')}</span>
                <select id="pay-channel" value={channel} onChange={(e) => setChannel(e.target.value)}>{channels.map((c) => <option key={c.id} value={c.id}>{c.display_name}</option>)}</select></label>
            )}
            {tender === 'platform' && (
              <label className="field"><span>{t('Platform order number')}</span><input id="pay-ext" value={ref} onChange={(e) => setRef(e.target.value)} /></label>
            )}
            {tender === 'gift_card' && (
              <label className="field"><span>{t('Gift card code')}</span><input id="pay-gift" value={ref} onChange={(e) => setRef(e.target.value.toUpperCase())} onBlur={() => void checkGift()} /></label>
            )}
            {tender === 'gift_card' && giftBal && <p className="muted small span2">{giftBal}</p>}
            {(tender === 'card' || tender === 'bank_transfer') && (
              <label className="field"><span>{t('Reference (approval code)')}</span><input id="pay-ref" value={ref} onChange={(e) => setRef(e.target.value)} /></label>
            )}
            <button className="primary" type="submit">{t('Add payment')}</button>
          </form>
        )}
        {err && <p id="pay-error" className="error" role="alert">{err}</p>}
        {cashWarn && <p className={cashMode === 'block' ? 'error' : 'amber-note'} role="alert">{cashWarn}</p>}
        {remaining > 0 && tender === 'cash' && (
          <div className="quick">{suggestions.map((v) => <button key={v} className="chipbtn" onClick={() => add(v)}>{num(v, d)}</button>)}</div>
        )}

        {initial && initial.entries.length > 0 && <p className="muted small">{t('The payments entered before are still here. Check them, then complete the sale.')}</p>}
        {entries.length > 0 && (
          <ul className="entries">
            {entries.map((e, i) => (
              <li key={i}><span>{e.tender === 'platform' ? channels.find((c) => c.id === e.channel_id)?.display_name : e.method ?? tenderLabel(e.tender, lang)}{e.reference ? ` · ${e.reference}` : ''}</span><b>{fmt(e.amount, tenant, lang)}</b>
                <button className="icon" aria-label={t('Remove')} onClick={() => { setEntries(entries.filter((_, j) => j !== i)); if (e.tender === 'cash') setChange(0) }}>✕</button></li>
            ))}
          </ul>
        )}

        {tips && (
          <div className="tip-row">
            <label className="field"><span>{t('Tip for the staff (not part of the bill)')}</span>
              <input id="pay-tip" inputMode="decimal" placeholder={num(0, d)} value={tipText} onChange={(e) => setTipText(e.target.value)} /></label>
            <div className="seg" role="group" aria-label={t('Tip paid')}>
              <button type="button" id="tip-cash" className={tipHow === 'cash' ? 'on' : ''} onClick={() => setTipTender('cash')}>{tenderLabel('cash', lang)}</button>
              <button type="button" id="tip-card" className={tipHow === 'card' ? 'on' : ''} onClick={() => setTipTender('card')}>{tenderLabel('card', lang)}</button>
            </div>
            {tip && <p className="muted small span2" id="tip-note">{tip.tender === 'card' ? t('Charge the card {v} in all: the bill plus the tip.', { v: fmt(entries.filter((e) => e.tender === 'card').reduce((a, e) => a + e.amount, 0) + (tender === 'card' ? Math.max(remaining, 0) : 0) + tip.amount, tenant, lang) }) : t('The tip goes into the drawer and is counted apart from sales.')}</p>}
            {tipBad && <p className="error small span2" role="alert">{t('Enter a valid amount')}</p>}
          </div>)}
        <div className="row end">
          <button className="ghost" onClick={onClose}>{t('Back to cart')}</button>
          <button className="primary big" disabled={remaining !== 0 || tipBad} onClick={confirm}>{t('Complete sale')} <kbd>Enter</kbd></button>
        </div>
      </div>
    </Modal>
  )
}
