// E2E: a salary advance is changed and cancelled; a customer is archived, comes back with a new sale, and is deleted only without history.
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
const mail = (n) => `${n}${run}@example.com`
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
await p.fill('#login-email', mail('adv')); await p.fill('#login-password', PASS); await p.getByRole('button', { name: 'Create account' }).click()
await p.selectOption('#ob-country', 'KW'); await p.getByRole('button', { name: 'Next' }).click()
await p.getByRole('button', { name: /^Grocery/ }).click(); await p.getByRole('button', { name: 'Next' }).click()
await p.fill('#ob-name', 'Advance House'); await p.fill('#ob-name-ar', 'بيت السلف'); await p.getByRole('button', { name: 'Next' }).click()
await p.fill('#ob-display', 'Huda'); await p.fill('#ob-pin', '9999'); await p.uncheck('#ob-sample').then(() => p.getByRole('button', { name: 'Open my business' }).click())
await p.locator('.welcome').waitFor()
const T = sql(`select tenant_id from memberships m join auth.users u on u.id=m.user_id where u.email='${mail('adv')}'`)
sql(`insert into items(tenant_id,name,name_ar,price,cost,barcode,track_stock) values ('${T}','Charger','شاحن',5000,2000,'CH1',true)`)
sql(`insert into stock_movements(tenant_id,branch_id,item_id,qty,reason,unit_cost) select '${T}', b.id, i.id, 50, 'adjustment', i.cost from items i, branches b where i.tenant_id='${T}' and b.tenant_id='${T}'`)
sql(`insert into customers(tenant_id,name,phone) values ('${T}','Old Regular','+96560000001'), ('${T}','Never Came','+96560000002'), ('${T}','Gulf Trading','+96560000003')`)
const bal = (key) => Number(sql(`select coalesce(sum(l.debit - l.credit),0) from journal_lines l join accounts a on a.id=l.account_id where l.tenant_id='${T}' and a.system_key='${key}'`))
await p.reload(); await p.locator('aside nav').waitFor()

// ---- an advance of 60, 20 a month
await p.getByRole('link', { name: 'HR & payroll' }).click()
await p.getByRole('button', { name: 'Add employee' }).click()
await p.fill('#emp-name', 'Sami'); await p.fill('#emp-basic_salary', '300')
await p.getByRole('dialog').getByRole('button', { name: 'Save' }).click(); await p.getByRole('dialog').waitFor({ state: 'detached' })
await p.getByRole('tab', { name: 'Advances' }).click()
await p.selectOption('#adv-emp', { label: 'Sami' }); await p.fill('#adv-amount', '60'); await p.fill('#adv-monthly', '20')
await p.getByRole('button', { name: 'Give advance' }).click()
const ask = await p.locator('.confirm-body').innerText()
assert(!/cannot be changed or cancelled/.test(ask), 'the confirmation no longer says an advance cannot be changed')
await p.click('#confirm-yes'); await p.getByText('Advance recorded.').waitFor()
const A = sql(`select id from employee_advances where tenant_id='${T}'`)
log('advance: 60.000 given, 20.000 a month')

// ---- the draft payroll deducts 20; the instalment is lowered to 15 and the draft follows
await p.getByRole('tab', { name: 'Payroll' }).click(); await p.getByRole('button', { name: 'Prepare payroll' }).click()
await p.getByRole('button', { name: 'Post to accounts' }).waitFor()
assert(sql(`select advance from payroll_lines where tenant_id='${T}'`) === '20000', 'the draft deducts 20.000')
await p.getByRole('tab', { name: 'Advances' }).click()
await p.locator(`[data-adv-edit="${A}"]`).click()
await p.getByText('Advance of KWD 60.000; KWD 60.000 still to recover.').waitFor().catch(async () => { throw new Error('edit dialog text: ' + await p.getByRole('dialog').innerText()) })
await p.fill('#adv-edit-monthly', '70'); await p.click('#adv-edit-save')
await p.getByRole('dialog').getByText('The monthly deduction cannot be more than the advance').waitFor()
await p.fill('#adv-edit-monthly', '15'); await p.fill('#adv-edit-note', 'agreed with Sami'); await p.click('#adv-edit-save')
await p.getByText('Advance updated.').waitFor()
assert(sql(`select monthly_deduction from employee_advances where id='${A}'`) === '15000', 'instalment saved as 15.000')
assert(sql(`select advance from payroll_lines where tenant_id='${T}'`) === '15000', 'the draft payroll follows: 15.000')
assert(bal('employee_advances') === 60000, 'changing the instalment posts nothing')
await p.getByRole('cell', { name: /agreed with Sami/ }).waitFor()
log('advance: instalment changed to 15.000; more than the advance is refused; the draft payroll follows')

