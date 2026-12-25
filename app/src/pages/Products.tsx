import { Brands as BrandsDialog } from './products/Brands'
import { Categories } from './products/Categories'
import { PriceLists } from './products/PriceLists'
import { useSearchParams } from 'react-router-dom'
import { ChefHat, ImagePlus, Layers, ListPlus, Trash2, Barcode } from 'lucide-react'
import { LabelsDialog } from './products/Labels'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { QuickAdd } from '../components/QuickAdd'
import { Empty, Modal } from '../components/ui'
import { useName, useT } from '../lib/i18n'
import { num, toMinor } from '../lib/money'
import { useSession } from '../lib/session'
import { norm } from '../lib/shift'
import { allRows, supabase, uuid } from '../lib/supabase'
import { taxLabel } from '../lib/tax'
import type { Category, Item, ModifierGroup } from '../lib/types'
import { ModifierManager, VariantDialog } from './products/Extras'
import { dbText, toNum, useStable } from './products/util'

const UNITS = ['pcs', 'kg', 'g', 'l', 'ml', 'box', 'pack']
type Kind = 'all' | 'standard' | 'recipe' | 'ingredient' | 'service' | 'package' | 'gift_card'
type IType = Exclude<Kind, 'all'>
const TYPE_LABEL: Record<IType, string> = { standard: 'Product', recipe: 'Recipe', ingredient: 'Ingredient', service: 'Service', package: 'Package', gift_card: 'Gift card' }
const TYPE_FORM: Record<IType, string> = { standard: 'Product (sold and stocked)', recipe: 'Recipe (sold, uses ingredients)', ingredient: 'Ingredient (stocked, not sold)', service: 'Service (time, no stock)', package: 'Package (prepaid sessions)', gift_card: 'Gift card (amount chosen at sale)' }
/** item types this business uses */
export function itemTypes(has: (f: string) => boolean): IType[] {
  const out: IType[] = ['standard']
  if (has('appointments') || has('job_cards') || has('commissions') || has('memberships')) out.push('service')
  if (has('memberships')) out.push('package')
  if (has('recipes')) out.push('recipe', 'ingredient')
  if (has('gift_cards')) out.push('gift_card')
  return out
}

/** A failed item save in plain words (an English key for t()). */
function itemError(e: { message?: string; code?: string }): string {
  const m = e.message ?? ''
  if (/items_sku_uq/.test(m)) return 'Another product already uses this SKU.'
  if (/items_plu_uq/.test(m)) return 'Another product already uses this scale code.'
  return dbText(e)
}

/** Minimal CSV parser (quoted fields, commas, newlines). */
function parseCsv(text: string): string[][] {
  const rows: string[][] = []; let row: string[] = []; let cell = ''; let q = false
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (q) { if (c === '"' && text[i + 1] === '"') { cell += '"'; i++ } else if (c === '"') q = false; else cell += c }
    else if (c === '"') q = true
    else if (c === ',' || c === ';' || c === '\t') { row.push(cell); cell = '' }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = '' }
    else cell += c
  }
  if (cell || row.length) { row.push(cell); rows.push(row) }
  return rows.filter((r) => r.some((x) => x.trim()))
}

/** Resizes a photo to max 512 px WebP (≈20–60 KB) so the POS stays fast and images cache offline. */
async function compress(file: File): Promise<Blob> {
  const bmp = await createImageBitmap(file)
  const scale = Math.min(1, 512 / Math.max(bmp.width, bmp.height))
  const c = document.createElement('canvas'); c.width = Math.round(bmp.width * scale); c.height = Math.round(bmp.height * scale)
  c.getContext('2d')!.drawImage(bmp, 0, 0, c.width, c.height)
  return new Promise((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error('image'))), 'image/webp', 0.82))
}

