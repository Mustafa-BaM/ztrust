import { useCallback, useLayoutEffect, useRef } from 'react'
import { friendly } from '../../lib/supabase'

/**
 * One function identity for the life of the component, always calling the latest version.
 * A dialog re-registers for Escape when its close handler changes, which would put it above a dialog opened from it.
 */
export function useStable<A extends unknown[], R>(fn: (...a: A) => R): (...a: A) => R {
  const ref = useRef(fn)
  useLayoutEffect(() => { ref.current = fn })
  return useCallback((...a: A) => ref.current(...a), [])
}

/**
 * For screens that save a box when the cursor leaves it. `track` remembers a save that is on its way; `settle`, called before closing,
 * lets the box being typed in save itself and answers false when one of those saves failed, so its message can be read first.
 */
export function usePending() {
  const flying = useRef(new Set<Promise<boolean>>())
  const track = useCallback((p: Promise<boolean>) => { const q = p.catch(() => false); flying.current.add(q); void q.then(() => flying.current.delete(q)); return q }, [])
  const settle = useCallback(async () => {
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
    const waiting = [...flying.current]
    if (!waiting.length) return true
    const done = await Promise.race([Promise.all(waiting), new Promise<boolean[]>((res) => setTimeout(() => res([]), 3000))])
    return !done.includes(false)
  }, [])
  return { track, settle }
}

/** A database or network error in plain words. The result is an English key: pass it through t(). */
export function dbText(e: { message?: string; code?: string } | null | undefined): string {
  const m = e?.message ?? ''
  // no row came back from a write, or the row policy refused it: the role may not do this
  if (e?.code === 'PGRST116' || e?.code === '42501') return 'Not allowed'
  if (e?.code === '23503' && /update or delete on table/.test(m)) return 'This is still in use, so it cannot be deleted.'
  if (/failed to fetch|networkerror|load failed/i.test(m)) return 'No connection. Check the internet and try again.'
  // a count request carries no text when it fails
  if (!m.trim()) return 'Something went wrong. Try again.'
  return friendly(m)
}

/** Reads a typed number ("2,5", "٢٫٥", "2.5"). NaN when it is not a number. */
export function toNum(text: string): number {
  const c = text.trim().replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d))).replace('٫', '.').replace(',', '.')
  return /^-?(\d+\.?\d*|\.\d+)$/.test(c) ? Number(c) : NaN
}
