import { Link, useSearchParams } from 'react-router-dom'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { Lock, Pencil, Trash2 } from 'lucide-react'
import { useConfirm } from '../components/Confirm'
import { PlanLock } from '../components/PlanLock'
import { Modal } from '../components/ui'
import { countryName, currencyName, dateLocale, printLangs, rn, useName, useT, type PrintLangs } from '../lib/i18n'
import { useSession } from '../lib/session'
import { friendly, parseError, publicAppUrl, rpc, supabase, supabaseUrl } from '../lib/supabase'
import type { Category, DeliveryChannel, Membership, PermDef, RolePkg, RoleTemplate, Station } from '../lib/types'
import { Receipt, type ReceiptData } from '../components/Receipt'
import { fmt, num, toMinor } from '../lib/money'
import { WIDGETS, layoutFor } from './Dashboard'
import { configureHub, detectHub, hubSettings, useHub } from '../lib/hub'
import { prepareLogo } from '../lib/logo'
import Modules from './settings/Modules'
import Integrations from './settings/Integrations'
import Branches from './settings/Branches'
import Security from './settings/Security'
import { DevicePrinter, ReceiptPrinters } from './settings/Printers'
import { ModuleSettings, StaffExtras, TablesSetup } from './settings/ModuleSettings'
import { RulesSettings } from './settings/Rules'
import { ZonesAndChecklists } from './settings/Zones'
import { Msg, ServiceOff, badNote, copyText, failNote, okNote, refused, type Note } from './settings/shared'
import { RECEIPT_FONTS } from '../components/Receipt'

const MODULES: Record<string, string> = {
  sales: 'Sales and cash', kitchen: 'Kitchen', catalog: 'Products and customers', inventory: 'Inventory',
  purchasing: 'Purchasing', reports: 'Reports', finance: 'Finance', admin: 'Administration',
}

export default function Settings() {
  const { t } = useT()
  const s = useSession()
  const owner = s.role === 'owner'
  const tabs = [
    { id: 'modules' as const, label: 'Business type & modules', show: owner },
    { id: 'roles' as const, label: 'Roles & permissions', show: owner },
    { id: 'staff' as const, label: 'Staff', show: s.can('staff.manage') },
    { id: 'branches' as const, label: 'Branches', show: owner || s.can('settings.manage') },
    { id: 'dash' as const, label: 'Dashboards', show: owner },
    { id: 'kitchen' as const, label: 'Kitchen stations', show: s.can('settings.manage') && s.has('kitchen') },
    { id: 'tables' as const, label: 'Tables', show: s.can('settings.manage') && s.has('tables') },
    { id: 'printers' as const, label: 'Receipt printers', show: s.can('settings.manage') },
    { id: 'business' as const, label: 'Business and receipt', show: s.can('settings.manage') },
    { id: 'delivery' as const, label: 'Delivery platforms', show: s.can('settings.manage') && s.has('delivery') },
    { id: 'integrations' as const, label: 'Integrations', show: s.can('settings.manage') },
    { id: 'device' as const, label: 'This device', show: true },
    { id: 'security' as const, label: 'Sign-in and data', show: true },
  ].filter((x) => x.show)
  // the open tab lives in the address, so a link such as /settings?tab=branches opens it from anywhere, also while Settings is on screen
  const [params, setParams] = useSearchParams()
  const tab = tabs.find((x) => x.id === params.get('tab'))?.id ?? tabs[0].id
  const setTab = (id: (typeof tabs)[number]['id']) => setParams({ tab: id }, { replace: true })
  return (
    <div className="page">
      <h1>{t('Settings')}</h1>
      <div className="tabs">{tabs.map((x) => <button key={x.id} className={tab === x.id ? 'on' : ''} onClick={() => setTab(x.id)}>{t(x.label)}</button>)}</div>
      {tab === 'modules' && <Modules />}
      {tab === 'roles' && <Roles />}
      {tab === 'staff' && <Staff />}
      {tab === 'branches' && <Branches />}
      {tab === 'dash' && <Dashboards />}
      {tab === 'kitchen' && <Kitchen />}
      {tab === 'tables' && <TablesSetup />}
      {tab === 'printers' && <section className="stack"><ReceiptPrinters /><BranchHub /></section>}
      {tab === 'business' && <Business />}
      {tab === 'delivery' && <Delivery />}
      {tab === 'integrations' && <Integrations onOpenModules={() => setTab('modules')} />}
      {tab === 'device' && <Device />}
      {tab === 'security' && <Security />}
    </div>
  )
}

/** Role packages: pick a package on the left, tick its permissions and limits on the right. */
function Roles() {
  const { t } = useT()
  const s = useSession()
  const tn = s.tenant!
  const d = tn.currency_decimals
  const unit = 10 ** d
  const confirm = useConfirm()
  const [params] = useSearchParams()
  const [roles, setRoles] = useState<RolePkg[]>([])
  const [catalog, setCatalog] = useState<PermDef[]>([])
  const [templates, setTemplates] = useState<RoleTemplate[]>([])
  const [plans, setPlans] = useState<{ code: string; name_en: string; name_ar: string }[]>([])
  const [perms, setPerms] = useState<Record<string, number | null>>({})
  const [members, setMembers] = useState<Record<string, number>>({})
  const [sel, setSel] = useState(() => params.get('role') || 'cashier')
  const [creating, setCreating] = useState(false)
  const [renaming, setRenaming] = useState(false)
  const [saving, setSaving] = useState<string | null>(null)
  const [note, setNote] = useState<Note | null>(null)
  const label = (r: { name_en: string; name_ar: string }) => rn(r.name_en, r.name_ar)
  const planName = (code: string) => { const p = plans.find((x) => x.code === code); return p ? label(p) : code }

  const load = useCallback(async () => {
    const [r, c, tp, m, pl] = await Promise.all([
      supabase.from('roles').select('*').eq('tenant_id', tn.id).order('sort'),
      supabase.from('permission_catalog').select('*').order('sort'),
      supabase.from('role_templates').select('*').order('sort'),
      supabase.from('memberships').select('role').eq('tenant_id', tn.id),
      supabase.from('plans').select('code, name_en, name_ar'),
    ])
    const err = r.error ?? c.error ?? tp.error ?? m.error
    if (err) setNote(failNote(t, err))
    const list = (r.data ?? []) as RolePkg[]
    setRoles(list); setCatalog((c.data ?? []) as PermDef[]); setTemplates((tp.data ?? []) as RoleTemplate[]); setPlans((pl.data ?? []) as typeof plans)
    if (list.length) setSel((cur) => (list.some((x) => x.key === cur) ? cur : (list.find((x) => x.key === 'cashier') ?? list[0]).key))
    const cnt: Record<string, number> = {}; for (const x of m.data ?? []) cnt[x.role] = (cnt[x.role] ?? 0) + 1
    setMembers(cnt)
  }, [tn.id, t])
  const loadPerms = useCallback(async () => {
    const { data, error } = await supabase.from('role_permissions').select('permission, limit_value').eq('tenant_id', tn.id).eq('role', sel)
    if (error) { setNote(failNote(t, error)); return }
    const p: Record<string, number | null> = {}; for (const x of data ?? []) p[x.permission] = x.limit_value
    setPerms(p)
  }, [tn.id, sel, t])
  useEffect(() => { void load() }, [load])
  useEffect(() => { void loadPerms() }, [loadPerms])

  const role = roles.find((r) => r.key === sel)
  const grouped = useMemo(() => {
    const g: Record<string, PermDef[]> = {}
    for (const p of catalog) if (p.module !== 'package') (g[p.module] ??= []).push(p)      // those only say from which package something starts
    return g
  }, [catalog])
  const pick = (key: string) => { setNote(null); setSel(key) }

  async function toggle(p: PermDef, on: boolean) {
    if (saving) return
    setSaving(p.key); setNote(null)
    // tick at once; the reload below puts back what the database has if the save was refused
    setPerms((cur) => { const next = { ...cur }; if (on) next[p.key] = null; else delete next[p.key]; return next })
    const r = on
      ? await supabase.from('role_permissions').insert({ tenant_id: tn.id, role: sel, permission: p.key, limit_value: null }).select('permission')
      : await supabase.from('role_permissions').delete().eq('tenant_id', tn.id).eq('role', sel).eq('permission', p.key).select('permission')
    const bad = refused(r)
    if (bad) setNote(failNote(t, bad))
    await loadPerms(); setSaving(null)
  }
  async function setLimit(p: PermDef, raw: string) {
    const text = raw.trim()
    let v: number | null = null
    if (text !== '') {
      v = p.limit_kind === 'money' ? toMinor(text, d) : Number(text.replace(',', '.'))
      if (!Number.isFinite(v) || v < 0 || (p.limit_kind === 'pct' && v > 100)) {
        setNote(badNote(t(p.limit_kind === 'money' ? 'Enter a valid amount' : 'Enter a percentage between 0 and 100.'))); return
      }
    }
    if (v === (perms[p.key] ?? null)) return
    const r = await supabase.from('role_permissions').update({ limit_value: v }).eq('tenant_id', tn.id).eq('role', sel).eq('permission', p.key).select('permission')
    const bad = refused(r)
    setNote(bad ? failNote(t, bad) : okNote(t('Saved'))); await loadPerms()
  }
  async function remove() {
    if (!role || role.is_system) return
    setNote(null)
    // the database keeps a role while anyone still has it
    if (members[role.key]) { setNote(badNote(t('Move the staff in this role to another role first.'))); return }
    if (!(await confirm({ title: t('Delete the role {name}?', { name: label(role) }), danger: true, confirmLabel: t('Yes, delete'),
      body: t('Its permissions and its dashboard are deleted with it. This cannot be undone.') }))) return
    const r = await supabase.from('roles').delete().eq('tenant_id', tn.id).eq('key', role.key).select('key')
    const bad = refused(r)
    if (bad) { setNote(failNote(t, bad, { inUse: t('Move the staff in this role to another role first.') })); await load(); return }
    setSel('cashier'); await load(); await s.reload(); setNote(okNote(t('Role deleted')))
  }

  return (
    <section className="roles">
      <aside className="card role-list">
        <div className="row between"><h2>{t('Role packages')}</h2>{s.needsPlan('perm', 'roles.custom') ? <PlanLock want="custom_roles" label="New role" /> : <button className="primary small" onClick={() => setCreating(true)}>{t('New role')}</button>}</div>
        <ul className="plain">{roles.map((r) => (
          <li key={r.key}><button className={`role-item ${sel === r.key ? 'on' : ''}`} onClick={() => pick(r.key)}>
            <b>{label(r)}</b><span className="muted small">{[members[r.key] ? t('{n} staff', { n: members[r.key] }) : '', !r.is_system ? t('custom') : ''].filter(Boolean).join(' · ')}</span>
          </button></li>))}</ul>
      </aside>
      <div className="card">
        {role && (
          <>
            <div className="row between wrap">
              <div><h2>{label(role)}</h2><p className="muted small">{rn(role.description_en, role.description_ar)}</p></div>
              {!role.is_system && (
                <div className="row">
                  <button id="role-rename" className="ghost small" onClick={() => { setNote(null); setRenaming(true) }}><Pencil size={14} />{t('Rename')}</button>
                  <button id="role-delete" className="danger small" onClick={() => void remove()}>{t('Delete role')}</button>
                </div>)}
            </div>
            {role.key === 'owner' ? <p className="muted">{t('The owner always has every permission.')}</p> : (
              <div className="perm-groups">
                {Object.entries(grouped).map(([mod, list]) => (
                  <fieldset key={mod} className="perm-group">
                    <legend>{t(MODULES[mod] ?? mod)}</legend>
                    {list.map((p) => {
                      const has = p.key in perms
                      const lim = perms[p.key]
                      const need = s.needsPlan('perm', p.key)
                      return (
                        <div key={p.key} className="perm-row">
                          <div className="perm-name">
                            <label className="check"><input id={`p-${p.key}`} type="checkbox" checked={has} disabled={saving === p.key} onChange={(e) => void toggle(p, e.target.checked)} />{label(p)}</label>
                            {need && <span className="pill warn" data-plan={need}><Lock size={11} aria-hidden="true" /> {t('From the {plan} package', { plan: planName(need) })}</span>}
                          </div>
                          {has && p.limit_kind && (
                            <span className="row">
                              <input key={`${sel}-${p.key}-${lim}`} id={`lim-${p.key}`} className="lim" inputMode="decimal" aria-label={t('Limit')} placeholder="∞"
                                defaultValue={lim == null ? '' : p.limit_kind === 'money' ? String(lim / unit) : String(lim)}
                                onBlur={(e) => void setLimit(p, e.target.value)} />
                              <span className="muted small">{p.limit_kind === 'pct' ? '%' : tn.currency}</span>
                            </span>)}
                        </div>)
                    })}
                  </fieldset>))}
              </div>
            )}
            <p className="muted small">{t('Limits are checked by the database on every action. Above the limit, a manager with a higher limit approves with their PIN.')}</p>
          </>
        )}
        <Msg note={note} />
      </div>
      {creating && <NewRole templates={templates} catalog={catalog} onClose={() => setCreating(false)}
        onCreated={async (key) => { setCreating(false); setNote(null); await load(); await s.reload(); setSel(key) }} />}
      {renaming && role && <RenameRole role={role} onClose={() => setRenaming(false)}
        onSaved={async () => { setRenaming(false); await load(); await s.reload(); setNote(okNote(t('Saved'))) }} />}
      {confirm.element}
    </section>
  )
}

