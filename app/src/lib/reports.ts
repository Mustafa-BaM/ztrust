import { supabase } from './supabase'
import { daysAgo, monthStart, shopTz, today, zoned } from './tz'

/** tenantId keeps a member of two businesses from seeing both added together; tz is the zone used when a view has no day column */
export interface Range { from: string; to: string; branchId: string | null; tenantId?: string | null; tz?: string }

export interface DailyRow { day: string; branch_id: string; invoices: number; credit_notes: number; gross_sales: number; refunds: number; net_sales: number; tax: number; discounts: number; prepaid_sold?: number }
export interface TenderRow { day: string; tender: string; status: string; amount: number; count: number }
export interface ItemRow { item_id: string | null; name: string; qty: number; total: number; net: number; cost: number }
export interface HourRow { hour: number; net_sales: number; docs: number }
export interface CashierRow { created_by: string; cashier: string; invoices: number; sales: number; discounts: number; refunds: number }
export interface ExceptionRow { id: number; created_at: string; action: string; amount: number | null; reason: string | null; user_name: string | null; approver_name: string | null; meta: Record<string, unknown> }
export interface TbRow { code: string; name_en: string; name_ar: string; type: string; debit: number; credit: number; balance: number }

// ---------------------------------------------------------------- reading every row
/** signal cancels the load; strict makes a failed or incomplete read throw instead of returning what it has */
export interface LoadOpts { signal?: AbortSignal; strict?: boolean }
export type OrderKey = string | [column: string, dir: 'asc' | 'desc']
export class ReportLoadError extends Error {
  constructor(message: string) { super(message); this.name = 'ReportLoadError' }
}
const PAGE = 1000
const MAX_PAGES = 2000
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Q = any
const aborted = () => new DOMException('The load was cancelled', 'AbortError')

/**
 * Reads all rows of a table or view. The server hands out at most 1000 rows per request, so this pages with
 * range() until the count of the first page is reached or a page comes back empty.
 * `order` must name columns that together are different for every row, or pages can overlap.
 * Without `strict` a failure returns the rows read so far (the dashboard's cards stay quiet); with it the caller gets the error.
 */
export async function fetchAll<T>(source: string, columns: string, filter: ((q: Q) => Q) | null, order: OrderKey[], o: LoadOpts = {}): Promise<T[]> {
  for (let attempt = 0; ; attempt++) {
    const rows: T[] = []
    let total: number | null = null, failed: string | null = null
    for (let page = 0; page < MAX_PAGES; page++) {
      if (o.signal?.aborted) throw aborted()
      let q: Q = supabase.from(source).select(columns, page === 0 ? { count: 'exact' } : undefined)
      if (filter) q = filter(q)
      for (const k of order) q = Array.isArray(k) ? q.order(k[0], { ascending: k[1] === 'asc' }) : q.order(k)
      // the offset is what has been read, so a server limit below the page size still works
      q = q.range(rows.length, rows.length + PAGE - 1)
      if (o.signal) q = q.abortSignal(o.signal)
      const { data, error, count } = await q
      if (o.signal?.aborted) throw aborted()
      if (error) { failed = error.message || 'The server did not answer'; break }
      if (page === 0 && typeof count === 'number') total = count
      const got = (data ?? []) as T[]
      if (!got.length) break
      rows.push(...got)
      if (total != null && rows.length >= total) break
    }
    if (failed != null) { if (o.strict) throw new ReportLoadError(failed); return rows }
    if (total == null || rows.length === total) return rows
    // rows were added or removed while the pages were read: read again once, then say so
    if (attempt === 0) continue
    if (o.strict) throw new ReportLoadError('The figures changed while the report was loading.')
    return rows
  }
}

function scope(r: Range, dayCol = 'day') {
  return (q: Q): Q => {
    q = q.gte(dayCol, r.from).lte(dayCol, r.to)
    if (r.tenantId) q = q.eq('tenant_id', r.tenantId)
    return r.branchId ? q.eq('branch_id', r.branchId) : q
  }
}

/** Sums rows by key (views are per branch per day; reports show the total of the range). */
export function rollup<T extends object>(rows: T[], key: (r: T) => string, sumKeys: (keyof T)[]): T[] {
  const m = new Map<string, T>()
  for (const r of rows) {
    const k = key(r); const cur = m.get(k)
    if (!cur) { m.set(k, { ...r }); continue }
    const c = cur as Record<string, unknown>, x = r as Record<string, unknown>
    for (const s of sumKeys) c[s as string] = x[s as string] == null && c[s as string] == null ? null : Number(c[s as string] ?? 0) + Number(x[s as string] ?? 0)
  }
  return [...m.values()]
}

