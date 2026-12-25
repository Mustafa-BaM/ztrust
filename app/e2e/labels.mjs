// E2E: barcode labels from the product list: codes that print, codes given to products without one, exact paper sizes, bars that read back.
import { createRequire } from 'node:module'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
const require = createRequire(import.meta.url)
const { chromium } = require('playwright')
const APP = process.env.APP_URL || 'http://localhost:5173'
const DB = process.env.DB_URL || 'postgresql://postgres:postgres@127.0.0.1:54322/postgres'
const SHOTS = process.env.SHOTS || './shots'
fs.mkdirSync(SHOTS, { recursive: true })
const run = Date.now(), PASS = 'Secret#2026'
const mail = `lbl${run}@example.com`
const log = (...a) => console.log('✓', ...a)
const sql = (q) => execFileSync('psql', [DB, '-Atc', q]).toString().trim()
const assert = (c, m) => { if (!c) throw new Error('ASSERT: ' + m) }

// reading an EAN-13 back from its bars, the way a scanner does (independent of the app's own tables)
const L = ['0001101', '0011001', '0010011', '0111101', '0100011', '0110001', '0101111', '0111011', '0110111', '0001011']
const inv = (x) => [...x].map((c) => (c === '1' ? '0' : '1')).join('')
const R = L.map(inv), G = R.map((x) => [...x].reverse().join(''))
const FIRST = ['LLLLLL', 'LLGLGG', 'LLGGLG', 'LLGGGL', 'LGLLGG', 'LGGLLG', 'LGGGLL', 'LGLGLG', 'LGLGGL', 'LGGLGL']
function readEan13(bits) {
  assert(bits.length === 95 && bits.startsWith('101') && bits.endsWith('101') && bits.slice(45, 50) === '01010', 'guard bars in place')
  let par = '', out = ''
  for (let i = 0; i < 6; i++) { const m = bits.slice(3 + i * 7, 10 + i * 7); const l = L.indexOf(m), g = G.indexOf(m); assert(l >= 0 || g >= 0, 'left digit reads'); par += l >= 0 ? 'L' : 'G'; out += l >= 0 ? l : g }
  for (let i = 0; i < 6; i++) { const r = R.indexOf(bits.slice(50 + i * 7, 57 + i * 7)); assert(r >= 0, 'right digit reads'); out += r }
  return FIRST.indexOf(par) + out
}
const bitsOf = (loc) => loc.evaluate((svg) => {
  const total = Number(svg.getAttribute('viewBox').split(' ')[2]); const a = Array(total).fill('0')
  for (const r of svg.querySelectorAll('rect')) for (let i = 0; i < Number(r.getAttribute('width')); i++) a[Number(r.getAttribute('x')) + i] = '1'
  return a.join('')
})

const browser = await chromium.launch()
const ctx = await browser.newContext({ viewport: { width: 1366, height: 900 } })
const p = await ctx.newPage()
const pageErrors = []
p.on('pageerror', (e) => { pageErrors.push(e.message); console.log('PAGE ERROR', e.message) })
await p.addInitScript(() => { window.__prints = 0; window.print = () => { window.__prints++ } })

await p.goto(APP)
await p.getByRole('button', { name: 'Start 14-day free trial' }).click()
await p.fill('#login-email', mail); await p.fill('#login-password', PASS); await p.getByRole('button', { name: 'Create account' }).click()
await p.selectOption('#ob-country', 'KW'); await p.getByRole('button', { name: 'Next' }).click()
await p.getByRole('button', { name: /^Grocery/ }).click(); await p.getByRole('button', { name: 'Next' }).click()
await p.fill('#ob-name', 'Label Mart'); await p.fill('#ob-name-ar', 'سوق الملصقات'); await p.getByRole('button', { name: 'Next' }).click()
await p.fill('#ob-display', 'Huda'); await p.fill('#ob-pin', '9999'); await p.uncheck('#ob-sample').then(() => p.getByRole('button', { name: 'Open my business' }).click())
await p.locator('.welcome').waitFor()
const T = sql(`select tenant_id from memberships m join auth.users u on u.id=m.user_id where u.email='${mail}'`)
sql(`insert into items(tenant_id,name,name_ar,price,cost,barcode,sku,track_stock) values
  ('${T}','Green Tea 100g','شاي أخضر',1250,600,'6281000012345',null,true),
  ('${T}','Charger Cable',null,5000,2000,null,'CBL-USB-C1',true),
  ('${T}','Loose Dates','تمر',2000,900,null,null,false),
  ('${T}','Old Stock','مخزون',900,300,'كود-١',null,false)`)
