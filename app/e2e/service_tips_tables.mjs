// E2E: a restaurant evening: tables moved and merged, the service charge on the bill, tips by card and in cash, tips handed to the staff.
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
const mail = `svc${run}@example.com`
const log = (...a) => console.log('✓', ...a)
const sql = (q) => execFileSync('psql', [DB, '-Atc', q]).toString().trim()
const assert = (c, m) => { if (!c) throw new Error('ASSERT: ' + m) }

const browser = await chromium.launch()
const ctx = await browser.newContext({ viewport: { width: 1366, height: 900 } })
const p = await ctx.newPage()
const pageErrors = []
p.on('pageerror', (e) => { pageErrors.push(e.message); console.log('PAGE ERROR', e.message) })
await p.addInitScript(() => { window.print = () => setTimeout(() => window.dispatchEvent(new Event('afterprint')), 50) })

await p.goto(APP)
await p.getByRole('button', { name: 'Start 14-day free trial' }).click()
await p.fill('#login-email', mail); await p.fill('#login-password', PASS); await p.getByRole('button', { name: 'Create account' }).click()
await p.selectOption('#ob-country', 'SA'); await p.getByRole('button', { name: 'Next' }).click()
await p.getByRole('button', { name: /^Restaurant/ }).click(); await p.getByRole('button', { name: 'Next' }).click()
await p.fill('#ob-name', 'Grill Garden'); await p.getByRole('button', { name: 'Next' }).click()
await p.fill('#ob-display', 'Nora'); await p.fill('#ob-pin', '9999'); await p.uncheck('#ob-sample').then(() => p.getByRole('button', { name: 'Open my business' }).click())
await p.locator('.welcome').waitFor()
const T = sql(`select tenant_id from memberships m join auth.users u on u.id=m.user_id where u.email='${mail}'`)
const tn = sql(`select vat_rate || '/' || prices_include_tax || '/' || currency from tenants where id='${T}'`)
assert(tn === '15/true/SAR' || tn === '15.00/true/SAR', 'a Saudi restaurant: 15% tax inside the prices: ' + tn)
sql(`insert into items(tenant_id,name,name_ar,price,cost) values ('${T}','Burger','برجر',3000,1200),('${T}','Juice','عصير',1000,300)`)
sql(`insert into dining_tables(tenant_id,branch_id,name,seats) select '${T}', id, x, 4 from branches, unnest(array['T1','T2','T3']) x where tenant_id='${T}'`)
const bal = (key) => Number(sql(`select coalesce(sum(l.credit - l.debit),0) from journal_lines l join accounts a on a.id=l.account_id where l.tenant_id='${T}' and a.system_key='${key}'`))
await p.reload(); await p.locator('aside nav').waitFor()

// ---- settings: 10% service charge on table orders, tips on
await p.goto(APP + '/settings?tab=business'); await p.locator('#b-svc-pct').waitFor()
await p.fill('#b-svc-pct', '45'); await p.click('#b-svc-save'); await p.getByText('Enter a service charge between 0 and 30 percent.').waitFor()
await p.fill('#b-svc-pct', '10'); await p.check('#b-tips'); await p.click('#b-svc-save')
await p.locator('#svc-card').getByText('Saved').waitFor()
assert(sql(`select (settings->>'service_charge_pct') || '/' || (settings->>'service_charge_on') || '/' || (settings->>'tips_enabled') from tenants where id='${T}'`) === '10/tables/true', 'the setting is saved')
await p.locator('#svc-card').screenshot({ path: `${SHOTS}/svc-settings.png` })
log('settings: service charge 10% on table orders, tips recorded; 45% is refused')

await p.getByRole('link', { name: 'Shift', exact: true }).click(); await p.fill('#shift-float', '100'); await p.getByRole('button', { name: 'Open shift' }).click()
await p.getByText('Current shift').waitFor()
await p.getByRole('link', { name: 'Sell', exact: true }).click(); await p.locator('.tile', { hasText: 'Burger' }).waitFor()

// ---- two tables are served
const tableBtn = () => p.locator('.tables-btn')
await tableBtn().click(); await p.locator('[data-table="T1"]').click()
await p.locator('.tile', { hasText: 'Burger' }).click()
await p.getByRole('button', { name: 'Send to kitchen' }).click(); await p.getByText('Sent to the kitchen').waitFor()
await tableBtn().click(); await p.locator('[data-table="T2"]').click()
await p.locator('.tile', { hasText: 'Juice' }).click()
await p.getByRole('button', { name: 'Send to kitchen' }).click(); await p.getByText('Sent to the kitchen').waitFor()

