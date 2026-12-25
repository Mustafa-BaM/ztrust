import { FileText, LogOut, Menu, PanelLeftClose, PanelLeftOpen, Search } from 'lucide-react'
import { LangPicker } from './LangPicker'
import { useEffect, useState } from 'react'
import { Link, NavLink, Navigate, Outlet, useLocation } from 'react-router-dom'
import { configureHub, hubSettings, useHub } from '../lib/hub'
import { useT } from '../lib/i18n'
import { LockIcon, NAV_GROUPS, useNav } from '../lib/nav'
import { isCloudUp, probeCloud, useOnline } from '../lib/net'
import { flushOutbox, pendingFor, useOutboxCount } from '../lib/offline'
import { usePrefs } from '../lib/prefs'
import { useSession } from '../lib/session'
import { rpc } from '../lib/supabase'
import { CommandPalette } from './CommandPalette'
import { useConfirm } from './Confirm'
import { Help } from './Help'
import { ThemePicker } from './ThemePicker'
import { Logo, Modal } from './ui'

/** Sidebar (open with names and groups, or a slim icon rail) + slim top bar with search (Ctrl K) and theme. */
/** Screens that open only for those the menu offers them to. Settings stays open to everyone: each person sets their own PIN and device there. */
const GUARDED = new Set(['/pos', '/shift', '/sales', '/quotes', '/customers', '/calendar', '/reservations', '/orders', '/deliveries', '/kds', '/products', '/inventory',
  '/purchasing', '/promotions', '/dashboard', '/reports', '/accounting', '/hr', '/attendance', '/subscription', '/tasks'])
const PAID: Record<string, string> = { '/dashboard': 'dashboard', '/reports': 'reports', '/inventory': 'inventory', '/tasks': 'tasks', '/kds': 'kitchen', '/calendar': 'appointments', '/orders': 'job_cards', '/purchasing': 'purchasing', '/promotions': 'promotions', '/accounting': 'accounting', '/hr': 'payroll' }

/** On a phone or an upright tablet the bar at the bottom holds four screens, the most used first; the rest, the language and signing out are under More. */
const PHONE_FIRST = ['/pos', '/dashboard', '/sales', '/shift', '/kds', '/deliveries', '/purchasing', '/products', '/accounting', '/inventory', '/attendance', '/tasks']

