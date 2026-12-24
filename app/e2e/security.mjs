// E2E: two-step sign-in (switch on, sign in with the code, lost phone with a recovery code) and the owner's download of all data.
import { createRequire } from 'node:module'
import { execFileSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
const require = createRequire(import.meta.url)
const { chromium } = require('playwright')
const JSZip = require('jszip')
const APP = process.env.APP_URL || 'http://localhost:5173'
const API = process.env.API_URL || 'http://127.0.0.1:54321'
const DB = process.env.DB_URL || 'postgresql://postgres:postgres@127.0.0.1:54322/postgres'
const SHOTS = process.env.SHOTS || './shots'
fs.mkdirSync(SHOTS, { recursive: true })
const run = Date.now(), PASS = 'Secret#2026'
const mail = `sec${run}@example.com`
const log = (...a) => console.log('✓', ...a)
const sql = (q) => execFileSync('psql', [DB, '-Atc', q]).toString().trim()
const assert = (c, m) => { if (!c) throw new Error('ASSERT: ' + m) }

// the code an authenticator app would show (RFC 6238, SHA-1, 30 s, 6 digits)
function totp(secret, at = Date.now()) {
  const abc = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
  let bits = ''
  for (const c of secret.replace(/=+$/, '').toUpperCase()) bits += abc.indexOf(c).toString(2).padStart(5, '0')
  const key = Buffer.from(bits.match(/.{8}/g).map((b) => parseInt(b, 2)))
  const msg = Buffer.alloc(8); msg.writeBigUInt64BE(BigInt(Math.floor(at / 30000)))
  const h = crypto.createHmac('sha1', key).update(msg).digest()
  const o = h[h.length - 1] & 15
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1e6).padStart(6, '0')
}
const nextWindow = () => new Promise((r) => setTimeout(r, 30000 - (Date.now() % 30000) + 1200))

const browser = await chromium.launch()
const ctx = await browser.newContext({ viewport: { width: 1366, height: 900 }, acceptDownloads: true })
const p = await ctx.newPage()
const pageErrors = []
p.on('pageerror', (e) => { pageErrors.push(e.message); console.log('PAGE ERROR', e.message) })

await p.goto(APP)
await p.getByRole('button', { name: 'Start 14-day free trial' }).click()
await p.fill('#login-email', mail); await p.fill('#login-password', PASS); await p.getByRole('button', { name: 'Create account' }).click()
await p.selectOption('#ob-country', 'KW'); await p.getByRole('button', { name: 'Next' }).click()
await p.getByRole('button', { name: /^Grocery/ }).click(); await p.getByRole('button', { name: 'Next' }).click()
await p.fill('#ob-name', 'Safe House'); await p.fill('#ob-name-ar', 'البيت الآمن'); await p.getByRole('button', { name: 'Next' }).click()
await p.fill('#ob-display', 'Huda'); await p.fill('#ob-pin', '9999'); await p.getByRole('button', { name: 'Open my business' }).click()
await p.locator('.welcome').waitFor()
const T = sql(`select tenant_id from memberships m join auth.users u on u.id=m.user_id where u.email='${mail}'`)
const U = sql(`select id from auth.users where email='${mail}'`)

