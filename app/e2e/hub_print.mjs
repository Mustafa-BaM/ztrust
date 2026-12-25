// E2E: receipts printed straight on a network printer through the Branch Hub, and the cash drawer plugged into that printer.
// A fake printer on a TCP port records the exact bytes; they are read back the way a printer reads them.
import { createRequire } from 'node:module'
import { execFileSync, spawn } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
const require = createRequire(import.meta.url)
const { chromium } = require('playwright')
const { WebSocketServer } = createRequire(new URL('../../hub/package.json', import.meta.url))('ws')
const APP = process.env.APP_URL || 'http://localhost:5173'
const SB = process.env.SUPABASE_URL || 'http://127.0.0.1:54321'
const DB = process.env.DB_URL || 'postgresql://postgres:postgres@127.0.0.1:54322/postgres'
const SHOTS = process.env.SHOTS || './shots'
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..')
const HUB = 'http://127.0.0.1:8799', PRINTER_PORT = 9912
fs.mkdirSync(SHOTS, { recursive: true })
const run = Date.now(), PASS = 'Secret#2026', mail = `hp${run}@example.com`
const log = (...a) => console.log('✓', ...a)
const sql = (q) => execFileSync('psql', [DB, '-Atc', q]).toString().trim()
const assert = (c, m) => { if (!c) throw new Error('ASSERT: ' + m) }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const waitFor = async (fn, ms = 15000, label = 'condition') => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await fn()) return; await sleep(150) } throw new Error(`timeout: ${label}`) }

// ---------- the printer: every connection is one job
const jobs = []
let printer
const startPrinter = () => new Promise((ok) => {
  printer = net.createServer((sock) => { let buf = Buffer.alloc(0); sock.on('data', (d) => { buf = Buffer.concat([buf, d]) }); sock.on('close', () => jobs.push(buf)); sock.on('error', () => {}) }).listen(PRINTER_PORT, '127.0.0.1', ok)
})
await startPrinter()
const KICK2 = '1b401b700019fa', KICK5 = '1b401b700119fa'
/** Reads a job as a printer does: init, an optional drawer pulse, raster bands, feed and cut. */
function read(buf) {
  let i = 0
  assert(buf[0] === 0x1b && buf[1] === 0x40, 'the job starts by resetting the printer: ' + buf.subarray(0, 8).toString('hex')); i = 2
  let kick = null
  if (buf[i] === 0x1b && buf[i + 1] === 0x70) { kick = { m: buf[i + 2], t1: buf[i + 3], t2: buf[i + 4] }; i += 5 }
  let per = 0, height = 0; const bands = []
  while (buf[i] === 0x1d && buf[i + 1] === 0x76 && buf[i + 2] === 0x30) {
    assert(buf[i + 3] === 0, 'normal density')
    const w = buf[i + 4] | (buf[i + 5] << 8), n = buf[i + 6] | (buf[i + 7] << 8)
    assert(!per || per === w, 'every band has the same width'); per = w
    bands.push(buf.subarray(i + 8, i + 8 + w * n)); height += n; i += 8 + w * n
  }
  return { kick, per, height, bits: Buffer.concat(bands), tail: buf.subarray(i).toString('hex') }
}
const dot = (r, x, y) => (r.bits[y * r.per + (x >> 3)] >> (7 - (x & 7))) & 1
const save = (r, name) => fs.writeFileSync(`${SHOTS}/${name}.pbm`, Buffer.concat([Buffer.from(`P4\n${r.per * 8} ${r.height}\n`), r.bits]))
/** A printed receipt: full paper width, clean margins, real ink, fed and cut, and no drawer pulse hidden in it. */
function receipt(buf, widthDots, name) {
  const r = read(buf)
  assert(r.kick === null, 'a receipt never opens the drawer by itself')
  assert(r.per * 8 === widthDots, `the picture is as wide as the paper (${r.per * 8} of ${widthDots} dots)`)
  assert(r.height > 200 && r.bits.length === r.per * r.height, 'the picture is whole')
  assert(r.tail === '1b6404' + '1d564200', 'paper is fed and cut: ' + r.tail)
  let ink = 0, edge = 0
  for (let y = 0; y < r.height; y++) for (let x = 0; x < widthDots; x++) if (dot(r, x, y)) { ink++; if (x < 6 || x >= widthDots - 6) edge++ }
  assert(ink > 4000, 'there is print on the paper: ' + ink)
  assert(edge === 0, 'nothing is printed off the edge of the paper')
  save(r, name)
  return r
}
const next = async (n, label) => { await waitFor(() => jobs.length >= n, 15000, label); await sleep(300); assert(jobs.length === n, `${label}: ${jobs.length} jobs, expected ${n}`); return jobs[n - 1] }
const quiet = async (n, label) => { await sleep(1500); assert(jobs.length === n, `${label}: ${jobs.length} jobs, expected ${n}`) }

