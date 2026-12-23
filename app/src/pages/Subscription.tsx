import { Check, Clock, CreditCard, Lock, Minus, ShieldCheck } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { checkoutReady, checkoutUrl, usd, type PlanRequest } from '../lib/billing'
import { loc, rn, useT } from '../lib/i18n'
import { useSession } from '../lib/session'
import { friendly, rpc, supabase } from '../lib/supabase'
import type { FeatureModule } from '../lib/types'

interface Plan { code: string; name_en: string; name_ar: string; tagline_en: string; tagline_ar: string; monthly_cents: number; annual_cents: number
  max_branches: number | null; max_users: number | null; max_items?: number | null; highlights: { en: string; ar: string }[]; is_popular: boolean }
interface Status { plan: string; state: 'trial' | 'trial_ended' | 'active' | 'past_due'; cycle: string | null; renews_at: string | null; trial_ends_at: string
  trial_days_left: number; usage: { branches: number; users: number }; limits: { branches: number | null; users: number | null }
  pending: { id: string; to_plan: string; cycle: string; amount_cents: number; created_at: string } | null }
interface Position { plan: string | null; usage: { branches: number; users: number; items: number }; over: 'branches' | 'users' | 'items' | null
  limits: { branches: number | null; users: number | null; items: number | null } | null }
