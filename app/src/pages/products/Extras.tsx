import { Plus, Trash2 } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useConfirm } from '../../components/Confirm'
import { QuickAdd } from '../../components/QuickAdd'
import { Modal } from '../../components/ui'
import { useName, useT } from '../../lib/i18n'
import { num, toMinor } from '../../lib/money'
import { useSession } from '../../lib/session'
import { parseError, rpc, supabase } from '../../lib/supabase'
import type { Item, ModifierGroup, ModifierOption } from '../../lib/types'
import { dbText, toNum, usePending, useStable } from './util'

/** Size × colour (or any attributes) → one sellable item per combination, each with its own barcode and stock. */
export function VariantDialog({ item, decimals, onClose, onDone }: { item: Item; decimals: number; onClose: () => void; onDone: () => void }) {
  const { t } = useT()
  const nameOf = useName()
  const [rows, setRows] = useState([{ name: t('Size'), values: 'S, M, L, XL' }, { name: t('Colour'), values: '' }])
  const [price, setPrice] = useState(num(item.price, decimals))
  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const close = useStable(onClose)
  const attrs = Object.fromEntries(rows.filter((r) => r.name.trim() && r.values.trim()).map((r) => [r.name.trim(), r.values.split(/[,،]/).map((v) => v.trim()).filter(Boolean)]))
  const count = Object.values(attrs).reduce((a, v) => a * v.length, Object.keys(attrs).length ? 1 : 0)
  async function go(e: React.FormEvent) {
    e.preventDefault()
    if (busy) return
    setErr(null)
    const each = toMinor(price, decimals)
    if (!Number.isFinite(each) || each < 0) return setErr(t('Enter a valid amount'))
    setBusy(true)
    try { await rpc('generate_variants', { p: { template_id: item.id, attrs, price: each } }); onDone() }
    catch (x) { const p = parseError(x); setErr(p.kind === 'message' ? t(p.message) : t('Not allowed')) }
    finally { setBusy(false) }
  }
  return (
    <Modal title={t('Variants of {name}', { name: nameOf(item) })} onClose={close} wide>
      <form className="stack" onSubmit={go}>
        <p className="muted small">{t('Write the values separated by commas. Each combination becomes its own item with its own barcode and stock. Existing combinations are kept.')}</p>
        {rows.map((r, i) => (
          <div key={i} className="grid2">
            <label className="field"><span>{t('Attribute')}</span><input id={`var-name-${i}`} value={r.name} onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))} /></label>
            <label className="field"><span>{t('Values')}</span><input id={`var-values-${i}`} value={r.values} placeholder="S, M, L" onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, values: e.target.value } : x)))} /></label>
          </div>))}
        <div className="row"><button type="button" className="ghost" onClick={() => setRows([...rows, { name: '', values: '' }])}><Plus size={15} />{t('Add attribute')}</button></div>
        <label className="field"><span>{t('Price of each variant')}</span><input id="var-price" inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value)} /></label>
        {err && <p className="error">{err}</p>}
        <div className="row end"><button type="button" className="ghost" onClick={close}>{t('Cancel')}</button>
          <button className="primary" disabled={count === 0 || busy}>{t('Create {n} variants', { n: count })}</button></div>
      </form>
    </Modal>
  )
}

type Table = 'modifier_groups' | 'modifier_options'
/** What a cell typed in place turns into: nothing to save, a refusal with its reason, or the columns to write and the text to leave in the box. */
type Typed = null | { bad: string } | { patch: Record<string, unknown>; shown: string }