// ---- payroll posted: 15 recovered, 45 left
await p.getByRole('tab', { name: 'Payroll' }).click(); await p.click('#pay-post'); await p.click('#confirm-yes')
await p.getByRole('button', { name: 'Mark as paid from the bank' }).waitFor()
assert(sql(`select recovered from employee_advances where id='${A}'`) === '15000', '15.000 recovered by payroll')

// ---- cancel: the 45 not yet recovered comes back to the safe
await p.getByRole('tab', { name: 'Advances' }).click()
const safe0 = bal('cash_safe'), entries0 = Number(sql(`select count(*) from journal_entries where tenant_id='${T}'`))
await p.locator(`[data-adv-cancel="${A}"]`).click()
const dlg = p.getByRole('dialog')
await dlg.getByText(/KWD\s45\.000 has not been deducted from pay yet/).waitFor({ timeout: 8000 }).catch(async () => { throw new Error('cancel dialog: ' + JSON.stringify(await p.getByRole('dialog').allInnerTexts())) })
await dlg.getByText(/KWD\s15\.000 already deducted from pay stays as it is/).waitFor()
assert(await p.locator('#adv-cancel-to').inputValue() === 'bank', 'the place it was paid from is offered first')
await p.click('#adv-cancel-yes')   // no reason yet: nothing happens
assert(sql(`select cancelled_at is null from employee_advances where id='${A}'`) === 't', 'no cancellation without a reason')
await p.selectOption('#adv-cancel-to', 'cash_safe'); await p.fill('#adv-cancel-reason', 'Sami paid the rest back')
await p.screenshot({ path: `${SHOTS}/adv-1-cancel.png` })
await p.click('#adv-cancel-yes'); await p.getByText('Advance cancelled.').waitFor()
assert(bal('employee_advances') === 0, 'nothing is out any more')
assert(bal('cash_safe') === safe0 + 45000, 'the safe received 45.000')
assert(Number(sql(`select count(*) from journal_entries where tenant_id='${T}'`)) === entries0 + 1, 'one new entry, nothing changed or removed')
const row = p.locator('tbody tr', { hasText: 'Sami' })
assert(/Cancelled/.test(await row.innerText()) && /Sami paid the rest back/.test(await row.innerText()), 'the row shows cancelled, with the reason')
assert(/^KWD\s0\.000$/.test(await row.getByRole('cell').nth(4).innerText()), 'nothing still to recover: ' + await row.getByRole('cell').nth(4).innerText())
assert(await p.locator(`[data-adv-edit="${A}"]`).count() === 0 && await p.locator(`[data-adv-cancel="${A}"]`).count() === 0, 'a cancelled advance has no actions')
await p.screenshot({ path: `${SHOTS}/adv-2-cancelled.png` })
log('advance: cancelled with a reason; 45.000 back in the safe by a new entry; 15.000 deducted from pay untouched')

