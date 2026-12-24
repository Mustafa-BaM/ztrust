import { useCallback, useEffect, useMemo, useState } from 'react'
import { useName, useT } from '../../lib/i18n'
import { fmt, num } from '../../lib/money'
import { useSession } from '../../lib/session'
import { friendly, rpc, supabase } from '../../lib/supabase'
import type { DiningTable, Item, ModifierGroup, ModifierOption, OpenOrder, Tenant } from '../../lib/types'
import { Modal } from '../ui'

/** Pick the size / colour of a variant group. */
export function VariantPicker({ template, items, tenant, onPick, onClose }: {
  template: Item; items: Item[]; stock?: Record<string, number>; tenant: Tenant; onPick: (i: Item) => void; onClose: () => void
}) {
  const { t, lang } = useT()
  const nameOf = useName()
  const variants = items.filter((i) => i.parent_id === template.id && i.is_active)
  const attrs = [...new Set(variants.flatMap((v) => Object.keys(v.variant_attrs ?? {})))]
  const [sel, setSel] = useState<Record<string, string>>({})
  const match = variants.find((v) => attrs.every((a) => v.variant_attrs?.[a] === sel[a]))
  const valuesOf = (a: string) => [...new Set(variants.map((v) => v.variant_attrs?.[a]).filter(Boolean) as string[])]
  // a value is possible when some variant has it together with the values already chosen
  const possible = (a: string, val: string) => variants.some((v) => v.variant_attrs?.[a] === val && attrs.every((b) => b === a || !sel[b] || v.variant_attrs?.[b] === sel[b]))
  useEffect(() => { if (match) onPick(match) }, [match, onPick])
  return (
    <Modal title={nameOf(template)} onClose={onClose}>
      <div className="stack">
        {attrs.map((a) => (
          <div key={a} className="stack tight"><span className="muted small">{a}</span>
            <div className="chip-pick">{valuesOf(a).map((val) => (
              <button key={val} className={sel[a] === val ? 'on' : ''} disabled={!possible(a, val)} onClick={() => setSel({ ...sel, [a]: val })}>{val}</button>))}</div>
          </div>))}
        {variants.length === 0 && <p className="muted">{t('No variants yet. Create them in Products.')}</p>}
        <p className="muted small">{fmt(template.price, tenant, lang)}</p>
      </div>
    </Modal>
  )
}

/** Choose the add-ons for one item; required groups must be answered. */
export function ModifierDialog({ item, groups, options, decimals, onConfirm, onClose }: {
  item: Item; groups: ModifierGroup[]; options: ModifierOption[]; decimals: number
  onConfirm: (opts: ModifierOption[]) => void; onClose: () => void
}) {
  const { t } = useT()
  const nameOf = useName()
  const [picked, setPicked] = useState<string[]>([])
  const ok = groups.every((g) => { const n = options.filter((o) => o.group_id === g.id && picked.includes(o.id)).length; return n >= g.min_select && n <= g.max_select })
  const extra = options.filter((o) => picked.includes(o.id)).reduce((a, o) => a + o.price, 0)
  function toggle(g: ModifierGroup, o: ModifierOption) {
    const inGroup = options.filter((x) => x.group_id === g.id).map((x) => x.id)
    if (picked.includes(o.id)) return setPicked(picked.filter((x) => x !== o.id))
    if (g.max_select === 1) return setPicked([...picked.filter((x) => !inGroup.includes(x)), o.id])
    if (picked.filter((x) => inGroup.includes(x)).length < g.max_select) setPicked([...picked, o.id])
  }
  return (
    <Modal title={nameOf(item)} onClose={onClose}>
      <div className="stack">
        {groups.map((g) => (
          <div key={g.id} className="stack tight">
            <span className="mod-head">{nameOf(g)} <em className="muted small">{g.min_select > 0 ? t('Required') : t('Optional')}{g.max_select > 1 ? ` · ${t('up to {n}', { n: g.max_select })}` : ''}</em></span>
            <div className="chip-pick">{options.filter((o) => o.group_id === g.id && o.is_active).map((o) => (
              <button key={o.id} className={picked.includes(o.id) ? 'on' : ''} onClick={() => toggle(g, o)}>{nameOf(o)}{o.price > 0 && <small> +{num(o.price, decimals)}</small>}</button>))}</div>
          </div>))}
        <div className="row between">
          <span className="muted">{t('Price')}: <b>{num(item.price + extra, decimals)}</b></span>
          <button className="primary" disabled={!ok} onClick={() => onConfirm(options.filter((o) => picked.includes(o.id)))}>{t('Add to sale')}</button>
        </div>
      </div>
    </Modal>
  )
}

