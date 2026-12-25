import { ARABIC_COUNTRIES, dateLocale, printLangs, tx, type PrintLangs } from '../lib/i18n'
import QRCode from 'qrcode'
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { askHub, devicePrinter } from '../lib/hub'
import { useT } from '../lib/i18n'
import { num } from '../lib/money'
import { receiptBitmap } from '../lib/receiptCanvas'
import { uuid } from '../lib/supabase'
import type { Branch, Tenant, Tender } from '../lib/types'

export interface ReceiptData {
  number: string
  doc_type: 'invoice' | 'credit_note'
  created_at: string
  lines: { name: string; qty: number; line_total: number; promo?: string }[]
  subtotal: number; tax_total: number; total: number; discount_total: number
  payments: { tender: Tender; amount: number; status?: string; method?: string }[]
  change?: number
  /** what the guest left for the staff: not part of the invoice total */
  tip?: { amount: number; tender: string } | null
  note?: string | null
  customer?: { name: string; phone?: string | null } | null
  cashier?: string
  offline?: boolean
  copy?: boolean
  links?: { token: string; amount: number }[]
  original_number?: string
  reason?: string | null
  /** paper chosen at print time; default = this device's setting. 'hub' = this device's own receipt printer, through the Branch Hub */
  paper?: '80' | '58' | 'a4' | 'hub'
}

/** ZATCA simplified-invoice QR payload (TLV, base64): seller, VAT no., timestamp, total, VAT. Phase 2 signing is server-side and not in this MVP. */
function zatcaTlv(seller: string, vatNo: string, iso: string, total: string, vat: string) {
  const enc = new TextEncoder()
  const parts = [seller, vatNo, iso, total, vat].map((v, i) => {
    const b = enc.encode(v)
    return Uint8Array.from([i + 1, b.length, ...b])
  })
  const all = Uint8Array.from(parts.flatMap((p) => [...p]))
  return btoa(String.fromCharCode(...all))
}

const TENDER_AR: Record<string, string> = { gift_card: 'بطاقة هدية', cod: 'الدفع عند الاستلام', loyalty: 'نقاط الولاء', package: 'من الباقة', deposit: 'العربون', platform: 'منصة توصيل', cash: 'نقدي', card: 'بطاقة', on_account: 'آجل', payment_link: 'رابط دفع', bank_transfer: 'تحويل', store_credit: 'رصيد', other: 'أخرى' }
const TENDER_EN: Record<string, string> = { gift_card: 'Gift card', cod: 'Cash on delivery', loyalty: 'Loyalty points', package: 'From package', deposit: 'Deposit', platform: 'Delivery platform', cash: 'Cash', card: 'Card', on_account: 'On account', payment_link: 'Payment link', bank_transfer: 'Bank transfer', store_credit: 'Store credit', other: 'Other' }

/** Receipt labels in the languages the business prints: English and Arabic together, one of them, the language of the app, or that language with English beside it. */
export const labeler = (langs: PrintLangs) => (en: string, ar: string) =>
  langs === 'en' ? en : langs === 'ar' ? ar : langs === 'ui' ? tx(en) : langs === 'ui_en' ? (tx(en) === en ? en : `${tx(en)} / ${en}`) : `${en} / ${ar}`

/** The tax line: the name the business gave its tax; the Arabic side keeps the generic word unless that name is itself Arabic. */
const taxNames = (tenant: Tenant) => { const n = tenant.settings?.tax_label || 'VAT'; return { en: n, ar: /[\u0600-\u06ff]/.test(n) ? n : 'الضريبة' } }
/** Free package (and a trial that has ended): receipts carry the product name. */
const branded = (tenant: Tenant) => tenant.plan === 'free' || (tenant.plan === 'trial' && new Date(tenant.trial_ends_at).getTime() < Date.now())
/** The document's name at the top: in the receipt's own language(s), like every other line. */
const heading = (langs: PrintLangs, en: string, ar: string) => {
  const up = (v: string) => v.toLocaleUpperCase(document.documentElement.lang || 'en')
  if (langs === 'en') return up(en)
  if (langs === 'ar') return ar
  if (langs === 'both') return `${up(en)} · ${ar}`
  return langs === 'ui' || tx(en) === en ? up(tx(en)) : `${up(tx(en))} · ${up(en)}`
}
/** Does the receipt print Arabic? Its own languages say so. */
const printsArabic = (langs: PrintLangs) => langs === 'both' || langs === 'ar' || ((langs === 'ui' || langs === 'ui_en') && document.documentElement.lang === 'ar')
/**
 * The shop's two names on paper. A receipt that prints Arabic leads with the Arabic name, as always.
 * One printed in other languages leads with the other name; the Arabic name stays under it for a business in an
 * Arabic-speaking country (the careful choice for tax invoices there, as it always printed), and is left out elsewhere.
 */
