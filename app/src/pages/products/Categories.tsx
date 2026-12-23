import { ArrowDown, ArrowUp, Pencil, Trash2 } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import { useConfirm } from '../../components/Confirm'
import { QuickAdd } from '../../components/QuickAdd'
import { Empty, Modal } from '../../components/ui'
import { useName, useT } from '../../lib/i18n'
import { useSession } from '../../lib/session'
import { supabase } from '../../lib/supabase'
import type { Category } from '../../lib/types'
import { dbText, useStable } from './util'

/** The categories items are grouped under: their names in both languages, their order, and how many items each one holds. */
export function Categories({ onChanged }: { onChanged: () => void }) {
  const { t } = useT()
  const nameOf = useName()
  const s = useSession()
  const tn = s.tenant!
  const confirm = useConfirm()
  const [rows, setRows] = useState<Category[]>([])
  const [counts, setCounts] = useState<Record<string, number>>({})
  const [state, setState] = useState<'loading' | 'ok' | 'failed'>('loading')
  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [edit, setEdit] = useState<{ id: string; name: string; name_ar: string } | null>(null)
  const [editErr, setEditErr] = useState<string | null>(null)
  const changed = useStable(onChanged)
  const closeEdit = useStable(() => setEdit(null))

  const load = useCallback(async () => {
    const c = await supabase.from('categories').select('*').eq('tenant_id', tn.id).order('sort').order('name')
    if (c.error) { setErr(dbText(c.error)); setState('failed'); return }
    // items arrive 1000 at a time: read to the last page so the counts are whole
    const n: Record<string, number> = {}
    for (let from = 0; ; from += 1000) {
      const p = await supabase.from('items').select('category_id').eq('tenant_id', tn.id).not('category_id', 'is', null).order('id').range(from, from + 999)
      if (p.error) { setErr(dbText(p.error)); setState('failed'); return }
      for (const r of p.data as { category_id: string }[]) n[r.category_id] = (n[r.category_id] ?? 0) + 1
      if (p.data.length < 1000) break
    }
    setRows(c.data as Category[]); setCounts(n); setErr(null); setState('ok')
  }, [tn.id])
  useEffect(() => { void load() }, [load])

  async function move(i: number, by: -1 | 1) {
    const j = i + by
    if (busy || j < 0 || j >= rows.length) return
    const next = [...rows]; [next[i], next[j]] = [next[j], next[i]]
    // every row takes its place in the list as its number: older rows may all hold 0, where swapping two numbers changes nothing
    const numbered = next.map((c, k) => ({ ...c, sort: k }))
    const was = new Map(rows.map((c) => [c.id, c.sort]))
    setBusy(true); setErr(null); setRows(numbered)
    const res = await Promise.all(numbered.filter((c) => was.get(c.id) !== c.sort).map((c) => supabase.from('categories').update({ sort: c.sort }).eq('id', c.id).select('id')))
    setBusy(false)
    const bad = res.find((r) => r.error || !r.data?.length)
    // part of the new order may be stored: show what the database holds now
    if (bad) { await load(); setErr(bad.error ? dbText(bad.error) : 'Not allowed') }
    changed()
  }

  async function rename(e: React.FormEvent) {
    e.preventDefault()
    if (!edit || busy) return
    const name = edit.name.trim()
    if (!name) return setEditErr('Fill in the required fields')
    setBusy(true); setEditErr(null)
    const r = await supabase.from('categories').update({ name, name_ar: edit.name_ar.trim() || null }).eq('id', edit.id).select().single()
    setBusy(false)
    if (r.error) return setEditErr(dbText(r.error))
    setRows((cur) => cur.map((c) => (c.id === edit.id ? (r.data as Category) : c))); setEdit(null); changed()
  }

  async function remove(c: Category) {
    if (busy) return
    setErr(null); setBusy(true)
    // counted now and by the database: the list on screen misses items added since it was read
    const [it, pr, pc] = await Promise.all([
      supabase.from('items').select('id', { count: 'exact', head: true }).eq('category_id', c.id),
      supabase.from('promotions').select('id', { count: 'exact', head: true }).contains('category_ids', [c.id]),
      supabase.from('punch_programs').select('id', { count: 'exact', head: true }).contains('category_ids', [c.id]),
    ])
    setBusy(false)
    const bad = it.error ?? pr.error ?? pc.error
    if (bad) return setErr(dbText(bad))
    const n = it.count ?? 0, used = (pr.count ?? 0) + (pc.count ?? 0)
    const yes = await confirm({
      title: t('Delete the category “{name}”?', { name: nameOf(c) }), danger: true, confirmLabel: t('Delete'),
      body: <>
        <p>{n === 0 ? t('No item is in this category.') : n === 1 ? t('1 item will be left without a category. The item itself is not deleted.') : t('{n} items will be left without a category. The items themselves are not deleted.', { n })}</p>
        {used > 0 && <p>{t('Promotions and punch cards limited to this category will no longer cover its items.')}</p>}
      </>,
    })
    if (!yes) return
    setBusy(true)
    const r = await supabase.from('categories').delete().eq('id', c.id).select('id')
    setBusy(false)
    if (r.error || !r.data?.length) return setErr(r.error ? dbText(r.error) : 'Not allowed')
    setRows((cur) => cur.filter((x) => x.id !== c.id)); changed()
  }

  const nextSort = rows.reduce((a, c) => Math.max(a, c.sort), -1) + 1
  const other = (c: Category) => (c.name_ar && c.name_ar !== c.name ? (nameOf(c) === c.name ? c.name_ar : c.name) : '')
  const countText = (n: number) => (n === 0 ? t('No items') : n === 1 ? t('1 item') : t('{n} items', { n }))
  return (
    <section className="panel" id="categories">
      <header><h2>{t('Categories')}</h2>
        <QuickAdd<Category> kind="category" label preset={{ sort: nextSort }} onCreated={(c) => { setRows((cur) => [...cur, c]); changed() }} /></header>
      <p className="muted small">{t('Categories group the items on the till and in reports. They are shown in this order.')}</p>
      {err && <p className="error">{t(err)}{state === 'failed' && <> <button className="ghost small" onClick={() => { setState('loading'); void load() }}>{t('Try again')}</button></>}</p>}
      {state === 'loading' && <p className="muted small">{t('Loading…')}</p>}
      {state === 'ok' && (rows.length === 0 ? <Empty title={t('No categories yet')} hint={t('Add the first one, for example Drinks or Bakery.')} /> : (
        <ul className="mod-list">{rows.map((c, i) => (
          <li key={c.id}>
            <div><b>{nameOf(c)}</b><p className="muted small">{other(c) && <><bdi>{other(c)}</bdi> · </>}{countText(counts[c.id] ?? 0)}</p></div>
            <div className="row">
              <button className="icon" aria-label={t('Move up')} title={t('Move up')} disabled={busy || i === 0} onClick={() => void move(i, -1)}><ArrowUp size={16} aria-hidden="true" /></button>
              <button className="icon" aria-label={t('Move down')} title={t('Move down')} disabled={busy || i === rows.length - 1} onClick={() => void move(i, 1)}><ArrowDown size={16} aria-hidden="true" /></button>
              <button className="ghost small" disabled={busy} onClick={() => { setEditErr(null); setEdit({ id: c.id, name: c.name, name_ar: c.name_ar ?? '' }) }}><Pencil size={14} aria-hidden="true" />{t('Rename')}</button>
              <button className="ghost small danger" aria-label={t('Delete')} title={t('Delete')} disabled={busy} onClick={() => void remove(c)}><Trash2 size={14} aria-hidden="true" /></button>
            </div>
          </li>))}</ul>))}
      {edit && (
        <Modal title={t('Rename category')} onClose={closeEdit}>
          <form className="stack" onSubmit={rename}>
            <label className="field"><span>{t('Name (English)')}</span><input id="cat-name" autoFocus required value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} /></label>
            <label className="field"><span>{t('Name (Arabic)')}</span><input id="cat-name-ar" dir="rtl" value={edit.name_ar} onChange={(e) => setEdit({ ...edit, name_ar: e.target.value })} /></label>
            {editErr && <p className="error">{t(editErr)}</p>}
            <div className="row end"><button type="button" className="ghost" onClick={closeEdit}>{t('Cancel')}</button><button className="primary" disabled={busy}>{t('Save')}</button></div>
          </form>
        </Modal>)}
      {confirm.element}
    </section>
  )
}
