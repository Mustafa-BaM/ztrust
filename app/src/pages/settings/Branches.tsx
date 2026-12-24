import { Pencil, Plus } from 'lucide-react'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { useConfirm } from '../../components/Confirm'
import { PlanLock } from '../../components/PlanLock'
import { Empty, Modal } from '../../components/ui'
import { useName, useT } from '../../lib/i18n'
import { num, toMinor } from '../../lib/money'
import { useSession } from '../../lib/session'
import { supabase } from '../../lib/supabase'
import { Msg, badNote, failNote, okNote, refused, type Note } from './shared'

interface BranchRow { id: string; code: string; name: string; name_ar: string | null; address: string | null; timezone: string; is_active: boolean; monthly_target: number | null }

/** Every zone the browser knows, plus the ones already saved (a saved zone must stay selectable or the form would change it). */
function zoneList(...keep: (string | null | undefined)[]): string[] {
  let list: string[] = []
  try { list = Intl.supportedValuesOf('timeZone') } catch { /* older browser: only the saved zones */ }
  for (const z of ['UTC', ...keep]) if (z && !list.includes(z)) list = [z, ...list]
  return list
}

/** Branches of the business: add, edit, and switch one off without losing its records. */
export default function Branches() {
  const { t } = useT()
  const nameOf = useName()
  const s = useSession()
  const tn = s.tenant!
  const confirm = useConfirm()
  const [rows, setRows] = useState<BranchRow[]>([])
  const [loaded, setLoaded] = useState(false)
  const [note, setNote] = useState<Note | null>(null)
  const [form, setForm] = useState<BranchRow | 'new' | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  // someone limited to certain branches would not see a branch they add
  const limited = s.role !== 'owner' && s.member?.branch_ids != null

  const load = useCallback(async () => {
    const { data, error } = await supabase.from('branches').select('id, code, name, name_ar, address, timezone, is_active, monthly_target').eq('tenant_id', tn.id).order('code')
    if (error) setNote(failNote(t, error)); else setRows((data ?? []) as BranchRow[])
    setLoaded(true)
  }, [tn.id, t])
  useEffect(() => { void load() }, [load])

  const active = rows.filter((b) => b.is_active).length

  async function toggle(b: BranchRow) {
    if (busy) return
    setNote(null)
    if (b.is_active) {
      if (active <= 1) { setNote(badNote(t('You need at least one active branch.'))); return }
      const open = await supabase.from('shifts').select('id', { count: 'exact', head: true }).eq('branch_id', b.id).is('closed_at', null)
      if (open.error) { setNote(failNote(t, open.error)); return }
      if ((open.count ?? 0) > 0) { setNote(badNote(t('This branch has an open shift. Close the shift first.'))); return }
      if (!(await confirm({ title: t('Deactivate {name}?', { name: nameOf(b) }), danger: true, confirmLabel: t('Deactivate'),
        body: t('Nobody can sell from this branch while it is off. Its sales, stock and records are kept, and you can activate it again.') }))) return
    } else if (!(await confirm({ title: t('Activate {name} again?', { name: nameOf(b) }), confirmLabel: t('Activate'),
      body: t('It will count towards the branches in your package.') }))) return
    setBusy(b.id)
    const r = await supabase.from('branches').update({ is_active: !b.is_active }).eq('id', b.id).eq('tenant_id', tn.id).select('id')
    const bad = refused(r)
    setBusy(null)
    if (bad) { setNote(failNote(t, bad)); return }
    setNote(okNote(b.is_active ? t('{name} is switched off', { name: nameOf(b) }) : t('{name} is active again', { name: nameOf(b) })))
    await load(); await s.reload()
  }

  return (
    <section className="stack">
      <div className="card stack">
        <div className="row between wrap">
          <h2>{t('Branches')}</h2>
          <button id="br-add" className="primary" disabled={limited} onClick={() => { setNote(null); setForm('new') }}><Plus size={16} />{t('Add branch')}</button>
        </div>
        <p className="muted small">{t('Each branch has its own stock, shifts, tables and document numbers. Staff see only the branches you give them in Staff.')}</p>
        {limited && <p className="muted small">{t('Only someone who can see all branches can add a branch.')}</p>}
        <Msg note={note} />
        {loaded && rows.length === 0 ? <Empty title={t('No branches to show')} /> : (
          <div className="table-wrap"><table className="list">
            <thead><tr><th>{t('Code')}</th><th>{t('Name')}</th><th>{t('Address')}</th><th>{t('Time zone')}</th><th>{t('Status')}</th><th /></tr></thead>
            <tbody>{rows.map((b) => (
              <tr key={b.id} id={`br-row-${b.code}`} className={b.is_active ? '' : 'muted'}>
                <td className="mono">{b.code}</td>
                <td><b>{nameOf(b)}</b>{b.id === s.branch?.id && <> <span className="pill">{t('You are here')}</span></>}</td>
                <td className="small">{b.address || '—'}</td>
                <td className="small">{b.timezone}</td>
                <td><span className={`pill ${b.is_active ? '' : 'muted-pill'}`}>{b.is_active ? t('Active') : t('Inactive')}</span></td>
                <td><div className="row end nowrap">
                  <button id={`br-edit-${b.id}`} className="ghost small" onClick={() => { setNote(null); setForm(b) }}><Pencil size={14} />{t('Edit')}</button>
                  <button id={`br-toggle-${b.id}`} className={`ghost small ${b.is_active ? 'danger' : ''}`} disabled={busy !== null || (b.is_active && active <= 1)}
                    title={b.is_active && active <= 1 ? t('You need at least one active branch.') : undefined}
                    onClick={() => void toggle(b)}>{b.is_active ? t('Deactivate') : t('Activate')}</button>
                </div></td>
              </tr>))}</tbody>
          </table></div>)}
      </div>
      {form && <BranchForm row={form === 'new' ? null : form} codes={rows} defaultTz={s.branch?.timezone ?? 'UTC'} onClose={() => setForm(null)}
        onSaved={async (text) => { setForm(null); setNote(okNote(text)); await load(); await s.reload() }} />}
      {confirm.element}
    </section>
  )
}

