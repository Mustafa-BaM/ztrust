import { Upload } from 'lucide-react'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { useConfirm } from '../../components/Confirm'
import { Empty, Modal, useApproval } from '../../components/ui'
import { rn, useName, useT } from '../../lib/i18n'
import { fmt, num, toMinor } from '../../lib/money'
import { useSession } from '../../lib/session'
import { parseError, rpc, supabase } from '../../lib/supabase'
import { monthStart, today } from '../../lib/tz'

interface Acc { id: string; code: string; name_en: string; name_ar: string; system_key: string | null; section: string }
/** A plain message for a failed save or load (translated by the caller). */
const keyOf = (e: unknown) => { const p = parseError(e); return p.kind === 'message' ? p.message : 'Not allowed' }

function useCashAccounts() {
  const s = useSession()
  const tid = s.tenant!.id
  const [rows, setRows] = useState<Acc[]>([])
  useEffect(() => { void supabase.from('accounts').select('id, code, name_en, name_ar, system_key, section').eq('tenant_id', tid).eq('section', 'current_asset').eq('is_active', true).order('code').then(({ data }) => setRows((data ?? []) as Acc[])) }, [tid])
  return rows
}
function Range({ r, set }: { r: { from: string; to: string }; set: (r: { from: string; to: string }) => void }) {
  const { t } = useT()
  return <div className="row wrap"><label className="field"><span>{t('From')}</span><input type="date" value={r.from} max={r.to} onChange={(e) => set({ ...r, from: e.target.value })} /></label>
    <label className="field"><span>{t('To')}</span><input type="date" value={r.to} min={r.from} onChange={(e) => set({ ...r, to: e.target.value })} /></label></div>
}

/** Cash flow (direct): every movement of cash, safe, petty cash and bank, by what was on the other side. */
export function CashFlow() {
  const { t, lang } = useT()
  const s = useSession()
  const tn = s.tenant!
  const [r, setR] = useState({ from: monthStart(), to: today() })
  const [data, setData] = useState<{ opening: number; closing: number; rows: { activity: string; code: string; name_en: string; name_ar: string; amount: number }[] } | null>(null)
  const [err, setErr] = useState<string | null>(null)
  useEffect(() => {
    rpc<typeof data>('fin_cash_flow', { p_tenant: tn.id, p_from: r.from, p_to: r.to, p_branch: null }).then((x) => { setData(x); setErr(null) }).catch((e) => { setData(null); setErr(t(keyOf(e))) })
  }, [tn.id, r, t])
  const m = (v: number) => fmt(v, tn, lang)
  const groups = ['operating', 'investing', 'financing'] as const
  const label = { operating: 'Operating activities', investing: 'Investing activities', financing: 'Financing activities' }
  return (
    <div className="stack">
      <Range r={r} set={setR} />
      {err && <p className="error" role="alert">{err}</p>}
      {data && <div className="panel"><table className="list compact"><tbody>
        <tr><td><b>{t('Cash at the start')}</b></td><td className="num"><b>{m(data.opening)}</b></td></tr>
        {groups.map((g) => { const rows = data.rows.filter((x) => x.activity === g); const sum = rows.reduce((a, x) => a + x.amount, 0)
          return [<tr key={g} className="sub-h-row"><td><b>{t(label[g])}</b></td><td className="num"><b>{m(sum)}</b></td></tr>,
            ...rows.map((x) => <tr key={g + x.code}><td className="indent">{x.code} · {rn(x.name_en, x.name_ar)}</td><td className="num">{m(x.amount)}</td></tr>)] })}
        <tr><td><b>{t('Cash at the end')}</b></td><td className="num"><b>{m(data.closing)}</b></td></tr>
      </tbody></table>
      <p className="muted small">{t('Cash includes the drawer, the safe, petty cash and the bank. When one entry moves cash against several accounts, the cash is shared between them in proportion.')}</p></div>}
    </div>
  )
}

