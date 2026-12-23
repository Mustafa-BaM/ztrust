// E2E: sign-up in any country (currency, tax name and rate), language picker, tasks with priorities, in-app guide,
// quick add beside pickers, and the Free package limits as a user meets them.
import { createRequire } from 'node:module'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
const require = createRequire(import.meta.url)
const { chromium } = require('playwright')
const APP = process.env.APP_URL || 'http://localhost:5173'
const DB = process.env.DB_URL || 'postgresql://postgres:postgres@127.0.0.1:54322/postgres'
const SHOTS = process.env.SHOTS || './shots'
fs.mkdirSync(SHOTS, { recursive: true })
const run = Date.now()
const log = (...a) => console.log('✓', ...a)
const sql = (q) => execFileSync('psql', [DB, '-Atc', q]).toString().trim()
const assert = (c, m) => { if (!c) throw new Error('ASSERT: ' + m) }
const browser = await chromium.launch()
const errors = []
const watch = (page, who) => {
  page.on('pageerror', (e) => errors.push(`${who} pageerror: ${e.message}`))
  page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource|favicon|ERR_|status of 4\d\d/.test(m.text())) errors.push(`${who} console: ${m.text().slice(0, 300)}`) })
}

async function signUp(page, { email, country, profile, name, tweak }) {
  await page.goto(APP)
  await page.getByRole('button', { name: 'Start 14-day free trial' }).click()
  await page.fill('#login-email', email); await page.fill('#login-password', 'Secret#2026'); await page.getByRole('button', { name: 'Create account' }).click()
  await page.selectOption('#ob-country', country)
  if (tweak) await tweak(page)
  await page.getByRole('button', { name: 'Next' }).click()
  await page.locator('.choice.profile').filter({ has: page.locator('b', { hasText: new RegExp(`^${profile}$`) }) }).click(); await page.getByRole('button', { name: 'Next' }).click()
  await page.fill('#ob-name', name); await page.getByRole('button', { name: 'Next' }).click()
  await page.fill('#ob-display', 'Owner'); await page.fill('#ob-pin', '4321'); await page.getByRole('button', { name: 'Open my business' }).click()
  await page.locator('.welcome').waitFor()
  return sql(`select tenant_id from memberships m join auth.users u on u.id=m.user_id where u.email='${email}'`)
}

// ---------- 1. a shop in Germany: euro, MwSt 19 %, prices include tax; then a shop that overrides the defaults
const ctx = await browser.newContext({ viewport: { width: 1366, height: 900 }, locale: 'en-GB' })
const p = await ctx.newPage(); watch(p, 'owner')
const T = await signUp(p, { email: `wave${run}@example.com`, country: 'DE', profile: 'Grocery & supermarket', name: 'Wave Markt',
  tweak: async (pg) => {
    await pg.waitForFunction(() => document.querySelector('#ob-currency')?.value === 'EUR')
    assert(await pg.inputValue('#ob-tax-rate') === '19', 'Germany starts at 19 %')
    assert(await pg.inputValue('#ob-tax-label') === 'MwSt', 'Germany calls it MwSt')
    assert(await pg.isChecked('#ob-tax-incl'), 'German shelf prices include tax')
  } })
assert(sql(`select currency || ' ' || currency_decimals || ' ' || vat_rate || ' ' || prices_include_tax || ' ' || (settings->>'tax_label') from tenants where id='${T}'`) === 'EUR 2 19.00 true MwSt', 'tenant stored with the German defaults')
log('sign-up in Germany: EUR, MwSt 19 %, tax-inclusive prices, taken from the country')

const ctx2 = await browser.newContext({ viewport: { width: 1366, height: 900 }, locale: 'en-GB' })
const p2 = await ctx2.newPage(); watch(p2, 'owner2')
const T2 = await signUp(p2, { email: `wave2${run}@example.com`, country: 'AE', profile: 'Café', name: 'Wave Cafe',
  tweak: async (pg) => {
    await pg.waitForFunction(() => document.querySelector('#ob-currency')?.value === 'AED')
    await pg.selectOption('#ob-currency', 'USD'); await pg.fill('#ob-tax-rate', '7,5'); await pg.fill('#ob-tax-label', 'Sales tax'); await pg.uncheck('#ob-tax-incl')
  } })
assert(sql(`select currency || ' ' || vat_rate || ' ' || prices_include_tax || ' ' || (settings->>'tax_label') from tenants where id='${T2}'`) === 'USD 7.50 false Sales tax', 'owner’s own currency, rate and tax name are kept')
await ctx2.close()
log('sign-up with the owner’s own choices: USD, 7.5 % written with a comma, “Sales tax”, added at checkout')

