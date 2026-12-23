import { Plus } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import { Modal } from '../../components/ui'
import { useT } from '../../lib/i18n'
import { useSession } from '../../lib/session'
import { supabase } from '../../lib/supabase'
import { dbText, usePending, useStable } from './util'

interface Brand { id: string; name: string; name_ar: string | null; is_active: boolean }

/** Brands for multi-brand / cloud kitchens: each item belongs to a brand; reports split sales by brand. */
export function Brands({ onClose }: { onClose: () => void }) {
  const { t } = useT()
  const s = useSession()
  const tn = s.tenant!
  const [rows, setRows] = useState<Brand[]>([])
  const [state, setState] = useState<'loading' | 'ok' | 'failed'>('loading')
  const [f, setF] = useState({ name: '', name_ar: '' })
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [listErr, setListErr] = useState<string | null>(null)
  const { track, settle } = usePending()
  const close = useStable(async () => { if (await settle()) onClose() })
  const load = useCallback(async () => {
    const { data, error } = await supabase.from('brands').select('*').eq('tenant_id', tn.id).order('name')
    if (error) { setListErr(dbText(error)); setState('failed'); return }
    setRows((data ?? []) as Brand[]); setListErr(null); setState('ok')
  }, [tn.id])
  useEffect(() => { void load() }, [load])

  const change = (id: string, patch: Partial<Brand>) => track((async () => {
    setListErr(null)
    const r = await supabase.from('brands').update(patch).eq('id', id).select().single()
    if (r.error) { setListErr(dbText(r.error)); return false }
    setRows((cur) => cur.map((x) => (x.id === id ? (r.data as Brand) : x)))
    return true
  })())
  // typed in place: an unchanged name saves nothing, an emptied English name or a refused one gives way to the old name
  const rename = (b: Brand, col: 'name' | 'name_ar') => (e: React.FocusEvent<HTMLInputElement>) => {
    const el = e.currentTarget, v = el.value.trim(), old = b[col] ?? ''
    if (v === old || (col === 'name' && !v)) { el.value = old; return }
    el.value = v
    void change(b.id, { [col]: v || null }).then((ok) => { if (!ok) el.value = old })
  }
  async function toggle(b: Brand, on: boolean) {
    setRows((cur) => cur.map((x) => (x.id === b.id ? { ...x, is_active: on } : x)))
    if (!(await change(b.id, { is_active: on }))) setRows((cur) => cur.map((x) => (x.id === b.id ? { ...x, is_active: !on } : x)))
  }
  async function add(e: React.FormEvent) {
    e.preventDefault()
    const name = f.name.trim()
    if (busy || !name) return
    setBusy(true); setErr(null)
    const r = await supabase.from('brands').insert({ tenant_id: tn.id, name, name_ar: f.name_ar.trim() || null }).select().single()
    setBusy(false)
    if (r.error) return setErr(dbText(r.error))
    setRows((cur) => [...cur, r.data as Brand]); setF({ name: '', name_ar: '' })
  }
  return (
    <Modal title={t('Brands')} onClose={close}>
      <div className="stack">
        <p className="muted small">{t('Run several brands from one kitchen: choose the brand on each item; reports show sales per brand.')}</p>
        {state === 'loading' && <p className="muted small">{t('Loading…')}</p>}
        {state === 'ok' && rows.length > 0 && <>
          <ul className="mod-list">{rows.map((b) => <li key={b.id}>
            <div className="row wrap">
              <input aria-label={t('Name')} defaultValue={b.name} onBlur={rename(b, 'name')} />
              <input aria-label={t('Name (Arabic)')} dir="rtl" defaultValue={b.name_ar ?? ''} placeholder={t('Name (Arabic)')} onBlur={rename(b, 'name_ar')} />
            </div>
            <label className="check"><input type="checkbox" checked={b.is_active} onChange={(e) => void toggle(b, e.target.checked)} />{t('Active')}</label></li>)}</ul>
          <p className="muted small">{t('To rename a brand, type over its name. A brand that is switched off is no longer offered on items.')}</p></>}
        {listErr && <p className="error">{t(listErr)}{state === 'failed' && <> <button className="ghost small" onClick={() => { setState('loading'); void load() }}>{t('Try again')}</button></>}</p>}
        <form className="row wrap" onSubmit={add}>
          <input id="brand-name" aria-label={t('Name')} placeholder={t('Brand name')} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
          <input id="brand-name-ar" aria-label={t('Name (Arabic)')} dir="rtl" placeholder={t('Name (Arabic)')} value={f.name_ar} onChange={(e) => setF({ ...f, name_ar: e.target.value })} />
          <button className="primary" disabled={busy || !f.name.trim()}><Plus size={14} />{t('Add brand')}</button></form>
        {err && <p className="error">{t(err)}</p>}
      </div>
    </Modal>
  )
}
