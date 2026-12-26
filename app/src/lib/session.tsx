import type { Session } from '@supabase/supabase-js'
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { tx } from './i18n'
import { isCloudUp, useOnline } from './net'
import { setServerMoney } from './serverText'
import { forgetSession, linkType, savedSession, secondStepPending, secondStepState, supabase } from './supabase'
import { setShopTz } from './tz'
import type { Branch, Membership, Role, RolePkg, Tenant } from './types'

interface SessionCtx {
  session: Session | null
  loading: boolean
  /** signed in, but nothing is saved on this device yet and the cloud cannot be reached */
  unavailable: boolean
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
  /** signed in with the password, the code from the authenticator app still to come */
  secondStep: boolean
  passwordSet: () => void
}

/** Which package each module and permission starts at; mirrors what the database enforces. */
interface Gates { plans: Record<string, number>; feature: Record<string, string>; perm: Record<string, string> }
const EMPTY_GATES: Gates = { plans: {}, feature: {}, perm: {} }

const Ctx = createContext<SessionCtx | null>(null)
const store = {
  get: (k: string) => { try { return localStorage.getItem(k) } catch { return null } },
  remove: (k: string) => { try { localStorage.removeItem(k) } catch { /* ignore */ } },
  set: (k: string, v: string) => { try { localStorage.setItem(k, v) } catch { /* ignore */ } },
}

interface Saved { memberships: Membership[]; tenantId: string; branches: Branch[]; perms: Record<string, number | null>; roles: RolePkg[]; gates?: Gates }
const ctxKey = (user: string) => `zt.ctx.${user}`
const loadSaved = (user: string): Saved | null => { try { return JSON.parse(store.get(ctxKey(user)) ?? 'null') } catch { return null } }

