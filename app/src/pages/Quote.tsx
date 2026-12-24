import { useState, type FormEvent } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { LangPicker } from '../components/LangPicker'
import { Logo } from '../components/ui'
import { useT } from '../lib/i18n'
import { useSession } from '../lib/session'
import { friendly, rpc } from '../lib/supabase'

/** Price request for a business larger than the largest package. Opened from the website and from Subscription; no account needed. */
export default function Quote() {
  const { t, lang } = useT()
  const s = useSession()
  const [params] = useSearchParams()
  const inApp = Boolean(params.get('t') && s.session)
  // null = not typed yet: a signed-in owner finds their own details filled in
  const [f, setF] = useState<Record<string, string | null>>({})
  const val = (k: string) => f[k] ?? (inApp ? { name: s.member?.display_name, business: s.tenant?.name, email: s.session?.user.email }[k] : undefined) ?? ''
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [done, setDone] = useState(false)
  const field = (k: string, label: string, attrs: Record<string, unknown> = {}) => (
    <label className="field"><span>{t(label)}</span><input id={`q-${k}`} value={val(k)} onChange={(e) => setF({ ...f, [k]: e.target.value })} {...attrs} /></label>)

  async function send(e: FormEvent) {
    e.preventDefault(); setBusy(true); setErr(null)
    try {
      await rpc('request_quote', { p: { name: val('name'), business: val('business'), phone: val('phone'), email: val('email'), country: val('country'), branches: val('branches'), users: val('users'), note: val('note'), website: val('website'), lang, tenant_id: params.get('t') } })
      setDone(true)
    } catch (x) { setErr(friendly((x as Error).message)) } finally { setBusy(false) }
  }
  return (
    <div className="auth">
      <div className="auth-card wide">
        <div className="row between"><Logo /><LangPicker /></div>
        {done ? (
          <div className="stack" role="status"><h1>{t('Your request has reached us')}</h1><p className="muted">{t('We will contact you with a price on the number or e-mail you gave.')}</p>
            {inApp && <Link className="button ghost" to="/subscription">{t('Back')}</Link>}</div>
        ) : (
          <form className="stack" onSubmit={send}>
            <div><h1>{t('Request a quote')}</h1><p className="muted">{t('Tell us the size of your business and we send you a price.')}</p></div>
            <div className="grid2">
              {field('name', 'Your name', { required: true, maxLength: 120, autoComplete: 'name' })}
              {field('business', 'Business name', { required: true, maxLength: 160, autoComplete: 'organization' })}
              {field('phone', 'Phone or WhatsApp', { type: 'tel', dir: 'ltr', maxLength: 25, autoComplete: 'tel' })}
              {field('email', 'E-mail', { type: 'email', dir: 'ltr', maxLength: 200, autoComplete: 'email' })}
              {field('branches', 'Number of branches', { type: 'number', required: true, min: 1, max: 9999, inputMode: 'numeric' })}
              {field('users', 'Number of users', { type: 'number', required: true, min: 1, max: 99999, inputMode: 'numeric' })}
              {field('country', 'Country', { maxLength: 80, autoComplete: 'country-name' })}
            </div>
            <label className="field"><span>{t('Anything else we should know?')}</span><textarea id="q-note" rows={3} maxLength={1000} value={val('note')} onChange={(e) => setF({ ...f, note: e.target.value })} /></label>
            <input className="hp" id="q-website" tabIndex={-1} autoComplete="off" aria-hidden="true" value={val('website')} onChange={(e) => setF({ ...f, website: e.target.value })} />
            {err && <p className="error" role="alert">{t(err)}</p>}
            <div className="row"><button className="primary" disabled={busy}>{t(busy ? 'Please wait…' : 'Send request')}</button>
              {inApp && <Link className="button ghost" to="/subscription">{t('Back')}</Link>}</div>
          </form>)}
      </div>
    </div>
  )
}