/** One CSV line into cells: the separator inside quotes is part of the value ("1,250.00"). */
function splitCsv(line: string, sep: string): string[] {
  const out: string[] = []
  let cur = '', quoted = false
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]
    if (quoted) { if (ch !== '"') cur += ch; else if (line[i + 1] === '"') { cur += '"'; i++ } else quoted = false }
    else if (ch === '"') quoted = true
    else if (ch === sep) { out.push(cur.trim()); cur = '' }
    else cur += ch
  }
  out.push(cur.trim())
  return out
}
const DATE_CELL = /^(\d{4}-\d{2}-\d{2}|\d{1,2}\/\d{1,2}\/\d{2,4})/
/** "2026-11-19…" or day/month/year → ISO date; null when it is not a real day. */
function isoDate(v: string): string | null {
  let out = v.slice(0, 10)
  if (!/^\d{4}-/.test(v)) { const [a, b, c] = v.split(/[/ ]/); out = `${c.length === 2 ? `20${c}` : c}-${b.padStart(2, '0')}-${a.padStart(2, '0')}` }
  const dt = new Date(`${out}T00:00:00Z`)
  return !Number.isNaN(dt.getTime()) && dt.toISOString().slice(0, 10) === out ? out : null
}
/** What makes two statement lines "the same line": day, amount and the bank's text. */
const lineKey = (date: string, amount: number, ref: string | null | undefined) => `${date}|${amount}|${(ref ?? '').trim().toLowerCase()}`