function NewRole({ templates, catalog, onClose, onCreated }: { templates: RoleTemplate[]; catalog: PermDef[]; onClose: () => void; onCreated: (key: string) => void }) {
  const { t } = useT()
  const s = useSession()
  const tn = s.tenant!
  const [f, setF] = useState({ name_en: '', name_ar: '', template: 'cashier' })
  const [note, setNote] = useState<Note | null>(null)
  const [busy, setBusy] = useState(false)
  async function save(e: React.FormEvent) {
    e.preventDefault()
    if (busy) return
    const name = f.name_en.trim()
    if (!name) { setNote(badNote(t('Enter the role name.'))); return }
    setBusy(true); setNote(null)
    const key = (name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'role').replace(/^([^a-z])/, 'r_$1').slice(0, 26) + '_' + Math.random().toString(36).slice(2, 5)
    const tpl = templates.find((x) => x.key === f.template)
    const r = await supabase.from('roles').insert({ tenant_id: tn.id, key, name_en: name, name_ar: f.name_ar.trim() || name, template: f.template,
      description_en: tpl ? `Based on ${tpl.name_en}` : null, description_ar: tpl ? `مبني على ${tpl.name_ar}` : null }).select('key')
    const bad = refused(r)
    if (bad) { setBusy(false); setNote(failNote(t, bad)); return }
    const unit = 10 ** tn.currency_decimals
    const rows = Object.entries(tpl?.perms ?? {}).map(([permission, v]) => ({
      tenant_id: tn.id, role: key, permission,
      limit_value: v == null ? null : catalog.find((c) => c.key === permission)?.limit_kind === 'money' ? v * unit : v,
    }))
    if (rows.length) {
      const p = await supabase.from('role_permissions').insert(rows)
      if (p.error) {
        // do not leave a role without its permissions behind: the next try starts clean
        await supabase.from('roles').delete().eq('tenant_id', tn.id).eq('key', key)
        setBusy(false); setNote(failNote(t, p.error)); return
      }
    }
    onCreated(key)
  }
  return (
    <Modal title={t('New role')} onClose={onClose}>
      <form className="stack" onSubmit={save}>
        <label className="field"><span>{t('Name (English)')}</span><input id="nr-en" required value={f.name_en} onChange={(e) => setF({ ...f, name_en: e.target.value })} placeholder="Night cashier" /></label>
        <label className="field"><span>{t('Name (Arabic)')}</span><input id="nr-ar" dir="rtl" value={f.name_ar} onChange={(e) => setF({ ...f, name_ar: e.target.value })} placeholder="كاشير ليلي" /></label>
        <label className="field"><span>{t('Start from')}</span>
          <select id="nr-tpl" value={f.template} onChange={(e) => setF({ ...f, template: e.target.value })}>
            {templates.filter((x) => x.key !== 'owner').map((x) => <option key={x.key} value={x.key}>{rn(x.name_en, x.name_ar)}</option>)}
          </select></label>
        <Msg note={note} />
        <div className="row end"><button type="button" className="ghost" onClick={onClose}>{t('Cancel')}</button><button className="primary" disabled={busy}>{t('Create role')}</button></div>
      </form>
    </Modal>
  )
}

function RenameRole({ role, onClose, onSaved }: { role: RolePkg; onClose: () => void; onSaved: () => void }) {
  const { t } = useT()
  const [f, setF] = useState({ name_en: role.name_en, name_ar: role.name_ar })
  const [note, setNote] = useState<Note | null>(null)
  const [busy, setBusy] = useState(false)
  async function save(e: React.FormEvent) {
    e.preventDefault()
    if (busy) return
    const name = f.name_en.trim()
    if (!name) { setNote(badNote(t('Enter the role name.'))); return }
    setBusy(true); setNote(null)
    const r = await supabase.from('roles').update({ name_en: name, name_ar: f.name_ar.trim() || name }).eq('tenant_id', role.tenant_id).eq('key', role.key).select('key')
    const bad = refused(r)
    if (bad) { setBusy(false); setNote(failNote(t, bad)); return }
    onSaved()
  }
  return (
    <Modal title={t('Rename role')} onClose={onClose}>
      <form className="stack" onSubmit={save}>
        <label className="field"><span>{t('Name (English)')}</span><input id="rr-en" required value={f.name_en} onChange={(e) => setF({ ...f, name_en: e.target.value })} /></label>
        <label className="field"><span>{t('Name (Arabic)')}</span><input id="rr-ar" dir="rtl" value={f.name_ar} onChange={(e) => setF({ ...f, name_ar: e.target.value })} /></label>
        <Msg note={note} />
        <div className="row end"><button type="button" className="ghost" onClick={onClose}>{t('Cancel')}</button><button id="rr-save" className="primary" disabled={busy}>{t('Save')}</button></div>
      </form>
    </Modal>
  )
}

type LimitPerm = 'sale.discount' | 'sale.refund'

interface OpenInvite { id: string; role: string; display_name: string; email: string | null; expires_at: string }

