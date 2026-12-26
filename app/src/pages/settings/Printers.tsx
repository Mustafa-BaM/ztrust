import { useCallback, useEffect, useRef, useState } from 'react'
import { Trash2 } from 'lucide-react'
import { useConfirm } from '../../components/Confirm'
import { fontStack } from '../../components/Receipt'
import { askHub, autoPrint, choosePrinter, chosenPrinter, devicePrinter, setAutoPrint, useHub } from '../../lib/hub'
import { dateLocale, useName, useT } from '../../lib/i18n'
import { receiptBitmap } from '../../lib/receiptCanvas'
import { useSession } from '../../lib/session'
import { supabase, uuid } from '../../lib/supabase'
import { Msg, badNote, failNote, okNote, refused, type Note } from './shared'

interface Printer { id: string; name: string; printer_ip: string; printer_port: number; printer_width: number; has_drawer: boolean; drawer_pin: number; is_active: boolean }
const IP = /^((25[0-5]|2[0-4]\d|1\d{2}|[1-9]?\d)\.){3}(25[0-5]|2[0-4]\d|1\d{2}|[1-9]?\d)$/

/** The branch's receipt printers on the shop network. The Branch Hub prints on them and opens the drawer plugged into them. */
export function ReceiptPrinters() {
  const { t } = useT()
  const nameOf = useName()
  const s = useSession()
  const tn = s.tenant!, branch = s.branch!
  const confirm = useConfirm()
  const [rows, setRows] = useState<Printer[]>([])
  const [f, setF] = useState({ name: '', ip: '' })
  const [note, setNote] = useState<Note | null>(null)
  const [busy, setBusy] = useState(false)
  const load = useCallback(async () => {
    const { data, error } = await supabase.from('receipt_printers').select('id, name, printer_ip, printer_port, printer_width, has_drawer, drawer_pin, is_active').eq('branch_id', branch.id).order('name')
    if (error) setNote(failNote(t, error)); else setRows((data ?? []) as Printer[])
  }, [branch.id, t])
  useEffect(() => { void load() }, [load])

  async function upd(x: Printer, patch: Partial<Printer>) {
    setNote(null)
    const bad = refused(await supabase.from('receipt_printers').update(patch).eq('id', x.id).select('id'))
    if (bad) setNote(failNote(t, bad))
    await load()
  }
  const saveName = (x: Printer, raw: string) => {
    const v = raw.trim()
    if (!v) { setNote(badNote(t('Enter the printer name.'))); return }
    if (v !== x.name) void upd(x, { name: v })
  }
  const saveIp = (x: Printer, raw: string) => {
    const v = raw.trim()
    if (v === x.printer_ip) return
    if (!IP.test(v)) { setNote(badNote(t('Enter the printer address as four numbers, for example 192.168.1.50.'))); return }
    void upd(x, { printer_ip: v })
  }
  const savePort = (x: Printer, raw: string) => {
    const v = Number(raw.trim())
    if (v === x.printer_port) return
    if (!Number.isInteger(v) || v < 1 || v > 65535) { setNote(badNote(t('Enter the printer port as a number from 1 to 65535. Most printers use 9100.'))); return }
    void upd(x, { printer_port: v })
  }
  async function add(e: React.FormEvent) {
    e.preventDefault()
    const name = f.name.trim(), ip = f.ip.trim()
    if (busy) return
    if (!name) { setNote(badNote(t('Enter the printer name.'))); return }
    if (!IP.test(ip)) { setNote(badNote(t('Enter the printer address as four numbers, for example 192.168.1.50.'))); return }
    setBusy(true); setNote(null)
    const r = await supabase.from('receipt_printers').insert({ tenant_id: tn.id, branch_id: branch.id, name, printer_ip: ip })
    setBusy(false)
    if (r.error) { setNote(failNote(t, r.error)); return }
    setF({ name: '', ip: '' }); setNote(okNote(t('Printer added. Each till chooses its printer under This device.'))); await load()
  }
  async function remove(x: Printer) {
    setNote(null)
    if (!(await confirm({ title: t('Delete the printer {name}?', { name: x.name }), danger: true, confirmLabel: t('Yes, delete'),
      body: t('Tills that print on it go back to the print dialog of their own device.') }))) return
    const bad = refused(await supabase.from('receipt_printers').delete().eq('id', x.id).select('id'))
    setNote(bad ? failNote(t, bad) : okNote(t('Printer deleted')))
    await load()
  }
  return (
    <div className="card">
      <h2>{t('Receipt printers')} · {nameOf(branch)}</h2>
      <p className="muted small">{t('The Branch Hub prints receipts straight on these network printers, with no print dialog, and opens the cash drawer plugged into the printer. Each till chooses its printer under This device. A printer on a USB cable keeps printing through the print dialog.')}</p>
      {rows.length > 0 && <div className="table-wrap"><table className="list">
        <thead><tr><th>{t('Name')}</th><th>{t('Printer IP (network)')}</th><th>{t('Port')}</th><th>{t('Paper')}</th><th>{t('Cash drawer')}</th><th>{t('Active')}</th><th /></tr></thead>
        <tbody>{rows.map((x) => (
          <tr key={x.id}>
            <td><input id={`rp-name-${x.id}`} aria-label={t('Name')} defaultValue={x.name} onBlur={(e) => saveName(x, e.target.value)} /></td>
            <td><input id={`rp-ip-${x.id}`} className="ip-in" aria-label={t('Printer IP (network)')} inputMode="decimal" defaultValue={x.printer_ip} onBlur={(e) => saveIp(x, e.target.value)} /></td>
            <td><input id={`rp-port-${x.id}`} className="lim" aria-label={t('Port')} inputMode="numeric" defaultValue={x.printer_port} onBlur={(e) => savePort(x, e.target.value)} /></td>
            <td><select id={`rp-w-${x.id}`} aria-label={t('Paper')} value={x.printer_width} onChange={(e) => void upd(x, { printer_width: Number(e.target.value) })}><option value={80}>80 mm</option><option value={58}>58 mm</option></select></td>
            <td><span className="row">
              <input id={`rp-drawer-${x.id}`} type="checkbox" aria-label={t('Cash drawer')} checked={x.has_drawer} onChange={(e) => void upd(x, { has_drawer: e.target.checked })} />
              {x.has_drawer && <select id={`rp-pin-${x.id}`} aria-label={t('Drawer connector')} value={x.drawer_pin} onChange={(e) => void upd(x, { drawer_pin: Number(e.target.value) })}>
                <option value={2}>{t('Pin 2 (usual)')}</option><option value={5}>{t('Pin 5')}</option></select>}
            </span></td>
            <td><input id={`rp-act-${x.id}`} type="checkbox" aria-label={t('Active')} checked={x.is_active} onChange={(e) => void upd(x, { is_active: e.target.checked })} /></td>
            <td><button id={`rp-del-${x.id}`} type="button" className="ghost small danger" aria-label={t('Delete')} onClick={() => void remove(x)}><Trash2 size={14} /></button></td>
          </tr>))}</tbody>
      </table></div>}
      <form className="row wrap" onSubmit={add}>
        <input id="rp-new-name" aria-label={t('Name')} placeholder={t('New printer, e.g. Counter 1')} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
        <input id="rp-new-ip" className="ip-in" aria-label={t('Printer IP (network)')} inputMode="decimal" placeholder="192.168.1.60" value={f.ip} onChange={(e) => setF({ ...f, ip: e.target.value })} />
        <button className="primary" disabled={busy}>{t('Add')}</button>
      </form>
      <Msg note={note} />
      {confirm.element}
    </div>
  )
}

