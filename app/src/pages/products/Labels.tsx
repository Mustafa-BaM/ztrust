import { useEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import { Modal } from '../../components/ui'
import { barRuns, barsFor, newStoreBarcode, type Bars } from '../../lib/barcode'
import { useT } from '../../lib/i18n'
import { fmt } from '../../lib/money'
import { useSession } from '../../lib/session'
import { supabase } from '../../lib/supabase'
import type { Item } from '../../lib/types'

/** Label stock: a roll (one label per page) or an A4 sheet of labels laid out in a grid, all in millimetres. */
interface Stock { id: string; name: string; w: number; h: number; sheet?: { cols: number; rows: number; gapX: number; gapY: number; left: number; top: number } }
const STOCKS: Stock[] = [
  { id: '50x25', name: '50 × 25 mm', w: 50, h: 25 },
  { id: '40x30', name: '40 × 30 mm', w: 40, h: 30 },
  { id: '38x25', name: '38 × 25 mm', w: 38, h: 25 },
  { id: '58x40', name: '58 × 40 mm', w: 58, h: 40 },
  { id: 'a4-24', name: 'A4 · 24 × (63.5 × 33.9 mm)', w: 63.5, h: 33.9, sheet: { cols: 3, rows: 8, gapX: 2.54, gapY: 0, left: 7.21, top: 12.9 } },
  { id: 'a4-65', name: 'A4 · 65 × (38.1 × 21.2 mm)', w: 38.1, h: 21.2, sheet: { cols: 5, rows: 13, gapX: 2.54, gapY: 0, left: 4.67, top: 10.7 } },
]
type NameMode = 'en' | 'ar' | 'both' | 'none'
interface Opts { stock: string; name: NameMode; price: boolean; shop: boolean }
const load = (): Opts => { try { return { stock: '50x25', name: 'en', price: true, shop: false, ...JSON.parse(localStorage.getItem('zt.labels') ?? '{}') } } catch { return { stock: '50x25', name: 'en', price: true, shop: false } } }

/** One barcode as crisp bars that stretch to the width they are given. */
export function BarcodeSvg({ bars, height }: { bars: Bars; height: string }) {
  const total = bars.bits.length + bars.quiet * 2
  return (
    <svg className="bc" viewBox={`0 0 ${total} 10`} preserveAspectRatio="none" style={{ height }} shapeRendering="crispEdges" role="img" aria-label={bars.text}>
      {barRuns(bars.bits).map(([x, w]) => <rect key={x} x={x + bars.quiet} y={0} width={w} height={10} fill="#000" />)}
    </svg>
  )
}

/** Shelf and product labels with a barcode: which products, how many of each, on which label paper. */
export function LabelsDialog({ items, stock, onClose, onChanged }: { items: Item[]; stock: Record<string, number>; onClose: () => void; onChanged: () => void }) {
  const { t, lang } = useT()
  const s = useSession()
  const tn = s.tenant!
  const [o, setO] = useState<Opts>(load)
  const set = (patch: Partial<Opts>) => setO((cur) => { const next = { ...cur, ...patch }; try { localStorage.setItem('zt.labels', JSON.stringify(next)) } catch { /* ignore */ } return next })
  const stockDef = STOCKS.find((x) => x.id === o.stock) ?? STOCKS[0]
  // what is sold and can carry a label: not ingredients, not the parent of variants
  const rows = useMemo(() => items.filter((i) => (i.item_type ?? 'standard') !== 'ingredient' && !i.is_template && i.is_active), [items])
  const [codes, setCodes] = useState<Record<string, string>>({})          // barcodes given in this dialog, before the list reloads
  const codeOf = (i: Item) => codes[i.id] ?? i.barcode ?? i.sku ?? ''
  const [copies, setCopies] = useState<Record<string, number>>({})
  const n = (i: Item) => copies[i.id] ?? 1
  const [printing, setPrinting] = useState(false)
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null)

  const without = rows.filter((i) => !codeOf(i))
  const unprintable = rows.filter((i) => codeOf(i) && !barsFor(codeOf(i)))
  const printable = rows.filter((i) => barsFor(codeOf(i)))
  const total = printable.reduce((a, i) => a + n(i), 0)
  // bars thinner than about 0.19 mm are not read reliably by shop scanners
  const tooFine = (i: Item) => { const b = barsFor(codeOf(i)); return !!b && (stockDef.w - 4) / (b.bits.length + b.quiet * 2) < 0.19 }
  const fine = printable.filter((i) => n(i) > 0 && tooFine(i))

  async function giveCodes() {
    if (busy || !without.length) return
    setBusy(true); setNote(null)
    const taken = new Set(items.map((i) => i.barcode).filter((x): x is string => !!x))
    const given: Record<string, string> = {}
    for (const i of without) {
      const code = newStoreBarcode(taken, tn.settings?.scale_prefix ?? undefined)
      const r = await supabase.from('items').update({ barcode: code }).eq('tenant_id', tn.id).eq('id', i.id).is('barcode', null).select('id')
      if (r.error) { setBusy(false); setCodes((c) => ({ ...c, ...given })); setNote({ ok: false, text: t('Could not save. Check the connection and try again.') }); onChanged(); return }
      if (r.data?.length) { taken.add(code); given[i.id] = code }
    }
    setCodes((c) => ({ ...c, ...given })); setBusy(false)
    setNote({ ok: true, text: t('Barcodes given: {n}', { n: Object.keys(given).length }) }); onChanged()
  }

  const labels = useMemo(() => printable.flatMap((i) => Array.from({ length: n(i) }, () => i)), [printable, copies])   // eslint-disable-line react-hooks/exhaustive-deps
  const priceText = (i: Item) => fmt(i.price, tn, lang)
  const label = (i: Item, key: number | string) => {
    const b = barsFor(codeOf(i))!
    const small = stockDef.h < 24
    return (
      <div className={`lbl ${small ? 'lbl-s' : ''}`} key={key} style={{ width: `${stockDef.w}mm`, height: `${stockDef.h}mm` }}>
        {o.shop && <div className="lbl-shop">{tn.name}</div>}
        {(o.name === 'en' || o.name === 'both' || (o.name === 'ar' && !i.name_ar)) && <div className="lbl-name">{i.name}</div>}
        {(o.name === 'ar' || o.name === 'both') && i.name_ar && <div className="lbl-name" dir="rtl">{i.name_ar}</div>}
        <BarcodeSvg bars={b} height={`${Math.max(6, stockDef.h * (small ? 0.34 : 0.38))}mm`} />
        <div className="lbl-code">{b.text}</div>
        {o.price && <div className="lbl-price">{priceText(i)}</div>}
      </div>)
  }

  return (
    <>
      <Modal title={t('Print barcode labels')} onClose={onClose} wide>
        <div className="stack">
          <div className="grid2">
            <label className="field"><span>{t('Label paper')}</span>
              <select id="lbl-stock" value={o.stock} onChange={(e) => set({ stock: e.target.value })}>
                <optgroup label={t('Label roll (one label at a time)')}>{STOCKS.filter((x) => !x.sheet).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</optgroup>
                <optgroup label={t('A4 sheet of labels')}>{STOCKS.filter((x) => x.sheet).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</optgroup>
              </select></label>
            <label className="field"><span>{t('Name on the label')}</span>
              <select id="lbl-name" value={o.name} onChange={(e) => set({ name: e.target.value as NameMode })}>
                <option value="en">{t('Name')}</option><option value="ar">{t('Arabic name')}</option><option value="both">{t('Both names')}</option><option value="none">{t('No name')}</option>
              </select></label>
            <label className="check"><input id="lbl-price" type="checkbox" checked={o.price} onChange={(e) => set({ price: e.target.checked })} />{t('Show the price')}</label>
            <label className="check"><input id="lbl-shop" type="checkbox" checked={o.shop} onChange={(e) => set({ shop: e.target.checked })} />{t('Show the business name')}</label>
          </div>
          {printable[0] && <div className="lbl-preview" aria-label={t('Preview')}>{label(printable.find((i) => n(i) > 0) ?? printable[0], 'preview')}</div>}
          <div className="row wrap">
            <span className="muted small">{t('Copies of each:')}</span>
            {[0, 1, 2, 5, 10].map((k) => <button key={k} type="button" className="ghost small" data-copies={k} onClick={() => setCopies(Object.fromEntries(printable.map((i) => [i.id, k])))}>{k}</button>)}
            <button type="button" className="ghost small" id="lbl-by-stock" onClick={() => setCopies(Object.fromEntries(printable.map((i) => [i.id, Math.min(500, Math.max(0, Math.floor(stock[i.id] ?? 0)))])))}>{t('As many as in stock')}</button>
          </div>
          <div className="table-wrap lbl-list"><table className="list">
            <thead><tr><th>{t('Name')}</th><th>{t('Barcode')}</th><th className="num">{t('Price')}</th><th className="num">{t('Labels')}</th></tr></thead>
            <tbody>
              {printable.map((i) => (
                <tr key={i.id}><td>{lang === 'ar' && i.name_ar ? i.name_ar : i.name}</td>
                  <td className="small" dir="ltr">{codeOf(i)} <span className="muted">· {barsFor(codeOf(i))!.kind}</span>{n(i) > 0 && tooFine(i) && <span className="pill warn" title={t('This code is long for this label: the bars may be too fine to scan. Choose a wider label.')}>{t('Too long')}</span>}</td>
                  <td className="num">{priceText(i)}</td>
                  <td className="num"><input className="qty-in" data-lbl={i.id} type="number" min={0} max={500} inputMode="numeric" aria-label={t('Labels')} value={n(i)}
                    onChange={(e) => setCopies({ ...copies, [i.id]: Math.min(500, Math.max(0, Math.floor(Number(e.target.value) || 0))) })} /></td></tr>))}
              {unprintable.map((i) => (
                <tr key={i.id} className="dim"><td>{lang === 'ar' && i.name_ar ? i.name_ar : i.name}</td><td className="small" colSpan={3}>{codeOf(i)} · {t('This code cannot be printed as a barcode (use digits and English letters, up to 30).')}</td></tr>))}
            </tbody>
          </table></div>
          {without.length > 0 && (
            <div className="row between wrap notice">
              <span>{t('Products in this list without a barcode: {n}', { n: without.length })}</span>
              <button type="button" id="lbl-give" disabled={busy} onClick={() => void giveCodes()}>{busy ? t('Please wait…') : t('Give them a barcode')}</button>
            </div>)}
          {fine.length > 0 && <p className="error small">{t('Long codes that may not scan on this label size: {n}. Choose a wider label.', { n: fine.length })}</p>}
          {note && <p className={note.ok ? 'muted' : 'error'}>{note.text}</p>}
          <p className="muted small">{stockDef.sheet ? t('In the print window choose A4, scale 100% (actual size) and no margins, or the labels will not line up with the sheet.') : t('In the print window choose your label printer and the paper size of the roll, with scale 100%.')}</p>
          <div className="row end">
            <button type="button" className="ghost" onClick={onClose}>{t('Close')}</button>
            <button type="button" id="lbl-print" className="primary" disabled={total === 0} onClick={() => setPrinting(true)}>{t('Print {n} labels', { n: total })}</button>
          </div>
        </div>
      </Modal>
      {printing && <LabelPrint stock={stockDef} onDone={() => setPrinting(false)}>{labels.map((i, k) => label(i, k))}</LabelPrint>}
    </>
  )
}

/** Sends the labels to the printer at the exact size of the label paper. */
function LabelPrint({ stock, onDone, children }: { stock: Stock; onDone: () => void; children: React.ReactNode[] }) {
  useEffect(() => {
    const prev = document.documentElement.dataset.paper
    document.documentElement.dataset.paper = 'label'
    const style = document.createElement('style')
    style.textContent = stock.sheet ? '@page { size: A4; margin: 0 }' : `@page { size: ${stock.w}mm ${stock.h}mm; margin: 0 }`
    document.head.appendChild(style)
    const after = () => onDone()
    window.addEventListener('afterprint', after)
    const id = window.setTimeout(() => window.print(), 250)
    return () => { clearTimeout(id); window.removeEventListener('afterprint', after); style.remove(); if (prev) document.documentElement.dataset.paper = prev; else delete document.documentElement.dataset.paper }
  }, [onDone, stock])
  const sh = stock.sheet
  if (!sh) return createPortal(<div id="print-root" className="lbl-roll">{children}</div>, document.body)
  const per = sh.cols * sh.rows
  const pages = Array.from({ length: Math.ceil(children.length / per) }, (_, p) => children.slice(p * per, (p + 1) * per))
  return createPortal(
    <div id="print-root" className="lbl-sheets">{pages.map((pg, p) => (
      <div className="lbl-sheet" key={p} style={{ padding: `${sh.top}mm 0 0 ${sh.left}mm`, gridTemplateColumns: `repeat(${sh.cols}, ${stock.w}mm)`, columnGap: `${sh.gapX}mm`, rowGap: `${sh.gapY}mm`, gridAutoRows: `${stock.h}mm` }}>{pg}</div>))}
    </div>, document.body)
}