function Staff() {
  const { t, lang } = useT()
  const nameOf = useName()
  const s = useSession()
  const tn = s.tenant!
  const me = s.session?.user.id
  const confirm = useConfirm()
  const [list, setList] = useState<Membership[]>([])
  const [pins, setPins] = useState<Set<string>>(new Set())
  const [twoStep, setTwoStep] = useState<Set<string>>(new Set())
  const [limits, setLimits] = useState<Record<string, Partial<Record<LimitPerm, number | null>>>>({})
  const assignable = s.roles.filter((r) => r.key !== 'owner')
  const [inv, setInv] = useState({ email: '', display_name: '', role: 'cashier' })
  const [open, setOpen] = useState<OpenInvite[]>([])
  /** the link just made: shown once, with the name it is for */
  const [link, setLink] = useState<{ url: string; name: string } | null>(null)
  const [copied, setCopied] = useState(false)
  // one message for the list and one for the invitation: a save never reports in both places
  const [note, setNote] = useState<Note | null>(null)
  const [invNote, setInvNote] = useState<Note | null>(null)
  const [editing, setEditing] = useState<Membership | null>(null)
  const [busy, setBusy] = useState(false)
  const [inviting, setInviting] = useState(false)

  const load = useCallback(async () => {
    const [m, p, l, f] = await Promise.all([
      supabase.from('memberships').select('tenant_id,user_id,role,display_name,branch_ids,is_active,bookable,commission_pct,is_driver').eq('tenant_id', tn.id).order('display_name'),
      // who has a PIN, without reading the PIN itself
      supabase.from('memberships').select('user_id').eq('tenant_id', tn.id).not('pin_hash', 'is', null),
      supabase.from('role_permissions').select('role, permission, limit_value').eq('tenant_id', tn.id).in('permission', ['sale.discount', 'sale.refund']),
      // who has two-step sign-in on (an older database without it simply shows nobody)
      supabase.rpc('members_mfa', { p_tenant: tn.id }),
    ])
    if (m.error) { setNote(failNote(t, m.error)); return }
    setTwoStep(new Set(f.error ? [] : ((f.data ?? []) as string[])))
    setList((m.data ?? []) as Membership[])
    setPins(new Set((p.data ?? []).map((x) => x.user_id as string)))
    const lim: typeof limits = {}
    for (const x of l.data ?? []) (lim[x.role as string] ??= {})[x.permission as LimitPerm] = x.limit_value as number | null
    setLimits(lim)
  }, [tn.id, t])
  /** invitations not used yet; an older database without them shows none */
  const loadOpen = useCallback(async () => { setOpen(await rpc<OpenInvite[]>('staff_invites_open', { p_tenant: tn.id }).catch(() => [])) }, [tn.id])
  useEffect(() => { void load(); void loadOpen() }, [load, loadOpen])

  async function invite(e: React.FormEvent) {
    e.preventDefault()
    if (inviting) return
    const name = inv.display_name.trim()
    setInviting(true); setInvNote(null); setNote(null); setLink(null); setCopied(false)
    try {
      const r = await rpc<{ token: string }>('create_staff_invite', { p_tenant: tn.id, p_role: inv.role, p_display_name: name, p_email: inv.email.trim() || null })
      setLink({ url: `${publicAppUrl}/join/${r.token}`, name })
      setInv({ email: '', display_name: '', role: inv.role }); await loadOpen()
    } catch (x) { setInvNote(failNote(t, x)) }
    setInviting(false)
  }
  async function cancelInvite(i: OpenInvite) {
    if (!(await confirm({ title: t('Cancel the invitation for {name}?', { name: i.display_name }), body: t('The link stops working at once.'), confirmLabel: t('Cancel invitation'), danger: true }))) return
    setInvNote(null)
    try { await rpc('revoke_staff_invite', { p_id: i.id }); setLink(null); await loadOpen() } catch (x) { setInvNote(failNote(t, x)) }
  }
  async function copyLink() {
    if (!link) return
    try { await navigator.clipboard.writeText(link.url); setCopied(true) } catch { document.querySelector<HTMLInputElement>('#inv-link')?.select() }
  }
  async function update(m: Membership, patch: Partial<Membership>) {
    if (busy) return
    setBusy(true); setNote(null); setInvNote(null)
    const r = await supabase.from('memberships').update(patch).eq('tenant_id', tn.id).eq('user_id', m.user_id).select('user_id')
    const bad = refused(r)
    setBusy(false); setNote(bad ? failNote(t, bad) : okNote(t('Saved')))
    await load()
    if (!bad && m.user_id === me) await s.reload()
  }
  async function setActive(m: Membership, on: boolean) {
    if (!on && !(await confirm({ title: t('Deactivate {name}?', { name: m.display_name }), danger: true, confirmLabel: t('Deactivate'),
      body: t('They can no longer sign in to this business or approve with their PIN. Their sales and records are kept, and you can activate them again.') }))) return
    await update(m, { is_active: on })
  }
  const roleOption = (r: { key: string; name_en: string; name_ar: string }) => <option key={r.key} value={r.key}>{rn(r.name_en, r.name_ar)}</option>
  const branchText = (m: Membership) => (m.branch_ids == null ? t('All branches')
    : m.branch_ids.map((id) => s.branches.find((b) => b.id === id)).filter((b) => b != null).map((b) => nameOf(b)).join(' · ') || t('No active branch'))
  const limitText = (roleKey: string, perm: LimitPerm) => {
    if (roleKey === 'owner') return t('No limit')
    const p = limits[roleKey]
    if (!p || !(perm in p)) return t('Only with a manager PIN')
    const v = p[perm]
    return v == null ? t('No limit') : perm === 'sale.discount' ? t('Up to {x}', { x: `${v}%` }) : t('Up to {x}', { x: fmt(v, tn, lang) })
  }
  const selfTitle = t('You cannot change your own role or switch yourself off.')

  return (
    <section className="stack">
      <div className="card stack">
        <div className="table-wrap"><table className="list">
          <thead><tr><th>{t('Name')}</th><th>{t('Role')}</th><th>{t('Branches')}</th><th>{t('Active')}</th>{s.has('appointments') && <th>{t('Takes bookings')}</th>}{s.has('own_delivery') && <th>{t('Driver')}</th>}{s.has('commissions') && <th>{t('Commission %')}</th>}<th /></tr></thead>
          <tbody>{list.map((m) => {
            const self = m.user_id === me
            return (
              <tr key={m.user_id} className={m.is_active ? '' : 'muted'}><td>{m.display_name}{twoStep.has(m.user_id) && <> <span className="pill ok" data-two-step={m.user_id} title={t('Two-step sign-in is on')}>{t('2-step')}</span></>}</td>
                <td>{m.role === 'owner' ? s.roleName('owner', lang) : (
                  <select id={`role-${m.user_id}`} className="staff-role" value={m.role} disabled={busy || self} title={self ? selfTitle : undefined} onChange={(e) => void update(m, { role: e.target.value })}>{assignable.map(roleOption)}</select>)}</td>
                <td className="small">{m.role === 'owner' ? t('All branches') : branchText(m)}</td>
                <td>{m.role !== 'owner' && <input id={`act-${m.user_id}`} type="checkbox" aria-label={t('Active')} checked={m.is_active} disabled={busy || self} title={self ? selfTitle : undefined} onChange={(e) => void setActive(m, e.target.checked)} />}</td>
                <StaffExtras m={m} onSaved={() => void load()} />
                <td>{m.role !== 'owner' && <button id={`edit-${m.user_id}`} className="ghost small" onClick={() => { setNote(null); setEditing(m) }}><Pencil size={14} />{t('Edit')}</button>}</td>
              </tr>)
          })}</tbody>
        </table></div>
        <Msg note={note} />
      </div>
      <form className="card grid2" onSubmit={invite}>
        <h2 className="span2">{t('Add staff with a link')}</h2>
        <p className="muted span2">{t('Make a link and hand it to the person: by WhatsApp, in a message, or on paper. They open it, sign in or make an account, and join with the role you chose. The link works once, for 7 days.')}</p>
        <label className="field"><span>{t('Name')}</span><input id="inv-name" required maxLength={80} value={inv.display_name} onChange={(e) => setInv({ ...inv, display_name: e.target.value })} /></label>
        <label className="field"><span>{t('Role')}</span><select id="inv-role" value={inv.role} onChange={(e) => setInv({ ...inv, role: e.target.value })}>{assignable.map(roleOption)}</select></label>
        <label className="field span2"><span>{t('E-mail (optional for roles that sell, serve or cook)')}</span><input id="inv-email" type="email" value={inv.email} onChange={(e) => setInv({ ...inv, email: e.target.value })} />
          <small className="muted">{t('With an address, only that address can use the link, after confirming it. Without one, anyone who holds the link can: allowed for a cashier, a waiter or the kitchen, never for a role that approves, manages or sees the accounts.')}</small></label>
        <div className="row end span2"><button className="primary" id="inv-make" disabled={inviting}>{inviting ? t('Please wait…') : t('Make the link')}</button></div>
        {link && <div className="span2 stack invite-link" id="inv-made">
          <strong>{t('The link for {name}', { name: link.name })}</strong>
          <div className="row"><input id="inv-link" readOnly dir="ltr" value={link.url} onFocus={(e) => e.currentTarget.select()} />
            <button type="button" className="ghost" id="inv-copy" onClick={() => void copyLink()}>{copied ? t('Copied') : t('Copy')}</button>
            <a className="button" id="inv-wa" target="_blank" rel="noreferrer" href={`https://wa.me/?text=${encodeURIComponent(t('Join {business} on Z Trust: {url}', { business: tn.name, url: link.url }))}`}>WhatsApp</a></div>
          <small className="muted">{t('Copy it now: it is not shown again. If it is lost, cancel the invitation and make a new one.')}</small>
        </div>}
        <Msg note={invNote} className="span2" />
        {open.length > 0 && <div className="span2 table-wrap"><table className="table" id="inv-open">
          <thead><tr><th>{t('Waiting to join')}</th><th>{t('Role')}</th><th>{t('E-mail')}</th><th>{t('Link works until')}</th><th /></tr></thead>
          <tbody>{open.map((i) => { const r = s.roles.find((x) => x.key === i.role); return (
            <tr key={i.id}><td>{i.display_name}</td><td>{r ? rn(r.name_en, r.name_ar) : i.role}</td><td dir="ltr">{i.email ?? '—'}</td>
              <td>{new Date(i.expires_at).toLocaleDateString(dateLocale())}</td>
              <td><button type="button" className="link danger" id={`inv-cancel-${i.id}`} onClick={() => void cancelInvite(i)}>{t('Cancel invitation')}</button></td></tr>) })}</tbody>
        </table></div>}
      </form>
      {editing && <StaffDialog m={editing} self={editing.user_id === me} hasPin={pins.has(editing.user_id)} hasTwoStep={twoStep.has(editing.user_id)} roles={assignable} limitText={limitText}
        onChanged={() => void load()} onClose={() => setEditing(null)}
        onSaved={async () => { const mine = editing.user_id === me; setEditing(null); setInvNote(null); setNote(okNote(t('Saved'))); await load(); if (mine) await s.reload() }} />}
      {confirm.element}
    </section>
  )
}