export default function Products() {
  const { t } = useT()
  const nameOf = useName()
  const s = useSession()
  const tenant = s.tenant!
  const d = tenant.currency_decimals
  const canEdit = s.can('catalog.manage')
  const canCost = s.can('reports.costs') || s.can('catalog.manage')
  const canStock = !s.needsPlan('perm', 'inventory.view')      // Free has no stock screens, so a count that only goes down would mislead
  const [items, setItems] = useState<Item[]>([])
  const [cats, setCats] = useState<Category[]>([])
  const [stock, setStock] = useState<Record<string, number>>({})
  const [rcost, setRcost] = useState<Record<string, number>>({})
  const [params, setParams] = useSearchParams()
  const [priceLists, setPriceLists] = useState(false)
  const [brandsOpen, setBrands] = useState(false)
  const [q, setQ] = useState(() => params.get('q') ?? '')
  useEffect(() => { if (params.get('new') && s.can('catalog.manage')) { setEdit({ price: 0, cost: 0, track_stock: true, is_active: true, item_type: 'standard', unit: 'pcs' }); setParams({}, { replace: true }) } }, [params, setParams, s])
  const [kind, setKind] = useState<Kind>('all')
  const [view, setView] = useState<'items' | 'categories'>('items')
  const [edit, setEdit] = useState<Partial<Item> | null>(null)
  const [recipeFor, setRecipeFor] = useState<Item | null>(null)
  const [importMsg, setImportMsg] = useState<{ text: string; bad: boolean } | null>(null)
  const [loadErr, setLoadErr] = useState<string | null>(null)
  const [variantFor, setVariantFor] = useState<Item | null>(null)
  const [mods, setMods] = useState(false)
  const [labels, setLabels] = useState(false)
  const types = itemTypes(s.has)

  const load = useCallback(async () => {
    // lists are read in pages: one answer never holds more than 1,000 rows
    const [i, c, st, rl] = await Promise.all([
      allRows<Item>((a, b) => supabase.from('items').select('*').eq('tenant_id', tenant.id).order('name').order('id').range(a, b)),
      supabase.from('categories').select('*').eq('tenant_id', tenant.id).order('sort').order('name'),
      s.branch ? allRows<{ item_id: string; qty: number }>((a, b) => supabase.from('v_stock_levels').select('item_id, qty').eq('branch_id', s.branch!.id).order('item_id').range(a, b)) : Promise.resolve({ data: [], error: null }),
      allRows<{ item_id: string; qty: number; ingredient_id: string }>((a, b) => supabase.from('recipe_lines').select('item_id, qty, ingredient_id').eq('tenant_id', tenant.id).order('item_id').order('ingredient_id').range(a, b)),
    ])
    const bad = i.error ?? c.error ?? st.error ?? rl.error
    setLoadErr(bad ? dbText(bad) : null)
    // a list that failed to load keeps what is on screen instead of going blank
    if (i.error || c.error) { if (!i.error) setItems(i.data ?? []); if (!c.error) setCats((c.data ?? []) as Category[]); return }
    const list = i.data ?? []
    setItems(list); setCats((c.data ?? []) as Category[])
    const m: Record<string, number> = {}; for (const r of st.data ?? []) m[r.item_id] = Number(r.qty)
    if (!st.error) setStock(m)
    const costOf = new Map(list.map((x) => [x.id, x.cost]))
    const rc: Record<string, number> = {}
    for (const r of rl.data ?? []) rc[r.item_id] = (rc[r.item_id] ?? 0) + Math.round(Number(r.qty) * (costOf.get(r.ingredient_id) ?? 0))
    if (!rl.error) setRcost(rc)
  }, [tenant.id, s.branch])
  useEffect(() => { void load() }, [load])

  const shown = useMemo(() => {
    const n = norm(q)
    const list = items.filter((i) => (kind === 'all' || (i.item_type ?? 'standard') === kind) && (!n || norm(i.name).includes(n) || norm(i.name_ar ?? '').includes(n) || i.barcode === q))
    // variants listed right under their template
    const tops = list.filter((i) => !i.parent_id || !list.some((x) => x.id === i.parent_id))
    return tops.flatMap((i) => [i, ...list.filter((x) => x.parent_id === i.id)])
  }, [items, q, kind])

  // records added from a "+" inside a dialog show up here at once, whether or not that dialog is then saved
  const addCat = (c: Category) => setCats((cur) => (cur.some((x) => x.id === c.id) ? cur : [...cur, c]))
  const addItem = (i: Item) => setItems((cur) => (cur.some((x) => x.id === i.id) ? cur : [...cur, i]))

  async function importFile(f: File) {
    setImportMsg(null)
    const rows = parseCsv(await f.text())
    const head = rows.shift()?.map((h) => norm(h)) ?? []
    const col = (...names: string[]) => head.findIndex((h) => names.includes(h))
    const ci = { name: col('name', 'الاسم'), name_ar: col('name_ar', 'arabic name', 'الاسم بالعربي'), price: col('price', 'السعر'), cost: col('cost', 'التكلفه'),
      barcode: col('barcode', 'الباركود'), sku: col('sku'), category: col('category', 'التصنيف'), type: col('type', 'item_type', 'النوع'), unit: col('unit', 'الوحده') }
    if (ci.name < 0 || ci.price < 0) { setImportMsg({ text: t('The file needs at least "name" and "price" columns.'), bad: true }); return }
    const catByName = new Map(cats.map((c) => [norm(c.name), c.id]))
    let nextSort = cats.reduce((a, c) => Math.max(a, c.sort), -1) + 1
    for (const r of rows) {
      const cn = ci.category >= 0 ? r[ci.category]?.trim() : ''
      if (cn && !catByName.has(norm(cn))) {
        const { data, error } = await supabase.from('categories').insert({ tenant_id: tenant.id, name: cn, sort: nextSort++ }).select().single()
        if (error) { setImportMsg({ text: t(dbText(error)), bad: true }); await load(); return }
        catByName.set(norm(cn), data.id)
      }
    }
    const all = rows.map((r) => ({
      tenant_id: tenant.id, name: r[ci.name]?.trim(), name_ar: ci.name_ar >= 0 ? r[ci.name_ar]?.trim() || null : null,
      price: toMinor(r[ci.price] ?? '0', d), cost: ci.cost >= 0 ? toMinor(r[ci.cost] || '0', d) : 0,
      barcode: ci.barcode >= 0 ? r[ci.barcode]?.trim() || null : null, sku: ci.sku >= 0 ? r[ci.sku]?.trim() || null : null,
      category_id: ci.category >= 0 && r[ci.category]?.trim() ? catByName.get(norm(r[ci.category])) ?? null : null,
      item_type: ci.type >= 0 && ['standard', 'ingredient', 'recipe'].includes(r[ci.type]?.trim()) ? r[ci.type].trim() : 'standard',
      unit: ci.unit >= 0 && UNITS.includes(r[ci.unit]?.trim()) ? r[ci.unit].trim() : 'pcs',
    }))
    // a row without a name or with an amount that is not a number is left out, and the count says so
    const payload = all.filter((x) => x.name && Number.isFinite(x.price) && x.price >= 0 && Number.isFinite(x.cost) && x.cost >= 0)
    const skipped = all.length - payload.length
    if (!payload.length) { setImportMsg({ text: t('Nothing was imported: every row needs a name and a valid price.'), bad: true }); await load(); return }
    const { error } = await supabase.from('items').insert(payload)
    setImportMsg(error ? { text: t(itemError(error)), bad: true }
      : { text: skipped ? t('{n} products imported, {k} rows left out (no name, or an amount that is not valid)', { n: payload.length, k: skipped }) : t('{n} products imported', { n: payload.length }), bad: false })
    await load()
  }

  const kinds: Kind[] = types.length > 1 ? ['all', ...types] : ['all']
  return (
    <div className="page">
      <div className="row between wrap"><h1>{t('Products')}</h1>
        {(types.length > 1 || canEdit) && <div className="seg seg-wrap">{kinds.map((k) => (
          <button key={k} className={view === 'items' && kind === k ? 'on' : ''} onClick={() => { setKind(k); setView('items') }}>{t({ all: types.length > 1 ? 'All' : 'Products', standard: 'Products', recipe: 'Recipes', ingredient: 'Ingredients', service: 'Services', package: 'Packages', gift_card: 'Gift cards' }[k])}</button>))}
          {canEdit && <button id="tab-categories" className={view === 'categories' ? 'on' : ''} onClick={() => setView('categories')}>{t('Categories')}</button>}</div>}
        {canEdit && <div className="row wrap">
          {s.has('modifiers') && <button onClick={() => setMods(true)}><ListPlus size={16} />{t('Add-ons')}</button>}
          <button onClick={() => setPriceLists(true)}>{t('Price lists')}</button>
          <button onClick={() => setBrands(true)}>{t('Brands')}</button>
          <button id="print-labels" onClick={() => setLabels(true)}><Barcode size={16} />{t('Print labels')}</button>
          <label className="button">{t('Import CSV / Excel export')}<input id="import-file" type="file" accept=".csv,.txt" hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) void importFile(f); e.target.value = '' }} /></label>
          <button className="primary" onClick={() => setEdit({ price: 0, cost: 0, track_stock: true, is_active: true, item_type: kind === 'all' ? 'standard' : kind, unit: kind === 'ingredient' ? 'kg' : 'pcs' })}>{t('Add item')}</button>
        </div>}
      </div>
      {importMsg && <p className={importMsg.bad ? 'error' : 'muted'}>{importMsg.text}</p>}
      {loadErr && <p className="error">{t(loadErr)} <button className="ghost small" onClick={() => void load()}>{t('Try again')}</button></p>}
      {view === 'categories' && canEdit ? <Categories onChanged={load} /> : <>
      <input id="products-q" className="search" placeholder={t('Search name or barcode')} value={q} onChange={(e) => setQ(e.target.value)} />
      {shown.length === 0 ? (loadErr ? null : <Empty title={t('No products yet.')} hint={t('Add items one by one or import a CSV with columns name, name_ar, price, cost, barcode, sku, category, type, unit.')} />) : (
        <div className="table-wrap"><table className="list">
          <thead><tr><th /><th>{t('Name')}</th><th>{t('Type')}</th><th>{t('Category')}</th><th className="num">{t('Price')}</th>{canCost && <th className="num">{t('Cost')}</th>}{canCost && <th className="num">{t('Margin')}</th>}{canStock && <th className="num">{t('Stock')}</th>}<th /></tr></thead>
          <tbody>{shown.map((i) => {
            const type = i.item_type ?? 'standard'
            const cost = type === 'recipe' ? rcost[i.id] ?? 0 : i.cost
            const margin = i.price > 0 && type !== 'ingredient' ? Math.round(((i.price - cost) / i.price) * 1000) / 10 : null
            const low = i.track_stock && i.reorder_point != null && (stock[i.id] ?? 0) <= Number(i.reorder_point)
            return (
              <tr key={i.id} className={i.is_active ? '' : 'dim'}>
                <td className="thumb-cell">{i.image_url ? <img className="thumb" src={i.image_url} alt="" loading="lazy" /> : <span className="thumb mono-thumb">{nameOf(i).charAt(0)}</span>}</td>
                <td className={i.parent_id ? 'variant-cell' : ''}>{i.parent_id ? '↳ ' : ''}{nameOf(i)}{i.is_template && <span className="pill muted-pill">{t('{n} variants', { n: items.filter((x) => x.parent_id === i.id).length })}</span>}{i.barcode && <div className="muted small mono">{i.barcode}</div>}</td>
                <td><span className={`pill type-${type}`}>{t(TYPE_LABEL[type])}</span></td>
                <td>{nameOf(cats.find((c) => c.id === i.category_id))}</td>
                <td className="num">{type === 'ingredient' ? '—' : num(i.price, d)}</td>
                {canCost && <td className="num">{num(cost, d)}{type !== 'recipe' && <span className="muted small"> /{t(i.unit ?? 'pcs')}</span>}</td>}
                {canCost && <td className={`num ${margin != null && margin < 50 ? 'bad' : ''}`}>{margin == null ? '—' : `${margin}%`}</td>}
                {canStock && <td className={`num ${low || ((stock[i.id] ?? 0) <= 0 && i.track_stock) ? 'bad' : ''}`}>{i.track_stock ? `${stock[i.id] ?? 0} ${t(i.unit ?? 'pcs')}` : '—'}</td>}
                <td><div className="row end">
                  {(type === 'recipe' || (s.has('production') && type === 'standard' && i.track_stock && !i.is_template)) && canEdit && s.has('recipes') && <button className="ghost small" onClick={() => setRecipeFor(i)}><ChefHat size={15} />{t('Recipe')}</button>}
                  {canEdit && s.has('variants') && type === 'standard' && !i.parent_id && <button className="ghost small" onClick={() => setVariantFor(i)}><Layers size={15} />{t('Variants')}</button>}
                  {canEdit && <button className="ghost small" onClick={() => setEdit(i)}>{t('Edit')}</button>}
                </div></td>
              </tr>)
          })}</tbody>
        </table></div>
      )}</>}
      {edit && <ItemForm item={edit} items={items} cats={cats} decimals={d} canCost={canCost} onClose={() => setEdit(null)} onCatAdded={addCat} onItemAdded={addItem}
        onSaved={async (saved) => { setEdit(null); await load(); if (saved?.item_type === 'recipe' && !edit.id) setRecipeFor(saved) }} />}
      {variantFor && <VariantDialog item={variantFor} decimals={d} onClose={() => setVariantFor(null)} onDone={async () => { setVariantFor(null); await load() }} />}
      {priceLists && <PriceLists items={items} onClose={() => setPriceLists(false)} />}
      {brandsOpen && <BrandsDialog onClose={() => setBrands(false)} />}
      {labels && <LabelsDialog items={shown} stock={stock} onClose={() => setLabels(false)} onChanged={() => void load()} />}
      {mods && <ModifierManager items={items} decimals={d} onClose={() => setMods(false)} onItemAdded={addItem} />}
      {recipeFor && <RecipeEditor item={recipeFor} items={items} decimals={d} onClose={() => setRecipeFor(null)} onItemAdded={addItem} onSaved={async () => { setRecipeFor(null); await load() }} />}
    </div>
  )
}