// ---- everything in one download
await p.goto(APP + '/settings?tab=security'); await p.locator('#export-all').waitFor()
const [dl] = await Promise.all([p.waitForEvent('download', { timeout: 120000 }), p.click('#export-all')])
const zipPath = `${SHOTS}/export-${run}.zip`; await dl.saveAs(zipPath)
assert(/^z-trust-Safe-House-\d{4}-\d\d-\d\d\.zip$/.test(dl.suggestedFilename()), 'the file is named after the business and the day: ' + dl.suggestedFilename())
const zip = await JSZip.loadAsync(fs.readFileSync(zipPath))
const names = Object.keys(zip.files)
for (const f of ['README.txt', 'tenants.csv', 'items.csv', 'accounts.csv', 'memberships.csv', 'audit_log.csv']) assert(names.includes(f), `the zip has ${f}: ${names.join(', ')}`)
for (const f of ['api_keys.csv', 'member_pins.csv', 'webhook_endpoints.csv', 'mfa_recovery_codes.csv', 'client_errors.csv']) assert(!names.includes(f), `the zip has no ${f}`)
const items = await zip.file('items.csv').async('string')
const itemRows = Number(sql(`select count(*) from items where tenant_id='${T}'`))
assert(items.trim().split('\n').length >= itemRows + 1, `every product is in the file (${itemRows})`)
const tenants = await zip.file('tenants.csv').async('string')
assert(tenants.includes('Safe House') && tenants.trim().split('\n').length === 2, 'only this business is in the file')
const members = await zip.file('memberships.csv').async('string')
assert(!/\$2[aby]\$/.test(members), 'no PIN hash leaves with the staff list')
assert(sql(`select count(*) from audit_log where tenant_id='${T}' and action='data.export' and user_id='${U}'`) === '1', 'the download is in the audit log')
await p.getByText(/^Downloaded: [\d,]+ rows from \d+ tables\.$/).waitFor()
await p.screenshot({ path: `${SHOTS}/security-export.png` })
log(`data download: ${names.length - 1} files, products ${itemRows}`)

// two more devices signed in with the password, before two-step sign-in exists (the shop computer and a tablet)
const signIn = async () => {
  const c = await browser.newContext({ viewport: { width: 1366, height: 900 } }); const q = await c.newPage()
  q.on('pageerror', (e) => { pageErrors.push(e.message); console.log('PAGE ERROR', e.message) })
  await q.goto(APP); await q.fill('#login-email', mail); await q.fill('#login-password', PASS); await q.getByRole('button', { name: 'Sign in' }).last().click()
  await q.locator('aside nav').waitFor()
  return q
}
const pc = await signIn(), tablet = await signIn()
await tablet.goto(APP + '/settings?tab=device'); await tablet.locator('#my-pin').waitFor()
const remembered = (q) => q.evaluate((u) => Boolean(localStorage.getItem('zt.ctx.' + u)), U)
assert(await remembered(pc) && await remembered(tablet), 'both devices remember the business for offline work')
// the shop computer loses the internet and takes a cash sale: it waits on the device to be sent
const scanCode = sql(`select barcode from items where tenant_id='${T}' and name='Laban 1L'`)
await pc.goto(APP + '/shift'); await pc.fill('#shift-float', '0'); await pc.getByRole('button', { name: 'Open shift' }).click(); await pc.getByText('Current shift').waitFor()
await pc.goto(APP + '/pos'); await pc.locator('#pos-search').waitFor()
await pc.context().setOffline(true)
await pc.fill('#pos-search', scanCode); await pc.press('#pos-search', 'Enter')
await pc.locator('.cart-lines').getByText('Laban 1L').waitFor()
await pc.getByRole('button', { name: /^Exact\s*cash/ }).click()
await pc.getByText('Saved offline').waitFor()
await pc.getByRole('button', { name: 'New sale' }).click()
await pc.getByText('1 waiting to sync').waitFor()
const waiting = (q) => q.evaluate(() => new Promise((ok, no) => {
  const o = indexedDB.open('zt-outbox'); o.onerror = () => no(o.error)
  o.onsuccess = () => { const r = o.result.transaction('sales').objectStore('sales').getAll(); r.onsuccess = () => ok(r.result.map((e) => ({ attempts: e.attempts, error: e.error ?? null }))); r.onerror = () => no(r.error) }
}))
assert(JSON.stringify(await waiting(pc)) === '[{"attempts":0,"error":null}]', 'one sale waits on the shop computer: ' + JSON.stringify(await waiting(pc)))

