import { Download, Plus, Printer } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import { useConfirm } from '../components/Confirm'
import { PrintDoc } from '../components/PrintDoc'
import { Empty, Modal, useApproval } from '../components/ui'
import { dateSpan, useName, useT } from '../lib/i18n'
import { fmt, num, toMinor } from '../lib/money'
import { useSession } from '../lib/session'
import { parseError, rpc, supabase } from '../lib/supabase'
import { today } from '../lib/tz'

interface Emp { id: string; branch_id: string | null; user_id: string | null; name: string; name_ar: string | null; job_title: string | null; nationality: string | null; phone: string | null
  civil_id: string | null; civil_id_expiry: string | null; passport_no: string | null; passport_expiry: string | null; residency_expiry: string | null; health_card_expiry: string | null
  license_expiry: string | null; join_date: string; end_date: string | null; basic_salary: number; allowances: number; bank_name: string | null; iban: string | null
  annual_leave_days: number | null; is_active: boolean; insurance_pct: number; insurance_employer_pct: number; fixed_deduction: number; fixed_deduction_label: string | null }
interface Overview { employee_id: string; name: string; years: number; leave_earned: number; leave_taken: number; leave_balance: number; indemnity: number; next_expiry: string | null; next_expiry_doc: string | null }
interface Run { id: string; month: string; status: 'draft' | 'posted' | 'paid'; gross: number; deductions: number; net: number }
interface PLine { id: string; employee_id: string; basic: number; allowances: number; commission: number; overtime: number; other_additions: number; unpaid_days: number; absence: number; advance: number; other_deductions: number; insurance: number; insurance_employer: number; fixed_deduction: number; net: number; note: string | null }
const DOCS: Record<string, string> = { civil_id: 'Civil ID', passport: 'Passport', residency: 'Residency', health_card: 'Health card', license: 'Professional licence' }
const LEAVE: Record<string, string> = { annual: 'Annual', sick: 'Sick', emergency: 'Emergency', unpaid: 'Unpaid' }
interface LeaveRow { id: string; employee_id: string; kind: string; from_date: string; to_date: string; days: number; status: string; note: string | null }
// counted from the shop's own calendar day, so a document does not "expire" a few hours early or late
const daysTo = (d: string | null) => (d ? Math.round((Date.parse(d) - Date.parse(today())) / 86400000) : null)
const span = (from: string, to: string) => (from && to ? Math.round((Date.parse(to) - Date.parse(from)) / 86400000) + 1 : 0)
/** A plain message for a failed save or load (translated by the caller). */
type Advance = { id: string; employee_id: string; amount: number; monthly_deduction: number; recovered: number; given_on: string; note: string | null; paid_from: string | null
  cancelled_at: string | null; cancel_reason: string | null; returned: number | null }
const keyOf = (e: unknown) => { const p = parseError(e); return p.kind === 'message' ? p.message : 'Not allowed' }

/** Simple HR: employees and their documents, leave, advances and the monthly payroll. */
export default function Hr() {
  const { t } = useT()
  const s = useSession()
  const [tab, setTab] = useState<'employees' | 'leave' | 'advances' | 'payroll'>(s.can('hr.manage') ? 'employees' : 'payroll')
  const tabs = [['employees', 'Employees', s.can('hr.manage') || s.can('payroll.run')], ['leave', 'Leave', s.can('hr.manage')], ['advances', 'Advances', s.can('payroll.run')], ['payroll', 'Payroll', s.can('payroll.run')]] as const
  return (
    <div className="page">
      <div className="tabs" role="tablist">{tabs.filter((x) => x[2]).map(([k, l]) => <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{t(l)}</button>)}</div>
      {tab === 'employees' && <Employees />}
      {tab === 'leave' && <Leave />}
      {tab === 'advances' && <Advances />}
      {tab === 'payroll' && <Payroll />}
    </div>
  )
}

function useEmployees() {
  const { t } = useT()
  const s = useSession()
  const tid = s.tenant!.id
  const [rows, setRows] = useState<Emp[]>([])
  const [error, setError] = useState<string | null>(null)
  const load = useCallback(async () => {
    const { data, error: e } = await supabase.from('employees').select('*').eq('tenant_id', tid).order('name')
    if (e) { setError(t(keyOf(e))); return }
    setError(null); setRows((data ?? []) as Emp[])
  }, [tid, t])
  useEffect(() => { void load() }, [load])
  return { rows, load, error }
}