/** Add-on groups (Size, Milk, Extras, Gift wrap) with their options; each item picks the groups it offers. */
export function ModifierManager({ items, decimals, onClose, onItemAdded }: { items: Item[]; decimals: number; onClose: () => void; onItemAdded?: (i: Item) => void }) {
  const { t } = useT()
  const nameOf = useName()
  const s = useSession()
  const tn = s.tenant!
  const confirm = useConfirm()
  const [groups, setGroups] = useState<ModifierGroup[]>([])
  const [opts, setOpts] = useState<ModifierOption[]>([])
  const [state, setState] = useState<'loading' | 'ok' | 'failed'>('loading')
  const [loadErr, setLoadErr] = useState<string | null>(null)
  // one message per group card; '' is the new-group form
  const [errs, setErrs] = useState<Record<string, string>>({})
  const [added, setAdded] = useState<Item[]>([])
  // the lists as they are right now, for additions queued while an earlier one is still being saved
  const now = useRef({ groups: [] as ModifierGroup[], opts: [] as ModifierOption[] })
  const queue = useRef<Promise<unknown>>(Promise.resolve())
  const { track, settle } = usePending()
  const putGroups = (fn: (cur: ModifierGroup[]) => ModifierGroup[]) => { now.current.groups = fn(now.current.groups); setGroups(now.current.groups) }
  const putOpts = (fn: (cur: ModifierOption[]) => ModifierOption[]) => { now.current.opts = fn(now.current.opts); setOpts(now.current.opts) }
  const say = (where: string, msg: string | null) => setErrs((cur) => { const next = { ...cur }; if (msg) next[where] = msg; else delete next[where]; return next })

  const load = useCallback(async () => {
    const [g, o] = await Promise.all([
      supabase.from('modifier_groups').select('*').eq('tenant_id', tn.id).order('sort').order('name'),
      supabase.from('modifier_options').select('*').eq('tenant_id', tn.id).order('sort').order('name'),
    ])
    const bad = g.error ?? o.error
    if (bad) { setLoadErr(dbText(bad)); setState('failed'); return }
    now.current = { groups: (g.data ?? []) as ModifierGroup[], opts: (o.data ?? []) as ModifierOption[] }
    setGroups(now.current.groups); setOpts(now.current.opts); setState('ok')
  }, [tn.id])
  useEffect(() => { void load() }, [load])

  // Done, ✕ and Escape first let the box being typed in save itself. A save that fails at that moment keeps the dialog open so its message is seen.
  const close = useStable(async () => { if (await settle()) onClose() })

  const write = (table: Table, id: string, where: string, patch: Record<string, unknown>) => track((async () => {
    say(where, null)
    const r = await supabase.from(table).update(patch).eq('id', id).select().single()
    if (r.error) { say(where, t(dbText(r.error))); return false }
    if (table === 'modifier_groups') putGroups((cur) => cur.map((x) => (x.id === id ? (r.data as ModifierGroup) : x)))
    else putOpts((cur) => cur.map((x) => (x.id === id ? (r.data as ModifierOption) : x)))
    return true
  })())

  /** A box left by the cursor: unchanged text saves nothing; text that cannot be used, or that the database refuses, gives way to the old value. */
  const onLeave = (table: Table, id: string, where: string, old: string, read: (raw: string) => Typed) => (e: React.FocusEvent<HTMLInputElement>) => {
    const el = e.currentTarget, typed = read(el.value.trim())
    if (!typed) { el.value = old; return }
    if ('bad' in typed) { el.value = old; say(where, typed.bad); return }
    el.value = typed.shown
    void write(table, id, where, typed.patch).then((ok) => { if (!ok) el.value = old })
  }
  const text = (col: 'name' | 'name_ar', was: string | null) => (raw: string): Typed =>
    raw === (was ?? '') || (col === 'name' && !raw) ? null : { patch: { [col]: raw || null }, shown: raw }

  async function link(o: ModifierOption, item_id: string | null) {
    const before = o.item_id
    putOpts((cur) => cur.map((x) => (x.id === o.id ? { ...x, item_id } : x)))
    if (!(await write('modifier_options', o.id, o.group_id, { item_id }))) putOpts((cur) => cur.map((x) => (x.id === o.id ? { ...x, item_id: before } : x)))
  }

  // additions are saved one after the other, so several typed quickly keep their order
  function enqueue(where: string, name: string, job: () => Promise<{ message?: string; code?: string } | null>) {
    say(where, null)
    const run = queue.current.then(async () => {
      const bad = await job()
      if (bad) say(where, t('“{name}” was not added: {why}', { name, why: t(dbText(bad)) }))
      return !bad
    })
    queue.current = run.catch(() => undefined)
    return track(run)
  }
  const addGroup = (name: string, min: number, max: number) => enqueue('', name, async () => {
    const sort = now.current.groups.reduce((a, g) => Math.max(a, g.sort), -1) + 1
    const r = await supabase.from('modifier_groups').insert({ tenant_id: tn.id, name, min_select: min, max_select: max, sort }).select().single()
    if (!r.error) putGroups((cur) => [...cur, r.data as ModifierGroup])
    return r.error
  })
  const addOption = (g: ModifierGroup, name: string, price: number) => enqueue(g.id, name, async () => {
    const sort = now.current.opts.filter((o) => o.group_id === g.id).reduce((a, o) => Math.max(a, o.sort), -1) + 1
    const r = await supabase.from('modifier_options').insert({ tenant_id: tn.id, group_id: g.id, name, price, sort }).select().single()
    if (!r.error) putOpts((cur) => [...cur, r.data as ModifierOption])
    return r.error
  })

  async function removeGroup(g: ModifierGroup) {
    const n = opts.filter((o) => o.group_id === g.id).length
    if (!(await confirm({ title: t('Delete the group “{name}”?', { name: nameOf(g) }), danger: true, confirmLabel: t('Delete'),
      body: n ? t('Its options are deleted with it, and the items that offer this group stop offering it.') : t('The items that offer this group stop offering it.') }))) return
    say(g.id, null)
    const r = await supabase.from('modifier_groups').delete().eq('id', g.id).select('id')
    if (r.error || !r.data?.length) return say(g.id, t(r.error ? dbText(r.error) : 'Not allowed'))
    putGroups((cur) => cur.filter((x) => x.id !== g.id)); putOpts((cur) => cur.filter((o) => o.group_id !== g.id))
  }
  async function removeOption(o: ModifierOption) {
    if (!(await confirm({ title: t('Delete the option “{name}”?', { name: nameOf(o) }), danger: true, confirmLabel: t('Delete') }))) return
    say(o.group_id, null)
    const r = await supabase.from('modifier_options').delete().eq('id', o.id).select('id')
    if (r.error || !r.data?.length) return say(o.group_id, t(r.error ? dbText(r.error) : 'Not allowed'))
    putOpts((cur) => cur.filter((x) => x.id !== o.id))
  }

  const all = [...items, ...added.filter((a) => !items.some((i) => i.id === a.id))]
  const stockItems = all.filter((i) => i.track_stock && !i.is_template)
  const whole = (raw: string) => { const n = toNum(raw); return Number.isInteger(n) ? n : NaN }
  return (
    <Modal title={t('Add-ons')} onClose={close} wide>
      <div className="stack">
        <p className="muted small">{t('Example: “Size” (choose exactly 1: Small, Large +0.500), “Milk” (optional: Oat milk +0.250, uses 0.2 l of oat milk from stock), “Gift wrap”.')}</p>
        {state === 'loading' && <p className="muted small">{t('Loading…')}</p>}
        {state === 'failed' && <p className="error">{t(loadErr ?? '')} <button className="ghost small" onClick={() => { setState('loading'); void load() }}>{t('Try again')}</button></p>}
        {state === 'ok' && groups.map((g) => (
          <div key={g.id} className="card mod-group">
            <div className="row wrap">
              <input aria-label={t('Group name')} defaultValue={g.name} onBlur={onLeave('modifier_groups', g.id, g.id, g.name, text('name', g.name))} />
              <input aria-label={t('Arabic name')} dir="rtl" defaultValue={g.name_ar ?? ''} placeholder={t('Arabic name')} onBlur={onLeave('modifier_groups', g.id, g.id, g.name_ar ?? '', text('name_ar', g.name_ar))} />
              <label className="field inline"><span>{t('Min')}</span><input className="qty-in" type="number" min={0} defaultValue={g.min_select} onBlur={onLeave('modifier_groups', g.id, g.id, String(g.min_select), (raw) => {
                const n = whole(raw)
                if (raw === '' || n === g.min_select) return null
                if (!(n >= 0)) return { bad: t('Enter a valid number') }
                return n > g.max_select ? { bad: t('Min cannot be more than Max. Raise Max first.') } : { patch: { min_select: n }, shown: String(n) }
              })} /></label>
              <label className="field inline"><span>{t('Max')}</span><input className="qty-in" type="number" min={1} defaultValue={g.max_select} onBlur={onLeave('modifier_groups', g.id, g.id, String(g.max_select), (raw) => {
                const n = whole(raw)
                if (raw === '' || n === g.max_select) return null
                if (!(n >= 1)) return { bad: t('Enter a valid number') }
                return n < g.min_select ? { bad: t('Max cannot be less than Min. Lower Min first.') } : { patch: { max_select: n }, shown: String(n) }
              })} /></label>
              <button className="ghost small danger" aria-label={t('Delete')} title={t('Delete')} onClick={() => void removeGroup(g)}><Trash2 size={14} aria-hidden="true" /></button>
            </div>
            <div className="table-wrap"><table className="list compact">
              <thead><tr><th>{t('Option')}</th><th>{t('Arabic name')}</th><th className="num">{t('Extra price')}</th><th>{t('Uses from stock')}</th><th className="num">{t('Qty')}</th><th /></tr></thead>
              <tbody>{opts.filter((o) => o.group_id === g.id).map((o) => (
                <tr key={o.id}>
                  <td><input aria-label={t('Option')} defaultValue={o.name} onBlur={onLeave('modifier_options', o.id, g.id, o.name, text('name', o.name))} /></td>
                  <td><input aria-label={t('Arabic name')} dir="rtl" defaultValue={o.name_ar ?? ''} onBlur={onLeave('modifier_options', o.id, g.id, o.name_ar ?? '', text('name_ar', o.name_ar))} /></td>
                  <td><input className="qty-in" aria-label={t('Extra price')} inputMode="decimal" defaultValue={num(o.price, decimals)} onBlur={onLeave('modifier_options', o.id, g.id, num(o.price, decimals), (raw) => {
                    const m = toMinor(raw || '0', decimals)
                    if (!Number.isFinite(m) || m < 0) return { bad: t('Enter a valid amount') }
                    return m === o.price ? null : { patch: { price: m }, shown: num(m, decimals) }
                  })} /></td>
                  <td><div className="with-add"><select aria-label={t('Uses from stock')} value={o.item_id ?? ''} onChange={(e) => void link(o, e.target.value || null)}>
                    <option value="">—</option>{stockItems.map((i) => <option key={i.id} value={i.id}>{nameOf(i)}</option>)}
                    {/* an item that is no longer stocked stays visible on the option that still points at it */}
                    {o.item_id && !stockItems.some((i) => i.id === o.item_id) && <option value={o.item_id}>{nameOf(all.find((i) => i.id === o.item_id)) || t('Removed item')}</option>}</select>
                    <QuickAdd<Item> kind="ingredient" onCreated={(x) => { setAdded((cur) => [...cur, x]); onItemAdded?.(x); void link(o, x.id) }} /></div></td>
                  <td><input className="qty-in" aria-label={t('Qty')} inputMode="decimal" defaultValue={String(o.qty)} onBlur={onLeave('modifier_options', o.id, g.id, String(o.qty), (raw) => {
                    const n = raw === '' ? 0 : toNum(raw)
                    if (!(n >= 0)) return { bad: t('Enter a valid quantity') }
                    return n === Number(o.qty) ? null : { patch: { qty: n }, shown: String(n) }
                  })} /></td>
                  <td><button className="ghost small danger" aria-label={t('Delete')} title={t('Delete')} onClick={() => void removeOption(o)}><Trash2 size={14} aria-hidden="true" /></button></td>
                </tr>))}</tbody>
            </table></div>
            <AddOption decimals={decimals} onAdd={(name, price) => addOption(g, name, price)} onError={(msg) => say(g.id, msg)} />
            {errs[g.id] && <p className="error">{errs[g.id]}</p>}
          </div>
        ))}
        {state === 'ok' && <AddGroup onAdd={addGroup} />}
        {errs[''] && <p className="error">{errs['']}</p>}
        <div className="row end"><button className="primary" onClick={() => void close()}>{t('Done')}</button></div>
      </div>
      {confirm.element}
    </Modal>
  )
}

