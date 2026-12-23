import { CircleHelp, Search } from 'lucide-react'
import { Fragment, useEffect, useMemo, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useLocation } from 'react-router-dom'
import { useT } from '../lib/i18n'
import { useSession } from '../lib/session'
import type { HelpTopic } from '../lib/help'
import { Modal } from './ui'

/**
 * "How do I…?" for the screen you are on. Answers are short numbered steps; button and field names inside them are
 * written as [[Label]] so they always read exactly as they do on screen, in the language on screen.
 */
export function Help() {
  const { t } = useT()
  const s = useSession()
  const { pathname } = useLocation()
  const [open, setOpen] = useState(false)
  const [all, setAll] = useState<Record<string, HelpTopic[]> | null>(null)
  const [q, setQ] = useState('')
  const [shown, setShown] = useState<string | null>(null)
  // the guide is a separate download, fetched the first time help is opened
  useEffect(() => { if (open && !all) void import('../lib/help').then((m) => setAll(m.HELP)).catch(() => setAll({})) }, [open, all])
  useEffect(() => { if (!open) { setQ(''); setShown(null) } }, [open])

  const route = '/' + (pathname.split('/')[1] || 'pos')
  const allowed = (x: HelpTopic) => (!x.perm || x.perm.split('|').some((p) => s.can(p))) && (!x.feature || s.has(x.feature))
  const here = useMemo(() => (all?.[route] ?? []).filter(allowed), [all, route, s])   // eslint-disable-line react-hooks/exhaustive-deps
  const term = q.trim().toLowerCase()
  const found = useMemo(() => {
    if (!all || term.length < 2) return null
    const out: HelpTopic[] = []
    for (const list of Object.values(all)) for (const x of list) {
      if (allowed(x) && !out.some((o) => o.q === x.q) && (t(x.q).toLowerCase().includes(term) || x.q.toLowerCase().includes(term) || (x.keys ?? '').toLowerCase().includes(term))) out.push(x)
    }
    return out.slice(0, 12)
  }, [all, term, t, s])   // eslint-disable-line react-hooks/exhaustive-deps
  const list = found ?? here

  /** "[[Save]]" inside a step becomes the label as it shows on screen, in bold. */
  const step = (text: string): ReactNode => {
    const parts = t(text).split(/\[\[(.+?)\]\]/g)
    return parts.map((p, i) => (i % 2 ? <b key={i} className="help-ui">{t(p)}</b> : <Fragment key={i}>{p}</Fragment>))
  }

  return (
    <>
      <button type="button" id="help-btn" className="tb-help" onClick={() => setOpen(true)} aria-label={t('Help')} title={t('Help')}><CircleHelp size={19} strokeWidth={1.8} aria-hidden="true" /></button>
      {open && createPortal(
        <Modal title={t('How do I…?')} onClose={() => setOpen(false)}>
          <div className="help-panel stack">
            <label className="help-search"><Search size={16} aria-hidden="true" />
              <input id="help-q" type="search" autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('Search the guide')} aria-label={t('Search the guide')} /></label>
            {!all && <p className="muted">{t('Loading…')}</p>}
            {all && !found && <p className="muted small">{here.length ? t('For this screen') : t('Type a few letters to search every screen.')}</p>}
            {all && found && found.length === 0 && <p className="muted">{t('Nothing found. Try another word.')}</p>}
            <ul className="help-list">
              {list.map((x) => (
                <li key={x.q} className={shown === x.q ? 'open' : ''}>
                  <button type="button" className="help-q" aria-expanded={shown === x.q} onClick={() => setShown(shown === x.q ? null : x.q)}>{t(x.q)}</button>
                  {shown === x.q && (
                    <div className="help-a">
                      <ol className="help-steps">{x.steps.map((st) => <li key={st}>{step(st)}</li>)}</ol>
                      {x.tip && <p className="help-tip">{step(x.tip)}</p>}
                    </div>)}
                </li>))}
            </ul>
          </div>
        </Modal>, document.body)}
    </>
  )
}
