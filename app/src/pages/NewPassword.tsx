import { useState } from 'react'
import AuthHero from '../components/AuthHero'
import { Logo } from '../components/ui'
import { useT } from '../lib/i18n'
import { LEAKED, isLeaked } from '../lib/leaked'
import { useSession } from '../lib/session'
import { authMessage, supabase } from '../lib/supabase'

/** Opened from a password-reset or invitation link: the person is signed in and only sets a password. */
export default function NewPassword() {
  const { t } = useT()
  const s = useSession()
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  async function save(e: React.FormEvent) {
    e.preventDefault(); setBusy(true); setErr(null)
    if (await isLeaked(password)) { setBusy(false); setErr(t(LEAKED)); return }
    const r = await supabase.auth.updateUser({ password })
    setBusy(false)
    if (r.error) setErr(t(authMessage(r.error))); else s.passwordSet()
  }
  return (
    <div className="auth split">
      <AuthHero />
      <div className="auth-card">
        <div className="auth-brand"><Logo size={56} tile /><div><h1 className="wordmark">Z Trust</h1><span className="kufi">زد ترست</span></div></div>
        <h2>{t('Set a new password')}</h2>
        <p className="muted">{s.session?.user.email}</p>
        <form className="stack" onSubmit={save}>
          <label className="field"><span>{t('New password')}</span>
            <input id="new-password" type="password" required minLength={8} autoComplete="new-password" autoFocus value={password} onChange={(e) => setPassword(e.target.value)} />
            <small className="muted">{t('At least 8 characters')}</small></label>
          {err && <p className="error" role="alert">{err}</p>}
          <button className="primary big" disabled={busy}>{busy ? t('Please wait…') : t('Save and continue')}</button>
        </form>
      </div>
    </div>
  )
}