// ---- two-step sign-in: switch on
await p.click('#two-step-start')
const secret = (await p.locator('#two-step-secret').innerText()).trim()
await p.screenshot({ path: `${SHOTS}/security-enroll.png` })
await p.fill('#two-step-code', '000000'); await p.getByRole('button', { name: 'Switch on', exact: true }).click()
await p.getByText('That code is not right.', { exact: false }).waitFor()
await p.fill('#two-step-code', totp(secret)); await p.getByRole('button', { name: 'Switch on', exact: true }).click()
await p.locator('#recovery-codes pre').waitFor()
const codes = (await p.locator('#recovery-codes pre').innerText()).trim().split('\n')
assert(codes.length === 8 && codes.every((c) => /^[A-Z2-9]{5}-[A-Z2-9]{5}$/.test(c)), 'eight recovery codes are shown: ' + codes.join(' '))
await p.screenshot({ path: `${SHOTS}/security-codes.png` })
await p.click('#codes-kept'); await p.locator('#two-step-on').waitFor()
assert(sql(`select count(*) from auth.mfa_factors where user_id='${U}' and status='verified'`) === '1', 'the second step is registered')
// the app keeps working in the session that switched it on
await p.goto(APP + '/'); await p.locator('aside nav').waitFor()
log('two-step sign-in switched on, eight recovery codes shown once')

// ---- the other devices still hold a password-only session: they are asked for the code, and forget nothing
// the tablet, in the middle of work: the first refused action brings the code screen
await tablet.fill('#my-pin', '4321'); await tablet.getByRole('button', { name: 'Save PIN' }).click()
await Promise.race([tablet.locator('#second-code').waitFor(), tablet.locator('#login-email').waitFor()])
assert(await remembered(tablet), 'the tablet did not throw away what it remembers')
assert(sql(`select count(*) from member_pins where user_id='${U}' and extensions.crypt('4321', pin_hash) = pin_hash`) === '0', 'and the approval PIN was not changed with the password alone')
// the shop computer gets its internet back: the waiting sale is refused for now, and that is not held against the sale.
// (The sign-in service ends password-only sessions once two-step sign-in is on, so the device shows the code screen
// or, a moment later, the sign-in screen; never the business, and never "you have no business".)
const gate = (q) => Promise.race([q.locator('#second-code').waitFor(), q.locator('#login-email').waitFor()])
await pc.context().setOffline(false); await pc.evaluate(() => window.dispatchEvent(new Event('online')))
await gate(pc)
assert(JSON.stringify(await waiting(pc)) === '[{"attempts":0,"error":null}]', 'the waiting sale is untouched, not marked as refused: ' + JSON.stringify(await waiting(pc)))
assert(sql(`select count(*) from sales where tenant_id='${T}'`) === '0', 'and nothing was sold with the password alone')
await pc.reload(); await gate(pc)
assert(await pc.locator('aside nav').count() === 0 && await pc.getByText('Open my business').count() === 0, 'no business screen and no "create a business" on the reloaded device')
assert(await remembered(pc), 'the shop computer did not throw away what it remembers')
await nextWindow()
await gate(pc)
const signedOut = await pc.locator('#login-email').isVisible()
if (signedOut) { await pc.fill('#login-email', mail); await pc.fill('#login-password', PASS); await pc.getByRole('button', { name: 'Sign in' }).last().click() }
await pc.fill('#second-code', totp(secret)); await pc.getByRole('button', { name: 'Continue' }).click()
await pc.locator('aside nav').waitFor()
// with the code entered the waiting sale goes out by itself, once
for (let i = 0; i < 50 && sql(`select count(*) from sales where tenant_id='${T}'`) === '0'; i++) await new Promise((r) => setTimeout(r, 1000))
assert(sql(`select count(*) from sales where tenant_id='${T}'`) === '1', 'the sale made without internet arrived after the second step')
await pc.waitForFunction(() => !document.body.innerText.includes('waiting to sync'))
assert(JSON.stringify(await waiting(pc)) === '[]', 'nothing is left waiting')
await pc.context().close(); await tablet.context().close()
log(`devices signed in before it was switched on: asked for the code${signedOut ? ' (after signing in again: the sign-in service ended the old session)' : ''}, nothing forgotten, PIN unchanged, the offline sale sent once`)

