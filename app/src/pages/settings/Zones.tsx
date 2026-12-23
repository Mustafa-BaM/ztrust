import { Pencil, Plus, Trash2 } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import { useConfirm } from '../../components/Confirm'
import { Modal } from '../../components/ui'
import { useName, useT } from '../../lib/i18n'
import { num, toMinor } from '../../lib/money'
import { useSession } from '../../lib/session'
import { supabase } from '../../lib/supabase'
import { Msg, badNote, failNote, okNote, refused, type Note } from './shared'

interface Zone { id: string; name: string; name_ar: string | null; fee: number; min_order: number; eta_min: number | null; branch_id: string | null; is_active: boolean }
interface Checklist { id: string; name: string; name_ar: string | null; items: string[]; is_active: boolean }
type Translate = (s: string, vars?: Record<string, string | number>) => string

/** Fee, minimum order and minutes as the database takes them, or the message that says what is wrong. */
function zoneValues(t: Translate, d: number, z: { name: string; fee: string; min: string; eta: string }): { fee: number; min_order: number; eta_min: number | null } | string {
  if (!z.name.trim()) return t('Enter the name of the area.')
  const fee = toMinor(z.fee.trim() || '0', d), min = toMinor(z.min.trim() || '0', d)
  if (!Number.isFinite(fee) || fee < 0 || !Number.isFinite(min) || min < 0) return t('Enter a valid amount')
  const eta = z.eta.trim() === '' ? null : Number(z.eta.trim())
  if (eta != null && (!Number.isInteger(eta) || eta < 0 || eta > 1440)) return t('Enter the minutes as a whole number.')
  return { fee, min_order: min, eta_min: eta }
}
const taskLines = (text: string) => text.split('\n').map((x) => x.trim()).filter(Boolean)