/** Name, role and branch access of one member; the PIN can only be cleared, the member chooses the new one. */
function StaffDialog({ m, self, hasPin, hasTwoStep, roles, limitText, onChanged, onClose, onSaved }: {
  m: Membership; self: boolean; hasPin: boolean; hasTwoStep: boolean; roles: RolePkg[]; limitText: (role: string, perm: LimitPerm) => string
  onChanged: () => void; onClose: () => void; onSaved: () => void
}) {
  const { t } = useT()
  const nameOf = useName()
  const s = useSession()
  const confirm = useConfirm()
  const [f, setF] = useState({ display_name: m.display_name, role: m.role as string, all: m.branch_ids == null,
    branches: (m.branch_ids ?? []).filter((id) => s.branches.some((b) => b.id === id)) })
  const [pin, setPin] = useState(hasPin)
  const [twoStep, setTwoStep] = useState(hasTwoStep)
  const [note, setNote] = useState<Note | null>(null)
  const [busy, setBusy] = useState(false)
  const key = { tenant_id: m.tenant_id, user_id: m.user_id }

  async function save(e: React.FormEvent) {
    e.preventDefault()
    if (busy) return
    const name = f.display_name.trim()
    if (!name) { setNote(badNote(t('Enter the name.'))); return }
    if (!f.all && f.branches.length === 0) { setNote(badNote(t('Choose at least one branch, or all branches.'))); return }
    setBusy(true); setNote(null)
    const r = await supabase.from('memberships').update({ display_name: name, role: f.role, branch_ids: f.all ? null : f.branches }).match(key).select('user_id')
    const bad = refused(r)
    if (bad) { setBusy(false); setNote(failNote(t, bad)); return }
    onSaved()
  }
  async function clearPin() {
    if (busy) return
    if (!(await confirm({ title: t('Clear the PIN of {name}?', { name: m.display_name }), danger: true, confirmLabel: t('Clear PIN'),
      body: t('They cannot approve with a PIN until they choose a new one in Settings, This device.') }))) return
    setBusy(true); setNote(null)
    const r = await supabase.from('memberships').update({ pin_hash: null }).match(key).select('user_id')
    const bad = refused(r)
    setBusy(false)
    if (bad) { setNote(failNote(t, bad)); return }
    setPin(false); setNote(okNote(t('PIN cleared'))); onChanged()
  }
  async function twoStepOff() {
    if (busy) return
    if (!(await confirm({ title: t('Switch off two-step sign-in for {name}?', { name: m.display_name }), danger: true, confirmLabel: t('Switch off'),
      body: t('Do this only when they have lost their phone and their recovery codes, and you are sure it is them asking. Their password alone will open their account until they switch it on again.') }))) return
    setBusy(true); setNote(null)
    try { await rpc('reset_member_mfa', { p_tenant: m.tenant_id, p_user: m.user_id }); setTwoStep(false); setNote(okNote(t('Two-step sign-in is off for {name}.', { name: m.display_name }))); onChanged() }
    catch (x) { setNote(failNote(t, x)) } finally { setBusy(false) }
  }

  return (
    <>
      <Modal title={t('Edit {name}', { name: m.display_name })} onClose={onClose}>
        <form className="stack" onSubmit={save}>
          <label className="field"><span>{t('Name')}</span><input id="se-name" required value={f.display_name} onChange={(e) => setF({ ...f, display_name: e.target.value })} /></label>
          <label className="field"><span>{t('Role')}</span>
            <select id="se-role" value={f.role} disabled={self} onChange={(e) => setF({ ...f, role: e.target.value })}>{roles.map((r) => <option key={r.key} value={r.key}>{rn(r.name_en, r.name_ar)}</option>)}</select>
            {self && <small className="muted">{t('You cannot change your own role or switch yourself off.')}</small>}</label>
          <div className="field"><span>{t('Discount and refund limits')}</span>
            <p className="muted small" id="se-limits">{t('Discount')}: <b>{limitText(f.role, 'sale.discount')}</b> · {t('Refund')}: <b>{limitText(f.role, 'sale.refund')}</b></p>
            <small className="muted">{t('Limits belong to the role: everyone with this role has the same ones.')} {s.role === 'owner' && <Link to={`/settings?tab=roles&role=${f.role}`}>{t('Edit the role')}</Link>}</small>
          </div>
          <fieldset className="perm-group"><legend>{t('Branches')}</legend>
            <label className="check"><input id="se-br-all" type="checkbox" checked={f.all} onChange={(e) => setF({ ...f, all: e.target.checked })} />{t('All branches')}</label>
            {!f.all && s.branches.map((b) => (
              <label key={b.id} className="check"><input id={`se-br-${b.id}`} type="checkbox" checked={f.branches.includes(b.id)}
                onChange={(e) => setF({ ...f, branches: e.target.checked ? [...f.branches, b.id] : f.branches.filter((x) => x !== b.id) })} />{nameOf(b)}</label>))}
          </fieldset>
          <div className="field"><span>{t('Approval PIN')}</span>
            <div className="row between wrap">
              <span className={`pill ${pin ? '' : 'muted-pill'}`}>{pin ? t('PIN is set') : t('No PIN yet')}</span>
              {pin && <button type="button" id="se-pin-clear" className="ghost small danger" disabled={busy} onClick={() => void clearPin()}>{t('Clear PIN')}</button>}
            </div>
            <small className="muted">{t('Nobody can choose a PIN for someone else. Each person sets their own in Settings, This device.')}</small>
          </div>
          {twoStep && (
            <div className="field"><span>{t('Two-step sign-in')}</span>
              <div className="row between wrap">
                <span className="pill ok">{t('On')}</span>
                {!self && <button type="button" id="se-2step-off" className="ghost small danger" disabled={busy} onClick={() => void twoStepOff()}>{t('Switch off')}</button>}
              </div>
              <small className="muted">{self ? t('Switch it off yourself in Settings, Sign-in and data.') : t('For someone who lost their phone and their recovery codes.')}</small>
            </div>)}
          <Msg note={note} />
          <div className="row end"><button type="button" className="ghost" onClick={onClose}>{t('Cancel')}</button><button id="se-save" className="primary" disabled={busy}>{t('Save')}</button></div>
        </form>
      </Modal>
      {confirm.element}
    </>
  )
}

function Dashboards() {
  const { t } = useT()
  const s = useSession()
  const tn = s.tenant!
  const [layouts, setLayouts] = useState<Record<string, string[]>>({})
  const [note, setNote] = useState<Note | null>(null)
  const load = useCallback(async () => {
    const { data, error } = await supabase.from('dashboard_layouts').select('*').eq('tenant_id', tn.id)
    if (error) { setNote(failNote(t, error)); return }
    const m: Record<string, string[]> = {}; for (const r of data ?? []) m[r.role] = r.widgets; setLayouts(m)
  }, [tn.id, t])
  useEffect(() => { void load() }, [load])
  async function toggle(role: string, w: string, on: boolean) {
    const cur = layouts[role] ?? layoutFor(role)
    const next = on ? [...cur, w] : cur.filter((x) => x !== w)
    setLayouts({ ...layouts, [role]: next }); setNote(null)
    const r = await supabase.from('dashboard_layouts').upsert({ tenant_id: tn.id, role, widgets: next }).select('role')
    const bad = refused(r)
    // not saved: show the ticks as the database has them
    if (bad) { setNote(failNote(t, bad)); await load() }
  }
  return (
    <section className="card">
      <p className="muted">{t('Choose what each role sees on its dashboard. A widget never shows data the role is not allowed to read.')}</p>
      <Msg note={note} />
      <div className="table-wrap"><table className="list matrix">
        <thead><tr><th>{t('Widget')}</th>{s.roles.map((r) => <th key={r.key}>{rn(r.name_en, r.name_ar)}</th>)}</tr></thead>
        <tbody>{WIDGETS.map((w) => (
          <tr key={w.id}><td>{t(w.label)}</td>{s.roles.map((r) => (
            <td key={r.key}><input id={`dw-${r.key}-${w.id}`} type="checkbox" aria-label={`${w.label} · ${r.name_en}`}
              checked={(layouts[r.key] ?? layoutFor(r.key)).includes(w.id)} onChange={(e) => void toggle(r.key, w.id, e.target.checked)} /></td>))}</tr>))}</tbody>
      </table></div>
    </section>
  )
}

/** Stations per branch and which product categories go to which station. */
function Kitchen() {
  const { t } = useT()
  const nameOf = useName()
  const s = useSession()
  const tn = s.tenant!
  const branch = s.branch!
  const confirm = useConfirm()
  const [stations, setStations] = useState<Station[]>([])
  const [cats, setCats] = useState<Category[]>([])
  const [name, setName] = useState('')
  const [note, setNote] = useState<Note | null>(null)
  const [routeNote, setRouteNote] = useState<Note | null>(null)
  const [busy, setBusy] = useState(false)
  const load = useCallback(async () => {
    const [st, c] = await Promise.all([
      supabase.from('kitchen_stations').select('*').eq('branch_id', branch.id).order('sort'),
      supabase.from('categories').select('*').eq('tenant_id', tn.id).order('sort'),
    ])
    if (st.error) setNote(failNote(t, st.error)); else setStations((st.data ?? []) as Station[])
    if (c.error) setRouteNote(failNote(t, c.error)); else setCats((c.data ?? []) as Category[])
  }, [branch.id, tn.id, t])
  useEffect(() => { void load() }, [load])

  const upd = async (x: Station, patch: Partial<Station>) => {
    setNote(null)
    // orders without a station of their own go to the default one, so it has to stay on
    if (patch.is_active === false && x.is_default) { setNote(badNote(t('Choose another default station first.'))); return }
    if (patch.is_default && !x.is_active) { setNote(badNote(t('Switch the station on before making it the default.'))); return }
    const before = stations.find((z) => z.is_default && z.id !== x.id)
    if (patch.is_default) {
      const off = await supabase.from('kitchen_stations').update({ is_default: false }).eq('branch_id', branch.id).eq('is_default', true)
      if (off.error) { setNote(failNote(t, off.error)); return }
    }
    const r = await supabase.from('kitchen_stations').update(patch).eq('id', x.id).select('id')
    const bad = refused(r)
    if (bad) {
      // never leave the branch without a default station
      if (patch.is_default && before) await supabase.from('kitchen_stations').update({ is_default: true }).eq('id', before.id)
      setNote(failNote(t, bad))
    }
    await load()
  }
  const saveName = (x: Station, raw: string) => {
    const v = raw.trim()
    if (!v) { setNote(badNote(t('Enter the station name.'))); return }
    if (v !== x.name) void upd(x, { name: v })
  }
  const saveIp = (x: Station, raw: string) => {
    const v = raw.trim()
    if (v === (x.printer_ip ?? '')) return
    if (v && !/^\d{1,3}(\.\d{1,3}){3}$/.test(v)) { setNote(badNote(t('Enter the printer address as four numbers, for example 192.168.1.50.'))); return }
    void upd(x, { printer_ip: v || null })
  }
  const saveAlert = (x: Station, raw: string) => {
    const v = Number(raw.trim())
    if (!Number.isInteger(v) || v < 1 || v > 240) { setNote(badNote(t('Enter the minutes as a whole number from 1 to 240.'))); return }
    if (v !== x.alert_minutes) void upd(x, { alert_minutes: v })
  }
  async function add(e: React.FormEvent) {
    e.preventDefault()
    const v = name.trim()
    if (!v || busy) return
    setBusy(true); setNote(null)
    const r = await supabase.from('kitchen_stations').insert({ tenant_id: tn.id, branch_id: branch.id, name: v, is_default: !stations.some((x) => x.is_default) })
    setBusy(false)
    if (r.error) { setNote(failNote(t, r.error)); return }
    setName(''); await load()
  }
  async function remove(x: Station) {
    setNote(null)
    if (x.is_default) { setNote(badNote(t('Choose another default station first.'))); return }
    if (!(await confirm({ title: t('Delete the station {name}?', { name: x.name }), danger: true, confirmLabel: t('Yes, delete'),
      body: t('Categories sent to this station go to the default station.') }))) return
    const r = await supabase.from('kitchen_stations').delete().eq('id', x.id).select('id')
    const bad = refused(r)
    setNote(bad ? failNote(t, bad, { inUse: t('This station already has kitchen orders, so it cannot be deleted. Switch it off instead.') }) : okNote(t('Station deleted')))
    await load()
  }
  async function route(c: Category, station: string) {
    setRouteNote(null)
    const r = await supabase.from('categories').update({ station_id: station || null }).eq('id', c.id).select('id')
    const bad = refused(r)
    if (bad) setRouteNote(failNote(t, bad))
    await load()
  }
  return (
    <section className="stack">
      <div className="card">
        <h2>{t('Stations')} · {nameOf(branch)}</h2>
        <div className="table-wrap"><table className="list">
          <thead><tr><th>{t('Name')}</th><th>{t('Arabic name')}</th><th>{t('Output')}</th><th>{t('Printer IP (network)')}</th><th>{t('Paper')}</th><th>{t('Late after (min)')}</th><th>{t('Default')}</th><th>{t('Active')}</th><th /></tr></thead>
          <tbody>{stations.map((x) => (
            <tr key={x.id}>
              <td><input id={`st-name-${x.id}`} defaultValue={x.name} onBlur={(e) => saveName(x, e.target.value)} /></td>
              <td><input id={`st-ar-${x.id}`} dir="rtl" aria-label={t('Arabic name')} defaultValue={x.name_ar ?? ''}
                onBlur={(e) => { const v = e.target.value.trim(); if (v !== (x.name_ar ?? '')) void upd(x, { name_ar: v || null }) }} /></td>
              <td><select id={`st-mode-${x.id}`} value={x.mode} onChange={(e) => void upd(x, { mode: e.target.value as Station['mode'] })}>
                <option value="kds">{t('Screen (KDS)')}</option><option value="printer">{t('Kitchen printer')}</option><option value="both">{t('Screen + printer')}</option></select></td>
              <td><input id={`st-ip-${x.id}`} className="ip-in" inputMode="decimal" placeholder="192.168.1.50" defaultValue={x.printer_ip ?? ''} onBlur={(e) => saveIp(x, e.target.value)} /></td>
              <td><select id={`st-w-${x.id}`} value={x.printer_width ?? 80} onChange={(e) => void upd(x, { printer_width: Number(e.target.value) })}><option value={80}>80 mm</option><option value={58}>58 mm</option></select></td>
              <td><input id={`st-alert-${x.id}`} className="lim" inputMode="numeric" defaultValue={x.alert_minutes} onBlur={(e) => saveAlert(x, e.target.value)} /></td>
              <td><input id={`st-def-${x.id}`} type="radio" name="default-station" checked={x.is_default} onChange={() => void upd(x, { is_default: true })} /></td>
              <td><input id={`st-act-${x.id}`} type="checkbox" checked={x.is_active} onChange={(e) => void upd(x, { is_active: e.target.checked })} /></td>
              <td><button id={`st-del-${x.id}`} type="button" className="ghost small danger" aria-label={t('Delete')} onClick={() => void remove(x)}><Trash2 size={14} /></button></td>
            </tr>))}</tbody>
        </table></div>
        <form className="row" onSubmit={add}><input id="st-new" placeholder={t('New station, e.g. Grill, Bar, Pastry')} value={name} onChange={(e) => setName(e.target.value)} />
          <button className="primary" disabled={!name.trim() || busy}>{t('Add')}</button></form>
        <Msg note={note} />
      </div>
      <div className="card">
        <h2>{t('Routing by category')}</h2>
        <p className="muted small">{t('Items go to the station of their category. Categories without a station go to the default station.')}</p>
        <div className="table-wrap"><table className="list"><tbody>{cats.map((c) => (
          <tr key={c.id}><td>{nameOf(c)}</td><td>
            <select id={`route-${c.id}`} value={c.station_id ?? ''} onChange={(e) => void route(c, e.target.value)}>
              <option value="">{t('Default station')}</option>{stations.map((x) => <option key={x.id} value={x.id}>{nameOf(x)}</option>)}
            </select></td></tr>))}</tbody></table></div>
        <Msg note={routeNote} />
      </div>
      <BranchHub />
      {confirm.element}
    </section>
  )
}