let hub
const browser = await chromium.launch()
process.on('uncaughtException', async (e) => { console.error(e); for (const [i, pg] of browser.contexts().flatMap((c) => c.pages()).entries()) await pg.screenshot({ path: `${SHOTS}/hub-print-fail${i}.png` }).catch(() => {}); hub?.kill(); process.exit(1) })
const ctx = await browser.newContext({ viewport: { width: 1366, height: 900 }, acceptDownloads: true })
await ctx.addInitScript(() => { window.__prints = 0; window.print = () => { window.__prints++; window.dispatchEvent(new Event('afterprint')) } })
const p = await ctx.newPage()
p.on('pageerror', (e) => console.log('PAGE ERROR', e.message))
const dialogs = () => p.evaluate(() => window.__prints)

// ---------- a grocery in Saudi Arabia (its receipts carry the tax code picture)
await p.goto(APP)
await p.getByRole('button', { name: 'Start 14-day free trial' }).click()
await p.fill('#login-email', mail); await p.fill('#login-password', PASS); await p.getByRole('button', { name: 'Create account' }).click()
await p.selectOption('#ob-country', 'SA'); await p.getByRole('button', { name: 'Next' }).click()
await p.getByRole('button', { name: /^Grocery/ }).click(); await p.getByRole('button', { name: 'Next' }).click()
await p.fill('#ob-name', 'Souq Al Noor'); await p.fill('#ob-name-ar', 'سوق النور'); await p.getByRole('button', { name: 'Next' }).click()
await p.fill('#ob-display', 'Huda'); await p.fill('#ob-pin', '9999'); await p.uncheck('#ob-sample').then(() => p.getByRole('button', { name: 'Open my business' }).click())
await p.locator('.welcome').waitFor()
const T = sql(`select tenant_id from memberships m join auth.users u on u.id=m.user_id where u.email='${mail}'`)
const B = sql(`select id from branches where tenant_id='${T}'`)
sql(`update tenants set tax_number='310122393500003' where id='${T}'`)
sql(`insert into items(tenant_id,name,name_ar,price,cost,barcode) values ('${T}','Laban 1L','لبن ١ لتر',575,300,'6281000000011'),('${T}','Basmati Rice 5kg','أرز بسمتي ٥ كجم',4600,3000,'6281000000028')`)