/** This device's own receipt printer: chosen once, used for every receipt while the Branch Hub is connected. */
export function DevicePrinter() {
  const { t } = useT()
  const s = useSession()
  const hub = useHub()
  const [id, setId] = useState(chosenPrinter)
  const [auto, setAuto] = useState(autoPrint)
  const [note, setNote] = useState<Note | null>(null)
  const [busy, setBusy] = useState(false)
  const page = useRef<HTMLDivElement>(null)
  const offered = hub.receiptPrinters ?? []
  const ready = devicePrinter()
  const older = hub.status === 'connected' && hub.receiptPrinters === undefined
  async function test() {
    if (!ready || !page.current || busy) return
    setBusy(true); setNote(null)
    const picture = await receiptBitmap(page.current, ready.width).catch(() => null)
    const a = picture ? await askHub({ type: 'receipt.print', job: uuid(), printer: ready.id, ...picture }) : { ok: false }
    setBusy(false)
    setNote(a.ok ? okNote(t('Test page sent to {name}.', { name: ready.name })) : badNote(t('The printer did not answer. Check that it is on, has paper and is on the shop network, and that its address in Settings is right.')))
  }
  return (
    <div className="stack span2 card">
      <h2>{t('Receipt printer of this device')}</h2>
      <label className="field"><span>{t('Print receipts on')}</span>
        <select id="rprinter" value={id} onChange={(e) => { setId(e.target.value); choosePrinter(e.target.value); setNote(null) }}>
          <option value="">{t('The print dialog of this device')}</option>
          {offered.map((p) => <option key={p.id} value={p.id}>{p.name} · {p.width} mm{p.has_drawer ? ` · ${t('Cash drawer')}` : ''}</option>)}
          {id && !offered.some((p) => p.id === id) && <option value={id}>{t('The chosen printer (not reachable now)')}</option>}
        </select></label>
      <p className="muted small">{older ? t('The Branch Hub in this branch is an older version. Update it to print receipts straight on a printer.')
        : hub.status !== 'connected' ? t('Connect this device to the Branch Hub to print straight on a network printer and to open the cash drawer.')
          : !offered.length ? t('No receipt printer is set up for this branch yet. A manager adds them in Settings, under Receipt printers.')
            : t('Receipts go straight to this printer while the Branch Hub is connected. If the printer does not answer, the print dialog opens instead.')}</p>
      <label className="check"><input id="rprinter-auto" type="checkbox" disabled={!id} checked={auto && Boolean(id)} onChange={(e) => { setAuto(e.target.checked); setAutoPrint(e.target.checked) }} />{t('Print the receipt after each sale')}</label>
      <div className="row"><button type="button" id="rprinter-test" disabled={!ready || busy} onClick={() => void test()}>{t('Print a test page')}</button></div>
      <Msg note={note} />
      <div hidden>
        <div className="receipt" ref={page} style={{ fontFamily: fontStack(s.tenant?.settings?.receipt_font) }}>
          <div className="r-center"><strong className="r-big">{s.tenant?.name_ar || s.tenant?.name}</strong>{s.tenant?.name_ar && <div>{s.tenant.name}</div>}<div className="r-big">{t('Test page')}</div></div>
          <hr />
          <div className="r-row"><span>{t('Printer')}</span><span>{ready?.name}</span></div>
          <div className="r-row"><span>{t('Paper')}</span><span>{ready?.width} mm</span></div>
          <div className="r-row"><span>{t('Cash drawer')}</span><span>{ready?.has_drawer ? t('Yes') : t('No')}</span></div>
          <hr />
          <div className="r-center"><div>{new Date().toLocaleString(dateLocale())}</div></div>
        </div>
      </div>
    </div>
  )
}