function Employees() {
  const { t, lang } = useT()
  const nameOf = useName()
  const s = useSession()
  const tn = s.tenant!
  const { rows, load, error } = useEmployees()
  const [ov, setOv] = useState<Record<string, Overview>>({})
  const [ovErr, setOvErr] = useState<string | null>(null)
  const [edit, setEdit] = useState<Partial<Emp> | null>(null)
  useEffect(() => {
    rpc<Overview[]>('hr_overview', { p_tenant: tn.id }).then((r) => { setOvErr(null); setOv(Object.fromEntries(r.map((x) => [x.employee_id, x]))) }).catch((e) => { setOv({}); setOvErr(t(keyOf(e))) })
  }, [tn.id, rows, t])
  const expiring = Object.values(ov).filter((x) => { const n = daysTo(x.next_expiry); return n != null && n <= 30 })
  const canEdit = s.can('hr.manage')
  return (
    <div className="stack">
      <div className="row between wrap">
        {expiring.length > 0 ? <p className="amber-note">{t('{n} employees have a document expiring within 30 days', { n: expiring.length })}</p> : <span />}
        {canEdit && <button className="primary" onClick={() => setEdit({ join_date: today(), is_active: true })}><Plus size={16} />{t('Add employee')}</button>}
      </div>
      {(error || ovErr) && <p className="error" role="alert">{error ?? ovErr}</p>}
      {rows.length === 0 ? <Empty title={t('No employees yet')} hint={t('Add each employee with their documents and salary. Link a staff login to bring POS commissions into payroll.')} /> : (
        <div className="table-wrap"><table className="list">
          <thead><tr><th>{t('Name')}</th><th>{t('Job title')}</th><th className="num">{t('Basic salary')}</th><th className="num">{t('Leave balance (days)')}</th><th className="num">{t('End of service (estimate)')}</th><th>{t('Next document to expire')}</th></tr></thead>
          <tbody>{rows.map((e) => { const o = ov[e.id]; const n = daysTo(o?.next_expiry ?? null)
            return <tr key={e.id} className={`${canEdit ? 'clickable' : ''} ${e.is_active ? '' : 'dim'}`} tabIndex={canEdit ? 0 : undefined} onClick={() => canEdit && setEdit(e)} onKeyDown={(k) => { if (canEdit && k.key === 'Enter') setEdit(e) }}>
              <td>{nameOf(e)}{!e.is_active && <> <span className="pill">{t('Left')}</span></>}</td><td>{e.job_title ?? ''}</td><td className="num">{num(e.basic_salary, tn.currency_decimals)}</td>
              <td className="num">{o ? Number(o.leave_balance).toFixed(1) : ''}</td><td className="num">{o ? fmt(o.indemnity, tn, lang) : ''}</td>
              <td className={n != null && n <= 30 ? (n < 0 ? 'bad' : 'warn') : ''}>{o?.next_expiry ? `${t(DOCS[o.next_expiry_doc ?? ''] ?? '')} · ${o.next_expiry}` : '—'}</td></tr> })}</tbody>
        </table></div>)}
      <p className="muted small">{t('End of service and leave use the HR rules in Settings → Business. They are estimates; confirm them against the labour law that applies.')}</p>
      {edit && <EmpForm e={edit} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); void load() }} />}
    </div>
  )
}