// ---------- the manager lists the branch's printers
await p.goto(APP + '/settings?tab=printers'); await p.locator('#rp-new-name').waitFor()
await p.fill('#rp-new-name', 'Counter 1'); await p.fill('#rp-new-ip', '999.1.1.1'); await p.getByRole('button', { name: 'Add', exact: true }).click()
await p.getByText('Enter the printer address as four numbers').waitFor()
assert(sql(`select count(*) from receipt_printers where tenant_id='${T}'`) === '0', 'an address that is not one is refused')
await p.fill('#rp-new-ip', '127.0.0.1'); await p.getByRole('button', { name: 'Add', exact: true }).click()
await p.getByText('Printer added.').waitFor()
const P1 = sql(`select id from receipt_printers where tenant_id='${T}' and name='Counter 1'`)
await p.fill(`#rp-port-${P1}`, String(PRINTER_PORT)); await p.locator(`#rp-port-${P1}`).blur()
await p.click(`#rp-drawer-${P1}`); await p.locator(`#rp-pin-${P1}`).waitFor()
await p.fill('#rp-new-name', 'Back office'); await p.fill('#rp-new-ip', '127.0.0.1'); await p.getByRole('button', { name: 'Add', exact: true }).click()
await waitFor(() => sql(`select count(*) from receipt_printers where tenant_id='${T}'`) === '2', 8000, 'second printer')
const P2 = sql(`select id from receipt_printers where tenant_id='${T}' and name='Back office'`)
await p.fill(`#rp-port-${P2}`, String(PRINTER_PORT)); await p.locator(`#rp-port-${P2}`).blur()
await p.selectOption(`#rp-w-${P2}`, '58')
await waitFor(() => sql(`select string_agg(name || ':' || printer_port || ':' || printer_width || ':' || has_drawer || ':' || drawer_pin, ' | ' order by name) from receipt_printers where tenant_id='${T}'`) === `Back office:${PRINTER_PORT}:58:false:2 | Counter 1:${PRINTER_PORT}:80:true:2`, 8000, 'printers saved')
await p.screenshot({ path: `${SHOTS}/hub-print-settings.png`, fullPage: true })
log('the manager added two receipt printers; one has the cash drawer; a wrong address was refused')

// ---------- the hub on the counter PC
await p.getByRole('button', { name: 'Create hub token' }).click()
const [config] = await Promise.all([p.waitForEvent('download'), p.locator('#hub-config').click()])
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zt-hubp-'))
await config.saveAs(path.join(dataDir, 'hub.config.json'))
let hubOut = ''
const startHub = () => { const h = spawn('node', [path.join(ROOT, 'hub/src/hub.mjs')], { env: { ...process.env, SUPABASE_URL: SB, PORT: '8799', DATA_DIR: dataDir } }); h.stdout.on('data', (d) => { hubOut += d }); h.stderr.on('data', (d) => { hubOut += d }); return h }
hub = startHub()
await waitFor(() => /PAIRING CODE: (\d{6})/.test(hubOut), 20000, 'hub start')
const code = hubOut.match(/PAIRING CODE: (\d{6})/)[1]
const status = await (await fetch(`${HUB}/api/hub`)).json()
assert(status.version === '0.3.0' && status.receipt_printers.length === 2 && status.receipt_printers.some((x) => x.name === 'Counter 1' && x.drawer === true), 'the hub knows the printers: ' + JSON.stringify(status.receipt_printers))
log('the hub started and learned the printers from the cloud')

// ---------- this till chooses its printer and prints a test page
await p.goto(APP + '/settings?tab=device'); await p.locator('#hub-url').waitFor()
assert(await p.locator('#rprinter-test').isDisabled(), 'no test page without a printer')
await p.fill('#hub-url', HUB); await p.fill('#hub-code', code); await p.getByRole('button', { name: 'Connect', exact: true }).click()
await p.getByText('Connected to the hub').waitFor()
await waitFor(async () => (await p.locator('#rprinter option').count()) === 3, 8000, 'the hub offers its printers')
assert(!(await p.locator('#rprinter').innerText()).includes('127.0.0.1'), 'a till never sees the printer address')
await p.selectOption('#rprinter', P1)
await p.locator('#rprinter-test').click()
const test = receipt(await next(1, 'test page'), 576, 'hub-print-test')
await p.getByText('Test page sent to Counter 1.').waitFor()
await p.screenshot({ path: `${SHOTS}/hub-print-device.png`, fullPage: true })
log(`the test page came out of Counter 1: 576 dots wide, ${test.height} rows, fed and cut`)

