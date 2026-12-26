import { BankRec, CashFlow, CostCenters, Petty } from './accounting/Treasury'
import JSZip from 'jszip'
import { CheckCircle2, Download, FilePlus2, Lock, LockOpen, RotateCcw, ShieldAlert, ShieldCheck } from 'lucide-react'
import { Fragment, useCallback, useEffect, useMemo, useState } from 'react'
import { QuickAdd } from '../components/QuickAdd'
import { Empty, Modal, useApproval } from '../components/ui'
import { dateLocale, dateSpan, loc, rn, useName, useT } from '../lib/i18n'
import { fmt, num as plain, toMinor } from '../lib/money'

/** Display figures with thousands separators; CSV exports use plain() so Excel reads them as numbers. */
const num = (v: number, d: number) => new Intl.NumberFormat('en', { minimumFractionDigits: d, maximumFractionDigits: d }).format(v / 10 ** d)
import { downloadCsv, toCsv } from '../lib/reports'
import { useSession } from '../lib/session'
import { allRows, parseError, rpc, supabase } from '../lib/supabase'
import { taxLabel } from '../lib/tax'
import { monthStart, today } from '../lib/tz'
import type { Supplier } from '../lib/types'

interface Account { id: string; code: string; name_en: string; name_ar: string; type: string; section: string; system_key: string | null; is_system: boolean; is_active: boolean; parent_id?: string | null; description?: string | null }
interface Verify { entries: number; first_entry: number | null; last_entry: number | null; hash_mismatches: number; chain_breaks: number; numbering_gaps: number; unbalanced_entries: number; total_debit: number; total_credit: number; problem_entries: number[]; last_hash: string | null; checked_at: string }
interface Line { id: number; account_id: string; debit: number; credit: number; customer_id: string | null; supplier_id: string | null; branch_id: string | null }
interface Entry { id: number; entry_no: number; entry_date: string; source_type: string; source_id: string | null; memo: string | null; reference: string | null; hash: string; prev_hash: string | null; created_at: string; created_by: string | null; approved_by: string | null; reversal_of: number | null; journal_lines: Line[] }
interface Draft { id: string; entry_date: string; memo: string; reference: string | null; total: number; status: string; created_by: string; created_at: string; lines: { account_id: string; debit?: number; credit?: number }[]; review_note: string | null }
interface Expense { id: string; entry_date: string; description: string; amount: number; vat: number; total: number; paid_from: string; reference: string | null; account_id: string; voided_at: string | null; void_reason: string | null }

const SECTION: Record<string, string> = {
  current_asset: 'Current assets', non_current_asset: 'Non-current assets', contra_asset: 'Accumulated depreciation',
  current_liability: 'Current liabilities', non_current_liability: 'Non-current liabilities', equity: 'Equity',
  revenue: 'Revenue', other_income: 'Other income', cogs: 'Cost of sales', operating_expense: 'Operating expenses', other_expense: 'Other expenses',
}
const SOURCE: Record<string, string> = {
  sale: 'Sale', refund: 'Refund', cancel: 'Cancellation', collection: 'Collection', payment_link: 'Payment link', shift_variance: 'Cash over/short',
  stock_adjustment: 'Stock adjustment', stock_receipt: 'Goods received', goods_receipt: 'Goods received', manual: 'Manual journal', reversal: 'Reversal',
  expense: 'Expense', expense_void: 'Voided expense', supplier_payment: 'Supplier payment', opening: 'Opening balance',
}
/** Every account that holds money: the drawer, the safe, petty cash and the bank. */
const CASH_KEYS = ['cash', 'cash_safe', 'petty_cash', 'bank']
/** A plain message for a failed save or load (translated by the caller). */
const keyOf = (e: unknown) => { const p = parseError(e); return p.kind === 'message' ? p.message : 'Not allowed' }
const aName = (a: Pick<Account, 'name_en' | 'name_ar'>) => rn(a.name_en, a.name_ar)
/** First day of the last finished month: the only kind of month that can be closed. */
const lastMonthStart = () => { const [y, m] = monthStart().split('-').map(Number); return m === 1 ? `${y - 1}-12-01` : `${y}-${String(m - 1).padStart(2, '0')}-01` }

function useAccounts(tenantId: string) {
  const { t } = useT()
  const [accounts, setAccounts] = useState<Account[]>([])
  const [error, setError] = useState<string | null>(null)
  const load = useCallback(async () => {
    const { data, error: e } = await supabase.from('accounts').select('*').eq('tenant_id', tenantId).order('code')
    if (e) { setError(t(keyOf(e))); return }
    setError(null); setAccounts((data ?? []) as Account[])
  }, [tenantId, t])
  useEffect(() => { void load() }, [load])
  return { accounts, reload: load, error }
}

/** Audit-ready accounting: verifiable ledger, maker-checker journals, statements, periods and an exportable audit pack. */
export default function Accounting() {
  const { t } = useT()
  const s = useSession()
  const tabs = [
    { id: 'overview', label: 'Overview', show: s.can('finance.view') },
    { id: 'journal', label: 'Journal', show: s.can('finance.view') || s.can('finance.journal') },
    { id: 'statements', label: 'Statements', show: s.can('finance.view') },
    { id: 'ledger', label: 'Account ledger', show: s.can('finance.view') },
    { id: 'arap', label: 'Receivables & payables', show: s.can('finance.view') || s.can('payables.pay') },
    { id: 'expenses', label: 'Expenses', show: s.can('expenses.create') || s.can('finance.view') },
    { id: 'accounts', label: 'Chart of accounts', show: s.can('finance.view') || s.can('finance.manage') },
    { id: 'cashflow', label: 'Cash flow', show: s.can('finance.view') },
    { id: 'bank', label: 'Bank reconciliation', show: s.can('finance.view') },
    { id: 'petty', label: 'Petty cash', show: s.can('finance.view') || s.can('payables.pay') },
    { id: 'costcenters', label: 'Cost centres', show: s.can('finance.view') },
    { id: 'periods', label: 'Periods', show: s.can('finance.view') },
  ].filter((x) => x.show)
  const [tab, setTab] = useState(tabs[0]?.id ?? 'expenses')
  return (
    <div className="page">
      <div className="tabs">{tabs.map((x) => <button key={x.id} className={tab === x.id ? 'on' : ''} onClick={() => setTab(x.id)}>{t(x.label)}</button>)}</div>
      {tab === 'overview' && <Overview go={setTab} />}
      {tab === 'journal' && <Journal />}
      {tab === 'statements' && <Statements />}
      {tab === 'ledger' && <Ledger />}
      {tab === 'arap' && <ArAp />}
      {tab === 'expenses' && <Expenses />}
      {tab === 'accounts' && <Accounts />}
      {tab === 'periods' && <Periods />}
      {tab === 'cashflow' && <CashFlow />}
      {tab === 'bank' && <BankRec />}
      {tab === 'petty' && <Petty />}
      {tab === 'costcenters' && <CostCenters />}
    </div>
  )
}