interface HubRow { id: string; name: string; last_seen_at: string | null; version: string | null; is_active: boolean }

/** Creates the token a Branch Hub uses; shows it once with the command to start the hub. */
function BranchHub() {
  const { t } = useT()
  const s = useSession()
  const confirm = useConfirm()
  const branchId = s.branch!.id
  const [hubs, setHubs] = useState<HubRow[]>([])
  const [name, setName] = useState('Counter PC')
  const [token, setToken] = useState<string | null>(null)
  const [copied, setCopied] = useState<boolean | null>(null)
  const [note, setNote] = useState<Note | null>(null)
  const [busy, setBusy] = useState(false)
  const load = useCallback(async () => {
    const { data, error } = await supabase.from('hubs').select('id, name, last_seen_at, version, is_active').eq('branch_id', branchId).order('created_at')
    if (error) setNote(failNote(t, error)); else setHubs((data ?? []) as HubRow[])
  }, [branchId, t])
  useEffect(() => { void load() }, [load])
  const online = (h: HubRow) => h.last_seen_at && Date.now() - Date.parse(h.last_seen_at) < 3 * 60_000

  async function create(e: React.FormEvent) {
    e.preventDefault()
    if (busy) return
    setBusy(true); setNote(null); setCopied(null)
    try { setToken(await rpc<string>('create_hub', { p_branch: branchId, p_name: name.trim() })); await load() }
    catch (x) { setNote(failNote(t, x)) } finally { setBusy(false) }
  }
  async function patch(h: HubRow, values: Partial<HubRow>) {
    setNote(null)
    const r = await supabase.from('hubs').update(values).eq('id', h.id).select('id')
    const bad = refused(r)
    if (bad) setNote(failNote(t, bad))
    await load()
  }
  async function setActive(h: HubRow, on: boolean) {
    // a hub cannot be deleted; switching it off makes its token useless
    if (!on && !(await confirm({ title: t('Switch off the hub {name}?', { name: h.name }), danger: true, confirmLabel: t('Switch off'),
      body: t('Its token stops working: devices in the branch no longer sync through this hub until you switch it on again.') }))) return
    await patch(h, { is_active: on })
  }
  function downloadConfig() {
    const cfg = { SUPABASE_URL: supabaseUrl, SUPABASE_ANON_KEY: import.meta.env.VITE_SUPABASE_ANON_KEY, HUB_TOKEN: token }
    const a = document.createElement('a')
    a.href = URL.createObjectURL(new Blob([JSON.stringify(cfg, null, 2)], { type: 'application/json' }))
    a.download = 'hub.config.json'; a.click(); URL.revokeObjectURL(a.href)
  }
  return (
    <div className="card">
      <h2>{t('Branch hub (works without internet)')}</h2>
      <p className="muted small">{t('Install the hub on one always-on device in this branch (PC, mini-PC or Raspberry Pi). POS devices, kitchen screens and network printers on the same Wi-Fi keep exchanging orders when the internet is down, and the hub syncs everything to the cloud when it returns.')}</p>
      {hubs.length > 0 && <ul className="plain">{hubs.map((h) => (
        <li key={h.id} className="row between wrap">
          <span className="row"><input id={`hub-name-${h.id}`} aria-label={t('Name')} defaultValue={h.name}
            onBlur={(e) => { const v = e.target.value.trim(); if (!v) setNote(badNote(t('Enter the hub name.'))); else if (v !== h.name) void patch(h, { name: v }) }} />
            <span className="muted small">{h.version ? `v${h.version}` : ''}</span></span>
          <span className="row">
            <span className={`pill ${h.is_active && online(h) ? '' : 'warn'}`}>{!h.is_active ? t('Switched off') : online(h) ? t('Online') : h.last_seen_at ? `${t('Last seen')} ${new Date(h.last_seen_at).toLocaleString(dateLocale())}` : t('Not started yet')}</span>
            <button type="button" id={`hub-act-${h.id}`} className={`ghost small ${h.is_active ? 'danger' : ''}`} onClick={() => void setActive(h, !h.is_active)}>{h.is_active ? t('Switch off') : t('Switch on')}</button>
          </span>
        </li>))}</ul>}
      {token ? (
        <div className="amber-note stack">
          <b>{t('Download this file now. The token in it is shown only once.')}</b>
          <button type="button" className="primary" id="hub-config" onClick={downloadConfig}>{t('Download hub.config.json')}</button>
          <span className="small">{t('On the hub device, put the file in hub/data inside the Z Trust folder, then run:')}</span>
          <code className="token">npm --prefix app ci && npm --prefix app run build{'\n'}npm --prefix hub ci{'\n'}cd hub && node src/hub.mjs</code>
          <code className="token" id="hub-token">{token}</code>
          <span className="small">{t('Then open the address it prints on every POS and kitchen tablet, and enter the pairing code it shows once on each device.')}</span>
          <div className="row wrap">
            <button type="button" onClick={async () => setCopied(await copyText(token))}>{t('Copy token')}</button>
            <button type="button" className="ghost" onClick={() => { setToken(null); setCopied(null) }}>{t('I have saved it')}</button>
            {copied != null && <span className="small" role="status">{copied ? t('Copied') : t('Could not copy. Select the text and copy it yourself.')}</span>}
          </div>
        </div>
      ) : (
        <form className="row" onSubmit={create}>
          <input id="hub-name" aria-label={t('Name')} value={name} onChange={(e) => setName(e.target.value)} />
          <button className="primary" disabled={busy}>{t('Create hub token')}</button>
        </form>
      )}
      <Msg note={note} />
      {confirm.element}
    </div>
  )
}