// ---------- the float goes in: the drawer opens
await p.goto(APP + '/shift'); await p.fill('#shift-float', '50'); await p.getByRole('button', { name: 'Open shift' }).click(); await p.getByText('Current shift').waitFor()
assert((await next(2, 'drawer at shift open')).toString('hex') === KICK2, 'opening the shift opens the drawer and prints nothing')

// ---------- a cash sale: the drawer opens at once; the receipt goes to the printer with one tap, no dialog
await p.goto(APP + '/pos'); await p.locator('#pos-search').waitFor()
const sell = async (how) => {
  await p.fill('#pos-search', '6281000000011'); await p.press('#pos-search', 'Enter'); await p.locator('.cart-lines').getByText('Laban 1L').waitFor()
  if (how === 'cash') await p.getByRole('button', { name: /Exact cash/ }).click()
  else { await p.locator('.pay-btn').click(); await p.getByRole('radio', { name: 'Card' }).click(); await p.getByRole('button', { name: 'Add payment' }).click(); await p.getByRole('button', { name: /^Complete sale/ }).click() }
  await p.getByText('Sale complete').waitFor()
}
await sell('cash')
assert((await next(3, 'drawer at the cash sale')).toString('hex') === KICK2, 'a cash sale opens the drawer: pin 2, on 50 ms, off 500 ms')
await p.locator('#print-hub').waitFor()
assert((await p.locator('#print-hub').innerText()) === 'Counter 1', 'the first print button is this till\'s own printer')
// the code picture on screen, dot for dot
const onScreen = await p.evaluate(async () => {
  const img = document.querySelector('.receipt-preview img[alt="ZATCA QR"]')
  await img.decode()
  const c = document.createElement('canvas'); c.width = img.naturalWidth; c.height = img.naturalHeight
  const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(img, 0, 0)
  const d = g.getImageData(0, 0, c.width, c.height).data; let s = ''
  for (let i = 0; i < d.length; i += 4) s += d[i] < 128 ? '1' : '0'
  return { w: c.width, h: c.height, s }
})
await p.locator('#print-hub').click()
const first = receipt(await next(4, 'receipt of the cash sale'), 576, 'hub-print-receipt-en')
assert(await dialogs() === 0, 'no print dialog opened')
// the printed code is the screen's code, each square two dots wide, in the middle of the paper
const k = 2, x0 = (576 - onScreen.w * k) / 2
const same = (y0) => { for (let y = 0; y < onScreen.h * k; y++) for (let x = 0; x < onScreen.w * k; x++) if (dot(first, x0 + x, y0 + y) !== Number(onScreen.s[Math.floor(y / k) * onScreen.w + Math.floor(x / k)])) return false; return true }
let qrAt = -1
for (let y = 0; y + onScreen.h * k <= first.height && qrAt < 0; y++) if (same(y)) qrAt = y
assert(qrAt > 0, 'the tax code picture is printed sharp, as it is on screen')
log(`cash sale: drawer opened, receipt printed straight on the printer (${first.height} rows), tax code picture exact at row ${qrAt}`)
await p.getByRole('button', { name: 'New sale' }).click()

// ---------- a card sale leaves the drawer shut
await sell('card')
await quiet(4, 'card sale')
await p.getByRole('button', { name: 'New sale' }).click()
log('card sale: the drawer stays shut and nothing prints by itself')

// ---------- "print the receipt after each sale"
await p.goto(APP + '/settings?tab=device'); await p.check('#rprinter-auto')
await p.goto(APP + '/pos'); await p.locator('#pos-search').waitFor()
await sell('cash')
await waitFor(() => jobs.length >= 6, 15000, 'drawer and receipt after the sale'); await sleep(400)
assert(jobs.length === 6 && jobs[4].toString('hex') === KICK2, 'the drawer opens first')
receipt(jobs[5], 576, 'hub-print-receipt-auto')
assert(await dialogs() === 0, 'still no print dialog')
await p.getByRole('button', { name: 'New sale' }).click()
log('with "print after each sale", the drawer opens and the receipt prints without a tap')
await p.goto(APP + '/settings?tab=device'); await p.uncheck('#rprinter-auto')