/** What needs a paid package besides the modules: asked for by name from the menu and from refused actions. */
const EXTRA: Record<string, { label: string; perm: string }> = {
  accounting: { label: 'Accounting', perm: 'finance.view' }, payroll: { label: 'HR & payroll', perm: 'hr.manage' }, costs: { label: 'Cost and margin reports', perm: 'reports.costs' },
}
const LIMIT_LABEL: Record<string, string> = { items: 'More products', users: 'More users', branches: 'More branches' }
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
  const [params] = useSearchParams()
  const want = params.get('for')
  const [mods, setMods] = useState<FeatureModule[]>([])
  const [permMin, setPermMin] = useState<Record<string, string>>({})
  const [pos, setPos] = useState<Position | null>(null)
  const nm = (p: { name_en: string; name_ar: string }) => rn(p.name_en, p.name_ar)
  const dfmt = (d: string) => new Date(d).toLocaleDateString(loc(lang), { year: 'numeric', month: 'short', day: 'numeric' })

  const load = useCallback(async () => {
    const [p, status, ev] = await Promise.all([
      supabase.from('plans').select('*').order('sort'),
      rpc<Status>('subscription_status', { p_tenant: tn.id }),
      supabase.from('subscription_events').select('*').eq('tenant_id', tn.id).order('created_at', { ascending: false }).limit(10),
    ])
    setPlans((p.data ?? []) as Plan[]); setSt(status); setEvents((ev.data ?? []) as Ev[])
    if (status.cycle === 'annual') setCycle('annual')
    // what each package opens, and where this business stands against its limits (absent on an older database: the page still works)
    const [m, pc, pp] = await Promise.all([
      supabase.from('feature_modules').select('*').eq('built', true).order('sort'),
      supabase.from('permission_catalog').select('key, min_plan'),
      rpc<Position>('plan_position', { p_tenant: tn.id }).catch(() => null),
    ])
    setMods((m.data ?? []) as FeatureModule[])
    setPermMin(Object.fromEntries(((pc.error ? [] : pc.data ?? []) as { key: string; min_plan: string }[]).map((x) => [x.key, x.min_plan])))
    setPos(pp)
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
    } catch (e) { setMsg({ ok: false, text: t(friendly((e as Error).message)) }) } finally { setBusy(null) }
  }
  async function cancel() {
    setBusy('cancel'); try { await rpc('cancel_plan_request', { p_tenant: tn.id }); setMsg(null); await load() } catch (e) { setMsg({ ok: false, text: (e as Error).message }) } finally { setBusy(null) }
  }

  if (!st) return <div className="page"><h1>{t('Subscription')}</h1><p className="muted">{t('Loading…')}</p></div>
  const current = plans.find((p) => p.code === st.plan)
  const planName = (code: string) => { const p = plans.find((x) => x.code === code); return p ? nm(p) : code === 'trial' ? t('Free trial') : code }
  const rank = (code: string) => plans.findIndex((p) => p.code === code)
  // the package the owner was sent here for: the lowest one that opens the feature, or lifts the limit they hit
  const eff = pos?.plan ?? (st.plan === 'trial' ? null : st.plan)
  const wantMod = want ? mods.find((m) => m.key === want) : undefined
  const wantMin = wantMod?.min_plan ?? (want && EXTRA[want] ? permMin[EXTRA[want].perm] : undefined)
  const limKey = want && want in LIMIT_LABEL ? (want as 'items' | 'users' | 'branches') : null
  const limPlan = limKey && plans.find((p) => { const max = p[`max_${limKey}` as 'max_items' | 'max_users' | 'max_branches']; return max == null || max > (pos?.usage[limKey] ?? 0) })
  const wantPlan = wantMin ? plans.find((p) => p.code === wantMin) : limPlan || undefined
  const wantName = wantMod ? nm(wantMod) : want && EXTRA[want] ? t(EXTRA[want].label) : limKey ? t(LIMIT_LABEL[limKey]) : null
  const wantOpen = Boolean(wantPlan && eff && rank(wantPlan.code) > rank(eff))
  const opens = (p: Plan, min: string | undefined) => rank(p.code) >= rank(min ?? 'free')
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
        <div className="sub-usage">{meter(t('Branches'), st.usage.branches, pos?.limits ? pos.limits.branches : st.limits.branches)}{meter(t('Users'), st.usage.users, pos?.limits ? pos.limits.users : st.limits.users)}
          {pos && meter(t('Products'), pos.usage.items, pos.limits?.items ?? null)}</div>
      </section>

      {pos?.over && (
        <section className="panel sub-over" id="sub-over" role="alert">
          <Lock size={18} aria-hidden="true" />
          <div><b>{t('Selling is paused: this business is over the limits of its package.')}</b>
            <p>{{ items: t('You have {n} active products and the package allows {max}.', { n: pos.usage.items, max: pos.limits?.items ?? 0 }),
                 users: t('You have {n} active users and the package allows {max}.', { n: pos.usage.users, max: pos.limits?.users ?? 0 }),
                 branches: t('You have {n} active branches and the package allows {max}.', { n: pos.usage.branches, max: pos.limits?.branches ?? 0 }) }[pos.over]}
              {' '}{t('Choose a larger package below, or deactivate what is over, and selling carries on at once.')}</p></div>
        </section>)}
      {wantName && wantPlan && wantOpen && (
        <section className="panel sub-want" id="sub-want" role="status">
          <Lock size={18} aria-hidden="true" />
          <div><b>{limKey ? t('{feature}: from the {plan} package', { feature: wantName, plan: nm(wantPlan) }) : t('{feature} is part of the {plan} package and above', { feature: wantName, plan: nm(wantPlan) })}</b>
            <p>{t('Choose it below and it opens as soon as payment is confirmed. Everything you already entered stays as it is.')}</p></div>
        </section>)}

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
          const wanted = wantOpen && wantPlan?.code === p.code
          return (
            <article key={p.code} data-plan={p.code} className={`plan ${p.is_popular ? 'popular' : ''} ${isCur ? 'current' : ''} ${wanted ? 'wanted' : ''}`}>
              {wanted ? <span className="plan-flag">{t('Opens {feature}', { feature: wantName ?? '' })}</span> : p.is_popular && <span className="plan-flag">{t('Most popular')}</span>}
              <h3>{nm(p)}</h3>
              <p className="muted">{rn(p.tagline_en, p.tagline_ar)}</p>
              <p className="plan-price"><b>{usd(cycle === 'annual' ? Math.round(p.annual_cents / 12) : p.monthly_cents)}</b><span>/ {t('month')}</span></p>
              <p className="plan-note">{price === 0 ? t('Free forever') : cycle === 'annual' ? t('{amount} billed yearly', { amount: usd(p.annual_cents) }) : t('Billed monthly, cancel any time')}</p>
              <ul>{p.highlights.map((h) => <li key={h.en}><Check size={14} aria-hidden="true" /> {rn(h.en, h.ar)}</li>)}</ul>
              {isCur ? <button className="ghost" disabled>{t('Current plan')}</button>
                : <button className={up ? 'primary' : 'ghost'} disabled={!owner || busy !== null} onClick={() => void choose(p)}>
                    {busy === p.code ? t('Please wait…') : st.plan === p.code ? t('Switch billing cycle') : price === 0 ? t('Move to Free') : up ? t('Upgrade') : t('Downgrade')}</button>}
            </article>)
        })}
      </div>
      <p className="muted small">{t('Prices in US dollars, per business. Your data stays with you on every package, and you can move up or down at any time.')} {!checkoutReady && t('Online card payment is being connected.')}</p>

      <section className="panel" id="compare">
        <h2>{t('Compare packages')}</h2>
        <div className="table-wrap">
          <table className="list compare">
            <thead><tr><th>{t('What you get')}</th>{plans.map((p) => <th key={p.code} className={st.plan === p.code ? 'cur' : ''}>{nm(p)}</th>)}</tr></thead>
            <tbody>
              <tr><th>{t('Branches')}</th>{plans.map((p) => <td key={p.code}>{p.max_branches ?? t('Unlimited')}</td>)}</tr>
              <tr><th>{t('Users')}</th>{plans.map((p) => <td key={p.code}>{p.max_users ?? t('Unlimited')}</td>)}</tr>
              <tr><th>{t('Products')}</th>{plans.map((p) => <td key={p.code}>{p.max_items ?? t('Unlimited')}</td>)}</tr>
              <tr><th>{t('Selling, stock, customers and daily reports')}</th>{plans.map((p) => <td key={p.code}><Check size={15} aria-label={t('Included')} /></td>)}</tr>
              <tr><th>{t('Your own name only on receipts')}</th>{plans.map((p) => <td key={p.code}>{rank(p.code) > 0 ? <Check size={15} aria-label={t('Included')} /> : <Minus size={15} aria-label={t('Not included')} />}</td>)}</tr>
              {Object.entries(EXTRA).map(([k, x]) => (
                <tr key={k} className={want === k ? 'wanted' : ''}><th>{t(x.label)}</th>{plans.map((p) => <td key={p.code}>{opens(p, permMin[x.perm]) ? <Check size={15} aria-label={t('Included')} /> : <Minus size={15} aria-label={t('Not included')} />}</td>)}</tr>))}
              {mods.map((m) => (
                <tr key={m.key} className={want === m.key ? 'wanted' : ''}><th>{nm(m)}</th>{plans.map((p) => <td key={p.code}>{opens(p, m.min_plan) ? <Check size={15} aria-label={t('Included')} /> : <Minus size={15} aria-label={t('Not included')} />}</td>)}</tr>))}
            </tbody>
          </table>
        </div>
        <p className="muted small">{t('Modules are switched on in Settings → Modules. A module shows only for the kinds of business that use it.')} <Link to="/settings?tab=modules">{t('Open modules')}</Link></p>
      </section>
      {!owner && <p className="muted">{t('Only the owner can change the plan.')}</p>}

      {events.length > 0 && (
        <section className="panel">
          <h2>{t('History')}</h2>
          <table className="list"><thead><tr><th>{t('Date')}</th><th>{t('Change')}</th><th>{t('Amount')}</th><th>{t('Status')}</th></tr></thead>
            <tbody>{events.map((e) => (
              <tr key={e.id}><td>{dfmt(e.created_at)}</td><td>{e.from_plan ? planName(e.from_plan) : '—'} → {planName(e.to_plan)}{e.cycle ? ` · ${e.cycle === 'annual' ? t('annual') : t('monthly')}` : ''}</td>
                <td>{usd(e.amount_cents)}</td><td>{{ pending_payment: t('Waiting for payment'), done: t('Done'), cancelled: t('Cancelled') }[e.status] ?? e.status}</td></tr>))}</tbody></table>
        </section>)}
    </div>
  )
}