// ---------------------------------------------------------------- overview
function Overview({ go }: { go: (tab: string) => void }) {
  const { t, lang } = useT()
  const s = useSession()
  const tn = s.tenant!
  const tax = taxLabel(tn)
  const { accounts } = useAccounts(tn.id)
  const [v, setV] = useState<Verify | null>(null)
  const [busy, setBusy] = useState(false)
  const [tb, setTb] = useState<{ account_id: string; closing: number }[]>([])
  const [vat, setVat] = useState<number | null>(null)
  const [drafts, setDrafts] = useState(0)
  const [closed, setClosed] = useState(false)
  const [msg, setMsg] = useState<string | null>(null)
  const [err, setErr] = useState<string | null>(null)
  // the running month cannot be closed, so the checklist is about the month that just ended
  const period = lastMonthStart()
  const verify = useCallback(async () => {
    setBusy(true)
    try { setV(await rpc<Verify>('verify_ledger', { p_tenant: tn.id })) } catch (e) { setErr(t(keyOf(e))) } finally { setBusy(false) }
  }, [tn.id, t])
  useEffect(() => {
    const fail = (e: unknown) => setErr(t(keyOf(e)))
    void verify()
    rpc<{ account_id: string; closing: number }[]>('fin_trial_balance', { p_tenant: tn.id, p_from: monthStart(), p_to: today(), p_branch: null }).then(setTb).catch(fail)
    rpc<{ net_vat: number }>('fin_vat_return', { p_tenant: tn.id, p_from: monthStart(), p_to: today() }).then((x) => setVat(x.net_vat)).catch(fail)
    void supabase.from('journal_drafts').select('id', { count: 'exact', head: true }).eq('tenant_id', tn.id).eq('status', 'draft').then(({ count, error }) => { if (error) fail(error); else setDrafts(count ?? 0) })
    void supabase.from('fiscal_periods').select('period_start').eq('tenant_id', tn.id).eq('period_start', period).then(({ data, error }) => { if (error) fail(error); else setClosed((data ?? []).length > 0) })
  }, [tn.id, verify, period, t])

  const ok = v && v.hash_mismatches + v.chain_breaks + v.numbering_gaps + v.unbalanced_entries === 0
  // balances by what the account is for, not by its code: a business may renumber its chart
  const keyById = useMemo(() => new Map(accounts.map((a) => [a.id, a.system_key])), [accounts])
  const balOf = (keys: string[]) => tb.reduce((a, r) => (keys.includes(keyById.get(r.account_id) ?? '') ? a + Number(r.closing) : a), 0)
  const cashBank = balOf(CASH_KEYS)
  const m = (x: number) => fmt(x, tn, lang)
  const [py, pm] = period.split('-').map(Number)
  const periodName = new Date(py, pm - 1, 1).toLocaleDateString(loc(lang), { month: 'long', year: 'numeric' })

  async function auditPack() {
    setMsg(t('Preparing audit pack…'))
    try { await buildAuditPack(tn.id, tn.name, tn.currency_decimals, v); setMsg(t('Audit pack downloaded')) } catch (e) { setMsg(null); setErr(t(keyOf(e))) }
  }

  return (
    <div className="acc-overview">
      {err && <p className="error" role="alert">{err}</p>}
      <section className={`panel integrity ${ok ? 'ok' : v ? 'bad' : ''}`}>
        <header>
          <div className="row">{ok ? <ShieldCheck size={26} /> : <ShieldAlert size={26} />}
            <div><h2>{v ? (ok ? t('Ledger verified') : t('Ledger problems found')) : t('Checking ledger…')}</h2>
              <p className="muted small">{t('Every entry is numbered without gaps and sealed with a SHA-256 hash chained to the previous entry.')}</p></div></div>
          <button onClick={() => void verify()} disabled={busy}>{busy ? t('Please wait…') : t('Verify again')}</button>
        </header>
        {v && (
          <dl className="checks">
            <div><dt>{t('Entries')}</dt><dd>{v.entries}{v.first_entry ? ` · JV-${v.first_entry} → JV-${v.last_entry}` : ''}</dd></div>
            <div className={v.hash_mismatches ? 'bad' : ''}><dt>{t('Altered entries')}</dt><dd>{v.hash_mismatches}</dd></div>
            <div className={v.chain_breaks ? 'bad' : ''}><dt>{t('Chain breaks')}</dt><dd>{v.chain_breaks}</dd></div>
            <div className={v.numbering_gaps ? 'bad' : ''}><dt>{t('Numbering gaps')}</dt><dd>{v.numbering_gaps}</dd></div>
            <div className={v.unbalanced_entries ? 'bad' : ''}><dt>{t('Unbalanced entries')}</dt><dd>{v.unbalanced_entries}</dd></div>
            <div><dt>{t('Debits = credits')}</dt><dd>{num(v.total_debit, tn.currency_decimals)} = {num(v.total_credit, tn.currency_decimals)}</dd></div>
            <div className="span-all"><dt>{t('Latest hash')}</dt><dd className="mono">{v.last_hash ? `${v.last_hash.slice(0, 24)}…` : '—'}</dd></div>
          </dl>
        )}
        {v && !ok && <p className="error">{t('Problem entries')}: {v.problem_entries.map((n) => `JV-${n}`).join(', ')}</p>}
      </section>

      <div className="acc-kpis">
        <button className="kpi2" onClick={() => go('ledger')}><span className="kpi2-label">{t('Cash and bank')}</span><b className="kpi2-value">{m(cashBank)}</b></button>
        <button className="kpi2" onClick={() => go('arap')}><span className="kpi2-label">{t('Receivables')}</span><b className="kpi2-value">{m(balOf(['ar']))}</b></button>
        <button className="kpi2" onClick={() => go('arap')}><span className="kpi2-label">{t('Payables')}</span><b className="kpi2-value">{m(Math.max(0, -balOf(['ap'])))}</b></button>
        <button className="kpi2" onClick={() => go('statements')}><span className="kpi2-label">{vat != null && vat < 0 ? t('{tax} refundable this month', { tax }) : t('{tax} due this month', { tax })}</span><b className="kpi2-value">{vat == null ? '…' : m(Math.abs(vat))}</b></button>
      </div>

      <section className="panel">
        <header><h2>{t('Month-end checklist')} <span className="muted small">· {periodName}</span></h2><span className={`pill ${closed ? '' : 'warn'}`}>{closed ? t('Closed') : t('Open')}</span></header>
        <ul className="checklist">
          <li className={ok ? 'done' : ''}><CheckCircle2 size={18} />{t('Ledger verifies with no breaks')}</li>
          <li className={drafts === 0 ? 'done' : ''}><CheckCircle2 size={18} />{drafts === 0 ? t('No draft journals waiting') : t('{n} draft journals waiting for approval', { n: drafts })}
            {drafts > 0 && <button className="link" onClick={() => go('journal')}>{t('Review')}</button>}</li>
          <li><CheckCircle2 size={18} />{t('Review the exceptions report and the cash over/short')}</li>
          <li className={closed ? 'done' : ''}><CheckCircle2 size={18} />{t('Close the period so nothing can be posted into it')}
            {!closed && s.can('finance.close') && <button className="link" onClick={() => go('periods')}>{t('Close')}</button>}</li>
        </ul>
        <div className="row end">
          {msg && <span className="muted small">{msg}</span>}
          <button className="primary" onClick={() => void auditPack()}><Download size={17} />{t('Download audit pack')}</button>
        </div>
      </section>
    </div>
  )
}