function EmpForm({ e, onClose, onSaved }: { e: Partial<Emp>; onClose: () => void; onSaved: () => void }) {
  const { t } = useT()
  const s = useSession()
  const tn = s.tenant!
  const d = tn.currency_decimals
  const [staff, setStaff] = useState<{ user_id: string; display_name: string }[]>([])
  useEffect(() => { void supabase.from('memberships').select('user_id, display_name').eq('tenant_id', tn.id).eq('is_active', true).then(({ data }) => setStaff(data ?? [])) }, [tn.id])
  const str = (v: unknown) => (v == null ? '' : String(v))
  const [f, setF] = useState<Record<string, string>>({
    name: str(e.name), name_ar: str(e.name_ar), job_title: str(e.job_title), nationality: str(e.nationality), phone: str(e.phone), user_id: str(e.user_id),
    branch_id: str(e.branch_id ?? s.branch?.id), civil_id: str(e.civil_id), civil_id_expiry: str(e.civil_id_expiry), passport_no: str(e.passport_no), passport_expiry: str(e.passport_expiry),
    residency_expiry: str(e.residency_expiry), health_card_expiry: str(e.health_card_expiry), license_expiry: str(e.license_expiry), join_date: str(e.join_date), end_date: str(e.end_date),
    basic_salary: e.basic_salary != null ? num(e.basic_salary, d) : '', allowances: e.allowances != null ? num(e.allowances, d) : '', bank_name: str(e.bank_name), iban: str(e.iban),
    annual_leave_days: str(e.annual_leave_days), is_active: e.is_active === false ? 'no' : 'yes',
    insurance_pct: str(e.insurance_pct ?? ''), insurance_employer_pct: str(e.insurance_employer_pct ?? ''), fixed_deduction: e.fixed_deduction ? num(e.fixed_deduction, d) : '', fixed_deduction_label: str(e.fixed_deduction_label) })
  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  async function save() {
    if (busy) return
    setErr(null)
    const money = ['basic_salary', 'allowances', 'fixed_deduction'].map((k) => toMinor(f[k].trim() || '0', d))
    if (money.some((v) => !Number.isFinite(v) || v < 0)) { setErr(t('Enter a valid amount')); return }
    const pct = [f.insurance_pct, f.insurance_employer_pct].map((v) => Number(v.trim().replace(',', '.') || 0))
    if (pct.some((v) => !Number.isFinite(v) || v < 0 || v > 100)) { setErr(t('Enter a percentage between 0 and 100')); return }
    const leaveDays = f.annual_leave_days.trim() ? Number(f.annual_leave_days.trim().replace(',', '.')) : null
    if (leaveDays != null && (!Number.isFinite(leaveDays) || leaveDays < 0)) { setErr(t('Enter the leave days as a number')); return }
    if (f.end_date && f.end_date < f.join_date) { setErr(t('The last working day cannot be before the joining date')); return }
    const row = { tenant_id: tn.id, name: f.name.trim(), name_ar: f.name_ar || null, job_title: f.job_title || null, nationality: f.nationality || null, phone: f.phone || null,
      user_id: f.user_id || null, branch_id: f.branch_id || null, civil_id: f.civil_id || null, civil_id_expiry: f.civil_id_expiry || null, passport_no: f.passport_no || null,
      passport_expiry: f.passport_expiry || null, residency_expiry: f.residency_expiry || null, health_card_expiry: f.health_card_expiry || null, license_expiry: f.license_expiry || null,
      join_date: f.join_date, end_date: f.end_date || null, basic_salary: money[0], allowances: money[1],
      bank_name: f.bank_name || null, iban: f.iban.replace(/\s/g, '').toUpperCase() || null, annual_leave_days: leaveDays, is_active: f.is_active === 'yes',
      insurance_pct: pct[0], insurance_employer_pct: pct[1], fixed_deduction: money[2], fixed_deduction_label: f.fixed_deduction_label || null }
    setBusy(true)
    const { error } = e.id ? await supabase.from('employees').update(row).eq('id', e.id) : await supabase.from('employees').insert(row)
    setBusy(false)
    if (error) setErr(t(keyOf(error))); else onSaved()
  }
  const txt = (k: string, label: string, type = 'text') => <label className="field"><span>{t(label)}{['basic_salary', 'allowances', 'fixed_deduction'].includes(k) ? ` (${tn.currency})` : ''}</span><input id={`emp-${k}`} type={type} inputMode={['basic_salary', 'allowances', 'annual_leave_days', 'insurance_pct', 'insurance_employer_pct', 'fixed_deduction'].includes(k) ? 'decimal' : undefined} value={f[k]} onChange={(x) => setF({ ...f, [k]: x.target.value })} /></label>
  return (
    <Modal title={e.id ? t('Edit employee') : t('Add employee')} onClose={onClose} wide>
      <form className="grid2" onSubmit={(x) => { x.preventDefault(); void save() }}>
        {txt('name', 'Name')}{txt('name_ar', 'Name (Arabic)')}{txt('job_title', 'Job title')}{txt('nationality', 'Nationality')}{txt('phone', 'Phone')}
        <label className="field"><span>{t('Staff login (for commissions)')}</span><select id="emp-user" value={f.user_id} onChange={(x) => setF({ ...f, user_id: x.target.value })}>
          <option value="">—</option>{staff.map((m) => <option key={m.user_id} value={m.user_id}>{m.display_name}</option>)}</select></label>
        <h3 className="span2 sub-h">{t('Documents')}</h3>
        {txt('civil_id', 'Civil ID / national ID')}{txt('civil_id_expiry', 'ID expiry', 'date')}{txt('passport_no', 'Passport number')}{txt('passport_expiry', 'Passport expiry', 'date')}
        {txt('residency_expiry', 'Residency expiry', 'date')}{txt('health_card_expiry', 'Health card expiry', 'date')}{txt('license_expiry', 'Professional licence expiry', 'date')}
        <h3 className="span2 sub-h">{t('Salary and bank')}</h3>
        {txt('join_date', 'Joining date', 'date')}{txt('end_date', 'Last working day', 'date')}{txt('basic_salary', 'Basic salary')}{txt('allowances', 'Allowances')}
        {txt('bank_name', 'Bank')}{txt('iban', 'IBAN')}{txt('annual_leave_days', 'Annual leave days (empty = business default)')}
        <h3 className="span2 sub-h">{t('Deductions')}</h3>
        {txt('insurance_pct', 'Social insurance – employee share (%)')}{txt('insurance_employer_pct', 'Social insurance – employer share (%)')}
        {txt('fixed_deduction', 'Fixed monthly deduction')}{txt('fixed_deduction_label', 'Fixed deduction reason (e.g. loan, housing)')}
        <p className="muted small span2">{t('Rates depend on the employee (e.g. nationals or expatriates) and the country. The base (basic or basic + allowances) is set in Settings.')}</p>
        <label className="field"><span>{t('Status')}</span><select id="emp-active" value={f.is_active} onChange={(x) => setF({ ...f, is_active: x.target.value })}><option value="yes">{t('Active')}</option><option value="no">{t('Left')}</option></select></label>
        {f.is_active === 'no' && <p className="muted small span2">{t('An employee who has left is kept for the records and is no longer included in new payrolls.')}</p>}
        {err && <p className="error span2" role="alert">{err}</p>}
        <div className="row end span2"><button type="button" className="ghost" onClick={onClose}>{t('Cancel')}</button><button className="primary" disabled={!f.name.trim() || !f.join_date || busy}>{t('Save')}</button></div>
      </form>
    </Modal>
  )
}