export function SessionProvider({ children }: { children: ReactNode }) {
  const online = useOnline()
  // the server's answer comes first; what this device remembers opens the app when the server is slow or out of reach
  const [session, setSession] = useState<Session | null>(() => { const x = savedSession(); return x && loadSaved(x.user.id) ? x : null })
  const [loading, setLoading] = useState(true)
  const [unavailable, setUnavailable] = useState(false)
  const [memberships, setMemberships] = useState<Membership[]>([])
  const [tenantId, setTenantId] = useState<string | null>(store.get('zt.tenant'))
  const [branches, setBranches] = useState<Branch[]>([])
  const [branchId, setBranchId] = useState<string | null>(store.get('zt.branch'))
  const [perms, setPerms] = useState<Record<string, number | null>>({})
  const [roles, setRoles] = useState<RolePkg[]>([])
  const [gates, setGates] = useState<Gates>(EMPTY_GATES)
  const [settingPassword, setSettingPassword] = useState(linkType === 'recovery' || linkType === 'invite')
  const [secondStep, setSecondStep] = useState(false)
  const loadedOnce = useRef(false)

  useEffect(() => {
    const { data } = supabase.auth.onAuthStateChange((e, s) => {
      // no internet + expired token = "no session" from the library, but the person has not signed out
      const next = s ?? (e === 'SIGNED_OUT' ? null : savedSession())
      setSession(next); if (!next) setLoading(false)
      if (e === 'PASSWORD_RECOVERY') setSettingPassword(true)
    })
    return () => data.subscription.unsubscribe()
  }, [])

  const load = useCallback(async () => {
    if (!session) { setMemberships([]); setSecondStep(false); return }
    // two-step sign-in: with the password alone the database answers as if the person belonged nowhere,
    // so nothing is loaded (and nothing remembered on this device is thrown away) until the second step is done
    // (remembered on the device, so going offline between the password and the code does not open what is saved here)
    if (!isCloudUp() && store.get('zt.step2') === session.user.id) { setSecondStep(true); setLoading(false); return }
    const aal = isCloudUp() ? await supabase.auth.mfa.getAuthenticatorAssuranceLevel().catch(() => null) : null
    // the session kept on this device can be behind (a manager switched two-step sign-in off for this person): the server decides
    if (aal?.data && aal.data.nextLevel === 'aal2' && aal.data.currentLevel !== 'aal2' && (await secondStepState()) !== false) {
      store.set('zt.step2', session.user.id); setSecondStep(true); setLoading(false); return
    }
    if (aal?.data) store.remove('zt.step2')
    setSecondStep(false)
    // only the first load shows the splash; later reloads refresh in place so open screens keep their state
    const useSaved = () => {
      if (loadedOnce.current) return true
      const c = loadSaved(session.user.id)
      if (!c) return false
      setMemberships(c.memberships); setTenantId(c.tenantId); setBranches(c.branches); setPerms(c.perms); setRoles(c.roles); if (c.gates) setGates(c.gates)
      setBranchId((cur) => (c.branches.some((b) => b.id === cur) ? cur : c.branches[0]?.id ?? null))
      loadedOnce.current = true; setLoading(false); setUnavailable(false)
      return true
    }
    const fromDevice = () => { if (!useSaved()) { setUnavailable(true); setLoading(false) } }
    if (!loadedOnce.current) setLoading(true)
    if (!isCloudUp()) { fromDevice(); return }
    const slow = window.setTimeout(useSaved, 2500)
    const { data: ms, error: msErr } = await supabase.from('memberships').select('tenant_id,user_id,role,display_name,branch_ids,is_active, tenants(*)').eq('user_id', session.user.id).eq('is_active', true)
    // internet down while the shop Wi-Fi is up: keep working from the last known context
    if (msErr) { clearTimeout(slow); fromDevice(); return }
    setUnavailable(false)
    const list = (ms ?? []) as unknown as Membership[]
    // "belongs nowhere" can also mean two-step sign-in was switched on from another device while this one stayed signed in
    // with the password alone: ask the server before forgetting what this device remembers
    if (!list.length && await secondStepPending()) { clearTimeout(slow); store.set('zt.step2', session.user.id); setSecondStep(true); setLoading(false); return }
    setMemberships(list)
    const tid = list.find((m) => m.tenant_id === tenantId)?.tenant_id ?? list[0]?.tenant_id ?? null
    setTenantId(tid)
    if (!tid) store.remove(ctxKey(session.user.id)) // no longer on any team: nothing to open offline
    if (tid) {
      store.set('zt.tenant', tid)
      const me = list.find((m) => m.tenant_id === tid)!
      const [{ data: br, error: e1 }, { data: rp, error: e2 }, { data: rl, error: e3 }] = await Promise.all([
        supabase.from('branches').select('*').eq('tenant_id', tid).eq('is_active', true).order('code'),
        supabase.from('role_permissions').select('permission, limit_value').eq('tenant_id', tid).eq('role', me.role),
        supabase.from('roles').select('*').eq('tenant_id', tid).order('sort'),
      ])
      // the connection dropped half way: keep what we had rather than saving a business without branches or permissions
      if (e1 || e2 || e3) { clearTimeout(slow); fromDevice(); return }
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
      store.set(ctxKey(session.user.id), JSON.stringify({ memberships: list, tenantId: tid, branches: bl, perms: p, roles: rl ?? [], gates: g } satisfies Saved))
    }
    clearTimeout(slow)
    loadedOnce.current = true
    setLoading(false)
  }, [session, tenantId])

  useEffect(() => { void load() }, [load, online])
  // a refusal while working turned out to be the second step waiting (see parseError)
  useEffect(() => {
    const on = () => { if (session) { store.set('zt.step2', session.user.id); setSecondStep(true) } }
    window.addEventListener('zt:second-step', on)
    return () => window.removeEventListener('zt:second-step', on)
  }, [session])
  useEffect(() => { if (branchId) store.set('zt.branch', branchId) }, [branchId])

  const member = memberships.find((m) => m.tenant_id === tenantId) ?? null
  setServerMoney(member?.tenants ?? null)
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
    session, loading, unavailable, memberships,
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
    settingPassword, passwordSet: () => setSettingPassword(false), secondStep,
    signOut: async () => {
      // This device only. Without internet the library keeps trying to renew the old sign-in and would later overwrite
      // or remove the next person's, so then the saved session is removed directly and the app starts clean.
      const done = isCloudUp() && await Promise.race([supabase.auth.signOut({ scope: 'local' }).then(() => true), new Promise((r) => setTimeout(() => r(false), 5000))])
      if (!done) { forgetSession(); location.reload(); return }
      loadedOnce.current = false; setSession(null); setMemberships([])
    },
  }), [session, loading, unavailable, memberships, member, role, branches, branchId, perms, roles, load, gates, rank, settingPassword, secondStep])   // eslint-disable-line react-hooks/exhaustive-deps

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>
}

export function useSession() {
  const c = useContext(Ctx)
  if (!c) throw new Error('SessionProvider missing')
  return c
}
