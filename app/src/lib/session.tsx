import type { Session } from '@supabase/supabase-js'
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { tx } from './i18n'
import { supabase, linkType } from './supabase'
import { setShopTz } from './tz'
import type { Branch, Membership, Role, RolePkg, Tenant } from './types'

interface SessionCtx {
  session: Session | null
  loading: boolean
  memberships: Membership[]
  tenant: Tenant | null
  member: Membership | null
  role: Role | null
  branches: Branch[]
  branch: Branch | null
  perms: Record<string, number | null>
  roles: RolePkg[]
  roleName: (key: string | null | undefined, lang: string) => string
  can: (perm: string) => boolean
  /** module switched on for this business (Settings → Business type & modules) */
  has: (feature: string) => boolean
  limit: (perm: string) => number | null
  /** the package a module or permission starts at when the current package does not include it; null when it is available */
  needsPlan: (kind: 'feature' | 'perm', key: string) => string | null
  selectTenant: (id: string) => void
  selectBranch: (id: string) => void
  reload: () => Promise<void>
  signOut: () => Promise<void>
  /** opened from a reset or invitation link: a password is set before anything else */
  settingPassword: boolean
  passwordSet: () => void
}

/** Which package each module and permission starts at; mirrors what the database enforces. */
interface Gates { plans: Record<string, number>; feature: Record<string, string>; perm: Record<string, string> }
const EMPTY_GATES: Gates = { plans: {}, feature: {}, perm: {} }

const Ctx = createContext<SessionCtx | null>(null)
const store = {
  get: (k: string) => { try { return localStorage.getItem(k) } catch { return null } },
  set: (k: string, v: string) => { try { localStorage.setItem(k, v) } catch { /* ignore */ } },
}

