import { CalendarDays, Database } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Logo } from '../components/ui'
import { countryName, currencyName, rn, useT } from '../lib/i18n'
import { LangPicker } from '../components/LangPicker'
import { useSession } from '../lib/session'
import { friendly, rpc, supabase } from '../lib/supabase'
import type { BusinessProfile, Country, FeatureModule } from '../lib/types'

import AuthHero from '../components/AuthHero'
import { FAMILY_LABEL as FAMILY, profileIcon } from '../lib/business'

/** Four short steps; everything else has a sensible default and can be changed later in Settings. */
export default function Onboarding() {
  const { t, lang } = useT()
  const s = useSession()
  const nav = useNavigate()
  const [countries, setCountries] = useState<Country[]>([])
  const [profiles, setProfiles] = useState<BusinessProfile[]>([])
  const [mods, setMods] = useState<FeatureModule[]>([])
  const [step, setStep] = useState(0)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [f, setF] = useState({
    country_code: 'KW', business_profile: '', name: '', name_ar: '', tax_number: '',
    branch_name: '', display_name: '', pin: '', brand_color: '#2346D8', language: lang,
  })
  const [sample, setSample] = useState(true)
  // the device's country is suggested once, and never over a choice the owner already made
  const picked = useRef(false)
  const [currencies, setCurrencies] = useState<string[]>([])
  // money and tax start from the country's usual values and stay editable: a shop may price in another currency or be exempt
  const [tax, setTax] = useState({ currency: '', rate: '', label: '', incl: true })
  const set = (k: keyof typeof f, v: string) => setF((p) => ({ ...p, [k]: v }))
  const country = countries.find((c) => c.code === f.country_code)
  const nm = (x: { name_en: string; name_ar: string }) => rn(x.name_en, x.name_ar)
  const sorted = [...countries].sort((a, b) => (a.code === 'XX' ? 1 : b.code === 'XX' ? -1 : countryName(a.code, lang).localeCompare(countryName(b.code, lang), lang)))
  const rate = Number(tax.rate.replace(',', '.'))
  const rateOk = tax.rate.trim() !== '' && Number.isFinite(rate) && rate >= 0 && rate <= 100
  useEffect(() => {
    if (country) setTax({ currency: country.currency, rate: String(country.vat_rate), label: country.tax_name ?? 'VAT', incl: country.prices_include_tax })
  }, [country?.code])   // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    void Promise.all([
      supabase.from('countries').select('*').order('name_en'),
      supabase.from('business_profiles').select('*').eq('launch', true).order('sort'),
      supabase.from('feature_modules').select('*').order('sort'),
      supabase.from('currencies').select('code').order('code'),
    ]).then(([c, p, m, cu]) => {
      const list = (c.data ?? []) as Country[]
      setCountries(list); setProfiles((p.data ?? []) as BusinessProfile[]); setMods((m.data ?? []) as FeatureModule[])
      setCurrencies(((cu.data ?? []) as { code: string }[]).map((x) => x.code))
      // start on the country the device is set to, when we serve it
      const region = (() => { try { return new Intl.Locale(navigator.language).maximize().region } catch { return undefined } })()
      if (region && !picked.current && list.some((x) => x.code === region)) { picked.current = true; setF((prev) => ({ ...prev, country_code: region })) }
    })
  }, [])

  async function finish() {
    setBusy(true); setErr(null)
    try {
      const id = await rpc<string>('create_tenant', { p: { ...f, language: lang, currency: tax.currency, vat_rate: rate, tax_label: tax.label.trim(), prices_include_tax: tax.incl } })
      if (sample) await rpc('load_demo_data', { p_tenant: id }).catch(() => null)   // a hiccup here must not block the new business
      await s.reload()
      nav('/dashboard', { replace: true })   // first stop: the welcome checklist
    } catch (e) { setErr(t(friendly((e as Error).message))) } finally { setBusy(false) }
  }

  /** What the card promises: only modules that exist today, then the ones coming for this type. */
  const promise = (p: BusinessProfile) => {
    const keys = Object.entries(p.modules).filter(([, v]) => v === 2).map(([k]) => k)
    const ready = mods.filter((m) => m.built && keys.includes(m.key)).map(nm)
    const soon = mods.filter((m) => !m.built && keys.includes(m.key)).map(nm)
    return { ready: [t('Sales, stock, customers, accounting'), ...ready].join(' · '), soon: soon.join(' · ') }
  }
  const families = [...new Set(profiles.map((p) => p.family))]
  const steps = [t('Country'), t('Business type'), t('Business details'), t('You')]
  const canNext = [!!country && !!tax.currency && rateOk, !!f.business_profile, f.name.trim().length > 1, f.display_name.trim().length > 0 && /^\d{4,6}$/.test(f.pin)][step]

  return (
    <div className="auth split">
      <AuthHero active={f.business_profile} />
      <div className={`auth-card wide ${step === 1 ? 'wider' : ''}`}>
        <div className="auth-brand"><Logo size={44} tile /><h1 className="wordmark">{t('Set up your business')}</h1></div>
        <div className="row end"><LangPicker /></div>
        <ol className="steps">{steps.map((x, i) => <li key={x} className={i === step ? 'on' : i < step ? 'done' : ''}>{x}</li>)}</ol>

        {step === 0 && (
          <div className="grid2">
            <label className="field span2"><span>{t('Where is the business?')}</span>
              <select id="ob-country" value={f.country_code} onChange={(e) => { picked.current = true; set('country_code', e.target.value) }}>
                {sorted.map((c) => <option key={c.code} value={c.code}>{c.code === 'XX' ? t('Another country') : countryName(c.code, lang)}</option>)}
              </select></label>
            <label className="field"><span>{t('Currency')}</span>
              <select id="ob-currency" value={tax.currency} onChange={(e) => setTax({ ...tax, currency: e.target.value })}>
                {(currencies.length ? currencies : [tax.currency]).filter(Boolean).map((c) => <option key={c} value={c}>{currencyName(c, lang)}</option>)}
              </select></label>
            <label className="field"><span>{t('Tax rate %')}</span>
              <input id="ob-tax-rate" inputMode="decimal" value={tax.rate} onChange={(e) => setTax({ ...tax, rate: e.target.value })} /></label>
            <label className="field"><span>{t('What the tax is called')}</span>
              <input id="ob-tax-label" value={tax.label} maxLength={20} onChange={(e) => setTax({ ...tax, label: e.target.value })} /></label>
            <label className="check"><input id="ob-tax-incl" type="checkbox" checked={tax.incl} onChange={(e) => setTax({ ...tax, incl: e.target.checked })} />{t('Prices already include the tax')}</label>
            {!rateOk && <p className="error span2">{t('Enter a tax rate between 0 and 100.')}</p>}
            <p className="muted small span2">{t('These are the usual values for this country. Check them with your accountant; you can change them later in Settings.')} {t('Use 0 if you do not charge a sales tax.')}</p>
          </div>
        )}
        {step === 1 && (
          <div className="stack">
            <p className="muted">{t('Pick the closest match. Z Trust shows the tools this kind of business needs and hides the rest; you can change it later.')}</p>
            {families.map((fam) => (
              <div key={fam} className="stack tight">
                <h3 className="fam-head">{t(FAMILY[fam])}</h3>
                <div className="profile-grid">
                  {profiles.filter((p) => p.family === fam).map((p) => {
                    const Icon = profileIcon(p.key)
                    const pr = promise(p)
                    return (
                      <button key={p.key} className={`choice profile fam-${p.family} ${f.business_profile === p.key ? 'on' : ''}`} aria-pressed={f.business_profile === p.key} onClick={() => set('business_profile', p.key)}>
                        <span className="choice-ico"><Icon size={20} aria-hidden="true" /></span>
                        <b>{nm(p)}</b>
                        <span>{pr.ready}</span>
                        {pr.soon && <span className="soon"><CalendarDays size={12} aria-hidden="true" /> {t('Coming')}: {pr.soon}</span>}
                      </button>)
                  })}
                </div>
              </div>
            ))}
          </div>
        )}
        {step === 2 && (
          <div className="grid2">
            <label className="field"><span>{t('Business name (English)')}</span><input id="ob-name" value={f.name} onChange={(e) => set('name', e.target.value)} /></label>
            <label className="field"><span>{t('Business name (Arabic)')}</span><input id="ob-name-ar" dir="rtl" value={f.name_ar} onChange={(e) => set('name_ar', e.target.value)} /></label>
            <label className="field"><span>{t('First branch name')}</span><input id="ob-branch" value={f.branch_name} placeholder={t('Main branch')} onChange={(e) => set('branch_name', e.target.value)} /></label>
            <label className="field"><span>{t('Tax number (optional)')}</span><input id="ob-tax" value={f.tax_number} onChange={(e) => set('tax_number', e.target.value)} /></label>
            <label className="field"><span>{t('Brand colour')}</span><input id="ob-color" type="color" value={f.brand_color} onChange={(e) => set('brand_color', e.target.value)} /></label>
          </div>
        )}
        {step === 3 && (
          <div className="grid2">
            <label className="field"><span>{t('Your name')}</span><input id="ob-display" value={f.display_name} onChange={(e) => set('display_name', e.target.value)} /></label>
            <label className="field"><span>{t('Approval PIN (4–6 digits)')}</span>
              <input id="ob-pin" type="password" inputMode="numeric" maxLength={6} value={f.pin} onChange={(e) => set('pin', e.target.value.replace(/\D/g, ''))} /></label>
            <p className="muted span2">{t('You will use this PIN to approve discounts, refunds and cancellations at the till.')}</p>
            <label className="check-card span2"><input id="ob-sample" type="checkbox" checked={sample} onChange={(e) => setSample(e.target.checked)} />
              <Database size={18} aria-hidden="true" />
              <span><b>{t('Start with sample products')}</b><small>{t('A ready catalog for your business type so you can try a sale right away. Hide it later with one click.')}</small></span></label>
          </div>
        )}

        {err && <p className="error">{err}</p>}
        <div className="row between">
          <button className="ghost" disabled={step === 0} onClick={() => setStep(step - 1)}>{t('Back')}</button>
          {step < 3
            ? <button className="primary" disabled={!canNext} onClick={() => setStep(step + 1)}>{t('Next')}</button>
            : <button className="primary" disabled={!canNext || busy} onClick={finish}>{busy ? t('Please wait…') : t('Open my business')}</button>}
        </div>
      </div>
    </div>
  )
}
