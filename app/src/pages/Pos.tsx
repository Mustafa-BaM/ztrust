import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Banknote, Bike, ChefHat, CreditCard, Gift, Hand, Inbox, Keyboard, LayoutGrid, Minus, MonitorSmartphone, PauseCircle, Plus, Save, ScanLine, Search, StickyNote, Tag, Ticket, Trash2, UserRound, UsersRound, X } from 'lucide-react'
import { SCAN_FIRST } from '../lib/business'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import { useConfirm } from '../components/Confirm'
import { CustomerPicker } from '../components/CustomerPicker'
import { methodsFor, PayDialog } from '../components/PayDialog'
import { ModifierDialog, StaffPicker, TablesDialog, VariantPicker } from '../components/pos/Dialogs'
import { DeliveryDialog, GiftCardDialog, IncomingOrders, type DeliveryInfo, type DeliveryZone } from '../components/pos/Growth'
import { parseQty, showQty } from '../components/pos/qty'
import { QuickAdd } from '../components/QuickAdd'
import { PrintReceipt, Receipt, type ReceiptData } from '../components/Receipt'
import { ApprovalDialog, Empty, Modal, modalOpen, useApproval } from '../components/ui'
import { loc, useName, useT } from '../lib/i18n'
import { calcCart, calcLine, fmt, num, pgRound, toMinor } from '../lib/money'
import { autoPrint, devicePrinter, hubConnected, hubPaired, openDrawer, sendTickets, useHub } from '../lib/hub'
import { isCloudUp, isNetworkError, reportCloud, useOnline } from '../lib/net'
import { enqueueSale, loadCatalog, saveCatalog, type Catalog } from '../lib/offline'
import { applyPromotions } from '../lib/promotions'
import { useSession } from '../lib/session'
import { getShift, norm } from '../lib/shift'
import { copyText, fetchAll, friendly, parseError, publicAppUrl, rpc, supabase, uuid } from '../lib/supabase'
import { taxLabel } from '../lib/tax'
import { shopTz } from '../lib/tz'
import type { CartLine, Customer, CustomerPackage, DiningTable, Item, ModifierOption, OnlineOrder, OpenOrder, Sale, TenderEntry } from '../lib/types'

type Mode = 'touch' | 'keys'
type OrderType = 'takeaway' | 'dine_in' | 'delivery'
/** A parked sale: the cart and everything that came with it, so it comes back exactly as it was left */
type Held = { id: string; at: string; lines: CartLine[]; customer: Customer | null; note?: string
  ctx?: CheckoutContext | null; delivery?: DeliveryInfo | null; coupon?: string | null; orderType?: OrderType; table?: string }
/** Checkout handed over from another screen (calendar, job card, table) */
export interface CheckoutContext {
  lines: CartLine[]; customer: Customer | null; label?: string
  appointment_id?: string; work_order_id?: string; deposit?: number; open_order_id?: string; table?: DiningTable | null; online_order_id?: string
  /** a quotation, sales order or delivery note being invoiced */
  sales_doc_id?: string
  /** exchange: lines returned from an invoice; their value pays for this sale */
  exchange?: { sale_id: string; number: string; credit: number; reason: string; lines: { line_id: string; qty: number }[] }
}
const ls = {
  get<T>(k: string, d: T): T { try { const v = localStorage.getItem(k); return v ? (JSON.parse(v) as T) : d } catch { return d } },
  set(k: string, v: unknown) { try { localStorage.setItem(k, JSON.stringify(v)) } catch { /* ignore */ } },
  remove(k: string) { try { localStorage.removeItem(k) } catch { /* ignore */ } },
}
const heldList = (v: unknown): Held[] => (Array.isArray(v) ? (v as Held[]).filter((h) => h && Array.isArray(h.lines)) : [])
/** Parked sales of one business and branch. Sales parked before they were kept apart (one list per device) move to the till that finds them. */
function readHeld(key: string, tenantId: string): Held[] {
  const mine = heldList(ls.get<unknown>(key, []))
  const old = heldList(ls.get<unknown>('zt.held', []))
  if (!old.length) return mine
  const take = old.filter((h) => !h.customer?.tenant_id || h.customer.tenant_id === tenantId)
  const next = [...mine, ...take.filter((h) => !mine.some((m) => m.id === h.id))]
  const rest = old.filter((h) => !take.includes(h))
  ls.set(key, next)
  if (rest.length) ls.set('zt.held', rest); else ls.remove('zt.held')
  return next
}

/** Every row of a query, in pages of 1000, until the exact count the server reports is reached. A failed page fails the whole read. */
async function allRows<T>(page: (from: number, to: number) => PromiseLike<{ data: unknown[] | null; error: { message: string } | null; count: number | null }>): Promise<T[]> {
  const out: T[] = []
  for (;;) {
    const { data, error, count } = await page(out.length, out.length + 999)
    if (error) throw new Error(error.message)
    out.push(...((data ?? []) as T[]))
    if (!data?.length || (count != null ? out.length >= count : data.length < 1000)) return out
  }
}
async function rowsOf<T>(q: PromiseLike<{ data: unknown[] | null; error: { message: string } | null }>): Promise<T[]> {
  const { data, error } = await q
  if (error) throw new Error(error.message)
  return (data ?? []) as T[]
}

/** what makes a table order "changed since the last save" */
const sigOf = (lines: CartLine[]) => JSON.stringify(lines.map((l) => [l.key, l.item_id, l.qty, l.note ?? '', (l.modifiers ?? []).map((m) => m.id), l.staff_id ?? '']))
/** a scanned or typed text that reads like a barcode or SKU rather than a product name */
const looksLikeCode = (v: string) => /^[A-Za-z0-9._-]{3,}$/.test(v) && /\d/.test(v)
const PLAN_REFUSAL = /over the limits of its package|is not part of your current package/
const MAX_QTY = 999_999

let toneCtx: AudioContext | null = null
/** a short low tone: the scan did not find anything (the cashier is looking at the customer, not the screen) */
function lowTone() {
  try {
    toneCtx ??= new AudioContext()
    void toneCtx.resume()
    const o = toneCtx.createOscillator(), g = toneCtx.createGain()
    o.type = 'square'; o.frequency.value = 170; o.connect(g); g.connect(toneCtx.destination)
    g.gain.setValueAtTime(0.16, toneCtx.currentTime); g.gain.exponentialRampToValueAtTime(0.001, toneCtx.currentTime + 0.28)
    o.start(); o.stop(toneCtx.currentTime + 0.28)
  } catch { /* no sound on this device */ }
}

