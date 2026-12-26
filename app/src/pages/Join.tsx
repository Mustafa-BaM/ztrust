import { useEffect, useState } from 'react'
import { useParams } from 'react-router-dom'
import { Logo } from '../components/ui'
import { useT } from '../lib/i18n'
import { useSession } from '../lib/session'
import { friendly, parseError, rpc } from '../lib/supabase'
import Login from './Login'

interface Info {
  status: 'open' | 'used' | 'cancelled' | 'expired' | 'unknown'
  business?: string; business_ar?: string | null; role?: string; role_name?: string; role_name_ar?: string; display_name?: string
  email_needed?: boolean; email_hint?: string | null
}
/** the invitation being answered: kept on the device so the person comes back to it after confirming their e-mail */
export const JOIN_KEY = 'zt.join'

/** The page behind a staff invitation link: who invites, as what, then sign in (or make an account) and join. */
export default function Join() {
  const { token = '' } = useParams()
  const { t, lang } = useT()
  const s = useSession()
  const [info, setInfo] = useState<Info | null | undefined>(undefined)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)

  useEffect(() => { rpc<Info>('staff_invite_info', { p_token: token }).then(setInfo).catch(() => setInfo(null)) }, [token])
  useEffect(() => {
    if (info?.status === 'open') localStorage.setItem(JOIN_KEY, token)
    else if (info && localStorage.getItem(JOIN_KEY) === token) localStorage.removeItem(JOIN_KEY)
  }, [info, token])

  // leaving the invitation: this device forgets it (the link itself still works until it is used, cancelled or expires)
  const home = () => { localStorage.removeItem(JOIN_KEY); window.location.assign('/') }
  async function join() {
    if (busy) return
    setBusy(true); setErr(null)
    try {
      const r = await rpc<{ tenant_id: string }>('accept_staff_invite', { p_token: token })
      localStorage.removeItem(JOIN_KEY)
      s.selectTenant(r.tenant_id)
      window.location.assign('/')
    } catch (e) {
      const p = parseError(e)
      setErr(t(p.kind === 'message' ? p.message : friendly((e as Error).message ?? '')))
      setBusy(false)
    }
  }

  if (info === undefined || s.loading) return <div className="splash">{t('Loading…')}</div>
  if (info === null) return (
    <div className="page center-card"><div className="card stack">
      <h1>{t('This invitation could not be opened')}</h1><p className="muted">{t('Check the connection and open the link again.')}</p>
      <div className="row"><button className="primary" onClick={() => window.location.reload()}>{t('Try again')}</button><button className="ghost" onClick={home}>{t('Not now')}</button></div>
    </div></div>)
  if (info.status !== 'open') return (
    <div className="page center-card"><div className="card stack" id="join-closed">
      <Logo size={48} tile />
      <h1>{info.status === 'used' ? t('This invitation was already used') : info.status === 'cancelled' ? t('This invitation was cancelled')
        : info.status === 'expired' ? t('This invitation has expired') : t('This invitation link is not valid')}</h1>
      <p className="muted">{info.status === 'used' ? t('If it was you, sign in to open the business.') : t('Ask the person who invited you for a new link.')}</p>
      <div className="row"><button className="primary" onClick={home}>{t('Go to sign in')}</button></div>
    </div></div>)

  const business = (lang === 'ar' && info.business_ar) || info.business || ''
  const role = (lang === 'ar' && info.role_name_ar) || info.role_name || info.role || ''
  const invited = (
    <div className="join-note" id="join-note">
      <strong>{t('You are invited to join {business}', { business })}</strong>
      <span>{t('Role: {role}', { role })}</span>
      {info.email_needed && <span className="muted">{t('This invitation is for {email}. Use that address.', { email: info.email_hint ?? '' })}</span>}
    </div>)

  // not signed in yet: the usual sign-in page, with the invitation on top
  if (!s.session) return <Login notice={<>{invited}<p className="muted">{t('Sign in, or make an account, to join.')}</p></>} />

  return (
    <div className="page center-card"><div className="card stack" id="join-card">
      <Logo size={48} tile />
      {invited}
      <p className="muted">{t('Signed in as {email}', { email: s.session.user.email ?? '' })}</p>
      {err && <p className="error" id="join-error">{err}</p>}
      <div className="row">
        <button className="primary" id="join-accept" disabled={busy} onClick={() => void join()}>{busy ? t('Please wait…') : t('Join {business}', { business })}</button>
        <button className="ghost" id="join-other" disabled={busy} onClick={() => void s.signOut()}>{t('Use another account')}</button>
        <button className="ghost" id="join-later" disabled={busy} onClick={home}>{t('Not now')}</button>
      </div>
    </div></div>)
}