export async function daily(r: Range, o?: LoadOpts) {
  const data = await fetchAll<DailyRow>('v_daily_sales', '*', scope(r), ['day', 'tenant_id', 'branch_id'], o)
  return rollup(data, (x) => x.day, ['invoices', 'credit_notes', 'gross_sales', 'refunds', 'net_sales', 'tax', 'discounts', 'prepaid_sold'])
}
export async function tenders(r: Range, o?: LoadOpts) {
  const data = await fetchAll<TenderRow>('v_tender_daily', '*', scope(r), ['day', 'tenant_id', 'branch_id', 'tender', 'status', 'method'], o)
  return rollup(data, (x) => `${x.tender}:${x.status}`, ['amount', 'count'])
}
export async function itemSales(r: Range, o?: LoadOpts) {
  const data = await fetchAll<ItemRow>('v_item_sales', '*', scope(r), ['day', 'tenant_id', 'branch_id', 'name', 'item_id'], o)
  return rollup(data, (x) => x.item_id ?? x.name, ['qty', 'total', 'net', 'cost']).sort((a, b) => b.total - a.total)
}
export async function hourly(r: Range, o?: LoadOpts) {
  const data = await fetchAll<HourRow>('v_hourly_sales', '*', scope(r), ['day', 'tenant_id', 'branch_id', 'hour'], o)
  return rollup(data, (x) => String(x.hour), ['net_sales', 'docs']).sort((a, b) => a.hour - b.hour)
}
export async function cashiers(r: Range, o?: LoadOpts) {
  const data = await fetchAll<CashierRow>('v_cashier_sales', '*', scope(r), ['day', 'tenant_id', 'branch_id', 'created_by'], o)
  return rollup(data, (x) => x.created_by, ['invoices', 'sales', 'discounts', 'refunds']).sort((a, b) => b.sales - a.sales)
}
export interface TipRow { staff: string; tips: number; cash: number; card: number; total: number }
/** Tips by the person who took the payment. */
export async function tips(r: Range, o?: LoadOpts): Promise<TipRow[]> {
  const data = await fetchAll<{ staff_id: string | null; staff_name: string | null; tender: string; tips: number; amount: number }>('v_rep_tips', '*', scope(r), ['day', 'tenant_id', 'branch_id', 'tender', 'staff_id'], o)
  const by = new Map<string, TipRow>()
  for (const x of data) {
    const row = by.get(x.staff_id ?? '') ?? { staff: x.staff_name ?? '—', tips: 0, cash: 0, card: 0, total: 0 }
    row.tips += Number(x.tips); row.total += Number(x.amount)
    if (x.tender === 'cash') row.cash += Number(x.amount); else row.card += Number(x.amount)
    by.set(x.staff_id ?? '', row)
  }
  return [...by.values()].sort((a, b) => b.total - a.total)
}
/** The exceptions log has no day column: the range is turned into instants of the shop's days. Without options: the latest 200, for the dashboard feed. */
export async function exceptions(r: Range, o?: LoadOpts) {
  const tz = shopTz(r.tz)
  const filter = (q: Q): Q => {
    q = q.gte('created_at', zoned(r.from, '00:00', tz).toISOString()).lt('created_at', zoned(addDays(r.to, 1), '00:00', tz).toISOString())
    if (r.tenantId) q = q.eq('tenant_id', r.tenantId)
    return r.branchId ? q.eq('branch_id', r.branchId) : q
  }
  if (!o) {
    const { data } = await filter(supabase.from('v_exceptions').select('*')).order('created_at', { ascending: false }).limit(200)
    return (data ?? []) as ExceptionRow[]
  }
  return fetchAll<ExceptionRow>('v_exceptions', '*', filter, [['created_at', 'desc'], ['id', 'desc']], o)
}
export async function trialBalance(tenantId: string, o?: LoadOpts) {
  return fetchAll<TbRow>('v_trial_balance', '*', (q) => q.eq('tenant_id', tenantId), ['code'], o)
}