export default function Pos() {
  const { t, lang } = useT()
  const nameOf = useName()
  const s = useSession()
  const online = useOnline()
  const loc_ = useLocation()
  const nav = useNavigate()
  const tenant = s.tenant!
  const st = tenant.settings ?? {}
  const d = tenant.currency_decimals
  const shiftId = getShift(s.branch?.id, s.session?.user.id)
  const heldKey = `zt.held.${tenant.id}.${s.branch?.id ?? 'none'}`

  const [catalog, setCatalog] = useState<Catalog | null>(null)
  // the catalogue read from the server: idle while offline, failed when any page of it could not be read
  const [loadState, setLoadState] = useState<'idle' | 'loading' | 'ready' | 'failed'>('idle')
  const [loadErr, setLoadErr] = useState<string | null>(null)
  const [cacheChecked, setCacheChecked] = useState(false)
  const [reloadKey, setReloadKey] = useState(0)
  const [mode, setMode] = useState<Mode>(() => ls.get<Mode>('zt.posmode', matchMedia('(pointer: coarse)').matches || !SCAN_FIRST.has(s.tenant?.business_profile ?? '') ? 'touch' : 'keys'))
  const [q, setQ] = useState('')
  const [miss, setMiss] = useState<string | null>(null)
  const [cat, setCat] = useState<string | null>(null)
  const [lines, setLines] = useState<CartLine[]>([])
  const [sel, setSel] = useState(0)
  const [customer, setCustomer] = useState<Customer | null>(null)
  /** phone: the products fill the screen and the ticket opens over them */
  const [cartOpen, setCartOpen] = useState(false)
  const [dialog, setDialog] = useState<null | 'pay' | 'customer' | 'qty' | 'discount' | 'held' | 'coupon' | 'staff' | 'tables' | 'delivery' | 'incoming'>(null)
  // the customer picker opened from the pay or delivery dialog sits on top of it
  const [pickOver, setPickOver] = useState(false)
  const [heldSt, setHeldSt] = useState(() => ({ key: heldKey, list: readHeld(heldKey, tenant.id) }))
  const [saleNote, setSaleNote] = useState('')
  const [noteSale, setNoteSale] = useState(false)
  const [cartDisc, setCartDisc] = useState(false)
  const [done, setDone] = useState<null | { receipt: ReceiptData; links: { token: string; amount: number }[]; token?: string }>(null)
  const [printing, setPrinting] = useState<ReceiptData | null>(null)
  const [preApproval, setPreApproval] = useState<null | ((pin: string) => void)>(null)
  const [busy, setBusy] = useState(false)
  const [orderType, setOrderType] = useState<OrderType>('takeaway')
  const [table, setTable] = useState('')
  const [noteFor, setNoteFor] = useState<number | null>(null)
  const [variantOf, setVariantOf] = useState<Item | null>(null)
  const [modFor, setModFor] = useState<Item | null>(null)
  const [weighFor, setWeighFor] = useState<Item | null>(null)
  const [coupon, setCoupon] = useState<string | null>(null)
  const [ctx, setCtx] = useState<CheckoutContext | null>(null)
  // the table order as it was last saved; Close asks only when the lines differ from it
  const [savedSig, setSavedSig] = useState(() => sigOf([]))
  const [pkgs, setPkgs] = useState<CustomerPackage[]>([])
  const [points, setPoints] = useState<number | null>(null)
  const [splitKeys, setSplitKeys] = useState<string[] | null>(null)
  const [msg, setMsg] = useState<string | null>(null)
  const [warn, setWarn] = useState<string | null>(null)
  const [planErr, setPlanErr] = useState<string | null>(null)
  // payments keyed in the pay dialog for a sale that did not go through
  const [kept, setKept] = useState<null | { tenders: TenderEntry[]; change: number; due: number; customerId: string | null }>(null)
  const [copied, setCopied] = useState<string | null>(null)
  const [giftFor, setGiftFor] = useState<Item | null>(null)
  const [serialFor, setSerialFor] = useState<Item | null>(null)
  const [priceList, setPriceList] = useState<{ pct: number; prices: Record<string, number> } | null>(null)
  const [cashBack, setCashBack] = useState(0)
  const [zones, setZones] = useState<DeliveryZone[]>([])
  const [tier, setTier] = useState<{ name: string; name_ar: string | null; earn_multiplier: number } | null>(null)
  const [punches, setPunches] = useState<{ program_id: string; name: string; name_ar: string | null; punches: number; punches_needed: number; reward_item_id: string }[]>([])
  const [delivery, setDelivery] = useState<DeliveryInfo | null>(null)
  const [incoming, setIncoming] = useState<OnlineOrder[]>([])
  const approval = useApproval()
  const confirm = useConfirm()
  const search = useRef<HTMLInputElement>(null)
  const catTenant = useRef(tenant.id)
  // a code scanned while the catalogue is still arriving is looked up again once it has
  const pendingScan = useRef<string[]>([])
  const onKey = useRef<(e: KeyboardEvent) => void>(() => undefined)

  // another branch (or business) has its own parked sales
  if (heldSt.key !== heldKey) setHeldSt({ key: heldKey, list: readHeld(heldKey, tenant.id) })
  const held = heldSt.key === heldKey ? heldSt.list : []
  const saveHeld = (list: Held[]) => { ls.set(heldKey, list); setHeldSt({ key: heldKey, list }) }

  // ---- catalog: cached copy first, then refresh when online and every 10 minutes, so price changes reach open tills
  useEffect(() => { const id = window.setInterval(() => setReloadKey((n) => n + 1), 600_000); return () => clearInterval(id) }, [])
  const wantsDelivery = s.has('delivery'), wantsMods = s.has('modifiers'), wantsPromos = s.has('promotions')
  const branchId = s.branch?.id
  useEffect(() => {
    let live = true, fresh = false
    const tid = tenant.id
    if (catTenant.current !== tid) { catTenant.current = tid; setCatalog(null) }
    setCacheChecked(false)
    loadCatalog(tid).then((c) => { if (live && c && !fresh) setCatalog(c) }, () => undefined).then(() => { if (live) setCacheChecked(true) })
    if (!online) { setLoadState('idle'); return () => { live = false } }
    setLoadState('loading'); setLoadErr(null)
    const none = Promise.resolve([] as never[])
    void (async () => {
      try {
        // big lists come in pages of 1000 (the server caps one answer), each with a fixed order so no row is skipped or repeated
        const [items, categories, customers, stationList, channels, modGroups, modOptions, itemGroups, promos, staff] = await Promise.all([
          allRows<Item>((a, b) => supabase.from('items').select('*', { count: 'exact' }).eq('tenant_id', tid).eq('is_active', true).neq('item_type', 'ingredient').order('name').order('id').range(a, b)),
          rowsOf<Catalog['categories'][number]>(supabase.from('categories').select('*').eq('tenant_id', tid).order('sort')),
          allRows<Customer>((a, b) => supabase.from('customers').select('*', { count: 'exact' }).eq('tenant_id', tid).order('name').order('id').range(a, b)),
          branchId ? rowsOf<NonNullable<Catalog['stationList']>[number]>(supabase.from('kitchen_stations').select('id, name, is_default, sort').eq('branch_id', branchId).eq('is_active', true)) : none,
          branchId && wantsDelivery ? rowsOf<NonNullable<Catalog['channels']>[number]>(supabase.from('delivery_channels').select('id, display_name, platform').eq('branch_id', branchId).eq('is_active', true)) : none,
          wantsMods ? rowsOf<NonNullable<Catalog['modGroups']>[number]>(supabase.from('modifier_groups').select('*').eq('tenant_id', tid).order('sort')) : none,
          wantsMods ? allRows<ModifierOption>((a, b) => supabase.from('modifier_options').select('*', { count: 'exact' }).eq('tenant_id', tid).eq('is_active', true).order('sort').order('id').range(a, b)) : none,
          wantsMods ? allRows<NonNullable<Catalog['itemGroups']>[number]>((a, b) => supabase.from('item_modifier_groups').select('item_id, group_id, sort', { count: 'exact' }).eq('tenant_id', tid).order('item_id').order('group_id').range(a, b)) : none,
          wantsPromos ? rowsOf<NonNullable<Catalog['promos']>[number]>(supabase.from('promotions').select('*').eq('tenant_id', tid).eq('is_active', true)) : none,
          rowsOf<NonNullable<Catalog['staff']>[number]>(supabase.from('memberships').select('user_id, display_name, bookable, color, is_driver').eq('tenant_id', tid).eq('is_active', true).order('display_name')),
        ])
        if (!live) return
        const next = { items, categories, customers, stations: stationList.length, stationList, channels, modGroups, modOptions, itemGroups, promos, staff }
        fresh = true
        setCatalog({ ...next, savedAt: new Date().toISOString() }); setLoadState('ready')
        saveCatalog(tid, next).catch(() => { if (live) setWarn(t('This device could not keep a copy of the products for selling offline.')) })
      } catch (e) {
        // the copy saved on this device stays as it is: a half-read catalogue must never replace it
        if (live) { setLoadErr(friendly((e as Error).message ?? '')); setLoadState('failed') }
      }
    })()
    return () => { live = false }
  }, [tenant.id, online, branchId, wantsDelivery, wantsMods, wantsPromos, reloadKey]) // eslint-disable-line react-hooks/exhaustive-deps
  /** a record added from the till goes into the catalogue on screen and into the copy kept for offline */
  const patchCatalog = (fn: (c: Catalog) => Catalog) => {
    if (!catalog) return
    const next = fn(catalog)
    setCatalog(next)
    saveCatalog(tenant.id, next).catch(() => undefined)
  }

  // ---- checkout handed over from the calendar, a job card or a table
  useEffect(() => {
    const c = (loc_.state as { checkout?: CheckoutContext } | null)?.checkout
    if (!c) return
    setCtx(c); setLines(c.lines); setCustomer(c.customer); setSel(0)
    nav(loc_.pathname, { replace: true, state: null })
  }, [loc_.state, loc_.pathname, nav])

  // ---- the customer's price list (wholesale, VIP…): re-price lines that were not changed by hand
  useEffect(() => {
    let live = true
    const apply = (pl: { pct: number; prices: Record<string, number> } | null) => {
      if (!live) return
      setPriceList(pl)
      setLines((cur) => cur.map((l) => {
        const it = l.item_id ? items.find((x) => x.id === l.item_id) : null
        if (!it || l.unit_price !== l.list_price || l.customer_package_id || it.item_type === 'gift_card') return l
        if (ctx && !ctx.exchange) return l   // prices handed over from a job card, quotation or table stay as they are
        const extra = (l.modifiers ?? []).reduce((a, m) => a + m.price, 0)
        const base = pl ? (pl.prices[it.id] ?? (pl.pct > 0 ? Math.round((it.price * (100 - pl.pct)) / 100) : it.price)) : it.price
        return { ...l, unit_price: base + extra, list_price: base + extra }
      }))
    }
    const listId = customer?.price_list_id
    if (!listId || !online) { apply(null); return () => { live = false } }
    void Promise.all([supabase.from('price_lists').select('discount_pct, is_active').eq('id', listId).maybeSingle(),
                      fetchAll<{ item_id: string; price: number }>((a, b) => supabase.from('price_list_items').select('item_id, price').eq('list_id', listId).order('item_id').range(a, b)).then((data) => ({ data, error: null }), (error: unknown) => ({ data: null, error }))])
      .then(([pl, pi]) => {
        // a price list that could not be read must not pass silently as "no price list"
        if ((pl.error || pi.error) && live) setWarn(t('This customer’s price list could not be loaded. The usual prices are used.'))
        apply(!pl.error && !pi.error && pl.data?.is_active ? { pct: Number(pl.data.discount_pct), prices: Object.fromEntries(((pi.data ?? []) as { item_id: string; price: number }[]).map((x) => [x.item_id, Number(x.price)])) } : null)
      })
    return () => { live = false }
  }, [customer?.price_list_id, online]) // eslint-disable-line react-hooks/exhaustive-deps

  // ---- delivery zones (own delivery)
  const ownDelivery = s.has('own_delivery')
  useEffect(() => {
    if (!ownDelivery || !online) return
    void supabase.from('delivery_zones').select('id, name, name_ar, fee, min_order, eta_min, branch_id').eq('tenant_id', tenant.id).eq('is_active', true).order('name')
      .then(({ data, error }) => {
        if (error) { setWarn(t('The delivery zones could not be loaded.')); return }
        setZones(((data ?? []) as (DeliveryZone & { branch_id: string | null })[]).filter((z) => !z.branch_id || z.branch_id === branchId))
      })
  }, [tenant.id, online, ownDelivery, branchId]) // eslint-disable-line react-hooks/exhaustive-deps
  /** own delivery chosen or changed: the zone's fee is a line on the bill (taxed as any other line) */
  const applyDelivery = (d2: DeliveryInfo | null) => {
    setDelivery(d2)
    setLines((cur) => {
      const rest = cur.filter((l) => l.key !== 'delivery-fee')
      return d2?.fee ? [...rest, { key: 'delivery-fee', item_id: null, name: `Delivery fee${d2.zone_name ? ` · ${d2.zone_name}` : ''}`, name_ar: 'رسوم التوصيل', qty: 1, unit_price: d2.fee, list_price: d2.fee, discount: 0, tax_rate: tenant.vat_rate }] : rest
    })
  }
  // ---- the customer's loyalty tier and punch cards
  const extrasFailed = () => setWarn(t('This customer’s points, cards or packages could not be loaded.'))
  useEffect(() => {
    setTier(null); setPunches([])
    if (!customer || !online) return
    void rpc<{ id: string | null; name: string; name_ar: string | null; earn_multiplier: number }[]>('customer_tier', { p_customer: customer.id }).then((r) => setTier(r[0]?.id ? r[0] : null)).catch(() => { setTier(null); extrasFailed() })
    void rpc<typeof punches>('customer_punches', { p_customer: customer.id }).then(setPunches).catch(() => { setPunches([]); extrasFailed() })
  }, [customer, online]) // eslint-disable-line react-hooks/exhaustive-deps
  const redeemPunch = (p: (typeof punches)[number]) => {
    const it = items.find((i) => i.id === p.reward_item_id)
    if (!it) { setWarn(t('The reward of this card is not on sale any more.')); return }
    setLines((cur) => [...cur, { key: uuid(), item_id: it.id, name: it.name, name_ar: it.name_ar, qty: 1, unit_price: it.price, list_price: it.price, discount: 0, tax_rate: it.tax_rate ?? tenant.vat_rate, punch_program_id: p.program_id }])
  }

  // ---- the customer's packages and points
  const wantsPackages = s.has('memberships'), wantsLoyalty = s.has('loyalty')
  useEffect(() => {
    setPkgs([]); setPoints(null)
    if (!customer || !online) return
    if (wantsPackages) void supabase.from('customer_packages').select('*').eq('customer_id', customer.id).eq('status', 'active').then(({ data, error }) => { if (error) extrasFailed(); else setPkgs((data ?? []) as CustomerPackage[]) })
    if (wantsLoyalty) void rpc<number>('customer_points', { p_customer: customer.id }).then(setPoints).catch(() => { setPoints(null); extrasFailed() })
  }, [customer, online, wantsPackages, wantsLoyalty]) // eslint-disable-line react-hooks/exhaustive-deps

  // QR / kiosk orders waiting for staff
  const wantsQr = s.has('qr_ordering')
  const loadIncoming = useCallback(async () => {
    if (!wantsQr || !branchId || !online) return
    const { data, error } = await supabase.from('online_orders').select('*').eq('branch_id', branchId).in('status', ['pending', 'accepted']).is('sale_id', null).order('created_at')
    if (error) return   // asked again every ten seconds; the last good list stays on screen
    setIncoming(((data ?? []) as OnlineOrder[]).filter((o) => o.status === 'pending' || o.source === 'kiosk'))
  }, [wantsQr, branchId, online])
  useEffect(() => { void loadIncoming(); const id = window.setInterval(() => void loadIncoming(), 10_000); return () => clearInterval(id) }, [loadIncoming])

  useEffect(() => ls.set('zt.posmode', mode), [mode])

  const items = useMemo(() => catalog?.items ?? [], [catalog])
  const filtered = useMemo(() => {
    const n = norm(q)
    // variants appear through their template, unless searched for
    return items.filter((i) => (!cat || i.category_id === cat) && (!i.parent_id || !!n) &&
      (!n || norm(i.name).includes(n) || norm(i.name_ar ?? '').includes(n) || i.barcode === q.trim() || (i.sku ?? '').toLowerCase() === n))
  }, [items, q, cat])

  // promotions are recalculated on every change; the server applies the same rules and caps the claim
  const priced = useMemo(() => wantsPromos ? applyPromotions(lines, catalog?.promos ?? [], items, coupon) : lines, [lines, catalog?.promos, items, coupon, wantsPromos])
  // the service charge (Settings → Business): a percentage of the items being paid, added as a line of its own. The server checks the amount.
  const svcPct = Math.min(100, Math.max(0, Number(st.service_charge_pct ?? 0)))
  const [svcOff, setSvcOff] = useState(false)
  const tableLike = Boolean(ctx?.open_order_id || ctx?.table || (ctx?.label && !ctx.appointment_id && !ctx.work_order_id && !ctx.online_order_id && !ctx.exchange && !ctx.sales_doc_id))
  const svcOn = svcPct > 0 && !ctx?.exchange && (st.service_charge_on === 'all' || tableLike || (s.has('kitchen') && (catalog?.stations ?? 0) > 0 && orderType === 'dine_in'))
  const payLines = useMemo(() => {
    const picked = splitKeys ? priced.filter((l) => splitKeys.includes(l.key)) : priced
    if (!svcOn || svcOff) return picked
    // counted on the items after their discounts; not on a delivery fee, a voucher, a package or a prepaid session
    const base = picked.reduce((a, l) => {
      const type = items.find((i) => i.id === l.item_id)?.item_type
      if (l.key === 'delivery-fee' || l.customer_package_id || type === 'gift_card' || type === 'package') return a
      const c = calcLine(l, tenant.prices_include_tax)
      return a + (tenant.prices_include_tax ? c.total : c.net)
    }, 0)
    const amount = Math.round((base * Math.round(svcPct * 100)) / 10000)
    return amount > 0 ? [...picked, { key: 'service-charge', kind: 'service_charge' as const, item_id: null, name: 'Service charge', name_ar: 'رسوم الخدمة', qty: 1, unit_price: amount, list_price: amount, discount: 0, tax_rate: tenant.vat_rate }] : picked
  }, [priced, splitKeys, svcOn, svcOff, svcPct, items, tenant.prices_include_tax, tenant.vat_rate])
  const svcLine = payLines.find((l) => l.kind === 'service_charge')
  /** the tip keyed in the payment window, sent with the sale */
  const tipRef = useRef<{ amount: number; tender: 'cash' | 'card' } | null>(null)
  const totals = useMemo(() => calcCart(payLines, tenant.prices_include_tax), [payLines, tenant.prices_include_tax])
  const deposit = ctx?.deposit ? Math.min(ctx.deposit, totals.total - totals.packages) : 0
  const exchangeUse = ctx?.exchange ? Math.min(ctx.exchange.credit, Math.max(totals.total - totals.packages - deposit, 0)) : 0
  const due = totals.total - totals.packages - deposit - exchangeUse

  const groupsOf = useCallback((itemId: string) => {
    const ids = (catalog?.itemGroups ?? []).filter((x) => x.item_id === itemId).sort((a, b) => a.sort - b.sort).map((x) => x.group_id)
    return (catalog?.modGroups ?? []).filter((g) => ids.includes(g.id)).sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id))
  }, [catalog])

  /** the customer's price list (fixed item price, else the list's % off), else the catalogue price */
  const priceFor = useCallback((i: Pick<Item, 'id' | 'price'>) => {
    if (!priceList) return i.price
    const p = priceList.prices[i.id]
    return p != null ? p : priceList.pct > 0 ? Math.round((i.price * (100 - priceList.pct)) / 100) : i.price
  }, [priceList])

  const addLine = useCallback((i: Item, qty = 1, mods: ModifierOption[] = [], serial?: string) => {
    const extra = mods.reduce((a, o) => a + o.price, 0)
    const base = priceFor(i)
    setLines((cur) => {
      const idx = mods.length || serial ? -1 : cur.findIndex((l) => l.item_id === i.id && l.discount === 0 && l.unit_price === base && !l.note && !l.modifiers?.length && !l.customer_package_id && !l.fired && !l.serials)
      if (idx >= 0) { const next = [...cur]; next[idx] = { ...next[idx], qty: Math.round((next[idx].qty + qty) * 1000) / 1000 }; setSel(idx); return next }
      setSel(cur.length)
      return [...cur, { key: uuid(), item_id: i.id, name: i.name, name_ar: i.name_ar, qty, unit_price: base + extra, list_price: base + extra, serials: serial ? [serial] : undefined,
                        discount: 0, tax_rate: i.tax_rate ?? tenant.vat_rate, modifiers: mods.map((o) => ({ id: o.id, name: o.name, name_ar: o.name_ar, price: o.price })),
                        staff_id: i.item_type === 'service' && s.member?.user_id ? s.member.user_id : null }]
    })
  }, [tenant.vat_rate, s.member, priceFor])

  /** tap or scan: variants → choose size/colour, add-ons → choose options, sold by weight → enter the weight */
  const add = useCallback((i: Item, qty?: number) => {
    if (i.item_type === 'gift_card') return setGiftFor(i)
    if ((i as Item & { track_serial?: boolean }).track_serial) return setSerialFor(i)
    if (i.is_template) return setVariantOf(i)
    if (wantsMods && groupsOf(i.id).length) return setModFor(i)
    if (i.sold_by_weight && qty == null) return setWeighFor(i)
    addLine(i, qty ?? 1)
  }, [groupsOf, addLine, wantsMods])

  /** nothing has this code: say so where the cashier will notice (bar, tone, red box) and empty the box for the next scan */
  function notFound(text: string) {
    setMiss(text); setQ(''); setMsg(null); lowTone()
    search.current?.focus()
  }
  // "3*" then scan/enter = quantity 3; scale labels carry the PLU and the weight or price
  function scan(raw: string) {
    if (!raw) return
    const pre = st.scale_prefix ?? '20', len = st.scale_plu_len ?? 5
    if (s.has('weighed') && /^\d{13}$/.test(raw) && raw.startsWith(pre)) {
      const plu = raw.slice(pre.length, pre.length + len), val = Number(raw.slice(pre.length + len, 12))
      const it = items.find((x) => x.plu && Number(x.plu) === Number(plu))
      if (it) {
        const qty = st.scale_mode === 'price' ? Math.round((val / Math.max(it.price, 1)) * 1000) / 1000 : val / 1000
        addLine(it, qty); setQ(''); setMiss(null); return
      }
    }
    const m = raw.match(/^(\d+(?:[.,]\d+)?)\*(.*)$/)
    const typedQty = m ? parseQty(m[1]) : NaN
    const qty = typedQty > 0 ? typedQty : undefined
    const code = m ? m[2].trim() : raw
    if (m && !code) return   // "3*" alone: the code is still to come
    const exact = items.find((i) => i.barcode === code || (i.sku && i.sku.toLowerCase() === code.toLowerCase()))
    const n = norm(code)
    // one product matching by name is what Enter adds. The search runs on the code itself, not on what the box
    // holds now: with a quantity prefix that is only a part of it, and a scan replayed after loading finds the box empty
    const byName = n ? items.filter((i) => (!cat || i.category_id === cat) && (norm(i.name).includes(n) || norm(i.name_ar ?? '').includes(n))) : []
    const pick = exact ?? (byName.length === 1 ? byName[0] : null)
    if (pick) { add(pick, qty); setQ(''); setMiss(null); return }
    if (byName.length > 1) { if (!q.trim()) setQ(code); return }   // several products match: the cashier picks one from the list
    // the catalogue is still arriving: wait for it rather than call a product unknown
    if (loadState === 'loading') { pendingScan.current.push(raw); setQ(''); setMsg(t('Still loading the products. {code} is looked up as soon as they arrive.', { code })); return }
    notFound(code)
  }
  useEffect(() => {
    if (loadState === 'loading' || !pendingScan.current.length) return
    const waiting = pendingScan.current
    pendingScan.current = []
    setMsg(null)
    for (const raw of waiting) scan(raw)
  }, [loadState, catalog]) // eslint-disable-line react-hooks/exhaustive-deps
  /** an item added from the till: into the catalogue and straight onto the ticket */
  function itemAdded(row: Item) {
    patchCatalog((c) => ({ ...c, items: [...c.items.filter((x) => x.id !== row.id), row].sort((a, b) => a.name.localeCompare(b.name)) }))
    setMiss(null); setQ('')
    addLine(row, 1)
  }

  // a line with a serial number is one unit; scan another serial for a second one
  const setQty = (idx: number, qty: number) => setLines((cur) => qty <= 0 ? cur.filter((_, i) => i !== idx) : cur.map((l, i) => (i === idx ? { ...l, qty: l.serials?.length ? 1 : qty } : l)))
  // the selection never points past the last line (after a line is removed)
  useEffect(() => { if (sel > 0 && sel >= lines.length) setSel(Math.max(lines.length - 1, 0)) }, [sel, lines.length])

  const hasKitchen = s.has('kitchen') && (catalog?.stations ?? 0) > 0
  const hub = useHub()
  const showImages = Boolean(st.pos_show_images)
  // a table or a tab; an exchange, a quotation, a booking or a job card are counter sales that carry a context
  const isTable = tableLike
  // sold or cleared: back to the products for the next customer
  useEffect(() => { if (!lines.length) setCartOpen(false) }, [lines.length])
  const usesStaff = s.has('commissions') || s.has('appointments')
  const tableDirty = isTable && sigOf(lines) !== savedSig
  const canPark = !isTable && (lines.length > 0 || Boolean(ctx?.exchange))
  const canAddItem = online && s.can('catalog.manage')

  /** back to an empty till, without asking (after a sale, a park, or once the cashier has confirmed) */
  /** the order type that was chosen before a table was opened: it comes back when the table is left */
  const typeBeforeTable = useRef<OrderType | null>(null)
  const reset = () => {
    attempt.current = { sig: '', id: '', refund: '' }
    if (typeBeforeTable.current) { setOrderType(typeBeforeTable.current); typeBeforeTable.current = null }
    setLines([]); setCustomer(null); setSaleNote(''); setSel(0); setTable(''); setCtx(null); setCoupon(null); setSplitKeys(null); setMsg(null); setDelivery(null)
    setKept(null); setPlanErr(null); setWarn(null); setSavedSig(sigOf([])); approval.setError(null); setSvcOff(false); tipRef.current = null
  }
  const snapshot = (): Held => ({ id: uuid(), at: new Date().toISOString(), lines, customer, note: saleNote || undefined, ctx, delivery, coupon, orderType, table })
  const park = () => { if (!canPark) return; saveHeld([...held, snapshot()]); reset() }
  /** leaving a table: its unsaved changes are lost, so ask first; an unchanged table closes at once */
  const leaveTable = async () => !tableDirty || await confirm({ title: t('Close this order without saving?'), body: t('What was added or changed since the last save will be lost.'), confirmLabel: t('Close without saving'), danger: true })
  /** Clear / Close: asks before anything on the ticket is thrown away */
  async function askClear() {
    if (isTable) { if (!(await leaveTable())) return }
    else if (lines.length || ctx?.exchange) {
      const body = ctx?.exchange
        ? t('The exchange is dropped: nothing is returned on invoice {n} and the items on this ticket are removed.', { n: ctx.exchange.number })
        : t('Everything on the ticket is removed. Lines: {n}. Total: {total}.', { n: lines.length, total: fmt(totals.total, tenant, lang) })
      if (!(await confirm({ title: t('Clear this sale?'), body, confirmLabel: t('Start over'), danger: true }))) return
    }
    reset()
  }
  /** before another order takes the screen: a counter sale is parked so nothing is lost; a changed table asks */
  async function makeRoom(): Promise<Held[] | null> {
    if (isTable) return (await leaveTable()) ? held : null
    return canPark ? [...held, snapshot()] : held
  }
  async function recall(h: Held) {
    const list = await makeRoom()
    if (!list) return
    saveHeld(list.filter((x) => x.id !== h.id))
    reset()
    setLines(h.lines); setCustomer(h.customer); setSaleNote(h.note ?? ''); setCtx(h.ctx ?? null); setDelivery(h.delivery ?? null); setCoupon(h.coupon ?? null)
    setOrderType(h.orderType ?? 'takeaway'); setTable(h.table ?? '')
  }
  async function dropHeld(h: Held) {
    const total = fmt(calcCart(h.lines, tenant.prices_include_tax).total, tenant, lang)
    const body = h.ctx?.exchange
      ? t('Lines: {n}. Total: {total}. The exchange on invoice {inv} is dropped with it.', { n: h.lines.length, total, inv: h.ctx.exchange.number })
      : t('Lines: {n}. Total: {total}. It cannot be brought back.', { n: h.lines.length, total })
    if (!(await confirm({ title: t('Delete this parked sale?'), body, confirmLabel: t('Delete'), danger: true }))) return
    saveHeld(held.filter((x) => x.id !== h.id))
  }
  async function payKiosk(o: OnlineOrder) {
    setDialog(null)
    const list = await makeRoom()
    if (!list) return
    const parked = list.length > held.length
    if (parked) saveHeld(list)
    const cl: CartLine[] = o.lines.map((l) => {
      const it = items.find((x) => x.id === l.item_id)
      const mods = (catalog?.modOptions ?? []).filter((m) => (l.modifiers ?? []).includes(m.id))
      return { key: l.key, item_id: l.item_id, name: it?.name ?? l.name, name_ar: it?.name_ar ?? null, qty: Number(l.qty), unit_price: Number(l.unit_price), list_price: Number(l.unit_price),
               discount: 0, tax_rate: it?.tax_rate ?? tenant.vat_rate, note: l.note ?? undefined, modifiers: mods.map((m) => ({ id: m.id, name: m.name, name_ar: m.name_ar, price: m.price })) }
    })
    // what was parked took its customer, note and delivery with it
    if (parked || isTable) reset()
    setKept(null); setSplitKeys(null)
    setCtx({ lines: cl, customer: null, online_order_id: o.id, label: `${t('Kiosk')} #${o.number}` }); setLines(cl); setSel(0)
    if (parked) setMsg(t('The sale that was on screen is parked.'))
  }

  // ---- customer display (a second window or screen on this device)
  useEffect(() => {
    if (!s.has('customer_display') || typeof BroadcastChannel === 'undefined') return
    const ch = new BroadcastChannel(`zt-display-${tenant.id}`)
    ch.postMessage({ type: 'cart', business: lang === 'ar' && tenant.name_ar ? tenant.name_ar : tenant.name, logo: tenant.logo_url, currency: tenant.currency, decimals: d, lang, tax_label: tenant.settings?.tax_label,
      lines: payLines.map((l) => ({ name: lineName(l), qty: l.qty, total: calcLine(l, tenant.prices_include_tax).total, promo: l.promo_discount ? l.promo_name : null })),
      promo: totals.promo, tax: totals.tax, total: totals.total, due, customer: customer?.name ?? null, points })
    ch.close()
  })

  // ---- keyboard shortcuts. The handler is replaced on every render so it always sees the ticket as it is now.
  onKey.current = (e: KeyboardEvent) => {
    // a dialog on top owns the keyboard: no shortcut reaches the ticket behind it
    if (!shiftId || !s.branch || modalOpen() || printing) return
    const el = document.activeElement as HTMLElement | null
    const typing = Boolean(el && (['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName) || el.isContentEditable))
    const inSearch = el === search.current
    const map: Record<string, () => void> = {
      F2: () => search.current?.focus(),
      F3: () => setDialog('customer'),
      F4: () => lines.length && setDialog('qty'),
      F6: () => lines.length && setDialog('discount'),
      F7: () => lines.length && setNoteFor(sel),
      F8: () => { if (!payLines.length || busy) return; if (due <= 0) void finish([], 0); else setDialog('pay') },
      F9: () => (canPark ? park() : setDialog('held')),
      F10: () => lines.length && setCartDisc(true),
    }
    const fn = map[e.key]
    if (fn) { e.preventDefault(); fn(); return }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      // in a field other than the search box the arrows belong to the field
      if (typing && !inSearch) return
      e.preventDefault(); setSel((x) => (e.key === 'ArrowDown' ? Math.min(x + 1, Math.max(lines.length - 1, 0)) : Math.max(x - 1, 0)))
    } else if (e.key === 'Delete') {
      // while typing, Delete edits the text; in the empty search box it removes the selected line
      if (typing && !(inSearch && q === '')) return
      if (lines[sel]) { e.preventDefault(); setQty(sel, 0) }
    } else if ((e.key === '+' || e.key === '-') && !typing && lines[sel]) {
      e.preventDefault(); setQty(sel, lines[sel].qty + (e.key === '+' ? 1 : -1))
    }
  }
  useEffect(() => {
    const k = (e: KeyboardEvent) => onKey.current(e)
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  }, [])

  // ---- package sessions on a service line
  const pkgFor = (l: CartLine) => pkgs.find((p) => p.kind === 'sessions' && (p.sessions_total ?? 0) - p.sessions_used >= l.qty && (!p.covers || (l.item_id && p.covers.includes(l.item_id))))
  async function togglePackage(idx: number) {
    const l = lines[idx]
    if (l.customer_package_id) return setLines(lines.map((x, i) => (i === idx ? { ...x, customer_package_id: null, package_value: null } : x)))
    const p = pkgFor(l); if (!p) return
    try {
      const value = await rpc<number>('package_session_value', { p_id: p.id, p_sessions: Math.round(l.qty) })
      setLines((cur) => cur.map((x) => (x.key === l.key ? { ...x, qty: Math.round(x.qty), customer_package_id: p.id, package_value: Math.min(value, Math.round(x.qty * x.unit_price)) } : x)))
    } catch (e) { approval.setError(t(posError(e))) }
  }

  /** a refusal because of the package: said in plain words, with the way out for the owner. true = handled here */
  const planRefusal = (e: unknown) => {
    const m = (e as { message?: string })?.message ?? ''
    if (!PLAN_REFUSAL.test(m)) return false
    setPlanErr(friendly(m)); return true
  }

  // ---- table orders: save / send to the kitchen
  async function saveTable(fire: boolean) {
    if (!ctx) return
    setBusy(true); setMsg(null); setPlanErr(null)
    try {
      const sent = lines
      const o = await approval.run(async (pin) => {
        try {
          return await rpc<OpenOrder>('save_open_order', { p: {
            id: ctx.open_order_id ?? null, branch_id: s.branch!.id, table_id: ctx.table?.id ?? null, label: ctx.label ?? null, customer_id: customer?.id ?? null, fire, approver_pin: pin ?? null,
            lines: sent.map((l) => ({ key: l.key, item_id: l.item_id, qty: l.qty, note: l.note ?? null, modifiers: (l.modifiers ?? []).map((m) => m.id), staff_id: l.staff_id ?? null })) } })
        } catch (e) { if (planRefusal(e)) return null; throw e }
      })
      if (o) {
        if (fire) { reset(); setMsg(t('Sent to the kitchen')) }
        else { setCtx({ ...ctx, open_order_id: o.id }); setLines(sent.map((l) => ({ ...l, fired: o.lines.find((x) => x.key === l.key)?.fired ?? l.fired }))); setSavedSig(sigOf(sent)); setMsg(t('Saved')) }
      }
    } finally { setBusy(false) }
  }
  async function openTable(o: OpenOrder | null, tb: DiningTable | null, label?: string) {
    setDialog(null)
    const list = await makeRoom()
    if (!list) return
    const parked = list.length > held.length
    if (parked) saveHeld(list)
    const cl: CartLine[] = (o?.lines ?? []).map((l) => {
      const it = items.find((x) => x.id === l.item_id)
      const mods = (catalog?.modOptions ?? []).filter((m) => (l.modifiers as unknown as string[] ?? []).includes(m.id))
      return { key: l.key, item_id: l.item_id, name: it?.name ?? l.name, name_ar: it?.name_ar ?? null, qty: Number(l.qty), unit_price: Number(l.unit_price), list_price: Number(l.unit_price),
               discount: 0, tax_rate: it?.tax_rate ?? tenant.vat_rate, note: l.note ?? undefined, fired: Boolean(l.fired),
               modifiers: mods.map((m) => ({ id: m.id, name: m.name, name_ar: m.name_ar, price: m.price })), staff_id: (l.staff_id as string | null) ?? null }
    })
    const typeBefore = typeBeforeTable.current ?? orderType
    // what was parked took its customer, note and delivery with it; another table's leftovers do not carry over either
    if (parked || isTable) reset()
    typeBeforeTable.current = typeBefore
    setCtx({ lines: cl, customer: null, open_order_id: o?.id, table: tb, label: o?.label ?? tb?.name ?? label })
    setLines(cl); setSel(0); setOrderType('dine_in'); setTable(tb?.name ?? ''); setSavedSig(sigOf(cl)); setSplitKeys(null)
    if (parked) setMsg(t('The sale that was on screen is parked.'))
  }

  // ---- completing the sale
  // the same cart paid the same way keeps its id, so trying again after a lost answer cannot create a second sale
  const attempt = useRef({ sig: '', id: '', refund: '' })
  function buildPayload(tenders: TenderEntry[]) {
    const sig = JSON.stringify([payLines, customer?.id, tenders, delivery, ctx, coupon, tipRef.current])
    if (attempt.current.sig !== sig) attempt.current = { sig, id: uuid(), refund: uuid() }
    return {
      tenant_id: tenant.id, branch_id: s.branch!.id, shift_id: shiftId, client_id: attempt.current.id, customer_id: customer?.id ?? null,
      device_created_at: new Date().toISOString(), catalog_at: catalog?.savedAt ?? null, coupon, note: saleNote.trim() || null,
      tip: tipRef.current && tipRef.current.amount > 0 ? tipRef.current : undefined,
      no_service_charge: svcOn && svcOff ? true : undefined,
      lines: payLines.map((l) => ({ item_id: l.item_id, name: l.item_id ? null : l.name, kind: l.kind, qty: l.qty, unit_price: l.unit_price, discount: l.discount, note: l.note ?? null,
        modifiers: (l.modifiers ?? []).map((m) => m.id), staff_id: l.staff_id ?? null, promo_discount: l.promo_discount ?? 0, customer_package_id: l.customer_package_id ?? null, gift_code: l.gift_code ?? null, serials: l.serials ?? undefined, punch_program_id: l.punch_program_id ?? undefined })),
      kitchen: hasKitchen && !ctx?.open_order_id ? { order_type: tenders.some((x) => x.tender === 'platform') ? 'delivery' : orderType, table_no: orderType === 'dine_in' ? table : null, hub: hubConnected() } : null,
      payments: tenders.map((x) => ({ tender: x.tender, amount: x.amount, reference: x.reference ?? null, method: x.method ?? null })),
      channel_id: tenders.find((x) => x.tender === 'platform')?.channel_id ?? null,
      external_ref: tenders.find((x) => x.tender === 'platform')?.reference ?? null,
      appointment_id: ctx?.appointment_id ?? null, work_order_id: ctx?.work_order_id ?? null,
      open_order_id: ctx?.open_order_id ?? null, open_order_keys: ctx?.open_order_id ? payLines.filter((l) => !l.kind).map((l) => l.key) : undefined,
      online_order_id: ctx?.online_order_id ?? null, sales_doc_id: ctx?.sales_doc_id ?? null,
      delivery: delivery ? { address: delivery.address, phone: delivery.phone, note: delivery.note, driver_id: delivery.driver_id, zone_id: delivery.zone_id ?? null } : undefined,
    }
  }

  const lineName = (l: CartLine) => `${nameOf(l) || l.name}${l.modifiers?.length ? ` (${l.modifiers.map((m) => nameOf(m)).join(', ')})` : ''}`
  function receiptFromCart(tenders: TenderEntry[], change: number, number: string, offline: boolean): ReceiptData {
    const auto: TenderEntry[] = [...(totals.packages ? [{ tender: 'package' as const, amount: totals.packages }] : []), ...(deposit ? [{ tender: 'deposit' as const, amount: deposit }] : [])]
    return {
      number, doc_type: 'invoice', created_at: new Date().toISOString(), offline,
      lines: payLines.map((l) => ({ name: lineName(l), qty: l.qty, line_total: calcLine(l, tenant.prices_include_tax).total, promo: l.promo_discount ? l.promo_name : undefined })),
      subtotal: totals.net, tax_total: totals.tax, total: totals.total, discount_total: totals.discount + totals.promo,
      payments: [...auto, ...tenders].map((x) => ({ tender: x.tender, amount: x.amount, method: x.method, status: x.tender === 'payment_link' ? 'pending' : 'captured' })),
      change, tip: tipRef.current, customer, note: saleNote.trim() || null, cashier: s.member?.display_name,
    }
  }

  /** Cash changed hands: the drawer on this device's printer opens. With "print after each sale", the receipt goes to that printer too. */
  function atTheDrawer(receipt: ReceiptData, clientId: string, cashBack = 0) {
    if (cashBack > 0 || receipt.payments.some((p) => p.tender === 'cash' && p.amount !== 0) || receipt.tip?.tender === 'cash') void openDrawer(clientId)
    if (autoPrint() && devicePrinter()) setPrinting({ ...receipt, paper: 'hub' })
  }

  /** Builds one kitchen ticket per station from the cart (same routing as the cloud) and sends it to the branch hub. */
  function sendToHub(clientId: string, ref: string) {
    if (!hasKitchen || !hubPaired() || !catalog || ctx?.open_order_id) return
    const stations = catalog.stationList ?? []
    const fallback = [...stations].sort((a, b) => Number(b.is_default) - Number(a.is_default) || a.sort - b.sort)[0]
    if (!fallback) return
    const routeOf = (itemId: string | null) => {
      const it = items.find((x) => x.id === itemId); const c = catalog.categories.find((x) => x.id === it?.category_id)
      return stations.some((x) => x.id === c?.station_id) ? c!.station_id! : fallback.id
    }
    const groups = new Map<string, CartLine[]>()
    for (const l of payLines) { if (l.key === 'delivery-fee' || l.kind) continue; const sid = routeOf(l.item_id); groups.set(sid, [...(groups.get(sid) ?? []), l]) }
    const tickets = [...groups.entries()].map(([station_id, gl]) => ({
      id: uuid(), station_id, sale_client_id: clientId, order_ref: ref, order_type: orderType, table_no: orderType === 'dine_in' ? table || null : null,
      customer_name: customer?.name ?? null, created_at: new Date().toISOString(),
      items: gl.map((l) => ({ id: uuid(), name: lineName(l), name_ar: l.name_ar, qty: l.qty, note: l.note ?? null })),
    }))
    sendTickets(tickets)
  }

  /** viaDialog: the payments were keyed in the pay dialog; they are kept until the sale goes through */
  async function finish(tenders: TenderEntry[], change: number, pin?: string, viaDialog = false) {
    setDialog(null); setPickOver(false); setCashBack(0); setPlanErr(null)
    approval.setError(null)
    if (!viaDialog) tipRef.current = null          // the one-tap buttons take no tip
    setKept(viaDialog && tenders.length ? { tenders, change, due, customerId: customer?.id ?? null } : null)
    // discount above my own limit: ask for a PIN before sending
    const lim = s.limit('sale.discount')
    const needsPin = totals.discount > 0 && s.role !== 'owner' && (!s.can('sale.discount') || (lim !== null && totals.discountPct > lim))
    let usedPin = Boolean(pin)
    const needsServer = Boolean(payLines.some((l) => l.punch_program_id || l.serials?.length || items.find((i) => i.id === l.item_id)?.item_type === 'gift_card') || ctx?.exchange || ctx?.sales_doc_id || ctx?.appointment_id || ctx?.work_order_id || ctx?.open_order_id || ctx?.online_order_id
      || delivery || totals.packages || tenders.some((x) => ['loyalty', 'gift_card', 'cod'].includes(x.tender)))
    /** Why this sale cannot be taken without internet. Only the server can check a PIN or a balance, and a sale that
     *  it would refuse later must not be paid for now. */
    const blocked = () =>
      needsPin || usedPin ? 'No internet: a manager PIN cannot be checked. Lower the discount to your limit, or wait for the connection.'
        : tenders.some((x) => x.tender === 'payment_link') ? 'Payment links need internet.'
        : needsServer ? 'This checkout needs internet (package, deposit, points or table).'
        : tenders.some((x) => x.tender === 'store_credit') || (tenders.some((x) => x.tender === 'on_account') && !s.can('sale.over_credit'))
          ? 'No internet: the customer balance cannot be checked. Take cash or card.' : null
    if (needsPin && !pin && isCloudUp()) {
      setPreApproval(() => (p: string) => { setPreApproval(null); void finish(tenders, change, p, viaDialog) })
      return
    }
    setBusy(true)
    const payload = buildPayload(tenders)
    const offlineSale = async () => {
      const why = blocked()
      if (why) { approval.setError(t(why)); return }
      // paired with a hub: the kitchen gets the order from it, now or as soon as it answers
      const kitchen = payload.kitchen && { ...payload.kitchen, hub: hubPaired() }
      // if the device cannot store it, the sale did not happen: say so before the goods leave
      try { await enqueueSale({ ...payload, kitchen }, { user_id: s.session!.user.id, user_name: s.member?.display_name, total: totals.total }) }
      catch { approval.setError(t('This sale could not be saved on this device. Nothing was recorded: try again before handing over the goods.')); return }
      const ref = `OFF-${payload.client_id.slice(0, 8).toUpperCase()}`
      sendToHub(payload.client_id, ref)
      const receipt = receiptFromCart(tenders, change, ref, true)
      setDone({ receipt, links: [] })
      atTheDrawer(receipt, payload.client_id)
      afterSale()
    }
    try {
      if (!isCloudUp()) { await offlineSale(); return }
      // the connection can also drop right here: a request without an answer falls back to the offline queue
      let networkDown = false, back = 0
      const sale = await approval.run(async (p) => {
        if (p) usedPin = true
        const approver_pin = p ?? pin ?? null
        const ex = ctx?.exchange
        const { data, error, status } = await (ex
          ? supabase.rpc('exchange_sale', { p: {
            sale: { ...payload, approver_pin, payments: [...(exchangeUse > 0 ? [{ tender: 'exchange', amount: exchangeUse }] : []), ...payload.payments] },
            refund: { sale_id: ex.sale_id, client_id: attempt.current.refund, reason: ex.reason, lines: ex.lines, shift_id: shiftId, approver_pin } } })
          : supabase.rpc('complete_sale', { p: { ...payload, approver_pin } })).abortSignal(AbortSignal.timeout(12_000))
        if (error) {
          if (isNetworkError(error, status)) { networkDown = true; return null }
          if (planRefusal(error)) return null
          throw error
        }
        if (!ex) return data as Sale
        const r = data as { sale: Sale; cash_back: number }
        setCashBack(r.cash_back); back = r.cash_back
        return r.sale
      }).catch((e: unknown) => { approval.setError(t(posError(e))); return null })
      if (networkDown) { reportCloud(false); await offlineSale(); return }
      if (sale) {
        if (payload.kitchen?.hub) sendToHub(payload.client_id, sale.number)
        const receipt = { ...receiptFromCart(tenders, change, sale.number, false), created_at: sale.created_at, subtotal: sale.subtotal, tax_total: sale.tax_total, total: sale.total }
        setDone({ receipt, links: sale.links ?? [], token: (sale as Sale & { public_token?: string }).public_token })
        atTheDrawer(receipt, payload.client_id, back)
        afterSale()
      }
    } finally { setBusy(false) }
  }
  /** after paying part of a table, keep the rest open */
  function afterSale() {
    if (ctx?.open_order_id && splitKeys) {
      const rest = lines.filter((l) => !splitKeys.includes(l.key))
      if (rest.length) { setLines(rest); setCtx({ ...ctx, lines: rest }); setSplitKeys(null); setSel(0); setSavedSig(sigOf(rest)); setKept(null); return }
    }
    reset()
  }
  const copy = (url: string) => { void copyText(url).then((ok) => setCopied(ok ? url : `!${url}`)) }

  if (!s.branch) return <div className="page"><p>{t('No branch available.')}</p></div>
  if (!shiftId) {
    return (
      <div className="page center-card">
        <h1 className="keep">{t('Open a shift to start selling')}</h1>
        <p className="muted">{t('Count the opening cash float, then start the shift.')}</p>
        <Link className="button primary big" to="/shift">{t('Open shift')}</Link>
      </div>
    )
  }

  const line = lines[sel]
  const staffName = (id?: string | null) => catalog?.staff?.find((m) => m.user_id === id)?.display_name
  const hasCoupons = (catalog?.promos ?? []).some((p) => p.coupon_code)
  const tz = shopTz(s.branch.timezone)
  const clockOf = (iso: string) => new Date(iso).toLocaleTimeString(loc(lang), { hour: '2-digit', minute: '2-digit', timeZone: tz })
  const typed = q.trim()
  // what the product area shows when there is nothing to tap
  const grid: 'ok' | 'loading' | 'failed' | 'offline' | 'none' | 'nomatch' | 'emptycat' =
    !catalog ? (!cacheChecked || loadState === 'loading' ? 'loading' : loadState === 'failed' ? 'failed' : online ? 'loading' : 'offline')
    : filtered.length > 0 ? 'ok'
    : typed ? 'nomatch'
    : items.length === 0 ? (loadState === 'loading' ? 'loading' : 'none')
    : cat ? 'emptycat' : 'none'
  const retry = () => setReloadKey((x) => x + 1)
  const addItemButton = (code: string) => canAddItem && (
    <span className="row wrap">
      <QuickAdd<Item> kind="item" label preset={looksLikeCode(code) ? { barcode: code } : undefined} onCreated={itemAdded} />
      {looksLikeCode(code) && <span className="small">{t('Barcode {code} is saved with it.', { code })}</span>}
    </span>)
  const gridNote: ReactNode =
    grid === 'loading' ? <div className="empty span2 grid-note" role="status"><strong>{t('Loading the products…')}</strong></div>
    : grid === 'failed' ? (
      <div className="empty span2 grid-note" role="alert"><strong>{t('The products could not be loaded')}</strong>
        <span>{loadErr ? t(loadErr) : t('Check the internet connection.')}</span>
        <span><button onClick={retry}>{t('Try again')}</button></span></div>)
    : grid === 'offline' ? (
      <div className="empty span2 grid-note" role="status"><strong>{t('No internet, and no products are saved on this device yet')}</strong>
        <span>{t('Connect once: the till keeps a copy of the products and can then sell without internet.')}</span>
        <span><button onClick={retry}>{t('Try again')}</button></span></div>)
    : grid === 'nomatch' ? (
      <div className="empty span2 grid-note" role="status"><strong>{t('Nothing matches “{q}”', { q: typed })}</strong>
        <span>{cat ? t('Only this category was searched.') : t('Check the spelling, or scan the barcode again.')}</span>
        {cat && <span><button onClick={() => setCat(null)}>{t('Search all categories')}</button></span>}
        {addItemButton(typed)}</div>)
    : grid === 'emptycat' ? (
      <div className="empty span2 grid-note" role="status"><strong>{t('No products in this category')}</strong>
        <span><button onClick={() => setCat(null)}>{t('Show all products')}</button></span></div>)
    : grid === 'none' ? <p className="muted span2">{t('No products yet.')} <Link to="/products">{t('Add products')}</Link></p>
    : null
  const shownMax = mode === 'touch' ? 200 : 100
  const keptFor = kept && kept.due === due && kept.customerId === (customer?.id ?? null) ? { entries: kept.tenders, change: kept.change } : undefined
  return (
    <div className={`pos ${mode} ${showImages ? 'with-images' : ''}`}>
      <section className="pos-left">
        <div className="pos-search">
          <label className={`search-box ${miss ? 'miss' : ''}`}>
            <Search size={18} aria-hidden="true" />
            <input id="pos-search" ref={search} autoFocus={mode === 'keys'} placeholder={t('Scan barcode or search (F2)')} aria-invalid={miss ? true : undefined}
                   value={q} onChange={(e) => { setQ(e.target.value); if (miss) setMiss(null) }} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); scan(q.trim()) } }} />
            {q && <button className="icon" aria-label={t('Clear')} onClick={() => setQ('')}><X size={16} /></button>}
          </label>
          <div className="seg" role="group" aria-label={t('Input mode')}>
            <button className={mode === 'touch' ? 'on' : ''} onClick={() => setMode('touch')}><Hand size={16} aria-hidden="true" />{t('Touch')}</button>
            <button className={mode === 'keys' ? 'on' : ''} onClick={() => setMode('keys')}><Keyboard size={16} aria-hidden="true" />{t('Keyboard')}</button>
          </div>
        </div>
        {miss && (
          <div id="pos-miss" className="error row between wrap" role="alert">
            <b>{looksLikeCode(miss) ? t('No product has the code {code}', { code: miss }) : t('Nothing matches “{q}”', { q: miss })}</b>
            {addItemButton(miss)}
            <button className="icon" aria-label={t('Dismiss')} onClick={() => { setMiss(null); search.current?.focus() }}><X size={16} /></button>
          </div>)}
        {catalog && loadState === 'failed' && (
          <p id="pos-stale" className="amber-note" role="status">{t('The products could not be refreshed. The till is using the copy saved on this device.')} <button className="link" onClick={retry}>{t('Try again')}</button></p>)}
        <div className="cats">
          <button className={!cat ? 'on' : ''} onClick={() => setCat(null)} style={{ ['--cat' as string]: 'var(--ink)' }}>{t('All')}<em>{items.filter((x) => !x.parent_id).length}</em></button>
          {(catalog?.categories ?? []).map((c, idx) => (
            <button key={c.id} className={cat === c.id ? 'on' : ''} onClick={() => setCat(c.id)} style={{ ['--cat' as string]: `var(--c${(idx % 8) + 1})` }}>
              <i className="cat-dot" aria-hidden="true" />{nameOf(c)}<em>{items.filter((x) => x.category_id === c.id && !x.parent_id).length}</em>
            </button>))}
        </div>
        {mode === 'touch' ? (
          <div className="tiles">
            {filtered.slice(0, shownMax).map((i) => {
              const inCart = lines.filter((l) => l.item_id === i.id || items.find((x) => x.id === l.item_id)?.parent_id === i.id).reduce((a, l) => a + l.qty, 0)
              const idx = (catalog?.categories ?? []).findIndex((c) => c.id === i.category_id)
              const label = nameOf(i)
              return (
                <button key={i.id} className={`tile ${inCart ? 'in' : ''}`} onClick={() => add(i)} style={{ ['--cat' as string]: idx >= 0 ? `var(--c${(idx % 8) + 1})` : 'var(--muted)' }}>
                  {showImages && i.image_url
                    ? <img className="tile-img" src={i.image_url} alt="" loading="lazy" />
                    : <span className="tile-mono" aria-hidden="true">{label.trim().charAt(0)}</span>}
                  <span className="tile-name">{label}</span>
                  <span className="tile-price">{num(i.price, d)}{i.sold_by_weight ? <small>/{t('kg')}</small> : ''}</span>
                  {(i.is_template || (wantsMods && groupsOf(i.id).length > 0)) && <span className="tile-more" aria-hidden="true">⋯</span>}
                  {inCart > 0 && <span className="tile-qty" aria-label={t('In cart')}>{showQty(inCart)}</span>}
                </button>
              )
            })}
            {gridNote}
            {filtered.length > shownMax && <p className="muted small span2">{t('Showing the first {n}. Type a name or scan to find the rest.', { n: shownMax })}</p>}
          </div>
        ) : grid !== 'ok' ? <div className="stack">{gridNote}</div> : (
          <>
            <table className="list keys">
              <thead><tr><th>{t('Item')}</th><th>{t('Barcode')}</th><th className="num">{t('Price')}</th></tr></thead>
              <tbody>{filtered.slice(0, shownMax).map((i) => (
                <tr key={i.id} tabIndex={0} onClick={() => add(i)} onKeyDown={(e) => { if (e.key === 'Enter') add(i) }}>
                  <td>{nameOf(i)}</td><td className="mono">{i.barcode}</td><td className="num">{num(i.price, d)}</td></tr>
              ))}</tbody>
            </table>
            {filtered.length > shownMax && <p className="muted small">{t('Showing the first {n}. Type a name or scan to find the rest.', { n: shownMax })}</p>}
          </>
        )}
      </section>

      <section className={`pos-cart ${cartOpen ? 'open' : 'shut'}`}>
        {(hasKitchen || s.has('tables') || s.has('own_delivery') || s.has('qr_ordering') || s.has('customer_display')) && (
          <div className="order-bar">
            {s.has('qr_ordering') && <button className={`ghost incoming-btn ${incoming.some((o) => o.status === 'pending') ? 'alert' : ''}`} onClick={() => setDialog('incoming')}><Inbox size={16} aria-hidden="true" />{t('Online orders')}{incoming.length > 0 && <em className="badge">{incoming.length}</em>}</button>}
            {s.has('own_delivery') && !isTable && <button className={`ghost ${delivery ? 'on' : ''}`} onClick={() => setDialog('delivery')}><Bike size={16} aria-hidden="true" />{delivery ? t('Own delivery ✓') : t('Own delivery')}</button>}
            {s.has('customer_display') && <button className="icon" title={t('Customer display')} aria-label={t('Customer display')} onClick={() => window.open('/display', 'zt-display', 'width=1024,height=700')}><MonitorSmartphone size={18} /></button>}
            {s.has('tables') && <button className={`ghost tables-btn ${isTable ? 'on' : ''}`} onClick={() => setDialog('tables')}><LayoutGrid size={16} aria-hidden="true" />{isTable ? (ctx?.label ?? t('Table')) : t('Tables')}</button>}
            {hasKitchen && !isTable && (
              <div className="seg" role="group" aria-label={t('Order type')}>
                {(['takeaway', 'dine_in', 'delivery'] as const).map((x) => (
                  <button key={x} className={orderType === x ? 'on' : ''} onClick={() => setOrderType(x)}>{t({ takeaway: 'Takeaway', dine_in: 'Dine-in', delivery: 'Delivery' }[x])}</button>))}
              </div>)}
            {hasKitchen && !isTable && orderType === 'dine_in' && !s.has('tables') && <input id="pos-table" className="table-in" placeholder={t('Table')} value={table} onChange={(e) => setTable(e.target.value)} />}
            {hub.status !== 'off' && <span className={`hub-badge ${hub.status}`} title={t('Branch hub')}>{hub.status === 'connected' ? t('Kitchen via hub') : t('Hub reconnecting…')}{hub.unsent > 0 && ` · ${t('{n} waiting', { n: hub.unsent })}`}</span>}
          </div>
        )}
        {ctx && !isTable && (ctx.appointment_id || ctx.work_order_id || ctx.online_order_id || ctx.exchange || ctx.sales_doc_id) && (
          <div className="ctx-bar"><Ticket size={15} aria-hidden="true" />{ctx.label}{deposit > 0 && <span className="pill">{t('Deposit')} −{num(deposit, d)}</span>}{ctx.exchange && <span className="pill">{t('Returned')} {num(ctx.exchange.credit, d)}</span>}
            <button className="icon" aria-label={t('Clear')} onClick={() => void askClear()}><X size={14} /></button></div>)}
        <header className="cart-head">
          <button className="ghost" onClick={() => setDialog('customer')}><UserRound size={16} aria-hidden="true" />{customer ? customer.name : t('Walk-in customer')} <kbd>F3</kbd>
            {points != null && <em className="badge pts">{t('{n} pts', { n: points })}</em>}{tier && <em className="badge tier">{lang === 'ar' && tier.name_ar ? tier.name_ar : tier.name}{Number(tier.earn_multiplier) !== 1 ? ` ×${Number(tier.earn_multiplier)}` : ''}</em>}</button>
          {!isTable && <button className="ghost" disabled={!canPark} onClick={park} title={t('Park this sale and start a new one')}><PauseCircle size={16} aria-hidden="true" />{t('Park')} <kbd>F9</kbd></button>}
        </header>
        {!isTable && held.length > 0 && (
          <div className="park-chips" aria-label={t('Parked sales')}>
            {held.map((h) => (
              <button key={h.id} className="chipbtn" onClick={() => void recall(h)} title={t('Recall')}>
                <PauseCircle size={13} aria-hidden="true" />{h.ctx?.exchange ? h.ctx.label : h.customer?.name ?? h.ctx?.label ?? clockOf(h.at)}
                <b>{num(calcCart(h.lines, tenant.prices_include_tax).total, d)}</b></button>))}
            <button className="chipbtn ghost" onClick={() => setDialog('held')}>{t('All')}</button>
          </div>)}
        {punches.length > 0 && <div className="park-chips" aria-label={t('Punch cards')}>{punches.map((p) => {
          const ready = Number(p.punches) >= p.punches_needed && !lines.some((l) => l.punch_program_id === p.program_id)
          return <button key={p.program_id} className={`chipbtn ${ready ? 'on' : ''}`} disabled={!ready} onClick={() => redeemPunch(p)} title={t('Punch cards')}>
            {lang === 'ar' && p.name_ar ? p.name_ar : p.name} · {Math.min(Number(p.punches), p.punches_needed)}/{p.punches_needed}{ready ? ` · ${t('Redeem')}` : ''}</button> })}</div>}
        {saleNote && <button className="sale-note" onClick={() => setNoteSale(true)}><StickyNote size={14} aria-hidden="true" />{saleNote}</button>}
        <div className="paper">
          <div className="paper-head"><span>{isTable ? ctx?.label : t('Ticket')}</span><span>{showQty(lines.reduce((a, l) => a + l.qty, 0))} {t('items')}</span></div>
          <ul className="cart-lines">
            {priced.map((l, i) => {
              const c = calcLine(l, tenant.prices_include_tax)
              const inSplit = !splitKeys || splitKeys.includes(l.key)
              return (
                <li key={l.key} className={`${i === sel ? 'sel' : ''} ${inSplit ? '' : 'dim'}`} onClick={() => setSel(i)}>
                  <div className="cl-main">
                    {splitKeys && <input type="checkbox" aria-label={t('Pay now')} checked={inSplit} onClick={(e) => e.stopPropagation()}
                      onChange={(e) => setSplitKeys(e.target.checked ? [...splitKeys, l.key] : splitKeys.filter((k) => k !== l.key))} />}
                    <span className="cl-q">{showQty(l.qty)}×</span>
                    <span className="cl-name">{nameOf(l)}{l.fired && <ChefHat size={13} className="fired" aria-label={t('Sent to the kitchen')} />}</span>
                    <span className="cl-lead" aria-hidden="true" />
                    <span className="cl-total">{num(c.total, d)}</span>
                  </div>
                  {(l.note || l.serials?.length || l.discount > 0 || l.unit_price !== l.list_price || l.modifiers?.length || l.promo_discount || l.staff_id || l.customer_package_id) && (
                    <div className="cl-sub">
                      {l.modifiers?.map((m) => <span key={m.id} className="mod-tag">+ {nameOf(m)}</span>)}
                      {!!l.promo_discount && <span className="tag promo"><Tag size={11} aria-hidden="true" /> {l.promo_name} −{num(l.promo_discount, d)}</span>}
                      {l.customer_package_id && <span className="tag promo"><Gift size={11} aria-hidden="true" /> {t('From package')}</span>}
                      {(l.discount > 0 || l.unit_price !== l.list_price) && <span className="tag">{t('Discount')} −{num(l.discount + Math.max(0, Math.round(l.qty * (l.list_price - l.unit_price))), d)}</span>}
                      {l.staff_id && usesStaff && <span className="staff-tag">{staffName(l.staff_id)}</span>}
                      {l.note && <span className="cl-note">» {l.note}</span>}
                      {l.serials?.map((x) => <span key={x} className="tag">#{x}</span>)}
                    </div>)}
                  {i === sel && (
                    <div className="cl-qty">
                      <button className="icon" aria-label="-" onClick={(e) => { e.stopPropagation(); setQty(i, l.qty - 1) }}><Minus size={16} /></button>
                      <span>{showQty(l.qty)}</span>
                      <button className="icon" aria-label="+" onClick={(e) => { e.stopPropagation(); setQty(i, l.qty + 1) }}><Plus size={16} /></button>
                      <span className="cl-unit muted">@ {num(l.unit_price, d)}</span>
                      {pkgs.length > 0 && (l.customer_package_id || pkgFor(l)) && (
                        <button className="ghost small" onClick={(e) => { e.stopPropagation(); void togglePackage(i) }}><Gift size={14} />{l.customer_package_id ? t('Pay normally') : t('Use package')}</button>)}
                    </div>)}
                </li>
              )
            })}
            {lines.length === 0 && <li className="empty-cart"><ScanLine size={28} aria-hidden="true" />{ctx?.exchange ? t('Scan or tap what the customer takes instead') : t('Scan or tap a product to start a sale')}</li>}
          </ul>
          <div className="paper-totals">
            {totals.promo > 0 && <div className="promo"><span>{t('Promotions')}</span><span>−{num(totals.promo, d)}</span></div>}
            {totals.discount > 0 && <div><span>{t('Discount')}</span><span>−{num(totals.discount, d)} ({totals.discountPct}%)</span></div>}
            {svcLine && <div id="svc-row"><span>{t('Service charge')} {svcPct}%{s.can('sale.discount') && <button type="button" className="icon" id="svc-remove" title={t('Remove the service charge from this bill')} aria-label={t('Remove the service charge from this bill')} onClick={() => setSvcOff(true)}><X size={13} /></button>}</span><span>{num(calcLine(svcLine, tenant.prices_include_tax).total, d)}</span></div>}
            {svcOn && svcOff && <div id="svc-off-row" className="muted"><span>{t('No service charge on this bill')}</span><span><button type="button" className="link" onClick={() => setSvcOff(false)}>{t('Put it back')}</button></span></div>}
            <div><span>{taxLabel(tenant)}</span><span>{num(totals.tax, d)}</span></div>
            {(totals.packages > 0 || deposit > 0) && <div><span>{t('Total')}</span><span>{fmt(totals.total, tenant, lang)}</span></div>}
            {totals.packages > 0 && <div><span>{t('Paid by package')}</span><span>−{num(totals.packages, d)}</span></div>}
            {deposit > 0 && <div><span>{t('Deposit paid')}</span><span>−{num(deposit, d)}</span></div>}
            {exchangeUse > 0 && <div><span>{t('Exchange credit')}</span><span>−{num(exchangeUse, d)}</span></div>}
            {ctx?.exchange && ctx.exchange.credit > exchangeUse && <div className="promo"><span>{t('Cash back to customer')}</span><span>{num(ctx.exchange.credit - exchangeUse, d)}</span></div>}
            <div className="grand"><span>{totals.packages > 0 || deposit > 0 || exchangeUse > 0 ? t('To pay') : t('Total')}</span><span>{fmt(due, tenant, lang)}</span></div>
          </div>
        </div>
        <div className="cart-actions">
          <button disabled={!line} onClick={() => setDialog('qty')}>{t('Qty')} <kbd>F4</kbd></button>
          <button disabled={!line} onClick={() => setDialog('discount')}>{t('Discount')} <kbd>F6</kbd></button>
          <button disabled={!line} onClick={() => setNoteFor(sel)}>{t('Line note')} <kbd>F7</kbd></button>
          <button disabled={!lines.length} onClick={() => setCartDisc(true)}>{t('Invoice discount')} <kbd>F10</kbd></button>
          <button onClick={() => setNoteSale(true)}><StickyNote size={15} aria-hidden="true" />{t('Invoice note')}</button>
          {usesStaff && <button disabled={!line} onClick={() => setDialog('staff')}><UsersRound size={15} aria-hidden="true" />{t('Staff')}</button>}
          {hasCoupons && <button onClick={() => setDialog('coupon')}><Tag size={15} aria-hidden="true" />{coupon ?? t('Coupon')}</button>}
          <button disabled={!line} onClick={() => setQty(sel, 0)}>{t('Remove')} <kbd>Del</kbd></button>
          {isTable && lines.length > 1 && <button onClick={() => setSplitKeys(splitKeys ? null : lines.map((l) => l.key))}>{splitKeys ? t('Pay all') : t('Split bill')}</button>}
          <button disabled={!lines.length && !ctx} onClick={() => void askClear()}>{isTable ? t('Close') : t('Clear')}</button>
        </div>
        {approval.error && <p className="error" role="alert">{approval.error}</p>}
        {planErr && (
          <p id="pos-plan" className="error" role="alert">{t(planErr)}{' '}
            {s.role === 'owner' ? <Link to="/subscription">{t('Open Subscription')}</Link> : t('Ask the owner to open Subscription.')}</p>)}
        {keptFor && !dialog && !busy && !done && !preApproval && <p className="muted small" role="status">{t('The payments you entered are kept: press Pay to see them again.')}</p>}
        {warn && <p className="amber-note row between" role="status"><span>{warn}</span><button className="icon" aria-label={t('Dismiss')} onClick={() => setWarn(null)}><X size={14} /></button></p>}
        {msg && <p className="success" role="status">{msg}</p>}
        {isTable && (
          <div className="pay-row table-row">
            <button className="quick" disabled={!lines.length || busy} onClick={() => void saveTable(false)}><Save size={18} aria-hidden="true" />{t('Save order')}</button>
            {hasKitchen && <button className="quick" disabled={!lines.some((l) => !l.fired) || busy} onClick={() => void saveTable(true)}><ChefHat size={18} aria-hidden="true" />{t('Send to kitchen')}</button>}
          </div>)}
        <div className="pay-row">
          <button className="quick" disabled={!payLines.length || busy || due <= 0} onClick={() => void finish([{ tender: 'cash', amount: due }], 0)} title={t('Customer pays the exact amount in cash')}>
            <Banknote size={18} aria-hidden="true" />{t('Exact cash')}</button>
          <button className="quick" disabled={!payLines.length || busy || due <= 0} onClick={() => void finish([{ tender: 'card', amount: due, method: methodsFor(tenant)[0] }], 0)} title={t('Paid in full by card')}>
            <CreditCard size={18} aria-hidden="true" />{t('Card')}<small className="quick-sub">{methodsFor(tenant)[0]}</small></button>
          <button className="primary pay-btn" disabled={!payLines.length || busy} onClick={() => (due <= 0 ? void finish([], 0) : setDialog('pay'))}>
            <span>{busy ? t('Please wait…') : due <= 0 ? t('Confirm') : t('Pay')}</span><b>{fmt(due, tenant, lang)}</b><kbd>F8</kbd>
          </button>
        </div>
        <button type="button" id="pos-cart-toggle" className="cart-toggle" aria-expanded={cartOpen} onClick={() => setCartOpen(!cartOpen)}>
          <span className="ct-n">{showQty(lines.reduce((a, l) => a + l.qty, 0))}</span><span>{cartOpen ? t('Back to products') : t('View ticket')}</span><b>{fmt(due, tenant, lang)}</b></button>
      </section>

      {dialog === 'pay' && (
        <PayDialog total={due} tenant={tenant} customer={customer} online={online} creditOffline={s.can('sale.over_credit')} channels={catalog?.channels ?? []} cod={Boolean(delivery)} giftCards={s.has('gift_cards')}
                   points={wantsLoyalty ? points : null} initial={keptFor} covered={pickOver}
                   tips={Boolean(st.tips_enabled) && !ctx?.exchange} initialTip={tipRef.current}
                   onClose={() => setDialog(null)} onConfirm={(tn, ch, tip) => { tipRef.current = tip ?? null; void finish(tn, ch, undefined, true) }} onPickCustomer={() => setPickOver(true)} />
      )}
      {dialog === 'qty' && line && (
        <NumberDialog title={t('Quantity')} initial={showQty(line.qty)} onClose={() => setDialog(null)}
          onSave={(v) => {
            const n = parseQty(v)
            if (!Number.isFinite(n)) return t('Enter the quantity as a number, for example 2 or 1.5')
            if (n > MAX_QTY) return t('That quantity is too large. Check that a barcode was not scanned into this box.')
            if (line.serials?.length && n > 1) return t('This line has a serial number, so it is one unit. Scan the next serial for another one.')
            setQty(sel, Math.round(n * 1000) / 1000); setDialog(null)
          }} />
      )}
      {weighFor && (
        <NumberDialog title={t('Weight of {name} (kg)', { name: nameOf(weighFor) })} initial="" onClose={() => setWeighFor(null)}
          onSave={(v) => {
            const n = parseQty(v)
            if (!Number.isFinite(n) || n <= 0) return t('Enter the weight in kg, for example 0.250')
            if (n > MAX_QTY) return t('That weight is too large. Check that a barcode was not scanned into this box.')
            addLine(weighFor, Math.round(n * 1000) / 1000); setWeighFor(null)
          }} />
      )}
      {variantOf && <VariantPicker template={variantOf} items={items} tenant={tenant} onClose={() => setVariantOf(null)} onPick={(v) => { setVariantOf(null); add(v) }} />}
      {modFor && <ModifierDialog item={modFor} groups={groupsOf(modFor.id)} options={catalog?.modOptions ?? []} decimals={d} onClose={() => setModFor(null)}
        onConfirm={(o) => { const it = modFor; setModFor(null); if (it.sold_by_weight) setWeighFor(it); else addLine(it, 1, o) }} />}
      {dialog === 'discount' && line && (
        <DiscountDialog lineTotal={Math.round(line.qty * line.unit_price)} decimals={d} onClose={() => setDialog(null)}
          onSave={(minor) => { setLines(lines.map((l, i) => (i === sel ? { ...l, discount: minor } : l))); setDialog(null) }} />
      )}
      {dialog === 'staff' && line && (
        <StaffPicker staff={catalog?.staff ?? []} current={line.staff_id} onClose={() => setDialog(null)}
          onPick={(id) => { setLines(lines.map((l, i) => (i === sel ? { ...l, staff_id: id } : l))); setDialog(null) }} />
      )}
      {dialog === 'coupon' && (
        <TextDialog title={t('Coupon code')} initial={coupon ?? ''} suggestions={[]} onClose={() => setDialog(null)}
          onSave={(v) => {
            const code = v.trim().toUpperCase()
            if (code && !(catalog?.promos ?? []).some((p) => (p.coupon_code ?? '').toUpperCase() === code)) return t('No promotion uses this code. Check the spelling.')
            setCoupon(code || null); setDialog(null)
          }} />
      )}
      {serialFor && s.branch && <SerialDialog item={serialFor} branchId={s.branch.id} taken={lines.flatMap((l) => l.serials ?? [])} onClose={() => setSerialFor(null)}
        onPick={(serial) => { const it = serialFor; setSerialFor(null); addLine(it, 1, [], serial) }} />}
      {giftFor && <GiftCardDialog item={giftFor} decimals={d} onClose={() => setGiftFor(null)}
        onAdd={(amount, code) => { const it = giftFor; setGiftFor(null); setLines((cur) => [...cur, { key: uuid(), item_id: it.id, name: it.name, name_ar: it.name_ar, qty: 1, unit_price: amount, list_price: amount, discount: 0, tax_rate: 0, gift_code: code || undefined }]); setSel(lines.length) }} />}
      {dialog === 'delivery' && <DeliveryDialog customer={customer} drivers={(catalog?.staff ?? []).filter((m) => (m as { is_driver?: boolean }).is_driver)} initial={delivery}
        onPickCustomer={() => setPickOver(true)} onClose={() => setDialog(null)} onSave={(d2) => { applyDelivery(d2); setDialog(null) }} zones={zones} decimals={d} />}
      {/* after the pay and delivery dialogs, so that it opens on top of them and they keep what was typed */}
      {(dialog === 'customer' || pickOver) && catalog && (
        <CustomerPicker tenantId={tenant.id} customers={catalog.customers} online={online}
          onPick={(c) => { setCustomer(c); if (pickOver) setPickOver(false); else setDialog(null) }} onClose={() => { if (pickOver) setPickOver(false); else setDialog(null) }}
          onCreated={(c) => patchCatalog((cur) => ({ ...cur, customers: [...cur.customers.filter((x) => x.id !== c.id), c] }))} />
      )}
      {dialog === 'incoming' && <IncomingOrders orders={incoming} tenant={tenant} onClose={() => setDialog(null)} onChanged={() => void loadIncoming()} onPay={(o) => void payKiosk(o)} />}
      {dialog === 'tables' && <TablesDialog branchId={s.branch.id} tenant={tenant} onClose={() => setDialog(null)} onOpen={(o, tb, label) => void openTable(o, tb, label)}
        currentId={ctx?.open_order_id} currentDirty={tableDirty} onCurrentChanged={() => { reset(); setMsg(t('That order was moved. Open its table again to carry on.')) }} />}
      {dialog === 'held' && (
        <Modal title={t('Held sales')} onClose={() => setDialog(null)}>
          <div className="stack">
            <button className="primary" disabled={!canPark} onClick={() => { park(); setDialog(null) }}>{t('Hold current sale')}</button>
            {held.length === 0 && <Empty title={t('No parked sales')} hint={t('Park a sale to serve the next customer, then bring it back from here.')} />}
            <ul className="pick-list">{held.map((h) => (
              <li key={h.id} className="held-row">
                <button onClick={() => { setDialog(null); void recall(h) }}>
                  <b>{clockOf(h.at)}{h.customer ? ` · ${h.customer.name}` : ''}{h.ctx?.label ? ` · ${h.ctx.label}` : ''}</b>
                  <span>{h.lines.length} {t('items')} · {fmt(calcCart(h.lines, tenant.prices_include_tax).total, tenant, lang)}{h.delivery ? ` · ${t('Own delivery')}` : ''}</span></button>
                <button className="icon held-del" aria-label={t('Delete')} title={t('Delete')} onClick={() => void dropHeld(h)}><Trash2 size={16} /></button>
              </li>
            ))}</ul>
          </div>
        </Modal>
      )}
      {noteSale && <TextDialog title={t('Invoice note')} initial={saleNote} suggestions={[]} onClose={() => setNoteSale(false)} onSave={(v) => { setSaleNote(v.trim()); setNoteSale(false) }} />}
      {cartDisc && <DiscountDialog title={t('Invoice discount')} lineTotal={discBase(lines).reduce((a, b) => a + b, 0)} decimals={d} onClose={() => setCartDisc(false)}
        onSave={(minor) => { setLines(spreadDiscount(lines, minor)); setCartDisc(false) }} />}
      {noteFor !== null && lines[noteFor] && (
        <TextDialog title={t('Note')} initial={lines[noteFor].note ?? ''} suggestions={hasKitchen || isTable ? [t('No onion'), t('Extra hot'), t('No sugar'), t('Well done')] : []}
          onClose={() => setNoteFor(null)} onSave={(v) => { setLines(lines.map((l, i) => (i === noteFor ? { ...l, note: v.trim() || undefined } : l))); setNoteFor(null) }} />
      )}
      {preApproval && <ApprovalDialog perm="sale.discount" onSubmit={preApproval} onCancel={() => setPreApproval(null)} />}
      {approval.dialog}
      {done && (
        <Modal title={done.receipt.offline ? t('Saved offline') : t('Sale complete')} onClose={() => setDone(null)}>
          <div className="stack">
            {cashBack > 0 && <p className="amber-note"><b>{t('Give the customer back in cash')}: {fmt(cashBack, tenant, lang)}</b></p>}
            {done.receipt.offline && <p className="amber-note">{t('This sale is stored on this device and will sync automatically when the internet is back.')}</p>}
            {!!done.receipt.change && <p className="change">{t('Change')}: <b>{fmt(done.receipt.change, tenant, lang)}</b></p>}
            {done.links.map((k) => {
              const url = `${publicAppUrl}/pay/${k.token}`
              const text = encodeURIComponent(`${tenant.name}: ${t('Pay {amount} here', { amount: fmt(k.amount, tenant, lang) })} ${url}`)
              return (
                <div key={k.token} className="linkbox">
                  <code>{url}</code>
                  <div className="row">
                    <button onClick={() => copy(url)}>{t('Copy link')}</button>
                    <a className="button" href={`https://wa.me/${(done.receipt.customer?.phone ?? '').replace(/\D/g, '')}?text=${text}`} target="_blank" rel="noreferrer">{t('Send by WhatsApp')}</a>
                  </div>
                  {copied === url && <span className="success small" role="status">{t('Copied')}</span>}
                  {copied === `!${url}` && <span className="error small" role="alert">{t('Could not copy. Select the link and copy it by hand.')}</span>}
                </div>
              )
            })}
            {done.token && <ReceiptShare token={done.token} phone={done.receipt.customer?.phone ?? ''} />}
            <div className="receipt-preview"><Receipt data={done.receipt} tenant={tenant} branch={s.branch} /></div>
            <PrintButtons onPrint={(paper) => setPrinting({ ...done.receipt, paper })} />
            <div className="row end"><button className="primary" autoFocus onClick={() => setDone(null)}>{t('New sale')}</button></div>
          </div>
        </Modal>
      )}
      {printing && <PrintReceipt data={printing} tenant={tenant} branch={s.branch} onDone={() => setPrinting(null)} />}
      {confirm.element}
    </div>
  )
}