async function buildAuditPack(tenantId: string, name: string, d: number, v: Verify | null) {
  const n = (x: number) => (x / 10 ** d).toFixed(d)
  const [acc, ent, aud, tb] = await Promise.all([
    supabase.from('accounts').select('*').eq('tenant_id', tenantId).order('code'),
    allRows<Entry>((a, b) => supabase.from('journal_entries').select('*, journal_lines(*)').eq('tenant_id', tenantId).order('entry_no').range(a, b)),
    allRows<Record<string, unknown>>((a, b) => supabase.from('audit_log').select('*').eq('tenant_id', tenantId).order('id').range(a, b)),
    rpc<Array<{ code: string; name_en: string; opening: number; debit: number; credit: number; closing: number }>>('fin_trial_balance', { p_tenant: tenantId, p_from: '1900-01-01', p_to: today(), p_branch: null }),
  ])
  // an audit pack with a file missing must not look complete
  const bad = acc.error ?? ent.error ?? aud.error
  if (bad) throw bad
  const entries = ent.data ?? [], audit = aud.data ?? []
  // numbers are gapless, so the last one says how many there must be
  const cut = entries.length && entries.length !== entries[entries.length - 1].entry_no - entries[0].entry_no + 1
  if (cut) throw new Error('The audit pack is incomplete. Try again.')
  const accounts = (acc.data ?? []) as Account[]
  const byId = new Map(accounts.map((a) => [a.id, a]))
  const lines: Record<string, unknown>[] = []
  for (const e of entries) for (const l of e.journal_lines.sort((a, b) => a.id - b.id)) {
    lines.push({ entry_no: e.entry_no, entry_date: e.entry_date, source: e.source_type, memo: e.memo ?? '', reference: e.reference ?? '',
      account_code: byId.get(l.account_id)?.code, account_name: byId.get(l.account_id)?.name_en, debit: n(l.debit), credit: n(l.credit),
      branch_id: l.branch_id ?? '', customer_id: l.customer_id ?? '', supplier_id: l.supplier_id ?? '', created_at: e.created_at,
      created_by: e.created_by ?? '', approved_by: e.approved_by ?? '', reversal_of: e.reversal_of ?? '', prev_hash: e.prev_hash ?? '', hash: e.hash })
  }
  const zip = new JSZip()
  zip.file('journal_lines.csv', toCsv(lines))
  zip.file('trial_balance.csv', toCsv(tb.map((r) => ({ code: r.code, account: r.name_en, opening: n(r.opening), debit: n(r.debit), credit: n(r.credit), closing: n(r.closing) }))))
  zip.file('chart_of_accounts.csv', toCsv(accounts.map((a) => ({ code: a.code, name_en: a.name_en, name_ar: a.name_ar, type: a.type, section: a.section, system: a.is_system, active: a.is_active }))))
  zip.file('audit_log.csv', toCsv(audit.map((r) => ({ ...r, meta: JSON.stringify(r.meta) }))))
  zip.file('verification.json', JSON.stringify(v, null, 2))
  zip.file('README.txt', [
    `Z Trust audit pack · ${name} · generated ${new Date().toISOString()}`, `${entries.length} journal entries · ${lines.length} lines · ${audit.length} audit log rows`, '',
    'journal_lines.csv  every posted line with its entry number, source document, approver and hash',
    'trial_balance.csv  all-time trial balance (debits equal credits)',
    'chart_of_accounts.csv, audit_log.csv (discounts, refunds, cancellations, approvals, period close/reopen)', '',
    'Hash chain: each entry hash = SHA-256 of prev_hash|tenant|entry_no|entry_date|source|source_id|memo|reference|approved_by|reversal_of|created_at(UTC)|lines',
    'where lines = account_id:debit:credit:branch:customer:supplier joined by ";" in posting order.',
    'Entry numbers are gapless; posted entries and lines cannot be edited or deleted; corrections are reversing entries or credit notes.',
  ].join('\n'))
  const blob = await zip.generateAsync({ type: 'blob' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a'); a.href = url; a.download = `z-trust-audit-pack-${today()}.zip`; a.click()
  setTimeout(() => URL.revokeObjectURL(url), 2000)
}

// ---------------------------------------------------------------- journal
function Journal() {
  const { t } = useT()
  const s = useSession()
  const tn = s.tenant!
  const d = tn.currency_decimals
  const me = s.session?.user.id
  const { accounts, error: accErr } = useAccounts(tn.id)
  const byId = useMemo(() => new Map(accounts.map((a) => [a.id, a])), [accounts])
  const aname = (id: string) => { const a = byId.get(id); return a ? `${a.code} · ${aName(a)}` : '…' }
  const [from, setFrom] = useState(monthStart()); const [to, setTo] = useState(today())
  const [entries, setEntries] = useState<Entry[]>([])
  const [inPeriod, setInPeriod] = useState(0)
  const [drafts, setDrafts] = useState<Draft[]>([])
  const [open, setOpen] = useState<number | null>(null)
  const [people, setPeople] = useState<Record<string, string>>({})
  const [form, setForm] = useState<null | { mode: 'new' | 'edit' | 'copy'; draft?: Draft }>(null)
  const [reverse, setReverse] = useState<Entry | null>(null)
  const [reject, setReject] = useState<Draft | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [note, setNote] = useState<string | null>(null)
  const approval = useApproval()
  const canView = s.can('finance.view')

  const load = useCallback(async () => {
    const [e, dr, mb] = await Promise.all([
      canView ? supabase.from('journal_entries').select('*, journal_lines(*)', { count: 'exact' }).eq('tenant_id', tn.id).gte('entry_date', from).lte('entry_date', to).order('entry_no', { ascending: false }).limit(300) : Promise.resolve({ data: [], error: null, count: 0 }),
      supabase.from('journal_drafts').select('*').eq('tenant_id', tn.id).neq('status', 'posted').order('status').order('created_at', { ascending: false }).limit(300),
      supabase.from('memberships').select('user_id, display_name').eq('tenant_id', tn.id),
    ])
    const bad = e.error ?? dr.error
    setErr(bad ? t(keyOf(bad)) : null)
    if (!e.error) { setEntries((e.data ?? []) as Entry[]); setInPeriod(e.count ?? 0) }
    if (!dr.error) setDrafts((dr.data ?? []) as Draft[])
    const m: Record<string, string> = {}; for (const x of mb.data ?? []) m[x.user_id] = x.display_name; setPeople(m)
  }, [tn.id, from, to, canView, t])
  useEffect(() => { void load() }, [load])

  async function post(dr: Draft) {
    setNote(null)
    const r = await approval.run((pin) => rpc<number>('post_journal_draft', { p_id: dr.id, p_pin: pin ?? null }))
    if (r !== null) { setNote(t('Journal posted.')); await load() }
  }
  const pending = drafts.filter((x) => x.status === 'draft')
  const rejected = drafts.filter((x) => x.status === 'rejected')
  // a reversal points at the entry's internal id; people know entries by their JV number
  const noOf = useMemo(() => new Map(entries.map((e) => [e.id, e.entry_no])), [entries])
  const lineText = (dr: Draft) => dr.lines.map((l) => `${aname(l.account_id)} ${l.debit ? 'Dr ' + num(l.debit, d) : 'Cr ' + num(l.credit ?? 0, d)}`).join(' / ')

  return (
    <div className="stack">
      {(err || accErr) && <p className="error" role="alert">{err ?? accErr}</p>}
      {pending.length > 0 && (
        <section className="panel warn-panel">
          <header><h2>{t('Waiting for approval')} <span className="badge-count">{pending.length}</span></h2></header>
          <div className="table-wrap"><table className="list">
            <thead><tr><th>{t('Date')}</th><th>{t('Description')}</th><th>{t('Prepared by')}</th><th className="num">{t('Amount')}</th><th /></tr></thead>
            <tbody>{pending.map((dr) => (
              <tr key={dr.id}><td>{dr.entry_date}</td><td>{dr.memo}{dr.reference ? <span className="muted small"> · {dr.reference}</span> : null}
                <div className="muted small">{lineText(dr)}</div></td>
                <td>{people[dr.created_by] ?? '…'}</td><td className="num">{num(dr.total, d)}</td>
                <td className="row end">{dr.created_by === me && s.can('finance.journal') && <button className="ghost small" onClick={() => setForm({ mode: 'edit', draft: dr })}>{t('Edit')}</button>}
                  {s.can('finance.post') && <button className="ghost small" onClick={() => setReject(dr)}>{t('Reject')}</button>}
                  <button className="primary small" onClick={() => void post(dr)}>{t('Approve and post')}</button></td></tr>))}</tbody>
          </table></div>
          {approval.error && <p className="error" role="alert">{approval.error}</p>}
          <p className="muted small">{t('The person who prepared a journal cannot post it. Another approver enters their PIN.')}</p>
        </section>
      )}
      {note && <p className="success" role="status">{note}</p>}
      <div className="filters">
        <label className="field"><span>{t('From')}</span><input id="jv-from" type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
        <label className="field"><span>{t('To')}</span><input id="jv-to" type="date" value={to} onChange={(e) => setTo(e.target.value)} /></label>
        <div className="grow" />
        {s.can('finance.journal') && <button className="primary" onClick={() => setForm({ mode: 'new' })}><FilePlus2 size={17} />{t('New journal entry')}</button>}
      </div>
      {!canView ? null : entries.length === 0 ? <Empty title={t('No journal entries in this period')} /> : (
        <div className="table-wrap"><table className="list jv">
          <thead><tr><th>{t('No.')}</th><th>{t('Date')}</th><th>{t('Source')}</th><th>{t('Description')}</th><th className="num">{t('Amount')}</th><th>{t('Hash')}</th></tr></thead>
          <tbody>{entries.map((e) => {
            const total = e.journal_lines.reduce((a, l) => a + l.debit, 0)
            return (
              <Fragment key={e.id}>
                <tr tabIndex={0} onClick={() => setOpen(open === e.id ? null : e.id)} onKeyDown={(k) => { if (k.key === 'Enter') setOpen(open === e.id ? null : e.id) }} className={open === e.id ? 'open' : ''}>
                  <td className="mono">JV-{e.entry_no}</td><td>{e.entry_date}</td>
                  <td><span className={`pill src-${e.source_type}`}>{t(SOURCE[e.source_type] ?? e.source_type)}</span></td>
                  <td>{e.memo}{e.reference && <span className="muted small"> · {e.reference}</span>}{e.reversal_of && <span className="muted small"> · {t('reverses')}{noOf.has(e.reversal_of) ? ` JV-${noOf.get(e.reversal_of)}` : ''}</span>}</td>
                  <td className="num">{num(total, d)}</td><td className="mono muted small">{e.hash?.slice(0, 10)}</td>
                </tr>
                {open === e.id && (
                  <tr className="jv-detail"><td colSpan={6}>
                    <table className="list compact"><tbody>{[...e.journal_lines].sort((a, b) => a.id - b.id).map((l) => (
                      <tr key={l.id}><td className={l.credit ? 'indent' : ''}>{aname(l.account_id)}</td><td className="num">{l.debit ? num(l.debit, d) : ''}</td><td className="num">{l.credit ? num(l.credit, d) : ''}</td></tr>))}</tbody></table>
                    <div className="row between wrap small muted">
                      <span>{t('Posted')} {new Date(e.created_at).toLocaleString(dateLocale())} · {people[e.created_by ?? ''] ?? t('System')}{e.approved_by ? ` · ${t('Approved by')} ${people[e.approved_by] ?? '…'}` : ''}</span>
                      {e.source_type === 'manual' && s.can('finance.post') && <button className="ghost small" onClick={() => setReverse(e)}><RotateCcw size={15} />{t('Reverse')}</button>}
                    </div>
                  </td></tr>)}
              </Fragment>)
          })}</tbody>
        </table></div>
      )}
      {canView && inPeriod > entries.length && <p className="amber-note" role="status">{t('Showing the newest {n} of {total}. Narrow the dates to see older ones.', { n: entries.length, total: inPeriod })}</p>}
      {rejected.length > 0 && (
        <details className="panel" open={rejected.some((x) => x.created_by === me)}><summary>{t('Rejected journals')}</summary>
          <div className="table-wrap"><table className="list compact">
            <tbody>{rejected.map((x) => <tr key={x.id}><td>{x.entry_date}</td><td>{x.memo}<div className="muted small">{lineText(x)}</div></td>
              <td className="num">{num(x.total, d)}</td><td><span className="bad">{x.review_note}</span></td>
              <td>{s.can('finance.journal') && <button className="ghost small" onClick={() => setForm({ mode: 'copy', draft: x })}>{t('Correct and resubmit')}</button>}</td></tr>)}</tbody>
          </table></div>
        </details>)}
      {form && <JournalForm accounts={accounts} mode={form.mode} draft={form.draft} onClose={() => setForm(null)}
        onSaved={async () => { setNote(form.mode === 'edit' ? t('Draft updated.') : t('Draft saved.')); setForm(null); await load() }} />}
      {reverse && <ReasonDialog title={`${t('Reverse')} JV-${reverse.entry_no}`} date onClose={() => setReverse(null)}
        onSubmit={async (reason, date) => { await rpc('reverse_entry', { p_entry: reverse.id, p_date: date, p_reason: reason }); setReverse(null); await load() }} />}
      {reject && <ReasonDialog title={t('Reject journal')} onClose={() => setReject(null)}
        onSubmit={async (reason) => { await rpc('reject_journal_draft', { p_id: reject.id, p_note: reason }); setReject(null); await load() }} />}
      {approval.dialog}
    </div>
  )
}

/** Asks why (and optionally for which date) before something that stays in the books. A failure is shown here, with what was typed kept. */
function ReasonDialog({ title, date, hint, confirmLabel, danger, onSubmit, onClose }: {
  title: string; date?: boolean; hint?: string; confirmLabel?: string; danger?: boolean; onSubmit: (reason: string, date: string) => Promise<void>; onClose: () => void
}) {
  const { t } = useT()
  const [reason, setReason] = useState(''); const [dt, setDt] = useState(today())
  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  async function go(e: React.FormEvent) {
    e.preventDefault()
    if (!reason.trim() || busy) return
    setBusy(true); setErr(null)
    try { await onSubmit(reason.trim(), dt) } catch (x) { setErr(t(keyOf(x))) } finally { setBusy(false) }
  }
  return (
    <Modal title={title} onClose={onClose}>
      <form className="stack" onSubmit={go}>
        {hint && <p className="muted small">{hint}</p>}
        {date && <label className="field"><span>{t('Date')}</span><input id="rd-date" type="date" value={dt} onChange={(e) => setDt(e.target.value)} /></label>}
        <label className="field"><span>{t('Reason (required)')}</span><input id="rd-reason" autoFocus value={reason} onChange={(e) => setReason(e.target.value)} /></label>
        {err && <p className="error" role="alert">{err}</p>}
        <div className="row end"><button type="button" className="ghost" onClick={onClose}>{t('Cancel')}</button><button className={danger ? 'danger' : 'primary'} disabled={!reason.trim() || busy}>{confirmLabel ?? t('Confirm')}</button></div>
      </form>
    </Modal>
  )
}

/** New journal, the preparer's edit of a draft still waiting, or a new draft started from a rejected one. */
function JournalForm({ accounts, mode, draft, onClose, onSaved }: { accounts: Account[]; mode: 'new' | 'edit' | 'copy'; draft?: Draft; onClose: () => void; onSaved: () => void }) {
  const { t } = useT()
  const s = useSession()
  const d = s.tenant!.currency_decimals
  const blank = { account_id: '', debit: '', credit: '' }
  const [f, setF] = useState({ date: draft?.entry_date ?? today(), memo: draft?.memo ?? '', reference: draft?.reference ?? '' })
  const [lines, setLines] = useState(() => {
    const from = (draft?.lines ?? []).map((l) => ({ account_id: l.account_id, debit: l.debit ? plain(l.debit, d) : '', credit: l.credit ? plain(l.credit, d) : '' }))
    return from.length >= 2 ? from : [...from, ...Array.from({ length: 2 - from.length }, () => ({ ...blank }))]
  })
  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const amt = (v: string) => (v.trim() ? toMinor(v, d) : 0)
  const dr = lines.reduce((a, l) => a + (amt(l.debit) || 0), 0), cr = lines.reduce((a, l) => a + (amt(l.credit) || 0), 0)
  const set = (i: number, p: Partial<(typeof lines)[number]>) => setLines((cur) => cur.map((l, j) => (j === i ? { ...l, ...p } : l)))
  const active = accounts.filter((a) => a.is_active)
  async function save(e: React.FormEvent) {
    e.preventDefault()
    if (busy) return
    setErr(null)
    const out: { account_id: string; debit?: number; credit?: number }[] = []
    for (const l of lines) {
      if (!l.account_id && !l.debit.trim() && !l.credit.trim()) continue
      const de = amt(l.debit), c = amt(l.credit)
      if (!Number.isFinite(de) || !Number.isFinite(c) || de < 0 || c < 0) { setErr(t('Enter a valid amount')); return }
      if (!l.account_id) { setErr(t('Choose an account on every line')); return }
      if (de === 0 && c === 0) continue
      out.push(de ? { account_id: l.account_id, debit: de } : { account_id: l.account_id, credit: c })
    }
    setBusy(true)
    try {
      await rpc('save_journal_draft', { p: { id: mode === 'edit' ? draft?.id : null, tenant_id: s.tenant!.id, branch_id: s.branch?.id ?? null, entry_date: f.date, memo: f.memo.trim(), reference: f.reference.trim(), lines: out } })
      onSaved()
    } catch (x) { setErr(t(keyOf(x))); setBusy(false) }
  }
  return (
    <Modal title={mode === 'edit' ? t('Edit journal entry') : mode === 'copy' ? t('Correct and resubmit') : t('New journal entry')} onClose={onClose} wide>
      <form className="stack" onSubmit={save}>
        {mode === 'copy' && draft?.review_note && <p className="amber-note">{t('Rejected because: {reason}', { reason: draft.review_note })}</p>}
        <div className="grid2">
          <label className="field"><span>{t('Date')}</span><input id="jf-date" type="date" required value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} /></label>
          <label className="field"><span>{t('Reference (document number)')}</span><input id="jf-ref" value={f.reference} onChange={(e) => setF({ ...f, reference: e.target.value })} /></label>
          <label className="field span2"><span>{t('Description')}</span><input id="jf-memo" required value={f.memo} onChange={(e) => setF({ ...f, memo: e.target.value })} placeholder={t('e.g. Opening balances, monthly depreciation, accrued rent')} /></label>
        </div>
        <div className="table-wrap"><table className="list">
          <thead><tr><th>{t('Account')}</th><th className="num">{t('Debit')}</th><th className="num">{t('Credit')}</th><th /></tr></thead>
          <tbody>{lines.map((l, i) => (
            <tr key={i}>
              <td><select id={`jf-acc-${i}`} aria-label={t('Account')} style={{ minInlineSize: 170 }} value={l.account_id} onChange={(e) => set(i, { account_id: e.target.value })}><option value="">—</option>
                {active.map((a) => <option key={a.id} value={a.id}>{a.code} · {aName(a)}</option>)}</select></td>
              <td><input id={`jf-dr-${i}`} className="qty-in" aria-label={t('Debit')} inputMode="decimal" value={l.debit} onChange={(e) => set(i, { debit: e.target.value, credit: e.target.value ? '' : l.credit })} /></td>
              <td><input id={`jf-cr-${i}`} className="qty-in" aria-label={t('Credit')} inputMode="decimal" value={l.credit} onChange={(e) => set(i, { credit: e.target.value, debit: e.target.value ? '' : l.debit })} /></td>
              <td>{lines.length > 2 && <button type="button" className="icon" aria-label={t('Remove')} onClick={() => setLines(lines.filter((_, j) => j !== i))}>✕</button>}</td>
            </tr>))}</tbody>
          <tfoot><tr><td><button type="button" className="ghost small" onClick={() => setLines([...lines, { ...blank }])}>{t('Add line')}</button></td>
            <td className="num"><b>{num(dr, d)}</b></td><td className="num"><b>{num(cr, d)}</b></td><td /></tr></tfoot>
        </table></div>
        <p className={dr === cr && dr > 0 ? 'success' : 'muted'}>{dr === cr && dr > 0 ? t('Balanced') : t('Difference') + ': ' + num(Math.abs(dr - cr), d)}</p>
        <p className="muted small">{t('Saved as a draft. Another approver posts it; posted entries cannot be edited, only reversed.')}</p>
        {err && <p className="error" role="alert">{err}</p>}
        <div className="row end"><button type="button" className="ghost" onClick={onClose}>{t('Cancel')}</button><button className="primary" disabled={dr !== cr || dr === 0 || !f.memo.trim() || busy}>{t('Save draft')}</button></div>
      </form>
    </Modal>
  )
}

// ---------------------------------------------------------------- statements
interface VatReturn {
  sales: { rate: number; exempt: boolean; net: number; tax: number }[]; sales_net: number
  debit_notes_net: number; debit_notes_vat: number; other_output_vat: number; output_vat: number
  expenses_taxed: number; expenses_vat: number; bills_taxed: number; bills_vat: number; returns_net: number; returns_vat: number
  untaxed_purchases: number; other_input_vat: number; input_vat: number; net_vat: number
}
type StatementKind = 'pl' | 'bs' | 'tb' | 'vat'
function Statements() {
  const { t, lang } = useT()
  const s = useSession()
  const tn = s.tenant!
  const d = tn.currency_decimals
  const [kind, setKind] = useState<StatementKind>('pl')
  const [from, setFrom] = useState(monthStart()); const [to, setTo] = useState(today())
  const [branch, setBranch] = useState('')
  const [rows, setRows] = useState<Array<Record<string, unknown>>>([])
  const [vat, setVat] = useState<VatReturn | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const tax = taxLabel(tn)
  const TITLE: Record<StatementKind, string> = { pl: t('Income statement'), bs: t('Balance sheet'), tb: t('Trial balance'), vat: t('{tax} return', { tax }) }
  const name = (r: Record<string, unknown>) => rn(String(r.name_en ?? ''), r.name_ar == null ? null : String(r.name_ar))
  const n = (v: number) => num(v, d)
  const p = (v: number) => plain(v, d)

  useEffect(() => {
    setRows([]); setVat(null); setErr(null)
    const fail = (e: unknown) => setErr(t(keyOf(e)))
    if (kind === 'pl') rpc<Array<Record<string, unknown>>>('fin_income_statement', { p_tenant: tn.id, p_from: from, p_to: to, p_branch: branch || null }).then(setRows).catch(fail)
    if (kind === 'bs') rpc<Array<Record<string, unknown>>>('fin_balance_sheet', { p_tenant: tn.id, p_as_of: to }).then(setRows).catch(fail)
    if (kind === 'tb') rpc<Array<Record<string, unknown>>>('fin_trial_balance', { p_tenant: tn.id, p_from: from, p_to: to, p_branch: branch || null }).then(setRows).catch(fail)
    if (kind === 'vat') rpc<VatReturn>('fin_vat_return', { p_tenant: tn.id, p_from: from, p_to: to }).then(setVat).catch(fail)
  }, [kind, from, to, branch, tn.id, t])

  const sumOf = (secs: string[]) => rows.filter((r) => secs.includes(String(r.section))).reduce((a, r) => a + Number(r.amount ?? 0), 0)
  const block = (secs: string[]) => rows.filter((r) => secs.includes(String(r.section)))
  // each line of the return with its net amount and its tax; the totals are the ledger's
  const vatLines: { sec: string; label: string; net: number | null; tax: number; total?: boolean }[] = !vat ? [] : [
    ...vat.sales.map((x) => ({ sec: t('Sales'), net: x.net, tax: x.tax,
      label: Number(x.rate) > 0 ? t('Sales at {r}%', { r: Number(x.rate) }) : x.exempt ? t('Exempt sales') : t('Zero-rated sales') })),
    ...(vat.debit_notes_net || vat.debit_notes_vat ? [{ sec: t('Sales'), label: t('Debit notes to customers'), net: vat.debit_notes_net, tax: vat.debit_notes_vat }] : []),
    ...(vat.other_output_vat ? [{ sec: t('Sales'), label: t('Manual journals'), net: null, tax: vat.other_output_vat }] : []),
    { sec: t('Sales'), label: t('Output {tax}', { tax }), net: vat.sales_net + vat.debit_notes_net, tax: vat.output_vat, total: true },
    { sec: t('Purchases and expenses'), label: t('Supplier bills with {tax}', { tax }), net: vat.bills_taxed, tax: vat.bills_vat },
    { sec: t('Purchases and expenses'), label: t('Expenses with {tax}', { tax }), net: vat.expenses_taxed, tax: vat.expenses_vat },
    ...(vat.returns_net || vat.returns_vat ? [{ sec: t('Purchases and expenses'), label: t('Returned to suppliers'), net: -vat.returns_net, tax: -vat.returns_vat }] : []),
    ...(vat.untaxed_purchases ? [{ sec: t('Purchases and expenses'), label: t('Bills and expenses without {tax}', { tax }), net: vat.untaxed_purchases, tax: 0 }] : []),
    ...(vat.other_input_vat ? [{ sec: t('Purchases and expenses'), label: t('Manual journals'), net: null, tax: vat.other_input_vat }] : []),
    { sec: t('Purchases and expenses'), label: t('Input {tax}', { tax }), net: vat.bills_taxed + vat.expenses_taxed - vat.returns_net + vat.untaxed_purchases, tax: vat.input_vat, total: true },
  ]
  const exportRows = () => kind === 'tb'
    ? rows.map((r) => ({ code: r.code, account: name(r), opening: p(Number(r.opening)), debit: p(Number(r.debit)), credit: p(Number(r.credit)), closing: p(Number(r.closing)) }))
    : kind === 'vat' ? vatLines.map((x) => ({ section: x.sec, line: x.label, net: x.net == null ? '' : p(x.net), tax: p(x.tax) }))
    : rows.map((r) => ({ section: t(SECTION[String(r.section)] ?? String(r.section)), code: r.code, account: name(r), amount: p(Number(r.amount)) }))

  const Section = ({ title, secs, sign = 1 }: { title: string; secs: string[]; sign?: number }) => {
    const list = block(secs)
    if (!list.length) return null
    return (
      <>
        <tr className="st-sec"><td colSpan={2}>{title}</td></tr>
        {list.map((r) => <tr key={String(r.code)}><td className="indent"><span className="mono muted">{String(r.code)}</span> {name(r)}</td><td className="num">{n(sign * Number(r.amount))}</td></tr>)}
      </>
    )
  }
  const Total = ({ label, value, strong }: { label: string; value: number; strong?: boolean }) =>
    <tr className={`st-total ${strong ? 'strong' : ''}`}><td>{label}</td><td className="num">{n(value)}</td></tr>

  // products with a cost that do not track stock never move it to cost of sales: say so beside the profit instead of showing a margin that is too good
  const [uncosted, setUncosted] = useState(0)
  useEffect(() => {
    if (kind !== 'pl') return
    void supabase.from('items').select('id', { count: 'exact', head: true }).eq('tenant_id', tn.id).eq('is_active', true).eq('item_type', 'standard').eq('track_stock', false).eq('is_template', false).gt('cost', 0)
      .then(({ count }) => setUncosted(count ?? 0))
  }, [kind, tn.id])

  const revenue = sumOf(['revenue']), cogs = sumOf(['cogs']), opex = sumOf(['operating_expense']), oi = sumOf(['other_income']), oe = sumOf(['other_expense'])
  const gross = revenue - cogs, operating = gross - opex, net = operating + oi - oe
  const assets = sumOf(['current_asset', 'non_current_asset', 'contra_asset']), liab = sumOf(['current_liability', 'non_current_liability']), eq = sumOf(['equity'])

  return (
    <div className="stack">
      <div className="filters">
        <div className="seg">{(['pl', 'bs', 'tb', 'vat'] as const).map((k) =>
          <button key={k} className={kind === k ? 'on' : ''} onClick={() => setKind(k)}>{TITLE[k]}</button>)}</div>
        {kind !== 'bs' && <label className="field"><span>{t('From')}</span><input id="st-from" type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label>}
        <label className="field"><span>{kind === 'bs' ? t('As of') : t('To')}</span><input id="st-to" type="date" value={to} onChange={(e) => setTo(e.target.value)} /></label>
        {(kind === 'pl' || kind === 'tb') && s.branches.length > 1 && <label className="field"><span>{t('Branch')}</span>
          <select id="st-branch" value={branch} onChange={(e) => setBranch(e.target.value)}><option value="">{t('All branches')}</option>{s.branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select></label>}
        <button onClick={() => downloadCsv(`z-trust-${kind}-${from}-${to}.csv`, exportRows() as Record<string, unknown>[])}><Download size={16} />{t('Export CSV')}</button>
      </div>

      {err && <p className="error" role="alert">{err}</p>}
      <section className="panel statement">
        <header className="st-head"><div><h2>{TITLE[kind]}</h2>
          <p className="muted small">{lang === 'ar' && tn.name_ar ? tn.name_ar : tn.name} · {kind === 'bs' ? `${t('As of')} ${to}` : dateSpan(from, to, lang)} · {tn.currency}</p></div></header>
        {kind === 'pl' && (rows.length === 0 ? <Empty title={t('No activity in this period')} /> : (
          <table className="list st"><tbody>
            <Section title={t('Revenue')} secs={['revenue']} />
            <Section title={t('Cost of sales')} secs={['cogs']} />
            <Total label={`${t('Gross profit')}${revenue ? ` · ${Math.round((gross / revenue) * 1000) / 10}%` : ''}`} value={gross} />
            <Section title={t('Operating expenses')} secs={['operating_expense']} />
            <Total label={t('Operating profit')} value={operating} />
            <Section title={t('Other income')} secs={['other_income']} />
            <Section title={t('Other expenses')} secs={['other_expense']} />
            <Total label={t('Net profit')} value={net} strong />
          </tbody></table>))}
        {kind === 'pl' && rows.length > 0 && uncosted > 0 && <p id="pl-uncosted" className="amber-note" role="note">{t('{n} products have a cost but do not track stock, so their cost is not in cost of sales and the profit looks higher than it is. Turn on stock tracking for them, or give them a recipe.', { n: uncosted })}</p>}
        {kind === 'bs' && (rows.length === 0 ? <Empty title={t('No balances yet')} /> : (
          <table className="list st"><tbody>
            <Section title={t('Current assets')} secs={['current_asset']} />
            <Section title={t('Non-current assets')} secs={['non_current_asset', 'contra_asset']} />
            <Total label={t('Total assets')} value={assets} strong />
            <Section title={t('Current liabilities')} secs={['current_liability']} />
            <Section title={t('Non-current liabilities')} secs={['non_current_liability']} />
            <Total label={t('Total liabilities')} value={liab} />
            <Section title={t('Equity')} secs={['equity']} />
            <Total label={t('Total equity')} value={eq} />
            <Total label={t('Total liabilities and equity')} value={liab + eq} strong />
            <tr className={`st-check ${assets === liab + eq ? 'good' : 'bad'}`}><td colSpan={2}>{assets === liab + eq ? `✓ ${t('Balanced')}` : `✗ ${t('Out of balance by')} ${n(assets - liab - eq)}`}</td></tr>
          </tbody></table>))}
        {kind === 'tb' && (
          <div className="table-wrap"><table className="list st-tb">
            <thead><tr><th>{t('Account')}</th><th className="num">{t('Opening')}</th><th className="num">{t('Debit')}</th><th className="num">{t('Credit')}</th><th className="num">{t('Closing debit')}</th><th className="num">{t('Closing credit')}</th></tr></thead>
            <tbody>{rows.filter((r) => Number(r.opening) || Number(r.debit) || Number(r.credit) || Number(r.closing)).map((r) => (
              <tr key={String(r.code)}><td><span className="mono muted">{String(r.code)}</span> {name(r)}</td><td className="num">{n(Number(r.opening))}</td><td className="num">{n(Number(r.debit))}</td><td className="num">{n(Number(r.credit))}</td>
                <td className="num">{Number(r.closing) > 0 ? n(Number(r.closing)) : ''}</td><td className="num">{Number(r.closing) < 0 ? n(-Number(r.closing)) : ''}</td></tr>))}</tbody>
            <tfoot><tr className="st-total strong"><td>{t('Total')}</td><td /><td className="num">{n(rows.reduce((a, r) => a + Number(r.debit), 0))}</td><td className="num">{n(rows.reduce((a, r) => a + Number(r.credit), 0))}</td>
              <td className="num">{n(rows.reduce((a, r) => a + Math.max(0, Number(r.closing)), 0))}</td><td className="num">{n(rows.reduce((a, r) => a + Math.max(0, -Number(r.closing)), 0))}</td></tr></tfoot>
          </table></div>)}
        {kind === 'vat' && vat && (
          <><div className="table-wrap"><table className="list st" id="vat-return">
            <thead><tr><th /><th className="num">{t('Net')}</th><th className="num">{tax}</th></tr></thead>
            <tbody>{vatLines.map((x, i) => (
              <Fragment key={x.sec + x.label}>
                {vatLines[i - 1]?.sec !== x.sec && <tr className="st-sec"><td colSpan={3}>{x.sec}</td></tr>}
                <tr className={x.total ? 'st-total' : ''}><td className={x.total ? '' : 'indent'}>{x.label}</td><td className="num">{x.net == null ? '—' : n(x.net)}</td><td className="num">{n(x.tax)}</td></tr>
              </Fragment>))}
              <tr className="st-total strong"><td colSpan={2}>{vat.net_vat >= 0 ? t('{tax} payable', { tax }) : t('{tax} refundable', { tax })}</td><td className="num">{n(Math.abs(vat.net_vat))}</td></tr>
            </tbody></table></div>
            <p className="muted small">{t('Refunds are taken off. Purchases count on the date of the supplier bill, not the day the goods arrived. Check with your tax adviser which box each line belongs to.')}</p></>)}
      </section>
    </div>
  )
}

// ---------------------------------------------------------------- ledger
function Ledger() {
  const { t } = useT()
  const s = useSession()
  const tn = s.tenant!
  const d = tn.currency_decimals
  const { accounts, error: accErr } = useAccounts(tn.id)
  const [acc, setAcc] = useState('')
  const [from, setFrom] = useState(monthStart()); const [to, setTo] = useState(today())
  const [rows, setRows] = useState<Array<{ entry_no: number | null; entry_date: string; source_type: string; memo: string; reference: string | null; debit: number | null; credit: number | null; balance: number; party: string | null }>>([])
  const [err, setErr] = useState<string | null>(null)
  useEffect(() => { if (!acc && accounts.length) setAcc(accounts.find((a) => a.system_key === 'cash')?.id ?? accounts[0].id) }, [accounts, acc])
  useEffect(() => {
    if (!acc) return
    setErr(null)
    rpc<typeof rows>('fin_ledger', { p_tenant: tn.id, p_account: acc, p_from: from, p_to: to }).then(setRows).catch((e) => { setRows([]); setErr(t(keyOf(e))) })
  }, [acc, from, to, tn.id, t])
  const a = accounts.find((x) => x.id === acc)
  return (
    <div className="stack">
      <div className="filters">
        <label className="field grow"><span>{t('Account')}</span><select id="lg-acc" value={acc} onChange={(e) => setAcc(e.target.value)}>
          {accounts.map((x) => <option key={x.id} value={x.id}>{x.code} · {aName(x)}</option>)}</select></label>
        <label className="field"><span>{t('From')}</span><input id="lg-from" type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
        <label className="field"><span>{t('To')}</span><input id="lg-to" type="date" value={to} onChange={(e) => setTo(e.target.value)} /></label>
        <button onClick={() => downloadCsv(`ledger-${a?.code}-${from}-${to}.csv`, rows.map((r) => ({ entry: r.entry_no ? `JV-${r.entry_no}` : '', date: r.entry_date, source: r.source_type, description: r.memo, reference: r.reference ?? '', party: r.party ?? '', debit: r.debit ? plain(r.debit, d) : '', credit: r.credit ? plain(r.credit, d) : '', balance: plain(r.balance, d) })))}><Download size={16} />{t('Export CSV')}</button>
      </div>
      {(err || accErr) && <p className="error" role="alert">{err ?? accErr}</p>}
      <div className="table-wrap"><table className="list">
        <thead><tr><th>{t('Date')}</th><th>{t('No.')}</th><th>{t('Description')}</th><th>{t('Party')}</th><th className="num">{t('Debit')}</th><th className="num">{t('Credit')}</th><th className="num">{t('Balance')}</th></tr></thead>
        <tbody>{rows.map((r, i) => (
          <tr key={i} className={r.entry_no == null ? 'st-sec' : ''}><td>{r.entry_date}</td><td className="mono">{r.entry_no ? `JV-${r.entry_no}` : ''}</td>
            <td>{r.entry_no == null ? t('Opening balance') : <>{t(SOURCE[r.source_type] ?? r.source_type)} · {r.memo}</>}{r.reference && <span className="muted small"> · {r.reference}</span>}</td>
            <td>{r.party}</td><td className="num">{r.debit ? num(r.debit, d) : ''}</td><td className="num">{r.credit ? num(r.credit, d) : ''}</td><td className="num"><b>{num(r.balance, d)}</b></td></tr>))}</tbody>
      </table></div>
    </div>
  )
}

// ---------------------------------------------------------------- receivables & payables
function ArAp() {
  const { t, lang } = useT()
  const s = useSession()
  const tn = s.tenant!
  const d = tn.currency_decimals
  const [asOf, setAsOf] = useState(today())
  const [ar, setAr] = useState<AgingRow[]>([]); const [ap, setAp] = useState<AgingRow[]>([])
  const [pay, setPay] = useState<AgingRow | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [note, setNote] = useState<string | null>(null)
  const canView = s.can('finance.view')
  const load = useCallback(async () => {
    if (!canView) return
    try {
      setAr(await rpc<AgingRow[]>('fin_aging', { p_tenant: tn.id, p_kind: 'ar', p_as_of: asOf }))
      setAp(await rpc<AgingRow[]>('fin_aging', { p_tenant: tn.id, p_kind: 'ap', p_as_of: asOf }))
      setErr(null)
    } catch (e) { setErr(t(keyOf(e))) }
  }, [tn.id, asOf, canView, t])
  useEffect(() => { void load() }, [load])
  const Table = ({ rows, kind }: { rows: AgingRow[]; kind: 'ar' | 'ap' }) => rows.length === 0 ? <Empty title={kind === 'ar' ? t('No customer balances') : t('Nothing owed to suppliers')} /> : (
    <div className="table-wrap"><table className="list">
      <thead><tr><th>{kind === 'ar' ? t('Customer') : t('Supplier')}</th><th className="num">0–30</th><th className="num">31–60</th><th className="num">61–90</th><th className="num">90+</th><th className="num">{t('Total')}</th>{kind === 'ap' && <th />}</tr></thead>
      <tbody>{rows.map((r) => (
        <tr key={r.party_id ?? r.party}><td>{r.party}</td><td className="num">{r.d0_30 ? num(r.d0_30, d) : ''}</td><td className="num">{r.d31_60 ? num(r.d31_60, d) : ''}</td>
          <td className="num">{r.d61_90 ? num(r.d61_90, d) : ''}</td><td className={`num ${r.d90_plus ? 'bad' : ''}`}>{r.d90_plus ? num(r.d90_plus, d) : ''}</td><td className="num"><b>{num(r.total, d)}</b></td>
          {kind === 'ap' && <td>{s.can('payables.pay') && r.party_id && <button className="primary small" onClick={() => setPay(r)}>{t('Pay')}</button>}</td>}</tr>))}</tbody>
      <tfoot><tr className="st-total"><td>{t('Total')}</td><td className="num">{num(rows.reduce((a, r) => a + (r.d0_30 ?? 0), 0), d)}</td><td className="num">{num(rows.reduce((a, r) => a + (r.d31_60 ?? 0), 0), d)}</td>
        <td className="num">{num(rows.reduce((a, r) => a + (r.d61_90 ?? 0), 0), d)}</td><td className="num">{num(rows.reduce((a, r) => a + (r.d90_plus ?? 0), 0), d)}</td><td className="num"><b>{num(rows.reduce((a, r) => a + r.total, 0), d)}</b></td>{kind === 'ap' && <td />}</tr></tfoot>
    </table></div>)
  return (
    <div className="stack">
      <div className="filters"><label className="field"><span>{t('As of')}</span><input id="ag-asof" type="date" value={asOf} onChange={(e) => setAsOf(e.target.value)} /></label>
        <p className="muted small grow">{t('Aged by document date; payments settle the oldest items first.')}</p></div>
      {err && <p className="error" role="alert">{err}</p>}
      {note && <p className="success" role="status">{note}</p>}
      <section className="panel"><header><h2>{t('Receivables (customers owe us)')}</h2><b>{fmt(ar.reduce((a, r) => a + r.total, 0), tn, lang)}</b></header><Table rows={ar} kind="ar" /></section>
      <section className="panel"><header><h2>{t('Payables (we owe suppliers)')}</h2><b>{fmt(ap.reduce((a, r) => a + r.total, 0), tn, lang)}</b></header><Table rows={ap} kind="ap" /></section>
      {pay && <PayForm row={pay} onClose={() => setPay(null)} onDone={async () => { setNote(t('Payment to {name} recorded.', { name: pay.party })); setPay(null); await load() }} />}
    </div>
  )
}
interface AgingRow { party_id: string | null; party: string; total: number; d0_30: number | null; d31_60: number | null; d61_90: number | null; d90_plus: number | null }

/** Money from the drawer leaves the count of the open shift, so it needs one. */
function DrawerNote() {
  const { t } = useT()
  return <p className="muted small">{t('Paid from your own open shift, today. It lowers the cash expected in the drawer.')}</p>
}

function PayForm({ row, onClose, onDone }: { row: AgingRow; onClose: () => void; onDone: () => void }) {
  const { t, lang } = useT()
  const s = useSession()
  const tn = s.tenant!
  const d = tn.currency_decimals
  const [f, setF] = useState({ amount: plain(row.total, d), from: 'bank', reference: '', date: today() })
  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  async function save(e: React.FormEvent) {
    e.preventDefault()
    if (busy) return
    const amount = toMinor(f.amount, d)
    if (!Number.isFinite(amount) || amount <= 0) { setErr(t('Enter a valid amount')); return }
    setBusy(true); setErr(null)
    try {
      await rpc('pay_supplier', { p: { tenant_id: tn.id, branch_id: s.branch!.id, supplier_id: row.party_id, amount, paid_from: f.from, reference: f.reference.trim(), entry_date: f.date } })
      onDone()
    } catch (x) {
      // the database answers with the balance in minor units; say it as money
      const owed = /balance owed \((-?\d+)\)/.exec((x as Error).message ?? '')
      setErr(owed ? t('You can pay up to {v}: that is what is owed to this supplier.', { v: fmt(Number(owed[1]), tn, lang) }) : t(keyOf(x)))
      setBusy(false)
    }
  }
  return (
    <Modal title={`${t('Pay')} ${row.party}`} onClose={onClose}>
      <form className="stack" onSubmit={save}>
        <label className="field"><span>{t('Amount')} ({tn.currency})</span><input id="pay-sup-amount" inputMode="decimal" required value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} /></label>
        <div className="seg">{(['bank', 'cash_safe', 'cash'] as const).map((k) => <button type="button" key={k} className={f.from === k ? 'on' : ''} onClick={() => setF({ ...f, from: k })}>{t(PAID_FROM[k])}</button>)}</div>
        {f.from === 'cash' && <DrawerNote />}
        <label className="field"><span>{t('Transfer / cheque reference')}</span><input id="pay-sup-ref" value={f.reference} onChange={(e) => setF({ ...f, reference: e.target.value })} /></label>
        <label className="field"><span>{t('Date')}</span><input id="pay-sup-date" type="date" required value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} /></label>
        {err && <p className="error" role="alert">{err}</p>}
        <div className="row end"><button type="button" className="ghost" onClick={onClose}>{t('Cancel')}</button><button className="primary" disabled={busy}>{t('Record payment')}</button></div>
      </form>
    </Modal>
  )
}