// ---- T1 moves to T3; a busy table as the place to go asks before joining the bills
await tableBtn().click(); await p.click('#tables-move')
await p.getByText('Choose the table to move.').waitFor()
await p.locator('[data-table="T1"]').click()
await p.getByText('Now choose where T1 goes', { exact: false }).waitFor()
await p.screenshot({ path: `${SHOTS}/svc-move.png` })
await p.locator('[data-table="T3"]').click()
await p.locator('#tables-note', { hasText: 'T1 moved to T3.' }).waitFor()
assert(sql(`select t.name from open_orders o join dining_tables t on t.id=o.table_id where o.tenant_id='${T}' and o.status='open' order by t.name`) === 'T2\nT3', 'the order is on T3 now')
assert(sql(`select string_agg(distinct table_no, ',') from kitchen_tickets where tenant_id='${T}' and table_no <> 'T2'`) === 'T3', 'the kitchen sees T3')
await p.click('#tables-move'); await p.locator('[data-table="T3"]').click(); await p.locator('[data-table="T2"]').click()
await p.getByText('Put T3 and T2 on one bill?').waitFor()
await p.click('#merge-yes')
await p.locator('#tables-note', { hasText: 'T3 is now on the bill of T2.' }).waitFor()
assert(sql(`select count(*) || '/' || max(jsonb_array_length(lines)) from open_orders where tenant_id='${T}' and status='open'`) === '1/2', 'one open order with both lines')
log('tables: T1 moved to T3, then T3 joined the bill of T2')

// ---- the bill of T2: 30 + 10 = 40, service charge 4, total 44; the guest adds 5 on the card as a tip
await p.locator('[data-table="T2"]').click()
await p.locator('#svc-row').waitFor()
assert(/Service charge 10%/.test(await p.locator('#svc-row').innerText()) && /4\.00/.test(await p.locator('#svc-row').innerText()), 'the service charge is on the bill: ' + await p.locator('#svc-row').innerText())
assert((await p.locator('.paper-totals .grand').innerText()).includes('44.00'), 'the total includes it')
await p.screenshot({ path: `${SHOTS}/svc-cart.png` })
await p.locator('.pay-btn').click()
await p.getByRole('radio', { name: 'Card' }).click(); await p.getByRole('button', { name: 'Add payment' }).click()
await p.fill('#pay-tip', '5')
await p.locator('#tip-note', { hasText: '49.00' }).waitFor()
await p.screenshot({ path: `${SHOTS}/svc-pay-tip.png` })
await p.getByRole('button', { name: /^Complete sale/ }).click(); await p.getByText('Sale complete').waitFor()
const s1 = sql(`select id from sales where tenant_id='${T}' order by created_at desc limit 1`)
assert(sql(`select total || '/' || paid_total || '/' || tax_total from sales where id='${s1}'`) === '4400/4400/573', 'the invoice is 44.00 with its tax: ' + sql(`select total || '/' || paid_total || '/' || tax_total from sales where id='${s1}'`))
assert(sql(`select line_total || '/' || tax_amount from sale_lines where sale_id='${s1}' and item_id is null and name='Service charge'`) === '400/52', 'the service charge is a line with its own tax')
assert(sql(`select amount || '/' || tender from sale_tips where sale_id='${s1}'`) === '500/card', 'the tip is recorded apart from the invoice')
assert(bal('tips_payable') === 500, 'and is owed to the staff')
assert(sql(`select count(*) from audit_log where tenant_id='${T}' and action in ('sale.open_item','sale.no_service_charge')`) === '0', 'nothing to explain')
assert(sql(`select count(*) from kitchen_ticket_items ki join kitchen_tickets k on k.id=ki.ticket_id where k.tenant_id='${T}' and ki.name='Service charge'`) === '0', 'the kitchen never sees the service charge')
await p.getByRole('button', { name: 'New sale' }).click()
log('T2 paid: 40.00 + 10% = 44.00, 5.00 tip on the card (card charged 49.00)')