// ---------------------------------------------------------------- CSV
const BOM = '\ufeff'
const csvCell = (v: unknown) => { const s = v == null ? '' : String(v); return /[",\n;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s }
/** Builds a CSV file (UTF-8 with BOM so Excel shows Arabic correctly). */
export function toCsv(rows: Record<string, unknown>[]): string {
  if (!rows.length) return ''
  const cols = Object.keys(rows[0])
  return BOM + [cols.join(','), ...rows.map((r) => cols.map((c) => csvCell(r[c])).join(','))].join('\n')
}
function save(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }))
  const a = document.createElement('a'); a.href = url; a.download = name; a.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
export function downloadCsv(name: string, rows: Record<string, unknown>[]) { save(name, toCsv(rows)) }

/** Text typed by people (names, reasons) must not run as a formula when the file is opened in a spreadsheet. Numbers and phone numbers are left alone. */
const noFormula = (v: unknown) => (typeof v === 'string' && (/^[=@\t\r]/.test(v) || (/^[+-]/.test(v) && /[^\d\s.,()+-]/.test(v))) ? `'${v}` : v)
/** A report as CSV: a heading row, then the rows as they are on screen. */
export function csvTable(head: string[], body: unknown[][]): string {
  return BOM + [head, ...body].map((r) => r.map((c) => csvCell(noFormula(c))).join(',')).join('\n')
}
export function downloadCsvTable(name: string, head: string[], body: unknown[][]) { save(name, csvTable(head, body)) }

