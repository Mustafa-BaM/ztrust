import { useCallback, useEffect, useState } from 'react'
import { Download, ShieldCheck } from 'lucide-react'
import { useConfirm } from '../../components/Confirm'
import { exportAll, saveBlob } from '../../lib/export'
import { useT } from '../../lib/i18n'
import { useSession } from '../../lib/session'
import { rpc, supabase } from '../../lib/supabase'
import { Msg, badNote, copyText, failNote, okNote, type Note } from './shared'

/** Sign-in security for the person at this screen, and the owner's download of everything the business has recorded. */
export default function Security() {
  const s = useSession()
  return (
    <div className="stack">
      <TwoStep />
      {s.role === 'owner' && <DataDownload />}
    </div>
  )
}

interface Enrolling { id: string; qr: string; secret: string }

/** Two-step sign-in with an authenticator app (TOTP). Once on, the password alone opens nothing: the database asks for the second step. */
export function TwoStep() {
  const { t } = useT()
  const confirm = useConfirm()
  const [factor, setFactor] = useState<string | null | undefined>(undefined)   // undefined: still loading
  const [enrolling, setEnrolling] = useState<Enrolling | null>(null)
  const [code, setCode] = useState('')
  const [codes, setCodes] = useState<string[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<Note | null>(null)

  const load = useCallback(async () => {
    const { data, error } = await supabase.auth.mfa.listFactors()
    if (error) { setFactor(null); return }
    setFactor(data.totp.find((f) => f.status === 'verified')?.id ?? null)
  }, [])
  useEffect(() => { void load() }, [load])

  async function start() {
    setBusy(true); setNote(null)
    try {
      // a set-up that was started and left: remove it, or the next one is refused
      const { data: all } = await supabase.auth.mfa.listFactors()
      for (const f of all?.all ?? []) if (f.status !== 'verified') await supabase.auth.mfa.unenroll({ factorId: f.id })
      const { data, error } = await supabase.auth.mfa.enroll({ factorType: 'totp', issuer: 'Z Trust', friendlyName: `Z Trust ${Date.now()}` })
      if (error) throw error
      setEnrolling({ id: data.id, qr: data.totp.qr_code, secret: data.totp.secret }); setCode('')
    } catch (x) { setNote(failNote(t, x)) } finally { setBusy(false) }
  }
  async function verify(e: React.FormEvent) {
    e.preventDefault()
    if (!enrolling || code.length !== 6 || busy) return
    setBusy(true); setNote(null)
    const { error } = await supabase.auth.mfa.challengeAndVerify({ factorId: enrolling.id, code })
    if (error) { setBusy(false); setNote(badNote(t('That code is not right. Check the time on your phone and type the newest code.'))); return }
    try { setCodes(await rpc<string[]>('mfa_new_recovery_codes', {})) } catch (x) { setNote(failNote(t, x)) }
    setEnrolling(null); setCode(''); setBusy(false); void load()
  }
  async function newCodes() {
    if (!await confirm({ title: t('Make new recovery codes?'), body: t('The codes you have now stop working.'), confirmLabel: t('Make new codes') })) return
    setBusy(true); setNote(null)
    try { setCodes(await rpc<string[]>('mfa_new_recovery_codes', {})) } catch (x) { setNote(failNote(t, x)) } finally { setBusy(false) }
  }
  async function off() {
    if (!factor) return
    if (!await confirm({ title: t('Switch off two-step sign-in?'), body: t('Your password alone will open your account again.'), confirmLabel: t('Switch off'), danger: true })) return
    setBusy(true); setNote(null)
    const { error } = await supabase.auth.mfa.unenroll({ factorId: factor })
    if (error) { setBusy(false); setNote(failNote(t, error)); return }
    await supabase.auth.refreshSession()
    setCodes(null); setBusy(false); setNote(okNote(t('Two-step sign-in is off.'))); void load()
  }

  return (
    <section className="card stack" id="two-step">
      <h2><ShieldCheck size={18} aria-hidden /> {t('Two-step sign-in')}</h2>
      <p className="muted">{t('After your password, the app asks for a 6-digit code from an authenticator app on your phone (Google Authenticator, Microsoft Authenticator, 1Password…). A stolen password alone then opens nothing.')}</p>
      {factor === undefined ? <p className="muted">{t('Loading…')}</p>
        : factor && !codes ? (
          <>
            <p><span className="pill ok" id="two-step-on">{t('On')}</span></p>
            <div className="print-row">
              <button id="two-step-codes" disabled={busy} onClick={() => void newCodes()}>{t('New recovery codes')}</button>
              <button id="two-step-off" className="danger" disabled={busy} onClick={() => void off()}>{t('Switch off')}</button>
            </div>
          </>)
        : codes ? (
          <div className="stack" id="recovery-codes">
            <p><span className="pill ok">{t('On')}</span></p>
            <p><b>{t('Keep these recovery codes somewhere safe, not on your phone.')}</b> {t('If you lose your phone, one of them signs you in and switches two-step sign-in off. Each works once. They are shown only now.')}</p>
            <pre className="codes" dir="ltr">{codes.join('\n')}</pre>
            <div className="print-row">
              <button onClick={() => void copyText(codes.join('\n')).then(() => setNote(okNote(t('Copied'))))}>{t('Copy')}</button>
              <button onClick={() => saveBlob('z-trust-recovery-codes.txt', new Blob([`Z Trust recovery codes\n\n${codes.join('\n')}\n`], { type: 'text/plain' }))}>{t('Download')}</button>
              <button className="primary" id="codes-kept" onClick={() => setCodes(null)}>{t('I have kept them')}</button>
            </div>
          </div>)
        : enrolling ? (
          <form className="stack" onSubmit={verify}>
            <p>{t('1. Open your authenticator app and scan this code.')}</p>
            <img src={enrolling.qr} alt={t('Code to scan with the authenticator app')} width={180} height={180} className="qr-frame" />
            <p className="muted small">{t('Cannot scan? Type this key into the app:')} <code dir="ltr" id="two-step-secret">{enrolling.secret}</code></p>
            <label className="field"><span>{t('2. Type the 6-digit code the app shows')}</span>
              <input id="two-step-code" inputMode="numeric" autoComplete="one-time-code" maxLength={6} dir="ltr" value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} autoFocus /></label>
            <div className="print-row">
              <button className="primary" disabled={busy || code.length !== 6}>{t('Switch on')}</button>
              <button type="button" disabled={busy} onClick={() => { void supabase.auth.mfa.unenroll({ factorId: enrolling.id }); setEnrolling(null) }}>{t('Cancel')}</button>
            </div>
          </form>)
        : <div><button className="primary" id="two-step-start" disabled={busy} onClick={() => void start()}>{t('Switch on two-step sign-in')}</button></div>}
      <Msg note={note} />
      {confirm.element}
    </section>
  )
}