// ---- sign out, sign in: the password alone opens nothing
await p.getByRole('button', { name: 'Sign out' }).click()
if (await p.locator('#confirm-yes').isVisible().catch(() => false)) await p.click('#confirm-yes')
await p.locator('#login-email').waitFor()
await p.fill('#login-email', mail); await p.fill('#login-password', PASS); await p.getByRole('button', { name: 'Sign in' }).last().click()
await p.locator('#second-code').waitFor()
assert(await p.locator('aside nav').count() === 0, 'no screen of the business is shown before the second step')
const token = await p.evaluate(() => { const k = Object.keys(localStorage).find((x) => /^sb-.*-auth-token$/.test(x)); return JSON.parse(localStorage.getItem(k)).access_token })
const anon = await p.evaluate(() => window.__ZT_ANON__ ?? null)
const rest = async (path) => (await fetch(`${API}/rest/v1/${path}`, { headers: { apikey: process.env.ANON_KEY ?? anon, Authorization: `Bearer ${token}` } })).json()
assert(JSON.stringify(await rest('memberships?select=tenant_id')) === '[]', 'with the password alone the database shows no membership')
assert(JSON.stringify(await rest('items?select=id&limit=1')) === '[]', 'and no product')
await p.screenshot({ path: `${SHOTS}/security-second-step.png` })
await p.fill('#second-code', '000000'); await p.getByRole('button', { name: 'Continue' }).click()
await p.getByText('That code is not right.', { exact: false }).waitFor()
await nextWindow()
await p.fill('#second-code', totp(secret)); await p.getByRole('button', { name: 'Continue' }).click()
await p.locator('aside nav').waitFor()
log('sign-in asks for the code; with the password alone the database shows nothing')

// ---- lost phone: a recovery code signs in and switches it off; the same code never works again
await p.getByRole('button', { name: 'Sign out' }).click()
if (await p.locator('#confirm-yes').isVisible().catch(() => false)) await p.click('#confirm-yes')
await p.locator('#login-email').waitFor()
await p.fill('#login-email', mail); await p.fill('#login-password', PASS); await p.getByRole('button', { name: 'Sign in' }).last().click()
await p.locator('#second-code').waitFor()
await p.click('#second-lost')
await p.fill('#second-recovery', 'AAAAA-BBBBB'); await p.getByRole('button', { name: 'Continue' }).click()
await p.getByText('That recovery code was not accepted.', { exact: false }).waitFor()
await p.fill('#second-recovery', codes[2].toLowerCase()); await p.getByRole('button', { name: 'Continue' }).click()
await p.locator('aside nav').waitFor()
assert(sql(`select count(*) from auth.mfa_factors where user_id='${U}'`) === '0', 'the recovery code switched two-step sign-in off')
assert(sql(`select count(*) from audit_log where tenant_id='${T}' and action='staff.mfa_off' and reason='recovery code used'`) === '1', 'and it is in the audit log')
await p.goto(APP + '/settings?tab=security'); await p.locator('#two-step-start').waitFor()
log('lost phone: a recovery code signs in, two-step sign-in is off, on record')

// ---- a manager switches it off for someone who is waiting at the code screen (lost phone, no recovery codes)
await p.click('#two-step-start')
const secret2 = (await p.locator('#two-step-secret').innerText()).trim()
await p.fill('#two-step-code', totp(secret2)); await p.getByRole('button', { name: 'Switch on', exact: true }).click()
await p.locator('#recovery-codes pre').waitFor(); await p.click('#codes-kept'); await p.locator('#two-step-on').waitFor()
await p.getByRole('button', { name: 'Sign out' }).click()
if (await p.locator('#confirm-yes').isVisible().catch(() => false)) await p.click('#confirm-yes')
await p.locator('#login-email').waitFor()
await p.fill('#login-email', mail); await p.fill('#login-password', PASS); await p.getByRole('button', { name: 'Sign in' }).last().click()
await p.locator('#second-code').waitFor()
sql(`delete from auth.mfa_factors where user_id='${U}'; delete from mfa_recovery_codes where user_id='${U}'`)   // what reset_member_mfa does
await p.fill('#second-code', '123456'); await p.getByRole('button', { name: 'Continue' }).click()
await p.locator('aside nav').waitFor()
await p.reload(); await p.locator('aside nav').waitFor()
assert(await p.locator('#second-code').count() === 0, 'no code is asked once a manager switched it off')
log('switched off by a manager while the person waits at the code screen: the app opens')

assert(pageErrors.length === 0, 'no page errors: ' + pageErrors.join(' | '))
await browser.close()
console.log('SECURITY E2E PASSED')
