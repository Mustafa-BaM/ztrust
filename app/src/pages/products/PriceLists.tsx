import { useCallback, useEffect, useState } from 'react'
import { PlanLock } from '../../components/PlanLock'
import { Modal, useApproval } from '../../components/ui'
import { useName, useT } from '../../lib/i18n'
import { num, toMinor } from '../../lib/money'
import { useSession } from '../../lib/session'
import { rpc, supabase } from '../../lib/supabase'
import type { Item } from '../../lib/types'
import { dbText, toNum, useStable } from './util'

interface PL { id: string; name: string; name_ar: string | null; discount_pct: number; is_active: boolean }

/** Wholesale, VIP or corporate prices: a % off everything, plus fixed prices for chosen items. Assign a list to a customer on their card. */
export function PriceLists({ items, onClose }: { items: Item[]; onClose: () => void }) {
  const { t } = useT()
  const nameOf = useName()
  const s = useSession()
  const tn = s.tenant!
  const d = tn.currency_decimals
  const approval = useApproval()
  const [lists, setLists] = useState<PL[]>([])
  const [state, setState] = useState<'loading' | 'ok' | 'failed'>('loading')
  const [listErr, setListErr] = useState<string | null>(null)
  const [edit, setEdit] = useState<null | { id?: string; name: string; name_ar: string; pct: string; active: boolean; prices: Record<string, string> }>(null)
  const [formErr, setFormErr] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [q, setQ] = useState('')
  const close = useStable(onClose)
  const load = useCallback(async () => {
    const { data, error } = await supabase.from('price_lists').select('*').eq('tenant_id', tn.id).order('name')
    if (error) { setListErr(dbText(error)); setState('failed'); return }
    setLists((data ?? []) as PL[]); setListErr(null); setState('ok')
  }, [tn.id])
  useEffect(() => { void load() }, [load])
  async function open(l?: PL) {
    if (busy) return
    setFormErr(null); setListErr(null); approval.setError(null); setQ('')
    if (!l) return setEdit({ name: '', name_ar: '', pct: '0', active: true, prices: {} })
    // saving replaces every price of the list, so all of them must be on hand first: read to the last page, and do not open on a failed read
    setBusy(true)
    const prices: Record<string, string> = {}
    for (let from = 0; ; from += 1000) {
      const { data, error } = await supabase.from('price_list_items').select('item_id, price').eq('list_id', l.id).order('item_id').range(from, from + 999)
      if (error) { setBusy(false); return setListErr(dbText(error)) }
      for (const x of data as { item_id: string; price: number }[]) prices[x.item_id] = num(x.price, d)
      if (data.length < 1000) break
    }
    setBusy(false)
    setEdit({ id: l.id, name: l.name, name_ar: l.name_ar ?? '', pct: String(l.discount_pct), active: l.is_active, prices })
  }
  async function save() {
    if (!edit || busy) return
    setFormErr(null)
    const pct = edit.pct.trim() === '' ? 0 : toNum(edit.pct)
    if (!(pct >= 0 && pct <= 100)) return setFormErr(t('Enter a percentage from 0 to 100'))
    const rows = Object.entries(edit.prices).filter(([, v]) => v.trim() !== '').map(([item_id, v]) => ({ item_id, price: toMinor(v, d) }))
    const bad = rows.find((x) => !Number.isFinite(x.price) || x.price < 0)
    if (bad) return setFormErr(t('The list price of “{name}” is not a valid amount', { name: nameOf(items.find((i) => i.id === bad.item_id)) }))
    setBusy(true)
    const r = await approval.run(() => rpc('save_price_list', { p: { id: edit.id ?? null, tenant_id: tn.id, name: edit.name, name_ar: edit.name_ar, discount_pct: pct, is_active: edit.active, items: rows } }))
    setBusy(false)
    if (r) { setEdit(null); await load() }
  }
  const sellable = items.filter((i) => ['standard', 'recipe', 'service'].includes(i.item_type ?? 'standard') && !i.is_template)
  const pctNow = edit ? toNum(edit.pct) : 0
  return (
    <Modal title={t('Price lists')} onClose={close} wide>
      {!edit ? (
        <div className="stack">
          <div className="row end">{s.needsPlan('perm', 'pricing.lists') ? <PlanLock want="price_lists" label="New price list" /> : <button className="primary" disabled={busy} onClick={() => void open()}>{t('New price list')}</button>}</div>
          {listErr && <p className="error">{t(listErr)}{state === 'failed' && <> <button className="ghost small" onClick={() => { setState('loading'); void load() }}>{t('Try again')}</button></>}</p>}
          {state === 'loading' && <p className="muted small">{t('Loading…')}</p>}
          {state === 'ok' && (lists.length === 0 ? <p className="muted">{t('No price lists yet. Create one for wholesale, VIP or corporate customers.')}</p> : (
            <ul className="mod-list">{lists.map((l) => <li key={l.id}><div><b>{nameOf(l)}</b><p className="muted small">{Number(l.discount_pct) > 0 ? t('{p}% off other items', { p: Number(l.discount_pct) }) : t('Catalogue price for other items')}{l.is_active ? '' : ` · ${t('Inactive')}`}</p></div>
              <button className="ghost small" disabled={busy} onClick={() => void open(l)}>{t('Edit')}</button></li>)}</ul>))}
        </div>
      ) : (
        <form className="stack" onSubmit={(e) => { e.preventDefault(); void save() }}>
          <div className="grid2">
            <label className="field"><span>{t('Name')}</span><input id="pl-name" value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} placeholder={t('e.g. Wholesale')} /></label>
            <label className="field"><span>{t('Name (Arabic)')}</span><input id="pl-name-ar" dir="rtl" value={edit.name_ar} onChange={(e) => setEdit({ ...edit, name_ar: e.target.value })} /></label>
            <label className="field"><span>{t('% off items without their own price')}</span><input id="pl-pct" inputMode="decimal" value={edit.pct} onChange={(e) => setEdit({ ...edit, pct: e.target.value })} /></label>
            <label className="check"><input id="pl-active" type="checkbox" checked={edit.active} onChange={(e) => setEdit({ ...edit, active: e.target.checked })} />{t('Active')}</label>
          </div>
          <input id="pl-q" className="search" placeholder={t('Search name or barcode')} value={q} onChange={(e) => setQ(e.target.value)} />
          <div className="table-wrap tall"><table className="list compact">
            <thead><tr><th>{t('Item')}</th><th className="num">{t('Catalogue price')}</th><th className="num">{t('List price')}</th></tr></thead>
            <tbody>{sellable.filter((i) => !q || [i.name, i.name_ar, i.barcode].some((x) => x?.toLowerCase().includes(q.toLowerCase()))).slice(0, 300).map((i) => (
              <tr key={i.id}><td>{nameOf(i)}</td><td className="num">{num(i.price, d)}</td>
                <td className="num"><input className="qty-in" aria-label={t('List price')} inputMode="decimal" placeholder={pctNow > 0 && pctNow <= 100 ? num(Math.round((i.price * (100 - pctNow)) / 100), d) : ''}
                  value={edit.prices[i.id] ?? ''} onChange={(e) => setEdit({ ...edit, prices: { ...edit.prices, [i.id]: e.target.value } })} /></td></tr>))}</tbody>
          </table></div>
          <p className="muted small">{t('Leave a list price empty to use the catalogue price, less the percentage above. To stop using a list, untick Active.')}</p>
          {formErr && <p className="error">{formErr}</p>}
          {approval.error && <p className="error">{approval.error}</p>}
          <div className="row end"><button type="button" className="ghost" onClick={() => setEdit(null)}>{t('Back')}</button><button className="primary" disabled={busy || !edit.name.trim()}>{t('Save')}</button></div>
        </form>)}
      {approval.dialog}
    </Modal>
  )
}
