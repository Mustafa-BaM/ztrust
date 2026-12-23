import { Languages } from 'lucide-react'
import { useState } from 'react'
import { createPortal } from 'react-dom'
import { LANGS, useT } from '../lib/i18n'
import { Modal } from './ui'

/** One button that opens the list of languages. Each language is written in its own script so anyone can find theirs. */
export function LangPicker({ className = 'ghost small', iconSize = 16 }: { className?: string; iconSize?: number }) {
  const { t, lang, setLang } = useT()
  const [open, setOpen] = useState(false)
  const cur = LANGS.find((x) => x.code === lang) ?? LANGS[0]
  return (
    <>
      <button type="button" id="lang-btn" className={className} onClick={() => setOpen(true)} aria-label={t('Language')} title={t('Language')}>
        <Languages size={iconSize} strokeWidth={1.8} aria-hidden="true" /><span>{cur.name}</span>
      </button>
      {open && createPortal(
        <Modal title={t('Language')} onClose={() => setOpen(false)}>
          <div className="lang-grid">
            {LANGS.map((l) => (
              <button type="button" key={l.code} lang={l.code} className={l.code === lang ? 'on' : ''} aria-pressed={l.code === lang}
                onClick={() => { setLang(l.code); setOpen(false) }}>{l.name}</button>))}
          </div>
        </Modal>, document.body)}
    </>
  )
}