// ---------- 2. tax card in Settings
await p.goto(`${APP}/settings?tab=business`)
await p.locator('#b-tax-rate').waitFor()
await p.fill('#b-tax-rate', '150'); await p.click('#b-tax-save')
await p.getByText('Enter a tax rate between 0 and 100.').waitFor()
await p.fill('#b-tax-rate', '7'); await p.fill('#b-tax-label', 'USt'); await p.click('#b-tax-save')
await p.locator('#tax-card [role="status"]', { hasText: 'Saved' }).waitFor()
assert(sql(`select vat_rate || ' ' || (settings->>'tax_label') from tenants where id='${T}'`) === '7.00 USt', 'tax rate and name saved from Settings')
log('Settings: tax rate validated (0–100) and saved with its local name')

// ---------- 3. tasks with priorities
await p.goto(`${APP}/tasks`)
await p.getByText('Nothing waiting for you').waitFor()
const addTask = async (title, priority, date) => {
  await p.click('#task-new'); await p.fill('#task-title', title); await p.selectOption('#task-priority', priority)
  if (date) await p.fill('#task-date', date)
  await p.click('#task-save'); await p.locator(`[data-task="${title}"]`).waitFor()
}
await addTask('Order paper rolls', 'low')
await addTask('Call the bakery', 'normal', '2020-01-02')
await addTask('Fix the fridge', 'urgent')
const order = await p.locator('.task').evaluateAll((els) => els.map((e) => e.getAttribute('data-task')))
assert(order.join('|') === 'Call the bakery|Fix the fridge|Order paper rolls', `late first, then urgent, then the rest (got ${order})`)
assert(await p.locator('[data-task="Call the bakery"].late').count() === 1, 'overdue task is marked late')
await p.locator('[data-task="Fix the fridge"] .task-check').click()
await p.locator('[data-task="Fix the fridge"]').waitFor({ state: 'detached' })
await p.click('#task-done'); await p.locator('[data-task="Fix the fridge"].done').waitFor()
await p.locator('[data-task="Fix the fridge"] .task-check').click()
await p.click('#task-mine'); await p.locator('[data-task="Fix the fridge"]').waitFor()
await p.locator('[data-task="Order paper rolls"]').getByRole('button', { name: 'Edit' }).click()
await p.fill('#task-title', 'Order receipt paper'); await p.click('#task-save'); await p.locator('[data-task="Order receipt paper"]').waitFor()
await p.locator('[data-task="Order receipt paper"]').getByRole('button', { name: 'Edit' }).click()
await p.click('#task-delete'); await p.click('#confirm-no')
assert(await p.locator('#task-title').inputValue() === 'Order receipt paper', 'declining the question keeps the task and the form')
await p.click('#task-delete'); await p.click('#confirm-yes'); await p.locator('[data-task="Order receipt paper"]').waitFor({ state: 'detached' })
assert(sql(`select count(*) from tasks where tenant_id='${T}'`) === '2', 'two tasks remain')
await p.screenshot({ path: `${SHOTS}/wave-tasks.png` })
log('tasks: add with priority and due day, late and urgent first, finish, reopen, edit, delete after a question')

// ---------- 4. in-app guide
await p.click('#help-btn'); await p.locator('.help-panel').waitFor()
await p.locator('.help-q').first().click(); await p.locator('.help-steps li').first().waitFor()
assert(!(await p.locator('.help-panel').textContent()).includes('[['), 'screen labels inside the steps are resolved')
await p.fill('#help-q', 'task'); await p.locator('.help-q').first().waitFor()
await p.keyboard.press('Escape'); await p.locator('.help-panel').waitFor({ state: 'detached' })
log('guide: opens for the screen, shows numbered steps, searches every screen')

// ---------- 5. language picker: German, then Urdu (right to left), then back
await p.click('#lang-btn'); await p.getByRole('button', { name: 'Deutsch', exact: true }).click()
await p.waitForFunction(() => document.documentElement.lang === 'de')
await p.click('#lang-btn'); await p.getByRole('button', { name: 'اردو', exact: true }).click()
await p.waitForFunction(() => document.documentElement.dir === 'rtl' && document.documentElement.lang === 'ur')
await p.click('#lang-btn'); await p.getByRole('button', { name: 'English', exact: true }).click()
await p.waitForFunction(() => document.documentElement.dir === 'ltr')
log('language picker: eleven languages, Urdu switches the page to right-to-left')