// Both forms empty their boxes at once, so the next entry can be typed while the last one is saved; an entry that fails comes back if nothing was typed since.
function AddOption({ decimals, onAdd, onError }: { decimals: number; onAdd: (name: string, price: number) => Promise<boolean>; onError: (msg: string) => void }) {
  const { t } = useT()
  const [f, setF] = useState({ n: '', p: '' })
  async function submit(e: React.FormEvent) {
    e.preventDefault()
    const name = f.n.trim(), price = toMinor(f.p.trim() || '0', decimals)
    if (!name) return
    if (!Number.isFinite(price) || price < 0) return onError(t('Enter a valid amount'))
    const typed = f
    setF({ n: '', p: '' })
    if (!(await onAdd(name, price))) setF((cur) => (cur.n === '' && cur.p === '' ? typed : cur))
  }
  return (
    <form className="row" onSubmit={submit}>
      <input aria-label={t('New option')} placeholder={t('New option, e.g. Large')} value={f.n} onChange={(e) => setF({ ...f, n: e.target.value })} />
      <input aria-label={t('Extra price')} className="qty-in" inputMode="decimal" placeholder="0.000" value={f.p} onChange={(e) => setF({ ...f, p: e.target.value })} />
      <button className="ghost small"><Plus size={14} />{t('Add')}</button>
    </form>
  )
}
function AddGroup({ onAdd }: { onAdd: (name: string, min: number, max: number) => Promise<boolean> }) {
  const { t } = useT()
  const [n, setN] = useState(''); const [req, setReq] = useState(true); const [multi, setMulti] = useState(false)
  async function submit(e: React.FormEvent) {
    e.preventDefault()
    const name = n.trim()
    if (!name) return
    setN('')
    if (!(await onAdd(name, req ? 1 : 0, multi ? 10 : 1))) setN((cur) => (cur === '' ? name : cur))
  }
  return (
    <form className="row wrap card" onSubmit={submit}>
      <input id="mod-group-name" placeholder={t('New group, e.g. Size')} value={n} onChange={(e) => setN(e.target.value)} />
      <label className="check"><input type="checkbox" checked={req} onChange={(e) => setReq(e.target.checked)} />{t('Required')}</label>
      <label className="check"><input type="checkbox" checked={multi} onChange={(e) => setMulti(e.target.checked)} />{t('Several allowed')}</label>
      <button className="primary small"><Plus size={14} />{t('Add group')}</button>
    </form>
  )
}