function Leave() {
  const { t, lang } = useT()
  const nameOf = useName()
  const s = useSession()
  const tn = s.tenant!
  const confirm = useConfirm()
  const { rows: emps, error: empErr } = useEmployees()
  const [rows, setRows] = useState<LeaveRow[]>([])
  const [f, setF] = useState({ employee_id: '', kind: 'annual', from_date: '', to_date: '', note: '' })
  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [edit, setEdit] = useState<LeaveRow | null>(null)
  const [editErr, setEditErr] = useState<string | null>(null)
  const canEdit = s.can('hr.manage')
  const load = useCallback(async () => {
    const { data, error } = await supabase.from('leave_requests').select('*').eq('tenant_id', tn.id).order('from_date', { ascending: false }).limit(300)
    if (error) { setErr(t(keyOf(error))); return }
    setRows((data ?? []) as LeaveRow[])
  }, [tn.id, t])
  useEffect(() => { void load() }, [load])
  const days = span(f.from_date, f.to_date)
  async function add() {
    if (busy) return
    setBusy(true); setErr(null)
    const { error } = await supabase.from('leave_requests').insert({ tenant_id: tn.id, employee_id: f.employee_id, kind: f.kind, from_date: f.from_date, to_date: f.to_date, days, note: f.note.trim() || null, decided_by: s.session?.user.id })
    setBusy(false)
    if (error) setErr(t(keyOf(error))); else { setF({ ...f, from_date: '', to_date: '', note: '' }); void load() }
  }
  async function saveEdit(e: React.FormEvent) {
    e.preventDefault()
    if (!edit || busy) return
    const n = span(edit.from_date, edit.to_date)
    if (n <= 0) { setEditErr(t('The last day cannot be before the first day')); return }
    setBusy(true); setEditErr(null)
    // a save the database refuses quietly comes back with no row
    const { data, error } = await supabase.from('leave_requests').update({ kind: edit.kind, from_date: edit.from_date, to_date: edit.to_date, days: n, note: edit.note?.trim() || null }).eq('id', edit.id).select('id')
    setBusy(false)
    if (error || !data?.length) { setEditErr(t(error ? keyOf(error) : 'Not allowed')); return }
    setEdit(null); void load()
  }
  async function remove(r: LeaveRow) {
    if (!(await confirm({ title: t('Delete this leave?'), danger: true, confirmLabel: t('Delete'),
      body: `${ename(r.employee_id)} · ${t(LEAVE[r.kind] ?? r.kind)} · ${dateSpan(r.from_date, r.to_date, lang)}. ${t('The days go back to the leave balance. A payroll that is already posted does not change.')}` }))) return
    setErr(null)
    const { data, error } = await supabase.from('leave_requests').delete().eq('id', r.id).select('id')
    if (error || !data?.length) { setErr(t(error ? keyOf(error) : 'Not allowed')); return }
    void load()
  }
  const ename = (id: string) => { const e = emps.find((x) => x.id === id); return e ? nameOf(e) : '' }
  return (
    <div className="stack">
      {canEdit && <form className="card row wrap" onSubmit={(e) => { e.preventDefault(); void add() }}>
        <label className="field"><span>{t('Employee')}</span><select id="lv-emp" value={f.employee_id} onChange={(e) => setF({ ...f, employee_id: e.target.value })}><option value="">—</option>{emps.filter((e) => e.is_active).map((e) => <option key={e.id} value={e.id}>{nameOf(e)}</option>)}</select></label>
        <label className="field"><span>{t('Type')}</span><select id="lv-kind" value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value })}>{Object.entries(LEAVE).map(([k, l]) => <option key={k} value={k}>{t(l)}</option>)}</select></label>
        <label className="field"><span>{t('From')}</span><input id="lv-from" type="date" value={f.from_date} onChange={(e) => setF({ ...f, from_date: e.target.value })} /></label>
        <label className="field"><span>{t('To')}</span><input id="lv-to" type="date" min={f.from_date} value={f.to_date} onChange={(e) => setF({ ...f, to_date: e.target.value })} /></label>
        <label className="field"><span>{t('Note')}</span><input id="lv-note" value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} /></label>
        <button className="primary" disabled={!f.employee_id || days <= 0 || busy}>{t('Record leave')}{days > 0 ? ` (${days})` : ''}</button>
      </form>}
      {(err || empErr) && <p className="error" role="alert">{err ?? empErr}</p>}
      {rows.length === 0 ? <Empty title={t('No leave recorded')} /> : <div className="table-wrap"><table className="list compact">
        <thead><tr><th>{t('Employee')}</th><th>{t('Type')}</th><th>{t('From')}</th><th>{t('To')}</th><th className="num">{t('Days')}</th><th>{t('Note')}</th>{canEdit && <th />}</tr></thead>
        <tbody>{rows.map((r) => <tr key={r.id}><td>{ename(r.employee_id)}</td><td>{t(LEAVE[r.kind] ?? r.kind)}</td><td>{r.from_date}</td><td>{r.to_date}</td><td className="num">{Number(r.days)}</td><td>{r.note ?? ''}</td>
          {canEdit && <td><div className="row end"><button className="ghost small" onClick={() => { setEditErr(null); setEdit(r) }}>{t('Edit')}</button><button className="ghost small danger" onClick={() => void remove(r)}>{t('Delete')}</button></div></td>}</tr>)}</tbody></table></div>}
      <p className="muted small">{t('Unpaid leave in a month is deducted in that month\'s payroll (salary ÷ days in a salary month × days).')}</p>
      {edit && (
        <Modal title={`${t('Edit leave')} · ${ename(edit.employee_id)}`} onClose={() => setEdit(null)}>
          <form className="stack" onSubmit={saveEdit}>
            <label className="field"><span>{t('Type')}</span><select id="lve-kind" value={edit.kind} onChange={(e) => setEdit({ ...edit, kind: e.target.value })}>{Object.entries(LEAVE).map(([k, l]) => <option key={k} value={k}>{t(l)}</option>)}</select></label>
            <div className="grid2">
              <label className="field"><span>{t('From')}</span><input id="lve-from" type="date" required value={edit.from_date} onChange={(e) => setEdit({ ...edit, from_date: e.target.value })} /></label>
              <label className="field"><span>{t('To')}</span><input id="lve-to" type="date" required min={edit.from_date} value={edit.to_date} onChange={(e) => setEdit({ ...edit, to_date: e.target.value })} /></label>
            </div>
            <label className="field"><span>{t('Note')}</span><input id="lve-note" value={edit.note ?? ''} onChange={(e) => setEdit({ ...edit, note: e.target.value })} /></label>
            <p className="muted small">{t('Days')}: {Math.max(0, span(edit.from_date, edit.to_date))} · {t('A payroll that is already posted does not change.')}</p>
            {editErr && <p className="error" role="alert">{editErr}</p>}
            <div className="row end"><button type="button" className="ghost" onClick={() => setEdit(null)}>{t('Cancel')}</button><button className="primary" disabled={busy}>{t('Save')}</button></div>
          </form>
        </Modal>)}
      {confirm.element}
    </div>
  )
}