/** Delivery zones: a fee and a minimum order per area, optionally per branch. Store checklists: opening, closing, custom. */
export function ZonesAndChecklists() {
  const { t } = useT()
  const nameOf = useName()
  const s = useSession()
  const tn = s.tenant!
  const d = tn.currency_decimals
  const confirm = useConfirm()
  const [zones, setZones] = useState<Zone[]>([])
  const [lists, setLists] = useState<Checklist[]>([])
  const [z, setZ] = useState({ name: '', fee: '', min: '', eta: '', branch_id: '' })
  const [c, setC] = useState({ name: '', items: '' })
  const [zoneNote, setZoneNote] = useState<Note | null>(null)
  const [listNote, setListNote] = useState<Note | null>(null)
  const [busy, setBusy] = useState(false)
  const [editZone, setEditZone] = useState<Zone | null>(null)
  const [editList, setEditList] = useState<Checklist | null>(null)
  const load = useCallback(async () => {
    const [a, b] = await Promise.all([supabase.from('delivery_zones').select('*').eq('tenant_id', tn.id).order('name'), supabase.from('checklists').select('*').eq('tenant_id', tn.id).order('name')])
    if (a.error) setZoneNote(failNote(t, a.error)); else setZones((a.data ?? []) as Zone[])
    if (b.error) setListNote(failNote(t, b.error)); else setLists((b.data ?? []) as Checklist[])
  }, [tn.id, t])
  useEffect(() => { void load() }, [load])

  async function addZone(e: React.FormEvent) {
    e.preventDefault()
    if (busy) return
    const v = zoneValues(t, d, z)
    if (typeof v === 'string') { setZoneNote(badNote(v)); return }
    setBusy(true); setZoneNote(null)
    const r = await supabase.from('delivery_zones').insert({ tenant_id: tn.id, name: z.name.trim(), ...v, branch_id: z.branch_id || null })
    setBusy(false)
    if (r.error) { setZoneNote(failNote(t, r.error)); return }
    setZ({ name: '', fee: '', min: '', eta: '', branch_id: '' }); await load()
  }
  async function addList(e: React.FormEvent) {
    e.preventDefault()
    const items = taskLines(c.items)
    if (busy || !c.name.trim() || !items.length) return
    setBusy(true); setListNote(null)
    const r = await supabase.from('checklists').insert({ tenant_id: tn.id, name: c.name.trim(), items })
    setBusy(false)
    if (r.error) { setListNote(failNote(t, r.error)); return }
    setC({ name: '', items: '' }); await load()
  }
  async function toggle(table: 'delivery_zones' | 'checklists', id: string, on: boolean) {
    const say = table === 'delivery_zones' ? setZoneNote : setListNote
    say(null)
    const r = await supabase.from(table).update({ is_active: on }).eq('id', id).select('id')
    const bad = refused(r)
    if (bad) say(failNote(t, bad))
    await load()
  }
  async function removeZone(x: Zone) {
    if (!(await confirm({ title: t('Delete the zone {name}?', { name: nameOf(x) }), danger: true, confirmLabel: t('Yes, delete'),
      body: t('New delivery orders can no longer choose it. A zone that already has deliveries cannot be deleted, only switched off.') }))) return
    setZoneNote(null)
    const r = await supabase.from('delivery_zones').delete().eq('id', x.id).select('id')
    const bad = refused(r)
    setZoneNote(bad ? failNote(t, bad, { inUse: t('This zone already has deliveries, so it cannot be deleted. Switch it off instead.') }) : okNote(t('Zone deleted')))
    await load()
  }
  async function removeList(x: Checklist) {
    if (!(await confirm({ title: t('Delete the checklist {name}?', { name: nameOf(x) }), danger: true, confirmLabel: t('Yes, delete'),
      body: t('The record of who ticked its tasks, and when, is deleted with it. To keep that record, switch the checklist off instead.') }))) return
    setListNote(null)
    const r = await supabase.from('checklists').delete().eq('id', x.id).select('id')
    const bad = refused(r)
    setListNote(bad ? failNote(t, bad) : okNote(t('Checklist deleted')))
    await load()
  }
  const branchName = (id: string | null) => { const b = s.branches.find((x) => x.id === id); return b ? nameOf(b) : '' }

  return (
    <div className="grid2">
      {s.has('own_delivery') && <section className="card stack">
        <h2>{t('Delivery zones')}</h2>
        <ul className="mod-list">{zones.map((x) => <li key={x.id}><div><b>{nameOf(x)}</b><p className="muted small">{t('fee')} {num(x.fee, d)} · {t('min.')} {num(x.min_order, d)}{x.eta_min ? ` · ${x.eta_min} ${t('min')}` : ''}{x.branch_id ? ` · ${branchName(x.branch_id)}` : ''}</p></div>
          <div className="row nowrap">
            <label className="check"><input type="checkbox" checked={x.is_active} onChange={(e) => void toggle('delivery_zones', x.id, e.target.checked)} />{t('Active')}</label>
            <button type="button" id={`zone-edit-${x.id}`} className="ghost small" aria-label={t('Edit')} onClick={() => { setZoneNote(null); setEditZone(x) }}><Pencil size={14} /></button>
            <button type="button" id={`zone-del-${x.id}`} className="ghost small danger" aria-label={t('Delete')} onClick={() => void removeZone(x)}><Trash2 size={14} /></button>
          </div></li>)}</ul>
        <form className="row wrap" onSubmit={addZone}>
          <input id="zone-name" aria-label={t('Area')} placeholder={t('e.g. Salmiya')} value={z.name} onChange={(e) => setZ({ ...z, name: e.target.value })} />
          <input id="zone-fee" className="qty-in" aria-label={t('Delivery fee')} placeholder={t('Fee')} inputMode="decimal" value={z.fee} onChange={(e) => setZ({ ...z, fee: e.target.value })} />
          <input id="zone-min" className="qty-in" aria-label={t('Minimum order')} placeholder={t('Min. order')} inputMode="decimal" value={z.min} onChange={(e) => setZ({ ...z, min: e.target.value })} />
          <input id="zone-eta" className="qty-in" aria-label={t('Minutes')} placeholder={t('Minutes')} inputMode="numeric" value={z.eta} onChange={(e) => setZ({ ...z, eta: e.target.value })} />
          {s.branches.length > 1 && <select id="zone-branch" aria-label={t('Branch')} value={z.branch_id} onChange={(e) => setZ({ ...z, branch_id: e.target.value })}><option value="">{t('All branches')}</option>{s.branches.map((b) => <option key={b.id} value={b.id}>{nameOf(b)}</option>)}</select>}
          <button className="primary" disabled={!z.name.trim() || busy}><Plus size={14} />{t('Add zone')}</button></form>
        <Msg note={zoneNote} />
      </section>}
      <section className="card stack">
        <h2>{t('Store checklists')}</h2>
        <p className="muted small">{t('Opening and closing tasks staff tick on the Shift screen every day, with who and when.')}</p>
        <ul className="mod-list">{lists.map((x) => <li key={x.id}><div><b>{nameOf(x)}</b><p className="muted small">{x.items.join(' · ')}</p></div>
          <div className="row nowrap">
            <label className="check"><input type="checkbox" checked={x.is_active} onChange={(e) => void toggle('checklists', x.id, e.target.checked)} />{t('Active')}</label>
            <button type="button" id={`ck-edit-${x.id}`} className="ghost small" aria-label={t('Edit')} onClick={() => { setListNote(null); setEditList(x) }}><Pencil size={14} /></button>
            <button type="button" id={`ck-del-${x.id}`} className="ghost small danger" aria-label={t('Delete')} onClick={() => void removeList(x)}><Trash2 size={14} /></button>
          </div></li>)}</ul>
        <form className="stack" onSubmit={addList}>
          <input id="ck-name" aria-label={t('Name')} placeholder={t('e.g. Opening checklist')} value={c.name} onChange={(e) => setC({ ...c, name: e.target.value })} />
          <textarea id="ck-items" rows={4} aria-label={t('One task per line')} placeholder={t('One task per line')} value={c.items} onChange={(e) => setC({ ...c, items: e.target.value })} />
          <button className="primary" disabled={!c.name.trim() || !c.items.trim() || busy}><Plus size={14} />{t('Add checklist')}</button></form>
        <Msg note={listNote} />
      </section>
      {editZone && <ZoneDialog zone={editZone} decimals={d} onClose={() => setEditZone(null)} onSaved={async () => { setEditZone(null); setZoneNote(okNote(t('Saved'))); await load() }} />}
      {editList && <ChecklistDialog list={editList} onClose={() => setEditList(null)} onSaved={async () => { setEditList(null); setListNote(okNote(t('Saved'))); await load() }} />}
      {confirm.element}
    </div>
  )
}