sql(`insert into stock_movements(tenant_id,branch_id,item_id,qty,reason,unit_cost) select '${T}', b.id, i.id, 7, 'adjustment', i.cost from items i, branches b where i.tenant_id='${T}' and b.tenant_id='${T}' and i.name='Green Tea 100g'`)
await p.goto(APP + '/products'); await p.locator('#print-labels').waitFor()
await p.click('#print-labels')
const dlg = p.getByRole('dialog')
await dlg.locator('#lbl-print').waitFor()

// two products can be printed now (EAN-13, and the SKU as Code 128); one has no code; one has a code no scanner reads
assert(await dlg.locator('input[data-lbl]').count() === 2, 'two products are ready to print')
await dlg.getByText('EAN-13').waitFor(); await dlg.getByText('Code 128').waitFor()
await dlg.getByText('This code cannot be printed as a barcode', { exact: false }).waitFor()
await dlg.getByText('Products in this list without a barcode: 1').waitFor()
await dlg.locator('#lbl-give').click()
await dlg.getByText('Barcodes given: 1').waitFor()
const given = sql(`select barcode from items where tenant_id='${T}' and name='Loose Dates'`)
assert(/^29\d{11}$/.test(given), 'the product without a code got an in-store number: ' + given)
assert(await dlg.locator('input[data-lbl]').count() === 3, 'and joins the list')
log('codes: EAN-13 and SKU ready, one in-store number given (' + given + '), an Arabic code is refused with a reason')

// copies: as many as in stock for the tea (7), 2 of the cable, none of the dates
await dlg.locator('#lbl-by-stock').click()
const tea = sql(`select id from items where tenant_id='${T}' and name='Green Tea 100g'`), cable = sql(`select id from items where tenant_id='${T}' and name='Charger Cable'`)
assert(await dlg.locator(`input[data-lbl="${tea}"]`).inputValue() === '7', 'as many labels as there is stock')
await dlg.locator(`input[data-lbl="${cable}"]`).fill('2')
await dlg.locator('#lbl-print').getByText('Print 9 labels').waitFor()
await p.selectOption('#lbl-name', 'both')
await p.screenshot({ path: `${SHOTS}/labels-dialog.png` })

// ---- a roll of 50 × 25 mm: one label per page, at that exact size
await p.selectOption('#lbl-stock', '50x25')
await dlg.locator('#lbl-print').click()
await p.waitForFunction(() => window.__prints === 1)
assert(await p.locator('#print-root .lbl').count() === 9, 'nine labels go to the printer')
const pageRule = await p.evaluate(() => [...document.head.querySelectorAll('style')].map((s) => s.textContent).filter((x) => x.includes('@page')).pop())
assert(pageRule === '@page { size: 50mm 25mm; margin: 0 }', 'the page is the label: ' + pageRule)
const first = p.locator('#print-root .lbl', { hasText: 'Green Tea 100g' }).first()
const bits = await bitsOf(first.locator('svg.bc'))
assert(readEan13(bits.slice(11, -11)) === '6281000012345', 'the bars read back as the product number')
assert((await first.locator('.lbl-code').innerText()).trim() === '6281000012345', 'the number is printed under the bars')
assert(/شاي أخضر/.test(await first.innerText()) && /Green Tea 100g/.test(await first.innerText()) && /1\.250/.test(await first.innerText()), 'both names and the price are on the label')
await p.emulateMedia({ media: 'print' })
const box = await first.evaluate((el) => { const r = el.getBoundingClientRect(); return [r.width, r.height, el.scrollHeight - el.clientHeight] })
assert(Math.abs(box[0] - 50 * 96 / 25.4) < 1 && Math.abs(box[1] - 25 * 96 / 25.4) < 1, 'on paper a label is 50 × 25 mm: ' + box)
assert(box[2] <= 0, 'nothing is cut off the label: ' + box[2])
await first.locator('svg.bc').screenshot({ path: `${SHOTS}/labels-barcode.png` })
await first.screenshot({ path: `${SHOTS}/labels-one.png` })
// making the PDF is a real print: the browser says "printed" at the end, which also closes the print view
const pdf = await p.pdf({ preferCSSPageSize: true, printBackground: true })
const pages = (pdf.toString('latin1').match(/\/Type\s*\/Page[^s]/g) ?? []).length
assert(pages === 9, 'nine pages, one per label: ' + pages)
fs.writeFileSync(`${SHOTS}/labels-roll.pdf`, pdf)
await p.emulateMedia({ media: 'screen' })
await p.evaluate(() => window.dispatchEvent(new Event('afterprint')))
await p.locator('#print-root').waitFor({ state: 'detached' })
log('roll 50 × 25 mm: 9 labels on 9 pages at the exact size, bars read back as 6281000012345')

