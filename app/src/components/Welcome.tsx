import { Check, ChevronRight, Database, EyeOff, X } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { PROFILE_FAMILY, PROFILE_PITCH, profileIcon, welcomeSteps } from '../lib/business'
import { useT } from '../lib/i18n'
import { useSession } from '../lib/session'
import { friendly, rpc, supabase } from '../lib/supabase'

const read = (k: string) => { try { return JSON.parse(localStorage.getItem(k) ?? 'null') } catch { return null } }
const write = (k: string, v: unknown) => { try { localStorage.setItem(k, JSON.stringify(v)) } catch { /* private mode */ } }

/** First-day card for the owner: a checklist tailored to the business type, plus sample data on/off. */
export default function Welcome() {
  const { t, lang } = useT()
  const s = useSession()
  const tn = s.tenant!
  const key = `zt.welcome.${tn.id}`
  const [state, setState] = useState<{ hidden?: boolean; done?: string[] }>(() => read(key) ?? {})
  const [auto, setAuto] = useState<Record<string, boolean>>({})
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<string | null>(null)
  const save = (v: typeof state) => { setState(v); write(key, v) }

  useEffect(() => {
    void Promise.all([
      supabase.from('sales').select('id', { count: 'exact', head: true }).eq('tenant_id', tn.id),
      supabase.from('memberships').select('user_id', { count: 'exact', head: true }).eq('tenant_id', tn.id),
      supabase.from('items').select('id', { count: 'exact', head: true }).eq('tenant_id', tn.id).eq('is_active', true),
    ]).then(([a, b, c]) => setAuto({ sale: (a.count ?? 0) > 0, staff: (b.count ?? 0) > 1, catalog: (c.count ?? 0) > 0 }))
  }, [tn.id])

  if (s.role !== 'owner' || state.hidden) return null
  const steps = welcomeSteps(tn.business_profile, s.has).filter((x) => !x.perm || s.can(x.perm))
  const done = (id: string) => auto[id] || (state.done ?? []).includes(id)
  const n = steps.filter((x) => done(x.id)).length
  const Icon = profileIcon(tn.business_profile)
  const fam = PROFILE_FAMILY[tn.business_profile] ?? 'retail'
  const name = lang === 'ar' ? tn.name_ar || tn.name : tn.name
  const demo = tn.settings?.demo_loaded && !tn.settings?.demo_cleared

  async function sample(load: boolean) {
    setBusy(true); setMsg(null)
    try {
      if (load) { const r = await rpc<{ items: number }>('load_demo_data', { p_tenant: tn.id }); setMsg(t('{n} sample items added.').replace('{n}', String(r.items))) }
      else { const r = await rpc<number>('clear_demo_data', { p_tenant: tn.id }); setMsg(t('{n} sample items hidden.').replace('{n}', String(r))) }
      await s.reload()
    } catch (e) { setMsg(t(friendly((e as Error).message ?? ''))) } finally { setBusy(false) }
  }

  return (
    <section className={`welcome fam-${fam}`} aria-labelledby="welcome-h">
      <div className="welcome-hero">
        <span className="welcome-ico"><Icon size={30} aria-hidden="true" /></span>
        <div>
          <h2 id="welcome-h">{t('Welcome to {name}').replace('{name}', name)}</h2>
          <p>{t(PROFILE_PITCH[tn.business_profile] ?? 'Everything your business needs, in one place.')}</p>
        </div>
        <button className="ghost small icon-only" aria-label={t('Hide')} onClick={() => save({ ...state, hidden: true })}><X size={16} /></button>
      </div>
      <div className="welcome-progress" role="progressbar" aria-label={t('Getting started')} aria-valuemin={0} aria-valuemax={steps.length} aria-valuenow={n}>
        <i style={{ width: `${Math.round((n / Math.max(steps.length, 1)) * 100)}%` }} /><span>{n} / {steps.length}</span>
      </div>
      <ol className="welcome-steps">
        {steps.map((x) => (
          <li key={x.id} className={done(x.id) ? 'done' : ''}>
            <button className="tick" aria-label={done(x.id) ? t('Done') : t('Mark as done')} aria-pressed={done(x.id)}
              onClick={() => { const d = new Set(state.done ?? []); if (d.has(x.id)) d.delete(x.id); else d.add(x.id); save({ ...state, done: [...d] }) }}>
              {done(x.id) && <Check size={14} aria-hidden="true" />}</button>
            <Link to={x.to}>{t(x.label)}<ChevronRight size={14} className="flip-rtl" aria-hidden="true" /></Link>
          </li>))}
      </ol>
      <div className="welcome-foot">
        {!tn.settings?.demo_loaded && <button className="ghost small" disabled={busy} onClick={() => void sample(true)}><Database size={14} aria-hidden="true" /> {t('Load sample products')}</button>}
        {demo && <button className="ghost small" disabled={busy} onClick={() => void sample(false)}><EyeOff size={14} aria-hidden="true" /> {t('Hide sample products')}</button>}
        {msg && <span className="muted">{msg}</span>}
      </div>
    </section>
  )
}