interface Brand { id: string; name: string; name_ar: string | null; is_active: boolean }
type Loaded = 'loading' | 'ok' | 'failed'

function ItemForm({ item, items, cats, decimals, canCost, onClose, onSaved, onCatAdded, onItemAdded }: {
  item: Partial<Item>; items: Item[]; cats: Category[]; decimals: number; canCost: boolean; onClose: () => void; onSaved: (i: Item | null) => void
  onCatAdded: (c: Category) => void; onItemAdded: (i: Item) => void
}) {
  const { t } = useT()
  const nameOf = useName()
  const s = useSession()
  const tn = s.tenant!
  const hasMods = s.has('modifiers'), hasPkg = s.has('memberships')
  const [brands, setBrands] = useState<Brand[]>([])
  const [brandErr, setBrandErr] = useState<string | null>(null)
  useEffect(() => {
    // the item's own brand stays in the list even when that brand was switched off
    void supabase.from('brands').select('id, name, name_ar, is_active').eq('tenant_id', tn.id).order('name').then(({ data, error }) => {
      if (error) setBrandErr(dbText(error)); else setBrands(((data ?? []) as Brand[]).filter((b) => b.is_active || b.id === item.brand_id))
    })
  }, [tn.id, item.brand_id])
  const [f, setF] = useState({
    name: item.name ?? '', name_ar: item.name_ar ?? '', barcode: item.barcode ?? '', sku: item.sku ?? '',
    price: num(item.price ?? 0, decimals), cost: num(item.cost ?? 0, decimals), category_id: item.category_id ?? '',
    tax_rate: item.tax_rate == null ? '' : String(item.tax_rate), tax_exempt: item.tax_exempt ?? false, track_stock: item.track_stock ?? true, is_active: item.is_active ?? true,
    item_type: item.item_type ?? 'standard', unit: item.unit ?? 'pcs', reorder_point: item.reorder_point == null ? '' : String(item.reorder_point),
    image_url: item.image_url ?? null as string | null,
    sold_by_weight: item.sold_by_weight ?? false, plu: item.plu ?? '', track_expiry: item.track_expiry ?? false,
    track_serial: item.track_serial ?? false, warranty_months: item.warranty_months != null ? String(item.warranty_months) : '',
    course: item.course != null ? String(item.course) : '', brand_id: item.brand_id ?? '',
    commission_pct: item.commission_pct == null ? '' : String(item.commission_pct), duration_min: String(item.duration_min ?? 30),
  })
  const types = itemTypes(s.has)
  const [groups, setGroups] = useState<ModifierGroup[]>([])
  const [itemGroups, setItemGroups] = useState<string[]>([])
  // the ticks are written back only once they were read: saving over a list that never loaded would wipe them
  const [addons, setAddons] = useState<Loaded>('loading')
  const ticksRead = useRef(!item.id)
  const [mods, setMods] = useState(false)
  const [services, setServices] = useState<Item[]>([])
  const [pkg, setPkg] = useState({ kind: 'sessions', sessions: '10', validity_days: '365', covers: [] as string[] })
  const [pkgState, setPkgState] = useState<Loaded>('loading')
  const loadGroups = useCallback(async () => {
    const g = await supabase.from('modifier_groups').select('*').eq('tenant_id', tn.id).order('sort')
    if (g.error) return setAddons('failed')
    const list = (g.data ?? []) as ModifierGroup[]
    if (!ticksRead.current && item.id) {
      const l = await supabase.from('item_modifier_groups').select('group_id').eq('item_id', item.id).order('sort')
      if (l.error) return setAddons('failed')
      ticksRead.current = true
      setItemGroups((l.data ?? []).map((r) => r.group_id as string))
    }
    // a group deleted in the manager drops out of the ticks too
    setGroups(list); setItemGroups((cur) => cur.filter((id) => list.some((x) => x.id === id))); setAddons('ok')
  }, [tn.id, item.id])
  const loadPkg = useCallback(async () => {
    const sv = await supabase.from('items').select('*').eq('tenant_id', tn.id).eq('item_type', 'service').order('name')
    if (sv.error) return setPkgState('failed')
    setServices((sv.data ?? []) as Item[])
    if (item.id) {
      const { data, error } = await supabase.from('package_defs').select('*').eq('item_id', item.id).maybeSingle()
      if (error) return setPkgState('failed')
      if (data) setPkg({ kind: data.kind, sessions: String(data.sessions ?? ''), validity_days: String(data.validity_days), covers: data.covers ?? [] })
    }
    setPkgState('ok')
  }, [tn.id, item.id])
  useEffect(() => { if (hasMods) void loadGroups() }, [hasMods, loadGroups])
  useEffect(() => { if (hasPkg) void loadPkg() }, [hasPkg, loadPkg])
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  // a new item keeps the id it was given, so saving again after a part failed updates it instead of adding a twin
  const [savedId, setSavedId] = useState<string | null>(item.id ?? null)
  const wrote = useRef(false)
  const set = (k: keyof typeof f, v: string | boolean | null) => setF((cur) => ({ ...cur, [k]: v }))
  const isIng = f.item_type === 'ingredient', isRecipe = f.item_type === 'recipe', isService = f.item_type === 'service', isPkg = f.item_type === 'package', isGift = f.item_type === 'gift_card'
  const noStock = isRecipe || isService || isPkg || isGift
  const addonsShown = hasMods && !noStock && !isIng
  const pkgShown = isPkg && hasPkg
  // closing after the item itself was written still refreshes the list behind the form
  const close = useStable(() => (wrote.current ? onSaved(null) : onClose()))
  const closeMods = useStable(() => { setMods(false); void loadGroups() })

  async function upload(file: File) {
    setBusy(true); setErr(null)
    try {
      const blob = await compress(file)
      const path = `${tn.id}/${uuid()}.webp`
      const { error } = await supabase.storage.from('item-images').upload(path, blob, { contentType: 'image/webp', cacheControl: '31536000' })
      if (error) throw error
      set('image_url', supabase.storage.from('item-images').getPublicUrl(path).data.publicUrl)
    } catch (x) { setErr(t(dbText(x as Error))) } finally { setBusy(false) }
  }

  async function save(e: React.FormEvent) {
    e.preventDefault()
    if (busy) return
    setErr(null)
    const price = isIng ? 0 : toMinor(f.price, decimals), cost = toMinor(f.cost || '0', decimals)
    const withCost = canCost && !isRecipe
    if (!Number.isFinite(price) || price < 0 || (withCost && (!Number.isFinite(cost) || cost < 0))) return setErr(t('Enter a valid amount'))
    // only boxes that are on screen are read; one hidden by the item type keeps the value the item already has
    const opt = (on: boolean, v: string, kept: number | null | undefined) => (!on ? kept ?? null : v.trim() === '' ? null : toNum(v))
    const tax = opt(!isIng, f.tax_rate, item.tax_rate), reorder = opt(!noStock, f.reorder_point, item.reorder_point)
    const commission = opt(s.has('commissions') && !isIng, f.commission_pct, item.commission_pct)
    const warranty = opt(s.has('serials') && f.item_type === 'standard' && f.track_serial, f.warranty_months, item.warranty_months)
    const duration = isService ? (f.duration_min.trim() === '' ? 30 : toNum(f.duration_min)) : null
    const sessions = toNum(pkg.sessions), days = pkg.validity_days.trim() === '' ? 365 : toNum(pkg.validity_days)
    const off = (v: number | null, max = Infinity) => v != null && !(v >= 0 && v <= max)
    if (off(tax, 100) || off(reorder) || off(commission, 100) || off(warranty, 1200) || (duration != null && !(duration >= 1))
      || (pkgShown && ((pkg.kind === 'sessions' && !(Number.isInteger(sessions) && sessions >= 1 && sessions <= 1000)) || !(Number.isInteger(days) && days >= 1 && days <= 3660)))) return setErr(t('Enter a valid number'))
    const row = { tenant_id: tn.id, name: f.name.trim(), name_ar: f.name_ar.trim() || null, barcode: f.barcode.trim() || null, sku: f.sku.trim() || null,
      price, ...(withCost ? { cost } : {}), category_id: f.category_id || null,
      tax_rate: tax, tax_exempt: f.tax_exempt && (tax ?? tn.vat_rate) === 0, track_stock: noStock ? false : isIng ? true : f.track_stock, is_active: f.is_active,
      item_type: f.item_type, unit: f.unit, reorder_point: reorder, image_url: f.image_url,
      sold_by_weight: f.sold_by_weight, plu: f.plu.trim() || null, track_expiry: f.track_expiry,
      track_serial: f.track_serial, warranty_months: warranty,
      course: f.course ? Number(f.course) : null, brand_id: f.brand_id || null,
      commission_pct: commission, duration_min: duration }
    if (!row.name) return setErr(t('Fill in the required fields'))
    setBusy(true)
    try {
      const r = savedId ? await supabase.from('items').update(row).eq('id', savedId).select().single() : await supabase.from('items').insert(row).select().single()
      if (r.error) return setErr(t(itemError(r.error)))
      const saved = r.data as Item
      setSavedId(saved.id); wrote.current = true
      const left: string[] = []
      if (addonsShown && addons === 'ok') {
        const del = await supabase.from('item_modifier_groups').delete().eq('item_id', saved.id)
        const ins = del.error || !itemGroups.length ? null : await supabase.from('item_modifier_groups').insert(itemGroups.map((g, i) => ({ tenant_id: tn.id, item_id: saved.id, group_id: g, sort: i })))
        const bad = del.error ?? ins?.error
        if (bad) left.push(`${t('Add-ons')}: ${t(dbText(bad))}`)
      }
      if (pkgShown && pkgState === 'ok') {
        const pr = await supabase.from('package_defs').upsert({ item_id: saved.id, tenant_id: tn.id, kind: pkg.kind, sessions: pkg.kind === 'sessions' ? sessions : null,
          validity_days: days, covers: pkg.covers.length ? pkg.covers : null })
        if (pr.error) left.push(`${t('What the package includes')}: ${t(dbText(pr.error))}`)
      }
      if (left.length) return setErr(t('The item is saved, but this part is not: {what}', { what: left.join(' · ') }))
      onSaved(saved)
    } finally { setBusy(false) }
  }
  const nextSort = cats.reduce((a, c) => Math.max(a, c.sort), -1) + 1
  const waiting = busy || (addonsShown && addons === 'loading') || (pkgShown && pkgState === 'loading')
  return (
    <>
    <Modal title={item.id ? t('Edit item') : t('Add item')} onClose={close} wide>
      <form className="grid2" onSubmit={save}>
        {types.length > 1 && <div className="span2 seg type-seg">{types.map((k) => (
          <button type="button" key={k} className={f.item_type === k ? 'on' : ''} onClick={() => setF({ ...f, item_type: k, unit: k === 'ingredient' && f.unit === 'pcs' ? 'kg' : f.unit })}>
            {t(TYPE_FORM[k])}</button>))}</div>}
        <div className="img-field span2">
          {f.image_url ? <img src={f.image_url} alt="" className="img-preview" /> : <div className="img-preview empty"><ImagePlus size={28} /></div>}
          <div className="stack">
            <label className="button">{busy ? t('Please wait…') : f.image_url ? t('Change photo') : t('Add photo')}
              <input id="item-image" type="file" accept="image/*" hidden onChange={(e) => { const x = e.target.files?.[0]; if (x) void upload(x); e.target.value = '' }} /></label>
            {f.image_url && <button type="button" className="ghost small" onClick={() => set('image_url', null)}><Trash2 size={14} />{t('Remove photo')}</button>}
            <span className="muted small">{t('Optional. Shown on the POS when "Show product photos" is on in Settings.')}</span>
          </div>
        </div>
        <label className="field"><span>{t('Name (English)')}</span><input id="item-name" required value={f.name} onChange={(e) => set('name', e.target.value)} /></label>
        <label className="field"><span>{t('Name (Arabic)')}</span><input id="item-name-ar" dir="rtl" value={f.name_ar} onChange={(e) => set('name_ar', e.target.value)} /></label>
        {!isIng && <label className="field"><span>{t('Price')}</span><input id="item-price" inputMode="decimal" required value={f.price} onChange={(e) => set('price', e.target.value)} /></label>}
        {canCost && !isRecipe && !isPkg && <label className="field"><span>{isIng ? t('Cost per unit') : t('Cost')}</span><input id="item-cost" inputMode="decimal" value={f.cost} onChange={(e) => set('cost', e.target.value)} /></label>}
        {isRecipe && <p className="muted small span2">{t('Recipe cost is calculated from its ingredients. Save, then add the ingredients.')}</p>}
        <label className="field"><span>{t('Unit')}</span><select id="item-unit" value={f.unit} onChange={(e) => set('unit', e.target.value)}>{UNITS.map((u) => <option key={u} value={u}>{t(u)}</option>)}</select></label>
        {!noStock && <label className="field"><span>{t('Reorder when stock falls to')}</span><input id="item-reorder" inputMode="decimal" value={f.reorder_point} onChange={(e) => set('reorder_point', e.target.value)} /></label>}
        <label className="field"><span>{t('Barcode')}</span><input id="item-barcode" value={f.barcode} onChange={(e) => set('barcode', e.target.value)} /></label>
        <label className="field"><span>SKU</span><input id="item-sku" value={f.sku} onChange={(e) => set('sku', e.target.value)} /></label>
        <div className="field"><span><label htmlFor="item-cat">{t('Category')}</label></span>
          <div className="with-add">
            <select id="item-cat" value={f.category_id} onChange={(e) => set('category_id', e.target.value)}><option value="">—</option>{cats.map((c) => <option key={c.id} value={c.id}>{nameOf(c)}</option>)}</select>
            <QuickAdd<Category> kind="category" preset={{ sort: nextSort }} onCreated={(c) => { onCatAdded(c); setF((cur) => ({ ...cur, category_id: c.id })) }} />
          </div></div>
        {!isIng && <label className="field"><span>{t('{tax} % (blank = business default)', { tax: taxLabel(tn) })}</span><input id="item-tax" inputMode="decimal" value={f.tax_rate} onChange={(e) => set('tax_rate', e.target.value)} /></label>}
        {!isIng && tn.vat_rate > 0 && f.tax_rate.trim() !== '' && toNum(f.tax_rate) === 0 && <label className="check"><input id="item-exempt" type="checkbox" checked={f.tax_exempt} onChange={(e) => set('tax_exempt', e.target.checked)} />{t('Exempt from {tax}, not zero-rated (the {tax} return shows them apart)', { tax: taxLabel(tn) })}</label>}
        <div className="stack">
          {f.item_type === 'standard' && <label className="check"><input id="item-track" type="checkbox" checked={f.track_stock} onChange={(e) => set('track_stock', e.target.checked)} />{t('Track stock')}</label>}
          {s.has('kitchen') && ['standard', 'recipe'].includes(f.item_type) && <label className="field"><span>{t('Course')}</span><select id="item-course" value={f.course} onChange={(e) => set('course', e.target.value)}>
            <option value="">{t('With the first course')}</option><option value="1">{t('Starters')}</option><option value="2">{t('Mains')}</option><option value="3">{t('Desserts')}</option><option value="4">{t('Drinks')}</option></select></label>}
          <div className="field"><span><label htmlFor="item-brand">{t('Brand')}</label></span>
            <div className="with-add">
              <select id="item-brand" value={f.brand_id} onChange={(e) => set('brand_id', e.target.value)}><option value="">—</option>{brands.map((b) => <option key={b.id} value={b.id}>{nameOf(b)}</option>)}</select>
              <QuickAdd<Brand> kind="brand" onCreated={(b) => { setBrands((cur) => [...cur, b]); setF((cur) => ({ ...cur, brand_id: b.id })) }} />
            </div>
            {brandErr && <span className="error small">{t(brandErr)}</span>}</div>
          {s.has('serials') && f.item_type === 'standard' && <label className="check"><input id="item-serial" type="checkbox" checked={f.track_serial} onChange={(e) => set('track_serial', e.target.checked)} />{t('Track serial / IMEI numbers (one per unit)')}</label>}
          {s.has('serials') && f.item_type === 'standard' && f.track_serial && <label className="field"><span>{t('Warranty (months)')}</span><input id="item-warranty" inputMode="numeric" value={f.warranty_months} onChange={(e) => set('warranty_months', e.target.value)} /></label>}
          {s.has('batches') && (f.item_type === 'standard' || isIng) && <label className="check"><input id="item-expiry" type="checkbox" checked={f.track_expiry} onChange={(e) => set('track_expiry', e.target.checked)} />{t('Track batches and expiry dates (first to expire, first out)')}</label>}
          {s.has('weighed') && f.item_type === 'standard' && <label className="check"><input id="item-weight" type="checkbox" checked={f.sold_by_weight} onChange={(e) => setF({ ...f, sold_by_weight: e.target.checked, unit: e.target.checked && f.unit === 'pcs' ? 'kg' : f.unit })} />{t('Sold by weight (price per kg)')}</label>}
          <label className="check"><input id="item-active" type="checkbox" checked={f.is_active} onChange={(e) => set('is_active', e.target.checked)} />{isIng ? t('Active') : t('Active (shown on POS)')}</label>
        </div>
        {s.has('weighed') && f.sold_by_weight && <label className="field"><span>{t('Scale code (PLU)')}</span><input id="item-plu" inputMode="numeric" value={f.plu} onChange={(e) => set('plu', e.target.value.replace(/\D/g, ''))} placeholder="00042" /></label>}
        {isService && <label className="field"><span>{t('Duration (minutes)')}</span><input id="item-duration" type="number" min={5} step={5} value={f.duration_min} onChange={(e) => set('duration_min', e.target.value)} /></label>}
        {s.has('commissions') && !isIng && <label className="field"><span>{t('Staff commission % (blank = staff default)')}</span><input id="item-commission" inputMode="decimal" value={f.commission_pct} onChange={(e) => set('commission_pct', e.target.value)} /></label>}
        {addonsShown && (
          <fieldset className="span2 events-pick"><legend>{t('Add-ons offered with this item')}</legend>
            {addons === 'loading' && <span className="muted small">{t('Loading…')}</span>}
            {addons === 'failed' && <p className="error">{t('The add-ons could not be loaded. Saving leaves them as they are.')} <button type="button" className="ghost small" onClick={() => { setAddons('loading'); void loadGroups() }}>{t('Try again')}</button></p>}
            {addons === 'ok' && groups.length === 0 && <span className="muted small">{t('No add-on groups yet. Create one, such as Size or Extras, then tick it here.')}</span>}
            {addons === 'ok' && groups.map((g) => <label key={g.id} className="check"><input type="checkbox" checked={itemGroups.includes(g.id)} onChange={(e) => setItemGroups(e.target.checked ? [...itemGroups, g.id] : itemGroups.filter((x) => x !== g.id))} />{nameOf(g)}{g.min_select > 0 && <span className="muted small"> · {t('Required')}</span>}</label>)}
            <div><button type="button" id="item-addons-manage" className="ghost small" onClick={() => setMods(true)}><ListPlus size={14} />{t('Edit groups and options')}</button></div>
          </fieldset>)}
        {pkgShown && (
          <fieldset className="span2 events-pick"><legend>{t('What the package includes')}</legend>
            {pkgState === 'loading' && <span className="muted small">{t('Loading…')}</span>}
            {pkgState === 'failed' && <p className="error">{t('The package details could not be loaded. Saving leaves them as they are.')} <button type="button" className="ghost small" onClick={() => { setPkgState('loading'); void loadPkg() }}>{t('Try again')}</button></p>}
            {pkgState === 'ok' && <>
            <label className="field"><span>{t('Kind')}</span><select id="pkg-kind" value={pkg.kind} onChange={(e) => setPkg({ ...pkg, kind: e.target.value })}>
              <option value="sessions">{t('A number of sessions')}</option><option value="unlimited">{t('Unlimited visits (membership)')}</option></select></label>
            {pkg.kind === 'sessions' && <label className="field"><span>{t('Sessions')}</span><input id="pkg-sessions" type="number" min={1} value={pkg.sessions} onChange={(e) => setPkg({ ...pkg, sessions: e.target.value })} /></label>}
            <label className="field"><span>{t('Valid for (days)')}</span><input id="pkg-days" type="number" min={1} value={pkg.validity_days} onChange={(e) => setPkg({ ...pkg, validity_days: e.target.value })} /></label>
            <div className="span2"><span className="muted small">{t('Covers (none ticked = any service)')}</span>
              <div className="row wrap">{services.map((x) => <label key={x.id} className="check"><input type="checkbox" checked={pkg.covers.includes(x.id)} onChange={(e) => setPkg({ ...pkg, covers: e.target.checked ? [...pkg.covers, x.id] : pkg.covers.filter((c) => c !== x.id) })} />{nameOf(x)}</label>)}
                <QuickAdd<Item> kind="service" label onCreated={(x) => { onItemAdded(x); setServices((cur) => [...cur, x]); setPkg((cur) => ({ ...cur, covers: [...cur.covers, x.id] })) }} /></div></div>
            </>}
          </fieldset>)}
        {err && <p className="error span2">{err}</p>}
        <div className="row end span2"><button type="button" className="ghost" onClick={close}>{t('Cancel')}</button><button className="primary" disabled={waiting}>{t('Save')}</button></div>
      </form>
    </Modal>
    {mods && <ModifierManager items={items} decimals={decimals} onClose={closeMods} onItemAdded={onItemAdded} />}
    </>
  )
}