export default function Layout() {
  const { t, lang } = useT()
  const s = useSession()
  const loc = useLocation()
  const nav = useNav()
  const { prefs, set } = usePrefs()
  const online = useOnline()
  const queued = useOutboxCount()
  const confirm = useConfirm()
  const [palette, setPalette] = useState(false)
  const [wide, setWide] = useState(() => matchMedia('(min-width: 1180px)').matches)
  useEffect(() => { const m = matchMedia('(min-width: 1180px)'); const f = () => setWide(m.matches); m.addEventListener('change', f); return () => m.removeEventListener('change', f) }, [])
  const [phone, setPhone] = useState(() => matchMedia('(max-width: 860px)').matches)
  useEffect(() => { const m = matchMedia('(max-width: 860px)'); const f = () => setPhone(m.matches); m.addEventListener('change', f); return () => m.removeEventListener('change', f) }, [])
  const [more, setMore] = useState(false)
  useEffect(() => setMore(false), [loc.pathname, loc.search])
  // open by default on wide screens; the till keeps the full width unless the user opened the sidebar there
  const open = (prefs.sidebar ?? (wide ? 'open' : 'closed')) === 'open'
  const trialDays = s.tenant ? Math.ceil((new Date(s.tenant.trial_ends_at).getTime() - Date.now()) / 86_400_000) : 0
  const current = nav.find((n) => loc.pathname.startsWith(n.to))
  // over the package's limits (after a trial ends or a downgrade): nothing more can be added, so say it on every screen; selling carries on
  const [over, setOver] = useState(false)
  const tid = s.tenant?.id, plan = s.tenant?.plan
  useEffect(() => {
    if (!tid) return
    let live = true
    rpc<{ over: string | null }>('plan_position', { p_tenant: tid }).then((r) => { if (live) setOver(Boolean(r?.over)) }).catch(() => { /* older database or offline: no chip */ })
    return () => { live = false }
  }, [tid, plan, loc.pathname === '/subscription', loc.pathname === '/pos'])   // eslint-disable-line react-hooks/exhaustive-deps
  const renews = s.tenant?.plan_renews_at
  const lapsed = Boolean(plan && plan !== 'trial' && plan !== 'free' && renews && new Date(renews).getTime() < Date.now())
  async function signOut() {
    const n = s.session ? await pendingFor(s.session.user.id) : 0
    if (n > 0 && !(await confirm({ title: t('Sign out'), body: t('{n} sales on this device have not been sent yet. They stay here and are sent only when you sign in on this device again. Sign out?', { n }), confirmLabel: t('Sign out'), danger: true }))) return
    if (!isCloudUp() && !(await confirm({ title: t('Sign out'), body: t('There is no internet. You cannot sign in again until it is back. Sign out?'), confirmLabel: t('Sign out'), danger: true }))) return
    await s.signOut()
  }
  const initials = (s.member?.display_name || '?').split(/\s+/).map((w) => w[0]).slice(0, 2).join('').toUpperCase()

  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); setPalette(true) }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'b') { e.preventDefault(); set({ sidebar: open ? 'closed' : 'open' }) }
    }
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  }, [open, set])

  // a screen the menu does not offer this user does not open by typing its address either: a paid one leads to Subscription, any other to the user's first screen
  if (GUARDED.has(loc.pathname) && !nav.some((n) => !n.locked && n.to === loc.pathname)) {
    const paid = nav.find((n) => n.locked && n.to.endsWith(`for=${PAID[loc.pathname]}`))
    return <Navigate to={paid?.to ?? nav.find((n) => !n.locked)?.to ?? '/settings'} replace />
  }
  const groups = (Object.keys(NAV_GROUPS) as (keyof typeof NAV_GROUPS)[]).map((g) => ({ g, items: nav.filter((n) => n.group === g) })).filter((x) => x.items.length)
  const unlocked = nav.filter((n) => !n.locked)
  const rank = (to: string) => { const i = PHONE_FIRST.indexOf(to); return i < 0 ? PHONE_FIRST.length : i }
  const quick = [...unlocked].sort((a, b) => rank(a.to) - rank(b.to)).slice(0, 4)
  return (
    <div className={`shell ${open ? 'side-open' : 'side-closed'}`}>
      {phone ? (
        <aside className="side phone" aria-label={t('Main menu')}>
          <nav>
            {quick.map((n) => <NavLink key={n.to} to={n.to}><n.icon size={21} strokeWidth={1.8} aria-hidden="true" /><span>{t(n.label)}</span></NavLink>)}
            <button type="button" id="nav-more" className={current && !quick.includes(current) ? 'active' : ''} aria-haspopup="dialog" aria-expanded={more} onClick={() => setMore(true)}>
              <Menu size={21} strokeWidth={1.8} aria-hidden="true" /><span>{t('More')}</span></button>
          </nav>
        </aside>
      ) : (
      <aside className="side" aria-label={t('Main menu')}>
        <div className="rail-logo" title="Z Trust"><Logo size={open ? 36 : 40} tile />{open && <span className="side-brand">Z Trust</span>}</div>
        <nav>
          {groups.map(({ g, items }) => (
            <div key={g} className="nav-group">
              {open && <span className="nav-group-title">{t(NAV_GROUPS[g])}</span>}
              {items.map((n) => n.locked ? (
                <Link key={n.to} to={n.to} className="nav-locked" title={`${t(n.label)} · ${t('In a higher package')}`}>
                  <n.icon size={open ? 19 : 21} strokeWidth={1.8} aria-hidden="true" /><span>{t(n.label)}</span>{open && <LockIcon size={14} className="nav-lock" aria-label={t('In a higher package')} />}
                </Link>) : (
                <NavLink key={n.to} to={n.to} title={t(n.label)}>
                  <n.icon size={open ? 19 : 21} strokeWidth={1.8} aria-hidden="true" /><span>{t(n.label)}</span>
                </NavLink>))}
            </div>))}
        </nav>
        <div className="rail-foot">
          <button className="rail-btn side-toggle" onClick={() => set({ sidebar: open ? 'closed' : 'open' })} title={`${t(open ? 'Collapse menu' : 'Expand menu')} (Ctrl B)`} aria-label={t(open ? 'Collapse menu' : 'Expand menu')} aria-expanded={open}>
            {open ? <PanelLeftClose size={19} className="flip-rtl" aria-hidden="true" /> : <PanelLeftOpen size={19} className="flip-rtl" aria-hidden="true" />}<span>{t(open ? 'Collapse' : 'Expand')}</span>
          </button>
          <LangPicker className="rail-btn" iconSize={19} />
          <button className="rail-btn" onClick={() => void signOut()} title={t('Sign out')}><LogOut size={19} strokeWidth={1.8} className="flip-rtl" aria-hidden="true" /><span>{t('Sign out')}</span></button>
          <div className="me"><div className="avatar" title={`${s.member?.display_name} · ${s.roleName(s.role, lang)}`}>{initials}</div>
            {open && <span className="me-txt"><b>{s.member?.display_name}</b><small>{s.roleName(s.role, lang)}</small></span>}</div>
        </div>
      </aside>)}
      <div className="main">
        <header className="topbar">
          <div className="tb-title">
            <span className="tb-biz">{lang === 'ar' && s.tenant?.name_ar ? s.tenant.name_ar : s.tenant?.name}</span>
            <span className="tb-sep">/</span>
            <h1 className="tb-page">{current ? t(current.label) : ''}</h1>
          </div>
          <button className="tb-search" onClick={() => setPalette(true)} aria-label={t('Search and commands')}>
            <Search size={16} aria-hidden="true" /><span>{t('Search screens, customers, invoices…')}</span><kbd>Ctrl K</kbd>
          </button>
          <div className="tb-right">
            {s.branches.length > 1 ? (
              <select id="branch-select" className="tb-select" aria-label={t('Branch')} value={s.branch?.id ?? ''} onChange={(e) => s.selectBranch(e.target.value)}>
                {s.branches.map((b) => <option key={b.id} value={b.id}>{lang === 'ar' && b.name_ar ? b.name_ar : b.name}</option>)}
              </select>
            ) : <span className="tb-chip tb-branch"><FileText size={14} aria-hidden="true" />{lang === 'ar' && s.branch?.name_ar ? s.branch.name_ar : s.branch?.name}</span>}
            {over && (s.role === 'owner'
              ? <Link to="/subscription" id="over-chip" className="tb-chip amber">{t('Over package limits')}</Link>
              : <span id="over-chip" className="tb-chip amber">{t('Over package limits')}</span>)}
            {lapsed && s.role === 'owner' && <Link to="/subscription" className="tb-chip amber">{t('Package expired — renew')}</Link>}
            {s.tenant?.plan === 'trial' && (s.role === 'owner'
              ? <Link to="/subscription" className={`tb-chip amber ${trialDays > 3 ? 'tb-calm' : ''}`}>{trialDays >= 0 ? t('Trial: {n} days left', { n: trialDays }) : t('Trial ended — choose a plan')}</Link>
              : trialDays >= 0 && <span className={`tb-chip amber ${trialDays > 3 ? 'tb-calm' : ''}`}>{t('Trial: {n} days left', { n: trialDays })}</span>)}
            <button className={`status ${online ? 'ok' : 'off'}`} onClick={() => void probeCloud().then(flushOutbox)} title={t('Sync now')}>
              <i /><span className="st-txt">{online ? t('Online') : t('Offline')}</span>{queued > 0 && <em>{t('{n} waiting to sync', { n: queued })}</em>}
            </button>
            <Help />
            <ThemePicker />
          </div>
        </header>
        <HubPairPrompt />
        <main className="content"><Outlet /></main>
      </div>
      {phone && more && (
        <Modal title={s.member?.display_name ?? t('Main menu')} onClose={() => setMore(false)}>
          <div className="stack phone-menu">
            <button type="button" onClick={() => { setMore(false); setPalette(true) }}><Search size={18} aria-hidden="true" />{t('Search screens, customers, invoices…')}</button>
            {groups.map(({ g, items }) => (
              <section key={g}><h3 className="muted small">{t(NAV_GROUPS[g])}</h3>
                <div className="phone-grid">{items.map((n) => (
                  <Link key={n.to} to={n.to} className={n === current ? 'on' : ''} onClick={() => setMore(false)}><n.icon size={22} strokeWidth={1.8} aria-hidden="true" /><span>{t(n.label)}</span>
                    {n.locked && <LockIcon size={13} className="nav-lock" aria-label={t('In a higher package')} />}</Link>))}</div></section>))}
            <div className="row between phone-foot"><LangPicker className="" iconSize={18} />
              <button type="button" id="phone-signout" onClick={() => void signOut()}><LogOut size={18} className="flip-rtl" aria-hidden="true" />{t('Sign out')}</button></div>
          </div>
        </Modal>)}
      {confirm.element}
      {palette && <CommandPalette nav={nav} onClose={() => setPalette(false)} />}
    </div>
  )
}

/** Any device opened from a branch hub asks once for the hub's pairing code. */
function HubPairPrompt() {
  const { t } = useT()
  const hub = useHub()
  const [code, setCode] = useState('')
  if (hub.status !== 'error') return null
  if (hub.error === 'insecure') return (
    <div className="pair-bar"><span>{t('This browser does not let the app reach the branch hub from here. Open the hub address on this device instead:')}</span>
      <a href={hub.url ?? ''}>{hub.url}</a></div>
  )
  if (hub.error === 'pairing_blocked') return (
    <div className="pair-bar"><span>{t('Too many wrong pairing codes. Wait 5 minutes.')}</span>
      <button className="small" onClick={() => configureHub(hubSettings().url, null)}>{t('Try again')}</button></div>
  )
  return (
    <form className="pair-bar" onSubmit={(e) => { e.preventDefault(); configureHub(hubSettings().url, code) }}>
      <span>{t('This device is on the branch hub network. Enter the pairing code shown by the hub:')}</span>
      <input id="pair-code" inputMode="numeric" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} />
      <button className="primary small" disabled={code.length !== 6}>{t('Pair')}</button>
    </form>
  )
}
