import { Plus } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { createPortal } from 'react-dom'
import { useT } from '../lib/i18n'
import { toMinor } from '../lib/money'
import { useSession } from '../lib/session'
import { friendly, supabase } from '../lib/supabase'
import { Modal } from './ui'

type Kind = 'supplier' | 'customer' | 'category' | 'brand' | 'item' | 'service' | 'ingredient' | 'cost_center' | 'expense_account' | 'table' | 'zone'
interface Field { key: string; label: string; required?: boolean; rtl?: boolean; numeric?: boolean; money?: boolean; initial?: string; options?: string[] }
interface Def { title: string; table: string; perm: string | null; fields: Field[]; fixed?: Record<string, unknown>; branch?: boolean }

const NAME: Field = { key: 'name', label: 'Name', required: true }
const NAME_AR: Field = { key: 'name_ar', label: 'Name (Arabic)', rtl: true }
const DEFS: Record<Kind, Def> = {
  supplier: { title: 'Add supplier', table: 'suppliers', perm: 'suppliers.manage', fields: [NAME, { key: 'phone', label: 'Phone' }, { key: 'tax_number', label: 'Tax number' }] },
  customer: { title: 'Add customer', table: 'customers', perm: null, fields: [NAME, { key: 'phone', label: 'Phone' }] },
  category: { title: 'Add category', table: 'categories', perm: 'catalog.manage', fields: [NAME, NAME_AR] },
  brand: { title: 'Add brand', table: 'brands', perm: 'catalog.manage', fields: [NAME, NAME_AR] },
  item: { title: 'Add item', table: 'items', perm: 'catalog.manage', fields: [NAME, NAME_AR, { key: 'price', label: 'Price', money: true, required: true }], fixed: { item_type: 'standard' } },
  service: { title: 'Add service', table: 'items', perm: 'catalog.manage',
    fields: [NAME, NAME_AR, { key: 'price', label: 'Price', money: true, required: true }, { key: 'duration_min', label: 'Duration (minutes)', numeric: true, initial: '30' }], fixed: { item_type: 'service', track_stock: false } },
  ingredient: { title: 'Add ingredient', table: 'items', perm: 'catalog.manage',
    fields: [NAME, NAME_AR, { key: 'unit', label: 'Unit', initial: 'kg', options: ['pcs', 'kg', 'g', 'l', 'ml', 'box', 'pack'] }, { key: 'cost', label: 'Cost', money: true }], fixed: { item_type: 'ingredient', price: 0, track_stock: true } },
  cost_center: { title: 'Add cost centre', table: 'cost_centers', perm: 'finance.manage', fields: [{ key: 'code', label: 'Code', required: true }, NAME, NAME_AR] },
  expense_account: { title: 'Add expense account', table: 'accounts', perm: 'finance.manage', fields: [{ key: 'name_en', label: 'Name', required: true }, { key: 'name_ar', label: 'Name (Arabic)', rtl: true }] },
  table: { title: 'Add table', table: 'dining_tables', perm: 'settings.manage', branch: true,
    fields: [NAME, { key: 'seats', label: 'Seats', numeric: true, initial: '4' }, { key: 'area', label: 'Area', initial: 'Main' }] },
  zone: { title: 'Add delivery zone', table: 'delivery_zones', perm: 'settings.manage',
    fields: [NAME, NAME_AR, { key: 'fee', label: 'Delivery fee', money: true }] },
}

/**
 * A "+" beside a picker: adds the missing record in a short form without leaving the screen, and hands the new row back.
 * Renders nothing when the role may not add that kind of record.
 */