/** Ingredients per one sold item; the cost and margin update as you type. */
function RecipeEditor({ item, items, decimals, onClose, onSaved, onItemAdded }: { item: Item; items: Item[]; decimals: number; onClose: () => void; onSaved: () => void; onItemAdded: (i: Item) => void }) {
  const { t } = useT()
  const nameOf = useName()
  const s = useSession()
  const ingredients = items.filter((x) => x.id !== item.id && (x.item_type === 'ingredient' || (x.item_type ?? 'standard') === 'standard') && x.track_stock)
  const [lines, setLines] = useState<{ ingredient_id: string; qty: string }[]>([])
  // nothing is saved until the recipe was read: saving an unread recipe would replace it with an empty one
  const [state, setState] = useState<Loaded>('loading')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const load = useCallback(async () => {
    const { data, error } = await supabase.from('recipe_lines').select('ingredient_id, qty').eq('item_id', item.id)
    if (error) return setState('failed')
    setLines((data ?? []).map((r) => ({ ingredient_id: r.ingredient_id as string, qty: String(r.qty) })).concat([{ ingredient_id: '', qty: '' }])); setState('ok')
  }, [item.id])
  useEffect(() => { void load() }, [load])
  const close = useStable(onClose)
  const ing = (id: string) => items.find((x) => x.id === id)
  const qtyOf = (v: string) => { const n = toNum(v); return Number.isFinite(n) ? n : 0 }
  const cost = lines.reduce((a, l) => a + Math.round(qtyOf(l.qty) * (ing(l.ingredient_id)?.cost ?? 0)), 0)
  const margin = item.price ? Math.round(((item.price - cost) / item.price) * 1000) / 10 : 0
  const set = (i: number, p: Partial<(typeof lines)[number]>) => setLines(lines.map((l, j) => (j === i ? { ...l, ...p } : l)))
  // choosing an ingredient on the last row opens a fresh row under it
  const choose = (i: number, id: string) => setLines((cur) => { const next = cur.map((l, j) => (j === i ? { ...l, ingredient_id: id } : l)); return id && i === cur.length - 1 ? [...next, { ingredient_id: '', qty: '' }] : next })
  async function save() {
    if (busy || state !== 'ok') return
    setErr(null)
    const used = lines.filter((l) => l.ingredient_id)
    if (used.some((l) => !(toNum(l.qty) > 0))) return setErr(t('Enter a quantity above zero for every ingredient'))
    if (new Set(used.map((l) => l.ingredient_id)).size < used.length) return setErr(t('An ingredient is listed twice. Keep one line for it.'))
    const rows = used.map((l) => ({ tenant_id: s.tenant!.id, item_id: item.id, ingredient_id: l.ingredient_id, qty: toNum(l.qty) }))
    setBusy(true)
    try {
      const del = await supabase.from('recipe_lines').delete().eq('item_id', item.id)
      if (del.error) return setErr(t(dbText(del.error)))
      if (rows.length) { const r = await supabase.from('recipe_lines').insert(rows); if (r.error) return setErr(t('The recipe was not saved: {why} Press Save recipe again.', { why: t(dbText(r.error)) })) }
      onSaved()
    } finally { setBusy(false) }
  }
  return (
    <Modal title={`${t('Recipe')} · ${nameOf(item)}`} onClose={close} wide>
      <div className="stack">
        <p className="muted small">{t('Quantities are for ONE sold item, in each ingredient\'s unit. Every sale deducts them from stock automatically.')}</p>
        {state === 'loading' && <p className="muted small">{t('Loading…')}</p>}
        {state === 'failed' && <p className="error">{t('The recipe could not be loaded.')} <button className="ghost small" onClick={() => { setState('loading'); void load() }}>{t('Try again')}</button></p>}
        {state === 'ok' && <>
        <div className="table-wrap"><table className="list">
          <thead><tr><th>{t('Ingredient')}</th><th className="num">{t('Quantity')}</th><th>{t('Unit')}</th><th className="num">{t('Cost')}</th><th /></tr></thead>
          <tbody>{lines.map((l, i) => (
            <tr key={i}>
              <td><div className="with-add"><select id={`rc-ing-${i}`} aria-label={t('Ingredient')} value={l.ingredient_id} onChange={(e) => choose(i, e.target.value)}>
                <option value="">—</option>{ingredients.map((x) => <option key={x.id} value={x.id}>{nameOf(x)}</option>)}
                {/* an ingredient switched off or no longer stocked still shows on the line that uses it */}
                {l.ingredient_id && !ingredients.some((x) => x.id === l.ingredient_id) && <option value={l.ingredient_id}>{nameOf(ing(l.ingredient_id)) || t('Removed item')}</option>}</select>
                <QuickAdd<Item> kind="ingredient" onCreated={(x) => { onItemAdded(x); choose(i, x.id) }} /></div></td>
              <td><input id={`rc-qty-${i}`} className="qty-in" aria-label={t('Quantity')} inputMode="decimal" value={l.qty} onChange={(e) => set(i, { qty: e.target.value })} /></td>
              <td className="muted">{t(ing(l.ingredient_id)?.unit ?? '')}</td>
              <td className="num">{num(Math.round(qtyOf(l.qty) * (ing(l.ingredient_id)?.cost ?? 0)), decimals)}</td>
              <td>{l.ingredient_id && <button className="icon" aria-label={t('Remove')} onClick={() => setLines(lines.filter((_, j) => j !== i))}>✕</button>}</td>
            </tr>))}</tbody>
        </table></div>
        <div className="recipe-sum">
          <div><span>{t('Recipe cost')}</span><b>{num(cost, decimals)}</b></div>
          <div><span>{t('Price')}</span><b>{num(item.price, decimals)}</b></div>
          <div className={margin < 50 ? 'bad' : 'good'}><span>{t('Margin')}</span><b>{margin}%</b></div>
        </div></>}
        {err && <p className="error">{err}</p>}
        <div className="row end"><button className="ghost" onClick={close}>{t('Cancel')}</button><button className="primary" disabled={busy || state !== 'ok'} onClick={() => void save()}>{t('Save recipe')}</button></div>
      </div>
    </Modal>
  )
}