// ---------------------------------------------------------------- periods, in the shop's calendar days
const addDays = (day: string, n: number) => { const d = new Date(`${day}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10) }
export type Preset = 'today' | 'yesterday' | '7d' | '30d' | 'month' | 'last_month'
export function rangeFor(preset: Preset): { from: string; to: string } {
  const t = today()
  if (preset === 'today') return { from: t, to: t }
  if (preset === 'yesterday') return { from: daysAgo(1), to: daysAgo(1) }
  if (preset === '7d') return { from: daysAgo(6), to: t }
  if (preset === '30d') return { from: daysAgo(29), to: t }
  if (preset === 'last_month') { const end = addDays(monthStart(), -1); return { from: `${end.slice(0, 8)}01`, to: end } }
  return { from: monthStart(), to: t }
}

export const ACTION_LABEL: Record<string, string> = {
  'sale.discount': 'Discount', 'sale.refund': 'Refund', 'sale.cancel': 'Invoice cancelled', 'shift.variance': 'Cash over/short',
  'drawer.no_sale': 'Drawer opened, no sale', 'inventory.adjust': 'Stock adjustment',
  'purchase.approve': 'Purchase approved', 'purchase.cancel': 'Purchase cancelled', 'purchase.return': 'Returned to supplier', 'supplier.pay': 'Supplier paid',
  'expense.record': 'Expense recorded', 'expense.void': 'Expense voided', 'inventory.count': 'Stock count', 'deposit.refund': 'Deposit refunded',
  'drawer.cash_in': 'Cash put in the drawer', 'drawer.cash_out': 'Cash taken from the drawer', 'customer.debit_note': 'Debit note', 'payroll.post': 'Payroll posted',
  'staff.access': 'Staff role or access changed', 'journal.post': 'Journal entry posted', 'journal.reverse': 'Journal entry reversed', 'journal.reject': 'Journal entry rejected',
  'period.close': 'Period closed', 'period.reopen': 'Period reopened', 'open_order.void': 'Open order voided', 'purchase.bill_variance': 'Supplier bill differs from the order',
  'delivery.order': 'Delivery app order', 'delivery.settlement': 'Delivery app payout', 'hub.create': 'Branch added',
  'sale.open_item': 'Item not in catalogue', 'sale.old_price': 'Sold offline at the old price', 'sale.offline_discard': 'Offline sale removed',
  'sale.no_shift': 'Offline cash after the shift closed', 'payment_link.late': 'Paid after the link was withdrawn',
  'sale.no_service_charge': 'Bill without the service charge', 'sale.service_charge_differs': 'Offline sale with another service charge',
  'order.move': 'Table order moved', 'order.merge': 'Two table orders put on one bill', 'data.export': 'All data downloaded', 'staff.mfa_off': 'Two-step sign-in switched off',
}

/** Fills empty hours so the chart keeps a readable time axis (at least 8 hours wide). */
export function fillHours(rows: HourRow[]): HourRow[] {
  if (!rows.length) return rows
  let lo = Math.min(...rows.map((r) => r.hour)), hi = Math.max(...rows.map((r) => r.hour))
  while (hi - lo < 7) { if (lo > 0) lo--; if (hi - lo < 7 && hi < 23) hi++; if (lo === 0 && hi === 23) break }
  const m = new Map(rows.map((r) => [r.hour, r]))
  return Array.from({ length: hi - lo + 1 }, (_, i) => m.get(lo + i) ?? { hour: lo + i, net_sales: 0, docs: 0 })
}

export interface HourDayRow { day: string; hour: number; net_sales: number; docs: number }
export async function hourlyByDay(r: Range, o?: LoadOpts) {
  const data = await fetchAll<HourDayRow & { branch_id: string }>('v_hourly_sales', 'day, hour, net_sales, docs, branch_id', scope(r), ['day', 'tenant_id', 'branch_id', 'hour'], o)
  return data as HourDayRow[]
}
export function previousRange(from: string, to: string) {
  const f = new Date(from + 'T00:00:00Z'), t = new Date(to + 'T00:00:00Z')
  const days = Math.round((t.getTime() - f.getTime()) / 86_400_000) + 1
  const pt = new Date(f.getTime() - 86_400_000), pf = new Date(f.getTime() - days * 86_400_000)
  return { from: pf.toISOString().slice(0, 10), to: pt.toISOString().slice(0, 10), days }
}
export function eachDay(from: string, to: string): string[] {
  const out: string[] = []
  for (let d = new Date(from + 'T00:00:00Z'); d <= new Date(to + 'T00:00:00Z'); d = new Date(d.getTime() + 86_400_000)) out.push(d.toISOString().slice(0, 10))
  return out
}

export interface KitchenRow { id: string; station: string; alert_minutes: number; order_ref: string; order_type: string; created_at: string; day: string; hour: number; wait_s: number | null; prep_s: number | null; total_s: number | null; pickup_s: number | null; late: boolean | null; status: string; item_qty: number }
export async function kitchenTimes(r: Range, o?: LoadOpts) {
  const f = scope(r)
  return fetchAll<KitchenRow>('v_kitchen_times', '*', (q) => f(q).neq('status', 'cancelled'), [['created_at', 'desc'], 'id'], o)
}
export interface ChannelRow { channel: string; platform: string | null; orders: number; net_sales: number }
export async function channelSales(r: Range, o?: LoadOpts) {
  const data = await fetchAll<ChannelRow>('v_channel_sales', '*', scope(r), ['day', 'tenant_id', 'branch_id', 'channel', 'platform'], o)
  return rollup(data, (x) => x.channel, ['orders', 'net_sales']).sort((a, b) => b.net_sales - a.net_sales)
}
/** Durations: m:ss under an hour, then h:mm, then days + hours (a forgotten ticket shows "3d 4h", not "5745:59"). */
export const mmss = (sec: number | null | undefined) => {
  if (sec == null) return '—'
  const s = Math.max(0, Math.round(sec))
  if (s < 3600) return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
  if (s < 86400) return `${Math.floor(s / 3600)}h ${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}m`
  return `${Math.floor(s / 86400)}d ${Math.floor((s % 86400) / 3600)}h`
}
const avg = (xs: (number | null)[]) => { const v = xs.filter((x): x is number => x != null); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null }
/** Kitchen performance summary per station (and "All"). */
export function kitchenSummary(rows: KitchenRow[]) {
  const groups = new Map<string, KitchenRow[]>([['*', rows]])
  for (const r of rows) groups.set(r.station, [...(groups.get(r.station) ?? []), r])
  return [...groups.entries()].map(([k, list]) => {
    const done = list.filter((x) => x.total_s != null)
    return { station: k, tickets: list.length, done: done.length, wait: avg(list.map((x) => x.wait_s)), prep: avg(list.map((x) => x.prep_s)), total: avg(done.map((x) => x.total_s)),
      pickup: avg(list.map((x) => x.pickup_s)), lateCount: done.filter((x) => x.late).length, onTime: done.length ? Math.round((done.filter((x) => !x.late).length / done.length) * 100) : null,
      slowest: done.reduce<KitchenRow | null>((a, b) => (!a || (b.total_s ?? 0) > (a.total_s ?? 0) ? b : a), null) }
  })
}

export interface CommissionRow { staff_id: string; staff_name: string; lines: number; net: number; commission: number }
export async function commissions(r: Range, o?: LoadOpts): Promise<CommissionRow[]> {
  // one row per staff member and day (v_rep_commissions), so a busy month is not cut at 1000 lines
  const data = await fetchAll<CommissionRow>('v_rep_commissions', 'staff_id, staff_name, lines, net, commission, day, branch_id', scope(r), ['day', 'tenant_id', 'branch_id', 'staff_id'], o)
  return rollup(data, (x) => x.staff_id, ['lines', 'net', 'commission']).sort((a, b) => b.commission - a.commission)
}
export interface PromoRow { promotion: string; invoices: number; qty: number; discount: number; net_sales: number }
export async function promoSales(r: Range, o?: LoadOpts): Promise<PromoRow[]> {
  const data = await fetchAll<PromoRow & { promo_id: string }>('v_promo_sales', 'promo_id, promotion, invoices, qty, discount, net_sales, day, branch_id', scope(r), ['day', 'tenant_id', 'branch_id', 'promo_id'], o)
  return rollup(data, (x) => x.promo_id, ['invoices', 'qty', 'discount', 'net_sales'])
}

// ---------------------------------------------------------------- views added for the reports page (v_rep_*)
/** One row per branch and day; adds up to v_daily_sales. Empty below the Pro package. */
export interface BranchDay { branch_id: string; branch: string; branch_ar: string | null; day: string; invoices: number; gross_sales: number; refunds: number; discounts: number; net_sales: number; net_ex_tax: number; cost: number | null }
export const branchDays = (r: Range, o?: LoadOpts) => fetchAll<BranchDay>('v_rep_branches', '*', scope(r), ['day', 'tenant_id', 'branch_id'], o)
/** The part of a monthly target that belongs to these days: a day carries its month's share. */
export const targetFor = (monthly: number, from: string, to: string) =>
  Math.round(eachDay(from, to).reduce((a, d) => a + monthly / new Date(Date.UTC(Number(d.slice(0, 4)), Number(d.slice(5, 7)), 0)).getUTCDate(), 0))

/** Sales documents per branch, day, hour and cashier; adds up to v_daily_sales. */
export interface SalesSlice { day: string; hour: number; weekday: number; created_by: string; cashier: string; invoices: number; credit_notes: number; discounted: number
  gross_sales: number; refunds: number; net_sales: number; tax: number; discounts: number; prepaid_sold: number }
export const salesSlices = (r: Range, cashier: string, o?: LoadOpts) =>
  fetchAll<SalesSlice>('v_rep_sales', '*', (q) => { q = scope(r)(q); return cashier ? q.eq('created_by', cashier) : q }, ['day', 'tenant_id', 'branch_id', 'hour', 'created_by'], o)

export interface CategorySale { category_id: string | null; category: string | null; category_ar: string | null; qty: number; gross_sales: number; refunds: number; net_sales: number; net_ex_tax: number
  tax: number; discounts: number; prepaid_sold: number; cost: number | null }
export const categorySales = (r: Range, o?: LoadOpts) =>
  fetchAll<CategorySale>('v_rep_category_sales', '*', scope(r), ['day', 'tenant_id', 'branch_id', 'category_id'], o)

export interface CustomerSale { customer_id: string | null; customer: string | null; phone: string | null; invoices: number; credit_notes: number; gross_sales: number; refunds: number
  net_sales: number; tax: number; prepaid_sold: number; unpaid: number }
export const customerSales = (r: Range, o?: LoadOpts) =>
  fetchAll<CustomerSale>('v_rep_customer_sales', '*', scope(r), ['day', 'tenant_id', 'branch_id', 'customer_id'], o)

export interface PaymentSlice { tender: string; method: string | null; status: string; created_by: string | null; cashier: string; payments: number; received: number; refund_count: number; refunded: number; amount: number }
export const paymentSlices = (r: Range, f: { cashier: string; tender: string }, o?: LoadOpts) =>
  fetchAll<PaymentSlice>('v_rep_payments', '*', (q) => { q = scope(r)(q); if (f.cashier) q = q.eq('created_by', f.cashier); return f.tender ? q.eq('tender', f.tender) : q },
    ['day', 'tenant_id', 'branch_id', 'tender', 'method', 'status', 'created_by'], o)

export interface ItemDiscount { item_id: string | null; name: string; name_ar: string | null; category_id: string | null; qty_sold: number; sales: number; discount: number; promo_discount: number; refund_qty: number; refunds: number }
export const itemDiscounts = (r: Range, category: string, o?: LoadOpts) =>
  fetchAll<ItemDiscount>('v_rep_item_discounts', '*', (q) => { q = scope(r)(q); return category ? q.eq('category_id', category) : q }, ['day', 'tenant_id', 'branch_id', 'name', 'item_id'], o)

export interface StockMove { branch_id: string; item_id: string; name: string; name_ar: string | null; unit: string; category_id: string | null; reason: string; moves: number; qty_in: number; qty_out: number; qty_net: number; value: number | null }
export const stockMoves = (r: Range, category: string, o?: LoadOpts) =>
  fetchAll<StockMove>('v_rep_stock_moves', '*', (q) => { q = scope(r)(q); return category ? q.eq('category_id', category) : q }, ['day', 'tenant_id', 'branch_id', 'item_id', 'reason'], o)

/** Not tied to a period: what is on the shelf now and has not sold for 30 days. */
export interface SlowStock { branch_id: string; item_id: string; name: string; name_ar: string | null; sku: string | null; unit: string; category_id: string | null; on_hand: number; last_sold: string | null; last_received: string | null; value: number | null }
export const slowStock = (r: Pick<Range, 'branchId' | 'tenantId'>, category: string, o?: LoadOpts) =>
  fetchAll<SlowStock>('v_rep_slow_stock', '*', (q) => { if (r.tenantId) q = q.eq('tenant_id', r.tenantId); if (r.branchId) q = q.eq('branch_id', r.branchId); return category ? q.eq('category_id', category) : q },
    ['tenant_id', 'branch_id', 'name', 'item_id'], o)

export interface ShiftRow { id: string; branch_id: string; day: string; opened_at: string; closed_at: string | null; opened_by: string; opened_name: string; closed_name: string; opening_float: number
  expected_cash: number | null; counted_cash: number | null; variance: number | null; invoices: number; credit_notes: number; sales: number; refunds: number; cash_sales: number }
export const shiftHistory = (r: Range, cashier: string, o?: LoadOpts) =>
  fetchAll<ShiftRow>('v_rep_shifts', '*', (q) => { q = scope(r)(q); return cashier ? q.eq('opened_by', cashier) : q }, [['opened_at', 'desc'], 'id'], o)

export interface AppointmentRow { staff_id: string; staff: string; booked: number; completed: number; cancelled: number; no_show: number; waiting: number; minutes: number; billed: number }
export const appointmentsByStaff = (r: Range, o?: LoadOpts) =>
  fetchAll<AppointmentRow>('v_rep_appointments', '*', scope(r), ['day', 'tenant_id', 'branch_id', 'staff_id'], o)

export interface TaxRow { tax_rate: number; tax_exempt: boolean; kind: 'sale' | 'prepaid' | 'redeemed'; taxable: number; tax: number; total: number }
export const taxByRate = (r: Range, o?: LoadOpts) =>
  fetchAll<TaxRow>('v_rep_tax', '*', scope(r), ['day', 'tenant_id', 'branch_id', 'tax_rate', 'kind', 'tax_exempt'], o)

export interface ExpenseRow { account_id: string; account_code: string | null; account_en: string | null; account_ar: string | null; supplier_id: string | null; supplier: string | null; supplier_ar: string | null
  cost_center_id: string | null; cost_center_code: string | null; cost_center: string | null; cost_center_ar: string | null; count: number; amount: number; vat: number; total: number }
export const expenseRows = (r: Range, o?: LoadOpts) =>
  fetchAll<ExpenseRow>('v_rep_expenses', '*', scope(r), ['day', 'tenant_id', 'branch_id', 'account_id', 'supplier_id', 'cost_center_id'], o)

/** Not tied to a period or a branch: what customers still hold on gift cards and packages. */
export interface PrepaidRow { kind: 'gift_card' | 'package'; id: string; ref: string; customer: string | null; issued: string; expires_on: string | null; sold: number; used: number; balance: number; sessions_left: number | null }
export const prepaidOutstanding = (tenantId: string, o?: LoadOpts) =>
  fetchAll<PrepaidRow>('v_rep_prepaid', '*', (q) => q.eq('tenant_id', tenantId), ['kind', 'issued', 'id'], o)

export interface RefundRow { id: string; branch_id: string; day: string; created_at: string; number: string; original_number: string | null; original_day: string | null; customer: string | null; created_by: string; cashier: string
  approved_by_name: string; reason: string | null; tender: string | null; total: number; tax: number; prepaid: number }
export const refundList = (r: Range, f: { cashier: string; tender: string }, o?: LoadOpts) =>
  fetchAll<RefundRow>('v_rep_refunds', '*', (q) => { q = scope(r)(q); if (f.cashier) q = q.eq('created_by', f.cashier); return f.tender ? q.eq('tender', f.tender) : q }, [['created_at', 'desc'], 'id'], o)
