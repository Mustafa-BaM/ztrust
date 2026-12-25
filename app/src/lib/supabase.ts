import { createClient, type Session } from '@supabase/supabase-js'
import legal from './legal.json'

const rawUrl = import.meta.env.VITE_SUPABASE_URL as string | undefined
// a relative address ("/sb") means "same server as the app" (used for previews through a proxy)
const url = rawUrl?.startsWith('/') ? `${window.location.origin}${rawUrl}` : rawUrl
const key = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined

export const supabaseUrl = url || 'http://localhost:54321'
export const isConfigured = Boolean(url && key)
// how the page was opened from an e-mail link: read before the client takes the hash away
const linkHash = new URLSearchParams(window.location.hash.slice(1))
/** 'recovery' or 'invite' = the person came to set a password */
export const linkType = linkHash.get('access_token') ? linkHash.get('type') : null
export const linkFailed = Boolean(linkHash.get('error_code') || linkHash.get('error'))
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
/** The marketing site: the terms and the privacy policy live there. */
export const siteUrl = ((import.meta.env.VITE_PUBLIC_SITE_URL as string | undefined) || 'https://ztrust-site.pages.dev').replace(/\/$/, '')
/** The terms and the privacy policy are published only when the operator's details are filled in (lib/legal.json). */
export const legalReady = Boolean(legal.operator && legal.email && legal.country.en && legal.country.ar)
export const publicAppUrl = (import.meta.env.VITE_PUBLIC_APP_URL as string | undefined) || window.location.origin

export type ZtError = { kind: 'approval' | 'denied'; perm: string } | { kind: 'message'; message: string }

/**
 * Two-step sign-in switched on from another device: this one still holds a password-only session, and the database
 * now answers it as if the person belonged nowhere. Asked of the server, because the session kept here does not know yet.
 * An older database without the function answers "not waiting".
 */
export async function secondStepPending(): Promise<boolean> { return (await secondStepState()) === true }
/** true: the server is waiting for the code; false: it is not; null: it could not be asked. */
export async function secondStepState(): Promise<boolean | null> {
  try { const { data, error } = await supabase.rpc('_mfa_ok'); return error || typeof data !== 'boolean' ? null : !data } catch { return null }
}
let refusalChecked = 0
/** A refusal may be the second step waiting: check (at most every 10 seconds) and let the session show the code screen. */
function noteRefusal() {
  if (Date.now() - refusalChecked < 10_000) return
  refusalChecked = Date.now()
  void secondStepPending().then((w) => { if (w) window.dispatchEvent(new Event('zt:second-step')) })
}

/** Turns PostgREST / Postgres errors into something the UI can act on. */
export function parseError(e: unknown): ZtError {
  const err = e as { code?: string; message?: string }
  const msg = err?.message || String(e)
  if (err?.code === '42501') noteRefusal()
  if (err?.code === 'ZT401' || msg.startsWith('APPROVAL_REQUIRED:')) return { kind: 'approval', perm: msg.split(':')[1] || '' }
  if (err?.code === 'ZT403' || msg.startsWith('APPROVAL_DENIED:')) return { kind: 'denied', perm: msg.split(':')[1] || '' }
  return { kind: 'message', message: friendly(msg) }
}

/** Sign-in and sign-up errors in plain words (translated by the caller through t()). */
export function authMessage(e: { code?: string; message: string }): string {
  if (e.code === 'invalid_credentials') return 'Wrong e-mail or password.'
  if (e.code === 'email_not_confirmed') return 'Confirm your e-mail first: open the link we sent you.'
  if (e.code === 'over_email_send_rate_limit' || e.code === 'over_request_rate_limit') return 'Too many attempts. Wait a while and try again.'
  if (e.code === 'email_address_not_authorized' || /sending .*email/i.test(e.message)) return 'The e-mail could not be sent. Try again later.'
  if (e.code === 'same_password') return 'Choose a password different from the current one.'
  return friendly(e.message)
}