const paperNames = (langs: PrintLangs, tenant: Tenant): [string, string | null] => {
  if (!tenant.name_ar) return [tenant.name, null]
  if (printsArabic(langs)) return [tenant.name_ar, tenant.name]
  return [tenant.name, ARABIC_COUNTRIES.has(tenant.country_code) ? tenant.name_ar : null]
}
const thanks = (langs: PrintLangs) => {
  if (langs === 'en') return 'Thank you'
  if (langs === 'ar') return 'شكراً لزيارتكم'
  if (langs === 'both') return 'شكراً لزيارتكم · Thank you'
  const n = tx('Thank you')
  return langs === 'ui' || n === 'Thank you' ? n : `${n} · Thank you`
}

/** Bilingual thermal receipt (58/80 mm). Printing goes through the OS print dialog, so any installed printer works. */
export function Receipt({ data, tenant, branch }: { data: ReceiptData; tenant: Tenant; branch: Branch | null }) {
  const d = tenant.currency_decimals
  const st = tenant.settings ?? {}
  const langs = printLangs(tenant)
  const L = labeler(langs)
  const TX = taxNames(tenant)
  const [qr, setQr] = useState<string | null>(null)
  /** false while the code picture is still being drawn: a printer must not get the receipt without it */
  const [ready, setReady] = useState(false)
  useEffect(() => {
    if (tenant.country_code !== 'SA' || !tenant.tax_number || data.offline) { setQr(null); setReady(true); return }
    setReady(false)
    const payload = zatcaTlv(tenant.name_ar || tenant.name, tenant.tax_number, new Date(data.created_at).toISOString(), num(data.total, d), num(data.tax_total, d))
    QRCode.toDataURL(payload, { margin: 0, width: 160 }).then(setQr).catch(() => setQr(null)).finally(() => setReady(true))
  }, [tenant, data, d])
  const isCn = data.doc_type === 'credit_note'
  const shop = paperNames(langs, tenant)
  if (data.paper === 'a4') return <A4Invoice data={data} tenant={tenant} branch={branch} qr={qr} />
  return (
    <div className={`receipt rf-${st.receipt_font_size ?? 'm'}`} data-pending={ready ? undefined : ''} style={{ fontFamily: fontStack(st.receipt_font) }}>
      <div className="r-center">
        {st.logo_show !== false && (st.logo_mono_url || tenant.logo_url) && (
          <img className={`r-logo r-logo-${st.logo_size ?? 'm'}`} src={st.logo_mono_url || tenant.logo_url!} data-full={tenant.logo_url ?? undefined} alt="" />
        )}
        <strong className="r-big">{shop[0]}</strong>
        {shop[1] && <div>{shop[1]}</div>}
        {branch && <div>{(printsArabic(langs) && branch.name_ar) || branch.name}</div>}
        {st.receipt_address && <div className="r-pre">{st.receipt_address}</div>}
        {st.receipt_phones && <div>☎ {st.receipt_phones}</div>}
        {st.receipt_cr && <div>{L('CR', 'س.ت')}: {st.receipt_cr}</div>}
        {tenant.tax_number && <div>{L('Tax no.', 'الرقم الضريبي')}: {tenant.tax_number}</div>}
        {st.receipt_header && <div className="r-pre">{st.receipt_header}</div>}
        <div className="r-big">{isCn ? heading(langs, 'Credit note', 'إشعار دائن') : tenant.tax_number ? heading(langs, 'Simplified tax invoice', 'فاتورة ضريبية مبسطة') : heading(langs, 'Receipt', 'إيصال')}</div>
        {data.copy && <div className="r-big">*** {heading(langs, 'COPY', 'نسخة')} ***</div>}
        {data.offline && <div>OFFLINE · بانتظار المزامنة</div>}
      </div>
      <div className="r-row"><span>{data.number}</span><span>{new Date(data.created_at).toLocaleString(dateLocale())}</span></div>
      {data.original_number && <div className="r-row"><span>{L('Ref', 'مرجع')}</span><span>{data.original_number}</span></div>}
      {data.reason && <div className="r-row"><span>{L('Reason', 'السبب')}</span><span>{data.reason}</span></div>}
      {data.customer && <div className="r-row"><span>{data.customer.name}</span><span>{data.customer.phone}</span></div>}
      {data.cashier && <div className="r-row"><span>{L('Cashier', 'الكاشير')}</span><span>{data.cashier}</span></div>}
      {data.note && <div className="r-note">{data.note}</div>}
      <hr />
      {data.lines.map((l, i) => (
        <div key={i} className="r-line"><span>{l.name === 'Service charge' ? L('Service charge', 'رسوم الخدمة') : l.name}{l.promo && <small className="r-promo"> · {l.promo}</small>}</span><span>{Number(l.qty)} ×</span><span>{num(l.line_total, d)}</span></div>
      ))}
      <hr />
      {data.discount_total > 0 && <div className="r-row"><span>{L('Discount', 'الخصم')}</span><span>{num(data.discount_total, d)}</span></div>}
      <div className="r-row"><span>{L('Subtotal before tax', 'المجموع قبل الضريبة')}</span><span>{num(data.subtotal, d)}</span></div>
      <div className="r-row"><span>{L(TX.en, TX.ar)}</span><span>{num(data.tax_total, d)}</span></div>
      <div className="r-row r-big"><span>{L('TOTAL', 'الإجمالي')} {tenant.currency}</span><span>{num(data.total, d)}</span></div>
      <hr />
      {data.payments.map((p, i) => (
        <div key={i} className="r-row"><span>{p.method ? p.method : L(TENDER_EN[p.tender] ?? p.tender, TENDER_AR[p.tender] ?? p.tender)}{p.status === 'pending' ? ` (${L('pending', 'معلّق')})` : ''}</span><span>{num(Math.abs(p.amount), d)}</span></div>
      ))}
      {!!data.tip && data.tip.amount > 0 && <div className="r-row" id="r-tip"><span>{L('Tip', 'إكرامية')} · {L(TENDER_EN[data.tip.tender as Tender] ?? data.tip.tender, TENDER_AR[data.tip.tender as Tender] ?? data.tip.tender)}</span><span>{num(data.tip.amount, d)}</span></div>}
      {!!data.change && data.change > 0 && <div className="r-row r-big"><span>{L('Change', 'الباقي')}</span><span>{num(data.change, d)}</span></div>}
      {qr && <div className="r-center"><img src={qr} alt="ZATCA QR" width={140} height={140} /></div>}
      {st.receipt_terms && <><hr /><div className="r-pre r-terms">{st.receipt_terms}</div></>}
      <div className="r-center small r-pre">{st.receipt_footer || thanks(langs)}</div>
      {st.receipt_website && <div className="r-center small">{st.receipt_website}</div>}
      {branded(tenant) && <div className="r-center small r-brand">Powered by Z Trust</div>}
    </div>
  )
}