/** Print on the paper the customer asks for: 80 mm, 58 mm or an A4 invoice. This device's own receipt printer is first when it has one; otherwise its usual paper. */
export function PrintButtons({ onPrint }: { onPrint: (paper: '80' | '58' | 'a4' | 'hub') => void }) {
  const { t } = useT()
  useHub()
  const printer = devicePrinter()
  const def = (() => { try { return (localStorage.getItem('zt.paper') as '80' | '58' | 'a4' | null) ?? '80' } catch { return '80' } })()
  const order = [def, ...(['80', '58', 'a4'] as const).filter((x) => x !== def)]
  return (
    <div className="print-row" role="group" aria-label={t('Print receipt')}>
      <span className="muted small">{t('Print')}</span>
      {printer && <button id="print-hub" className="primary-outline" onClick={() => onPrint('hub')}>{printer.name}</button>}
      {order.map((p, i) => <button key={p} className={i === 0 && !printer ? 'primary-outline' : 'ghost'} onClick={() => onPrint(p)}>{p === 'a4' ? t('A4 invoice') : `${p} mm`}</button>)}
    </div>
  )
}

/** onSave answers with the reason when the value cannot be used; the dialog then stays open with what was typed. */
function NumberDialog({ title, initial, onSave, onClose }: { title: string; initial: string; onSave: (v: string) => string | void; onClose: () => void }) {
  const { t } = useT()
  const [v, setV] = useState(initial)
  const [err, setErr] = useState<string | null>(null)
  const input = useRef<HTMLInputElement>(null)
  return (
    <Modal title={title} onClose={onClose}>
      <form className="stack" onSubmit={(e) => { e.preventDefault(); const why = onSave(v); if (why) { setErr(why); input.current?.select() } }}>
        <input id="number-dialog" ref={input} autoFocus inputMode="decimal" value={v} aria-invalid={err ? true : undefined} onChange={(e) => { setV(e.target.value); setErr(null) }} onFocus={(e) => e.target.select()} />
        {err && <p className="error" role="alert">{err}</p>}
        <div className="row end"><button type="button" className="ghost" onClick={onClose}>{t('Cancel')}</button><button className="primary">{t('Save')}</button></div>
      </form>
    </Modal>
  )
}