function Business() {
  const { t, lang } = useT()
  const s = useSession()
  const tn = s.tenant!
  const st = tn.settings ?? {}
  const [f, setF] = useState({ name: tn.name, name_ar: tn.name_ar ?? '', tax_number: tn.tax_number ?? '', brand_color: tn.brand_color ?? '#2346D8' })
  const [r, setR] = useState({
    pos_show_images: Boolean(st.pos_show_images), receipt_address: st.receipt_address ?? '', receipt_phones: st.receipt_phones ?? '',
    receipt_cr: st.receipt_cr ?? '', receipt_website: st.receipt_website ?? '', receipt_header: st.receipt_header ?? '',
    receipt_terms: st.receipt_terms ?? '', receipt_footer: st.receipt_footer ?? '',
    logo_show: st.logo_show ?? true, logo_size: st.logo_size ?? 's', receipt_font: st.receipt_font ?? 'plex-mono', receipt_font_size: st.receipt_font_size ?? 'm',
    receipt_langs: printLangs(tn),
  })
  const [logo, setLogo] = useState({ url: tn.logo_url, mono: st.logo_mono_url ?? null as string | null })
  const [logoBusy, setLogoBusy] = useState(false)
  const confirm = useConfirm()
  async function uploadLogo(file: File) {
    setLogoBusy(true); setMsg(null)
    try {
      const { color, mono } = await prepareLogo(file)
      const stamp = Date.now()
      const up = async (name: string, blob: Blob) => {
        const path = `${tn.id}/${name}-${stamp}.png`
        const { error } = await supabase.storage.from('branding').upload(path, blob, { contentType: 'image/png', cacheControl: '31536000' })
        if (error) throw error
        return supabase.storage.from('branding').getPublicUrl(path).data.publicUrl
      }
      const next = { url: await up('logo', color), mono: await up('logo-mono', mono) }
      const { error } = await supabase.from('tenants').update({ logo_url: next.url, settings: { ...st, ...r, logo_mono_url: next.mono } }).eq('id', tn.id)
      if (error) throw error
      setLogo(next); setMsg(okNote(t('Logo saved'))); await s.reload()
    } catch (x) { setMsg(failNote(t, x)) } finally { setLogoBusy(false) }
  }
  async function removeLogo() {
    if (!(await confirm({ title: t('Remove the logo?'), body: t('Receipts and invoices print without a logo until you upload one again.'), confirmLabel: t('Remove'), danger: true }))) return
    setMsg(null)
    const res = await supabase.from('tenants').update({ logo_url: null, settings: { ...st, ...r, logo_mono_url: null } }).eq('id', tn.id).select('id')
    const bad = refused(res)
    if (!bad) { setLogo({ url: null, mono: null }); await s.reload() }
    setMsg(bad ? failNote(t, bad) : okNote(t('Logo removed')))
  }
  const [tax, setTax] = useState({ rate: String(tn.vat_rate), label: st.tax_label ?? 'VAT', incl: tn.prices_include_tax })
  const [taxMsg, setTaxMsg] = useState<{ ok: boolean; text: string } | null>(null)
  async function saveTax() {
    const rate = Number(tax.rate.replace(',', '.'))
    if (!tax.rate.trim() || !Number.isFinite(rate) || rate < 0 || rate > 100) { setTaxMsg({ ok: false, text: t('Enter a tax rate between 0 and 100.') }); return }
    const { error } = await supabase.from('tenants').update({ vat_rate: rate, prices_include_tax: tax.incl, settings: { ...st, ...r, tax_label: tax.label.trim() || 'VAT' } }).eq('id', tn.id)
    setTaxMsg(error ? { ok: false, text: t(friendly(error.message)) } : { ok: true, text: t('Saved') }); if (!error) await s.reload()
  }
  const [svc, setSvc] = useState({ pct: st.service_charge_pct ? String(st.service_charge_pct) : '', on: st.service_charge_on ?? 'tables', tips: Boolean(st.tips_enabled) })
  const [svcMsg, setSvcMsg] = useState<{ ok: boolean; text: string } | null>(null)
  async function saveSvc() {
    const pct = svc.pct.trim() ? Number(svc.pct.replace(',', '.')) : 0
    if (!Number.isFinite(pct) || pct < 0 || pct > 30) { setSvcMsg({ ok: false, text: t('Enter a service charge between 0 and 30 percent.') }); return }
    const res = await supabase.from('tenants').update({ settings: { ...st, ...r, service_charge_pct: pct, service_charge_on: svc.on, tips_enabled: svc.tips } }).eq('id', tn.id).select('id')
    const bad = refused(res)
    setSvcMsg(bad ? { ok: false, text: failNote(t, bad).text } : { ok: true, text: t('Saved') }); if (!bad) await s.reload()
  }
  // one message for the logo and the Save button: they share the receipt card
  const [msg, setMsg] = useState<Note | null>(null)
  const [saving, setSaving] = useState(false)
  async function save() {
    if (saving) return
    const name = f.name.trim()
    if (!name) { setMsg(badNote(t('Enter the business name.'))); return }
    setSaving(true); setMsg(null)
    const res = await supabase.from('tenants').update({ name, name_ar: f.name_ar.trim() || null, tax_number: f.tax_number.trim() || null, brand_color: f.brand_color,
      settings: { ...st, ...r } }).eq('id', tn.id).select('id')
    const bad = refused(res)
    setSaving(false); setMsg(bad ? failNote(t, bad) : okNote(t('Saved'))); if (!bad) await s.reload()
  }
  const preview: ReceiptData = { number: 'B01-INV-000123', doc_type: 'invoice', created_at: new Date().toISOString(), lines: [{ name: 'Spanish Latte', qty: 2, line_total: 3500 }],
    subtotal: 3500, tax_total: 0, total: 3500, discount_total: 0, payments: [{ tender: 'cash', amount: 3500 }] }
  return (
    <section className="stack">
      <div className="card grid2">
        <h2 className="span2">{t('Business')}</h2>
        <label className="field"><span>{t('Business name (English)')}</span><input id="b-name" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></label>
        <label className="field"><span>{t('Business name (Arabic)')}</span><input id="b-name-ar" dir="rtl" value={f.name_ar} onChange={(e) => setF({ ...f, name_ar: e.target.value })} /></label>
        <label className="field"><span>{t('Tax number (optional)')}</span><input id="b-tax" value={f.tax_number} onChange={(e) => setF({ ...f, tax_number: e.target.value })} /></label>
        <label className="field"><span>{t('Brand colour')}</span><input id="b-color" type="color" value={f.brand_color} onChange={(e) => setF({ ...f, brand_color: e.target.value })} /></label>
        <label className="check span2"><input id="b-images" type="checkbox" checked={r.pos_show_images} onChange={(e) => setR({ ...r, pos_show_images: e.target.checked })} />{t('Show product photos on the POS (items without a photo show their initial)')}</label>
        <p className="muted span2">{t('Country')}: {countryName(tn.country_code, lang)} · {currencyName(tn.currency, lang)}</p>
      </div>
      <div className="card grid2" id="tax-card">
        <h2 className="span2">{t('Sales tax')}</h2>
        <label className="field"><span>{t('Tax rate %')}</span><input id="b-tax-rate" inputMode="decimal" value={tax.rate} onChange={(e) => setTax({ ...tax, rate: e.target.value })} /></label>
        <label className="field"><span>{t('What the tax is called')}</span><input id="b-tax-label" value={tax.label} maxLength={20} onChange={(e) => setTax({ ...tax, label: e.target.value })} placeholder="VAT · GST · IVA" /></label>
        <label className="check span2"><input id="b-tax-incl" type="checkbox" checked={tax.incl} onChange={(e) => setTax({ ...tax, incl: e.target.checked })} />{t('Prices already include the tax')}</label>
        <p className="muted small span2">{t('A new rate applies to sales from now on. Items with their own rate keep it.')} {t('Use 0 if you do not charge a sales tax.')}</p>
        <div className="row end span2">{taxMsg && <span className={taxMsg.ok ? 'muted' : 'error'} role="status">{taxMsg.text}</span>}<button className="primary" id="b-tax-save" onClick={() => void saveTax()}>{t('Save tax settings')}</button></div>
      </div>
      <div className="card grid2" id="svc-card">
        <h2 className="span2">{t('Service charge and tips')}</h2>
        <label className="field"><span>{t('Service charge %')}</span><input id="b-svc-pct" inputMode="decimal" placeholder="0" value={svc.pct} onChange={(e) => setSvc({ ...svc, pct: e.target.value })} /></label>
        <label className="field"><span>{t('Added to')}</span>
          <select id="b-svc-on" value={svc.on} onChange={(e) => setSvc({ ...svc, on: e.target.value as 'tables' | 'all' })}>
            <option value="tables">{t('Table and dine-in orders')}</option><option value="all">{t('Every sale')}</option></select></label>
        <p className="muted small span2">{t('The till adds it to the bill as a line of its own, counted on the items after their discounts. Someone allowed to give discounts can take it off a bill; each bill without it is listed in the audit log. Use 0 for no service charge.')}{tn.vat_rate > 0 ? ` ${t('It is taxed like the items.')}` : ''}</p>
        <label className="check span2"><input id="b-tips" type="checkbox" checked={svc.tips} onChange={(e) => setSvc({ ...svc, tips: e.target.checked })} />{t('Record tips for the staff when taking payment')}</label>
        <p className="muted small span2">{t('A tip is not income of the business: it is kept apart as money owed to the staff, shown in the shift report, and handed over from the drawer as "Tips paid to staff".')}</p>
        <div className="row end span2">{svcMsg && <span className={svcMsg.ok ? 'muted' : 'error'} role="status">{svcMsg.text}</span>}<button className="primary" id="b-svc-save" onClick={() => void saveSvc()}>{t('Save')}</button></div>
      </div>
      <div className="receipt-settings">
        <div className="card grid2">
          <h2 className="span2">{t('Receipt and invoice')}</h2>
          <div className="span2 logo-field">
            <div className="logo-box">{logo.url ? <img src={logo.url} alt={t('Shop logo')} /> : <span className="muted small">{t('No logo')}</span>}</div>
            <div className="stack">
              <div className="row wrap">
                <label className={`button ${logoBusy ? 'disabled' : ''}`}>{logoBusy ? t('Please wait…') : logo.url ? t('Replace logo') : t('Upload logo')}
                  <input id="logo-file" type="file" accept="image/*" hidden disabled={logoBusy}
                    onChange={(e) => { const f = e.target.files?.[0]; if (f) void uploadLogo(f); e.target.value = '' }} /></label>
                {logo.url && <button type="button" className="ghost" onClick={() => void removeLogo()}>{t('Remove')}</button>}
              </div>
              <label className="check"><input id="logo-show" type="checkbox" checked={r.logo_show} onChange={(e) => setR({ ...r, logo_show: e.target.checked })} />{t('Print the logo on receipts')}</label>
              <div className="seg" role="group" aria-label={t('Logo size')}>{(['s', 'm', 'l'] as const).map((k) => (
                <button type="button" key={k} className={r.logo_size === k ? 'on' : ''} onClick={() => setR({ ...r, logo_size: k })}>{t({ s: 'Small', m: 'Medium', l: 'Large' }[k])}</button>))}</div>
              <p className="muted small">{t('Any photo or logo file (PNG, JPG, WebP, SVG). A black-and-white copy is made for thermal printers, which cannot print grey.')}</p>
            </div>
          </div>
          <label className="field"><span>{t('Phone numbers')}</span><input id="r-phones" value={r.receipt_phones} onChange={(e) => setR({ ...r, receipt_phones: e.target.value })} placeholder="+965 2222 0000 · WhatsApp 5555 0000" /></label>
          <label className="field"><span>{t('Commercial registration (CR)')}</span><input id="r-cr" value={r.receipt_cr} onChange={(e) => setR({ ...r, receipt_cr: e.target.value })} /></label>
          <label className="field span2"><span>{t('Address')}</span><textarea id="r-address" rows={2} value={r.receipt_address} onChange={(e) => setR({ ...r, receipt_address: e.target.value })} /></label>
          <label className="field"><span>{t('Website / Instagram')}</span><input id="r-web" value={r.receipt_website} onChange={(e) => setR({ ...r, receipt_website: e.target.value })} placeholder="@yourshop" /></label>
          <label className="field"><span>{t('Extra header line')}</span><input id="r-header" value={r.receipt_header} onChange={(e) => setR({ ...r, receipt_header: e.target.value })} placeholder={t('e.g. Open daily 7 am – 1 am')} /></label>
          <label className="field span2"><span>{t('Terms and conditions (printed at the bottom)')}</span><textarea id="r-terms" rows={4} value={r.receipt_terms} onChange={(e) => setR({ ...r, receipt_terms: e.target.value })}
            placeholder={t('e.g. Exchange within 7 days with the receipt. No refund on food items.')} /></label>
          <label className="field"><span>{t('Receipt font')}</span><select id="r-font" value={r.receipt_font} onChange={(e) => setR({ ...r, receipt_font: e.target.value })}>
            {RECEIPT_FONTS.map((f) => <option key={f.key} value={f.key} style={{ fontFamily: f.stack }}>{f.label}</option>)}</select></label>
          <label className="field"><span>{t('Text size')}</span><select id="r-font-size" value={r.receipt_font_size} onChange={(e) => setR({ ...r, receipt_font_size: e.target.value as 's' | 'm' | 'l' })}>
            <option value="s">{t('Small')}</option><option value="m">{t('Medium')}</option><option value="l">{t('Large')}</option></select></label>
          <label className="field"><span>{t('Languages on receipts and printed documents')}</span><select id="r-langs" value={r.receipt_langs} onChange={(e) => setR({ ...r, receipt_langs: e.target.value as PrintLangs })}>
            <option value="ui_en">{t('App language with English')}</option><option value="ui">{t('Same as the app language')}</option><option value="both">{t('English and Arabic')}</option><option value="en">English</option><option value="ar">العربية</option></select></label>
          <label className="field span2"><span>{t('Closing message')}</span><input id="r-footer" value={r.receipt_footer} onChange={(e) => setR({ ...r, receipt_footer: e.target.value })} placeholder="شكراً لزيارتكم · Thank you" /></label>
          <div className="row end span2">{msg && <span className={msg.ok ? 'muted' : 'error'} role="status">{msg.text}</span>}<button className="primary" disabled={saving} onClick={() => void save()}>{t('Save')}</button></div>
        </div>
        <div className="card receipt-live"><h2>{t('Preview')}</h2><div className="receipt-preview"><Receipt data={preview} tenant={{ ...tn, name: f.name, name_ar: f.name_ar || null, tax_number: f.tax_number || null, logo_url: logo.url, settings: { ...st, ...r, logo_mono_url: logo.mono ?? undefined } }} branch={s.branch} /></div></div>
      </div>
      <ModuleSettings />
      {(s.role === 'owner' || s.can('settings.manage')) && <RulesSettings />}
      {(s.role === 'owner' || s.can('settings.manage')) && <ZonesAndChecklists />}
      {confirm.element}
    </section>
  )
}

