// E2E: the shop loses internet while the Wi-Fi stays up. What the till may do, what it must refuse, and what reaches the books.
import { createRequire } from 'node:module'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
const { chromium } = createRequire(import.meta.url)('playwright')

const APP = process.env.APP_URL || 'http://localhost:5173'
const SB = process.env.SUPABASE_URL || 'http://127.0.0.1:54321'
const KEY = process.env.SERVICE_KEY
const DB = process.env.DB_URL || 'postgresql://postgres:postgres@127.0.0.1:54322/postgres'
const SHOTS = process.env.SHOTS || './shots'
fs.mkdirSync(SHOTS, { recursive: true })
const run = Date.now(), PASS = 'Secret#2026', mail = (n) => `${n}.off${run}@example.com`
const log = (...a) => console.log('✓', ...a)
const check = (ok, what) => { if (!ok) throw new Error(what); log(what) }
const sql = (q) => execFileSync('psql', [DB, '-Atc', q]).toString().trim()
const waitFor = async (fn, label, ms = 20000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await fn()) return; await new Promise((r) => setTimeout(r, 300)) } throw new Error(`timeout: ${label}`) }
const user = async (n) => (await (await fetch(`${SB}/auth/v1/admin/users`, { method: 'POST', headers: { apikey: KEY, Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ email: mail(n), password: PASS, email_confirm: true }) })).json()).id

process.on('uncaughtException', async (e) => { console.error(e); await p.screenshot({ path: `${SHOTS}/fail.png` }).catch(() => {}); process.exit(1) })
const browser = await chromium.launch()
const ctx = await browser.newContext({ viewport: { width: 1366, height: 860 } })
const p = await ctx.newPage()
p.setDefaultTimeout(12000)
p.on('pageerror', (e) => console.log('PAGE ERROR', e.message))
const asked = []; let answer = true
p.on('dialog', (d) => { asked.push(d.message()); void (answer ? d.accept() : d.dismiss()) })
const cut = async () => { await ctx.route(`${SB}/**`, (r) => r.abort('internetdisconnected')); await p.locator('.status').click(); await p.locator('.status.off').waitFor() }
const restore = async () => { await ctx.unroute(`${SB}/**`); await p.locator('.status').click().catch(() => {}); await p.locator('.status.ok').waitFor() }
const login = async (n) => { await p.fill('#login-email', mail(n)); await p.fill('#login-password', PASS); await p.locator('form button.primary').click(); await p.locator('.status').waitFor() }
const go = (name) => p.getByRole('link', { name, exact: true }).click()
const scan = async (code) => { await p.locator('.cats em', { hasText: '1200' }).waitFor(); await p.fill('#pos-search', code); await p.press('#pos-search', 'Enter') }
const cash = () => p.getByRole('button', { name: /Exact cash/ }).click()
const savedOffline = async () => { await p.getByText('Saved offline').waitFor(); await p.getByRole('button', { name: 'New sale' }).click() }
const discount = async (v) => { await p.keyboard.press('F6'); await p.fill('#discount-value', v); await p.getByRole('button', { name: 'Apply' }).click() }

// ---------- a shop with 1,200 products, an owner with a PIN and two cashiers
const [own, ali, sara] = await Promise.all(['own', 'ali', 'sara'].map(user))
const asOwner = (q) => sql(`select set_config('request.jwt.claim.sub','${own}',false); ${q}`).split('\n').pop()
const tenant = asOwner(`select public.create_tenant('{"name":"Big Shop","country_code":"KW","display_name":"Omar","pin":"9999"}')`)
sql(`insert into memberships(tenant_id,user_id,role,display_name) values ('${tenant}','${ali}','cashier','Ali'),('${tenant}','${sara}','cashier','Sara');
  insert into items(tenant_id,name,barcode,price,cost) select '${tenant}','Item '||to_char(g,'FM0000'),'9'||to_char(g,'FM0000'),1000,300 from generate_series(1,1200) g;
  insert into customers(tenant_id,name,credit_limit) values ('${tenant}','Diwan Co',50000)`)
const sales = (where = 'true') => Number(sql(`select count(*) from sales where tenant_id='${tenant}' and ${where}`))

await p.goto(APP); await login('ali')
await go('Shift'); await p.fill('#shift-float', '10'); await p.getByRole('button', { name: 'Open shift' }).click(); await p.getByText('Current shift').waitFor()
await go('Sell'); await scan('91200'); await p.locator('.cl-name', { hasText: 'Item 1200' }).waitFor()
log('product 1,200 of 1,200 can be scanned')
await p.getByRole('button', { name: 'Clear', exact: true }).last().click()

// ---------- the answer to a sale gets lost: the server has it, the till does not know
await ctx.route(`${SB}/rest/v1/rpc/complete_sale`, async (r) => { await r.fetch(); await r.abort('connectionreset') }, { times: 1 })
await scan('90001'); await cash(); await savedOffline()
await waitFor(async () => (await p.locator('.status em').count()) === 0, 'queue empty')
check(sales() === 1, 'a sale whose answer was lost is sent again without being booked twice')