/** What each line can be discounted on: its price × qty less promotions. Package sessions and gift cards are never discounted. */
function discBase(lines: CartLine[]) {
  return lines.map((l) => (l.customer_package_id || l.gift_code ? 0 : Math.max(0, pgRound(l.qty * l.unit_price) - (l.promo_discount ?? 0))))
}
/** An invoice discount is spread over the lines in proportion to their value, as ordinary line discounts (so discount limits and approvals still apply). */
export function spreadDiscount(lines: CartLine[], total: number): CartLine[] {
  const base = discBase(lines), sum = base.reduce((a, b) => a + b, 0)
  if (sum <= 0) return lines
  const amt = Math.min(total, sum)
  let left = amt
  const last = base.map((b, i) => (b > 0 ? i : -1)).filter((i) => i >= 0).pop()!
  return lines.map((l, i) => {
    if (base[i] <= 0) return l
    const share = i === last ? left : Math.min(base[i], Math.floor((amt * base[i]) / sum))
    left -= share
    return { ...l, discount: share }
  })
}

function DiscountDialog({ lineTotal, decimals, onSave, onClose, title }: { lineTotal: number; decimals: number; onSave: (minor: number) => void; onClose: () => void; title?: string }) {
  const { t } = useT()
  const [kind, setKind] = useState<'pct' | 'amt'>('pct')
  const [v, setV] = useState('')
  const [err, setErr] = useState<string | null>(null)
  // an empty box means no discount (it also takes an earlier discount off)
  const pct = v.trim() ? parseQty(v) : 0
  const minor = kind === 'pct' ? Math.round((lineTotal * pct) / 100) : v.trim() ? toMinor(v, decimals) : 0
  const why = (): string | null => {
    if (kind === 'pct') {
      if (!Number.isFinite(pct)) return t('Enter the percentage as a number, for example 10')
      if (pct > 100) return t('A discount cannot be more than 100%')
      return null
    }
    if (!Number.isFinite(minor) || minor < 0) return t('Enter a valid amount')
    if (minor > lineTotal) return t('The discount cannot be more than {v}', { v: num(lineTotal, decimals) })
    return null
  }
  const ok = why() === null
  return (
    <Modal title={title ?? t('Line discount')} onClose={onClose}>
      <form className="stack" onSubmit={(e) => { e.preventDefault(); const w = why(); if (w) setErr(w); else onSave(minor) }}>
        <div className="seg"><button type="button" className={kind === 'pct' ? 'on' : ''} onClick={() => { setKind('pct'); setErr(null) }}>%</button>
          <button type="button" className={kind === 'amt' ? 'on' : ''} onClick={() => { setKind('amt'); setErr(null) }}>{t('Amount')}</button></div>
        <input id="discount-value" autoFocus inputMode="decimal" value={v} aria-invalid={err ? true : undefined} onChange={(e) => { setV(e.target.value); setErr(null) }} />
        <p className="muted">{t('Discount')}: {num(ok ? minor : 0, decimals)}</p>
        {err && <p className="error" role="alert">{err}</p>}
        <p className="muted small">{t('Discounts above your limit need a manager PIN.')}</p>
        <div className="row end"><button type="button" className="ghost" onClick={onClose}>{t('Cancel')}</button><button className="primary">{t('Apply')}</button></div>
      </form>
    </Modal>
  )
}

