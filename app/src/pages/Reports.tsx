import { Download, Printer } from 'lucide-react'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { PlanLock } from '../components/PlanLock'
import { Empty } from '../components/ui'
import { dateSpan, useT } from '../lib/i18n'
import * as R from '../lib/reports'
import { useSession } from '../lib/session'
import { friendly } from '../lib/supabase'
import { taxLabel } from '../lib/tax'
import { today } from '../lib/tz'
import { GROUPS, REPORTS, TENDERS, cellText, sortRows, tenderName, totalsOf, type Ctx, type FilterId, type Loaded, type Sort } from './reports/defs'
import { ReportPrint, ReportTable, totalText } from './reports/ReportTable'

type PresetId = R.Preset | 'custom'
const PRESETS: { id: PresetId; label: string }[] = [
  { id: 'today', label: 'Today' }, { id: 'yesterday', label: 'Yesterday' }, { id: '7d', label: 'Last 7 days' },
  { id: 'month', label: 'This month' }, { id: 'last_month', label: 'Last month' }, { id: 'custom', label: 'Custom' },
]
/** What came back for one request; `key` says which report, period and filters it belongs to. */
type Result = { key: string; data: Loaded; error?: undefined; source?: Map<string, [string, Record<string, string | number> | undefined]> } | { key: string; error: string; data?: undefined }
interface Lists { staff: { user_id: string; display_name: string }[]; categories: { id: string; name: string; name_ar: string | null }[]; error: string | null }

/**
 * The shell of every report: tabs in groups, the period and filters, then one table that can be sorted, exported and printed.
 * Figures in minor units are shown in the tenant currency. The reports themselves are defined in reports/defs.ts.
 */