/**
 * Prints a receipt. With a receipt printer chosen for this device and the Branch Hub connected, it goes straight to that printer;
 * otherwise, and whenever the printer does not answer, it opens the system print dialog as before.
 */
export function PrintReceipt({ data, tenant, branch, onDone }: { data: ReceiptData; tenant: Tenant; branch: Branch | null; onDone: () => void }) {
  const { t } = useT()
  const [printer] = useState(() => (data.paper === undefined || data.paper === 'hub' ? devicePrinter() : null))
  const [width] = useState(() => (printer ? String(printer.width) : data.paper && data.paper !== 'hub' ? data.paper : (() => { try { return localStorage.getItem('zt.paper') || '80' } catch { return '80' } })()))
  const [dialog, setDialog] = useState(!printer)
  const root = useRef<HTMLDivElement>(null)
  const job = useRef(uuid())
  useEffect(() => {
    if (dialog || !printer) return
    let live = true
    const id = window.setTimeout(async () => {
      // wait for the code picture of the receipt; without it after 4 seconds, the dialog shows what would print
      for (let i = 0; i < 40 && live && root.current?.querySelector('.receipt[data-pending]'); i++) await new Promise((r) => setTimeout(r, 100))
      const paper = root.current?.querySelector<HTMLElement>('.receipt:not([data-pending])')
      const picture = paper ? await receiptBitmap(paper, printer.width).catch(() => null) : null
      const answer = picture ? await askHub({ type: 'receipt.print', job: job.current, printer: printer.id, ...picture }) : { ok: false }
      if (!live) return
      if (answer.ok) onDone(); else setDialog(true)
    }, 250)
    return () => { live = false; clearTimeout(id) }
  }, [dialog, printer, onDone])
  useEffect(() => {
    if (!dialog) return
    document.documentElement.dataset.paper = width
    // the page size follows the chosen paper (Chrome, Edge and Firefox use it; Safari prints with its own page setup)
    const style = document.createElement('style')
    style.textContent = width === 'a4' ? '@page { size: A4; margin: 12mm }' : `@page { size: ${width}mm auto; margin: 0 }`
    document.head.appendChild(style)
    const after = () => onDone()
    window.addEventListener('afterprint', after)
    const id = window.setTimeout(() => window.print(), 250)
    return () => { clearTimeout(id); window.removeEventListener('afterprint', after); style.remove() }
  }, [onDone, width, dialog])
  return createPortal(<div id="print-root" ref={root} aria-label={t('Receipt')}><Receipt data={data} tenant={tenant} branch={branch} /></div>, document.body)
}

