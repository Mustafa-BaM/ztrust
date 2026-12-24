import { createClient } from '@supabase/supabase-js'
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
export const supabase = createClient(url || 'http://localhost:54321', key || 'public-anon-key', {
  auth: { persistSession: true, autoRefreshToken: true },
})
/** The marketing site: the terms and the privacy policy live there. */
export const siteUrl = ((import.meta.env.VITE_PUBLIC_SITE_URL as string | undefined) || 'https://ztrust-site.pages.dev').replace(/\/$/, '')
/** The terms and the privacy policy are published only when the operator's details are filled in (lib/legal.json). */
export const legalReady = Boolean(legal.operator && legal.email && legal.country.en && legal.country.ar)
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
  return msg
}

export async function rpc<T>(fn: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.rpc(fn, args)
  if (error) throw error
  return data as T
}

export const uuid = () => crypto.randomUUID()