function BranchForm({ row, codes, defaultTz, onClose, onSaved }: {
  row: BranchRow | null; codes: BranchRow[]; defaultTz: string; onClose: () => void; onSaved: (message: string) => void
}) {
  const { t } = useT()
  const s = useSession()
  const tn = s.tenant!
  // the next free "B02", "B03"… as a starting point
  const nextCode = useMemo(() => {
    const used = new Set(codes.map((c) => c.code.toUpperCase()))
    for (let i = codes.length + 1; i < 1000; i++) { const c = `B${String(i).padStart(2, '0')}`; if (!used.has(c)) return c }
    return ''
  }, [codes])
  const [f, setF] = useState({ code: row?.code ?? nextCode, name: row?.name ?? '', name_ar: row?.name_ar ?? '', address: row?.address ?? '', timezone: row?.timezone ?? defaultTz,
    target: row?.monthly_target ? num(row.monthly_target, tn.currency_decimals) : '' })
  const targets = s.can('reports.branches')
  const [note, setNote] = useState<Note | null>(null)
  const [busy, setBusy] = useState(false)
  const zones = useMemo(() => zoneList(row?.timezone, defaultTz), [row?.timezone, defaultTz])

  async function save(e: React.FormEvent) {
    e.preventDefault()
    if (busy) return
    const code = f.code.trim().toUpperCase(), name = f.name.trim()
    if (!name) { setNote(badNote(t('Enter the branch name.'))); return }
    const codeChanged = code !== row?.code
    if (codeChanged && !/^[A-Z0-9][A-Z0-9-]{0,7}$/.test(code)) { setNote(badNote(t('The code is 1 to 8 letters or digits, for example B02.'))); return }
    if (codeChanged && codes.some((c) => c.id !== row?.id && c.code.toUpperCase() === code)) { setNote(badNote(t('Another branch already uses this code.'))); return }
    const target = f.target.trim() ? toMinor(f.target, tn.currency_decimals) : null
    if (target != null && !(target > 0)) { setNote(badNote(t('Enter a valid amount'))); return }
    setBusy(true); setNote(null)
    if (codeChanged) {
      // document numbers start with the branch code and must stay unique: a code that older documents of another branch carry would clash
      const other = (q: 'sales' | 'purchase_orders') => {
        const sel = supabase.from(q).select('id', { count: 'exact', head: true }).eq('tenant_id', tn.id).like('number', `${code}-%`)
        return row ? sel.neq('branch_id', row.id) : sel
      }
      const [a, b] = await Promise.all([other('sales'), other('purchase_orders')])
      if ((a.count ?? 0) > 0 || (b.count ?? 0) > 0) { setBusy(false); setNote(badNote(t('Older documents already carry this code. Choose another code.'))); return }
    }
    const values = { code, name, name_ar: f.name_ar.trim() || null, address: f.address.trim() || null, timezone: f.timezone, ...(targets ? { monthly_target: target } : {}) }
    const r = row
      ? await supabase.from('branches').update(values).eq('id', row.id).eq('tenant_id', tn.id).select('id')
      : await supabase.from('branches').insert({ tenant_id: tn.id, ...values }).select('id')
    const bad = refused(r)
    if (bad) { setBusy(false); setNote(failNote(t, bad, { duplicate: t('Another branch already uses this code.') })); return }
    // like the first branch of a business, a new branch with a kitchen starts with one default station
    const id = (r.data as { id: string }[] | null)?.[0]?.id
    if (!row && id && s.has('kitchen')) {
      const k = await supabase.from('kitchen_stations').insert({ tenant_id: tn.id, branch_id: id, name: 'Kitchen', name_ar: 'المطبخ', is_default: true })
      if (k.error) { onSaved(t('Branch added, but its kitchen station could not be created. Add one in Kitchen stations after switching to the branch.')); return }
    }
    onSaved(row ? t('Branch saved') : t('Branch added. Give staff access to it in Staff.'))
  }

  return (
    <Modal title={row ? t('Edit branch') : t('Add branch')} onClose={onClose}>
      <form className="stack" onSubmit={save}>
        <div className="grid2">
          <label className="field"><span>{t('Code')}</span><input id="brf-code" required maxLength={8} value={f.code} onChange={(e) => setF({ ...f, code: e.target.value.toUpperCase() })} placeholder="B02" />
            <small className="muted">{row ? t('New receipts and documents from this branch will start with the new code. Older ones keep theirs.') : t('Receipts and documents from this branch start with this code.')}</small></label>
          <label className="field"><span>{t('Name')}</span><input id="brf-name" required value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></label>
          <label className="field"><span>{t('Arabic name')}</span><input id="brf-name-ar" dir="rtl" value={f.name_ar} onChange={(e) => setF({ ...f, name_ar: e.target.value })} /></label>
          <label className="field"><span>{t('Time zone')}</span>
            <select id="brf-tz" value={f.timezone} onChange={(e) => setF({ ...f, timezone: e.target.value })}>{zones.map((z) => <option key={z} value={z}>{z}</option>)}</select>
            <small className="muted">{t('“Today” on sales, shifts and reports follows this zone.')}</small></label>
          <label className="field span2"><span>{t('Address')}</span><textarea id="brf-address" rows={2} value={f.address} onChange={(e) => setF({ ...f, address: e.target.value })} /></label>
          {targets ? <label className="field span2"><span>{t('Monthly sales target')} ({tn.currency})</span><input id="brf-target" inputMode="decimal" value={f.target} onChange={(e) => setF({ ...f, target: e.target.value })} />
            <small className="muted">{t('Optional. Reports → Branch comparison shows how much of it was reached.')}</small></label>
            : s.needsPlan('perm', 'reports.branches') && <div className="span2"><PlanLock want="branch_compare" label="Monthly sales target" /></div>}
        </div>
        <Msg note={note} />
        <div className="row end"><button type="button" className="ghost" onClick={onClose}>{t('Cancel')}</button><button id="brf-save" className="primary" disabled={busy}>{busy ? t('Please wait…') : t('Save')}</button></div>
      </form>
    </Modal>
  )
}