// ---- a counter sale has no service charge; a cash tip comes out of the change
await p.locator('.tile', { hasText: 'Juice' }).click()
assert(await p.locator('#svc-row').count() === 0, 'no service charge on a counter sale')
await p.locator('.pay-btn').click()
await p.fill('#pay-amount', '20'); await p.getByRole('button', { name: 'Add payment' }).click()
await p.fill('#pay-tip', '2'); await p.click('#tip-cash')
await p.locator('.pay-total', { hasText: 'Change after the tip' }).waitFor()
assert(/8\.00/.test(await p.locator('.pay-total').innerText()), 'the change is 10 less the 2 tip: ' + await p.locator('.pay-total').innerText())
await p.getByRole('button', { name: /^Complete sale/ }).click(); await p.getByText('Sale complete').waitFor()
const s2 = sql(`select id from sales where tenant_id='${T}' order by created_at desc limit 1`)
assert(sql(`select amount || '/' || tender from sale_tips where sale_id='${s2}'`) === '200/cash', 'the cash tip is recorded')
assert(sql(`select public._expected_cash(shift_id) from sales where id='${s2}'`) === '11200', 'the drawer should hold float 100 + sale 10 + tip 2')
await p.getByRole('button', { name: 'New sale' }).click()
log('counter sale 10.00 paid with 20.00: tip 2.00 in cash, change 8.00, drawer expects 112.00')

// ---- the owner takes the service charge off one bill: it sells, and is on the exceptions list
await tableBtn().click(); await p.locator('[data-table="T1"]').click()
await p.locator('.tile', { hasText: 'Burger' }).click()
await p.locator('#svc-row').waitFor(); await p.click('#svc-remove'); await p.locator('#svc-off-row').waitFor()
assert((await p.locator('.paper-totals .grand').innerText()).includes('30.00'), 'the bill is back to 30.00')
await p.getByRole('button', { name: /Exact cash/ }).click(); await p.getByText('Sale complete').waitFor(); await p.getByRole('button', { name: 'New sale' }).click()
assert(sql(`select count(*) || '/' || max(amount) from audit_log where tenant_id='${T}' and action='sale.no_service_charge'`) === '1/300', 'the bill without its service charge is listed with the amount left off')
log('a bill without the service charge: sold, and listed among the exceptions (3.00)')

// ---- the invoice shows its tip; the shift shows tips by tender; the tips leave the drawer for the staff
await p.getByRole('link', { name: 'Sales', exact: true }).click()
await p.getByText(sql(`select number from sales where id='${s1}'`)).first().click()
await p.locator('#sale-tip').waitFor()
assert(/5\.00/.test(await p.locator('#sale-tip').innerText()), 'the invoice shows the tip')
await p.keyboard.press('Escape')
await p.getByRole('link', { name: 'Shift', exact: true }).click()
await p.locator('[data-tips="cash"]').waitFor(); await p.locator('[data-tips="card"]').waitFor()
await p.getByRole('button', { name: 'Cash out' }).click()
await p.getByRole('dialog').getByRole('button', { name: 'Tips paid to staff' }).click()
const dlg = p.getByRole('dialog')
await dlg.locator('input').first().fill('2'); await dlg.locator('input').nth(1).fill('Tips of the evening')
await dlg.getByRole('button', { name: 'Save' }).click(); await dlg.waitFor({ state: 'detached' })
assert(bal('tips_payable') === 500, 'the cash tips handed over are no longer owed; the card tip still is: ' + bal('tips_payable'))
assert(sql(`select public._expected_cash(shift_id) from sales where id='${s2}'`) === '14000', 'the drawer: 100 + 10 + 30 (cash sales), tips in and out')
await p.screenshot({ path: `${SHOTS}/svc-shift.png`, fullPage: true })
log('shift: tips by cash and card shown; 2.00 handed to the staff from the drawer')

// ---- the tips report
await p.goto(APP + '/reports'); await p.locator('.rep-groups').waitFor()
await p.locator('.rep-group').getByRole('button', { name: 'Tips', exact: true }).click()
await p.waitForFunction(() => document.querySelector('#rep-title')?.textContent === 'Tips')
await p.waitForFunction(() => ![...document.querySelectorAll('.page [role="status"]')].some((e) => e.textContent?.includes('Loading')))
assert(await p.locator('#rep-error').count() === 0, 'the tips report loads')
const repText = await p.locator('.page').innerText()
assert(/Nora/.test(repText) && /7\.00/.test(repText) && /5\.00/.test(repText) && /2\.00/.test(repText), 'Nora took 7.00 in tips: 2.00 cash and 5.00 card')
await p.screenshot({ path: `${SHOTS}/svc-tips-report.png` })
log('tips report: by the person who took the payment')

assert(pageErrors.length === 0, 'no page errors: ' + pageErrors.join(' | '))
await browser.close()
console.log('SERVICE, TIPS AND TABLES E2E PASSED')