// ---------- the same receipt in Arabic and in Chinese: drawn on this device, so the printer needs no fonts
sql(`update tenants set settings = coalesce(settings, '{}'::jsonb) || '{"receipt_langs":"ui"}' where id='${T}'`)
for (const lang of ['ar', 'zh']) {
  const dict = lang === 'ar' ? null : JSON.parse(fs.readFileSync(new URL(`../src/locales/${lang}.json`, import.meta.url), 'utf8'))
  await p.evaluate((l) => localStorage.setItem('zt.lang', l), lang)
  await p.goto(`${APP}/sales`); await p.locator('tbody tr[tabindex="0"]').first().click()
  const n = jobs.length
  await p.getByRole('button', { name: lang === 'ar' ? /نسخة/ : dict['Reprint (COPY)'] }).click()
  const r = receipt(await next(n + 1, `receipt in ${lang}`), 576, `hub-print-receipt-${lang}`)
  log(`receipt in ${lang}: ${r.height} rows`)
  await p.keyboard.press('Escape')
}
await p.evaluate(() => localStorage.setItem('zt.lang', 'en'))
sql(`update tenants set settings = settings - 'receipt_langs' where id='${T}'`)

let n
// ---------- the shop logo: printed when this device can read it, left out (never waited for) when it cannot
const logoPng = Buffer.from((await p.evaluate(() => {
  const c = document.createElement('canvas'); c.width = 240; c.height = 120; const g = c.getContext('2d')
  g.fillStyle = '#fff'; g.fillRect(0, 0, 240, 120); g.fillStyle = '#1d4ed8'; g.beginPath(); g.arc(50, 60, 45, 0, 7); g.fill(); g.fillStyle = '#f59e0b'; g.fillRect(105, 15, 60, 90); g.fillStyle = '#fde047'; g.fillRect(170, 15, 30, 90); g.fillStyle = '#9ca3af'; g.fillRect(205, 15, 30, 90)
  return c.toDataURL('image/png')
})).split(',')[1], 'base64')
const hanging = []
const pictures = http.createServer((req, res) => {
  if (req.url.startsWith('/closed')) { res.writeHead(200, { 'Content-Type': 'image/png' }); res.end(logoPng) }
  else hanging.push(res) // a link that never answers, like a logo in the cloud while the internet is down
}).listen(9913, '127.0.0.1')
const withLogo = async (url, name) => {
  sql(`update tenants set settings = coalesce(settings, '{}'::jsonb) || jsonb_build_object('logo_mono_url', ${url ? `'${url}'` : 'null'}::text) where id='${T}'`)
  await p.goto(`${APP}/sales`); await p.locator('tbody tr[tabindex="0"]').first().click()
  const n = jobs.length, t0 = Date.now()
  await p.getByRole('button', { name: 'Reprint (COPY)' }).click()
  const r = receipt(await next(n + 1, `receipt, logo ${name}`), 576, `hub-print-logo-${name}`)
  await p.keyboard.press('Escape')
  return { rows: r.height, ms: Date.now() - t0 }
}
const none = await withLogo(null, 'none')
const inline = await withLogo(`data:image/png;base64,${logoPng.toString('base64')}`, 'inline')
const closed = await withLogo('http://127.0.0.1:9913/closed.png', 'closed')
const stuck = await withLogo('http://127.0.0.1:9913/never.png', 'stuck')
assert(inline.rows > none.rows + 80, `a logo this device can read is printed: ${none.rows} rows without, ${inline.rows} with`)
assert(closed.rows === none.rows, 'a logo the other site does not share is left out, and the receipt still prints')
assert(stuck.rows === none.rows && stuck.ms < 9000, `a logo that never arrives is left out after a short wait (${stuck.ms} ms), and the receipt still prints`)
assert(await dialogs() === 0, 'none of these opened the print dialog')
hanging.forEach((r) => r.destroy()); pictures.close()
sql(`update tenants set settings = settings - 'logo_mono_url' where id='${T}'`)
// the real thing: the owner uploads the logo in Settings; it is kept in the cloud and printed from there
await p.goto(APP + '/settings?tab=business'); await p.locator('#logo-file').waitFor({ state: 'attached' })
await p.setInputFiles('#logo-file', { name: 'logo.png', mimeType: 'image/png', buffer: logoPng })
await p.getByText('Logo saved').waitFor({ timeout: 20000 })
const kept = sql(`select settings->>'logo_mono_url' from tenants where id='${T}'`)
assert(kept.includes('/storage/v1/object/public/branding/'), 'the logo is kept in the cloud: ' + kept.slice(0, 80))
await p.goto(`${APP}/sales`); await p.locator('tbody tr[tabindex="0"]').first().click()
n = jobs.length
await p.getByRole('button', { name: 'Reprint (COPY)' }).click()
const uploaded = receipt(await next(n + 1, 'receipt with the uploaded logo'), 576, 'hub-print-logo-uploaded')
assert(uploaded.height > none.rows + 40, `the uploaded logo is on the paper: ${uploaded.height} rows against ${none.rows}`)
assert(await dialogs() === 0, 'and no print dialog opened')
await p.keyboard.press('Escape')
sql(`update tenants set logo_url = null, settings = settings - 'logo_mono_url' where id='${T}'`)
log(`logo: uploaded in Settings and printed from the cloud (${uploaded.height - none.rows} rows); left out when it cannot be read or does not arrive (${stuck.ms} ms), never held back`)

