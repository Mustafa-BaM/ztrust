import { useEffect, useState } from 'react'
import { Logo } from '../components/ui'
import { LANGS, isRtl, loc, useT, type Lang } from '../lib/i18n'

interface Msg { business: string; logo: string | null; currency: string; decimals: number; lang: string
  lines: { name: string; qty: number; total: number; promo: string | null }[]; promo: number; tax: number; total: number; due: number; customer: string | null; points: number | null; tax_label?: string }

/** Customer-facing screen. Open it on the second screen of the till (the POS button opens it); it follows the cart live. */
export default function Display() {
  const [m, setM] = useState<Msg | null>(null)
  const { t, lang, setLang } = useT()
  // the screen speaks the language the till is in
  useEffect(() => { if (m?.lang && m.lang !== lang && LANGS.some((l) => l.code === m.lang)) setLang(m.lang as Lang) }, [m?.lang, lang, setLang])
  useEffect(() => {
    if (typeof BroadcastChannel === 'undefined') return
    // the till posts to a channel per business; listen to all of this browser's channels
    const tid = (() => { try { return localStorage.getItem('zt.tenant') } catch { return null } })()
    const ch = new BroadcastChannel(`zt-display-${tid}`)
    ch.onmessage = (e) => { if (e.data?.type === 'cart') setM(e.data as Msg) }
    return () => ch.close()
  }, [])
  const money = (v: number) => (m ? new Intl.NumberFormat(loc(m.lang), { style: 'currency', currency: m.currency, minimumFractionDigits: m.decimals, maximumFractionDigits: m.decimals }).format(v / 10 ** m.decimals) : '')
  return (
    <div className="display" dir={isRtl(lang) ? 'rtl' : 'ltr'}>
      <header>{m?.logo ? <img src={m.logo} alt="" /> : <Logo size={44} tile />}<h1>{m?.business ?? 'Z Trust'}</h1></header>
      {!m || m.lines.length === 0 ? <p className="display-welcome">{t('Welcome')}</p> : (
        <div className="display-body">
          <ul>{m.lines.map((l, i) => <li key={i}><span>{l.qty}× {l.name}{l.promo && <em> · {l.promo}</em>}</span><b>{money(l.total)}</b></li>)}</ul>
          <div className="display-totals">
            {m.promo > 0 && <div className="save"><span>{t('You save')}</span><span>{money(m.promo)}</span></div>}
            <div><span>{t(m.tax_label || 'Tax')}</span><span>{money(m.tax)}</span></div>
            <div className="grand"><span>{t('To pay')}</span><span>{money(m.due)}</span></div>
            {m.customer && <p>{m.customer}{m.points != null ? ` · ${m.points} ${t('points')}` : ''}</p>}
          </div>
        </div>)}
    </div>
  )
}