// ---- an A4 sheet of 24: 30 labels make two sheets
await p.selectOption('#lbl-stock', 'a4-24')
await dlg.locator(`input[data-lbl="${tea}"]`).fill('28')
await dlg.locator('#lbl-print').getByText('Print 30 labels').waitFor()
await dlg.locator('#lbl-print').click()
await p.waitForFunction(() => window.__prints === 2)
assert(await p.locator('#print-root .lbl-sheet').count() === 2, 'thirty labels fill two sheets')
await p.emulateMedia({ media: 'print' })
const geo = await p.evaluate(() => {
  const sh = document.querySelector('#print-root .lbl-sheet').getBoundingClientRect()
  const l = [...document.querySelectorAll('#print-root .lbl-sheet:first-child .lbl')].map((e) => e.getBoundingClientRect())
  const mm = (px) => Math.round(px * 25.4 / 96 * 100) / 100
  return { n: l.length, x0: mm(l[0].left - sh.left), y0: mm(l[0].top - sh.top), x1: mm(l[1].left - sh.left), y3: mm(l[3].top - sh.top), w: mm(l[0].width), h: mm(l[0].height), right: mm(sh.right - l[2].right), bottom: mm(sh.bottom - l[23].bottom) }
})
assert(geo.n === 24 && Math.abs(geo.x0 - 7.21) < 0.2 && Math.abs(geo.y0 - 12.9) < 0.2 && Math.abs(geo.x1 - (7.21 + 63.5 + 2.54)) < 0.2 && Math.abs(geo.y3 - (12.9 + 33.9)) < 0.2
  && Math.abs(geo.w - 63.5) < 0.2 && Math.abs(geo.h - 33.9) < 0.2 && Math.abs(geo.right - 7.21) < 0.3 && Math.abs(geo.bottom - 12.9) < 0.3, 'the grid matches the sheet: ' + JSON.stringify(geo))
// the SKU prints as Code 128: start B, the text, a check symbol, stop
const sku = await bitsOf(p.locator('#print-root .lbl', { hasText: 'CBL-USB-C1' }).first().locator('svg.bc'))
assert(sku.length === 11 * ('CBL-USB-C1'.length + 2) + 13 + 20 && sku.slice(10, 21) === '11010010000' && sku.endsWith('1100011101011' + '0'.repeat(10)), 'Code 128 with start B and stop')
const pdf2 = await p.pdf({ preferCSSPageSize: true, printBackground: true })
assert((pdf2.toString('latin1').match(/\/Type\s*\/Page[^s]/g) ?? []).length === 2, 'two A4 pages')
fs.writeFileSync(`${SHOTS}/labels-a4.pdf`, pdf2)
await p.emulateMedia({ media: 'screen' })
await p.evaluate(() => window.dispatchEvent(new Event('afterprint')))
log('A4 sheet of 24: 30 labels on 2 sheets, grid ' + JSON.stringify(geo))

// what the labels carry is what the till looks up: the in-store number just given, and the SKU as a scanner sends it
await p.goto(APP + '/shift'); await p.fill('#shift-float', '0'); await p.getByRole('button', { name: 'Open shift' }).click(); await p.getByText('Current shift').waitFor()
await p.goto(APP + '/pos'); await p.locator('#pos-search').waitFor()
for (const [code, name] of [[given, null], ['cbl-usb-c1', 'CBL-USB-C1']]) {
  await p.fill('#pos-search', code); await p.press('#pos-search', 'Enter')
  await p.waitForFunction(() => document.querySelector('#pos-search')?.value === '')
  const want = name ? sql(`select name from items where tenant_id='${T}' and sku='${name}'`) : sql(`select name from items where tenant_id='${T}' and barcode='${given}'`)
  await p.locator('.cart-lines').getByText(want, { exact: false }).first().waitFor({ timeout: 8000 }).catch(async (e) => { await p.screenshot({ path: `${SHOTS}/labels-pos-debug.png` }); throw e })
}
log('the till finds a product by the in-store number and by the SKU printed on its label')

assert(pageErrors.length === 0, 'no page errors: ' + pageErrors.join(' | '))
await browser.close()
console.log('LABELS E2E PASSED')