/** onSave may answer with a reason (as in NumberDialog); the dialog then stays open. */
function TextDialog({ title, initial, suggestions, onSave, onClose }: { title: string; initial: string; suggestions: string[]; onSave: (v: string) => string | void; onClose: () => void }) {
  const { t } = useT()
  const [v, setV] = useState(initial)
  const [err, setErr] = useState<string | null>(null)
  return (
    <Modal title={title} onClose={onClose}>
      <form className="stack" onSubmit={(e) => { e.preventDefault(); const why = onSave(v); if (why) setErr(why) }}>
        <input id="line-note" autoFocus value={v} onChange={(e) => { setV(e.target.value); setErr(null) }} maxLength={120} />
        {suggestions.length > 0 && <div className="quick">{suggestions.map((x) => <button type="button" key={x} className="chipbtn" onClick={() => setV(v ? `${v}, ${x}` : x)}>{x}</button>)}</div>}
        {err && <p className="error" role="alert">{err}</p>}
        <div className="row end"><button type="button" className="ghost" onClick={onClose}>{t('Cancel')}</button><button className="primary">{t('Save')}</button></div>
      </form>
    </Modal>
  )
}

export const posError = (e: unknown) => { const p = parseError(e); return p.kind === 'message' ? p.message : p.perm }

