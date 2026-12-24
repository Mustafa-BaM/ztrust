import { useSyncExternalStore } from 'react'

/**
 * Is the cloud reachable? The browser only knows about the Wi-Fi, and in a shop the Wi-Fi usually stays up
 * when the internet goes down. So we ask the cloud itself, and any failed request reports here too.
 */
const url = import.meta.env.VITE_SUPABASE_URL as string | undefined
const key = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined

let up = navigator.onLine
let listeners: Array<() => void> = []
let timer: number | undefined
let probing: Promise<boolean> | null = null

export const isCloudUp = () => up

export function reportCloud(next: boolean) {
  if (next === up) return
  up = next
  listeners.forEach((l) => l())
  schedule()
}

export function onCloudChange(fn: () => void) {
  listeners.push(fn)
  return () => { listeners = listeners.filter((l) => l !== fn) }
}

export function probeCloud(): Promise<boolean> {
  probing ??= (async () => {
    let ok = false
    try { ok = navigator.onLine && (await fetch(`${url}/auth/v1/health`, { headers: { apikey: key ?? '' }, cache: 'no-store', signal: AbortSignal.timeout(4000) })).status < 500 } catch { /* unreachable */ }
    probing = null
    reportCloud(ok)
    return ok
  })()
  return probing
}

function schedule() {
  clearTimeout(timer)
  timer = window.setTimeout(() => void probeCloud().finally(schedule), up ? 30_000 : 5_000)
}

export function startNet() {
  window.addEventListener('online', () => void probeCloud())
  window.addEventListener('offline', () => reportCloud(false))
  void probeCloud().finally(schedule)
}

/** The request never got an answer (as opposed to an answer that says no). */
export function isNetworkError(e: unknown, status?: number): boolean {
  if (status !== undefined && [502, 503, 504].includes(status)) return true
  const err = e as { message?: string; name?: string }
  return /AbortError|TimeoutError/.test(err?.name ?? '') || /Failed to fetch|NetworkError|fetch failed|Load failed|network|AbortError|TimeoutError|timed out|aborted/i.test(err?.message ?? '')
}

/** True while the cloud can be reached. */
export function useOnline() { return useSyncExternalStore(onCloudChange, isCloudUp) }
