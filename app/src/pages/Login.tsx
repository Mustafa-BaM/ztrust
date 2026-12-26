import { useState, type ReactNode } from 'react'
import { LangPicker } from '../components/LangPicker'
import AuthHero from '../components/AuthHero'
import { Logo } from '../components/ui'
import { useT } from '../lib/i18n'
import { LEAKED, isLeaked } from '../lib/leaked'
import { authMessage, isConfigured, legalReady, linkFailed, siteUrl, supabase } from '../lib/supabase'

type Mode = 'signin' | 'signup' | 'forgot'
interface Msg { ok: boolean; text: string; /** what helps from here: a new password, or the confirmation e-mail again */ next?: 'reset' | 'resend' }

export default function Login({ notice }: { /** shown above the form, e.g. the invitation being answered */ notice?: ReactNode } = {}) {
  const { t, lang } = useT()
  const [mode, setMode] = useState<Mode>(() => (notice || new URLSearchParams(window.location.search).has('signup') ? 'signup' : 'signin'))
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<Msg | null>(linkFailed ? { ok: false, text: t('This link has expired or was already used. Ask for a new one.'), next: 'reset' } : null)
  const go = (m: Mode) => { setMode(m); setMsg(null) }
  // the confirmation e-mail comes back to the page it was asked from: an invitation opened on one device and confirmed on another still ends at the invitation
  const back = window.location.origin + (/^\/join\/[0-9a-f]{48}$/.test(window.location.pathname) ? window.location.pathname : '')
  const legal = (page: string) => `${siteUrl}/${lang === 'ar' ? 'ar' : 'en'}/${page}/`

  async function submit(e: React.FormEvent) {
    e.preventDefault(); setBusy(true); setMsg(null)
    if (mode === 'forgot') {
      const r = await supabase.auth.resetPasswordForEmail(email, { redirectTo: back })
      setMsg(r.error ? { ok: false, text: t(authMessage(r.error)) } : { ok: true, text: t('If this e-mail has an account, a link to set a new password is on its way. Check the spam folder too.') })
    } else if (mode === 'signin') {
      const r = await supabase.auth.signInWithPassword({ email, password })
      if (r.error) setMsg({ ok: false, text: t(authMessage(r.error)), next: r.error.code === 'email_not_confirmed' ? 'resend' : r.error.code === 'invalid_credentials' ? 'reset' : undefined })
    } else if (await isLeaked(password)) {
      setMsg({ ok: false, text: t(LEAKED) })
    } else {
      const r = await supabase.auth.signUp({ email, password, options: { emailRedirectTo: back } })
      // an address that already has an account: an error, or (with e-mail confirmation on) an "ok" with no identities and no e-mail sent
      if (r.error?.code === 'user_already_exists' || (!r.error && !r.data.session && r.data.user?.identities?.length === 0)) {
        setMode('signin'); setMsg({ ok: false, text: t('This e-mail already has an account. Sign in, or set a new password.'), next: 'reset' })
      } else if (r.error) setMsg({ ok: false, text: t(authMessage(r.error)) })
      else if (!r.data.session) setMsg({ ok: true, text: t('Check your e-mail to confirm your account, then sign in.') + ' ' + t('Check the spam folder too.'), next: 'resend' })
    }
    setBusy(false)
  }
  async function resend() {
    setBusy(true)
    const r = await supabase.auth.resend({ type: 'signup', email, options: { emailRedirectTo: back } })
    setBusy(false)
    setMsg(r.error ? { ok: false, text: t(authMessage(r.error)), next: 'resend' } : { ok: true, text: t('Sent again.') + ' ' + t('Check the spam folder too.') })
  }

  return (
    <div className="auth split">
      <AuthHero />
      <div className="auth-card">
        <div className="auth-brand"><Logo size={56} tile /><div><h1 className="wordmark">Z Trust</h1><span className="kufi">زد ترست</span></div></div>
        <p className="muted">{t('Every sale. Every shift. Trusted.')}</p>
        {!isConfigured && <p className="error">{t('Supabase is not configured. Copy .env.example to .env.local and add your project URL and anon key.')}</p>}
        {notice}
        <div className="tabs">
          <button className={mode !== 'signup' ? 'on' : ''} onClick={() => go('signin')}>{t('Sign in')}</button>
          <button className={mode === 'signup' ? 'on' : ''} onClick={() => go('signup')}>{notice ? t('Create account') : t('Start 14-day free trial')}</button>
        </div>
        <form className="stack" onSubmit={submit}>
          <label className="field"><span>{t('E-mail')}</span>
            <input id="login-email" type="email" required autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} /></label>
          {mode === 'forgot' && <p className="muted">{t('Enter your e-mail and we send you a link to set a new password.')}</p>}
          {mode !== 'forgot' && <label className="field"><span>{t('Password')}</span>
            <input id="login-password" type="password" required minLength={8} autoComplete={mode === 'signin' ? 'current-password' : 'new-password'}
                   value={password} onChange={(e) => setPassword(e.target.value)} /></label>}
          {msg && <p className={msg.ok ? 'success' : 'error'} role="status">{msg.text}</p>}
          {msg?.next === 'resend' && <button type="button" id="login-resend" className="ghost" disabled={busy || !email} onClick={() => void resend()}>{t('Send the e-mail again')}</button>}
          {msg?.next === 'reset' && mode !== 'forgot' && <button type="button" id="login-reset" className="ghost" onClick={() => go('forgot')}>{t('Set a new password')}</button>}
          <button className="primary big" disabled={busy}>{busy ? t('Please wait…') : mode === 'signin' ? t('Sign in') : mode === 'forgot' ? t('Send the link') : t('Create account')}</button>
          {mode === 'signin' && msg?.next !== 'reset' && <button type="button" id="login-forgot" className="ghost" onClick={() => go('forgot')}>{t('Forgot your password?')}</button>}
          {mode === 'forgot' && <button type="button" className="ghost" onClick={() => go('signin')}>{t('Back to sign in')}</button>}
          {mode === 'signup' && legalReady && <p className="muted small" id="login-legal">{t('Creating an account means you accept:')} <a href={legal('terms')} target="_blank" rel="noreferrer">{t('Terms of service')}</a> · <a href={legal('privacy')} target="_blank" rel="noreferrer">{t('Privacy policy')}</a></p>}
        </form>
        <LangPicker />
      </div>
    </div>
  )
}
