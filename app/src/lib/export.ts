import JSZip from 'jszip'
import { toCsv } from './reports'
import { fetchAll, rpc, supabase } from './supabase'

interface PlanRow { table: string; key: string[] }

/** Every record of the business, one CSV per table, in one zip. The owner asks; each table is read through the normal row rules. */
export async function exportAll(tenantId: string, businessName: string, onStep: (table: string, done: number, of: number) => void): Promise<{ blob: Blob; tables: number; rows: number }> {
  const plan = await rpc<PlanRow[]>('data_export_plan', { p_tenant: tenantId })
  const zip = new JSZip()
  const counts: string[] = []
  let total = 0
  for (const [i, p] of plan.entries()) {
    onStep(p.table, i, plan.length)
    const rows = await fetchAll<Record<string, unknown>>((from, to) => {
      let q = supabase.from(p.table).select('*')
      q = p.table === 'tenants' ? q.eq('id', tenantId) : q.eq('tenant_id', tenantId)
      for (const k of p.key) q = q.order(k)
      return q.range(from, to)
    })
    // lists and nested values (order lines, settings) stay readable as JSON inside their cell
    const flat = rows.map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, v !== null && typeof v === 'object' ? JSON.stringify(v) : v])))
    if (flat.length) zip.file(`${p.table}.csv`, toCsv(flat))
    counts.push(`${p.table}: ${flat.length}`)
    total += flat.length
  }
  zip.file('README.txt', [
    `Z Trust · ${businessName} · all records · ${new Date().toISOString()}`, '',
    'One CSV file per table (UTF-8, opens in Excel). Amounts are whole numbers in the smallest unit of the currency (fils, halalas, cents).',
    'Tables without rows have no file. Rows per table:', '', ...counts,
  ].join('\n'))
  return { blob: await zip.generateAsync({ type: 'blob', compression: 'DEFLATE' }), tables: plan.length, rows: total }
}

export function saveBlob(name: string, blob: Blob) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a'); a.href = url; a.download = name; a.click()
  setTimeout(() => URL.revokeObjectURL(url), 2000)
}
