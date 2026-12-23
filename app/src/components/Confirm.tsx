import { useCallback, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useT } from '../lib/i18n'
import { Modal } from './ui'

export interface ConfirmOptions { title: string; body?: ReactNode; confirmLabel?: string; cancelLabel?: string; danger?: boolean }

/**
 * An in-app yes/no question before something that cannot be undone from the same screen.
 *   const confirm = useConfirm()
 *   if (!(await confirm({ title: t('Delete this role?'), danger: true }))) return
 *   … and render {confirm.element} once, after any dialog it sits over.
 */
export function useConfirm() {
  const { t } = useT()
  const [q, setQ] = useState<ConfirmOptions | null>(null)
  const done = useRef<((v: boolean) => void) | null>(null)
  const answer = useCallback((v: boolean) => { done.current?.(v); done.current = null; setQ(null) }, [])
  const ask = useCallback((o: ConfirmOptions) => new Promise<boolean>((resolve) => { done.current?.(false); done.current = resolve; setQ(o) }), [])
  const element = q ? createPortal(
    <Modal title={q.title} onClose={() => answer(false)}>
      <div className="stack">
        {q.body && <div className="confirm-body">{q.body}</div>}
        <div className="row end">
          <button type="button" id="confirm-no" className="ghost" autoFocus={q.danger} onClick={() => answer(false)}>{q.cancelLabel ?? t('Go back')}</button>
          <button type="button" id="confirm-yes" className={q.danger ? 'danger' : 'primary'} autoFocus={!q.danger} onClick={() => answer(true)}>{q.confirmLabel ?? t('Yes, continue')}</button>
        </div>
      </div>
    </Modal>, document.body) : null
  return Object.assign(ask, { element, open: q !== null })
}
