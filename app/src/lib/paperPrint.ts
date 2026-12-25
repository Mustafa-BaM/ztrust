import { useEffect, useRef, useState, type RefObject } from 'react'
import { askHub, devicePrinter, type HubPrinter } from './hub'
import { receiptBitmap } from './receiptCanvas'
import { uuid } from './supabase'

/**
 * Sends the narrow paper (`.receipt`) under `root` straight to this device's receipt printer through the Branch Hub.
 * `dialog` turns true when the system print dialog is to be used instead: no printer chosen for this device, the hub away,
 * the paper too long, or the printer not answering. One job is asked once: nothing is ever printed twice.
 */
export function useDevicePrint(root: RefObject<HTMLElement | null>, onDone: () => void, want = true): { dialog: boolean; printer: HubPrinter | null } {
  const [printer] = useState(() => (want ? devicePrinter() : null))
  const [dialog, setDialog] = useState(!printer)
  const job = useRef(uuid())
  useEffect(() => {
    if (dialog || !printer) return
    let live = true
    const id = window.setTimeout(async () => {
      // wait for a picture still being drawn (the tax code of a receipt); without it after 4 seconds, the dialog shows what would print
      for (let i = 0; i < 40 && live && root.current?.querySelector('.receipt[data-pending]'); i++) await new Promise((r) => setTimeout(r, 100))
      const paper = root.current?.querySelector<HTMLElement>('.receipt:not([data-pending])')
      const picture = paper ? await receiptBitmap(paper, printer.width).catch(() => null) : null
      const answer = picture ? await askHub({ type: 'receipt.print', job: job.current, printer: printer.id, ...picture }) : { ok: false }
      if (!live) return
      if (answer.ok) onDone(); else setDialog(true)
    }, 250)
    return () => { live = false; clearTimeout(id) }
  }, [dialog, printer, onDone, root])
  return { dialog, printer }
}