function ZoneDialog({ zone, decimals, onClose, onSaved }: { zone: Zone; decimals: number; onClose: () => void; onSaved: () => void }) {
  const { t } = useT()
  const nameOf = useName()
  const s = useSession()
  const [f, setF] = useState({ name: zone.name, name_ar: zone.name_ar ?? '', fee: num(zone.fee, decimals), min: num(zone.min_order, decimals),
    eta: zone.eta_min == null ? '' : String(zone.eta_min), branch_id: zone.branch_id ?? '' })
  const [note, setNote] = useState<Note | null>(null)
  const [busy, setBusy] = useState(false)
  // a zone tied to a branch that was switched off keeps it until someone picks another
  const gone = f.branch_id !== '' && !s.branches.some((b) => b.id === f.branch_id)
  async function save(e: React.FormEvent) {
    e.preventDefault()
    if (busy) return
    const v = zoneValues(t, decimals, f)
    if (typeof v === 'string') { setNote(badNote(v)); return }
    setBusy(true); setNote(null)
    const r = await supabase.from('delivery_zones').update({ name: f.name.trim(), name_ar: f.name_ar.trim() || null, ...v, branch_id: f.branch_id || null }).eq('id', zone.id).select('id')
    const bad = refused(r)
    if (bad) { setBusy(false); setNote(failNote(t, bad)); return }
    onSaved()
  }
  return (
    <Modal title={t('Edit delivery zone')} onClose={onClose}>
      <form className="stack" onSubmit={save}>
        <div className="grid2">
          <label className="field"><span>{t('Area')}</span><input id="ze-name" required value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></label>
          <label className="field"><span>{t('Arabic name')}</span><input id="ze-name-ar" dir="rtl" value={f.name_ar} onChange={(e) => setF({ ...f, name_ar: e.target.value })} /></label>
          <label className="field"><span>{t('Delivery fee')} ({s.tenant!.currency})</span><input id="ze-fee" inputMode="decimal" value={f.fee} onChange={(e) => setF({ ...f, fee: e.target.value })} /></label>
          <label className="field"><span>{t('Minimum order')} ({s.tenant!.currency})</span><input id="ze-min" inputMode="decimal" value={f.min} onChange={(e) => setF({ ...f, min: e.target.value })} /></label>
          <label className="field"><span>{t('Minutes')}</span><input id="ze-eta" inputMode="numeric" value={f.eta} onChange={(e) => setF({ ...f, eta: e.target.value })} /></label>
          {(s.branches.length > 1 || f.branch_id !== '') && <label className="field"><span>{t('Branch')}</span>
            <select id="ze-branch" value={f.branch_id} onChange={(e) => setF({ ...f, branch_id: e.target.value })}>
              <option value="">{t('All branches')}</option>{gone && <option value={f.branch_id}>{t('Inactive')}</option>}{s.branches.map((b) => <option key={b.id} value={b.id}>{nameOf(b)}</option>)}</select></label>}
        </div>
        <Msg note={note} />
        <div className="row end"><button type="button" className="ghost" onClick={onClose}>{t('Cancel')}</button><button id="ze-save" className="primary" disabled={busy}>{t('Save')}</button></div>
      </form>
    </Modal>
  )
}

