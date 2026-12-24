import type { Session } from '@supabase/supabase-js'
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { isCloudUp, useOnline } from './net'
import { forgetSession, savedSession, supabase } from './supabase'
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
  limit: (perm: string) => number | null
  selectTenant: (id: string) => void
  selectBranch: (id: string) => void
  reload: () => Promise<void>
  signOut: () => Promise<void>
}

const Ctx = createContext<SessionCtx | null>(null)
const store = {
  get: (k: string) => { try { return localStorage.getItem(k) } catch { return null } },
  remove: (k: string) => { try { localStorage.removeItem(k) } catch { /* ignore */ } },
  set: (k: string, v: string) => { try { localStorage.setItem(k, v) } catch { /* ignore */ } },
}

interface Saved { memberships: Membership[]; tenantId: string; branches: Branch[]; perms: Record<string, number | null>; roles: RolePkg[] }
const ctxKey = (user: string) => `zt.ctx.${user}`
const loadSaved = (user: string): Saved | null => { try { return JSON.parse(store.get(ctxKey(user)) ?? 'null') } catch { return null } }

export function SessionProvider({ children }: { children: ReactNode }) {
  const online = useOnline()
  // open straight away from what this device knows; the server's answer replaces it when it arrives
  const [session, setSession] = useState<Session | null>(() => { const x = savedSession(); return x && loadSaved(x.user.id) ? x : null })
  const [loading, setLoading] = useState(true)
  const [unavailable, setUnavailable] = useState(false)
  const [memberships, setMemberships] = useState<Membership[]>([])
  const [tenantId, setTenantId] = useState<string | null>(store.get('zt.tenant'))
  const [branches, setBranches] = useState<Branch[]>([])
  const [branchId, setBranchId] = useState<string | null>(store.get('zt.branch'))
  const [perms, setPerms] = useState<Record<string, number | null>>({})
  const [roles, setRoles] = useState<RolePkg[]>([])
  const loadedOnce = useRef(false)

  useEffect(() => {
    const { data } = supabase.auth.onAuthStateChange((e, s) => {
      // no internet + expired token = "no session" from the library, but the person has not signed out
      const next = s ?? (e === 'SIGNED_OUT' ? null : savedSession())
      setSession(next); if (!next) setLoading(false)
    })
    return () => data.subscription.unsubscribe()
  }, [])

  const load = useCallback(async () => {
    if (!session) { setMemberships([]); return }
    // only the first load shows the splash; later reloads refresh in place so open screens keep their state
    const useSaved = () => {
      const c = loadSaved(session.user.id)
      if (!c) return false
      setMemberships(c.memberships); setTenantId(c.tenantId); setBranches(c.branches); setPerms(c.perms); setRoles(c.roles)
      setBranchId((cur) => (c.branches.some((b) => b.id === cur) ? cur : c.branches[0]?.id ?? null))
      loadedOnce.current = true; setLoading(false); setUnavailable(false)
      return true
    }
    if (!loadedOnce.current && !useSaved()) setLoading(true)
    if (!isCloudUp()) { if (!loadedOnce.current) { setUnavailable(true); setLoading(false) } return }
    const { data: ms, error: msErr } = await supabase.from('memberships').select('tenant_id,user_id,role,display_name,branch_ids,is_active, tenants(*)').eq('user_id', session.user.id).eq('is_active', true)
    // internet down while the shop Wi-Fi is up: keep working from the last known context
    if (msErr) {
      if (!loadedOnce.current) { setUnavailable(true); setLoading(false) }
      return
    }
    setUnavailable(false)
    const list = (ms ?? []) as unknown as Membership[]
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
      if (e1 || e2 || e3) { if (!loadedOnce.current) { setUnavailable(true); setLoading(false) } return }
      setRoles((rl ?? []) as RolePkg[])
      const bl = (br ?? []) as Branch[]
      setBranches(bl)
      setBranchId((cur) => (bl.some((b) => b.id === cur) ? cur : bl[0]?.id ?? null))
      const p: Record<string, number | null> = {}
      for (const r of rp ?? []) p[r.permission as string] = r.limit_value as number | null
      setPerms(p)
      store.set(ctxKey(session.user.id), JSON.stringify({ memberships: list, tenantId: tid, branches: bl, perms: p, roles: rl ?? [] }))
    }
    loadedOnce.current = true
    setLoading(false)
  }, [session, tenantId])

  useEffect(() => { void load() }, [load, online])
  useEffect(() => { if (branchId) store.set('zt.branch', branchId) }, [branchId])

  const member = memberships.find((m) => m.tenant_id === tenantId) ?? null
  const role = member?.role ?? null
  const value = useMemo<SessionCtx>(() => ({
    session, loading, unavailable, memberships,
    tenant: member?.tenants ?? null, member, role,
    branches, branch: branches.find((b) => b.id === branchId) ?? null,
    perms, roles,
    roleName: (key, lang) => { const r = roles.find((x) => x.key === key); return r ? (lang === 'ar' ? r.name_ar : r.name_en) : key ?? '' },
    can: (p) => role === 'owner' || p in perms,
    limit: (p) => (role === 'owner' ? null : perms[p] ?? null),
    selectTenant: (id) => { store.set('zt.tenant', id); setTenantId(id) },
    selectBranch: (id) => setBranchId(id),
    reload: load,
    signOut: async () => {
      // This device only. Without internet the library keeps trying to renew the old sign-in and would later overwrite
      // or remove the next person's, so then the saved session is removed directly and the app starts clean.
      const done = isCloudUp() && await Promise.race([supabase.auth.signOut({ scope: 'local' }).then(() => true), new Promise((r) => setTimeout(() => r(false), 5000))])
      if (!done) { forgetSession(); location.reload(); return }
      loadedOnce.current = false; setSession(null); setMemberships([])
    },
  }), [session, loading, unavailable, memberships, member, role, branches, branchId, perms, roles, load])

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>
}

export function useSession() {
  const c = useContext(Ctx)
  if (!c) throw new Error('SessionProvider missing')
  return c
}