export function SessionProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null)
  const [loading, setLoading] = useState(true)
  const [memberships, setMemberships] = useState<Membership[]>([])
  const [tenantId, setTenantId] = useState<string | null>(store.get('zt.tenant'))
  const [branches, setBranches] = useState<Branch[]>([])
  const [branchId, setBranchId] = useState<string | null>(store.get('zt.branch'))
  const [perms, setPerms] = useState<Record<string, number | null>>({})
  const [roles, setRoles] = useState<RolePkg[]>([])
  const [gates, setGates] = useState<Gates>(EMPTY_GATES)
  const [settingPassword, setSettingPassword] = useState(linkType === 'recovery' || linkType === 'invite')
  const loadedOnce = useRef(false)

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => { setSession(data.session); if (!data.session) setLoading(false) })
    const { data } = supabase.auth.onAuthStateChange((e, s) => { setSession(s); if (e === 'PASSWORD_RECOVERY') setSettingPassword(true) })
    return () => data.subscription.unsubscribe()
  }, [])

  const load = useCallback(async () => {
    if (!session) { setMemberships([]); return }
    // only the first load shows the splash; later reloads refresh in place so open screens keep their state
    if (!loadedOnce.current) setLoading(true)
    const { data: ms, error: msErr } = await supabase.from('memberships').select('*, tenants(*)').eq('user_id', session.user.id).eq('is_active', true)
    // internet down while the shop Wi-Fi is up: keep working from the last known context
    if (msErr) {
      try {
        const c = JSON.parse(localStorage.getItem(`zt.ctx.${session.user.id}`) ?? 'null')
        if (c) { setMemberships(c.memberships); setTenantId(c.tenantId); setBranches(c.branches); setBranchId((cur) => cur ?? c.branches[0]?.id ?? null); setPerms(c.perms); setRoles(c.roles); if (c.gates) setGates(c.gates) }
      } catch { /* no cache */ }
      loadedOnce.current = true; setLoading(false); return
    }
    const list = (ms ?? []) as Membership[]
    setMemberships(list)
    const tid = list.find((m) => m.tenant_id === tenantId)?.tenant_id ?? list[0]?.tenant_id ?? null
    setTenantId(tid)
    if (tid) {
      store.set('zt.tenant', tid)
      const me = list.find((m) => m.tenant_id === tid)!
      const [{ data: br }, { data: rp }, { data: rl }] = await Promise.all([
        supabase.from('branches').select('*').eq('tenant_id', tid).eq('is_active', true).order('code'),
        supabase.from('role_permissions').select('permission, limit_value').eq('tenant_id', tid).eq('role', me.role),
        supabase.from('roles').select('*').eq('tenant_id', tid).order('sort'),
      ])
      // package gates; an older database without these columns simply gates nothing
      const [pl, fm, pc] = await Promise.all([
        supabase.from('plans').select('code, sort'),
        supabase.from('feature_modules').select('key, min_plan'),
        supabase.from('permission_catalog').select('key, min_plan'),
      ])
      const g: Gates = {
        plans: Object.fromEntries(((pl.data ?? []) as { code: string; sort: number }[]).map((x) => [x.code, x.sort])),
        feature: Object.fromEntries(((fm.error ? [] : fm.data ?? []) as { key: string; min_plan: string }[]).map((x) => [x.key, x.min_plan])),
        perm: Object.fromEntries(((pc.error ? [] : pc.data ?? []) as { key: string; min_plan: string }[]).map((x) => [x.key, x.min_plan])),
      }
      setGates(g)
      setRoles((rl ?? []) as RolePkg[])
      const bl = (br ?? []) as Branch[]
      setBranches(bl)
      setBranchId((cur) => (bl.some((b) => b.id === cur) ? cur : bl[0]?.id ?? null))
      const p: Record<string, number | null> = {}
      for (const r of rp ?? []) p[r.permission as string] = r.limit_value as number | null
      setPerms(p)
      try { localStorage.setItem(`zt.ctx.${session.user.id}`, JSON.stringify({ memberships: list, tenantId: tid, branches: bl, perms: p, roles: rl ?? [], gates: g })) } catch { /* ignore */ }
    }
    loadedOnce.current = true
    setLoading(false)
  }, [session, tenantId])

  useEffect(() => { void load() }, [load])
  useEffect(() => { if (branchId) store.set('zt.branch', branchId) }, [branchId])

  const member = memberships.find((m) => m.tenant_id === tenantId) ?? null
  const role = member?.role ?? null
  const curBranch = branches.find((b) => b.id === branchId) ?? null
  setShopTz(curBranch?.timezone)
  // an ended trial, and a paid period that lapsed more than a week ago, are held to the free package (as the database does)
  const tnPlan = member?.tenants?.plan ?? 'trial'
  const renews = member?.tenants?.plan_renews_at
  const lapsed = tnPlan !== 'free' && tnPlan !== 'trial' && renews != null && new Date(renews).getTime() < Date.now() - 7 * 86_400_000
  const rank = tnPlan === 'trial' ? (new Date(member?.tenants?.trial_ends_at ?? 0).getTime() > Date.now() ? 99 : 1) : lapsed ? 1 : gates.plans[tnPlan] ?? 99
  const needs = (kind: 'feature' | 'perm', key: string): string | null => {
    const min = gates[kind][key]
    return min && (gates.plans[min] ?? 0) > rank ? min : null
  }
  const value = useMemo<SessionCtx>(() => ({
    session, loading, memberships,
    tenant: member?.tenants ?? null, member, role,
    branches, branch: curBranch,
    perms, roles,
    roleName: (key, lang) => { const r = roles.find((x) => x.key === key); return r ? (lang === 'ar' ? r.name_ar : tx(r.name_en)) : key ?? '' },
    can: (p) => (role === 'owner' || p in perms) && !needs('perm', p),
    has: (f) => Boolean(member?.tenants?.features?.[f]) && !needs('feature', f),
    needsPlan: needs,
    limit: (p) => (role === 'owner' ? null : perms[p] ?? null),
    selectTenant: (id) => { store.set('zt.tenant', id); setTenantId(id) },
    selectBranch: (id) => setBranchId(id),
    reload: load,
    settingPassword, passwordSet: () => setSettingPassword(false),
    signOut: async () => { await supabase.auth.signOut(); setMemberships([]) },
  }), [session, loading, memberships, member, role, branches, branchId, perms, roles, load, gates, rank, settingPassword])   // eslint-disable-line react-hooks/exhaustive-deps

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>
}

export function useSession() {
  const c = useContext(Ctx)
  if (!c) throw new Error('SessionProvider missing')
  return c
}