function Advances() {
  const { t, lang } = useT()
  const nameOf = useName()
  const s = useSession()
  const tn = s.tenant!
  const d = tn.currency_decimals
  const { rows: emps, error: empErr } = useEmployees()
  const approval = useApproval()
  const confirm = useConfirm()
  const [rows, setRows] = useState<Advance[]>([])
  const [edit, setEdit] = useState<{ row: Advance; monthly: string; note: string } | null>(null)
  const [stop, setStop] = useState<{ row: Advance; reason: string; to: string } | null>(null)
  const [f, setF] = useState({ employee_id: '', amount: '', monthly: '', paid_from: 'bank', note: '' })
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState<string | null>(null)
  const setError = approval.setError
  const load = useCallback(async () => {
    const { data, error } = await supabase.from('employee_advances').select('*').eq('tenant_id', tn.id).order('given_on', { ascending: false })
    if (error) { setError(t(keyOf(error))); return }
    setRows(data ?? [])
  }, [tn.id, t, setError])
  useEffect(() => { void load() }, [load])
  const ename = (id: string) => { const e = emps.find((x) => x.id === id); return e ? nameOf(e) : '' }
  async function give() {
    if (busy) return
    setDone(null)
    const amount = toMinor(f.amount, d)
    const monthly = f.monthly.trim() ? toMinor(f.monthly, d) : amount
    if (!Number.isFinite(amount) || amount <= 0 || !Number.isFinite(monthly) || monthly <= 0) { setError(t('Enter a valid amount')); return }
    if (monthly > amount) { setError(t('The monthly deduction cannot be more than the advance')); return }
    if (!(await confirm({ title: t('Give {name} an advance of {amount}?', { name: ename(f.employee_id), amount: fmt(amount, tn, lang) }), confirmLabel: t('Give advance'),
      body: t('The money is paid out now and {monthly} is deducted from each salary.', { monthly: fmt(monthly, tn, lang) }) }))) return
    setBusy(true)
    const r = await approval.run(() => rpc('give_advance', { p: { employee_id: f.employee_id, amount, monthly_deduction: monthly, paid_from: f.paid_from, note: f.note.trim() || null } }).then(() => true))
    setBusy(false)
    if (r) { setF({ ...f, amount: '', monthly: '', note: '' }); setDone(t('Advance recorded.')); void load() }
  }
  const left = (r: Advance) => r.amount - r.recovered - (r.returned ?? 0)
  const PLACE: Record<string, string> = { bank: 'Bank', cash_safe: 'Safe', petty_cash: 'Petty cash' }
  async function saveEdit() {
    if (!edit || busy) return
    const monthly = toMinor(edit.monthly, d)
    if (!Number.isFinite(monthly) || monthly <= 0) { setError(t('Enter a valid amount')); return }
    if (monthly > edit.row.amount) { setError(t('The monthly deduction cannot be more than the advance')); return }
    setBusy(true); setDone(null)
    const r = await approval.run(() => rpc('update_advance', { p_id: edit.row.id, p_monthly: monthly, p_note: edit.note.trim() }).then(() => true))
    setBusy(false)
    if (r) { setEdit(null); setDone(t('Advance updated.')); void load() }
  }
  async function cancelAdvance() {
    if (!stop || busy) return
    if (!stop.reason.trim()) { setError(t('Write the reason')); return }
    setBusy(true); setDone(null)
    const r = await approval.run(() => rpc('cancel_advance', { p_id: stop.row.id, p_reason: stop.reason.trim(), p_returned_to: stop.to }).then(() => true))
    setBusy(false)
    if (r) { setStop(null); setDone(t('Advance cancelled.')); void load() }
  }
  return (
    <div className="stack">
      <form className="card row wrap" onSubmit={(e) => { e.preventDefault(); void give() }}>
        <label className="field"><span>{t('Employee')}</span><select id="adv-emp" value={f.employee_id} onChange={(e) => setF({ ...f, employee_id: e.target.value })}><option value="">—</option>{emps.filter((e) => e.is_active).map((e) => <option key={e.id} value={e.id}>{nameOf(e)}</option>)}</select></label>
        <label className="field"><span>{t('Amount')}</span><input id="adv-amount" inputMode="decimal" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} /></label>
        <label className="field"><span>{t('Deduct per month')}</span><input id="adv-monthly" inputMode="decimal" value={f.monthly} onChange={(e) => setF({ ...f, monthly: e.target.value })} /></label>
        <label className="field"><span>{t('Paid from')}</span><select id="adv-from" value={f.paid_from} onChange={(e) => setF({ ...f, paid_from: e.target.value })}>
          <option value="bank">{t('Bank')}</option><option value="cash_safe">{t('Safe')}</option><option value="petty_cash">{t('Petty cash')}</option></select></label>
        <label className="field"><span>{t('Note')}</span><input id="adv-note" value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} /></label>
        <button className="primary" disabled={!f.employee_id || !f.amount.trim() || busy}>{t('Give advance')}</button>
      </form>
      {(approval.error || empErr) && <p className="error" role="alert">{approval.error ?? empErr}</p>}
      {done && <p className="success" role="status">{done}</p>}
      {rows.length === 0 ? <Empty title={t('No advances')} /> : <div className="table-wrap"><table className="list compact adv-list">
        <thead><tr><th>{t('Employee')}</th><th>{t('Date')}</th><th className="num">{t('Amount')}</th><th className="num">{t('Per month')}</th><th className="num">{t('Still to recover')}</th><th /></tr></thead>
        <tbody>{rows.map((r) => <tr key={r.id} className={r.cancelled_at ? 'muted' : ''}><td>{ename(r.employee_id)}{r.cancelled_at && <span className="tag">{t('Cancelled')}</span>}
            {(r.note || r.cancel_reason) && <div className="muted small">{[r.note, r.cancel_reason].filter(Boolean).join(' · ')}</div>}</td>
          <td className="nw">{r.given_on}</td><td className="num">{fmt(r.amount, tn, lang)}</td>
          <td className="num">{r.cancelled_at ? '—' : fmt(r.monthly_deduction, tn, lang)}</td><td className="num">{fmt(left(r), tn, lang)}</td>
          <td className="nw">{!r.cancelled_at && left(r) > 0 && <>
            <button type="button" className="ghost small" data-adv-edit={r.id} onClick={() => { setError(null); setEdit({ row: r, monthly: num(r.monthly_deduction, d), note: r.note ?? '' }) }}>{t('Edit')}</button>
            <button type="button" className="ghost small" data-adv-cancel={r.id} onClick={() => { setError(null); setStop({ row: r, reason: '', to: r.paid_from ?? 'bank' }) }}>{t('Cancel advance')}</button></>}</td></tr>)}</tbody></table></div>}
      <p className="muted small">{t('The amount of an advance is fixed once it is given; the monthly deduction can be changed. To skip or lower one month only, change the Advance column in that month\'s payroll draft.')}</p>
      {edit && <Modal title={`${t('Edit advance')} · ${ename(edit.row.employee_id)}`} onClose={() => setEdit(null)}>
        <form className="stack" onSubmit={(e) => { e.preventDefault(); void saveEdit() }}>
          <p className="muted small">{t('Advance of {amount}; {left} still to recover.', { amount: fmt(edit.row.amount, tn, lang), left: fmt(left(edit.row), tn, lang) })}</p>
          <label className="field"><span>{t('Deduct per month')}</span><input id="adv-edit-monthly" inputMode="decimal" autoFocus value={edit.monthly} onChange={(e) => setEdit({ ...edit, monthly: e.target.value })} /></label>
          <label className="field"><span>{t('Note')}</span><input id="adv-edit-note" value={edit.note} onChange={(e) => setEdit({ ...edit, note: e.target.value })} /></label>
          <p className="muted small">{t('A payroll still in draft follows the new deduction. A payroll that is already posted does not change.')}</p>
          {approval.error && <p className="error" role="alert">{approval.error}</p>}
          <div className="row end"><button type="button" className="ghost" onClick={() => setEdit(null)}>{t('Go back')}</button><button id="adv-edit-save" className="primary" disabled={busy}>{t('Save')}</button></div>
        </form></Modal>}
      {stop && <Modal title={`${t('Cancel advance')} · ${ename(stop.row.employee_id)}`} onClose={() => setStop(null)}>
        <form className="stack" onSubmit={(e) => { e.preventDefault(); void cancelAdvance() }}>
          <p>{t('{amount} has not been deducted from pay yet. Cancelling records that this money came back, and payroll stops deducting it.', { amount: fmt(left(stop.row), tn, lang) })}</p>
          {stop.row.recovered > 0 && <p className="muted small">{t('{amount} already deducted from pay stays as it is.', { amount: fmt(stop.row.recovered, tn, lang) })}</p>}
          <label className="field"><span>{t('Money returned to')}</span><select id="adv-cancel-to" value={stop.to} onChange={(e) => setStop({ ...stop, to: e.target.value })}>
            {Object.entries(PLACE).map(([k, l]) => <option key={k} value={k}>{t(l)}</option>)}</select></label>
          <label className="field"><span>{t('Reason')}</span><input id="adv-cancel-reason" required autoFocus value={stop.reason} onChange={(e) => setStop({ ...stop, reason: e.target.value })} /></label>
          <p className="muted small">{t('The entry made when the advance was given stays in the accounts; a new entry returns the money. This cannot be undone.')}</p>
          {approval.error && <p className="error" role="alert">{approval.error}</p>}
          <div className="row end"><button type="button" className="ghost" onClick={() => setStop(null)}>{t('Go back')}</button><button id="adv-cancel-yes" className="danger" disabled={busy}>{t('Cancel advance')}</button></div>
        </form></Modal>}
      {approval.dialog}
      {confirm.element}
    </div>
  )
}