// ---------- cash out, a cash refund and an opening without a sale: each is on record, and each opens the drawer
await p.goto(APP + '/shift'); await p.getByText('Current shift').waitFor()
n = jobs.length
await p.getByRole('button', { name: 'Cash out' }).click(); await p.fill('#cm-amount', '5')
await p.fill('#cm-reason', 'Change for the bakery'); await p.getByRole('dialog').getByRole('button', { name: 'Save', exact: true }).click()
assert((await next(n + 1, 'drawer at cash out')).toString('hex') === KICK2, 'cash out opens the drawer')
n = jobs.length
await p.fill('#drawer-reason', 'Customer needed change'); await p.getByRole('button', { name: 'Log drawer opening' }).click()
assert((await next(n + 1, 'drawer without a sale')).toString('hex') === KICK2, 'an opening without a sale opens the drawer')
await p.getByText('Drawer opening logged.').waitFor()
assert(sql(`select count(*) from audit_log where tenant_id='${T}' and action='drawer.no_sale' and reason='Customer needed change'`) === '1', 'and it is in the audit log')
log('cash out and an opening without a sale open the drawer; the opening is in the audit log')

// ---------- the X report goes to the same printer, without the print dialog
n = jobs.length
const before = await dialogs()
await p.getByRole('button', { name: 'Print X report' }).click()
const xr = receipt(await next(n + 1, 'X report'), 576, 'hub-print-x-report')
assert(xr.height > 300, `the X report is on the paper: ${xr.height} rows`)
assert(await dialogs() === before, 'and no print dialog opened')
log(`the X report prints straight on the printer (${xr.height} rows)`)

