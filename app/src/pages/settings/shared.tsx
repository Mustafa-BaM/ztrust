import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { useT } from '../../lib/i18n'
import { useSession } from '../../lib/session'
import { friendly, supabaseUrl } from '../../lib/supabase'

/** A message shown beside the control that caused it. `upgrade` adds the way to the packages. */
export interface Note { ok: boolean; text: string; upgrade?: boolean }

type Translate = (s: string, vars?: Record<string, string | number>) => string

export const okNote = (text: string): Note => ({ ok: true, text })
export const badNote = (text: string): Note => ({ ok: false, text })

/**
 * Turns a failed save into a message a shop owner can act on.
 * `inUse`: what to say when other records still point at this one; `duplicate`: when the same code or name exists.
 */
export function failNote(t: Translate, e: unknown, o: { inUse?: string; duplicate?: string } = {}): Note {
  const x = (e ?? {}) as { code?: string; message?: string }
  const raw = typeof e === 'string' ? e : x.message || String(e)
  const text = friendly(raw)
  if (/Upgrade in Subscription/.test(text)) return { ok: false, text: t(text), upgrade: true }
  if (x.code === '23503' && o.inUse) return badNote(o.inUse)
  if (x.code === '23505' && o.duplicate) return badNote(o.duplicate)
  if (x.code === '23514' || x.code === '22P02' || x.code === '22003') return badNote(t('One of the values is not accepted. Check them and try again.'))
  if (x.code === '42501' || x.code === 'ZT401' || x.code === 'ZT403' || /^APPROVAL_(REQUIRED|DENIED):/.test(raw) || /row-level security/.test(raw)) {
    return badNote(t('You are not allowed to change this.'))
  }
  if (/Failed to fetch|NetworkError|Load failed/i.test(raw)) return badNote(t('No connection. Check the internet and try again.'))
  return badNote(t(text))
}

/**
 * The database refuses a change it does not allow by changing nothing, without an error.
 * Use with `.select()` on an update or delete: no row back means it was refused.
 */
export function refused(r: { error: unknown; data: unknown }): unknown {
  if (r.error) return r.error
  return Array.isArray(r.data) && r.data.length === 0 ? { code: '42501', message: 'nothing changed' } : null
}

/** Shows a note; a package-limit refusal gets a link to Subscription for the owner. */
export function Msg({ note, className }: { note: Note | null; className?: string }) {
  const { t } = useT()
  const s = useSession()
  if (!note) return null
  return (
    <p className={`${note.ok ? 'success' : 'error'}${className ? ` ${className}` : ''}`} role="status">
      {note.text}
      {note.upgrade && (s.role === 'owner'
        ? <> <Link to="/subscription" className="upgrade-link">{t('See the packages')}</Link></>
        : <> {t('Ask the owner to upgrade the package.')}</>)}
    </p>
  )
}

export { copyText } from '../../lib/supabase'

/**
 * Says so when the server function a panel depends on is not published on this installation: what is set up is kept, but nothing moves yet.
 * The gateway itself answers for a missing function; a published one refuses a call without its key, which also means it is there.
 */
export function ServiceOff({ fn, text }: { fn: string; text: string }) {
  const [off, setOff] = useState(false)
  useEffect(() => {
    let live = true
    fetch(`${supabaseUrl}/functions/v1/${fn}`).then(async (r) => {
      if (r.status !== 404) return
      const b = await r.json().catch(() => null) as { message?: string } | null
      if (live && /function was not found/i.test(b?.message ?? '')) setOff(true)
    }).catch(() => { /* offline: nothing to say */ })
    return () => { live = false }
  }, [fn])
  return off ? <p className="amber-note" role="status" data-service-off={fn}>{text}</p> : null
}