// ---------- internet down, sign-in expired, browser restarted
await cut()
await p.evaluate(() => { const k = Object.keys(localStorage).find((x) => x.endsWith('-auth-token')); const s = JSON.parse(localStorage[k]); s.expires_at = 1000; localStorage[k] = JSON.stringify(s) })
let t0 = Date.now(); await p.reload(); await p.locator('.pos').waitFor()
check(Date.now() - t0 < 8000, `till reopened offline with an expired sign-in in ${((Date.now() - t0) / 1000).toFixed(1)} s`)
await p.locator('.status.off').waitFor()
sql(`update items set price = 1500 where tenant_id='${tenant}' and barcode='91100'`)
await scan('91100'); await cash(); await savedOffline()
log('sold offline at the price the till knew (1.000) while the office raised it to 1.500')

await scan('90002'); await discount('30'); await cash()
await p.getByText('a manager PIN cannot be checked').waitFor()
check(await p.locator('.cl-name').count() === 1, 'offline discount above the limit is refused before payment, cart kept')
await p.screenshot({ path: `${SHOTS}/o1-discount-blocked.png` })
await discount('5'); await cash(); await savedOffline()
await p.keyboard.press('F3'); await p.locator('.pick-list button', { hasText: 'Diwan Co' }).click()
await scan('90003'); await p.keyboard.press('F8')
check(await p.getByRole('radio', { name: 'On account' }).isDisabled() && await p.getByRole('radio', { name: 'Payment link' }).isDisabled(), 'offline: on account and payment link are switched off')
await p.getByRole('button', { name: 'Back to cart' }).click(); await p.getByRole('button', { name: 'Clear', exact: true }).last().click()

await go('Shift'); await p.getByText('Closing a shift needs internet').waitFor(); await p.fill('#shift-counted', '1')
check(await p.getByRole('button', { name: /Close shift and print/ }).isDisabled(), 'the shift stays open offline and cannot be closed blind')

// ---------- the till changes hands before anything is sent
asked.length = 0; answer = false; await p.getByRole('button', { name: 'Sign out' }).click(); await p.waitForTimeout(300)
check(/2 sales on this device/.test(asked[0] ?? ''), 'signing out warns about 2 unsent sales')
answer = true; await p.getByRole('button', { name: 'Sign out' }).click(); await p.locator('#login-email').waitFor()
await ctx.unroute(`${SB}/**`)
// meanwhile the owner takes discounts away from cashiers
sql(`update role_permissions set limit_value = 0 where tenant_id='${tenant}' and role='cashier' and permission='sale.discount'`)
await login('sara'); await go('Sales'); await p.getByText('Sold by Ali').first().waitFor()
await p.getByRole('button', { name: 'Sync now' }).last().click(); await p.waitForTimeout(1500)
check(sales() === 1 && await p.locator('[data-waiting]').count() === 2, "Ali's sales are not booked under Sara")
await p.getByRole('button', { name: 'Sign out' }).click(); await p.locator('#login-email').waitFor()
await login('ali'); await go('Sales')
await waitFor(() => sales() === 2, 'first sale synced')
check(sql(`select total||'|'||(created_by='${ali}')||'|'||(synced_at is not null) from sales where tenant_id='${tenant}' order by synced_at desc nulls last limit 1`) === '1000|true|true', "sent when Ali signed in again, under Ali's name, at the price the customer paid")
check(sql(`select count(*) from audit_log where tenant_id='${tenant}' and action='sale.old_price'`) === '1', 'the old price is on the exceptions report')

// ---------- a refused sale waits for a manager
await p.getByText('Needs a manager PIN').waitFor(); await p.screenshot({ path: `${SHOTS}/o2-waiting.png` })
await go('Shift'); asked.length = 0; answer = false; await p.fill('#shift-counted', '13'); await p.getByRole('button', { name: /Close shift and print/ }).click()
await waitFor(() => asked.length === 1, 'close warning'); check(/1 sales of this shift were refused/.test(asked[0]), 'closing the shift warns about the refused sale')
await go('Sales'); await p.getByRole('button', { name: 'Approve and send' }).click(); await p.fill('#approver-pin', '9999'); await p.keyboard.press('Enter')
await waitFor(() => sales() === 3, 'approved sale synced')
check(sql(`select approved_by='${own}' from sales where tenant_id='${tenant}' and total=950`) === 't', 'approved with the owner PIN and sent')

// ---------- removing a waiting sale leaves a trace
await go('Sell'); await cut(); await scan('90004'); await cash(); await savedOffline()
answer = true; await p.getByRole('button', { name: 'Sign out' }).click(); await p.locator('#login-email').waitFor()
await ctx.unroute(`${SB}/**`); await login('own'); await go('Sales')
await p.getByRole('button', { name: 'Discard' }).click(); await p.fill('#discard-reason', 'Test sale'); await p.getByRole('button', { name: 'Remove sale' }).click()
await waitFor(() => sql(`select amount||'|'||reason from audit_log where tenant_id='${tenant}' and action='sale.offline_discard'`) === '1000|Test sale', 'discard audited')
check(sales() === 3, 'a waiting sale can only be removed by a manager, with a reason, and the audit log keeps it')

// ---------- trial
sql(`update tenants set trial_ends_at = now() - interval '1 minute' where id='${tenant}'`)
await p.reload(); await go('Sell'); await p.getByText('The free trial has ended').waitFor(); await p.screenshot({ path: `${SHOTS}/o3-trial.png` })
await go('Reports'); await p.locator('.page').waitFor()
log('trial over: selling stops, reports stay open')
await browser.close()
console.log('E2E OFFLINE PASSED')
