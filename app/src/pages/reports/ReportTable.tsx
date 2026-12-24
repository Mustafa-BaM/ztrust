import { PrintDoc } from '../../components/PrintDoc'
import { useT } from '../../lib/i18n'
import { useSession } from '../../lib/session'
import { cellText, isNumeric, type Col, type Fx, type Row, type Sort } from './defs'

/** The rows of a report with headings that sort (click, Enter or Space) and a totals row. The caller owns the sort, so the export and the print follow it. */
export function ReportTable({ columns, rows, totals, sort, onSort, fx }: { columns: Col[]; rows: Row[]; totals: Row | null; sort: Sort | null; onSort: (s: Sort) => void; fx: Fx }) {
  const { t } = useT()
  // a first click on a figure shows the largest on top; on a name, A to Z
  const flip = (c: Col) => onSort(sort?.key === c.key ? { key: c.key, dir: sort.dir === 'asc' ? 'desc' : 'asc' } : { key: c.key, dir: isNumeric(c) ? 'desc' : 'asc' })
  return (
    <div className="table-wrap rep-table">
      <table className="list">
        <thead><tr>{columns.map((c) => {
          const on = sort?.key === c.key
          return (
            <th key={c.key} scope="col" tabIndex={0} className={`rep-sort${isNumeric(c) ? ' num' : ''}${on ? ' on' : ''}`} style={{ cursor: 'pointer' }}
              aria-sort={on ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none'} title={t('Sort by this column')}
              onClick={() => flip(c)} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); flip(c) } }}>
              {c.label}{on && <span aria-hidden="true"> {sort.dir === 'asc' ? '▲' : '▼'}</span>}
            </th>
          )
        })}</tr></thead>
        <tbody>{rows.map((r, i) => <tr key={i}>{columns.map((c) => <td key={c.key} className={isNumeric(c) ? 'num' : ''}>{cellText(c, r[c.key] ?? null, fx)}</td>)}</tr>)}</tbody>
        {totals && <tfoot><tr className="rep-total">{columns.map((c, i) => <td key={c.key} className={isNumeric(c) ? 'num' : ''}><b>{totalText(c, i, totals, fx, t('Total'))}</b></td>)}</tr></tfoot>}
      </table>
    </div>
  )
}

/** What the totals row says in a column: the word "Total" first, then the sums; nothing where a sum would mean nothing. */
export function totalText(c: Col, index: number, totals: Row, fx: Fx, label: string, plain = false): string {
  if (index === 0) return label
  const v = totals[c.key]
  return v == null ? '' : cellText(typeof c.total === 'function' ? c : { ...c, fmt: undefined }, v, fx, plain)
}

/** The same table on A4 paper, under the business name, with the period and filters it was made for. */
export function ReportPrint({ title, source, meta, notes, columns, rows, totals, fx, onDone }: {
  /** the report's name in English, and the English each built label came from */
  title: string; source?: Map<string, [string, Record<string, string | number> | undefined]>; meta: string[]; notes: string[]; columns: Col[]; rows: Row[]; totals: Row | null; fx: Fx; onDone: () => void
}) {
  const { t: plain, lang } = useT()
  const tn = useSession().tenant!
  const wide = columns.length > 7
  return (
    <PrintDoc paper="a4" landscape={wide} onDone={onDone}>{(t) => {
      const two = (label: string) => { const from = source?.get(label); return from ? t(from[0], from[1]) : label }
      // a column heading in two languages: the second one goes on its own, smaller line so the column stays narrow
      const head = (label: string) => {
        const both = two(label), cut = both.startsWith(`${label} / `) ? label.length : both.endsWith(` / ${label}`) ? both.length - label.length - 3 : -1
        return cut < 0 ? both : <>{both.slice(0, cut)}<span className="th2">{both.slice(cut + 3)}</span></>
      }
      return (
      <div className={`a4-doc ${wide ? 'wide' : ''}`}>
        <header className="a4-head">
          <div><h1>{lang === 'ar' && tn.name_ar ? tn.name_ar : tn.name}</h1>{tn.tax_number && <div>{t('Tax number')}: {tn.tax_number}</div>}</div>
          <div><h2>{t(title)}</h2>{meta.map((m) => <div key={m}>{m}</div>)}</div>
        </header>
        <table>
          <thead><tr>{columns.map((c) => <th key={c.key} className={isNumeric(c) ? 'num' : ''}>{head(c.label)}</th>)}</tr></thead>
          {/* the totals are a last row, not a table foot: a foot is printed again at the bottom of every page */}
          <tbody>
            {rows.map((r, i) => <tr key={i}>{columns.map((c) => <td key={c.key} className={isNumeric(c) ? 'num' : ''}>{cellText(c, r[c.key] ?? null, fx)}</td>)}</tr>)}
            {totals && <tr>{columns.map((c, i) => <td key={c.key} className={isNumeric(c) ? 'num' : ''}><b>{totalText(c, i, totals, fx, t('Total'))}</b></td>)}</tr>}
          </tbody>
        </table>
        {notes.map((x) => <div key={x}>{two(x)}</div>)}
        <div>{plain('{n} rows', { n: rows.length })}</div>
      </div>)
    }}</PrintDoc>
  )
}