function ChecklistDialog({ list, onClose, onSaved }: { list: Checklist; onClose: () => void; onSaved: () => void }) {
  const { t } = useT()
  const [f, setF] = useState({ name: list.name, name_ar: list.name_ar ?? '', items: list.items.join('\n') })
  const [note, setNote] = useState<Note | null>(null)
  const [busy, setBusy] = useState(false)
  async function save(e: React.FormEvent) {
    e.preventDefault()
    if (busy) return
    const items = taskLines(f.items)
    if (!f.name.trim()) { setNote(badNote(t('Enter the name of the checklist.'))); return }
    if (!items.length) { setNote(badNote(t('Write at least one task.'))); return }
    setBusy(true); setNote(null)
    const r = await supabase.from('checklists').update({ name: f.name.trim(), name_ar: f.name_ar.trim() || null, items }).eq('id', list.id).select('id')
    const bad = refused(r)
    if (bad) { setBusy(false); setNote(failNote(t, bad)); return }
    onSaved()
  }
  return (
    <Modal title={t('Edit checklist')} onClose={onClose}>
      <form className="stack" onSubmit={save}>
        <label className="field"><span>{t('Name')}</span><input id="cke-name" required value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></label>
        <label className="field"><span>{t('Arabic name')}</span><input id="cke-name-ar" dir="rtl" value={f.name_ar} onChange={(e) => setF({ ...f, name_ar: e.target.value })} /></label>
        <label className="field"><span>{t('One task per line')}</span><textarea id="cke-items" rows={6} value={f.items} onChange={(e) => setF({ ...f, items: e.target.value })} /></label>
        <p className="muted small">{t('Ticks are saved by the position of a task. If you reorder or remove tasks, today’s ticks may land on another task.')}</p>
        <Msg note={note} />
        <div className="row end"><button type="button" className="ghost" onClick={onClose}>{t('Cancel')}</button><button id="cke-save" className="primary" disabled={busy}>{t('Save')}</button></div>
      </form>
    </Modal>
  )
}