// ---------------------------------------------------------------- expenses
const PAID_FROM: Record<string, string> = { cash: 'Cash drawer', cash_safe: 'Safe', petty_cash: 'Petty cash', bank: 'Bank', ap: 'Unpaid bill' }

function Expenses() {
  const { t, lang } = useT()
  const s = useSession()
  const tn = s.tenant!
  const d = tn.currency_decimals
  const tax = taxLabel(tn)
  const { accounts, reload: reloadAccounts, error: accErr } = useAccounts(tn.id)
  const [rows, setRows] = useState<Expense[]>([])
  const [shown, setShown] = useState(200)
  const [suppliers, setSuppliers] = useState<Supplier[]>([])
  const [open, setOpen] = useState(false)
  const [voiding, setVoiding] = useState<Expense | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [note, setNote] = useState<string | null>(null)
  const load = useCallback(async () => {
    // every row: the total under the list must be the total of all of them
    const { data, error } = await allRows<Expense>((a, b) => supabase.from('expenses').select('*').eq('tenant_id', tn.id).order('entry_date', { ascending: false }).order('created_at', { ascending: false }).order('id').range(a, b))
    if (error) { setErr(t(keyOf(error))); return }
    setErr(null); setRows(data ?? [])
  }, [tn.id, t])
  useEffect(() => {
    void load()
    void supabase.from('suppliers').select('*').eq('tenant_id', tn.id).eq('is_active', true).order('name').then(({ data, error }) => { if (error) setErr(t(keyOf(error))); else setSuppliers((data ?? []) as Supplier[]) })
  }, [load, tn.id, t])
  const expenseAccounts = accounts.filter((a) => a.is_active && ['operating_expense', 'other_expense', 'cogs', 'non_current_asset'].includes(a.section) && a.system_key !== 'inventory')
  const an = (id: string) => { const a = accounts.find((x) => x.id === id); return a ? aName(a) : '' }
  const canVoid = s.can('finance.post')
  // a voided expense stays on the list for the record, but it is no longer money spent
  const live = rows.filter((r) => !r.voided_at)
  const sum = (k: 'amount' | 'vat' | 'total') => live.reduce((a, r) => a + r[k], 0)
  return (
    <div className="stack">
      <div className="row between"><p className="muted small">{t('Every expense posts to the ledger with its input {tax} and payment source.', { tax })}</p>
        {s.can('expenses.create') && <button className="primary" onClick={() => { setNote(null); setOpen(true) }}><FilePlus2 size={17} />{t('Record expense')}</button>}</div>
      {(err || accErr) && <p className="error" role="alert">{err ?? accErr}</p>}
      {note && <p className="success" role="status">{note}</p>}
      {rows.length === 0 ? <Empty title={t('No expenses recorded')} /> : (
        <div className="table-wrap"><table className="list">
          <thead><tr><th>{t('Date')}</th><th>{t('Description')}</th><th>{t('Account')}</th><th>{t('Paid from')}</th><th className="num">{t('Net')}</th><th className="num">{tax}</th><th className="num">{t('Total')}</th>{canVoid && <th />}</tr></thead>
          <tbody>{rows.slice(0, shown).map((r) => <tr key={r.id} className={r.voided_at ? 'voided dim' : ''}><td>{r.entry_date}</td>
            <td><span className="void-text">{r.description}{r.reference && <span className="muted small"> · {r.reference}</span>}</span>
              {r.voided_at && <> <span className="pill cancelled">{t('Voided')}</span>{r.void_reason && <span className="muted small void-why"> {r.void_reason}</span>}</>}</td>
            <td>{an(r.account_id)}</td>
            <td>{t(PAID_FROM[r.paid_from] ?? r.paid_from)}</td>
            <td className="num">{num(r.amount, d)}</td><td className="num">{num(r.vat, d)}</td><td className="num"><b>{num(r.total, d)}</b></td>
            {canVoid && <td>{!r.voided_at && <button className="ghost small" id={`ex-void-${r.id}`} onClick={() => { setNote(null); setVoiding(r) }}>{t('Void')}</button>}</td>}</tr>)}</tbody>
          <tfoot><tr className="st-total"><td colSpan={4}>{t('Total')}{live.length !== rows.length && <span className="muted small"> · {t('voided expenses are not counted')}</span>}</td>
            <td className="num">{num(sum('amount'), d)}</td><td className="num">{num(sum('vat'), d)}</td><td className="num"><b>{num(sum('total'), d)}</b></td>{canVoid && <td />}</tr></tfoot>
        </table></div>)}
      {rows.length > shown && <div className="row wrap"><span className="muted small">{t('Showing the newest {n} of {total}. The total counts them all.', { n: shown, total: rows.length })}</span>
        <button onClick={() => setShown((x) => x + 200)}>{t('Load more')}</button></div>}
      {open && <ExpenseForm accounts={expenseAccounts} suppliers={suppliers} onAccount={() => void reloadAccounts()}
        onSupplier={(r) => setSuppliers((cur) => [...cur.filter((x) => x.id !== r.id), r].sort((a, b) => a.name.localeCompare(b.name)))}
        onClose={() => setOpen(false)} onSaved={async () => { setOpen(false); setNote(t('Expense recorded.')); await load() }} />}
      {voiding && <ReasonDialog title={t('Void expense')} confirmLabel={t('Void expense')} danger onClose={() => setVoiding(null)}
        hint={t('{what} ({amount}) will be reversed in the ledger today. The expense stays on the list, marked as voided.', { what: voiding.description, amount: fmt(voiding.total, tn, lang) })}
        onSubmit={async (reason) => { await rpc('void_expense', { p_id: voiding.id, p_reason: reason }); setVoiding(null); setNote(t('Expense voided.')); await load() }} />}
    </div>
  )
}

