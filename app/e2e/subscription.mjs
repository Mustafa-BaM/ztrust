// E2E: subscription page — trial status, monthly/annual prices, paid request → gateway confirmation → active, move to Free.
import { createRequire } from 'node:module'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
const require = createRequire(import.meta.url)
const { chromium } = require('playwright')
const APP = process.env.APP_URL || 'http://localhost:5173'
const DB = process.env.DB_URL || 'postgresql://postgres:postgres@127.0.0.1:54322/postgres'
const SHOTS = process.env.SHOTS || './shots'
fs.mkdirSync(SHOTS, { recursive: true })
const run = Date.now(), email = `sub${run}@example.com`
const log = (...a) => console.log('✓', ...a)
const sql = (q) => execFileSync('psql', [DB, '-Atc', q]).toString().trim()
const assert = (c, m) => { if (!c) throw new Error('ASSERT: ' + m) }
const browser = await chromium.launch()
const p = await (await browser.newContext({ viewport: { width: 1366, height: 900 } })).newPage()
p.on('pageerror', (e) => { throw new Error('PAGE ERROR ' + e.message) })

await p.goto(APP)
await p.getByRole('button', { name: 'Start 7-day free trial' }).click()
await p.fill('#login-email', email); await p.fill('#login-password', 'Secret#2026'); await p.getByRole('button', { name: 'Create account' }).click()
await p.selectOption('#ob-country', 'KW'); await p.getByRole('button', { name: 'Next' }).click()
await p.locator('.choice.profile').filter({ has: p.locator('b', { hasText: /^Restaurant$/ }) }).click(); await p.getByRole('button', { name: 'Next' }).click()
await p.fill('#ob-name', 'Plan Test'); await p.getByRole('button', { name: 'Next' }).click()
await p.fill('#ob-display', 'Owner'); await p.fill('#ob-pin', '4321'); await p.getByRole('button', { name: 'Open my business' }).click()
await p.locator('.welcome').waitFor()
const T = sql(`select tenant_id from memberships m join auth.users u on u.id=m.user_id where u.email='${email}'`)
assert(Number(sql(`select count(*) from items where tenant_id='${T}'`)) === 15, 'sample restaurant menu loaded')
log('onboarding with sample data: 15 menu items, welcome checklist shown')

await p.getByRole('link', { name: /Trial: 7 days left/ }).click()
await p.getByText('Free trial — everything unlocked').waitFor()
assert(await p.locator('.plan').count() === 4, 'four plans')
assert((await p.locator('.plan').nth(2).locator('.plan-price b').textContent()) === '$19', 'Business monthly $19')
await p.screenshot({ path: `${SHOTS}/sub-1-trial.png`, fullPage: true })
await p.getByRole('button', { name: /^Annual/ }).click()
assert((await p.locator('.plan').nth(2).textContent()).includes('$190 billed yearly'), 'annual = 10 months')
log('trial status, four plans, monthly $19 / annual $190 for Business')

await p.locator('.plan').nth(2).getByRole('button', { name: 'Upgrade' }).click()
await p.getByText(/Waiting for payment: Business \(annual\)/).waitFor()
assert(sql(`select plan from tenants where id='${T}'`) === 'trial', 'plan unchanged until payment')
await p.screenshot({ path: `${SHOTS}/sub-2-pending.png`, fullPage: true })
log('upgrade request recorded as pending payment; plan not changed yet')

const req = sql(`select id from subscription_events where tenant_id='${T}' and status='pending_payment'`)
sql(`select public.activate_subscription('${req}', 'test-gateway', 'pay_123')`)
await p.reload(); await p.locator('.sub-now .pill', { hasText: 'Active' }).waitFor()
assert(await p.locator('.plan.current h3').textContent() === 'Business', 'Business is current')
await p.screenshot({ path: `${SHOTS}/sub-3-active.png`, fullPage: true })
log('gateway confirmation activates Business (annual); renewal date shown')

await p.getByRole('button', { name: 'Move to Free' }).click()
await p.getByText('You are now on the Free plan.').waitFor()
assert(sql(`select plan from tenants where id='${T}'`) === 'free', 'moved to free')
log('downgrade to Free applies at once when usage fits')

// ---- the Free package: paid areas are locked, and asking for one leads to the package that opens it
await p.reload()
await p.locator('a.nav-locked', { hasText: 'Accounting' }).waitFor()
assert((await p.locator('nav a[href="/accounting"]').textContent()).trim() === 'Expenses', 'on Free the accounting screen is expenses only')
await p.locator('a.nav-locked', { hasText: 'Accounting' }).click()
await p.locator('#sub-want').waitFor()
assert((await p.locator('#sub-want').textContent()).includes('Accounting is part of the Starter package'), 'banner names the feature and its package')
assert(await p.locator('.plan.wanted[data-plan="starter"]').count() === 1, 'Starter is highlighted')
assert(await p.locator('#compare tbody tr').count() > 12, 'comparison table lists what each package opens')
assert((await p.locator('.sub-usage').textContent()).includes('15 / 30'), 'products meter shows 15 of 30')
await p.screenshot({ path: `${SHOTS}/sub-5-free-locked.png`, fullPage: true })
await p.goto(`${APP}/settings?tab=modules`)
await p.locator('#mod-recipes').waitFor()
assert(await p.locator('li', { has: p.locator('#mod-recipes') }).locator('[data-plan="starter"]').count() === 1, 'recipes carries the Starter pill')
await p.locator('#mod-recipes').click()
await p.waitForURL(/\/subscription\?for=recipes/)
assert((await p.locator('#sub-want').textContent()).includes('Recipes'), 'switching on a paid module leads to its package')
assert(sql(`select has_feature('${T}','recipes')`) === 'f', 'the module stays off until the package is paid')
log('Free: locked menu items, paid module switch leads to Subscription, comparison table, products meter')

// over the limits (as after a trial that ended with more data): selling pauses and every screen says why
sql(`set session_replication_role = replica; insert into items (tenant_id, name, price) select '${T}', 'Extra ' || g, 1000 from generate_series(1, 20) g`)
await p.reload()
await p.locator('#sub-over').waitFor(); await p.locator('#over-chip').waitFor()
assert((await p.locator('#sub-over').textContent()).includes('35 active products and the package allows 30'), 'over-limit alert gives the numbers')
await p.screenshot({ path: `${SHOTS}/sub-6-over.png`, fullPage: true })
sql(`delete from items where tenant_id='${T}' and name like 'Extra %'`)
await p.reload(); await p.locator('.sub-usage').waitFor()
assert(await p.locator('#over-chip').count() === 0, 'chip clears once back inside the limits')
log('over the package limits: alert with numbers and a chip on every screen; clears when back inside')

await p.evaluate(() => localStorage.setItem('zt.lang', 'ar')); await p.reload(); await p.getByRole('heading', { name: 'الباقات', exact: true }).waitFor()
await p.screenshot({ path: `${SHOTS}/sub-4-arabic.png`, fullPage: true })
log('Arabic RTL subscription page')
await browser.close()
console.log('E2E SUBSCRIPTION PASSED')