export const tenderLabel = (tender: string, lang: string) => (lang === 'ar' ? TENDER_AR[tender] : TENDER_EN[tender] ? tx(TENDER_EN[tender]) : undefined) ?? tender

/** Receipt fonts. Arabic-capable families are loaded from Google Fonts (and cached for offline use by the app). */
export const RECEIPT_FONTS: { key: string; label: string; stack: string }[] = [
  { key: 'plex-mono', label: 'IBM Plex Mono', stack: '"IBM Plex Mono", "IBM Plex Sans Arabic", ui-monospace, monospace' },
  { key: 'plex-arabic', label: 'IBM Plex Sans Arabic', stack: '"IBM Plex Sans Arabic", system-ui, sans-serif' },
  { key: 'cairo', label: 'Cairo', stack: 'Cairo, "IBM Plex Sans Arabic", system-ui, sans-serif' },
  { key: 'tajawal', label: 'Tajawal', stack: 'Tajawal, "IBM Plex Sans Arabic", system-ui, sans-serif' },
  { key: 'naskh', label: 'Noto Naskh Arabic', stack: '"Noto Naskh Arabic", "IBM Plex Sans Arabic", serif' },
  { key: 'courier', label: 'Courier (printer style)', stack: '"Courier New", Courier, "IBM Plex Sans Arabic", monospace' },
]
export const fontStack = (key?: string) => (RECEIPT_FONTS.find((f) => f.key === key) ?? RECEIPT_FONTS[0]).stack

