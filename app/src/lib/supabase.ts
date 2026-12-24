import { createClient, type Session } from '@supabase/supabase-js'

const url = import.meta.env.VITE_SUPABASE_URL as string | undefined
const key = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined

export const isConfigured = Boolean(url && key)
const base = url || 'http://localhost:54321'
const storageKey = `sb-${new URL(base).hostname.split('.')[0]}-auth-token` // same as the library default
export const supabase = createClient(base, key || 'public-anon-key', {
  auth: { persistSession: true, autoRefreshToken: true, storageKey },
})
/** The signed-in session as saved on this device, even if its token has expired. Without internet the library cannot
 *  renew an expired token and reports "no session", although the person is still signed in. */
export function savedSession(): Session | null {
  try { const s = JSON.parse(localStorage.getItem(storageKey) ?? 'null') as Session | null; return s?.user?.id && s.refresh_token ? s : null } catch { return null }
}
export function forgetSession() { try { localStorage.removeItem(storageKey) } catch { /* ignore */ } }
export const publicAppUrl = (import.meta.env.VITE_PUBLIC_APP_URL as string | undefined) || window.location.origin

export type ZtError = { kind: 'approval' | 'denied'; perm: string } | { kind: 'message'; message: string }

/** Turns PostgREST / Postgres errors into something the UI can act on. */
export function parseError(e: unknown): ZtError {
  const err = e as { code?: string; message?: string }
  const msg = err?.message || String(e)
  if (err?.code === 'ZT401' || msg.startsWith('APPROVAL_REQUIRED:')) return { kind: 'approval', perm: msg.split(':')[1] || '' }
  if (err?.code === 'ZT403' || msg.startsWith('APPROVAL_DENIED:')) return { kind: 'denied', perm: msg.split(':')[1] || '' }
  return { kind: 'message', message: friendly(msg) }
}

/** Server error codes that deserve a plain-language message (translated by the caller through t()). */
export function friendly(msg: string): string {
  if (msg.startsWith('PERIOD_CLOSED:')) return 'This accounting period is closed. Ask the owner to reopen it, or use a date in an open period.'
  if (msg === 'SHIFT_REQUIRED') return 'Open your shift first. Cash can only move inside your own open shift.'
  if (msg === 'TRIAL_ENDED') return 'The free trial has ended. Activate a plan to continue selling.'
  if (msg === 'PIN_LOCKED') return 'Too many wrong PINs. Approvals are locked for you. Try again in 15 minutes, or ask a manager to do it from their own account.'
  if (/duplicate key value.*items_barcode_uq/.test(msg)) return 'Another product already uses this barcode.'
  if (/duplicate key value.*accounts_tenant_id_code_key/.test(msg)) return 'An account with this code already exists.'
  return msg
}

export async function rpc<T>(fn: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.rpc(fn, args)
  if (error) throw error
  return data as T
}

/** Reads every row. The API returns at most 1,000 per request and says nothing about the rest. The query needs a stable order. */
export async function fetchAll<T>(query: (from: number, to: number) => PromiseLike<{ data: unknown[] | null; error: unknown }>): Promise<T[]> {
  const out: T[] = [], size = 1000
  for (;;) {
    const { data, error } = await query(out.length, out.length + size - 1)
    if (error) throw error
    out.push(...((data ?? []) as T[]))
    if ((data?.length ?? 0) < size) return out
  }
}

/** crypto.randomUUID exists only on https and localhost, not when the app is opened from the branch hub (http://192.168…). */
export function uuid(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID()
  const b = crypto.getRandomValues(new Uint8Array(16))
  b[6] = (b[6] & 0x0f) | 0x40; b[8] = (b[8] & 0x3f) | 0x80
  const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('')
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`
}

/** Copies text; the clipboard API is also missing on plain http. */
export async function copyText(text: string) {
  try { if (navigator.clipboard) { await navigator.clipboard.writeText(text); return } } catch { /* fall through */ }
  const el = document.createElement('textarea')
  el.value = text; el.style.position = 'fixed'; el.style.opacity = '0'
  document.body.append(el); el.select(); document.execCommand('copy'); el.remove()
}
