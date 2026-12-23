import { useState } from 'react'
import { cardMethods } from '../../components/PayDialog'
import { useT } from '../../lib/i18n'
import { num, toMinor } from '../../lib/money'
import { useSession } from '../../lib/session'
import { supabase } from '../../lib/supabase'
import { failNote, refused } from './shared'

/**
 * Country rules kept as settings, never in code: cash ceiling per invoice, card networks, banknotes, quotation validity
 * and the HR rules used for leave, unpaid days and the end-of-service estimate.
 */
export function RulesSettings() {
  const { t } = useT()
  const s = useSession()
  const tn = s.tenant!
  const st = tn.settings ?? {}
  const d = tn.currency_decimals
  const [f, setF] = useState({
    cash_limit: st.cash_limit ? num(st.cash_limit, d) : '', cash_limit_mode: st.cash_limit_mode ?? 'off',
    card_methods: (st.card_methods?.length ? st.card_methods : cardMethods(tn.country_code)).join(', '),
    cash_notes: (st.cash_notes ?? []).join(', '), quote_valid_days: String(st.quote_valid_days ?? 14),
    hr_annual_leave_days: String(st.hr_annual_leave_days ?? 30), hr_days_per_month: String(st.hr_days_per_month ?? 26),
    hr_indemnity_first_days: String(st.hr_indemnity_first_days ?? 15), hr_indemnity_first_years: String(st.hr_indemnity_first_years ?? 5),
    hr_indemnity_after_days: String(st.hr_indemnity_after_days ?? 30), hr_indemnity_cap_months: String(st.hr_indemnity_cap_months ?? 18),
    hr_insurance_base: st.hr_insurance_base ?? 'basic',
  })
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const [busy, setBusy] = useState(false)
  async function save() {
    if (busy) return
    const stop = (text: string) => setMsg({ ok: false, text })
    // a wrong number is refused here: saved as it is, it would silently switch the rule off
    const limit = f.cash_limit.trim() ? toMinor(f.cash_limit, d) : 0
    if (!Number.isFinite(limit) || limit < 0) return stop(t('Enter a valid amount'))
    if (f.cash_limit_mode !== 'off' && limit === 0) return stop(t('Enter the cash ceiling, or choose “No check”.'))
    const notes = f.cash_notes.split(',').map((x) => x.trim()).filter(Boolean).map(Number)
    if (notes.some((x) => !Number.isFinite(x) || x <= 0)) return stop(t('Banknotes are numbers separated by commas, for example 1, 5, 10, 20.'))
    const methods = f.card_methods.split(',').map((x) => x.trim()).filter(Boolean)
    const days: Partial<Record<keyof typeof f, number | undefined>> = {}
    for (const [k, min, max] of [['quote_valid_days', 1, 365], ['hr_annual_leave_days', 0, 365], ['hr_days_per_month', 1, 31], ['hr_indemnity_first_days', 0, 365],
      ['hr_indemnity_first_years', 0, 60], ['hr_indemnity_after_days', 0, 365], ['hr_indemnity_cap_months', 0, 600]] as const) {
      const text = f[k].trim()
      if (text === '') { days[k] = undefined; continue }   // empty: the usual value applies
      const v = Number(text.replace(',', '.'))
      if (!Number.isFinite(v) || v < min || v > max) { document.getElementById(`rule-${k}`)?.focus(); return stop(t('Enter a number from {min} to {max}.', { min, max })) }
      days[k] = v
    }
    const next = {
      ...st,
      cash_limit: limit, cash_limit_mode: f.cash_limit_mode as 'off' | 'warn' | 'block',
      card_methods: methods, cash_notes: notes,
      quote_valid_days: days.quote_valid_days, hr_annual_leave_days: days.hr_annual_leave_days, hr_days_per_month: days.hr_days_per_month,
      hr_indemnity_first_days: days.hr_indemnity_first_days, hr_indemnity_first_years: days.hr_indemnity_first_years,
      hr_indemnity_after_days: days.hr_indemnity_after_days, hr_indemnity_cap_months: days.hr_indemnity_cap_months,
      hr_insurance_base: f.hr_insurance_base as 'basic' | 'gross',
    }
    setBusy(true); setMsg(null)
    const r = await supabase.from('tenants').update({ settings: next }).eq('id', tn.id).select('id')
    const bad = refused(r)
    setBusy(false); setMsg(bad ? { ok: false, text: failNote(t, bad).text } : { ok: true, text: t('Saved') }); if (!bad) await s.reload()
  }
  const fld = (k: keyof typeof f, label: string, hint?: string) => (
    <label className="field"><span>{t(label)}{k === 'cash_limit' ? ` (${tn.currency})` : ''}</span><input id={`rule-${k}`} inputMode="decimal" value={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.value })} />{hint && <small className="muted">{t(hint)}</small>}</label>)
  return (
    <section className="card grid2">
      <h2 className="span2">{t('Payments & compliance')}</h2>
      <p className="muted small span2">{t('Rules differ by country and sector. They are settings here, not fixed in the system. Check them against the regulations that apply to your business.')}</p>
      {fld('cash_limit', 'Cash ceiling per invoice', 'Leave empty for no ceiling.')}
      <label className="field"><span>{t('Above the ceiling')}</span>
        <select id="rule-cash_limit_mode" value={f.cash_limit_mode} onChange={(e) => setF({ ...f, cash_limit_mode: e.target.value as typeof f.cash_limit_mode })}>
          <option value="off">{t('No check')}</option><option value="warn">{t('Warn the cashier')}</option><option value="block">{t('Block cash above the ceiling')}</option></select></label>
      <label className="field span2"><span>{t('Card networks and wallets on the till')}</span>
        <input id="rule-card_methods" value={f.card_methods} onChange={(e) => setF({ ...f, card_methods: e.target.value })} />
        <small className="muted">{t('Separated by commas. The first one is used by the quick Card button.')}</small></label>
      {fld('cash_notes', 'Banknotes for quick cash buttons', 'e.g. 1, 5, 10, 20. Empty = the usual notes of your currency.')}
      {fld('quote_valid_days', 'Quotation valid for (days)')}
      <h3 className="span2 sub-h">{t('HR rules')}</h3>
      {fld('hr_annual_leave_days', 'Annual leave days per year')}
      {fld('hr_days_per_month', 'Days in a salary month (daily rate = salary ÷ days)')}
      {fld('hr_indemnity_first_days', 'End of service: days per year (first years)')}
      {fld('hr_indemnity_first_years', 'End of service: number of first years')}
      {fld('hr_indemnity_after_days', 'End of service: days per year after that')}
      {fld('hr_indemnity_cap_months', 'End of service: maximum (months of salary)')}
      <label className="field"><span>{t('Social insurance is calculated on')}</span><select id="rule-ins-base" value={f.hr_insurance_base} onChange={(e) => setF({ ...f, hr_insurance_base: e.target.value as 'basic' | 'gross' })}>
        <option value="basic">{t('Basic salary')}</option><option value="gross">{t('Basic salary + allowances')}</option></select></label>
      <div className="row end span2">{msg && <span className={msg.ok ? 'muted' : 'error'} role="status">{msg.text}</span>}<button className="primary" disabled={busy} onClick={() => void save()}>{t('Save')}</button></div>
    </section>
  )
}