export function QuickAdd<T extends { id: string }>({ kind, onCreated, label, preset }: {
  kind: Kind; onCreated: (row: T) => void; label?: boolean; preset?: Record<string, unknown>
}) {
  const { t } = useT()
  const s = useSession()
  const k = DEFS[kind]
  const [open, setOpen] = useState(false)
  const [f, setF] = useState<Record<string, string>>({})
  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  if (!s.tenant || (k.perm && !s.can(k.perm))) return null
  const tn = s.tenant
  const start = () => { setF(Object.fromEntries(k.fields.map((x) => [x.key, x.initial ?? '']))); setErr(null); setOpen(true) }

  async function save(e: FormEvent) {
    e.preventDefault(); e.stopPropagation()
    if (busy) return
    const row: Record<string, unknown> = { tenant_id: tn.id, ...(k.fixed ?? {}) }
    for (const x of k.fields) {
      const v = (f[x.key] ?? '').trim()
      if (x.required && !v) { setErr(t('Fill in the required fields')); return }
      if (x.money) {
        const m = v ? toMinor(v, tn.currency_decimals) : 0
        if (!Number.isFinite(m) || m < 0) { setErr(t('Enter a valid amount')); return }
        row[x.key] = m
      } else if (x.numeric) { if (v) row[x.key] = Number(v) }
      else row[x.key] = v || null
    }
    if (k.branch) row.branch_id = s.branch?.id
    if (kind === 'expense_account') {
      // next free code after the last operating expense account
      const { data } = await supabase.from('accounts').select('code').eq('tenant_id', tn.id).eq('section', 'operating_expense').order('code', { ascending: false }).limit(1)
      const last = Number(data?.[0]?.code)
      Object.assign(row, { code: String(Number.isFinite(last) && last > 0 ? last + 1 : 6900), type: 'expense', section: 'operating_expense', name_ar: row.name_ar || row.name_en })
    }
    if (kind === 'table' && !row.area) row.area = 'Main'
    if (kind === 'category') {
      // a new category goes to the end of the list
      const { data } = await supabase.from('categories').select('sort').eq('tenant_id', tn.id).order('sort', { ascending: false }).limit(1)
      row.sort = (Number(data?.[0]?.sort) || 0) + 1
    }
    Object.assign(row, preset ?? {})
    setBusy(true); setErr(null)
    const { data, error } = await supabase.from(k.table).insert(row).select().single()
    if (error?.code === '23505' && kind === 'customer' && row.phone) {
      // the number belongs to an archived customer who is no longer on the list: use that customer, the document brings them back
      const { data: old } = await supabase.from('customers').select('*').eq('tenant_id', tn.id).eq('phone', row.phone).maybeSingle()
      if (old && old.is_active === false) { setBusy(false); setOpen(false); onCreated({ ...old, is_active: true } as T); return }
    }
    setBusy(false)
    if (error) { setErr(error.code === '23505' ? t('This already exists') : t(friendly(error.message))); return }
    setOpen(false); onCreated(data as T)
  }

  return (
    <>
      <button type="button" className={label ? 'ghost small quick-add' : 'icon-btn quick-add'} data-quick-add={kind} onClick={start} aria-label={t(k.title)} title={t(k.title)}>
        <Plus size={16} aria-hidden="true" />{label && <span>{t(k.title)}</span>}
      </button>
      {open && createPortal(
        <Modal title={t(k.title)} onClose={() => setOpen(false)}>
          <form className="stack" onSubmit={save}>
            {k.fields.map((x, i) => (
              <label key={x.key} className="field"><span>{t(x.label)}</span>
                {x.options ? (
                  <select id={`qa-${x.key}`} value={f[x.key] ?? ''} onChange={(e) => setF({ ...f, [x.key]: e.target.value })}>{x.options.map((o) => <option key={o} value={o}>{t(o)}</option>)}</select>
                ) : <input id={`qa-${x.key}`} autoFocus={i === 0} required={x.required} dir={x.rtl ? 'rtl' : undefined} inputMode={x.numeric ? 'numeric' : x.money ? 'decimal' : undefined}
                  value={f[x.key] ?? ''} onChange={(e) => setF({ ...f, [x.key]: x.numeric ? e.target.value.replace(/\D/g, '') : e.target.value })} />}</label>))}
            {err && <p className="error">{err}</p>}
            <div className="row end"><button type="button" className="ghost" onClick={() => setOpen(false)}>{t('Cancel')}</button><button className="primary" disabled={busy}>{t('Save')}</button></div>
          </form>
        </Modal>, document.body)}
    </>
  )
}