export default function Reports() {
  const { t, lang } = useT()
  const s = useSession()
  const tenant = s.tenant!
  const costs = s.can('reports.costs')
  const fx = useMemo(() => ({ decimals: tenant.currency_decimals, lang }), [tenant.currency_decimals, lang])

  const visible = REPORTS.filter((d) => d.show(s))
  const [tab, setTab] = useState('daily')
  const def = visible.find((d) => d.id === tab) ?? visible[0]
  const [preset, setPreset] = useState<PresetId>('month')
  const [{ from, to }, setRange] = useState(() => R.rangeFor('month'))
  const [branch, setBranch] = useState('')
  const [cashier, setCashier] = useState('')
  const [category, setCategory] = useState('')
  const [tender, setTender] = useState('')
  const [picked, setPicked] = useState<{ id: string; sort: Sort } | null>(null)
  const [res, setRes] = useState<Result | null>(null)
  const [attempt, setAttempt] = useState(0)
  const [printing, setPrinting] = useState(false)
  const [lists, setLists] = useState<Lists>({ staff: [], categories: [], error: null })
  const [listsAttempt, setListsAttempt] = useState(0)

  const uses = (f: FilterId) => def.filters?.includes(f) ?? false
  const period = def.period !== false
  const byBranch = !def.allBranches
  const fCashier = uses('cashier') ? cashier : '', fCategory = uses('category') ? category : '', fTender = uses('tender') ? tender : ''
  const badDates = !period ? null : !from || !to ? 'Choose the start and the end date.' : from > to ? 'The start date is after the end date.' : null
  // everything the figures depend on: an answer is shown only while its key is still the one on screen
  const key = [tenant.id, def.id, period ? `${from}:${to}` : '', byBranch ? branch : '', fCashier, fCategory, fTender, lang, costs ? 1 : 0, attempt].join('|')

  useEffect(() => {
    if (badDates) return
    const ctrl = new AbortController()
    // every label the report builds is remembered with the English it came from, so the printed copy can carry both languages
    const source = new Map<string, [string, Record<string, string | number> | undefined]>()
    const ctx: Ctx = {
      t: (x, vars) => { const out = t(x, vars); source.set(out, [x, vars]); return out }, lang, tenant, tax: taxLabel(tenant), costs, branches: s.branches,
      range: { from, to, branchId: byBranch && branch ? branch : null, tenantId: tenant.id, tz: s.branches.find((b) => b.id === branch)?.timezone },
      cashier: fCashier, category: fCategory, tender: fTender, opts: { signal: ctrl.signal, strict: true },
    }
    def.load(ctx).then(
      (data) => { if (!ctrl.signal.aborted) setRes({ key, data, source }) },
      // a load that was cancelled belongs to a report that is no longer on screen: say nothing
      (e: unknown) => { if (!ctrl.signal.aborted) setRes({ key, error: friendly(e instanceof Error ? e.message : String((e as { message?: string })?.message ?? e)) }) },
    )
    return () => ctrl.abort()
  }, [key, t])   // eslint-disable-line react-hooks/exhaustive-deps

  // the people and categories offered in the filters
  useEffect(() => {
    const ctrl = new AbortController(), o = { signal: ctrl.signal, strict: true }
    Promise.all([
      R.fetchAll<Lists['staff'][number]>('memberships', 'user_id, display_name', (q) => q.eq('tenant_id', tenant.id), ['display_name', 'user_id'], o),
      R.fetchAll<Lists['categories'][number]>('categories', 'id, name, name_ar', (q) => q.eq('tenant_id', tenant.id), ['sort', 'name', 'id'], o),
    ]).then(
      ([staff, categories]) => { if (!ctrl.signal.aborted) setLists({ staff, categories, error: null }) },
      (e: unknown) => { if (!ctrl.signal.aborted) setLists((l) => ({ ...l, error: friendly(e instanceof Error ? e.message : String(e)) })) },
    )
    return () => ctrl.abort()
  }, [tenant.id, listsAttempt])

  const cur = res && res.key === key && !badDates ? res : null
  const data = cur?.data ?? null
  const sort = picked && picked.id === def.id ? picked.sort : data?.sort ?? null
  const rows = useMemo(() => (data ? sortRows(data.rows, sort, lang) : []), [data, sort, lang])
  const totals = useMemo(() => (data && data.totals !== false && data.rows.length ? totalsOf(data.columns, data.rows) : null), [data])
  const donePrinting = useCallback(() => setPrinting(false), [])

  const pick = (id: PresetId) => { setPreset(id); if (id !== 'custom') setRange(R.rangeFor(id)) }
  const nameOf = (r: { name: string; name_ar: string | null }) => (lang === 'ar' && r.name_ar ? r.name_ar : r.name)
  const branchRow = s.branches.find((b) => b.id === branch)
  // the period, branch and filters this table was made for: under the title on screen and on the printed page
  const meta = [
    period ? `${t('Period')}: ${dateSpan(from, to, lang)}` : t('As of {date}', { date: today() }),
    `${t('Branch')}: ${byBranch && branchRow ? nameOf(branchRow) : t('All branches')}`,
    ...(fCashier ? [`${t('Cashier')}: ${lists.staff.find((x) => x.user_id === fCashier)?.display_name ?? ''}`] : []),
    ...(fCategory ? [`${t('Category')}: ${nameOf(lists.categories.find((x) => x.id === fCategory) ?? { name: '', name_ar: null })}`] : []),
    ...(fTender ? [`${t('Payment method')}: ${tenderName(fTender, lang, t)}`] : []),
  ]
  const exportCsv = () => {
    if (!data) return
    const body = rows.map((r) => data.columns.map((c) => cellText(c, r[c.key] ?? null, fx, true)))
    if (totals) body.push(data.columns.map((c, i) => totalText(c, i, totals, fx, t('Total'), true)))
    R.downloadCsvTable(`z-trust-${def.id}-${period ? `${from}-${to}` : today()}.csv`, data.columns.map((c) => c.label), body)
  }

  return (
    <div className="page">
      <h1>{t('Reports')}</h1>
      <label className="field rep-pick"><span>{t('Report')}</span>
        <select id="rep-pick" value={def.id} onChange={(e) => setTab(e.target.value as typeof def.id)}>
          {GROUPS.map((g) => { const list = visible.filter((d) => d.group === g.id); return list.length ? <optgroup key={g.id} label={t(g.label)}>{list.map((d) => <option key={d.id} value={d.id}>{t(d.label)}</option>)}</optgroup> : null })}
        </select></label>
      <div className="rep-groups">
        {GROUPS.map((g) => {
          const list = visible.filter((d) => d.group === g.id)
          const locks = REPORTS.filter((d) => d.group === g.id && d.locked && s.needsPlan('perm', d.locked.perm))
          if (!list.length) return null
          return (
            <div key={g.id} className="tabs rep-group" role="group" aria-label={t(g.label)}>
              <h3 className="rep-group-title muted small">{t(g.label)}</h3>
              {list.map((d) => <button key={d.id} className={def.id === d.id ? 'on' : ''} aria-current={def.id === d.id ? 'true' : undefined} onClick={() => setTab(d.id)}>{t(d.label)}</button>)}
              {locks.map((d) => <PlanLock key={d.id} want={d.locked!.want} label={d.label} className="button ghost" />)}
            </div>
          )
        })}
      </div>

      <div className="chip-pick rep-presets" role="group" aria-label={t('Period')}>
        {PRESETS.map((p) => <button key={p.id} type="button" className={period && preset === p.id ? 'on' : ''} aria-pressed={period && preset === p.id} disabled={!period} onClick={() => pick(p.id)}>{t(p.label)}</button>)}
      </div>
      <div className="filters">
        <label className="field"><span>{t('From')}</span><input id="rep-from" type="date" value={from} max={to || undefined} disabled={!period} onChange={(e) => { setPreset('custom'); setRange({ from: e.target.value, to }) }} /></label>
        <label className="field"><span>{t('To')}</span><input id="rep-to" type="date" value={to} min={from || undefined} disabled={!period} onChange={(e) => { setPreset('custom'); setRange({ from, to: e.target.value }) }} /></label>
        <label className="field"><span>{t('Branch')}</span>
          <select id="rep-branch" value={byBranch ? branch : ''} disabled={!byBranch} onChange={(e) => setBranch(e.target.value)}>
            <option value="">{t('All branches')}</option>{s.branches.map((b) => <option key={b.id} value={b.id}>{nameOf(b)}</option>)}
          </select></label>
        {uses('cashier') && <label className="field"><span>{t('Cashier')}</span>
          <select id="rep-cashier" value={cashier} onChange={(e) => setCashier(e.target.value)}>
            <option value="">{t('All cashiers')}</option>{lists.staff.map((x) => <option key={x.user_id} value={x.user_id}>{x.display_name}</option>)}
          </select></label>}
        {uses('category') && <label className="field"><span>{t('Category')}</span>
          <select id="rep-category" value={category} onChange={(e) => setCategory(e.target.value)}>
            <option value="">{t('All categories')}</option>{lists.categories.map((x) => <option key={x.id} value={x.id}>{nameOf(x)}</option>)}
          </select></label>}
        {uses('tender') && <label className="field"><span>{t('Payment method')}</span>
          <select id="rep-tender" value={tender} onChange={(e) => setTender(e.target.value)}>
            <option value="">{t('All payment methods')}</option>{TENDERS.map((x) => <option key={x} value={x}>{tenderName(x, lang, t)}</option>)}
          </select></label>}
        <button disabled={!rows.length} onClick={exportCsv}><Download size={16} />{t('Export CSV')}</button>
        <button className="ghost" id="rep-print" disabled={!rows.length} onClick={() => setPrinting(true)}><Printer size={16} />{t('Print')}</button>
      </div>
      {lists.error && (uses('cashier') || uses('category')) && (
        <p className="error small" role="alert">{t('The filter lists could not be loaded.')} {t(lists.error)} <button className="small" onClick={() => setListsAttempt((x) => x + 1)}>{t('Try again')}</button></p>
      )}
      {badDates && <p className="error" id="rep-date-error" role="alert">{t(badDates)}</p>}

      <header className="row between wrap rep-head">
        <h2 id="rep-title">{t(def.label)}</h2>
        <span className="muted small">{meta.join(' · ')}{data ? ` · ${t('{n} rows', { n: data.rows.length })}` : ''}</span>
      </header>
      {def.id === 'tb' && <p className="muted small">{t('All time, all branches. Debits must equal credits.')}</p>}
      {!period && def.id !== 'tb' && <p className="muted small">{t('This report shows the position now. The dates do not apply.')}{def.allBranches ? ` ${t('It covers every branch.')}` : ''}</p>}
      {data?.notes?.map((x) => <p key={x} className="muted small">{x}</p>)}
      {def.id === 'kitchen' && data?.kitchen && data.kitchen.length > 0 && <KitchenHours rows={data.kitchen} />}

      {badDates ? null : !cur ? <p className="muted" role="status">{t('Loading…')}</p>
        : cur.error != null ? (
          <div className="error stack" id="rep-error" role="alert">
            <strong>{t('This report could not be loaded.')}</strong>
            <span>{t(cur.error)}</span>
            <div><button id="rep-retry" onClick={() => setAttempt((x) => x + 1)}>{t('Try again')}</button></div>
          </div>
        ) : !rows.length ? <Empty title={t(period ? 'No data for this period' : 'Nothing to show')} />
          : <ReportTable columns={cur.data.columns} rows={rows} totals={totals} sort={sort} onSort={(x) => setPicked({ id: def.id, sort: x })} fx={fx} />}

      {printing && data && <ReportPrint title={def.label} source={cur?.data ? cur.source : undefined} meta={meta} notes={data.notes ?? []} columns={data.columns} rows={rows} totals={totals} fx={fx} onDone={donePrinting} />}
    </div>
  )
}