function ExpenseForm({ accounts, suppliers, onAccount, onSupplier, onClose, onSaved }: {
  accounts: Account[]; suppliers: Supplier[]; onAccount: () => void; onSupplier: (r: Supplier) => void; onClose: () => void; onSaved: () => void
}) {
  const { t } = useT()
  const nameOf = useName()
  const s = useSession()
  const tn = s.tenant!
  const d = tn.currency_decimals
  const tax = taxLabel(tn)
  const [f, setF] = useState({ account_id: accounts.find((a) => a.code === '6100')?.id ?? '', description: '', total: '', withVat: tn.vat_rate > 0, paid_from: 'bank', supplier_id: '', reference: '', date: today(), cost_center_id: '' })
  const [centers, setCenters] = useState<{ id: string; code: string; name: string; name_ar?: string | null }[]>([])
  // accounts added from this form show at once; the page's own list catches up in the background
  const [added, setAdded] = useState<Account[]>([])
  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    void supabase.from('cost_centers').select('id, code, name, name_ar').eq('tenant_id', tn.id).eq('is_active', true).order('code').then(({ data, error }) => { if (error) setErr(t(keyOf(error))); else setCenters(data ?? []) })
  }, [tn.id, t])
  // the form can open before the chart of accounts has arrived: choose the usual account as soon as it does
  const usual = accounts.find((a) => a.code === '6100')?.id
  useEffect(() => { if (usual) setF((cur) => (cur.account_id ? cur : { ...cur, account_id: usual })) }, [usual])
  const accs = useMemo(() => [...accounts, ...added.filter((a) => !accounts.some((x) => x.id === a.id))].sort((a, b) => a.code.localeCompare(b.code)), [accounts, added])
  const typed = f.total.trim() ? toMinor(f.total, d) : 0
  const gross = Number.isFinite(typed) ? typed : 0
  const vat = f.withVat ? Math.round((gross * tn.vat_rate) / (100 + tn.vat_rate)) : 0
  async function save(e: React.FormEvent) {
    e.preventDefault()
    if (busy) return
    setErr(null)
    if (!Number.isFinite(typed) || typed <= 0) { setErr(t('Enter a valid amount')); return }
    if (f.paid_from === 'ap' && !f.supplier_id) { setErr(t('Choose the supplier this bill is owed to')); return }
    setBusy(true)
    try {
      await rpc('record_expense', { p: { tenant_id: tn.id, branch_id: s.branch!.id, entry_date: f.date, account_id: f.account_id, description: f.description.trim(), amount: gross - vat, vat,
        paid_from: f.paid_from, supplier_id: f.supplier_id || null, reference: f.reference.trim(), cost_center_id: f.cost_center_id || null } })
      onSaved()
    } catch (x) { setErr(t(keyOf(x))); setBusy(false) }
  }
  const showCentre = centers.length > 0 || s.can('finance.manage')
  const showSupplier = f.paid_from === 'ap' || suppliers.length > 0 || s.can('suppliers.manage')
  return (
    <Modal title={t('Record expense')} onClose={onClose}>
      <form className="stack" onSubmit={save}>
        <div className="field"><span><label htmlFor="ex-acc">{t('Account')}</label></span>
          <div className="with-add">
            <select id="ex-acc" required value={f.account_id} onChange={(e) => setF({ ...f, account_id: e.target.value })}>
              <option value="">—</option>{accs.map((a) => <option key={a.id} value={a.id}>{a.code} · {aName(a)}</option>)}</select>
            <QuickAdd<Account> kind="expense_account" onCreated={(a) => { setAdded((cur) => [...cur, a]); setF((cur) => ({ ...cur, account_id: a.id })); onAccount() }} />
          </div></div>
        <label className="field"><span>{t('Description')}</span><input id="ex-desc" required value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} /></label>
        <div className="grid2">
          <label className="field"><span>{t('Total paid')} ({tn.currency})</span><input id="ex-total" inputMode="decimal" required value={f.total} onChange={(e) => setF({ ...f, total: e.target.value })} /></label>
          <label className="field"><span>{t('Date')}</span><input id="ex-date" type="date" required value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} /></label>
        </div>
        {tn.vat_rate > 0 && <label className="check"><input id="ex-vat" type="checkbox" checked={f.withVat} onChange={(e) => setF({ ...f, withVat: e.target.checked })} />{t('Includes {tax} {r}% (tax invoice received)', { tax, r: tn.vat_rate })}</label>}
        <p className="muted small">{t('Net')} {num(gross - vat, d)} · {tax} {num(vat, d)}</p>
        <div className="seg">{(['bank', 'cash_safe', 'cash', 'petty_cash', 'ap'] as const).map((k) => <button type="button" key={k} className={f.paid_from === k ? 'on' : ''} onClick={() => setF({ ...f, paid_from: k })}>{t(PAID_FROM[k])}</button>)}</div>
        {f.paid_from === 'cash' && <DrawerNote />}
        {showCentre && <div className="field"><span><label htmlFor="ex-cc">{t('Cost centre')}</label></span>
          <div className="with-add">
            <select id="ex-cc" value={f.cost_center_id} onChange={(e) => setF({ ...f, cost_center_id: e.target.value })}><option value="">{t('The branch\'s cost centre')}</option>{centers.map((c) => <option key={c.id} value={c.id}>{c.code} · {nameOf(c)}</option>)}</select>
            <QuickAdd<{ id: string; code: string; name: string; name_ar: string | null }> kind="cost_center" onCreated={(c) => { setCenters((cur) => [...cur, c].sort((a, b) => a.code.localeCompare(b.code))); setF((cur) => ({ ...cur, cost_center_id: c.id })) }} />
          </div></div>}
        {showSupplier && <div className="field"><span><label htmlFor="ex-sup">{t('Supplier')}{f.paid_from === 'ap' ? '' : ` (${t('optional')})`}</label></span>
          <div className="with-add">
            <select id="ex-sup" value={f.supplier_id} required={f.paid_from === 'ap'} onChange={(e) => setF({ ...f, supplier_id: e.target.value })}><option value="">—</option>{suppliers.map((x) => <option key={x.id} value={x.id}>{nameOf(x)}</option>)}</select>
            <QuickAdd<Supplier> kind="supplier" onCreated={(r) => { onSupplier(r); setF((cur) => ({ ...cur, supplier_id: r.id })) }} />
          </div></div>}
        <label className="field"><span>{t('Invoice / receipt number')}</span><input id="ex-ref" value={f.reference} onChange={(e) => setF({ ...f, reference: e.target.value })} /></label>
        {err && <p className="error" role="alert">{err}</p>}
        <div className="row end"><button type="button" className="ghost" onClick={onClose}>{t('Cancel')}</button><button className="primary" disabled={busy}>{t('Save')}</button></div>
      </form>
    </Modal>
  )
}