/** Serial / IMEI: pick one in stock at this branch, or scan it. */
function SerialDialog({ item, branchId, taken, onPick, onClose }: { item: Item; branchId: string; taken: string[]; onPick: (serial: string) => void; onClose: () => void }) {
  const { t } = useT()
  const nameOf = useName()
  const [list, setList] = useState<string[]>([])
  const [state, setState] = useState<'loading' | 'ready' | 'failed'>('loading')
  const [v, setV] = useState('')
  const [err, setErr] = useState<string | null>(null)
  const takenKey = taken.join('|')
  useEffect(() => {
    let live = true
    void supabase.from('item_serials').select('serial').eq('item_id', item.id).eq('branch_id', branchId).eq('status', 'in_stock').order('serial').limit(200)
      .then(({ data, error }) => {
        if (!live) return
        if (error) { setState('failed'); return }
        setList(((data ?? []) as { serial: string }[]).map((x) => x.serial).filter((x) => !taken.includes(x))); setState('ready')
      })
    return () => { live = false }
  }, [item.id, branchId, takenKey]) // eslint-disable-line react-hooks/exhaustive-deps
  function save() {
    const serial = v.trim().toUpperCase()
    if (!serial) { setErr(t('Scan or type the serial number')); return }
    if (taken.includes(serial)) { setErr(t('This serial number is already on the ticket')); return }
    onPick(serial)
  }
  return (
    <Modal title={`${t('Serial / IMEI')} · ${nameOf(item)}`} onClose={onClose}>
      <form className="stack" onSubmit={(e) => { e.preventDefault(); save() }}>
        <input id="serial-in" autoFocus placeholder={t('Scan or type the serial number')} value={v} onChange={(e) => { setV(e.target.value); setErr(null) }} />
        {list.length > 0 && <div className="chips">{list.filter((x) => !v || x.includes(v.trim().toUpperCase())).slice(0, 30).map((x) => <button type="button" key={x} className="chipbtn" onClick={() => onPick(x)}>{x}</button>)}</div>}
        {state === 'ready' && list.length === 0 && <p className="muted small">{t('No serial numbers in stock at this branch.')}</p>}
        {state === 'failed' && <p className="amber-note" role="status">{t('The serial numbers in stock could not be loaded. Scan or type the serial instead.')}</p>}
        {err && <p className="error" role="alert">{err}</p>}
        <div className="row end"><button type="button" className="ghost" onClick={onClose}>{t('Cancel')}</button><button className="primary">{t('Add')}</button></div>
      </form>
    </Modal>
  )
}

