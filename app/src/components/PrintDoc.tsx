import { useEffect, useRef, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { PrintLang, printLangs } from '../lib/i18n'
import { useDevicePrint } from '../lib/paperPrint'
import { useSession } from '../lib/session'

/**
 * Prints any document (X/Z report, statement, payslip, quotation) on 80 mm, 58 mm or A4 paper, then calls onDone.
 * Narrow paper goes straight to this device's receipt printer when it has one; A4, and anything that printer does not take, opens the print dialog.
 */
export function PrintDoc({ paper = 'a4', landscape = false, onDone, children }: {
  paper?: '80' | '58' | 'a4'; onDone: () => void
  /** A4 turned on its side, for tables with many columns */
  landscape?: boolean
  /** The document. Given as a function, it receives the translator of the printing languages: its labels then carry the second language. */
  children: ReactNode | ((t: (s: string, vars?: Record<string, string | number>) => string) => ReactNode)
}) {
  const mode = printLangs(useSession().tenant)
  const root = useRef<HTMLDivElement>(null)
  const { dialog } = useDevicePrint(root, onDone, paper !== 'a4')
  useEffect(() => {
    if (!dialog) return
    const prev = document.documentElement.dataset.paper
    document.documentElement.dataset.paper = paper
    const style = document.createElement('style')
    style.textContent = paper === 'a4' ? `@page { size: A4${landscape ? ' landscape' : ''}; margin: ${landscape ? 10 : 12}mm }` : `@page { size: ${paper}mm auto; margin: 0 }`
    document.head.appendChild(style)
    const after = () => onDone()
    window.addEventListener('afterprint', after)
    const id = window.setTimeout(() => window.print(), 250)
    return () => { clearTimeout(id); window.removeEventListener('afterprint', after); style.remove(); if (prev) document.documentElement.dataset.paper = prev }
  }, [onDone, paper, landscape, dialog])
  return createPortal(<div id="print-root" ref={root} className={`doc paper-${paper}`}><PrintLang mode={mode}>{children}</PrintLang></div>, document.body)
}

/** Paper picker used next to Print buttons; remembers the last choice on this device. */
export function usePaper(key = 'zt.docpaper', fallback: '80' | 'a4' = 'a4') {
  let v = fallback
  try { v = (localStorage.getItem(key) as '80' | 'a4') || fallback } catch { /* private mode */ }
  return { paper: v, setPaper: (p: '80' | '58' | 'a4') => { try { localStorage.setItem(key, p) } catch { /* ignore */ } } }
}