/** Everything the business has recorded, as spreadsheets in one zip. Owner only; the download is written to the audit log. */
function DataDownload() {
  const { t } = useT()
  const s = useSession()
  const [step, setStep] = useState<string | null>(null)
  const [note, setNote] = useState<Note | null>(null)
  async function run() {
    if (step || !s.tenant) return
    setNote(null); setStep(t('Preparing…'))
    try {
      const r = await exportAll(s.tenant.id, s.tenant.name, (table, done, of) => setStep(t('Reading {table} ({n} of {of})', { table, n: done + 1, of })))
      saveBlob(`z-trust-${s.tenant.name.replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '') || 'data'}-${new Date().toISOString().slice(0, 10)}.zip`, r.blob)
      setNote(okNote(t('Downloaded: {rows} rows from {tables} tables.', { rows: r.rows.toLocaleString('en'), tables: r.tables })))
    } catch (x) { setNote(failNote(t, x)) } finally { setStep(null) }
  }
  return (
    <section className="card stack" id="data-download">
      <h2><Download size={18} aria-hidden /> {t('Download all your data')}</h2>
      <p className="muted">{t('Every record of your business (sales, products, customers, stock, accounting, staff, the audit log) as spreadsheet files in one zip. Your data is yours: take it whenever you want.')}</p>
      <div><button id="export-all" className="primary" disabled={!!step} onClick={() => void run()}>{step ?? t('Download everything')}</button></div>
      <p className="muted small">{t('Only the owner can do this, and each download is written to the audit log. Photos are not included.')}</p>
      <Msg note={note} />
    </section>
  )
}