/** Average order time by hour of day with late orders highlighted: shows when the kitchen falls behind. */
function KitchenHours({ rows }: { rows: R.KitchenRow[] }) {
  const { t } = useT()
  const byHour = new Map<number, R.KitchenRow[]>()
  for (const r of rows) if (r.total_s != null) byHour.set(r.hour, [...(byHour.get(r.hour) ?? []), r])
  const real = [...byHour.keys()].sort((a, b) => a - b)
  if (!real.length) return null
  let lo = real[0], hi = real[real.length - 1]
  while (hi - lo < 7) { if (lo > 0) lo--; if (hi - lo < 7 && hi < 23) hi++; if (lo === 0 && hi === 23) break }
  const hours = Array.from({ length: hi - lo + 1 }, (_, i) => lo + i)
  const avgOf = (h: number) => { const l = byHour.get(h); return l ? l.reduce((a, b) => a + (b.total_s ?? 0), 0) / l.length : 0 }
  const max = Math.max(...hours.map(avgOf), 60)
  return (
    <section className="panel">
      <header><h2>{t('Average order time by hour')}</h2><span className="muted small">{t('Red: hours with late orders')}</span></header>
      <div className="bars" role="img" aria-label={t('Average order time by hour')}>
        {hours.map((h) => { const l = byHour.get(h) ?? []; const late = l.filter((x) => x.late).length
          return <div key={h} className="bar" title={`${h}:00 · ${R.mmss(avgOf(h))} · ${l.length} ${t('Tickets')} · ${late} ${t('Late')}`}>
            <i style={{ height: `${l.length ? Math.max(3, (avgOf(h) / max) * 100) : 0}%`, background: late ? 'var(--bad)' : 'var(--accent)' }} /><span>{h}</span></div> })}
      </div>
    </section>
  )
}
