import { useEffect, useState } from 'react'
import AuthHero from '../components/AuthHero'
import { Logo } from '../components/ui'
import { useT } from '../lib/i18n'
import { useSession } from '../lib/session'
import { rpc, secondStepState, supabase } from '../lib/supabase'

/** After the password, for someone with two-step sign-in: the code from the authenticator app, or a recovery code for a lost phone. */
export default function SecondStep() {
  const { t } = useT()
  const s = useSession()
  const [factor, setFactor] = useState<string | null>(null)
  const [code, setCode] = useState('')
  const [lost, setLost] = useState(false)
  const [recovery, setRecovery] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  // no second step registered any more (a manager switched it off meanwhile): nothing to ask for, open the app
  const gone = async () => { if ((await secondStepState()) === false) { await s.reload(); return true } return false }
  useEffect(() => {
    void supabase.auth.mfa.listFactors().then(({ data }) => {
      const id = data?.totp.find((f) => f.status === 'verified')?.id ?? null
      setFactor(id)
      if (data && !id) void gone()
    })
  }, [])   // eslint-disable-line react-hooks/exhaustive-deps

  async function verify(e: React.FormEvent) {
    e.preventDefault()
    if (busy || code.length !== 6) return
    setBusy(true); setErr(null)
    const { error } = factor ? await supabase.auth.mfa.challengeAndVerify({ factorId: factor, code }) : { error: true }
    if (error && await gone()) return
    setBusy(false)
    if (error) { setCode(''); setErr(t('That code is not right. Check the time on your phone and type the newest code.')); return }
    void s.reload()
  }
  async function recover(e: React.FormEvent) {
    e.preventDefault()
    if (busy || recovery.trim().length < 10) return
    setBusy(true); setErr(null)
    try {
      if (await rpc<boolean>('mfa_recover', { p_code: recovery })) { await supabase.auth.refreshSession(); await s.reload(); return }
      setErr(t('That recovery code was not accepted. After five wrong tries, wait 15 minutes.'))
    } catch { setErr(t('No connection. Check the internet and try again.')) }
    setBusy(false)
  }
  return (
    <div className="auth split">
      <AuthHero />
      <div className="auth-card">
        <div className="auth-brand"><Logo size={56} tile /><div><h1 className="wordmark">Z Trust</h1><span className="kufi">زد ترست</span></div></div>
        <h2>{t('Two-step sign-in')}</h2>
        <p className="muted">{s.session?.user.email}</p>
        {!lost ? (
          <form className="stack" onSubmit={verify}>
            <label className="field"><span>{t('Code from your authenticator app')}</span>
              <input id="second-code" inputMode="numeric" autoComplete="one-time-code" maxLength={6} dir="ltr" autoFocus value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} /></label>
            {err && <p className="error" role="alert">{err}</p>}
            <button className="primary big" disabled={busy || code.length !== 6}>{busy ? t('Please wait…') : t('Continue')}</button>
            <button type="button" className="link" id="second-lost" onClick={() => { setLost(true); setErr(null) }}>{t('I lost my phone')}</button>
          </form>
        ) : (
          <form className="stack" onSubmit={recover}>
            <label className="field"><span>{t('One of your recovery codes')}</span>
              <input id="second-recovery" autoComplete="off" autoCapitalize="characters" spellCheck={false} dir="ltr" placeholder="ABCDE-23456" autoFocus value={recovery} onChange={(e) => setRecovery(e.target.value)} />
              <small className="muted">{t('It signs you in and switches two-step sign-in off. Switch it on again with your new phone.')}</small></label>
            {err && <p className="error" role="alert">{err}</p>}
            <button className="primary big" disabled={busy || recovery.trim().length < 10}>{busy ? t('Please wait…') : t('Continue')}</button>
            <button type="button" className="link" onClick={() => { setLost(false); setErr(null) }}>{t('Use the code from the app')}</button>
            <p className="muted small">{t('No recovery codes either? Ask the owner or a manager of your business to switch two-step sign-in off for you in Settings → Staff.')}</p>
          </form>
        )}
        <button type="button" className="link" id="second-signout" onClick={() => void s.signOut()}>{t('Sign in with another account')}</button>
      </div>
    </div>
  )
}