/** Bank reconciliation: import the bank's CSV, match to the ledger (same amount, within 3 days), see what is open on each side. */
export function BankRec() {
  const { t, lang } = useT()
  const s = useSession()
  const tn = s.tenant!
  const d = tn.currency_decimals
  const all = useCashAccounts()
  const accs = useMemo(() => all.filter((a) => !['cash', 'ar', 'inventory', 'vat_input', 'prepaid', 'employee_advances'].includes(a.system_key ?? '')), [all])
  const [acc, setAcc] = useState('')
  const [asOf, setAsOf] = useState(today())
  const [data, setData] = useState<{ book_balance: number; statement_total: number; matched: number; unmatched_statement: { id: string; line_date: string; description: string | null; amount: number }[]; unmatched_book: { id: number; date: string; entry_no: number; memo: string | null; reference: string | null; amount: number }[] } | null>(null)
  const approval = useApproval()
  const confirm = useConfirm()
  const [msg, setMsg] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const setError = approval.setError
  useEffect(() => { if (!acc && accs.length) setAcc((accs.find((a) => a.system_key === 'bank') ?? accs[0]).id) }, [accs, acc])
  const load = useCallback(async () => {
    if (!acc) return
    try { setData(await rpc<typeof data>('bank_reconciliation', { p_tenant: tn.id, p_account: acc, p_as_of: asOf })) } catch (e) { setError(t(keyOf(e))) }
  }, [tn.id, acc, asOf, t, setError])
  useEffect(() => { void load() }, [load])
  const accName = (id: string) => { const a = accs.find((x) => x.id === id); return a ? `${a.code} · ${rn(a.name_en, a.name_ar)}` : '' }

  async function importCsv(f: File) {
    // date, description, amount  — or date, description, debit, credit (money out, money in)
    if (busy) return
    setMsg(null); setError(null)
    if (!acc) { setError(t('Choose the bank account first')); return }
    const raw = (await f.text()).split(/\r?\n/).filter((l) => l.trim())
    const sample = raw.find((l) => DATE_CELL.test(l.replace(/^"/, ''))) ?? ''
    const sep = sample.includes('\t') ? '\t' : sample.split(';').length > 2 ? ';' : ','
    const cells = raw.map((l) => splitCsv(l, sep)).filter((c) => DATE_CELL.test(c[0] ?? ''))
    if (!cells.length) { setError(t('No lines with a date were found in this file.')); return }
    const lines: { date: string; description: string; amount: number }[] = []
    let unreadable = 0
    for (const c of cells) {
      const date = isoDate(c[0])
      const amount = c.length >= 4 ? toMinor(c[3] || '0', d) - toMinor(c[2] || '0', d) : toMinor(c[2] || '0', d)
      if (!date || !Number.isFinite(amount)) { unreadable++; continue }
      if (amount !== 0) lines.push({ date, description: c[1] ?? '', amount })
    }
    // a line that cannot be read must not vanish from the reconciliation
    if (unreadable) { setError(t('{n} lines have a date or an amount that cannot be read. Correct the file and import it again; nothing was imported.', { n: unreadable })); return }
    if (!lines.length) { setError(t('No lines with an amount were found in this file.')); return }
    setBusy(true)
    try {
      // lines already imported for the same days: importing a statement twice must not double it
      const days = lines.map((l) => l.date).sort()
      const have = new Map<string, number>()
      for (let from = 0; ; from += 1000) {
        const { data: old, error } = await supabase.from('bank_statement_lines').select('line_date, amount, description, reference').eq('tenant_id', tn.id).eq('account_id', acc)
          .gte('line_date', days[0]).lte('line_date', days[days.length - 1]).order('id').range(from, from + 999)
        if (error) throw error
        for (const r of old ?? []) { const k = lineKey(r.line_date, r.amount, r.reference ?? r.description); have.set(k, (have.get(k) ?? 0) + 1) }
        if ((old ?? []).length < 1000) break
      }
      // two identical lines in one file are two real movements, so compare by count
      const fresh: typeof lines = []
      for (const l of lines) { const k = lineKey(l.date, l.amount, l.description); const n = have.get(k) ?? 0; if (n > 0) have.set(k, n - 1); else fresh.push(l) }
      const skipped = lines.length - fresh.length
      if (!fresh.length) { setMsg(t('Nothing new to import: all {n} lines were already imported.', { n: skipped })); return }
      if (!(await confirm({ title: t('Import {n} bank lines?', { n: fresh.length }), confirmLabel: t('Import'),
        body: <>{accName(acc)}{skipped > 0 && <> · {t('{n} lines already imported will be skipped', { n: skipped })}</>}<br />{t('Imported lines cannot be removed here.')}</> }))) return
      const r = await approval.run(() => rpc<{ imported: number; matched: number }>('import_bank_lines', { p_tenant: tn.id, p_account: acc, p_lines: fresh }))
      if (r) {
        setMsg(t('{i} lines imported, {m} matched automatically', { i: r.imported, m: r.matched }) + (skipped > 0 ? ` · ${t('{n} already imported, skipped', { n: skipped })}` : ''))
        await load()
      }
    } catch (e) { setError(t(keyOf(e))) } finally { setBusy(false) }
  }
  async function match(line: { id: string; line_date: string; amount: number }, jl: string) {
    const book = data?.unmatched_book.find((b) => String(b.id) === jl)
    if (!(await confirm({ title: t('Match this bank line to entry #{n}?', { n: book?.entry_no ?? '' }), body: `${line.line_date} · ${fmt(line.amount, tn, lang)} — ${t('A match cannot be undone here.')}`, confirmLabel: t('Match') }))) return
    const r = await approval.run(() => rpc('bank_match', { p_line: line.id, p_journal_line: Number(jl) }).then(() => true))
    if (r) await load()
  }
  const m = (v: number) => fmt(v, tn, lang)
  return (
    <div className="stack">
      <div className="row wrap">
        <label className="field"><span>{t('Account')}</span><select id="br-acc" value={acc} onChange={(e) => { setMsg(null); setAcc(e.target.value) }}>{accs.map((a) => <option key={a.id} value={a.id}>{a.code} · {rn(a.name_en, a.name_ar)}</option>)}</select></label>
        <label className="field"><span>{t('As of')}</span><input id="br-asof" type="date" value={asOf} onChange={(e) => setAsOf(e.target.value)} /></label>
        {s.can('finance.journal') && <label className={`button ${busy ? 'disabled' : ''}`}><Upload size={16} />{t('Import bank statement (CSV)')}<input id="br-file" type="file" accept=".csv,.txt" hidden disabled={busy} onChange={(e) => { const f = e.target.files?.[0]; if (f) void importCsv(f); e.target.value = '' }} /></label>}
      </div>
      <p className="muted small">{t('CSV columns: date, description, amount (+ in, − out) — or date, description, money out, money in.')}</p>
      {msg && <p className="success" role="status">{msg}</p>}{approval.error && <p className="error" role="alert">{approval.error}</p>}
      {data && <>
        <div className="mini-kpis"><div><span>{t('Ledger balance')}</span><b>{m(data.book_balance)}</b></div><div><span>{t('Imported statement total')}</span><b>{m(data.statement_total)}</b></div><div><span>{t('Matched lines')}</span><b>{data.matched}</b></div></div>
        <div className="grid2">
          <section className="panel"><header><h2>{t('On the statement, not in the books')}</h2></header>
            {data.unmatched_statement.length === 0 ? <p className="success">{t('Nothing open')}</p> : <div className="table-wrap"><table className="list compact"><tbody>{data.unmatched_statement.map((x) => (
              <tr key={x.id}><td>{x.line_date}</td><td>{x.description}</td><td className="num">{num(x.amount, d)}</td>
                <td>{s.can('finance.journal') && <select aria-label={t('Match to')} defaultValue="" onChange={(e) => { const v = e.currentTarget.value; e.currentTarget.value = ''; if (v) void match(x, v) }}><option value="">{t('Match to…')}</option>
                  {data.unmatched_book.filter((b) => b.amount === x.amount).map((b) => <option key={b.id} value={b.id}>#{b.entry_no} · {b.date} · {b.reference ?? b.memo}</option>)}</select>}</td></tr>))}</tbody></table></div>}
            <p className="muted small">{t('Bank charges or interest found here are booked as an expense or a journal, then matched.')}</p></section>
          <section className="panel"><header><h2>{t('In the books, not yet on the statement')}</h2></header>
            {data.unmatched_book.length === 0 ? <p className="success">{t('Nothing open')}</p> : <div className="table-wrap"><table className="list compact"><tbody>{data.unmatched_book.slice(0, 100).map((x) => (
              <tr key={x.id}><td>{x.date}</td><td>#{x.entry_no} · {x.reference ?? x.memo}</td><td className="num">{num(x.amount, d)}</td></tr>))}</tbody></table></div>}</section>
        </div></>}
      {approval.dialog}
      {confirm.element}
    </div>
  )
}

/** Petty cash: balance and movements; top up from the bank or the safe. Spending is recorded under Expenses → paid from petty cash. */
export function Petty() {
  const { t, lang } = useT()
  const s = useSession()
  const tn = s.tenant!
  const dec = tn.currency_decimals
  const accs = useCashAccounts()
  const petty = accs.find((a) => a.system_key === 'petty_cash')
  const approval = useApproval()
  const confirm = useConfirm()
  const [r, setR] = useState({ from: monthStart(), to: today() })
  const [rows, setRows] = useState<{ entry_date: string; entry_no: number | null; memo: string | null; debit: number | null; credit: number | null; balance: number }[]>([])
  const [f, setF] = useState({ amount: '', from: 'bank', note: '' })
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState<string | null>(null)
  const setError = approval.setError
  const pettyId = petty?.id
  const load = useCallback(async () => {
    if (!pettyId) return
    try { setRows(await rpc('fin_ledger', { p_tenant: tn.id, p_account: pettyId, p_from: r.from, p_to: r.to })) } catch (e) { setError(t(keyOf(e))) }
  }, [tn.id, pettyId, r, t, setError])
  useEffect(() => { void load() }, [load])
  async function topup() {
    if (busy) return
    setDone(null)
    const amount = toMinor(f.amount, dec)
    if (!Number.isFinite(amount) || amount <= 0) { setError(t('Enter a valid amount')); return }
    if (!(await confirm({ title: t('Move {amount} to petty cash?', { amount: fmt(amount, tn, lang) }), confirmLabel: t('Top up petty cash'),
      body: `${f.from === 'bank' ? t('The money is taken from the bank.') : t('The money is taken from the safe.')} ${t('It is posted to the ledger and cannot be undone here.')}` }))) return
    setBusy(true)
    const x = await approval.run(() => rpc('petty_topup', { p: { tenant_id: tn.id, branch_id: s.branch!.id, amount, from: f.from, note: f.note.trim() || null } }))
    setBusy(false)
    if (x !== null) { setF({ ...f, amount: '', note: '' }); setDone(t('Petty cash topped up by {amount}.', { amount: fmt(amount, tn, lang) })); await load() }
  }
  const bal = rows.length ? rows[rows.length - 1].balance : null
  // the first row is the balance brought forward, not a movement
  const moves = rows.filter((x) => x.entry_no != null)
  return (
    <div className="stack">
      <div className="row wrap"><Range r={r} set={setR} />{bal != null && <div className="kpi2 slim"><span className="kpi2-label">{t('Petty cash balance')}</span><b className="kpi2-value">{fmt(bal, tn, lang)}</b></div>}</div>
      {s.can('payables.pay') && <form className="card row wrap" onSubmit={(e) => { e.preventDefault(); void topup() }}>
        <label className="field"><span>{t('Top up')} ({tn.currency})</span><input id="pc-amount" inputMode="decimal" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} /></label>
        <label className="field"><span>{t('From')}</span><select id="pc-from" value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })}><option value="bank">{t('Bank')}</option><option value="cash_safe">{t('Safe')}</option></select></label>
        <label className="field"><span>{t('Note')}</span><input id="pc-note" value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} /></label>
        <button className="primary" disabled={!f.amount.trim() || busy}>{t('Top up petty cash')}</button></form>}
      {approval.error && <p className="error" role="alert">{approval.error}</p>}
      {done && <p className="success" role="status">{done}</p>}
      {moves.length === 0 ? <Empty title={t('No petty cash movements in this period')} hint={t('Record spending under Expenses, paid from petty cash.')} /> : (
        <div className="table-wrap"><table className="list compact"><thead><tr><th>{t('Date')}</th><th>{t('Entry')}</th><th>{t('Description')}</th><th className="num">{t('In')}</th><th className="num">{t('Out')}</th><th className="num">{t('Balance')}</th></tr></thead>
          <tbody>{rows.map((x, i) => <tr key={i} className={x.entry_no == null ? 'st-sec' : ''}><td>{x.entry_date}</td><td>{x.entry_no != null ? `#${x.entry_no}` : ''}</td><td>{x.entry_no == null ? t('Opening balance') : x.memo}</td><td className="num">{x.debit ? num(x.debit, dec) : ''}</td>
            <td className="num">{x.credit ? num(x.credit, dec) : ''}</td><td className="num">{num(x.balance, dec)}</td></tr>)}</tbody></table></div>)}
      {approval.dialog}
      {confirm.element}
    </div>
  )
}

interface Centre { id: string; code: string; name: string; name_ar: string | null; branch_id: string | null; is_active: boolean }

/** Cost centres: one per branch is applied automatically to every posting of that branch; others can be chosen on expenses. */
export function CostCenters() {
  const { t, lang } = useT()
  const nameOf = useName()
  const s = useSession()
  const tn = s.tenant!
  const confirm = useConfirm()
  const [rows, setRows] = useState<Centre[]>([])
  const [f, setF] = useState({ code: '', name: '', name_ar: '', branch_id: '' })
  const [sel, setSel] = useState('')
  const [r, setR] = useState({ from: monthStart(), to: today() })
  const [pl, setPl] = useState<{ section: string; code: string; name_en: string; name_ar: string; amount: number }[]>([])
  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [edit, setEdit] = useState<null | { id: string; code: string; name: string; name_ar: string; branch_id: string }>(null)
  const [editErr, setEditErr] = useState<string | null>(null)
  const canManage = s.can('finance.manage')
  const load = useCallback(async () => {
    const { data, error } = await supabase.from('cost_centers').select('*').eq('tenant_id', tn.id).order('code')
    if (error) { setErr(t(keyOf(error))); return }
    setRows((data ?? []) as Centre[])
  }, [tn.id, t])
  useEffect(() => { void load() }, [load])
  useEffect(() => {
    if (!sel) return
    rpc<typeof pl>('fin_income_statement_cc', { p_tenant: tn.id, p_from: r.from, p_to: r.to, p_cost_center: sel }).then(setPl).catch((e) => { setPl([]); setErr(t(keyOf(e))) })
  }, [tn.id, sel, r, t])
  async function add() {
    if (busy) return
    setBusy(true); setErr(null)
    const { error } = await supabase.from('cost_centers').insert({ tenant_id: tn.id, code: f.code.trim(), name: f.name.trim(), name_ar: f.name_ar.trim() || null, branch_id: f.branch_id || null })
    setBusy(false)
    if (error) setErr(t(keyOf(error))); else { setF({ code: '', name: '', name_ar: '', branch_id: '' }); await load() }
  }
  async function saveEdit(e: React.FormEvent) {
    e.preventDefault()
    if (!edit || busy) return
    if (!edit.code.trim() || !edit.name.trim()) { setEditErr(t('Fill in the required fields')); return }
    setBusy(true); setEditErr(null)
    const { error } = await supabase.from('cost_centers').update({ code: edit.code.trim(), name: edit.name.trim(), name_ar: edit.name_ar.trim() || null, branch_id: edit.branch_id || null }).eq('id', edit.id)
    setBusy(false)
    if (error) setEditErr(t(keyOf(error))); else { setEdit(null); await load() }
  }
  async function toggle(c: Centre) {
    if (c.is_active && !(await confirm({ title: t('Deactivate {name}?', { name: `${c.code} · ${nameOf(c)}` }), body: t('It will no longer be offered on expenses or applied to its branch. Its past figures stay.'), confirmLabel: t('Deactivate'), danger: true }))) return
    setErr(null)
    const { error } = await supabase.from('cost_centers').update({ is_active: !c.is_active }).eq('id', c.id)
    if (error) setErr(t(keyOf(error))); else await load()
  }
  const cur = rows.find((x) => x.id === sel)
  const income = pl.filter((x) => ['revenue', 'other_income'].includes(x.section)).reduce((a, x) => a + Number(x.amount), 0)
  const cost = pl.filter((x) => !['revenue', 'other_income'].includes(x.section)).reduce((a, x) => a + Number(x.amount), 0)
  return (
    <div className="stack">
      {canManage && <form className="card row wrap" onSubmit={(e) => { e.preventDefault(); void add() }}>
        <label className="field"><span>{t('Code')}</span><input id="cc-code" value={f.code} onChange={(e) => setF({ ...f, code: e.target.value })} placeholder="HW" /></label>
        <label className="field"><span>{t('Name')}</span><input id="cc-name" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></label>
        <label className="field"><span>{t('Name (Arabic)')}</span><input id="cc-name-ar" dir="rtl" value={f.name_ar} onChange={(e) => setF({ ...f, name_ar: e.target.value })} /></label>
        <label className="field"><span>{t('Branch (applied automatically)')}</span><select id="cc-branch" value={f.branch_id} onChange={(e) => setF({ ...f, branch_id: e.target.value })}><option value="">—</option>{s.branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select></label>
        <button className="primary" disabled={!f.code.trim() || !f.name.trim() || busy}>{t('Add cost centre')}</button></form>}
      {err && <p className="error" role="alert">{err}</p>}
      {rows.length === 0 ? <Empty title={t('No cost centres yet')} hint={t('Give each branch or department a cost centre to see its own profit and loss.')} /> : (
        <div className="row wrap">{rows.map((x) => <button key={x.id} className={`chipbtn ${sel === x.id ? 'on' : ''} ${x.is_active ? '' : 'off'}`} onClick={() => setSel(x.id)}>{x.code} · {nameOf(x)}</button>)}</div>)}
      {cur && <>
        <div className="row between wrap">
          <span><b>{cur.code} · {nameOf(cur)}</b>{cur.branch_id && <span className="muted small"> · {s.branches.find((b) => b.id === cur.branch_id)?.name}</span>}{!cur.is_active && <> <span className="pill">{t('Inactive')}</span></>}</span>
          {canManage && <span className="row"><button className="ghost small" id="cc-edit" onClick={() => { setEditErr(null); setEdit({ id: cur.id, code: cur.code, name: cur.name, name_ar: cur.name_ar ?? '', branch_id: cur.branch_id ?? '' }) }}>{t('Edit')}</button>
            <button className="ghost small" id="cc-toggle" onClick={() => void toggle(cur)}>{cur.is_active ? t('Deactivate') : t('Reactivate')}</button></span>}
        </div>
        <Range r={r} set={setR} />
        <div className="panel"><table className="list compact"><tbody>{pl.map((x) => <tr key={x.code}><td>{x.code} · {rn(x.name_en, x.name_ar)}</td><td className="num">{num(Number(x.amount), tn.currency_decimals)}</td></tr>)}
          <tr><td><b>{t('Profit of this cost centre')}</b></td><td className="num"><b>{fmt(income - cost, tn, lang)}</b></td></tr></tbody></table></div></>}
      {edit && (
        <Modal title={t('Edit cost centre')} onClose={() => setEdit(null)}>
          <form className="stack" onSubmit={saveEdit}>
            <label className="field"><span>{t('Code')}</span><input id="cce-code" required value={edit.code} onChange={(e) => setEdit({ ...edit, code: e.target.value })} /></label>
            <label className="field"><span>{t('Name')}</span><input id="cce-name" required value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} /></label>
            <label className="field"><span>{t('Name (Arabic)')}</span><input id="cce-name-ar" dir="rtl" value={edit.name_ar} onChange={(e) => setEdit({ ...edit, name_ar: e.target.value })} /></label>
            <label className="field"><span>{t('Branch (applied automatically)')}</span><select id="cce-branch" value={edit.branch_id} onChange={(e) => setEdit({ ...edit, branch_id: e.target.value })}><option value="">—</option>{s.branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select></label>
            {editErr && <p className="error" role="alert">{editErr}</p>}
            <div className="row end"><button type="button" className="ghost" onClick={() => setEdit(null)}>{t('Cancel')}</button><button className="primary" disabled={busy}>{t('Save')}</button></div>
          </form>
        </Modal>)}
      {confirm.element}
    </div>
  )
}