// ---------- closing the shift: the drawer opens for the count and the Z report prints on the same printer
n = jobs.length
const beforeZ = await dialogs()
await p.fill('#shift-counted', '56.5'); await p.getByRole('button', { name: 'Close shift and print Z report' }).click()
await p.locator('.zreport').waitFor()
await waitFor(() => jobs.length >= n + 1, 15000, 'Z report')
await sleep(1500)
const zJobs = jobs.slice(n)
const zr = receipt(zJobs.find((j) => j.length > 1000), 576, 'hub-print-z-report')
assert(zr.height > xr.height, `the Z report is on the paper, longer than the X report: ${zr.height} rows`)
assert(zJobs.filter((j) => j.length > 1000).length === 1, 'the Z report printed once')
assert(await dialogs() === beforeZ, 'and no print dialog opened')
log(`closing the shift prints the Z report straight on the printer (${zr.height} rows; ${zJobs.length - 1} drawer opening)`)
// a new shift for the checks that follow
n = jobs.length
await p.fill('#shift-float', '50'); await p.getByRole('button', { name: 'Open shift' }).click(); await p.getByText('Current shift').waitFor()
await sleep(1500)

// ---------- what the hub refuses, asked directly by a device on the shop network
const talk = (msgs, ms = 2500) => new Promise((ok) => { const got = [], w = new WebSocket(`${HUB.replace('http', 'ws')}/ws`); w.onopen = () => msgs.forEach((m) => w.send(JSON.stringify(m))); w.onmessage = (e) => { const m = JSON.parse(e.data); if (m.type === 'print.result') got.push(m) }; w.onclose = () => ok(got); setTimeout(() => w.close(), ms) })
const hello = { type: 'hello', code, role: 'pos' }
const blank = (w, h) => Buffer.alloc(Math.ceil(w / 8) * h, 0x0f).toString('base64')
const id = () => crypto.randomUUID()
n = jobs.length
assert((await talk([{ type: 'receipt.print', job: id(), printer: P1, width: 576, height: 40, data: blank(576, 40) }, { type: 'drawer.open', job: id(), printer: P1 }])).length === 0, 'a device that is not paired gets no answer')
await quiet(n, 'not paired')
const refused = await talk([hello,
  { type: 'receipt.print', job: 'a1', printer: P1, width: 576, height: 40, data: blank(576, 40) },
  { type: 'receipt.print', job: id(), printer: crypto.randomUUID(), width: 576, height: 40, data: blank(576, 40) },
  { type: 'receipt.print', job: id(), printer: P1, width: 384, height: 40, data: blank(384, 40) },
  { type: 'receipt.print', job: id(), printer: P1, width: 576, height: 40, data: blank(576, 39) },
  { type: 'receipt.print', job: id(), printer: P1, width: 576, height: 8001, data: blank(576, 8001) },
  { type: 'receipt.print', job: id(), printer: P1, width: 576, height: 40 },
  { type: 'drawer.open', job: id(), printer: P2 },
  { type: 'drawer.open', job: id(), printer: crypto.randomUUID(), ip: '127.0.0.1', port: PRINTER_PORT }])
assert(JSON.stringify(refused.map((m) => m.error)) === JSON.stringify(['bad_job', 'unknown_printer', 'bad_image', 'bad_image', 'bad_image', 'bad_image', 'no_drawer', 'unknown_printer']), 'refusals: ' + JSON.stringify(refused.map((m) => m.error)))
await quiet(n, 'refused jobs')
log('the hub refuses: an unknown printer, a picture of the wrong size or too long, a drawer the printer does not have, an address sent by a device')
// an address or printer commands in the message change nothing: the job goes to the listed printer, as a picture
const sneaky = Buffer.alloc(72 * 40); Buffer.from(KICK2, 'hex').copy(sneaky, 0)
const j1 = id()
const twice = await talk([hello,
  { type: 'receipt.print', job: j1, printer: P1, ip: '10.9.9.9', port: 1, drawer: true, width: 576, height: 40, data: sneaky.toString('base64') },
  { type: 'receipt.print', job: j1, printer: P1, width: 576, height: 40, data: sneaky.toString('base64') }])
