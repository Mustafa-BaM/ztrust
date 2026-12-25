import { tenderLabel } from '../../components/Receipt'
import { loc, rn } from '../../lib/i18n'
import { num } from '../../lib/money'
import * as R from '../../lib/reports'
import { partsIn, shopTz, today } from '../../lib/tz'
import type { Branch, Tenant } from '../../lib/types'

/**
 * One definition per report: who may open it, which filters it takes and how it is loaded.
 * Loaders return raw values (money in minor units, plain numbers, ISO days) so the table can sort,
 * total, export and print the same rows; nothing is formatted here.
 */
export type Cell = string | number | null
export type Row = Record<string, Cell>
/** dur: seconds, shown as m:ss; time: an instant, shown in the shop's time */
export type Kind = 'text' | 'money' | 'qty' | 'int' | 'pct' | 'day' | 'time' | 'dur'
export interface Col {
  key: string; label: string; kind: Kind
  /** false: nothing in the totals row; a function: a ratio worked out again from the summed columns */
  total?: false | ((sum: Record<string, number>) => number | null)
  /** how the raw value is written when it is not what its kind would show (hour of the day, "Never") */
  fmt?: (v: Cell) => string
}
export interface Sort { key: string; dir: 'asc' | 'desc' }
export interface Loaded { columns: Col[]; rows: Row[]; sort?: Sort; totals?: boolean; notes?: string[]; kitchen?: R.KitchenRow[] }
export type FilterId = 'cashier' | 'category' | 'tender'
export type GroupId = 'sales' | 'products' | 'people' | 'finance' | 'operations'
export interface Gate { can: (perm: string) => boolean; has: (feature: string) => boolean; tenant?: { settings?: { tips_enabled?: boolean } | null } | null }
export interface Ctx {
  t: (s: string, vars?: Record<string, string | number>) => string
  lang: string
  tenant: Tenant
  /** what this business calls its sales tax */
  tax: string
  costs: boolean
  range: R.Range
  cashier: string; category: string; tender: string
  opts: R.LoadOpts
  branches: Branch[]
}
export interface ReportDef {
  id: string; label: string; group: GroupId
  show: (s: Gate) => boolean
  /** part of a higher package: the owner sees it with a lock that leads to Subscription */
  locked?: { perm: string; want: string }
  filters?: FilterId[]
  /** false: the report shows the position now (or all time), the dates do not apply */
  period?: false
  /** true: the report covers the whole business, the branch does not apply */
  allBranches?: true
  load: (c: Ctx) => Promise<Loaded>
}

export const GROUPS: { id: GroupId; label: string }[] = [
  { id: 'sales', label: 'Sales' }, { id: 'products', label: 'Products' }, { id: 'people', label: 'People' },
  { id: 'finance', label: 'Finance' }, { id: 'operations', label: 'Operations' },
]
export const TENDERS = ['cash', 'card', 'bank_transfer', 'on_account', 'payment_link', 'store_credit', 'gift_card', 'loyalty', 'package', 'deposit', 'platform', 'cod', 'exchange', 'other']
export const tenderName = (tender: string | null, lang: string, t: Ctx['t']) => (!tender ? '—' : tender === 'exchange' ? t('Exchange') : tenderLabel(tender, lang))

// ---------------------------------------------------------------- showing, sorting and totalling raw values
export interface Fx { decimals: number; lang: string }
const nf = new Map<string, Intl.NumberFormat>()
const number = (lang: string, min: number, max: number) => {
  const k = `${lang}:${min}:${max}`
  let f = nf.get(k)
  if (!f) { f = new Intl.NumberFormat(loc(lang), { minimumFractionDigits: min, maximumFractionDigits: max }); nf.set(k, f) }
  return f
}
/** plain: for files (no thousands separators, nothing for an empty cell) */
export function cellText(col: Col, v: Cell, fx: Fx, plain = false): string {
  if (col.fmt) return plain ? col.fmt(v).replace(/\u200e/g, '') : col.fmt(v)
  if (v == null || v === '') return plain ? '' : '—'
  if (typeof v === 'string') return col.kind === 'time' ? stamp(v) : v
  switch (col.kind) {
    case 'money': return plain ? num(v, fx.decimals) : number(fx.lang, fx.decimals, fx.decimals).format(v / 10 ** fx.decimals)
    case 'qty': return plain ? String(Math.round(v * 1000) / 1000) : number(fx.lang, 0, 3).format(v)
    case 'int': return plain ? String(v) : number(fx.lang, 0, 0).format(v)
    case 'pct': return `${v}%`
    case 'dur': return R.mmss(v)
    default: return String(v)
  }
}
/** an instant as the shop's date and time */
const stamp = (iso: string) => { const p = partsIn(new Date(iso), shopTz()); return `${p.date} ${p.hhmm}` }
export const isNumeric = (c: Col) => c.kind !== 'text' && c.kind !== 'day' && c.kind !== 'time'

/** Empty cells stay at the end whichever way the column is sorted. */
export function sortRows(rows: Row[], sort: Sort | null, lang: string): Row[] {
  if (!sort) return rows
  const dir = sort.dir === 'asc' ? 1 : -1
  const text = new Intl.Collator(loc(lang), { numeric: true, sensitivity: 'base' })
  return [...rows].sort((a, b) => {
    const x = a[sort.key], y = b[sort.key]
    const ex = x == null || x === '', ey = y == null || y === ''
    if (ex || ey) return ex && ey ? 0 : ex ? 1 : -1
    return dir * (typeof x === 'number' && typeof y === 'number' ? x - y : text.compare(String(x), String(y)))
  })
}