// ---------------------------------------------------------------- chart of accounts
function Accounts() {
  const { t, lang } = useT()
  const s = useSession()
  const tn = s.tenant!
  const { accounts, reload, error: loadErr } = useAccounts(tn.id)
  const [f, setF] = useState({ code: '', name_en: '', name_ar: '', section: 'operating_expense', parent_id: '' })
  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [rowErr, setRowErr] = useState<{ id: string; text: string } | null>(null)
  const [edit, setEdit] = useState<null | { id: string; code: string; name_en: string; name_ar: string; description: string }>(null)
  const [editErr, setEditErr] = useState<string | null>(null)
  const canManage = s.can('finance.manage')
  const typeOf: Record<string, string> = { current_asset: 'asset', non_current_asset: 'asset', contra_asset: 'asset', current_liability: 'liability', non_current_liability: 'liability',
    equity: 'equity', revenue: 'income', other_income: 'income', cogs: 'expense', operating_expense: 'expense', other_expense: 'expense' }
  async function add(e: React.FormEvent) {
    e.preventDefault()
    if (busy) return
    setBusy(true); setErr(null)
    const r = await supabase.from('accounts').insert({ tenant_id: tn.id, code: f.code.trim(), name_en: f.name_en.trim(), name_ar: f.name_ar.trim() || f.name_en.trim(), section: f.section, type: typeOf[f.section], parent_id: f.parent_id || null })
    setBusy(false)
    if (r.error) setErr(t(keyOf(r.error))); else { setF({ ...f, code: '', name_en: '', name_ar: '', parent_id: '' }); await reload() }
  }
  async function setActive(a: Account, on: boolean) {
    setRowErr(null)
    const { error } = await supabase.from('accounts').update({ is_active: on }).eq('id', a.id)
    if (error) setRowErr({ id: a.id, text: t(keyOf(error)) }); else await reload()
  }
  async function saveEdit(e: React.FormEvent) {
    e.preventDefault()
    if (!edit || busy) return
    if (!edit.name_en.trim()) { setEditErr(t('Fill in the required fields')); return }
    setBusy(true); setEditErr(null)
    const { error } = await supabase.from('accounts').update({ name_en: edit.name_en.trim(), name_ar: edit.name_ar.trim() || edit.name_en.trim(), description: edit.description.trim() || null }).eq('id', edit.id)
    setBusy(false)
    if (error) setEditErr(t(keyOf(error))); else { setEdit(null); await reload() }
  }
  const sections = Object.keys(SECTION)
  return (
    <div className="stack">
      {loadErr && <p className="error" role="alert">{loadErr}</p>}
      {sections.map((sec) => {
        // parents first, each followed by its sub-accounts (indented)
        const inSec = accounts.filter((a) => a.section === sec)
        const depth = (a: Account, n = 0): number => { const p = a.parent_id ? accounts.find((x) => x.id === a.parent_id) : null; return p && n < 6 ? depth(p, n + 1) : n }
        const path = (a: Account): string => { const p = a.parent_id ? accounts.find((x) => x.id === a.parent_id) : null; return (p ? path(p) + '/' : '') + a.code }
        const list = [...inSec].sort((a, b) => path(a).localeCompare(path(b)))
        if (!list.length) return null
        return (
          <section key={sec} className="panel">
            <header><h2>{t(SECTION[sec])}</h2><span className="muted small">{list.length}</span></header>
            <div className="table-wrap"><table className="list compact"><tbody>{list.map((a) => (
              <tr key={a.id} className={a.is_active ? '' : 'dim'}><td className="mono">{a.code}</td><td style={{ paddingInlineStart: `${depth(a) * 18 + 8}px` }}>{depth(a) > 0 ? '└ ' : ''}{aName(a)}<span className="muted small"> · {lang === 'ar' ? a.name_en : a.name_ar}</span>
                {a.description && <div className="muted small">{a.description}</div>}
                {rowErr?.id === a.id && <div className="error small" role="alert">{rowErr.text}</div>}</td>
                <td>{a.is_system ? <span className="pill">{t('System')}</span> : <span className="pill warn">{t('custom')}</span>}</td>
                <td className="num"><div className="row end">
                  {canManage && !a.is_system && <button className="ghost small" id={`acc-edit-${a.id}`} onClick={() => { setEditErr(null); setEdit({ id: a.id, code: a.code, name_en: a.name_en, name_ar: a.name_ar ?? '', description: a.description ?? '' }) }}>{t('Edit')}</button>}
                  {canManage && <label className="check"><input id={`acc-act-${a.id}`} type="checkbox" checked={a.is_active} onChange={(e) => void setActive(a, e.target.checked)} />{t('Active')}</label>}</div></td></tr>))}</tbody></table></div>
          </section>)
      })}
      {canManage && (
        <form className="panel grid2" onSubmit={add}>
          <h2 className="span2">{t('Add account')}</h2>
          <label className="field"><span>{t('Code')}</span><input id="na-code" required pattern="[0-9]{3,6}" value={f.code} onChange={(e) => setF({ ...f, code: e.target.value })} placeholder="6950" /></label>
          <label className="field"><span>{t('Statement section')}</span><select id="na-sec" value={f.section} onChange={(e) => setF({ ...f, section: e.target.value })}>{sections.map((x) => <option key={x} value={x}>{t(SECTION[x])}</option>)}</select></label>
          <label className="field"><span>{t('Name (English)')}</span><input id="na-en" required value={f.name_en} onChange={(e) => setF({ ...f, name_en: e.target.value })} /></label>
          <label className="field"><span>{t('Under (parent account)')}</span><select id="na-parent" value={f.parent_id} onChange={(e) => setF({ ...f, parent_id: e.target.value })}><option value="">—</option>
            {accounts.filter((a) => a.type === typeOf[f.section]).map((a) => <option key={a.id} value={a.id}>{a.code} · {aName(a)}</option>)}</select></label>
          <label className="field"><span>{t('Name (Arabic)')}</span><input id="na-ar" dir="rtl" value={f.name_ar} onChange={(e) => setF({ ...f, name_ar: e.target.value })} /></label>
          {err && <p className="error span2" role="alert">{err}</p>}
          <div className="row end span2"><button className="primary" disabled={busy}>{t('Add account')}</button></div>
        </form>)}
      {edit && (
        <Modal title={`${t('Edit account')} ${edit.code}`} onClose={() => setEdit(null)}>
          <form className="stack" onSubmit={saveEdit}>
            <label className="field"><span>{t('Name (English)')}</span><input id="ea-en" required autoFocus value={edit.name_en} onChange={(e) => setEdit({ ...edit, name_en: e.target.value })} /></label>
            <label className="field"><span>{t('Name (Arabic)')}</span><input id="ea-ar" dir="rtl" value={edit.name_ar} onChange={(e) => setEdit({ ...edit, name_ar: e.target.value })} /></label>
            <label className="field"><span>{t('Description')}</span><textarea id="ea-desc" rows={2} value={edit.description} onChange={(e) => setEdit({ ...edit, description: e.target.value })} placeholder={t('What belongs in this account')} /></label>
            <p className="muted small">{t('The code and the statement section stay as they are, so past entries keep their place.')}</p>
            {editErr && <p className="error" role="alert">{editErr}</p>}
            <div className="row end"><button type="button" className="ghost" onClick={() => setEdit(null)}>{t('Cancel')}</button><button className="primary" disabled={busy}>{t('Save')}</button></div>
          </form>
        </Modal>)}
    </div>
  )
}