/** Server error codes that deserve a plain-language message (translated by the caller through t()). */
export function friendly(msg: string): string {
  if (msg.startsWith('PERIOD_CLOSED:')) return 'This accounting period is closed. Ask the owner to reopen it, or use a date in an open period.'
  if (msg === 'SHIFT_REQUIRED') return 'Open your shift first. Cash can only move inside your own open shift.'
  if (/duplicate key value.*items_barcode_uq/.test(msg)) return 'Another product already uses this barcode.'
  if (/duplicate key value.*items_sku_uq/.test(msg)) return 'Another product already uses this SKU.'
  if (/duplicate key value.*items_plu_uq/.test(msg)) return 'Another product already uses this scale code.'
  if (/violates foreign key constraint/.test(msg) && /update or delete on table/.test(msg)) return 'This is still in use, so it cannot be deleted.'
  if (/failed to fetch|networkerror|load failed/i.test(msg)) return 'No connection. Check the internet and try again.'
  if (/duplicate key value.*accounts_tenant_id_code_key/.test(msg)) return 'An account with this code already exists.'
  if (/^Your (plan|package) allows/.test(msg)) return 'You have reached the limit of your package. Upgrade in Subscription to add more.'
  if (/over the limits of its package/.test(msg)) return 'This business is over the limits of its package. Upgrade in Subscription, or reduce what is over, to carry on selling.'
  if (/^This plan allows .* products; you have/.test(msg)) return 'You have more products than this package allows. Deactivate some first, or choose a larger package.'
  if (/^This plan allows .* user\(s\); you have/.test(msg)) return 'You have more users than this package allows. Deactivate some first, or choose a larger package.'
  if (/is not part of your current package/.test(msg)) return 'This is part of a higher package. Upgrade in Subscription to use it.'
  if (/duplicate key value.*customers.*phone/.test(msg)) return 'Another customer already has this phone number.'
  if (/duplicate key value/.test(msg)) return 'This already exists.'
  if (/^the service charge (must be|is switched off)|^one service charge per invoice/.test(msg)) return 'The service charge on this invoice does not match the setting of the business. Reload the page and try again.'
  if (msg === 'tips are switched off in Settings') return 'Tips are switched off in Settings.'
  if (msg === 'open a shift to take a cash tip') return 'Open your shift to take a cash tip.'
  if (/^this person also belongs to another business/.test(msg)) return 'This person also works in another business, so only they can switch it off, with one of their recovery codes.'
  if (msg === 'this order is closed') return 'This order is already closed. Reload the tables.'
  return msg
}

export async function rpc<T>(fn: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.rpc(fn, args)
  if (error) { if (error.code === '42501') noteRefusal(); throw error }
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

/** fetchAll in the shape of a normal answer ({ data, error }), for screens that load several lists at once. */
export const allRows = <T>(query: Parameters<typeof fetchAll>[0]) =>
  fetchAll<T>(query).then((data) => ({ data, error: null }), (error: { message?: string; code?: string }) => ({ data: null, error }))

/** crypto.randomUUID exists only on https and localhost, not when the app is opened from the branch hub (http://192.168…). */
export function uuid(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID()
  const b = crypto.getRandomValues(new Uint8Array(16))
  b[6] = (b[6] & 0x0f) | 0x40; b[8] = (b[8] & 0x3f) | 0x80
  const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('')
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`
}

/** Copies text; the clipboard API is also missing on plain http. False when the browser refuses. */
export async function copyText(text: string): Promise<boolean> {
  try { if (navigator.clipboard) { await navigator.clipboard.writeText(text); return true } } catch { /* fall through */ }
  const el = document.createElement('textarea')
  el.value = text; el.style.position = 'fixed'; el.style.opacity = '0'
  document.body.append(el); el.select()
  const ok = document.execCommand('copy')
  el.remove()
  return ok
}