/** Delivery platforms: orders arrive by webhook (via the platform or an integration partner) or are keyed at the POS. */
function Delivery() {
  const { t } = useT()
  const s = useSession()
  const tn = s.tenant!
  const d = tn.currency_decimals
  const branchId = s.branch!.id
  const confirm = useConfirm()
  const [rows, setRows] = useState<DeliveryChannel[]>([])
  const [f, setF] = useState({ platform: 'keeta', display_name: 'Keeta', commission_pct: '18', store_ref: '' })
  const [token, setToken] = useState<{ id: string; token: string } | null>(null)
  const [copied, setCopied] = useState<boolean | null>(null)
  const [settle, setSettle] = useState<DeliveryChannel | null>(null)
  const [renaming, setRenaming] = useState<DeliveryChannel | null>(null)
  const [note, setNote] = useState<Note | null>(null)
  const [busy, setBusy] = useState(false)
  const load = useCallback(async () => {
    const { data, error } = await supabase.from('delivery_channels').select('*').eq('branch_id', branchId).order('display_name')
    if (error) setNote(failNote(t, error)); else setRows((data ?? []) as DeliveryChannel[])
  }, [branchId, t])
  useEffect(() => { void load() }, [load])
  /** a commission between 0 and 100, or NaN */
  const pct = (raw: string) => { const v = Number(raw.trim().replace(',', '.')); return raw.trim() !== '' && Number.isFinite(v) && v >= 0 && v <= 100 ? v : NaN }

  async function add(e: React.FormEvent) {
    e.preventDefault()
    if (busy) return
    const name = f.display_name.trim(), com = pct(f.commission_pct.trim() || '0')
    if (!name) { setNote(badNote(t('Enter the platform name.'))); return }
    if (Number.isNaN(com)) { setNote(badNote(t('Enter a commission between 0 and 100.'))); return }
    setBusy(true); setNote(null)
    const r = await supabase.from('delivery_channels').insert({ tenant_id: tn.id, branch_id: branchId, platform: f.platform, display_name: name,
      commission_pct: com, store_ref: f.store_ref.trim() || null })
    setBusy(false)
    if (r.error) { setNote(failNote(t, r.error, { duplicate: t('This platform is already added for this branch.') })); return }
    await load()
  }
  const upd = async (c: DeliveryChannel, patch: Partial<DeliveryChannel>) => {
    setNote(null)
    const r = await supabase.from('delivery_channels').update(patch).eq('id', c.id).select('id')
    const bad = refused(r)
    if (bad) setNote(failNote(t, bad))
    await load()
  }
  const saveCommission = (c: DeliveryChannel, raw: string) => {
    const v = pct(raw)
    if (Number.isNaN(v)) { setNote(badNote(t('Enter a commission between 0 and 100.'))); return }
    if (v !== Number(c.commission_pct)) void upd(c, { commission_pct: v })
  }
  const savePrep = (c: DeliveryChannel, raw: string) => {
    const v = Number(raw.trim())
    if (!Number.isInteger(v) || v < 1 || v > 240) { setNote(badNote(t('Enter the minutes as a whole number from 1 to 240.'))); return }
    if (v !== c.prep_minutes) void upd(c, { prep_minutes: v })
  }
  async function rotate(c: DeliveryChannel) {
    // the first token connects; a new one cuts off whoever uses the old one
    if (c.webhook_token_hash && !(await confirm({ title: t('Create a new token for {name}?', { name: c.display_name }), danger: true,
      body: t('The current token stops working at once. Orders arrive again when the platform has the new one.') }))) return
    setNote(null); setCopied(null)
    try { setToken({ id: c.id, token: await rpc<string>('rotate_channel_token', { p_channel: c.id }) }); await load() }
    catch (x) { setNote(failNote(t, x)) }
  }
  async function remove(c: DeliveryChannel) {
    if (!(await confirm({ title: t('Delete {name}?', { name: c.display_name }), danger: true, confirmLabel: t('Yes, delete'),
      body: t('Its webhook token stops working. A platform that already has orders cannot be deleted, only switched off.') }))) return
    setNote(null)
    const r = await supabase.from('delivery_channels').delete().eq('id', c.id).select('id')
    const bad = refused(r)
    if (bad) setNote(failNote(t, bad, { inUse: t('This platform already has orders or payouts, so it cannot be deleted. Switch it off instead.') }))
    else { if (token?.id === c.id) setToken(null); setNote(okNote(t('Platform deleted'))) }
    await load()
  }
  const endpoint = `${supabaseUrl}/functions/v1/delivery-webhook`
  return (
    <section className="stack">
      <div className="card">
        <h2>{t('Delivery platforms')}</h2>
        <ServiceOff fn="delivery-webhook" text={t('Orders from delivery platforms do not arrive by themselves yet. Until this is switched on, enter them at the till with the platform as the channel.')} />
        <p className="muted small">{t('Each platform gets its own receivable: orders post to it, and the platform payout clears it with the commission booked as an expense. Orders can arrive automatically by webhook or be keyed at the POS with the platform as the payment method.')}</p>
        {rows.length > 0 && (
          <div className="table-wrap"><table className="list">
            <thead><tr><th>{t('Platform')}</th><th>{t('Store ID on platform')}</th><th className="num">{t('Commission %')}</th><th className="num">{t('Prep minutes')}</th><th>{t('Webhook')}</th><th>{t('Active')}</th><th /></tr></thead>
            <tbody>{rows.map((c) => (
              <tr key={c.id}><td><span className={`plat plat-${c.platform}`}>{c.display_name}</span></td>
                <td><input id={`dc-ref-${c.id}`} className="ip-in" defaultValue={c.store_ref ?? ''} onBlur={(e) => { const v = e.target.value.trim(); if (v !== (c.store_ref ?? '')) void upd(c, { store_ref: v || null }) }} /></td>
                <td className="num"><input id={`dc-com-${c.id}`} className="lim" inputMode="decimal" defaultValue={c.commission_pct} onBlur={(e) => saveCommission(c, e.target.value)} /></td>
                <td className="num"><input id={`dc-prep-${c.id}`} className="lim" inputMode="numeric" defaultValue={c.prep_minutes} onBlur={(e) => savePrep(c, e.target.value)} /></td>
                <td>{c.webhook_token_hash ? <span className="pill">{t('Connected')}</span> : <span className="pill warn">{t('Manual entry')}</span>}
                  <button className="ghost small" onClick={() => void rotate(c)}>{c.webhook_token_hash ? t('New token') : t('Connect webhook')}</button></td>
                <td><input id={`dc-act-${c.id}`} type="checkbox" checked={c.is_active} onChange={(e) => void upd(c, { is_active: e.target.checked })} /></td>
                <td><div className="row end nowrap">
                  {s.can('payments.receive') && <button className="small" onClick={() => setSettle(c)}>{t('Record payout')}</button>}
                  <button id={`dc-edit-${c.id}`} className="ghost small" aria-label={t('Rename')} onClick={() => { setNote(null); setRenaming(c) }}><Pencil size={14} /></button>
                  <button id={`dc-del-${c.id}`} className="ghost small danger" aria-label={t('Delete')} onClick={() => void remove(c)}><Trash2 size={14} /></button>
                </div></td></tr>))}</tbody>
          </table></div>)}
        {token && (
          <div className="amber-note stack">
            <b>{t('Copy this token now. It is shown only once.')}</b>
            <span className="small">{t('Webhook URL')}</span><code className="token">{endpoint}?platform={rows.find((x) => x.id === token.id)?.platform}</code>
            <span className="small">{t('Header')}: <code>x-channel-token</code></span><code className="token">{token.token}</code>
            <span className="small">{t('Give both to the platform (or your integration partner). New orders then appear on the POS sales list and the kitchen screen automatically.')}</span>
            <div className="row wrap">
              <button type="button" onClick={async () => setCopied(await copyText(token.token))}>{t('Copy token')}</button>
              <button type="button" className="ghost" onClick={() => { setToken(null); setCopied(null) }}>{t('I have saved it')}</button>
              {copied != null && <span className="small" role="status">{copied ? t('Copied') : t('Could not copy. Select the text and copy it yourself.')}</span>}
            </div>
          </div>)}
        <form className="row wrap" onSubmit={add}>
          <select id="dc-platform" aria-label={t('Platform')} value={f.platform} onChange={(e) => { const p = PLATFORMS.find((x) => x.id === e.target.value)!; setF({ ...f, platform: p.id, display_name: p.name }) }}>
            {PLATFORMS.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>
          <input id="dc-name" aria-label={t('Name')} value={f.display_name} onChange={(e) => setF({ ...f, display_name: e.target.value })} />
          <input id="dc-commission" className="lim" inputMode="decimal" value={f.commission_pct} onChange={(e) => setF({ ...f, commission_pct: e.target.value })} aria-label={t('Commission %')} />
          <button className="primary" disabled={busy}>{t('Add platform')}</button>
        </form>
        <Msg note={note} />
      </div>
      {settle && <SettleForm channel={settle} decimals={d} onClose={() => setSettle(null)} />}
      {renaming && <RenameChannel channel={renaming} onClose={() => setRenaming(null)} onSaved={async () => { setRenaming(null); await load() }} />}
      {confirm.element}
    </section>
  )
}

const PLATFORMS = [
  { id: 'keeta', name: 'Keeta' }, { id: 'talabat', name: 'Talabat' }, { id: 'jahez', name: 'Jahez' }, { id: 'hungerstation', name: 'HungerStation' },
  { id: 'deliveroo', name: 'Deliveroo' }, { id: 'careem', name: 'Careem' }, { id: 'noon_food', name: 'Noon Food' }, { id: 'mrsool', name: 'Mrsool' },
  { id: 'toyou', name: 'ToYou' }, { id: 'other', name: 'Other' },
]

/** The name of a platform as it shows on the POS and in reports. */
function RenameChannel({ channel, onClose, onSaved }: { channel: DeliveryChannel; onClose: () => void; onSaved: () => void }) {
  const { t } = useT()
  const [name, setName] = useState(channel.display_name)
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<Note | null>(null)
  async function save(e: React.FormEvent) {
    e.preventDefault()
    const v = name.trim()
    if (!v || busy) return
    setBusy(true); setNote(null)
    const r = await supabase.from('delivery_channels').update({ display_name: v }).eq('id', channel.id).select('id')
    const bad = refused(r)
    if (bad) { setBusy(false); setNote(failNote(t, bad)); return }
    onSaved()
  }
  return (
    <Modal title={t('Rename {name}', { name: channel.display_name })} onClose={onClose}>
      <form className="stack" onSubmit={save}>
        <label className="field"><span>{t('Name')}</span><input id="dce-name" required value={name} onChange={(e) => setName(e.target.value)} /></label>
        <Msg note={note} />
        <div className="row end"><button type="button" className="ghost" onClick={onClose}>{t('Cancel')}</button><button id="dce-save" className="primary" disabled={busy || !name.trim()}>{t('Save')}</button></div>
      </form>
    </Modal>
  )
}

function SettleForm({ channel, decimals, onClose }: { channel: DeliveryChannel; decimals: number; onClose: () => void }) {
  const { t } = useT()
  const [f, setF] = useState({ gross: '', commission: '', reference: '' })
  const [note, setNote] = useState<Note | null>(null)
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState(false)
  const g = toMinor(f.gross || '0', decimals)
  const usual = Number.isFinite(g) ? Math.round(g * Number(channel.commission_pct) / 100) : 0
  const c = f.commission.trim() ? toMinor(f.commission, decimals) : usual
  const valid = Number.isFinite(g) && g > 0 && Number.isFinite(c) && c >= 0
  async function save(e: React.FormEvent) {
    e.preventDefault()
    if (busy) return
    if (!valid) { setNote(badNote(t('Enter a valid amount'))); return }
    if (c > g) { setNote(badNote(t('Commission and fees cannot be more than the gross sales.'))); return }
    setBusy(true); setNote(null)
    try { await rpc('record_platform_settlement', { p: { channel_id: channel.id, gross: g, commission: c, reference: f.reference.trim() } }); setDone(true) }
    catch (x) { const p = parseError(x); setNote(p.kind === 'message' ? failNote(t, /check the amounts/.test(p.message) ? 'Enter a valid amount' : x) : badNote(t('You are not allowed to record payouts.'))) }
    finally { setBusy(false) }
  }
  return (
    <Modal title={`${t('Record payout')} · ${channel.display_name}`} onClose={onClose}>
      {done ? <div className="stack"><p className="success">{t('Payout recorded: bank, commission and platform receivable posted to the ledger.')}</p><button className="primary" onClick={onClose}>{t('Close')}</button></div> : (
        <form className="stack" onSubmit={save}>
          <label className="field"><span>{t('Gross sales in the statement')}</span><input id="st-gross" inputMode="decimal" required value={f.gross} onChange={(e) => setF({ ...f, gross: e.target.value })} /></label>
          <label className="field"><span>{t('Commission and fees')} ({channel.commission_pct}% = {num(usual, decimals)})</span>
            <input id="st-comm" inputMode="decimal" value={f.commission} placeholder={num(usual, decimals)} onChange={(e) => setF({ ...f, commission: e.target.value })} /></label>
          <p className="muted">{t('Net to bank')}: <b>{valid ? num(g - c, decimals) : '—'}</b></p>
          <label className="field"><span>{t('Statement / transfer reference')}</span><input id="st-ref" value={f.reference} onChange={(e) => setF({ ...f, reference: e.target.value })} /></label>
          <Msg note={note} />
          <div className="row end"><button type="button" className="ghost" onClick={onClose}>{t('Cancel')}</button><button className="primary" disabled={busy || !f.gross.trim()}>{t('Save')}</button></div>
        </form>)}
    </Modal>
  )
}

function Device() {
  const { t } = useT()
  const s = useSession()
  const [pin, setPin] = useState('')
  const [note, setNote] = useState<Note | null>(null)
  const [busy, setBusy] = useState(false)
  const [paper, setPaper] = useState(() => { try { return localStorage.getItem('zt.paper') || '80' } catch { return '80' } })
  async function savePin(e: React.FormEvent) {
    e.preventDefault()
    if (busy || pin.length < 4) return
    setBusy(true); setNote(null)
    try { await rpc('set_my_pin', { p_tenant: s.tenant!.id, p_pin: pin }); setNote(okNote(t('PIN updated'))); setPin('') }
    catch (x) { setNote(failNote(t, x)) } finally { setBusy(false) }
  }
  return (
    <section className="card grid2">
      <form className="stack" onSubmit={savePin}>
        <label className="field"><span>{t('My approval PIN (4–6 digits)')}</span><input id="my-pin" type="password" inputMode="numeric" autoComplete="off" maxLength={6} value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))} /></label>
        <button className="primary" disabled={pin.length < 4 || busy}>{t('Save PIN')}</button>
        <Msg note={note} />
      </form>
      <HubPairing />
      <DevicePrinter />
      <label className="field"><span>{t('Receipt paper width')}</span>
        <select id="paper" value={paper} onChange={(e) => { setPaper(e.target.value); try { localStorage.setItem('zt.paper', e.target.value) } catch { /* ignore */ } }}>
          <option value="80">80 mm</option><option value="58">58 mm</option><option value="a4">A4</option></select></label>
    </section>
  )
}