/** One amount in a payroll draft. Saves when the field is left, and only when it really changed and reads as money. */
function PayCell({ value, label, decimals, max, onSave, onInvalid }: { value: number; label: string; decimals: number; max?: number; onSave: (v: number) => void; onInvalid: (msg: 'amount' | 'max') => void }) {
  const [text, setText] = useState(value ? num(value, decimals) : '')
  return <input className="qty-in" aria-label={label} inputMode="decimal" value={text} onChange={(e) => setText(e.target.value)}
    onBlur={() => {
      const v = text.trim() ? toMinor(text, decimals) : 0
      if (!Number.isFinite(v) || v < 0) { onInvalid('amount'); return }
      if (max != null && v > max) { onInvalid('max'); return }
      if (v !== value) onSave(v)
    }} />
}

type Editable = 'overtime' | 'other_additions' | 'insurance' | 'advance' | 'fixed_deduction' | 'other_deductions'

function Payroll() {
  const { t, lang } = useT()
  const nameOf = useName()
  const s = useSession()
  const tn = s.tenant!
  const d = tn.currency_decimals
  const { rows: emps, error: empErr } = useEmployees()
  const approval = useApproval()
  const confirm = useConfirm()
  const [month, setMonth] = useState(today().slice(0, 7))
  const [run, setRun] = useState<Run | null>(null)
  const [lines, setLines] = useState<PLine[]>([])
  const [slip, setSlip] = useState<PLine | 'all' | null>(null)
  const [busy, setBusy] = useState(false)
  const setError = approval.setError
  const load = useCallback(async () => {
    if (!month) return
    const { data, error } = await supabase.from('payroll_runs').select('*').eq('tenant_id', tn.id).eq('month', `${month}-01`).maybeSingle()
    if (error) { setError(t(keyOf(error))); return }
    setRun((data ?? null) as Run | null)
    if (!data) { setLines([]); return }
    const l = await supabase.from('payroll_lines').select('*').eq('run_id', data.id)
    if (l.error) { setError(t(keyOf(l.error))); return }
    setLines((l.data ?? []) as PLine[])
  }, [tn.id, month, t, setError])
  useEffect(() => { void load() }, [load])
  // these functions return nothing: success is "no error"
  const call = async (fn: string, args: Record<string, unknown>) => {
    if (busy) return
    setBusy(true)
    const r = await approval.run(() => rpc(fn, args).then(() => true))
    setBusy(false)
    if (r) await load()
  }
  // posting writes the journal and recovers advances: the owner is asked once, with the amount, because it cannot be undone here
  const post = async () => {
    if (!run || busy) return
    if (!(await confirm({ title: t('Post the payroll for {month}?', { month }), body: t('Net pay of {amount} goes to the accounts. Once posted, it cannot be changed or deleted here.', { amount: fmt(run.net, tn, lang) }), confirmLabel: t('Post to accounts') }))) return
    await call('post_payroll', { p_run: run.id })
  }
  async function prepare() {
    // preparing again rebuilds every line, so amounts typed into the draft would be lost without a word
    if (run && !(await confirm({ title: t('Recalculate this payroll?'), confirmLabel: t('Recalculate'),
      body: t('Every line is rebuilt from the employees, leave and advances. Overtime and other amounts typed into this draft are cleared.') }))) return
    await call('prepare_payroll', { p_tenant: tn.id, p_month: `${month}-01` })
  }
  const ename = (id: string) => emps.find((e) => e.id === id)
  const editLine = async (l: PLine, k: Editable, v: number) => {
    const r = await approval.run(() => rpc('update_payroll_line', { p: { id: l.id, [k]: v } }).then(() => true))
    // reload either way: a refused change must not leave the row showing figures that were not saved
    await load()
    return r
  }
  function bankFile() {
    const rows = [['Employee', 'Civil ID', 'Bank', 'IBAN', 'Amount', 'Currency', 'Month'],
      ...lines.filter((l) => l.net > 0).map((l) => { const e = ename(l.employee_id); return [e?.name ?? '', e?.civil_id ?? '', e?.bank_name ?? '', e?.iban ?? '', num(l.net, d), tn.currency, month] })]
    const csv = '﻿' + rows.map((r) => r.map((x) => `"${String(x).replace(/"/g, '""')}"`).join(',')).join('\r\n')
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' })); a.download = `salaries-${month}.csv`; a.click()
  }
  const m = (v: number) => num(v, d)
  const gross = (l: PLine) => l.basic + l.allowances + l.commission + l.overtime + l.other_additions
  const ded = (l: PLine) => l.absence + l.insurance + l.advance + l.fixed_deduction + l.other_deductions
  const sum = (k: keyof PLine) => lines.reduce((a, l) => a + Number(l[k] ?? 0), 0)
  const employer = lines.reduce((a, l) => a + l.insurance_employer, 0)
  const draft = run?.status === 'draft'
  const LABEL: Record<Editable, string> = { overtime: 'Overtime', other_additions: 'Other +', insurance: 'Social insurance', advance: 'Advance', fixed_deduction: 'Fixed deduction', other_deductions: 'Other −' }
  // the saved value is part of the key, so a cell shows the stored figure again after every reload
  const cell = (l: PLine, k: Editable, minus = false) => <td key={k} className="num">{draft
    ? <PayCell key={`${l.id}-${k}-${l[k]}`} value={l[k]} label={`${t(LABEL[k])} · ${ename(l.employee_id)?.name ?? ''}`} decimals={d} max={k === 'advance' ? l.advance : undefined} onSave={(v) => void editLine(l, k, v)}
        onInvalid={(why) => setError(why === 'max' ? t('The advance instalment can only be lowered here, not raised above {v}.', { v: m(l.advance) }) : t('Enter a valid amount'))} />
    : l[k] ? `${minus ? '−' : ''}${m(l[k])}` : minus ? '' : m(l[k])}</td>
  const Slip = ({ l, t }: { l: PLine; t: ReturnType<typeof useT>['t'] }) => { const e = ename(l.employee_id)
    return (
      <div className="a4-doc payslip">
        <header className="a4-head"><div><h1>{nameOf(tn)}</h1></div><div><h2>{t('Payslip')}</h2><div>{month}</div></div></header>
        <p><b>{e ? nameOf(e) : ''}</b>{e?.job_title ? ` · ${e.job_title}` : ''}{e?.civil_id ? ` · ${e.civil_id}` : ''}</p>
        <table className="list compact"><tbody>
          <tr><td>{t('Basic salary')}</td><td className="num">{m(l.basic)}</td></tr><tr><td>{t('Allowances')}</td><td className="num">{m(l.allowances)}</td></tr>
          {l.commission > 0 && <tr><td>{t('Commission')}</td><td className="num">{m(l.commission)}</td></tr>}{l.overtime > 0 && <tr><td>{t('Overtime')}</td><td className="num">{m(l.overtime)}</td></tr>}
          {l.other_additions > 0 && <tr><td>{t('Other additions')}</td><td className="num">{m(l.other_additions)}</td></tr>}
          <tr className="sub"><td><b>{t('Gross')}</b></td><td className="num"><b>{m(gross(l))}</b></td></tr>
          {l.absence > 0 && <tr><td>{t('Unpaid leave')} ({Number(l.unpaid_days)})</td><td className="num">−{m(l.absence)}</td></tr>}
          {l.insurance > 0 && <tr><td>{t('Social insurance')}</td><td className="num">−{m(l.insurance)}</td></tr>}
          {l.fixed_deduction > 0 && <tr><td>{e?.fixed_deduction_label || t('Fixed deduction')}</td><td className="num">−{m(l.fixed_deduction)}</td></tr>}
          {l.advance > 0 && <tr><td>{t('Advance instalment')}</td><td className="num">−{m(l.advance)}</td></tr>}
          {l.other_deductions > 0 && <tr><td>{t('Other deductions')}</td><td className="num">−{m(l.other_deductions)}</td></tr>}
          {ded(l) > 0 && <tr className="sub"><td><b>{t('Total deductions')}</b></td><td className="num"><b>−{m(ded(l))}</b></td></tr>}
          <tr><td><b>{t('Net pay')}</b></td><td className="num"><b>{fmt(l.net, tn, lang)}</b></td></tr></tbody></table>
        {e?.iban && <p className="muted">{t('Paid to')} {e.bank_name ?? ''} · {e.iban}</p>}
      </div>) }
  return (
    <div className="stack">
      <div className="row wrap">
        <label className="field"><span>{t('Month')}</span><input id="pay-month" type="month" value={month} onChange={(e) => { approval.setError(null); setMonth(e.target.value) }} /></label>
        {(!run || draft) && <button disabled={busy || !month} onClick={() => void prepare()}>{run ? t('Recalculate') : t('Prepare payroll')}</button>}
        {run && draft && <button className="primary" id="pay-post" disabled={busy} onClick={() => void post()}>{t('Post to accounts')}</button>}
        {run?.status === 'posted' && <><button className="primary" disabled={busy} onClick={() => void call('pay_payroll', { p_run: run.id, p_from: 'bank' })}>{t('Mark as paid from the bank')}</button>
          <button disabled={busy} onClick={() => void call('pay_payroll', { p_run: run.id, p_from: 'cash_safe' })}>{t('Paid in cash from the safe')}</button></>}
        {run && lines.length > 0 && <><button className="ghost" onClick={bankFile}><Download size={16} />{t('Bank transfer file (CSV)')}</button>
          <button className="ghost" onClick={() => setSlip('all')}><Printer size={16} />{t('Print payslips')}</button></>}
        {run && <span className={`pill ${run.status}`}>{t(run.status)}</span>}
      </div>
      {(approval.error || empErr) && <p className="error" role="alert">{approval.error ?? empErr}</p>}
      {!run ? <Empty title={t('No payroll for this month yet')} hint={t('Prepare it to bring in salaries, allowances, POS commissions, advance instalments and unpaid leave.')} /> : (
        <div className="table-wrap payroll-wrap"><table className="list compact payroll">
          <thead><tr><th>{t('Employee')}</th><th className="num">{t('Basic')}</th><th className="num">{t('Allowances')}</th><th className="num">{t('Commission')}</th><th className="num">{t('Overtime')}</th>
            <th className="num">{t('Other +')}</th><th className="num gross">{t('Gross')}</th><th className="num">{t('Unpaid leave')}</th><th className="num">{t('Social insurance')}</th><th className="num">{t('Advance')}</th><th className="num">{t('Fixed deduction')}</th><th className="num">{t('Other −')}</th><th className="num ded">{t('Total deductions')}</th><th className="num">{t('Net')}</th><th /></tr></thead>
          <tbody>{lines.map((l) => { const e = ename(l.employee_id); return <tr key={l.id}><td>{e ? nameOf(e) : ''}</td><td className="num">{m(l.basic)}</td><td className="num">{m(l.allowances)}</td><td className="num">{m(l.commission)}</td>
            {cell(l, 'overtime')}{cell(l, 'other_additions')}
            <td className="num gross"><b>{m(gross(l))}</b></td>
            <td className="num">{l.absence ? `−${m(l.absence)}` : ''}</td>{cell(l, 'insurance', true)}{cell(l, 'advance', true)}{cell(l, 'fixed_deduction', true)}{cell(l, 'other_deductions', true)}
            <td className="num ded">{ded(l) ? `−${m(ded(l))}` : ''}</td><td className="num"><b>{m(l.net)}</b></td><td><button className="icon" aria-label={t('Payslip')} onClick={() => setSlip(l)}><Printer size={15} /></button></td></tr> })}
            <tr className="totals"><td><b>{t('Total')}</b></td>{(['basic', 'allowances', 'commission', 'overtime', 'other_additions'] as const).map((k) => <td key={k} className="num"><b>{m(sum(k))}</b></td>)}
              <td className="num gross"><b>{m(lines.reduce((a, l) => a + gross(l), 0))}</b></td>
              {(['absence', 'insurance', 'advance', 'fixed_deduction', 'other_deductions'] as const).map((k) => <td key={k} className="num"><b>{sum(k) ? `−${m(sum(k))}` : ''}</b></td>)}
              <td className="num ded"><b>−{m(lines.reduce((a, l) => a + ded(l), 0))}</b></td><td className="num"><b>{fmt(run.net, tn, lang)}</b></td><td /></tr></tbody>
        </table></div>)}
      {draft && lines.length > 0 && <p className="muted small">{t('While the payroll is a draft you can change overtime, other additions and the deductions on each line. Once posted it cannot be changed or deleted here.')}</p>}
      {run && employer > 0 && <p className="muted small">{t('Employer share of social insurance (a cost, not deducted from pay)')}: <b>{fmt(employer, tn, lang)}</b></p>}
      {approval.dialog}
      {confirm.element}
      {slip && <PrintDoc paper="a4" onDone={() => setSlip(null)}>{(pt) => (slip === 'all' ? lines : [slip]).map((l) => <Slip key={l.id} l={l} t={pt} />)}</PrintDoc>}
    </div>
  )
}
