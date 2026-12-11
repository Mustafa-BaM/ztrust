import { Check, Clock, CreditCard, ShieldCheck } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import { checkoutReady, checkoutUrl, usd, type PlanRequest } from '../lib/billing'
import { useT } from '../lib/i18n'
import { useSession } from '../lib/session'
import { rpc, supabase } from '../lib/supabase'

interface Plan { code: string; name_en: string; name_ar: string; tagline_en: string; tagline_ar: string; monthly_cents: number; annual_cents: number
  max_branches: number | null; max_users: number | null; highlights: { en: string; ar: string }[]; is_popular: boolean }
interface Status { plan: string; state: 'trial' | 'trial_ended' | 'active' | 'past_due'; cycle: string | null; renews_at: string | null; trial_ends_at: string
  trial_days_left: number; usage: { branches: number; users: number }; limits: { branches: number | null; users: number | null }
  pending: { id: string; to_plan: string; cycle: string; amount_cents: number; created_at: string } | null }
interface Ev { id: string; created_at: string; kind: string; status: string; from_plan: string | null; to_plan: string; cycle: string | null; amount_cents: number }

/** Packages, trial status and upgrade / downgrade. Prices come from the plans table; payment is confirmed by the gateway. */
export default function Subscription() {
  const { t, lang } = useT()
  const s = useSession()
  const tn = s.tenant!
  const [plans, setPlans] = useState<Plan[]>([])
  const [st, setSt] = useState<Status | null>(null)
  const [events, setEvents] = useState<Ev[]>([])
  const [cycle, setCycle] = useState<'monthly' | 'annual'>('monthly')
  const [busy, setBusy] = useState<string | null>(null)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const owner = s.role === 'owner'
  const nm = (p: Plan) => (lang === 'ar' ? p.name_ar : p.name_en)
  const dfmt = (d: string) => new Date(d).toLocaleDateString(lang === 'ar' ? 'ar-u-nu-latn' : 'en', { year: 'numeric', month: 'short', day: 'numeric' })

  const load = useCallback(async () => {
    const [p, status, ev] = await Promise.all([
      supabase.from('plans').select('*').order('sort'),
      rpc<Status>('subscription_status', { p_tenant: tn.id }),
      supabase.from('subscription_events').select('*').eq('tenant_id', tn.id).order('created_at', { ascending: false }).limit(10),
    ])
    setPlans((p.data ?? []) as Plan[]); setSt(status); setEvents((ev.data ?? []) as Ev[])
    if (status.cycle === 'annual') setCycle('annual')
  }, [tn.id])
  useEffect(() => { void load() }, [load])

  async function choose(p: Plan) {
    setBusy(p.code); setMsg(null)
    try {
      const r = await rpc<{ status: string } & Partial<PlanRequest>>('request_plan_change', { p_tenant: tn.id, p_plan: p.code, p_cycle: cycle })
      if (r.status === 'active') { setMsg({ ok: true, text: t('You are now on the {plan} plan.', { plan: nm(p) }) }); await s.reload() }
      else {
        const url = checkoutUrl(r as PlanRequest, s.session?.user.email)
        if (url) { window.location.href = url; return }
        setMsg({ ok: true, text: t('Request received. Online payment is being connected; your plan switches on as soon as payment is confirmed.') })
      }
      await load()
    } catch (e) { setMsg({ ok: false, text: (e as Error).message }) } finally { setBusy(null) }
  }
  async function cancel() {
    setBusy('cancel'); try { await rpc('cancel_plan_request', { p_tenant: tn.id }); setMsg(null); await load() } catch (e) { setMsg({ ok: false, text: (e as Error).message }) } finally { setBusy(null) }
  }

  if (!st) return <div className="page"><h1>{t('Subscription')}</h1><p className="muted">{t('Loading…')}</p></div>
  const current = plans.find((p) => p.code === st.plan)
  const rank = (code: string) => plans.findIndex((p) => p.code === code)
  const stateLabel = { trial: t('Free trial'), trial_ended: t('Trial ended'), active: t('Active'), past_due: t('Payment due') }[st.state]
  const meter = (label: string, used: number, max: number | null) => (
    <div className="usage"><span>{label}</span><b>{used}{max != null ? ` / ${max}` : ''}</b>
      <i><em style={{ width: max ? `${Math.min(100, Math.round((used / max) * 100))}%` : '8%' }} className={max != null && used >= max ? 'full' : ''} /></i>
      {max == null && <small>{t('Unlimited')}</small>}</div>)

  return (
    <div className="page sub-page">
      <h1>{t('Subscription')}</h1>
      <section className={`panel sub-now state-${st.state}`}>
        <div className="sub-now-main">
          <span className="sub-ico">{st.state === 'trial' ? <Clock size={22} aria-hidden="true" /> : <ShieldCheck size={22} aria-hidden="true" />}</span>
          <div>
            <small className="muted">{t('Current plan')}</small>
            <h2>{st.plan === 'trial' ? t('Free trial — everything unlocked') : current ? nm(current) : st.plan} <span className={`pill st-${st.state}`}>{stateLabel}</span></h2>
            <p className="muted">
              {st.state === 'trial' && t('{n} days left. Trial ends on {date}.', { n: st.trial_days_left, date: dfmt(st.trial_ends_at) })}
              {st.state === 'trial_ended' && t('Your trial ended on {date}. Choose a plan to keep everything running; the Free plan costs nothing.', { date: dfmt(st.trial_ends_at) })}
              {st.state === 'active' && (st.renews_at ? t('Renews on {date} ({cycle}).', { date: dfmt(st.renews_at), cycle: st.cycle === 'annual' ? t('annual') : t('monthly') }) : t('No payment needed.'))}
              {st.state === 'past_due' && st.renews_at && t('Payment was due on {date}.', { date: dfmt(st.renews_at) })}
            </p>
          </div>
        </div>
        <div className="sub-usage">{meter(t('Branches'), st.usage.branches, st.limits.branches)}{meter(t('Users'), st.usage.users, st.limits.users)}</div>
      </section>

      {st.pending && (
        <section className="panel sub-pending" role="status">
          <CreditCard size={18} aria-hidden="true" />
          <span>{t('Waiting for payment: {plan} ({cycle}) — {amount}', { plan: (() => { const p = plans.find((x) => x.code === st.pending!.to_plan); return p ? nm(p) : st.pending!.to_plan })(), cycle: st.pending.cycle === 'annual' ? t('annual') : t('monthly'), amount: usd(st.pending.amount_cents) })}</span>
          {owner && <button className="ghost small" disabled={busy === 'cancel'} onClick={() => void cancel()}>{t('Cancel request')}</button>}
        </section>)}
      {msg && <p className={msg.ok ? 'success' : 'error'} role="status">{msg.text}</p>}

      <div className="row between sub-head">
        <h2>{t('Plans')}</h2>
        <div className="seg" role="group" aria-label={t('Billing cycle')}>
          <button className={cycle === 'monthly' ? 'on' : ''} onClick={() => setCycle('monthly')}>{t('Monthly')}</button>
          <button className={cycle === 'annual' ? 'on' : ''} onClick={() => setCycle('annual')}>{t('Annual')} <span className="save">{t('2 months free')}</span></button>
        </div>
      </div>
      <div className="plan-grid">
        {plans.map((p) => {
          const price = cycle === 'annual' ? p.annual_cents : p.monthly_cents
          const isCur = st.plan === p.code && (price === 0 || (st.cycle ?? 'monthly') === cycle)
          const up = st.plan === 'trial' || rank(p.code) > rank(st.plan)
          return (
            <article key={p.code} className={`plan ${p.is_popular ? 'popular' : ''} ${isCur ? 'current' : ''}`}>
              {p.is_popular && <span className="plan-flag">{t('Most popular')}</span>}
              <h3>{nm(p)}</h3>
              <p className="muted">{lang === 'ar' ? p.tagline_ar : p.tagline_en}</p>
              <p className="plan-price"><b>{usd(cycle === 'annual' ? Math.round(p.annual_cents / 12) : p.monthly_cents)}</b><span>/ {t('month')}</span></p>
              <p className="plan-note">{price === 0 ? t('Free forever') : cycle === 'annual' ? t('{amount} billed yearly', { amount: usd(p.annual_cents) }) : t('Billed monthly, cancel any time')}</p>
              <ul>{p.highlights.map((h) => <li key={h.en}><Check size={14} aria-hidden="true" /> {lang === 'ar' ? h.ar : h.en}</li>)}</ul>
              {isCur ? <button className="ghost" disabled>{t('Current plan')}</button>
                : <button className={up ? 'primary' : 'ghost'} disabled={!owner || busy !== null} onClick={() => void choose(p)}>
                    {busy === p.code ? t('Please wait…') : st.plan === p.code ? t('Switch billing cycle') : price === 0 ? t('Move to Free') : up ? t('Upgrade') : t('Downgrade')}</button>}
            </article>)
        })}
      </div>
      <p className="muted small">{t('Prices in US dollars, per business. Every plan includes all the modules for your business type.')} {!checkoutReady && t('Online card payment is being connected.')}</p>
      {!owner && <p className="muted">{t('Only the owner can change the plan.')}</p>}

      {events.length > 0 && (
        <section className="panel">
          <h2>{t('History')}</h2>
          <table className="list"><thead><tr><th>{t('Date')}</th><th>{t('Change')}</th><th>{t('Amount')}</th><th>{t('Status')}</th></tr></thead>
            <tbody>{events.map((e) => (
              <tr key={e.id}><td>{dfmt(e.created_at)}</td><td>{e.from_plan ?? '—'} → {e.to_plan}{e.cycle ? ` · ${e.cycle === 'annual' ? t('annual') : t('monthly')}` : ''}</td>
                <td>{usd(e.amount_cents)}</td><td>{{ pending_payment: t('Waiting for payment'), done: t('Done'), cancelled: t('Cancelled') }[e.status] ?? e.status}</td></tr>))}</tbody></table>
        </section>)}
    </div>
  )
}