function HubPairing() {
  const { t } = useT()
  const hub = useHub()
  const cur = hubSettings()
  const confirm = useConfirm()
  const [url, setUrl] = useState(cur.url ?? '')
  const [code, setCode] = useState(cur.code ?? '')
  const [note, setNote] = useState<Note | null>(null)
  useEffect(() => { if (!url) void detectHub().then((u) => { if (u) setUrl(u) }) }, [url])
  function connect(e: React.FormEvent) {
    e.preventDefault(); setNote(null)
    const u = url.trim().replace(/\/+$/, ''), c = code.trim()
    let ok = false
    try { ok = /^https?:$/.test(new URL(u).protocol) } catch { /* not an address */ }
    if (!ok) { setNote(badNote(t('Enter the hub address as it is printed by the hub, for example http://192.168.1.20:8787.'))); return }
    if (c.length < 4) { setNote(badNote(t('Enter the pairing code shown by the hub.'))); return }
    try { configureHub(u, c) } catch { setNote(badNote(t('Enter the hub address as it is printed by the hub, for example http://192.168.1.20:8787.'))) }
  }
  async function stop() {
    if (cur.url && !(await confirm({ title: t('Stop using the hub on this device?'), confirmLabel: t('Stop using hub'), danger: true,
      body: t('This device will need the internet to send orders to the kitchen. You can connect again with the address and the pairing code.') }))) return
    setNote(null); setUrl(''); setCode(''); configureHub(null, null)
  }
  return (
    <form className="stack span2 card" onSubmit={connect}>
      <h2>{t('Branch hub on this device')}</h2>
      <div className="grid2">
        <label className="field"><span>{t('Hub address')}</span><input id="hub-url" placeholder="http://192.168.1.20:8787" value={url} onChange={(e) => setUrl(e.target.value)} /></label>
        <label className="field"><span>{t('Pairing code')}</span><input id="hub-code" inputMode="numeric" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} /></label>
      </div>
      <Msg note={note} />
      <div className="row between wrap">
        <span className={`hub-badge ${hub.status}`}>{hub.status === 'connected' ? t('Connected to the hub') : hub.status === 'error' ? t(hub.error === 'insecure' ? 'Open the hub address on this device' : hub.error === 'pairing_blocked' ? 'Too many wrong pairing codes. Wait 5 minutes.' : 'Wrong or missing pairing code') : hub.status === 'connecting' ? t('Connecting…') : t('Not using a hub')}</span>
        <div className="row"><button type="button" className="ghost" onClick={() => void stop()}>{t('Stop using hub')}</button><button className="primary">{t('Connect')}</button></div>
      </div>
      {confirm.element}
    </form>
  )
}