// ---------- 6. branches: add and rename from Settings
await p.goto(`${APP}/settings?tab=branches`)
await p.click('#br-add'); await p.fill('#brf-code', 'B02'); await p.fill('#brf-name', 'Airport kiosk'); await p.click('#brf-save')
await p.locator('#br-row-B02').waitFor()
assert(sql(`select count(*) from branches where tenant_id='${T}' and is_active`) === '2', 'second branch saved')
const b2 = sql(`select id from branches where tenant_id='${T}' and code='B02'`)
await p.click(`#br-edit-${b2}`); await p.fill('#brf-name', 'Airport shop'); await p.click('#brf-save')
await p.locator('#br-row-B02', { hasText: 'Airport shop' }).waitFor()
await p.locator('#branch-select').waitFor()
log('branches: added and renamed from Settings; the branch switcher appears')

// ---------- 7. every report opens without an error
await p.goto(`${APP}/reports`)
await p.locator('.rep-groups').waitFor()
const tabs = await p.locator('.rep-group button').allInnerTexts()
assert(tabs.length >= 20, `detailed reports are listed (got ${tabs.length})`)
for (const name of tabs) {
  await p.locator('.rep-group').getByRole('button', { name, exact: true }).click()
  await p.waitForFunction((n) => document.querySelector('#rep-title')?.textContent === n, name)
  await p.waitForFunction(() => ![...document.querySelectorAll('.page [role="status"]')].some((e) => e.textContent?.includes('Loading')))
  assert(await p.locator('#rep-error').count() === 0, `report “${name}” loads: ${await p.locator('#rep-error').count() ? await p.locator('#rep-error').textContent() : ''}`)
}
assert(await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), 'reports page does not scroll sideways')
await p.screenshot({ path: `${SHOTS}/wave-reports.png`, fullPage: true })
log(`reports: ${tabs.length} reports open without an error`)

// ---------- the guide answers on every main screen
for (const r of ['/pos', '/shift', '/sales', '/customers', '/products', '/inventory', '/dashboard', '/reports', '/subscription', '/settings']) {
  await p.goto(APP + r); await p.click('#help-btn'); await p.locator('.help-q').first().waitFor()
  await p.locator('.help-q').first().click(); await p.locator('.help-steps li').first().waitFor()
  assert(!(await p.locator('.help-panel').innerText()).includes('[['), `guide on ${r} shows screen labels, not placeholders`)
  await p.keyboard.press('Escape')
}
log('guide: questions and steps on every main screen')

// ---------- 8. the Free package as the owner meets it
sql(`update branches set is_active = false where id='${b2}'`)
sql(`update tenants set plan='free' where id='${T}'`)
const have = Number(sql(`select count(*) from items where tenant_id='${T}' and is_active`))
sql(`insert into items (tenant_id, name, price) select '${T}', 'Filler ' || g, 100 from generate_series(1, ${30 - have}) g`)
await p.goto(`${APP}/products`)
await p.getByRole('button', { name: 'Add item' }).click()
await p.fill('#item-name', 'One too many'); await p.fill('#item-price', '1'); await p.getByRole('button', { name: 'Save' }).click()
await p.getByText('You have reached the limit of your package. Upgrade in Subscription to add more.').waitFor()
assert(sql(`select count(*) from items where tenant_id='${T}' and name='One too many'`) === '0', 'the 31st product is refused')
await p.keyboard.press('Escape')
await p.goto(`${APP}/settings?tab=business`)
await p.locator('.receipt-preview', { hasText: 'Powered by Z Trust' }).waitFor()
await p.goto(`${APP}/accounting`)
await p.getByRole('button', { name: 'Record expense' }).click()
await p.locator('#ex-acc option').nth(1).waitFor({ state: 'attached' })
await p.selectOption('#ex-acc', { index: 1 }); await p.fill('#ex-total', '12'); await p.fill('#ex-desc', 'Cleaning supplies')
await p.locator('[role="dialog"]').getByRole('button', { name: 'Save' }).click()
await p.getByText('Expense recorded.').waitFor()
assert(sql(`select count(*) from expenses where tenant_id='${T}' and description='Cleaning supplies'`) === '1', 'an expense is recorded on the Free package')
log('Free: the 31st product is refused; receipts carry the product name; an expense is still recorded')

assert(errors.length === 0, 'no page or console errors:\n' + errors.join('\n'))
await browser.close()
console.log('E2E WAVE PASSED')