// ---------------------------------------------------------------- periods
function Periods() {
  const { t, lang } = useT()
  const s = useSession()
  const tn = s.tenant!
  const [closed, setClosed] = useState<Record<string, { closed_at: string; closed_by: string }>>({})
  const [people, setPeople] = useState<Record<string, string>>({})
  const [reopen, setReopen] = useState<{ y: number; m: number } | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const approval = useApproval()
  const load = useCallback(async () => {
    const [p, mb] = await Promise.all([supabase.from('fiscal_periods').select('*').eq('tenant_id', tn.id), supabase.from('memberships').select('user_id, display_name').eq('tenant_id', tn.id)])
    if (p.error) { setErr(t(keyOf(p.error))); return }
    setErr(null)
    const m: Record<string, { closed_at: string; closed_by: string }> = {}; for (const r of p.data ?? []) m[r.period_start] = r; setClosed(m)
    const pp: Record<string, string> = {}; for (const r of mb.data ?? []) pp[r.user_id] = r.display_name; setPeople(pp)
  }, [tn.id, t])
  useEffect(() => { void load() }, [load])
  // the last twelve months of the shop's calendar, newest first
  const [cy, cm] = today().split('-').map(Number)
  const months = Array.from({ length: 12 }, (_, i) => { const dt = new Date(Date.UTC(cy, cm - 1 - i, 1)); const y = dt.getUTCFullYear(), m = dt.getUTCMonth() + 1; return { y, m, current: i === 0, key: `${y}-${String(m).padStart(2, '0')}-01` } })
  return (
    <div className="stack">
      <p className="muted small">{t('A closed period accepts no new entries from any source. Only finished months can be closed; only the owner can reopen one, with a reason kept in the audit log.')}</p>
      {(err || approval.error) && <p className="error" role="alert">{err ?? approval.error}</p>}
      <div className="periods">
        {months.map((p) => {
          const c = closed[p.key]
          return (
            <div key={p.key} className={`period ${c ? 'closed' : ''}`}>
              <div className="period-name">{new Date(p.y, p.m - 1, 1).toLocaleDateString(loc(lang), { month: 'long', year: 'numeric' })}</div>
              <div className="period-state">{c ? <><Lock size={15} />{t('Closed')}</> : p.current ? <><LockOpen size={15} />{t('In progress')}</> : <><LockOpen size={15} />{t('Open')}</>}</div>
              {c && <div className="muted small">{people[c.closed_by] ?? '…'} · {new Date(c.closed_at).toLocaleDateString(dateLocale())}</div>}
              {!c && !p.current && s.can('finance.close') && <button className="small" onClick={async () => { const r = await approval.run(() => rpc('close_period', { p_tenant: tn.id, p_year: p.y, p_month: p.m }).then(() => true)); if (r) await load() }}>{t('Close period')}</button>}
              {c && s.role === 'owner' && <button className="ghost small" onClick={() => setReopen(p)}>{t('Reopen')}</button>}
            </div>)
        })}
      </div>
      {reopen && <ReasonDialog title={t('Reopen period')} onClose={() => setReopen(null)}
        onSubmit={async (reason) => { await rpc('reopen_period', { p_tenant: tn.id, p_year: reopen.y, p_month: reopen.m, p_reason: reason }); setReopen(null); await load() }} />}
      {approval.dialog}
    </div>
  )
}