assert(twice.length === 2 && twice.every((m) => m.ok === true && m.job === j1), 'both asks are answered: ' + JSON.stringify(twice))
const one = read(await next(n + 1, 'a job asked twice'))
assert(one.kick === null && one.height === 40 && one.bits.equals(sneaky) && one.tail === '1b64041d564200', 'printed once, as a picture only: no drawer pulse, whatever the message says')
const j2 = id()
const kicks = await talk([hello, { type: 'drawer.open', job: j2, printer: P1 }, { type: 'drawer.open', job: j2, printer: P1 }])
assert(kicks.length === 2 && (await next(n + 2, 'a drawer asked twice')).toString('hex') === KICK2, 'the drawer opens once for one ask')
// 58 mm paper: the hub wants the picture of that printer's own width
const narrow = await talk([hello, { type: 'receipt.print', job: id(), printer: P2, width: 384, height: 24, data: blank(384, 24) }])
assert(narrow[0]?.ok === true && read(await next(n + 3, '58 mm job')).per === 48, '58 mm paper takes 384 dots')
// the other connector pin
sql(`update receipt_printers set drawer_pin = 5 where id='${P1}'`)
hub.kill(); await sleep(500); hubOut = ''; hub = startHub()
await waitFor(() => /PAIRING CODE/.test(hubOut), 20000, 'hub restart')
await talk([hello, { type: 'drawer.open', job: id(), printer: P1 }])
assert((await next(n + 4, 'drawer on pin 5')).toString('hex') === KICK5, 'a drawer wired to pin 5 gets its pulse on pin 5')
log('a job asked twice is done once; a message cannot add a drawer pulse or an address; 58 mm and pin 5 are honoured')

// ---------- the printer is off: the till opens the print dialog instead, once, and nothing is lost
await new Promise((ok) => printer.close(ok))
await p.goto(`${APP}/sales`); await p.locator('tbody tr[tabindex="0"]').first().click()
await p.getByText('Connected', { exact: false }).first().waitFor({ timeout: 1000 }).catch(() => {})
await waitFor(async () => (await p.evaluate(() => localStorage.getItem('zt.rprinter'))) === P1, 3000, 'printer still chosen')
n = jobs.length
await sleep(2500) // the till reconnects to the restarted hub
await p.getByRole('button', { name: 'Reprint (COPY)' }).click()
await waitFor(async () => (await dialogs()) === 1, 20000, 'print dialog as the fallback')
assert(jobs.length === n, 'nothing reached a printer')
assert((await (await fetch(`${HUB}/api/hub`)).json()).receipt_printers.find((x) => x.name === 'Counter 1').ok === false, 'the hub shows the printer as not answering')
log('printer off: the print dialog opens instead')

// ---------- an older hub (no receipt printing): the till keeps printing through the dialog
hub.kill(); await sleep(500)
const old = new WebSocketServer({ port: 8799, path: '/ws' })
old.on('connection', (w) => w.on('message', (raw) => { const m = JSON.parse(raw); if (m.type === 'hello') { w.send(JSON.stringify({ type: 'welcome', hub: null, cloud_online: true, stations: [] })); w.send(JSON.stringify({ type: 'snapshot', tickets: [] })) } }))
const beat = setInterval(() => old.clients.forEach((w) => w.send(JSON.stringify({ type: 'status', cloud_online: true, pending_sync: 0 }))), 3000)
await p.goto(APP + '/settings?tab=device')
await p.getByText('Connected to the hub').waitFor({ timeout: 30000 })
await p.getByText('The Branch Hub in this branch is an older version.').waitFor()
assert(await p.locator('#rprinter-test').isDisabled(), 'no straight printing through an older hub')
await p.goto(`${APP}/sales`); await p.locator('tbody tr[tabindex="0"]').first().click()
await p.getByRole('button', { name: 'Reprint (COPY)' }).click()
await waitFor(async () => (await dialogs()) === 1, 8000, 'dialog with an older hub') // counted afresh on every page load
log('an older hub: the till says so and prints through the dialog as before')
clearInterval(beat); old.close()

await browser.close()
console.log('\nHUB PRINT E2E PASSED')
process.exit(0)