export interface StaffMember { user_id: string; display_name: string; bookable: boolean; color: string | null }
export function StaffPicker({ staff, current, onPick, onClose }: { staff: StaffMember[]; current?: string | null; onPick: (id: string | null) => void; onClose: () => void }) {
  const { t } = useT()
  return (
    <Modal title={t('Served by')} onClose={onClose}>
      <div className="chip-pick wrap">
        {staff.map((m) => <button key={m.user_id} className={current === m.user_id ? 'on' : ''} onClick={() => onPick(m.user_id)}>{m.display_name}</button>)}
        <button className={!current ? 'on' : ''} onClick={() => onPick(null)}>{t('Nobody')}</button>
      </div>
    </Modal>
  )
}

/** Floor plan: free tables, tables with an open order (amount and minutes), and tabs without a table. */
export function TablesDialog({ branchId, tenant, currentId, currentDirty, onOpen, onCurrentChanged, onClose }: {
  branchId: string; tenant: Tenant; onOpen: (o: OpenOrder | null, table: DiningTable | null, label?: string) => void; onClose: () => void
  /** the order that is on the sale screen now, and whether it has changes that are not saved */
  currentId?: string | null; currentDirty?: boolean
  /** the order on the sale screen was moved or merged: what is on screen no longer matches it */
  onCurrentChanged?: () => void
}) {
  const { t, lang } = useT()
  const s = useSession()
  const [tables, setTables] = useState<DiningTable[]>([])
  const [orders, setOrders] = useState<OpenOrder[]>([])
  const [tab, setTab] = useState('')
  const [state, setState] = useState<'loading' | 'ready' | 'failed'>('loading')
  const [err, setErr] = useState<string | null>(null)
  // moving a table's order: first the order to move, then where it goes (a free table = move, a busy one = one bill for both)
  const [moving, setMoving] = useState(false)
  const [from, setFrom] = useState<OpenOrder | null>(null)
  const [into, setInto] = useState<OpenOrder | null>(null)
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null)
  const load = useCallback(async () => {
    setState('loading'); setErr(null)
    const [a, b] = await Promise.all([
      supabase.from('dining_tables').select('*').eq('branch_id', branchId).eq('is_active', true).order('area').order('name'),
      supabase.from('open_orders').select('*').eq('branch_id', branchId).eq('status', 'open').order('opened_at'),
    ])
    const failed = a.error ?? b.error
    // an open order that is not shown could be opened twice, so a failed load shows nothing rather than half
    if (failed) { setErr(friendly(failed.message)); setState('failed'); return }
    setTables((a.data ?? []) as DiningTable[]); setOrders((b.data ?? []) as OpenOrder[]); setState('ready')
  }, [branchId])
  useEffect(() => { void load() }, [load])
  const areas = useMemo(() => [...new Set(tables.map((x) => x.area))], [tables])
  const totalOf = (o: OpenOrder) => o.lines.reduce((a, l) => a + Math.round(Number(l.qty) * Number(l.unit_price)), 0)
  const mins = (o: OpenOrder) => Math.floor((Date.now() - new Date(o.opened_at).getTime()) / 60000)
  const nameOfOrder = (o: OpenOrder) => o.label ?? tables.find((x) => x.id === o.table_id)?.name ?? ''
  const stopMoving = () => { setMoving(false); setFrom(null); setInto(null) }
  async function act(call: () => Promise<unknown>, done: string, touched: (string | undefined)[]) {
    if (busy) return
    if (currentDirty && touched.includes(currentId ?? undefined)) { setNote({ ok: false, text: t('Save the order that is on screen first, or send it to the kitchen.') }); stopMoving(); return }
    setBusy(true); setNote(null)
    try { await call(); setNote({ ok: true, text: done }); if (touched.includes(currentId ?? undefined)) onCurrentChanged?.() }
    catch (e) { setNote({ ok: false, text: t(friendly((e as { message?: string })?.message ?? '')) }) }
    setBusy(false); stopMoving(); await load()
  }
  function pick(o: OpenOrder | null, tb: DiningTable | null) {
    if (!moving) { onOpen(o, tb); return }
    if (!from) { if (o) { setFrom(o); setNote(null) } return }
    if (o?.id === from.id) { setFrom(null); return }
    if (o) { setInto(o); return }                                    // a busy table or tab: asked first, the two bills become one
    if (tb) void act(() => rpc('move_open_order', { p_order: from.id, p_table: tb.id }), t('{a} moved to {b}.', { a: nameOfOrder(from), b: tb.name }), [from.id])
  }
  const cls = (o: OpenOrder | undefined | null) => (moving && from && o?.id === from.id ? ' picked' : moving && !from && !o ? ' off' : '')
  return (
    <Modal title={t('Tables')} onClose={onClose} wide>
      <div className="stack">
        {state === 'ready' && orders.length > 0 && (
          <div className="row between wrap">
            <span className={moving ? 'move-hint' : 'muted small'} role="status">{!moving ? '' : !from ? t('Choose the table to move.') : t('Now choose where {a} goes: a free table to move it, a busy one to put both on one bill.', { a: nameOfOrder(from) })}</span>
            <button type="button" id="tables-move" className={moving ? 'on' : 'ghost'} disabled={busy} onClick={() => (moving ? stopMoving() : (setMoving(true), setNote(null)))}>{moving ? t('Cancel') : t('Move or merge')}</button>
          </div>)}
        {note && <p className={note.ok ? 'muted' : 'error'} role={note.ok ? 'status' : 'alert'} id="tables-note">{note.text}</p>}
        {state === 'loading' && <p className="muted" role="status">{t('Loading…')}</p>}
        {state === 'failed' && <div className="stack tight"><p className="error" role="alert">{t('The tables could not be loaded.')} {err ? t(err) : ''}</p>
          <div className="row"><button type="button" onClick={() => void load()}>{t('Try again')}</button></div></div>}
        {state === 'ready' && tables.length === 0 && <p className="muted">{t('No tables yet.')} {s.can('settings.manage') ? t('Add them in Settings → Tables.') : ''}</p>}
        {areas.map((a) => (
          <div key={a} className="stack tight"><span className="fam-head">{a}</span>
            <div className="table-grid">{tables.filter((x) => x.area === a).map((tb) => {
              const o = orders.find((x) => x.table_id === tb.id)
              return (
                <button key={tb.id} data-table={tb.name} className={`dtable ${tb.shape} ${o ? 'busy' : ''}${cls(o)}`} disabled={busy} onClick={() => pick(o ?? null, tb)}>
                  <b>{tb.name}</b>
                  {o ? <><span>{fmt(totalOf(o), tenant, lang)}</span><small>{t('{n} min', { n: mins(o) })}{o.guests ? ` · ${o.guests} ${t('guests')}` : ''}</small></> : <small>{t('{n} seats', { n: tb.seats })}</small>}
                </button>)
            })}</div>
          </div>))}
        {orders.filter((o) => !o.table_id).length > 0 && (
          <div className="stack tight"><span className="fam-head">{t('Open tabs')}</span>
            <div className="table-grid">{orders.filter((o) => !o.table_id).map((o) => (
              <button key={o.id} data-tab={o.label ?? ''} className={`dtable busy${cls(o)}`} disabled={busy} onClick={() => pick(o, null)}><b>{o.label}</b><span>{fmt(totalOf(o), tenant, lang)}</span><small>{t('{n} min', { n: mins(o) })}</small></button>))}</div>
          </div>)}
        {state === 'ready' && !moving && <form className="row" onSubmit={(e) => { e.preventDefault(); if (tab.trim()) onOpen(null, null, tab.trim()) }}>
          <input id="tab-name" placeholder={t('New tab without a table, e.g. Bar 1')} value={tab} onChange={(e) => setTab(e.target.value)} />
          <button className="ghost" disabled={!tab.trim()}>{t('Open tab')}</button>
        </form>}
        {from && into && (
          <Modal title={t('Put {a} and {b} on one bill?', { a: nameOfOrder(from), b: nameOfOrder(into) })} onClose={() => setInto(null)}>
            <div className="stack">
              <p>{t('Everything on {a} goes onto the bill of {b}, and {a} becomes free. This cannot be undone, but the bill can still be split when paying.', { a: nameOfOrder(from), b: nameOfOrder(into) })}</p>
              <div className="row end">
                <button type="button" className="ghost" onClick={() => setInto(null)}>{t('Go back')}</button>
                <button type="button" id="merge-yes" className="primary" disabled={busy}
                  onClick={() => void act(() => rpc('merge_open_orders', { p_from: from.id, p_into: into.id }), t('{a} is now on the bill of {b}.', { a: nameOfOrder(from), b: nameOfOrder(into) }), [from.id, into.id])}>{t('One bill')}</button>
              </div>
            </div>
          </Modal>)}
      </div>
    </Modal>
  )
}