/** A4 tax invoice: the same document as the thermal receipt, laid out for a laser printer or a PDF. */
function A4Invoice({ data, tenant, branch, qr }: { data: ReceiptData; tenant: Tenant; branch: Branch | null; qr: string | null }) {
  const d = tenant.currency_decimals
  const st = tenant.settings ?? {}
  const langs = printLangs(tenant)
  const L = labeler(langs)
  const TX = taxNames(tenant)
  const isCn = data.doc_type === 'credit_note'
  return (
    <div className="a4" style={{ fontFamily: fontStack(!st.receipt_font || st.receipt_font === 'plex-mono' || st.receipt_font === 'courier' ? 'plex-arabic' : st.receipt_font) }}>
      <header className="a4-head">
        <div className="a4-from">
          {st.logo_show !== false && tenant.logo_url && <img className="a4-logo" src={tenant.logo_url} alt="" />}
          <div><strong>{tenant.name}</strong>{tenant.name_ar && (printsArabic(langs) || ARABIC_COUNTRIES.has(tenant.country_code)) && <div dir="rtl">{tenant.name_ar}</div>}
            {branch && <div>{branch.name}</div>}{st.receipt_address && <div className="r-pre">{st.receipt_address}</div>}
            {st.receipt_phones && <div>☎ {st.receipt_phones}</div>}{st.receipt_cr && <div>{L('CR', 'س.ت')}: {st.receipt_cr}</div>}
            {tenant.tax_number && <div>{L('Tax no.', 'الرقم الضريبي')}: {tenant.tax_number}</div>}</div>
        </div>
        <div className="a4-title">
          <h1>{isCn ? heading(langs, 'Credit note', 'إشعار دائن') : tenant.tax_number ? heading(langs, 'Tax invoice', 'فاتورة ضريبية') : heading(langs, 'Invoice', 'فاتورة')}</h1>
          <table><tbody>
            <tr><th>{L('No.', 'الرقم')}</th><td>{data.number}</td></tr>
            <tr><th>{L('Date', 'التاريخ')}</th><td>{new Date(data.created_at).toLocaleString(dateLocale())}</td></tr>
            {data.original_number && <tr><th>{L('Ref', 'مرجع')}</th><td>{data.original_number}</td></tr>}
            {data.cashier && <tr><th>{L('Cashier', 'الكاشير')}</th><td>{data.cashier}</td></tr>}
          </tbody></table>
        </div>
      </header>
      {data.note && <p className="a4-note">{data.note}</p>}
      {data.customer && <section className="a4-to"><b>{L('Bill to', 'العميل')}</b><div>{data.customer.name}</div>{data.customer.phone && <div>{data.customer.phone}</div>}</section>}
      <table className="a4-lines">
        <thead><tr><th>#</th><th>{L('Item', 'الصنف')}</th><th className="num">{L('Qty', 'الكمية')}</th><th className="num">{L('Amount', 'المبلغ')} ({tenant.currency})</th></tr></thead>
        <tbody>{data.lines.map((l, i) => <tr key={i}><td>{i + 1}</td><td>{l.name === 'Service charge' ? L('Service charge', 'رسوم الخدمة') : l.name}{l.promo && <small className="r-promo"> · {l.promo}</small>}</td><td className="num">{Number(l.qty)}</td><td className="num">{num(l.line_total, d)}</td></tr>)}</tbody>
      </table>
      <div className="a4-bottom">
        <div>{qr && <img src={qr} alt="ZATCA QR" width={120} height={120} />}
          {data.payments.map((p, i) => <div key={i} className="small">{p.method ? p.method : L(TENDER_EN[p.tender] ?? p.tender, TENDER_AR[p.tender] ?? p.tender)}: {num(Math.abs(p.amount), d)}</div>)}</div>
        <table className="a4-totals"><tbody>
          {data.discount_total > 0 && <tr><th>{L('Discount', 'الخصم')}</th><td>{num(data.discount_total, d)}</td></tr>}
          <tr><th>{L('Subtotal before tax', 'المجموع قبل الضريبة')}</th><td>{num(data.subtotal, d)}</td></tr>
          <tr><th>{L(TX.en, TX.ar)}</th><td>{num(data.tax_total, d)}</td></tr>
          <tr className="grand"><th>{L('TOTAL', 'الإجمالي')} {tenant.currency}</th><td>{num(data.total, d)}</td></tr>
        </tbody></table>
      </div>
      {st.receipt_terms && <footer className="a4-terms r-pre">{st.receipt_terms}</footer>}
      <p className="a4-thanks">{st.receipt_footer || thanks(langs)}{st.receipt_website ? ` · ${st.receipt_website}` : ''}</p>
      {branded(tenant) && <p className="a4-thanks r-brand">Powered by Z Trust</p>}
    </div>
  )
}
