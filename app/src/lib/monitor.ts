import { isConfigured, supabase } from './supabase'

declare const __APP_VERSION__: string

/** Faults of the connection, of the browser and of extensions: nothing the app can fix, so they are not reported. */
const IGNORE = /ResizeObserver loop|failed to fetch|networkerror|load failed|the internet connection appears|aborted|AbortError|dynamically imported module|importing a module script failed|extension:\/\/|Script error\.?$/i
/** Nothing that names a person leaves the device: e-mail addresses, long numbers (phones, cards, ids) and tokens are blanked. */
const scrub = (s: string) => s.replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, '<email>').replace(/eyJ[\w-]{10,}\.[\w-]{10,}\.[\w-]{10,}/g, '<token>').replace(/\+?\d[\d\s-]{6,}\d/g, '<number>')

const seen = new Set<string>()
let sent = 0

/** Tells the operator about a fault in the app. At most 8 different faults per visit, each once; never while offline. */
export function report(kind: 'error' | 'promise' | 'render', err: unknown) {
  try {
    if (!isConfigured || !navigator.onLine || sent >= 8) return
    const e = err as { message?: string; stack?: string; code?: string } | null
    // refusals the server explains to the person (no permission, wrong PIN, closed period…) are answers, not faults
    if (e?.code && /^ZT4|^42501$|^23/.test(e.code)) return
    const message = scrub(String(e?.message ?? err ?? '')).slice(0, 500).trim()
    if (!message || IGNORE.test(message)) return
    const key = `${kind}|${message}`
    if (seen.has(key)) return
    seen.add(key); sent++
    void supabase.rpc('log_client_error', { p: {
      kind, message, stack: scrub(String(e?.stack ?? '')).slice(0, 4000), route: window.location.pathname.replace(/[0-9a-f]{8}-[0-9a-f-]{27,}/gi, ':id').slice(0, 120),
      version: __APP_VERSION__, lang: document.documentElement.lang, ua: navigator.userAgent, tenant: localStorage.getItem('zt.tenant'),
    } }).then(() => undefined, () => undefined)
  } catch { /* reporting must never break the app */ }
}

export function startMonitor() {
  window.addEventListener('error', (e) => report('error', e.error ?? e.message))
  window.addEventListener('unhandledrejection', (e) => report('promise', e.reason))
}