/** Sums of the money, quantity and count columns; ratios are worked out again from those sums. */
export function totalsOf(cols: Col[], rows: Row[]): Row {
  const sum: Record<string, number> = {}
  for (const r of rows) for (const [k, v] of Object.entries(r)) if (typeof v === 'number') sum[k] = (sum[k] ?? 0) + v
  const out: Row = {}
  for (const c of cols) {
    if (c.total === false) out[c.key] = null
    else if (typeof c.total === 'function') out[c.key] = c.total(sum)
    else if (c.kind === 'money' || c.kind === 'int') out[c.key] = sum[c.key] ?? 0
    else if (c.kind === 'qty') out[c.key] = Math.round((sum[c.key] ?? 0) * 1000) / 1000
    else out[c.key] = null
  }
  return out
}

// ---------------------------------------------------------------- small helpers for the loaders
const n = (v: unknown) => Number(v ?? 0)
const pct = (part: number, whole: number) => (whole ? Math.round((part / whole) * 1000) / 10 : null)
const ratio = (part: string, whole: string) => (s: Record<string, number>) => pct(s[part] ?? 0, s[whole] ?? 0)
const local = (lang: string, en: string | null | undefined, ar: string | null | undefined) => (lang === 'ar' && ar ? ar : en ?? '')
/** some older views count a gift card or package sold as a sale; the page says so instead of showing two "sales" that differ without a word */
const VOUCHERS_IN = 'Gift cards and packages sold are counted as sales in this report, so its total can be higher than Sales by day.'
const PREPAID_NOTE = 'Gift cards and packages sold are money held for the customer. They are shown apart and are not counted in sales.'
/** the "gift cards and packages sold" column appears only when there is something in it */
const prepaid = (c: Ctx, rows: Row[]): { cols: Col[]; notes: string[] } =>
  rows.some((r) => r.prepaid) ? { cols: [{ key: 'prepaid', label: c.t('Gift cards and packages sold'), kind: 'money' }], notes: [c.t(PREPAID_NOTE)] } : { cols: [], notes: [] }
const branchCol = (c: Ctx): Col[] => (!c.range.branchId && c.branches.length > 1 ? [{ key: 'branch', label: c.t('Branch'), kind: 'text' }] : [])
const branchName = (c: Ctx, id: string | null) => { const b = c.branches.find((x) => x.id === id); return b ? local(c.lang, b.name, b.name_ar) : '' }
const STATUS: Record<string, string> = { captured: 'Received', pending: 'Waiting for payment', expired: 'Expired' }
const MOVE: Record<string, string> = { opening: 'Opening balance', sale: 'Sale', refund: 'Refund', adjustment: 'Adjustment', receipt: 'Goods received', count: 'Stock count',
  transfer_in: 'Transfer in', transfer_out: 'Transfer out', production: 'Production', supplier_return: 'Returned to supplier' }
const daysBetween = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000)
const money = (key: string, label: string, extra: Partial<Col> = {}): Col => ({ key, label, kind: 'money', ...extra })
const int = (key: string, label: string, extra: Partial<Col> = {}): Col => ({ key, label, kind: 'int', ...extra })
const qty = (key: string, label: string, extra: Partial<Col> = {}): Col => ({ key, label, kind: 'qty', ...extra })
const text = (key: string, label: string, extra: Partial<Col> = {}): Col => ({ key, label, kind: 'text', total: false, ...extra })

function expenses(by: 'account' | 'supplier' | 'cost_center') {
  return async (c: Ctx): Promise<Loaded> => {
    const data = await R.expenseRows(c.range, c.opts)
    const key = (x: R.ExpenseRow) => (by === 'account' ? x.account_id : by === 'supplier' ? x.supplier_id : x.cost_center_id) ?? ''
    const name = (x: R.ExpenseRow) => by === 'account' ? (x.account_code ? `${x.account_code} · ${rn(x.account_en, x.account_ar)}` : '—')
      : by === 'supplier' ? (x.supplier_id ? local(c.lang, x.supplier, x.supplier_ar) || c.t('Supplier') : c.t('No supplier'))
      : x.cost_center_id ? `${x.cost_center_code} · ${local(c.lang, x.cost_center, x.cost_center_ar)}` : c.t('No cost centre')
    const rows = R.rollup(data, key, ['count', 'amount', 'vat', 'total']).map((x) => ({ name: name(x), count: n(x.count), amount: n(x.amount), vat: n(x.vat), total: n(x.total) }))
    return {
      columns: [text('name', c.t(by === 'account' ? 'Account' : by === 'supplier' ? 'Supplier' : 'Cost centre')), int('count', c.t('Expenses')),
        money('amount', c.t('Before {tax}', { tax: c.tax })), money('vat', c.tax), money('total', c.t('Total'))],
      rows, sort: { key: 'total', dir: 'desc' }, notes: [c.t('Voided expenses are left out.')],
    }
  }
}