// ---- customers: delete one nothing was recorded for
await p.getByRole('link', { name: 'Customers' }).click()
await p.getByRole('cell', { name: 'Never Came' }).click(); await p.click('#cust-delete')
await p.getByText('Delete Never Came for good?').waitFor(); await p.click('#confirm-yes')
await p.getByText('Customer deleted.').waitFor()
assert(sql(`select count(*) from customers where tenant_id='${T}' and name='Never Came'`) === '0', 'deleted')
// ---- archive: leaves the list, shows under Archived
await p.getByRole('cell', { name: 'Old Regular' }).click(); await p.click('#cust-archive')
await p.getByText('Archive Old Regular?').waitFor(); await p.click('#confirm-yes')
await p.getByText('Customer archived.').waitFor()
assert(await p.getByRole('cell', { name: 'Old Regular' }).count() === 0, 'an archived customer leaves the list')
await p.click('#customers-archived'); await p.getByRole('cell', { name: 'Old Regular' }).waitFor()
assert(await p.getByRole('cell', { name: 'Gulf Trading' }).count() === 0, 'the archived list holds only archived customers')
await p.screenshot({ path: `${SHOTS}/cust-1-archived.png` })
await p.click('#customers-archived'); await p.getByRole('cell', { name: 'Gulf Trading' }).waitFor()
// the phone of an archived customer: the form says who has it
await p.getByRole('button', { name: 'Add customer' }).click(); await p.fill('#c-name', 'Somebody New'); await p.fill('#c-phone', '+96560000001'); await p.click('#c-save')
await p.getByText('This phone number belongs to Old Regular, who is archived. Open Archived to bring them back.').waitFor()
await p.keyboard.press('Escape')
log('customers: one without history deleted; one archived, off the list and under Archived; the form names the archived owner of a phone')

// ---- the till: an archived customer is not offered, but their phone finds them and the sale brings them back
await p.getByRole('link', { name: 'Shift', exact: true }).click(); await p.fill('#shift-float', '50'); await p.getByRole('button', { name: 'Open shift' }).click()
await p.getByRole('link', { name: 'Sell' }).click(); await p.getByRole('button', { name: 'Touch' }).click()
await p.locator('.tile', { hasText: 'Charger' }).click()
await p.getByRole('button', { name: /Walk-in customer/ }).click()
await p.fill('#cust-search', 'Old'); await p.getByText('No customer matches this search.').waitFor()
await p.fill('#cust-search', '+96560000001'); await p.fill('#cust-new-name', 'Old R'); await p.getByRole('dialog').getByRole('button', { name: 'Add', exact: true }).click()
await p.getByRole('button', { name: /Old Regular/ }).waitFor()
await p.getByRole('button', { name: 'Exact cash' }).click(); await p.getByText('Sale complete').waitFor()
assert(sql(`select count(*) || ':' || bool_and(is_active) from customers where tenant_id='${T}' and phone='+96560000001'`) === '1:true', 'one customer for the phone, active again')
assert(sql(`select c.name from sales s join customers c on c.id=s.customer_id where s.tenant_id='${T}' order by s.created_at desc limit 1`) === 'Old Regular', 'the sale is on the old customer')
await p.getByRole('button', { name: 'New sale' }).click()
// the same session offers them again without a reload
await p.locator('.tile', { hasText: 'Charger' }).click(); await p.getByRole('button', { name: /Walk-in customer/ }).click()
await p.fill('#cust-search', 'Old'); await p.getByRole('dialog').getByRole('button', { name: /^Old Regular/ }).click()
await p.getByRole('button', { name: 'Exact cash' }).click(); await p.getByText('Sale complete').waitFor(); await p.getByRole('button', { name: 'New sale' }).click()
assert(sql(`select count(*) from sales s join customers c on c.id=s.customer_id where s.tenant_id='${T}' and c.name='Old Regular'`) === '2', 'two sales on the returned customer')
log('till: archived customer hidden; their phone picks them instead of a duplicate; the sale brought them back')

// ---- now they have history: back on the list, and cannot be deleted
await p.getByRole('link', { name: 'Customers' }).click()
await p.getByRole('cell', { name: 'Old Regular' }).click(); await p.click('#cust-delete'); await p.click('#confirm-yes')
await p.getByText(/cannot be deleted/).waitFor()
assert(sql(`select count(*) from customers where tenant_id='${T}' and name='Old Regular'`) === '1', 'still there')
assert(sql(`select string_agg(action, ',' order by created_at) from audit_log where tenant_id='${T}' and action like 'customer.%'`).startsWith('customer.delete,customer.archive'), 'audit log has the delete and the archive')
assert(pageErrors.length === 0, 'no page errors: ' + pageErrors.join(' | '))
log('customers: a customer with a sale is refused for deletion with a plain message')
await browser.close()
console.log('ALL ADVANCES AND CUSTOMERS E2E PASSED')