/** Digital receipt: a link (and QR) the customer opens on their phone — no paper needed. */
export function ReceiptShare({ token, phone }: { token: string; phone: string }) {
  const { t } = useT()
  const s = useSession()
  const [copied, setCopied] = useState<null | 'yes' | 'no'>(null)
  const url = `${publicAppUrl}/r/${token}`
  const text = encodeURIComponent(`${s.tenant!.name}: ${t('Your receipt')} ${url}`)
  return (
    <div className="linkbox"><span className="muted small">{t('Digital receipt')}</span><code>{url}</code>
      <div className="row"><button onClick={() => { void copyText(url).then((ok) => setCopied(ok ? 'yes' : 'no')) }}>{t('Copy link')}</button>
        <a className="button" href={`https://wa.me/${phone.replace(/\D/g, '')}?text=${text}`} target="_blank" rel="noreferrer">{t('Send by WhatsApp')}</a>
        <a className="button" href={`mailto:?subject=${encodeURIComponent(s.tenant!.name)}&body=${text}`}>{t('Email')}</a></div>
      {copied === 'yes' && <span className="success small" role="status">{t('Copied')}</span>}
      {copied === 'no' && <span className="error small" role="alert">{t('Could not copy. Select the link and copy it by hand.')}</span>}</div>
  )
}