// ---------------------------------------------------------------- the reports
export const REPORTS: ReportDef[] = [
  // ------------------------------------------------ sales
  { id: 'branches', label: 'Branch comparison', group: 'sales', show: (s) => s.can('reports.branches'), locked: { perm: 'reports.branches', want: 'branch_compare' }, allBranches: true,
    load: async (c) => {
      const prev = R.previousRange(c.range.from, c.range.to)
      const [now, before] = await Promise.all([R.branchDays(c.range, c.opts), R.branchDays({ ...c.range, from: prev.from, to: prev.to }, c.opts)])
      const keys: (keyof R.BranchDay)[] = ['invoices', 'gross_sales', 'refunds', 'discounts', 'net_sales', 'net_ex_tax', 'cost']
      const cur = new Map(R.rollup(now, (x) => x.branch_id, keys).map((x) => [x.branch_id, x])), old = new Map(R.rollup(before, (x) => x.branch_id, keys).map((x) => [x.branch_id, x]))
      const all = [...cur.values()].reduce((a, x) => a + n(x.net_sales), 0)
      const signed = (v: Cell) => (v == null ? '—' : `\u200e${Number(v) > 0 ? '+' : ''}${v}%`)      // the mark keeps the sign in front in Arabic and Urdu
      // every open branch, and one closed since if it sold something in either period
      const listed = [...c.branches, ...[...old.values(), ...cur.values()].filter((x, i, l) => !c.branches.some((b) => b.id === x.branch_id) && l.findIndex((y) => y.branch_id === x.branch_id) === i)
        .map((x) => ({ id: x.branch_id, name: x.branch, name_ar: x.branch_ar, monthly_target: null }))]
      const rows: Row[] = listed.map((b) => {
        const x = cur.get(b.id), net = n(x?.net_sales), was = n(old.get(b.id)?.net_sales), target = b.monthly_target ? R.targetFor(b.monthly_target, c.range.from, c.range.to) : null
        return { branch: local(c.lang, b.name, b.name_ar), net, share: pct(net, all), was, change: was > 0 ? pct(net - was, was) : null, invoices: n(x?.invoices), avg: n(x?.invoices) ? Math.round(net / n(x?.invoices)) : null,
          discounts: n(x?.discounts), refunds: n(x?.refunds), ...(c.costs ? { exTax: n(x?.net_ex_tax), profit: n(x?.net_ex_tax) - n(x?.cost), margin: pct(n(x?.net_ex_tax) - n(x?.cost), n(x?.net_ex_tax)) } : {}),
          target, toward: target ? net : 0, reached: target ? pct(net, target) : null }
      })
      return {
        columns: [text('branch', c.t('Branch')), money('net', c.t('Net sales')), { key: 'share', label: c.t('Share of sales'), kind: 'pct', total: false }, money('was', c.t('Previous period')),
          { key: 'change', label: c.t('Growth'), kind: 'pct', fmt: signed, total: (s) => pct((s.net ?? 0) - (s.was ?? 0), s.was ?? 0) },
          money('target', c.t('Target')), { key: 'reached', label: c.t('Target reached'), kind: 'pct', total: ratio('toward', 'target') },
          ...(c.costs ? [money('profit', c.t('Gross profit')), { key: 'margin', label: c.t('Margin %'), kind: 'pct', total: ratio('profit', 'exTax') } as Col] : []),
          int('invoices', c.t('Invoices')), money('avg', c.t('Average per invoice'), { total: (s) => (s.invoices ? Math.round((s.net ?? 0) / s.invoices) : null) }),
          money('discounts', c.t('Discounts')), money('refunds', c.t('Refunds'))],
        rows, sort: { key: 'net', dir: 'desc' },
        notes: [c.t('The previous period is {from} → {to}.', prev), c.t('The target is the share of the monthly target that belongs to these days. Set it for each branch in Settings → Branches.')],
      }
    } },
  { id: 'daily', label: 'Sales by day', group: 'sales', show: () => true,
    load: async (c) => {
      const rows: Row[] = (await R.daily(c.range, c.opts)).map((x) => ({ day: x.day, invoices: n(x.invoices), gross: n(x.gross_sales), discounts: n(x.discounts), refunds: n(x.refunds),
        net: n(x.net_sales), tax: n(x.tax), prepaid: n(x.prepaid_sold) }))
      const p = prepaid(c, rows)
      return { columns: [{ key: 'day', label: c.t('Day'), kind: 'day' }, int('invoices', c.t('Invoices')), money('gross', c.t('Gross sales')), money('discounts', c.t('Discounts')),
        money('refunds', c.t('Refunds')), money('net', c.t('Net sales')), money('tax', c.tax), ...p.cols], rows, notes: p.notes }
    } },
  { id: 'hours', label: 'Sales by hour', group: 'sales', show: () => true, filters: ['cashier'],
    load: async (c) => {
      const data = R.rollup(await R.salesSlices(c.range, c.cashier, c.opts), (x) => String(x.hour), ['invoices', 'credit_notes', 'gross_sales', 'refunds', 'net_sales', 'tax', 'prepaid_sold'])
      const rows: Row[] = data.map((x) => ({ hour: n(x.hour), invoices: n(x.invoices), gross: n(x.gross_sales), refunds: n(x.refunds), net: n(x.net_sales), tax: n(x.tax),
        avg: x.invoices ? Math.round(n(x.net_sales) / n(x.invoices)) : null, prepaid: n(x.prepaid_sold) }))
      const p = prepaid(c, rows)
      return { columns: [{ key: 'hour', label: c.t('Hour'), kind: 'text', total: false, fmt: (v) => `${String(v).padStart(2, '0')}:00` }, int('invoices', c.t('Invoices')), money('gross', c.t('Gross sales')),
        money('refunds', c.t('Refunds')), money('net', c.t('Net sales')), money('tax', c.tax),
        money('avg', c.t('Average per invoice'), { total: (s) => (s.invoices ? Math.round((s.net ?? 0) / s.invoices) : null) }), ...p.cols],
        rows, sort: { key: 'hour', dir: 'asc' }, notes: p.notes }
    } },
  { id: 'weekdays', label: 'Sales by weekday', group: 'sales', show: () => true, filters: ['cashier'],
    load: async (c) => {
      const agg = new Map<number, { days: Set<string>; invoices: number; gross: number; refunds: number; net: number; tax: number; prepaid: number }>()
      for (const x of await R.salesSlices(c.range, c.cashier, c.opts)) {
        const a = agg.get(x.weekday) ?? { days: new Set<string>(), invoices: 0, gross: 0, refunds: 0, net: 0, tax: 0, prepaid: 0 }
        a.days.add(x.day); a.invoices += n(x.invoices); a.gross += n(x.gross_sales); a.refunds += n(x.refunds); a.net += n(x.net_sales); a.tax += n(x.tax); a.prepaid += n(x.prepaid_sold)
        agg.set(x.weekday, a)
      }
      // 1 January 2024 was a Monday, weekday 1
      const dayName = new Intl.DateTimeFormat(loc(c.lang), { weekday: 'long', timeZone: 'UTC' })
      const rows: Row[] = [...agg.entries()].map(([wd, a]) => ({ weekday: wd, days: a.days.size, invoices: a.invoices, gross: a.gross, refunds: a.refunds, net: a.net, tax: a.tax,
        perDay: Math.round(a.net / a.days.size), prepaid: a.prepaid }))
      const p = prepaid(c, rows)
      return { columns: [{ key: 'weekday', label: c.t('Weekday'), kind: 'text', total: false, fmt: (v) => dayName.format(new Date(Date.UTC(2024, 0, n(v)))) }, int('days', c.t('Days with sales')),
        int('invoices', c.t('Invoices')), money('gross', c.t('Gross sales')), money('refunds', c.t('Refunds')), money('net', c.t('Net sales')), money('tax', c.tax),
        money('perDay', c.t('Average per day'), { total: (s) => (s.days ? Math.round((s.net ?? 0) / s.days) : null) }), ...p.cols],
        rows, sort: { key: 'weekday', dir: 'asc' }, notes: p.notes }
    } },
  { id: 'categories', label: 'Sales by category', group: 'sales', show: () => true,
    load: async (c) => {
      const data = R.rollup(await R.categorySales(c.range, c.opts), (x) => x.category_id ?? '', ['qty', 'gross_sales', 'refunds', 'net_sales', 'net_ex_tax', 'tax', 'discounts', 'prepaid_sold', 'cost'])
      const all = data.reduce((a, x) => a + n(x.net_sales), 0)
      const rows: Row[] = data.map((x) => ({ category: x.category_id ? local(c.lang, x.category, x.category_ar) : c.t('No category'), qty: n(x.qty), gross: n(x.gross_sales), discounts: n(x.discounts),
        refunds: n(x.refunds), net: n(x.net_sales), share: pct(n(x.net_sales), all), tax: n(x.tax), prepaid: n(x.prepaid_sold),
        ...(c.costs && x.cost != null ? { cost: n(x.cost), margin: n(x.net_ex_tax) - n(x.cost), exTax: n(x.net_ex_tax), marginPct: pct(n(x.net_ex_tax) - n(x.cost), n(x.net_ex_tax)) } : {}) }))
      const p = prepaid(c, rows)
      return { columns: [text('category', c.t('Category')), qty('qty', c.t('Qty')), money('gross', c.t('Gross sales')), money('discounts', c.t('Discounts')), money('refunds', c.t('Refunds')),
        money('net', c.t('Net sales')), { key: 'share', label: c.t('Share of sales'), kind: 'pct', total: (s) => (s.net ? 100 : null) }, money('tax', c.tax),
        ...(c.costs ? [money('cost', c.t('Cost')), money('margin', c.t('Margin')), { key: 'marginPct', label: c.t('Margin %'), kind: 'pct', total: ratio('margin', 'exTax') } as Col] : []), ...p.cols],
        rows, sort: { key: 'net', dir: 'desc' }, notes: [c.t('Discounts here are the ones given on the line. Price changes made at the till are counted in the report by cashier.'), ...p.notes] }
    } },
  { id: 'customers', label: 'Sales by customer', group: 'sales', show: () => true,
    load: async (c) => {
      const data = R.rollup(await R.customerSales(c.range, c.opts), (x) => x.customer_id ?? '', ['invoices', 'credit_notes', 'gross_sales', 'refunds', 'net_sales', 'tax', 'prepaid_sold', 'unpaid'])
      const rows: Row[] = data.map((x) => ({ customer: x.customer_id ? x.customer ?? '—' : c.t('Walk-in customer'), phone: x.phone ?? '', invoices: n(x.invoices), gross: n(x.gross_sales), refunds: n(x.refunds),
        net: n(x.net_sales), tax: n(x.tax), prepaid: n(x.prepaid_sold), unpaid: n(x.unpaid) }))
      const p = prepaid(c, rows)
      return { columns: [text('customer', c.t('Customer')), text('phone', c.t('Phone')), int('invoices', c.t('Invoices')), money('gross', c.t('Gross sales')), money('refunds', c.t('Refunds')),
        money('net', c.t('Net sales')), money('tax', c.tax), ...p.cols, money('unpaid', c.t('Still unpaid'))],
        rows, sort: { key: 'net', dir: 'desc' }, notes: [c.t('Still unpaid: what is left to pay on the invoices of this period, after refunds to the account.'), ...p.notes] }
    } },
  { id: 'channels', label: 'Sales channels', group: 'sales', show: (s) => s.has('delivery'),
    load: async (c) => ({ columns: [text('channel', c.t('Channel')), int('orders', c.t('Orders')), money('net', c.t('Net sales'))],
      rows: (await R.channelSales(c.range, c.opts)).map((x) => ({ channel: x.channel === 'In store' ? c.t('In store') : x.channel, orders: n(x.orders), net: n(x.net_sales) })),
      notes: [c.t(VOUCHERS_IN)] }) },
  { id: 'promotions', label: 'Promotions', group: 'sales', show: (s) => s.has('promotions'),
    load: async (c) => ({ columns: [text('promotion', c.t('Promotion')), int('invoices', c.t('Invoices')), qty('qty', c.t('Qty')), money('discount', c.t('Given away')), money('net', c.t('Net sales'))],
      rows: (await R.promoSales(c.range, c.opts)).map((x) => ({ promotion: x.promotion, invoices: n(x.invoices), qty: n(x.qty), discount: n(x.discount), net: n(x.net_sales) })) }) },
  { id: 'refunds', label: 'Refund list', group: 'sales', show: () => true, filters: ['cashier', 'tender'],
    load: async (c) => {
      const rows: Row[] = (await R.refundList(c.range, { cashier: c.cashier, tender: c.tender }, c.opts)).map((x) => ({ time: x.created_at, number: x.number, invoice: x.original_number ?? '', branch: branchName(c, x.branch_id),
        customer: x.customer ?? '', cashier: x.cashier, approved: x.approved_by_name, reason: x.reason ?? '', tender: tenderName(x.tender, c.lang, c.t), total: n(x.total), tax: n(x.tax), prepaid: n(x.prepaid) }))
      return { columns: [{ key: 'time', label: c.t('Time'), kind: 'time' }, text('number', c.t('Credit note')), text('invoice', c.t('Invoice')), ...branchCol(c), text('customer', c.t('Customer')), text('cashier', c.t('Cashier')),
        text('approved', c.t('Approved by')), text('reason', c.t('Reason')), text('tender', c.t('Refunded to')), money('total', c.t('Amount')), money('tax', c.tax),
        ...(rows.some((r) => r.prepaid) ? [money('prepaid', c.t('Of which gift cards and packages'))] : [])], rows }
    } },

  // ------------------------------------------------ products
  { id: 'items', label: 'Items', group: 'products', show: () => true,
    load: async (c) => ({
      columns: [text('name', c.t('Item')), qty('qty', c.t('Qty')), money('total', c.t('Sales')), money('net', c.t('Net')),
        ...(c.costs ? [money('cost', c.t('Cost')), money('margin', c.t('Margin')), { key: 'marginPct', label: c.t('Margin %'), kind: 'pct', total: ratio('margin', 'net') } as Col] : [])],
      rows: (await R.itemSales(c.range, c.opts)).map((x) => ({ name: x.name, qty: n(x.qty), total: n(x.total), net: n(x.net),
        ...(c.costs ? { cost: n(x.cost), margin: n(x.net) - n(x.cost), marginPct: pct(n(x.net) - n(x.cost), n(x.net)) } : {}) })),
      notes: [c.t(VOUCHERS_IN)],
    }) },
  { id: 'menu', label: 'Menu engineering', group: 'products', show: (s) => s.can('reports.costs'),
    load: async (c) => {
      // Kasavana & Smith: popular = sold more than 70% of an equal share; profitable = margin per unit above the average
      const it = (await R.itemSales(c.range, c.opts)).filter((x) => x.item_id && Number(x.qty) > 0)   // menu items only (not fees or open lines)
      const totQty = it.reduce((a, x) => a + Number(x.qty), 0), totMargin = it.reduce((a, x) => a + x.net - x.cost, 0)
      const popLine = it.length ? (totQty / it.length) * 0.7 : 0, avgMargin = totQty ? totMargin / totQty : 0
      const cls = (x: R.ItemRow) => { const pop = Number(x.qty) >= popLine, prof = (x.net - x.cost) / Number(x.qty) >= avgMargin
        return pop && prof ? ['Star', 'Keep it prominent; protect quality and price.'] : pop ? ['Plowhorse', 'Popular but thin: raise the price a little or lower its cost.']
          : prof ? ['Puzzle', 'Profitable but slow: promote it, move it up the menu, rename it.'] : ['Dog', 'Consider replacing or removing it.'] }
      return {
        columns: [text('name', c.t('Item')), qty('qty', c.t('Qty')), money('net', c.t('Net sales')),
          money('unit', c.t('Margin per unit'), { total: (s) => (s.qty ? Math.round((s.margin ?? 0) / s.qty) : null) }), money('margin', c.t('Total margin')), text('cls', c.t('Class')), text('advice', c.t('What to do'))],
        rows: it.map((x) => { const [k, advice] = cls(x)
          return { name: x.name, qty: n(x.qty), net: n(x.net), unit: Math.round((x.net - x.cost) / Number(x.qty)), margin: n(x.net) - n(x.cost), cls: c.t(k), advice: c.t(advice) } }),
        sort: { key: 'margin', dir: 'desc' },
      }
    } },
  { id: 'brands', label: 'Brands', group: 'products', show: () => true,
    load: async (c) => {
      const [it, br, its] = await Promise.all([R.itemSales(c.range, c.opts), R.fetchAll<{ id: string; name: string }>('brands', 'id, name', (q) => q.eq('tenant_id', c.tenant.id), ['id'], c.opts),
        R.fetchAll<{ id: string; brand_id: string }>('items', 'id, brand_id', (q) => q.eq('tenant_id', c.tenant.id).not('brand_id', 'is', null), ['id'], c.opts)])
      const brandOf = new Map(its.map((x) => [x.id, x.brand_id])), names = new Map(br.map((x) => [x.id, x.name]))
      const agg = new Map<string, { qty: number; net: number; cost: number }>()
      for (const x of it) { const k = (x.item_id && brandOf.get(x.item_id)) || ''; const a = agg.get(k) ?? { qty: 0, net: 0, cost: 0 }; a.qty += n(x.qty); a.net += n(x.net); a.cost += n(x.cost); agg.set(k, a) }
      return { columns: [text('brand', c.t('Brand')), qty('qty', c.t('Qty')), money('net', c.t('Net sales')), ...(c.costs ? [money('margin', c.t('Margin'))] : [])],
        rows: [...agg.entries()].map(([k, a]) => ({ brand: k ? names.get(k) ?? '—' : c.t('No brand'), qty: a.qty, net: a.net, ...(c.costs ? { margin: a.net - a.cost } : {}) })), sort: { key: 'net', dir: 'desc' },
        notes: [c.t(VOUCHERS_IN)] }
    } },
  { id: 'item_discounts', label: 'Discounts and refunds by item', group: 'products', show: () => true, filters: ['category'],
    load: async (c) => {
      const data = R.rollup(await R.itemDiscounts(c.range, c.category, c.opts), (x) => x.item_id ?? x.name, ['qty_sold', 'sales', 'discount', 'promo_discount', 'refund_qty', 'refunds'])
      const rows: Row[] = data.filter((x) => n(x.discount) || n(x.promo_discount) || n(x.refunds) || n(x.refund_qty)).map((x) => ({ name: local(c.lang, x.name, x.name_ar), sold: n(x.qty_sold), sales: n(x.sales),
        discount: n(x.discount), promo: n(x.promo_discount), refundQty: n(x.refund_qty), refunds: n(x.refunds), refundPct: pct(n(x.refunds), n(x.sales)) }))
      return { columns: [text('name', c.t('Item')), qty('sold', c.t('Qty sold')), money('sales', c.t('Sales')), money('discount', c.t('Discounts')), money('promo', c.t('Promotions')),
        qty('refundQty', c.t('Qty refunded')), money('refunds', c.t('Refunds')), { key: 'refundPct', label: c.t('Refunded share'), kind: 'pct', total: ratio('refunds', 'sales') }],
        rows, sort: { key: 'refunds', dir: 'desc' },
        notes: [c.t('Only items that were discounted or refunded in the period.'), c.t('Discounts here are the ones given on the line. Price changes made at the till are counted in the report by cashier.')] }
    } },

  // ------------------------------------------------ people
  { id: 'cashiers', label: 'Cashiers', group: 'people', show: () => true,
    load: async (c) => ({ columns: [text('cashier', c.t('Cashier')), int('invoices', c.t('Invoices')), money('sales', c.t('Sales')), money('discounts', c.t('Discounts')), money('refunds', c.t('Refunds'))],
      rows: (await R.cashiers(c.range, c.opts)).map((x) => ({ cashier: x.cashier, invoices: n(x.invoices), sales: n(x.sales), discounts: n(x.discounts), refunds: n(x.refunds) })),
      notes: [c.t(VOUCHERS_IN)] }) },
  { id: 'tips', label: 'Tips', group: 'people', show: (s) => Boolean(s.tenant?.settings?.tips_enabled),
    load: async (c) => ({ columns: [text('staff', c.t('Taken by')), int('tips', c.t('Tips')), money('cash', c.t('Cash')), money('card', c.t('Card')), money('total', c.t('Total'))],
      rows: (await R.tips(c.range, c.opts)).map((x) => ({ ...x })),
      notes: [c.t('Tips are money owed to the staff, not sales. The row is the person who took the payment.')] }) },
  { id: 'cashier_discounts', label: 'Discounts and refunds by cashier', group: 'people', show: () => true,
    load: async (c) => {
      const data = R.rollup(await R.salesSlices(c.range, '', c.opts), (x) => x.created_by, ['invoices', 'credit_notes', 'discounted', 'gross_sales', 'refunds', 'net_sales', 'discounts', 'prepaid_sold'])
      const rows: Row[] = data.map((x) => ({ cashier: x.cashier || '—', invoices: n(x.invoices), discounted: n(x.discounted), discountedPct: pct(n(x.discounted), n(x.invoices)), discounts: n(x.discounts),
        creditNotes: n(x.credit_notes), refunds: n(x.refunds), gross: n(x.gross_sales), refundPct: pct(n(x.refunds), n(x.gross_sales)), net: n(x.net_sales) }))
      return { columns: [text('cashier', c.t('Cashier')), int('invoices', c.t('Invoices')), int('discounted', c.t('Invoices with a discount')),
        { key: 'discountedPct', label: c.t('Share discounted'), kind: 'pct', total: ratio('discounted', 'invoices') }, money('discounts', c.t('Discounts')), int('creditNotes', c.t('Credit notes')),
        money('refunds', c.t('Refunds')), { key: 'refundPct', label: c.t('Refunded share'), kind: 'pct', total: ratio('refunds', 'gross') }, money('net', c.t('Net sales'))],
        rows, sort: { key: 'discounts', dir: 'desc' }, notes: [c.t('Discounts include price changes made at the till. A refund is counted for the person who made it.')] }
    } },
  { id: 'commissions', label: 'Commissions', group: 'people', show: (s) => s.has('commissions'),
    load: async (c) => ({ columns: [text('staff', c.t('Staff')), int('lines', c.t('Lines')), money('net', c.t('Net sales')), money('commission', c.t('Commission'))],
      rows: (await R.commissions(c.range, c.opts)).map((x) => ({ staff: x.staff_name, lines: n(x.lines), net: n(x.net), commission: n(x.commission) })) }) },
  { id: 'appointments', label: 'Appointments by staff', group: 'people', show: (s) => s.has('appointments'),
    load: async (c) => {
      const data = R.rollup(await R.appointmentsByStaff(c.range, c.opts), (x) => x.staff_id, ['booked', 'completed', 'cancelled', 'no_show', 'waiting', 'minutes', 'billed'])
      return { columns: [text('staff', c.t('Staff')), int('booked', c.t('Booked')), int('completed', c.t('Completed')), int('cancelled', c.t('Cancelled')), int('noShow', c.t('No-show')),
        { key: 'noShowPct', label: c.t('No-show share'), kind: 'pct', total: ratio('noShow', 'booked') }, int('waiting', c.t('Not finished yet')), qty('hours', c.t('Hours booked')), money('billed', c.t('Billed'))],
        rows: data.map((x) => ({ staff: x.staff || '—', booked: n(x.booked), completed: n(x.completed), cancelled: n(x.cancelled), noShow: n(x.no_show), noShowPct: pct(n(x.no_show), n(x.booked)),
          waiting: n(x.waiting), hours: Math.round(n(x.minutes) / 6) / 10, billed: n(x.billed) })),
        sort: { key: 'booked', dir: 'desc' }, notes: [c.t('By the day of the appointment. Billed is the invoice the completed appointment was paid on.')] }
    } },

  // ------------------------------------------------ finance
  { id: 'tenders', label: 'Payments', group: 'finance', show: () => true,
    load: async (c) => ({ columns: [text('tender', c.t('Payment method')), text('status', c.t('Status')), int('count', c.t('Count')), money('amount', c.t('Amount'))],
      rows: (await R.tenders(c.range, c.opts)).map((x) => ({ tender: tenderName(x.tender, c.lang, c.t), status: c.t(STATUS[x.status] ?? x.status), count: n(x.count), amount: n(x.amount) })) }) },
  { id: 'pay_methods', label: 'Payment methods', group: 'finance', show: () => true, filters: ['cashier', 'tender'],
    load: async (c) => {
      const data = R.rollup(await R.paymentSlices(c.range, { cashier: c.cashier, tender: c.tender }, c.opts), (x) => `${x.tender}|${x.method ?? ''}|${x.status}`, ['payments', 'received', 'refund_count', 'refunded', 'amount'])
      return { columns: [text('method', c.t('Payment method')), text('status', c.t('Status')), int('payments', c.t('Payments')), money('received', c.t('Received')), int('refundCount', c.t('Refunds')),
        money('refunded', c.t('Refunded')), money('amount', c.t('Net amount'))],
        rows: data.map((x) => ({ method: tenderName(x.tender, c.lang, c.t) + (x.method ? ` · ${x.method}` : ''), status: c.t(STATUS[x.status] ?? x.status), payments: n(x.payments), received: n(x.received),
          refundCount: n(x.refund_count), refunded: n(x.refunded), amount: n(x.amount) })),
        sort: { key: 'amount', dir: 'desc' },
        notes: [c.t('By the day the payment was taken.'), ...(data.some((x) => x.status !== 'captured') ? [c.t('Rows waiting for payment are not money in hand yet.')] : [])] }
    } },
  { id: 'vat', label: 'VAT', group: 'finance', show: () => true,
    load: async (c) => {
      const tot = (await R.daily(c.range, c.opts)).reduce((a, x) => ({ g: a.g + n(x.net_sales), v: a.v + n(x.tax) }), { g: 0, v: 0 })
      return { columns: [text('period', c.t('Period')), text('rate', c.t('{tax} rate', { tax: c.tax })), money('incl', c.t('Sales incl. {tax}', { tax: c.tax })),
        money('excl', c.t('Sales excl. {tax}', { tax: c.tax })), money('out', c.t('Output {tax}', { tax: c.tax }))],
        rows: [{ period: `${c.range.from} → ${c.range.to}`, rate: `${c.tenant.vat_rate}%`, incl: tot.g, excl: tot.g - tot.v, out: tot.v }], totals: false }
    } },
  { id: 'tax_rates', label: 'Tax by rate', group: 'finance', show: () => true,
    load: async (c) => {
      const data = R.rollup(await R.taxByRate(c.range, c.opts), (x) => `${x.tax_rate}|${x.kind}|${x.tax_exempt}`, ['taxable', 'tax', 'total'])
      const what = (k: R.TaxRow['kind']) => (k === 'prepaid' ? ` · ${c.t('packages sold')}` : k === 'redeemed' ? ` · ${c.t('package sessions used')}` : '')
      return { columns: [text('rate', c.t('Rate')), money('taxable', c.t('Before {tax}', { tax: c.tax })), money('tax', c.tax), money('total', c.t('With {tax}', { tax: c.tax }))],
        rows: data.sort((a, b) => n(a.tax_rate) - n(b.tax_rate) || a.kind.localeCompare(b.kind)).map((x) => ({ rate: `${n(x.tax_rate)}%${n(x.tax_rate) === 0 && c.tenant.vat_rate > 0 ? ` · ${x.tax_exempt ? c.t('exempt') : c.t('zero-rated')}` : ''}${what(x.kind)}`, taxable: n(x.taxable), tax: n(x.tax), total: n(x.total) })),
        notes: [c.t('Refunds are taken off. Tax on a package is charged when it is sold; the sessions used later carry none. Gift cards carry no tax and are left out.')] }
    } },
  { id: 'exp_account', label: 'Expenses by account', group: 'finance', show: (s) => s.can('finance.view'), load: expenses('account') },
  { id: 'exp_supplier', label: 'Expenses by supplier', group: 'finance', show: (s) => s.can('finance.view'), load: expenses('supplier') },
  { id: 'exp_cost_centre', label: 'Expenses by cost centre', group: 'finance', show: (s) => s.can('finance.view'), load: expenses('cost_center') },
  { id: 'prepaid', label: 'Gift cards and packages outstanding', group: 'finance', show: (s) => s.can('finance.view') && (s.has('gift_cards') || s.has('memberships')), period: false, allBranches: true,
    load: async (c) => {
      const now = today()
      return { columns: [text('kind', c.t('Type')), text('ref', c.t('Reference')), text('customer', c.t('Customer')), { key: 'issued', label: c.t('Sold on'), kind: 'day' },
        { key: 'expires', label: c.t('Expires'), kind: 'day', fmt: (v) => (v ? String(v) : c.t('No expiry')) }, text('state', c.t('Status')), money('sold', c.t('Sold for')), money('used', c.t('Used')),
        money('balance', c.t('Left to use')), int('sessions', c.t('Sessions left'), { total: false })],
        rows: (await R.prepaidOutstanding(c.tenant.id, c.opts)).map((x) => ({ kind: c.t(x.kind === 'gift_card' ? 'Gift card' : 'Package'), ref: x.ref, customer: x.customer ?? '', issued: x.issued, expires: x.expires_on,
          state: x.expires_on && x.expires_on < now ? c.t('Expired') : c.t('Active'), sold: n(x.sold), used: n(x.used), balance: n(x.balance), sessions: x.sessions_left })),
        sort: { key: 'balance', dir: 'desc' }, notes: [c.t('Only the last four characters of a gift card code are shown.')] }
    } },
  { id: 'tb', label: 'Trial balance', group: 'finance', show: (s) => s.can('finance.view'), period: false, allBranches: true,
    load: async (c) => ({ columns: [text('code', c.t('Code')), text('account', c.t('Account')), money('debit', c.t('Debit')), money('credit', c.t('Credit')), money('balance', c.t('Balance'))],
      rows: (await R.trialBalance(c.tenant.id, c.opts)).map((x) => ({ code: x.code, account: rn(x.name_en, x.name_ar), debit: n(x.debit), credit: n(x.credit), balance: n(x.balance) })) }) },

  // ------------------------------------------------ operations
  { id: 'shifts', label: 'Shift history', group: 'operations', show: (s) => s.can('shift.view_expected'), filters: ['cashier'],
    load: async (c) => ({
      columns: [{ key: 'opened', label: c.t('Opened'), kind: 'time' }, { key: 'closed', label: c.t('Closed'), kind: 'time', fmt: (v) => (v ? stamp(String(v)) : c.t('Still open')) }, text('by', c.t('Opened by')), ...branchCol(c), int('invoices', c.t('Invoices')),
        money('sales', c.t('Sales')), money('refunds', c.t('Refunds')), money('cash', c.t('Cash sales')), money('float', c.t('Opening float'), { total: false }), money('expected', c.t('Expected cash')),
        money('counted', c.t('Counted cash')), money('variance', c.t('Over / short'))],
      rows: (await R.shiftHistory(c.range, c.cashier, c.opts)).map((x) => ({ opened: x.opened_at, closed: x.closed_at, by: x.opened_name, branch: branchName(c, x.branch_id), invoices: n(x.invoices), sales: n(x.sales),
        refunds: n(x.refunds), cash: n(x.cash_sales), float: n(x.opening_float), expected: x.expected_cash, counted: x.counted_cash, variance: x.variance })),
      notes: [c.t('By the day the shift was opened. A shift with no closing time is still open. Sales are as on the shift report: gift cards and packages included.')],
    }) },
  { id: 'stock_moves', label: 'Stock movements', group: 'operations', show: (s) => s.can('inventory.view'), filters: ['category'],
    load: async (c) => {
      const data = R.rollup(await R.stockMoves(c.range, c.category, c.opts), (x) => `${x.item_id}|${x.reason}`, ['moves', 'qty_in', 'qty_out', 'qty_net', 'value'])
      return { columns: [text('name', c.t('Item')), text('reason', c.t('Movement')), text('unit', c.t('Unit')), int('moves', c.t('Count')), qty('in', c.t('In')), qty('out', c.t('Out')), qty('net', c.t('Change')),
        ...(c.costs ? [money('value', c.t('Value change'))] : [])],
        rows: data.map((x) => ({ name: local(c.lang, x.name, x.name_ar), reason: c.t(MOVE[x.reason] ?? x.reason), unit: x.unit, moves: n(x.moves), in: n(x.qty_in), out: n(x.qty_out), net: n(x.qty_net),
          ...(c.costs ? { value: x.value } : {}) })) }
    } },
  { id: 'slow_stock', label: 'Slow-moving stock', group: 'operations', show: (s) => s.can('inventory.view'), filters: ['category'], period: false,
    load: async (c) => {
      const now = today()
      return { columns: [text('name', c.t('Item')), text('sku', c.t('SKU')), ...branchCol(c), qty('onHand', c.t('In stock')), text('unit', c.t('Unit')),
        { key: 'lastSold', label: c.t('Last sold'), kind: 'day', fmt: (v) => (v ? String(v) : c.t('Never sold')) }, int('idle', c.t('Days without a sale'), { total: false }),
        { key: 'lastIn', label: c.t('Last received'), kind: 'day' }, ...(c.costs ? [money('value', c.t('Stock value'))] : [])],
        rows: (await R.slowStock(c.range, c.category, c.opts)).map((x) => ({ name: local(c.lang, x.name, x.name_ar), sku: x.sku ?? '', branch: branchName(c, x.branch_id), onHand: n(x.on_hand), unit: x.unit,
          lastSold: x.last_sold, idle: x.last_sold ? daysBetween(x.last_sold, now) : null, lastIn: x.last_received, ...(c.costs ? { value: x.value } : {}) })),
        sort: { key: c.costs ? 'value' : 'onHand', dir: 'desc' }, notes: [c.t('In stock now, with nothing sold in the last 30 days.')] }
    } },
  { id: 'kitchen', label: 'Kitchen times', group: 'operations', show: (s) => s.has('kitchen'),
    load: async (c) => {
      const tickets = await R.kitchenTimes(c.range, c.opts)
      const dur = (key: string, label: string): Col => ({ key, label, kind: 'dur', total: false })
      return { columns: [text('station', c.t('Station')), int('tickets', c.t('Tickets')), dur('wait', c.t('Average wait')), dur('prep', c.t('Average preparation')), dur('total', c.t('Average order time')),
        dur('pickup', c.t('Average pickup')), { key: 'onTime', label: c.t('On time'), kind: 'pct', total: false }, int('late', c.t('Late')), text('slowest', c.t('Slowest'))],
        rows: R.kitchenSummary(tickets).map((x) => ({ station: x.station === '*' ? c.t('All stations') : x.station, tickets: x.tickets, wait: x.wait, prep: x.prep, total: x.total, pickup: x.pickup,
          onTime: x.onTime, late: x.lateCount, slowest: x.slowest ? `${x.slowest.order_ref} · ${R.mmss(x.slowest.total_s)}` : '' })),
        totals: false, kitchen: tickets }
    } },
  { id: 'exceptions', label: 'Exceptions', group: 'operations', show: (s) => s.can('reports.exceptions'),
    load: async (c) => ({ columns: [{ key: 'time', label: c.t('Time'), kind: 'time' }, text('action', c.t('Action')), text('by', c.t('By')), text('approved', c.t('Approved by')), text('reason', c.t('Reason')),
      money('amount', c.t('Amount'), { total: false })],
      rows: (await R.exceptions(c.range, c.opts)).map((x) => ({ time: x.created_at, action: c.t(R.ACTION_LABEL[x.action] ?? x.action), by: x.user_name ?? '', approved: x.approver_name ?? '', reason: x.reason ?? '',
        amount: x.amount })), totals: false }) },
]
